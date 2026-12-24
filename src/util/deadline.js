import { MessageFlags } from 'discord.js';

/**
 * Discord forgets an interaction that is neither answered nor deferred within
 * three seconds, and the user sees "The application did not respond". Commands
 * defer before their own slow work, but a slow member fetch, a busy Discord or
 * a slow Ollama health check can still eat the window. This is the safety net:
 * if a handler has not acknowledged by `afterMs`, defer for it, and quietly
 * reroute the handler's later reply()/update()/deferReply() to the calls that
 * are valid after a defer, so handlers need not know it happened.
 *
 * It cannot help when the event loop itself is blocked (a synchronous SQLite
 * call that never returns): no timer fires then. better-sqlite3 calls here are
 * short single-row reads and writes.
 */
export const AUTO_DEFER_MS = 2000;

const isPrivate = (options) =>
  Boolean(Number(options?.flags ?? 0) & MessageFlags.Ephemeral);

function withoutFlags(options) {
  if (typeof options === 'string') return { content: options };
  const rest = { ...options };
  delete rest.flags;
  delete rest.withResponse;
  return rest;
}

/** reply({ withResponse: true }) resolves to { resource: { message } }. */
function shaped(options, message) {
  return options?.withResponse ? { resource: { message } } : message;
}

/**
 * @param interaction a command, component or modal-submit interaction
 * @param {object} [options]
 * @param {number} [options.afterMs]
 * @param {(how: 'reply' | 'update') => void} [options.onAutoDefer]
 * @returns {{ stop(): void, readonly autoDeferred: boolean }}
 */
export function guardDeadline(
  interaction,
  { afterMs = AUTO_DEFER_MS, onAutoDefer } = {},
) {
  // Autocomplete cannot be deferred; its handler races a timeout instead.
  if (interaction.isAutocomplete?.()) return { stop() {}, autoDeferred: false };

  // A button or menu acknowledges silently with deferUpdate, which changes
  // nothing on screen. A command gets the public "thinking..." placeholder.
  const silent =
    Boolean(interaction.isMessageComponent?.()) ||
    Boolean(interaction.isModalSubmit?.() && interaction.isFromMessage?.());

  const original = {};
  for (const name of [
    'reply',
    'deferReply',
    'update',
    'deferUpdate',
    'editReply',
    'followUp',
    'deleteReply',
    'showModal',
  ]) {
    if (typeof interaction[name] === 'function') {
      original[name] = interaction[name].bind(interaction);
    }
  }

  let acknowledging = false; // the handler started answering; hands off
  let auto = null; // 'reply' | 'update' once this guard deferred
  let pending = null; // the guard's own defer call
  // After the guard deferred publicly and the handler wanted a private answer,
  // editReply goes to a private follow-up instead, then edits that message.
  let redirect = null; // null | { privately: boolean, id: string | null }

  async function settle() {
    if (pending) await pending;
  }

  const timer = setTimeout(() => {
    if (acknowledging || interaction.deferred || interaction.replied) return;
    const how = silent ? 'update' : 'reply';
    auto = how;
    pending = (how === 'update' ? original.deferUpdate() : original.deferReply()).catch(
      () => {
        // Too late (the token expired) or Discord is down; the handler's own
        // call will fail the same way and be logged there.
        auto = null;
      },
    );
    onAutoDefer?.(how);
  }, afterMs);
  timer.unref?.();

  function claim(name, fn) {
    if (!original[name]) return;
    interaction[name] = async (...args) => {
      if (!auto) {
        acknowledging = true;
        return original[name](...args);
      }
      await settle();
      if (!auto) return original[name](...args);
      return fn(...args);
    };
  }

  claim('reply', async (options) => {
    if (auto === 'update') return shaped(options, await original.followUp(options));
    if (isPrivate(options)) {
      await original.deleteReply().catch(() => {});
      return shaped(options, await original.followUp(options));
    }
    return shaped(options, await original.editReply(withoutFlags(options)));
  });

  claim('deferReply', async (options) => {
    // A component deferred with deferUpdate that now wants its own reply, or a
    // command that wanted a private placeholder: answer by follow-up instead.
    if (auto === 'update' || isPrivate(options)) {
      redirect = {
        privately: isPrivate(options),
        id: null,
        dropPlaceholder: auto === 'reply',
      };
    }
    return undefined;
  });

  claim('update', async (options) => original.editReply(withoutFlags(options)));
  claim('deferUpdate', async () => undefined);

  if (original.editReply) {
    interaction.editReply = async (options) => {
      await settle();
      if (!redirect) return original.editReply(options);
      if (redirect.id) {
        return original.editReply({ ...withoutFlags(options), message: redirect.id });
      }
      if (redirect.dropPlaceholder) await original.deleteReply().catch(() => {});
      const message = await original.followUp({
        ...withoutFlags(options),
        ...(redirect.privately ? { flags: MessageFlags.Ephemeral } : {}),
      });
      redirect.id = message?.id ?? null;
      return message;
    };
  }

  return {
    stop() {
      clearTimeout(timer);
    },
    get autoDeferred() {
      return auto !== null;
    },
  };
}

/**
 * Run an autocomplete handler, answering with no suggestions if it throws or
 * does not respond in time. Autocomplete has the same three seconds and no way
 * to defer.
 */
export async function runAutocomplete(
  interaction,
  handler,
  { afterMs = 2500, logger } = {},
) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), afterMs);
    timer.unref?.();
  });
  // Errors are caught on the handler's own promise, so one that fails after
  // the timeout is still logged rather than becoming an unhandled rejection.
  const run = Promise.resolve()
    .then(() => handler())
    .catch((error) => logger?.error({ err: error }, 'autocomplete failed'));
  const outcome = await Promise.race([run, timeout]);
  clearTimeout(timer);
  if (outcome === 'timeout') logger?.warn('autocomplete timed out');
  if (!interaction.responded) {
    await interaction.respond([]).catch(() => {});
  }
}
