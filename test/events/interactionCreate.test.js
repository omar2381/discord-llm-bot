import test from 'node:test';
import assert from 'node:assert/strict';
import { Collection, SlashCommandBuilder } from 'discord.js';
import {
  execute,
  isGuildOnly,
  missingBotPermissions,
} from '../../src/events/interactionCreate.js';
import {
  fakeInteraction,
  isEphemeral,
  recordingLogger,
  sleep,
} from '../helpers/fakes.js';

let unique = 0;
function setup(command = {}, { components = [] } = {}) {
  const name = `cmd${++unique}`;
  const logger = recordingLogger();
  const commands = new Collection();
  commands.set(name, {
    data: new SlashCommandBuilder().setName(name).setDescription('d'),
    execute: async (interaction) => interaction.reply({ content: 'ran' }),
    ...command,
  });
  const componentMap = new Collection(components.map((c) => [c.prefix, c]));
  const ctx = { logger, commands, components: componentMap, config: { ai: {} } };
  return { ctx, name, logger };
}

const contentOf = (call) => call?.[1]?.content ?? '';

test('a server-only command used in DMs says so privately', async () => {
  const { ctx, name } = setup({
    data: new SlashCommandBuilder().setName('x').setDescription('d').setContexts(0),
  });
  const interaction = fakeInteraction({ commandName: name, guildId: null });
  await execute(interaction, ctx);
  assert.equal(interaction.calls.length, 1);
  assert.match(contentOf(interaction.calls[0]), /only works inside a server/);
  assert.ok(isEphemeral(interaction.calls[0][1]));
});

test('isGuildOnly reads setContexts(0) and an explicit guildOnly flag', () => {
  const builder = (fn) => fn(new SlashCommandBuilder().setName('x').setDescription('d'));
  assert.equal(isGuildOnly({ data: builder((b) => b.setContexts(0)) }), true);
  assert.equal(isGuildOnly({ data: builder((b) => b.setContexts(0, 1)) }), false);
  assert.equal(isGuildOnly({ data: builder((b) => b) }), false);
  assert.equal(isGuildOnly({ data: builder((b) => b), guildOnly: true }), true);
});

test('a missing bot permission is named before the command runs', async () => {
  let ran = false;
  const { ctx, name } = setup({
    botPermissions: ['BanMembers', 'ViewChannel'],
    execute: async () => {
      ran = true;
    },
  });
  const interaction = fakeInteraction({
    commandName: name,
    appPermissions: { has: (flag) => flag === 'ViewChannel' },
    guild: { members: { me: { roles: { highest: { name: 'Helper' } } } } },
  });
  await execute(interaction, ctx);
  assert.equal(ran, false);
  assert.match(contentOf(interaction.calls[0]), /I need \*\*Ban Members\*\* here/);
  assert.match(contentOf(interaction.calls[0]), /\*\*Helper\*\*/);
});

test('botPermissions may depend on the subcommand', () => {
  const command = {
    botPermissions: (i) =>
      i.options.getSubcommand() === 'create' ? ['ManageRoles'] : [],
  };
  const none = { has: () => false };
  const create = fakeInteraction({
    appPermissions: none,
    options: { getSubcommand: () => 'create' },
  });
  const other = fakeInteraction({
    appPermissions: none,
    options: { getSubcommand: () => 'delete' },
  });
  assert.deepEqual(missingBotPermissions(command, create), ['ManageRoles']);
  assert.deepEqual(missingBotPermissions(command, other), []);
});

test('a cooldown says when the command is ready, with a Discord timestamp', async () => {
  const { ctx, name } = setup({ cooldownSeconds: 30 });
  const first = fakeInteraction({ commandName: name });
  await execute(first, ctx);
  assert.equal(contentOf(first.calls[0]), 'ran');

  const second = fakeInteraction({ commandName: name });
  await execute(second, ctx);
  assert.match(
    contentOf(second.calls[0]),
    new RegExp(`you can use \`/${name}\` again <t:\\d+:R>`),
  );
  assert.ok(isEphemeral(second.calls[0][1]));
});

test('a refused use (DMs, missing permission) does not start the cooldown', async () => {
  const { ctx, name } = setup({
    cooldownSeconds: 30,
    botPermissions: ['ManageRoles'],
  });
  const refused = fakeInteraction({
    commandName: name,
    appPermissions: { has: () => false },
  });
  await execute(refused, ctx);
  const allowed = fakeInteraction({ commandName: name });
  await execute(allowed, ctx);
  assert.equal(contentOf(allowed.calls[0]), 'ran');
});

