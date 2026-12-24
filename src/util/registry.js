import { Collection } from 'discord.js';
import { join } from 'node:path';
import { loadModules } from './loadModules.js';

/**
 * Read commands, components and events off the filesystem and check each one
 * against its contract. Shared by the bot and by a test that loads every real
 * file, so a file that does not import, or exports the wrong shape, fails the
 * test suite instead of being skipped with a log line nobody reads.
 *
 * Returns the collections plus `problems`: one { path, reason } per file that
 * was skipped. A file that throws on import still throws: that is a crash at
 * startup, which is louder than any warning.
 */
export async function loadRegistry(srcDir) {
  const commands = new Collection();
  const components = new Collection();
  const events = [];
  const problems = [];

  for (const { path, module } of await loadModules(join(srcDir, 'commands'))) {
    const reason = commandProblem(module);
    if (reason) {
      problems.push({ path, reason });
      continue;
    }
    if (commands.has(module.data.name)) {
      problems.push({ path, reason: `duplicate command name /${module.data.name}` });
      continue;
    }
    commands.set(module.data.name, { ...module, sourcePath: path });
  }

  for (const { path, module } of await loadModules(join(srcDir, 'components'))) {
    if (!module.prefix || typeof module.execute !== 'function') {
      problems.push({ path, reason: 'component without prefix/execute' });
      continue;
    }
    if (String(module.prefix).includes(':')) {
      problems.push({ path, reason: 'component prefix contains ":"' });
      continue;
    }
    if (components.has(module.prefix)) {
      problems.push({ path, reason: `duplicate component prefix ${module.prefix}` });
      continue;
    }
    components.set(module.prefix, module);
  }

  for (const { path, module } of await loadModules(join(srcDir, 'events'))) {
    if (!module.name || typeof module.execute !== 'function') {
      problems.push({ path, reason: 'event without name/execute' });
      continue;
    }
    events.push({ ...module, sourcePath: path });
  }

  return { commands, components, events, problems };
}

function commandProblem(module) {
  if (!module.data || typeof module.execute !== 'function') {
    return 'command without data/execute';
  }
  if (typeof module.data.toJSON !== 'function') return 'data is not a command builder';
  try {
    // Runs discord.js's own validation: names, description lengths, options.
    module.data.toJSON();
  } catch (error) {
    return `data does not validate: ${error.message}`;
  }
  if (module.autocomplete && typeof module.autocomplete !== 'function') {
    return 'autocomplete is not a function';
  }
  return null;
}

/**
 * Attach events to the client. A handler that throws or rejects is logged
 * with the event name instead of surfacing as an anonymous unhandled
 * rejection, and never takes the process down.
 */
export function bindEvents(client, events, ctx) {
  for (const event of events) {
    const handler = async (...args) => {
      try {
        await event.execute(...args, ctx);
      } catch (error) {
        ctx.logger.error({ err: error, event: event.name }, 'event handler failed');
      }
    };
    if (event.once) client.once(event.name, handler);
    else client.on(event.name, handler);
  }
}
