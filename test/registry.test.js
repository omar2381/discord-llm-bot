import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PermissionFlagsBits } from 'discord.js';
import { bindEvents, loadRegistry } from '../src/util/registry.js';
import { recordingLogger } from './helpers/fakes.js';

const src = join(dirname(fileURLToPath(import.meta.url)), '../src');

// Loads every real command, component and event file through the same loader
// the bot and deploy:commands use, so a file that fails to import or exports
// the wrong shape fails here rather than being skipped at startup.
const registry = await loadRegistry(src);

test('every module under src/ loads and meets its contract', () => {
  assert.deepEqual(registry.problems, []);
  assert.ok(registry.commands.size >= 28, `only ${registry.commands.size} commands`);
  assert.deepEqual([...registry.components.keys()].sort(), [
    'aiconfirm',
    'airetry',
    'rolemenu',
    'rps',
  ]);
  assert.deepEqual(registry.events.map((e) => e.name).sort(), [
    'clientReady',
    'guildMemberAdd',
    'interactionCreate',
    'messageCreate',
  ]);
});

test('every command validates as Discord would see it', () => {
  for (const [name, command] of registry.commands) {
    const json = command.data.toJSON();
    assert.equal(json.name, name);
    assert.ok(json.description.length <= 100, `/${name} description too long`);
  }
});

test('every command has /help examples that start with its own name', () => {
  for (const [name, command] of registry.commands) {
    assert.ok(command.examples?.length, `/${name} has no examples`);
    for (const example of command.examples) {
      assert.ok(
        example === `/${name}` || example.startsWith(`/${name} `),
        `/${name} example "${example}"`,
      );
    }
  }
});

test('botPermissions name real permission flags', () => {
  const fake = (sub) => ({ options: { getSubcommand: () => sub } });
  for (const [name, command] of registry.commands) {
    if (!command.botPermissions) continue;
    const lists =
      typeof command.botPermissions === 'function'
        ? ['create', 'start', 'delete', null].map((sub) =>
            command.botPermissions(fake(sub)),
          )
        : [command.botPermissions];
    for (const flag of lists.flat()) {
      assert.ok(flag in PermissionFlagsBits, `/${name}: unknown permission ${flag}`);
    }
  }
});

// Scratch modules live under node_modules/.cache so their `import 'discord.js'`
// resolves to this repo's copy, and no test runner or linter picks them up.
function scratch(files) {
  const cache = join(src, '../node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(join(cache, 'registry-test-'));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

const goodCommand = (name) => `
import { SlashCommandBuilder } from 'discord.js';
export const data = new SlashCommandBuilder().setName('${name}').setDescription('d');
export async function execute() {}
`;

test('wrong shapes, invalid builders and duplicates are reported, not loaded', async () => {
  const dir = scratch({
    'commands/a/ok.js': goodCommand('ok'),
    'commands/a/again.js': goodCommand('ok'),
    'commands/a/nodata.js': 'export async function execute() {}',
    // Forgot setDescription: builds fine, fails when serialised for Discord.
    'commands/a/nodesc.js': `
import { SlashCommandBuilder } from 'discord.js';
export const data = new SlashCommandBuilder().setName('nodesc');
export async function execute() {}
`,
    'components/x.js': 'export const prefix = "x"; export async function execute() {}',
    'components/y.js': 'export const prefix = "x"; export async function execute() {}',
    'components/colon.js':
      'export const prefix = "a:b"; export async function execute() {}',
    'events/e.js': 'export const name = "e";',
  });
  try {
    const result = await loadRegistry(dir);
    assert.deepEqual([...result.commands.keys()], ['ok']);
    assert.deepEqual([...result.components.keys()], ['x']);
    assert.equal(result.events.length, 0);
    const reasons = result.problems.map((p) => p.reason).join('\n');
    assert.match(reasons, /duplicate command name \/ok/);
    assert.match(reasons, /without data\/execute/);
    assert.match(reasons, /does not validate/);
    assert.match(reasons, /duplicate component prefix x/);
    assert.match(reasons, /contains ":"/);
    assert.match(reasons, /event without name\/execute/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a file with a syntax error stops the load loudly', async () => {
  const dir = scratch({ 'commands/broken.js': 'export const = ;' });
  try {
    await assert.rejects(() => loadRegistry(dir), SyntaxError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an event handler that throws is logged with its name and does not escape', async () => {
  const handlers = {};
  const client = {
    on: (name, fn) => (handlers[name] = fn),
    once: (name, fn) => (handlers[name] = fn),
  };
  const logger = recordingLogger();
  bindEvents(
    client,
    [
      {
        name: 'messageCreate',
        execute: async () => {
          throw new Error('boom');
        },
      },
    ],
    { logger },
  );
  await handlers.messageCreate({});
  assert.equal(logger.lines[0].obj.event, 'messageCreate');
  assert.equal(logger.lines[0].level, 'error');
});