test('a thrown error is logged with context and the user gets words, not the error', async () => {
  const { ctx, name, logger } = setup({
    execute: async () => {
      throw new Error('SQLITE_BUSY at /Users/omar/secret/path.js:10');
    },
  });
  const interaction = fakeInteraction({ commandName: name });
  await execute(interaction, ctx);
  const said = contentOf(interaction.calls[0]);
  assert.match(said, /Something went wrong on my side/);
  assert.doesNotMatch(said, /SQLITE|Users/);
  const line = logger.lines.find((l) => l.level === 'error');
  assert.equal(line.obj.command, name);
  assert.equal(line.obj.userId, 'user-1');
  assert.match(line.obj.err.message, /SQLITE_BUSY/);
});

test('a Discord "Missing Permissions" error after deferring explains the fix', async () => {
  const { ctx, name } = setup({
    execute: async (interaction) => {
      await interaction.deferReply();
      throw Object.assign(new Error('Missing Permissions'), { code: 50013 });
    },
  });
  const interaction = fakeInteraction({ commandName: name });
  await execute(interaction, ctx);
  const last = interaction.calls.at(-1);
  assert.equal(last[0], 'followUp');
  assert.match(contentOf(last), /missing a permission/);
  assert.ok(
    interaction.calls.some(([n]) => n === 'deleteReply'),
    'placeholder removed',
  );
});

test('a handler that never answers is closed off and logged', async () => {
  const { ctx, name, logger } = setup({ execute: async () => {} });
  const interaction = fakeInteraction({ commandName: name });
  await execute(interaction, ctx);
  assert.equal(interaction.calls.length, 1);
  assert.ok(logger.lines.some((l) => /without answering/.test(l.msg)));

  const button = fakeInteraction({ kind: 'button', customId: 'quiet:1' });
  await execute(button, {
    ...ctx,
    components: new Collection([['quiet', { prefix: 'quiet', execute: async () => {} }]]),
  });
  assert.deepEqual(button.calls, [['deferUpdate']]);
});

test('a slow command is deferred by the safety net and its reply still arrives', async () => {
  const { ctx, name, logger } = setup({
    execute: async (interaction) => {
      await sleep(2300);
      await interaction.reply({ content: 'finally' });
    },
  });
  const interaction = fakeInteraction({ commandName: name });
  await execute(interaction, ctx);
  assert.deepEqual(
    interaction.calls.map(([n]) => n),
    ['deferReply', 'editReply'],
  );
  assert.ok(logger.lines.some((l) => /slow to answer/.test(l.msg)));
});

test('unknown commands and unknown or expired buttons get a clear private notice', async () => {
  const { ctx } = setup();
  const command = fakeInteraction({ commandName: 'gone' });
  await execute(command, ctx);
  assert.match(contentOf(command.calls[0]), /do not run that command/);

  const button = fakeInteraction({ kind: 'button', customId: 'oldthing:123' });
  await execute(button, ctx);
  assert.match(contentOf(button.calls[0]), /expired/);
  assert.ok(isEphemeral(button.calls[0][1]));
});

test('autocomplete is routed to the command, and answered even without a handler', async () => {
  const { ctx, name } = setup({
    autocomplete: async (interaction) => interaction.respond([{ name: 'x', value: 'x' }]),
  });
  const routed = fakeInteraction({ kind: 'autocomplete', commandName: name });
  await execute(routed, ctx);
  assert.deepEqual(routed.calls, [['respond', [{ name: 'x', value: 'x' }]]]);

  const { ctx: plain, name: other } = setup();
  const bare = fakeInteraction({ kind: 'autocomplete', commandName: other });
  await execute(bare, plain);
  assert.deepEqual(bare.calls, [['respond', []]]);
});

test('modal submits reach their component handler', async () => {
  let got = null;
  const { ctx } = setup(
    {},
    {
      components: [
        {
          prefix: 'form',
          execute: async (interaction) => {
            got = interaction.customId;
            await interaction.reply({ content: 'thanks', flags: 64 });
          },
        },
      ],
    },
  );
  const modal = fakeInteraction({ kind: 'modal', customId: 'form:7' });
  await execute(modal, ctx);
  assert.equal(got, 'form:7');
});

test('a slow handler that never answers does not leave "thinking..." forever', async () => {
  const { ctx, name } = setup({ execute: () => sleep(2200) });
  const interaction = fakeInteraction({ commandName: name });
  await execute(interaction, ctx);
  assert.deepEqual(
    interaction.calls.map(([n]) => n),
    ['deferReply', 'deleteReply', 'followUp'],
  );
  assert.match(interaction.calls[2][1].content, /Nothing to show/);
});
