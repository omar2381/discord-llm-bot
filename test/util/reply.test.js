import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import {
  describeInteraction,
  notice,
  permissionName,
  respond,
  text,
  userMessageFor,
} from '../../src/util/reply.js';
import { fakeInteraction, isEphemeral, recordingLogger } from '../helpers/fakes.js';

test('permission names read like Discord’s own labels', () => {
  assert.equal(permissionName('ManageRoles'), 'Manage Roles');
  assert.equal(permissionName(PermissionFlagsBits.ManageGuild), 'Manage Server');
  assert.equal(permissionName('ModerateMembers'), 'Timeout Members');
  assert.equal(permissionName('SendMessagesInThreads'), 'Send Messages in Threads');
  assert.equal(permissionName('kick'), 'kick', 'unknown names pass through');
});

test('a missing bot permission says which, where, and how to fix it', () => {
  const one = text.botMissing(['ManageRoles'], { botRole: { name: 'Helper' } });
  assert.match(one, /^I need \*\*Manage Roles\*\* here to do that\./);
  assert.match(
    one,
    /Server Settings → Roles → \*\*Helper\*\*, turn on \*\*Manage Roles\*\*/,
  );
  assert.match(one, /take it away/);

  const many = text.botMissing(['ViewChannel', 'SendMessages', 'EmbedLinks'], {
    channelId: '42',
    purpose: 'to greet people there',
  });
  assert.match(
    many,
    /\*\*View Channels\*\*, \*\*Send Messages\*\* and \*\*Embed Links\*\* in <#42> to greet people there/,
  );
  assert.match(many, /<#42>'s permission overrides/);
  assert.match(many, /my role/, 'falls back when the bot role is unknown');
});

test('cooldowns show a live timestamp for when the command is ready', () => {
  assert.equal(
    text.cooldown({ commandName: 'roll', readyAt: 1_700_000_001_200 }),
    'Slow down: you can use `/roll` again <t:1700000002:R>.',
  );
  assert.match(text.cooldown({ readyAt: 5000 }), /try again <t:5:R>/);
});

test('invalid input echoes what was typed and gives valid examples', () => {
  const line = text.invalidInput({
    value: 'ten minutes`',
    what: 'duration',
    examples: ['10m', '2h'],
    rule: 'Units are s, m, h and d.',
  });
  assert.equal(
    line,
    "`ten minutes'` is not a duration I can read. Try `10m`, `2h`. Units are s, m, h and d.",
  );
  assert.match(text.invalidInput({ value: '', what: 'colour' }), /^That is not a colour/);
});

test('notices are private and ping nobody', () => {
  const payload = notice('hi', { components: [] });
  assert.ok(isEphemeral(payload));
  assert.deepEqual(payload.allowedMentions, { parse: [] });
  assert.deepEqual(payload.components, []);
});

test('respond picks the call that is valid in each state', async () => {
  const fresh = fakeInteraction();
  await respond(fresh, 'one');
  assert.equal(fresh.calls[0][0], 'reply');

  const answered = fakeInteraction();
  await answered.reply({ content: 'first' });
  await respond(answered, 'two');
  assert.equal(answered.calls[1][0], 'followUp');

  // A public "thinking..." placeholder is removed before a private notice.
  const publicDefer = fakeInteraction();
  await publicDefer.deferReply();
  await respond(publicDefer, 'three');
  assert.deepEqual(
    publicDefer.calls.map(([n]) => n),
    ['deferReply', 'deleteReply', 'followUp'],
  );

  // A private placeholder is simply edited.
  const privateDefer = fakeInteraction();
  await privateDefer.deferReply({ flags: 64 });
  await respond(privateDefer, 'four');
  assert.deepEqual(
    privateDefer.calls.map(([n]) => n),
    ['deferReply', 'editReply'],
  );
  assert.equal('flags' in privateDefer.calls[1][1], false);

  // A button acknowledged with deferUpdate gets a follow-up.
  const button = fakeInteraction({ kind: 'button' });
  await button.deferUpdate();
  await respond(button, 'five');
  assert.equal(button.calls[1][0], 'followUp');
});

test('respond never throws, and only logs failures that are not "already gone"', async () => {
  const logger = recordingLogger();
  const gone = fakeInteraction({
    reply: async () => {
      const error = new Error('Unknown interaction');
      error.code = 10062;
      throw error;
    },
  });
  assert.equal(await respond(gone, 'x', { logger }), null);
  assert.equal(logger.lines.length, 0);

  const broken = fakeInteraction({
    reply: async () => {
      throw new Error('socket hang up');
    },
  });
  assert.equal(await respond(broken, 'x', { logger }), null);
  assert.equal(logger.lines[0].level, 'warn');
});

test('Discord errors become words; nothing raw reaches the user', () => {
  const secret = 'token=abc123 at Object.<anonymous> (/Users/omar/bot.js:1:1)';
  const make = (code) => Object.assign(new Error(secret), { code });

  assert.match(
    userMessageFor(make(50013), { botRole: { name: 'Helper' } }),
    /\*\*Helper\*\*/,
  );
  assert.match(userMessageFor(make(50001)), /View Channels/);
  assert.match(userMessageFor(make(10007)), /not in this server/);
  assert.match(userMessageFor(make(10011)), /role no longer exists/);
  for (const code of [50013, 50001, 10007, 10011, 10008, 50007, 50035, undefined, 'X']) {
    assert.doesNotMatch(userMessageFor(make(code)), /token|anonymous|Users/);
  }
  assert.equal(userMessageFor(new Error(secret)), text.failed());
});

test('log context names the command and subcommand, never the message text', () => {
  const context = describeInteraction(
    fakeInteraction({
      commandName: 'automod',
      options: { getSubcommand: () => 'enable' },
    }),
  );
  assert.deepEqual(context, {
    interactionId: 'interaction-1',
    guildId: 'guild-1',
    channelId: 'channel-1',
    userId: 'user-1',
    command: 'automod',
    subcommand: 'enable',
  });
});
