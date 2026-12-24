import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { migrate } from '../../src/db/index.js';
import { loadRegistry } from '../../src/util/registry.js';
import {
  detailEmbed,
  overviewEmbed,
  requiredPermissions,
  suggest,
} from '../../src/commands/utility/help.js';
import * as help from '../../src/commands/utility/help.js';
import { AI_OFF_FOR_ADMINS, statusLines } from '../../src/commands/ai/ai.js';
import * as aiCommand from '../../src/commands/ai/ai.js';
import { automodWarnings } from '../../src/commands/moderation/automod.js';
import * as timeout from '../../src/commands/moderation/timeout.js';
import * as remind from '../../src/commands/utility/remind.js';
import * as memory from '../../src/commands/ai/memory.js';
import * as warnings from '../../src/commands/moderation/warnings.js';
import * as welcome from '../../src/commands/community/welcome.js';
import * as purge from '../../src/commands/moderation/purge.js';
import * as rolemenu from '../../src/commands/community/rolemenu.js';
import * as campaign from '../../src/commands/dnd/campaign.js';
import * as rpsComponent from '../../src/components/rps.js';
import * as aiConfirm from '../../src/components/aiConfirm.js';
import { createReminder } from '../../src/features/reminders.js';
import { rememberFact } from '../../src/ai/memory.js';
import { addWarning } from '../../src/features/warnings.js';
import { PendingActions } from '../../src/ai/pending.js';
import { fakeInteraction, isEphemeral } from '../helpers/fakes.js';

const src = join(dirname(fileURLToPath(import.meta.url)), '../../src');
const { commands } = await loadRegistry(src);

function freshDb() {
  const db = new Database(':memory:');
  migrate(db);
  return db;
}

const entries = () =>
  [...commands.values()].map((command) => ({
    path: command.sourcePath,
    name: command.data.name,
    description: command.data.description,
    json: command.data.toJSON(),
    examples: command.examples ?? [],
    cooldownSeconds: command.cooldownSeconds ?? 0,
  }));

// ---- /help --------------------------------------------------------------

test('/help groups every command, in a sensible order, within Discord limits', () => {
  const embed = overviewEmbed(entries(), { aiEnabled: true }).toJSON();
  const titles = embed.fields.map((f) => f.name);
  assert.deepEqual(titles, [
    'Utility',
    'Games and fun',
    'Welcome and roles',
    'Moderation',
    'AI assistant',
    'Dungeons and Dragons',
  ]);
  const listed = embed.fields.flatMap((f) =>
    [...f.value.matchAll(/`\/([\w-]+)`/g)].map((m) => m[1]),
  );
  assert.deepEqual(listed.sort(), [...commands.keys()].sort());
  for (const field of embed.fields) assert.ok(field.value.length <= 1024);
  const total =
    embed.title.length +
    embed.description.length +
    embed.footer.text.length +
    embed.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);
  assert.ok(total <= 6000, `embed is ${total} characters`);
  assert.match(embed.fields[3].value, /`\/ban` .*\*\(mods\)\*/);
});

test('/help marks the AI groups when the AI is off', () => {
  const embed = overviewEmbed(entries(), { aiEnabled: false }).toJSON();
  assert.ok(embed.fields.some((f) => f.name === 'AI assistant (AI off on this bot)'));
  assert.match(embed.footer.text, /turned off/);
});

test('/help command:<name> shows usage, examples and who may use it', () => {
  const automod = entries().find((e) => e.name === 'automod');
  const embed = detailEmbed(automod, { aiEnabled: true }).toJSON();
  const usage = embed.fields.find((f) => f.name === 'Usage').value;
  assert.match(usage, /`\/automod words add word`/);
  assert.match(usage, /`\/automod spam enable`/);
  assert.match(embed.fields.find((f) => f.name === 'Examples').value, /\/automod enable/);
  const notes = embed.fields.find((f) => f.name === 'Good to know').value;
  assert.match(notes, /Needs \*\*Manage Server\*\*/);
  assert.match(notes, /not in DMs/);

  const roll = entries().find((e) => e.name === 'roll');
  const rollUsage = detailEmbed(roll, { aiEnabled: true }).toJSON().fields[0].value;
  assert.equal(rollUsage, '`/roll [dice]`');
});

test('requiredPermissions reads default_member_permissions', () => {
  assert.deepEqual(requiredPermissions({ default_member_permissions: '4' }), [
    'Ban Members',
  ]);
  assert.deepEqual(requiredPermissions({}), []);
});

test('help suggestions prefer prefixes, and an unknown name gets "did you mean"', async () => {
  assert.deepEqual(suggest(['remind', 'rolemenu', 'roll', 'warn'], 'ro'), [
    'rolemenu',
    'roll',
  ]);
  assert.deepEqual(suggest(['remind', 'warn', 'warnings'], '/arn'), ['warn', 'warnings']);

  const ctx = { commands, config: { ai: { enabled: true } } };
  const interaction = fakeInteraction({
    options: { getString: () => 'remnd', getFocused: () => 'rem' },
  });
  await help.execute(interaction, ctx);
  assert.match(interaction.calls[0][1].content, /no `\/remnd` command/);

  const auto = fakeInteraction({
    kind: 'autocomplete',
    options: { getFocused: () => 'rem' },
  });
  await help.autocomplete(auto, ctx);
  assert.deepEqual(auto.calls[0][1], [{ name: '/remind', value: 'remind' }]);
});

// ---- /ai ----------------------------------------------------------------

test('/ai status explains on-demand Ollama, a missing model, and a remote outage', () => {
  const idle = statusLines({
    enabledHere: true,
    model: 'm',
    health: { ok: false },
    canStart: true,
  }).join('\n');
  assert.match(idle, /not running\. I start it on the next AI request/);

  const missing = statusLines({
    enabledHere: false,
    model: 'm',
    health: { ok: true, hasModel: false },
    canStart: true,
  }).join('\n');
  assert.match(missing, /off \(turn it on with `\/ai enable`\)/);
  assert.match(missing, /ollama pull m/);

  const remote = statusLines({
    enabledHere: true,
    model: 'm',
    health: { ok: false },
    canStart: false,
  }).join('\n');
  assert.match(remote, /not reachable.*OLLAMA_URL/);
});

test('/ai with no OLLAMA_URL says so plainly and privately', async () => {
  const interaction = fakeInteraction({ options: { getSubcommand: () => 'status' } });
  await aiCommand.execute(interaction, { config: { ai: { enabled: false } } });
  assert.equal(interaction.calls[0][1].content, AI_OFF_FOR_ADMINS);
  assert.ok(isEphemeral(interaction.calls[0][1]));
});

// ---- moderation -----------------------------------------------------------

test('automod warns about what it cannot do without permissions', () => {
  assert.deepEqual(automodWarnings({ has: () => true, words: true, spam: true }), []);
  const lines = automodWarnings({ has: () => false, words: true, spam: true });
  assert.match(lines[0], /Manage Messages.*cannot delete/);
  assert.match(lines[1], /Timeout Members.*not timed out/);
});

function timeoutInteraction(duration, target) {
  return fakeInteraction({
    options: {
      getUser: () => ({ id: 'target' }),
      getString: (name) => (name === 'duration' ? duration : null),
    },
    member: {
      id: 'mod',
      roles: { highest: { position: 10 } },
      permissions: { has: () => true },
    },
    guild: {
      ownerId: 'owner',
      members: {
        fetch: async () => target,
        me: { id: 'bot', roles: { highest: { position: 20 } } },
      },
    },
  });
}

test('/timeout explains a bad duration with examples', async () => {
  const bad = timeoutInteraction('ten minutes');
  await timeout.execute(bad, {});
  assert.match(
    bad.calls[0][1].content,
    /`ten minutes` is not a duration I can read\. Try `10m`/,
  );

  const long = timeoutInteraction('30d');
  await timeout.execute(long, {});
  assert.match(long.calls[0][1].content, /28 days.*`30d` is longer/);
});

test('/timeout refuses an Administrator before Discord does', async () => {
  const admin = {
    id: 'target',
    roles: { highest: { position: 1 } },
    permissions: { has: (flag) => flag === 8n },
  };
  const interaction = timeoutInteraction('10m', admin);
  await timeout.execute(interaction, {});
  assert.match(interaction.calls[0][1].content, /Administrator/);
});

test('/purge says so when nothing matches', async () => {
  const fetched = new Map([['1', { author: { id: 'someone' } }]]);
  fetched.filter = (fn) => {
    const out = new Map([...fetched].filter(([, m]) => fn(m)));
    return out;
  };
  const interaction = fakeInteraction({
    options: {
      getInteger: () => 10,
      getUser: () => ({ id: 'quiet' }),
    },
    channel: { messages: { fetch: async () => fetched } },
  });
  await purge.execute(interaction, {});
  assert.match(
    interaction.calls.at(-1)[1],
    /None of the last 10 messages here are from <@quiet>/,
  );
});

test('/warnings clear with nothing to clear is private; a long list still fits', async () => {
  const db = freshDb();
  const user = { id: 'u9', tag: 'sam' };
  const clear = fakeInteraction({
    guildId: 'g1',
    options: { getUser: () => user, getSubcommand: () => 'clear' },
  });
  await warnings.execute(clear, { db });
  assert.match(clear.calls[0][1].content, /no warnings to clear/);
  assert.ok(isEphemeral(clear.calls[0][1]));

  for (let i = 0; i < 40; i++) {
    addWarning(db, {
      guildId: 'g1',
      userId: 'u9',
      moderatorId: 'm',
      reason: 'x'.repeat(400),
    });
  }
  const list = fakeInteraction({
    guildId: 'g1',
    options: { getUser: () => user, getSubcommand: () => 'list' },
  });
  await warnings.execute(list, { db });
  const embed = list.calls[0][1].embeds[0].toJSON();
  assert.ok(embed.description.length <= 4096);
  assert.match(embed.description, /and \d+ older/);
  db.close();
});

// ---- lists that used to overflow Discord's limits ---------------------------

test('/remind list with many long reminders fits in one message', async () => {
  const db = freshDb();
  for (let i = 0; i < 25; i++) {
    createReminder(db, {
      userId: 'u1',
      channelId: 'c1',
      guildId: 'g1',
      message: 'y'.repeat(500),
      dueAt: Date.now() + 60000 * (i + 1),
    });
  }
  const interaction = fakeInteraction({
    options: { getSubcommand: () => 'list' },
    user: { id: 'u1' },
  });
  await remind.execute(interaction, { db });
  const content = interaction.calls[0][1].content;
  assert.ok(content.length <= 2000, `${content.length} characters`);
  assert.match(content, /and \d+ more/);
  db.close();
});

test('/remind with a bad duration shows what was typed and valid examples', async () => {
  const interaction = fakeInteraction({
    options: {
      getSubcommand: () => 'me',
      getString: (n) => (n === 'in' ? 'tomorrow' : 'x'),
    },
  });
  await remind.execute(interaction, { db: freshDb() });
  assert.match(interaction.calls[0][1].content, /`tomorrow` is not a duration.*`2h30m`/);
});

test('/memory view with fifty long facts fits in the embed', async () => {
  const db = freshDb();
  for (let i = 0; i < 50; i++) {
    rememberFact(db, { guildId: 'g1', userId: 'u1', fact: `${i} ${'z'.repeat(190)}` });
  }
  const interaction = fakeInteraction({
    guildId: 'g1',
    user: { id: 'u1' },
    options: { getSubcommand: () => 'view' },
  });
  await memory.execute(interaction, { db });
  const embed = interaction.calls[0][1].embeds[0].toJSON();
  assert.ok(embed.description.length <= 4096);
  assert.match(embed.description, /and \d+ more/);
  db.close();
});

test('empty lists point at the command that fills them', async () => {
  const db = freshDb();
  const reminders = fakeInteraction({ options: { getSubcommand: () => 'list' } });
  await remind.execute(reminders, { db });
  assert.match(reminders.calls[0][1].content, /no reminders pending\. `\/remind me/);

  const facts = fakeInteraction({ options: { getSubcommand: () => 'view' } });
  await memory.execute(facts, { db });
  assert.match(facts.calls[0][1].content, /remember that I like pizza/);

  const campaigns = fakeInteraction({ options: { getSubcommand: () => 'list' } });
  await campaign.execute(campaigns, { db });
  assert.match(
    campaigns.calls[0][1].content,
    /No campaigns here yet\. `\/campaign start/,
  );
  db.close();
});

// ---- welcome and role menus ---------------------------------------------

test('/welcome set names the missing channel permissions and unknown placeholders', async () => {
  const me = { roles: { highest: { name: 'Helper' } } };
  const set = (perms, message) =>
    fakeInteraction({
      options: {
        getSubcommand: () => 'set',
        getChannel: () => ({
          id: '77',
          permissionsFor: () => ({ has: (flag) => perms.includes(flag) }),
        }),
        getString: () => message,
      },
      guild: { members: { me } },
    });

  const noEmbeds = set(['ViewChannel', 'SendMessages'], null);
  await welcome.execute(noEmbeds, { db: freshDb() });
  assert.match(
    noEmbeds.calls[0][1].content,
    /I need \*\*Embed Links\*\* in <#77> to greet people there/,
  );

  const typo = set(
    ['ViewChannel', 'SendMessages', 'EmbedLinks'],
    'Hi {name}, welcome to {server}',
  );
  await welcome.execute(typo, { db: freshDb() });
  assert.match(typo.calls[0][1].content, /I do not know `\{name\}`/);
  assert.match(typo.calls[0][1].content, /\{username\}/);
});

test('/rolemenu delete rejects something that is not a message id, with how to get one', async () => {
  const interaction = fakeInteraction({
    options: { getSubcommand: () => 'delete', getString: () => 'the colours one' },
  });
  await rolemenu.execute(interaction, { db: freshDb() });
  assert.match(interaction.calls[0][1].content, /not a message id.*Copy Message ID/);
});

// ---- components -----------------------------------------------------------

test('rps: a third person picking is told it is not their game', async () => {
  const db = freshDb();
  db.prepare(
    'INSERT INTO rps_games (id, challenger_id, choice, opponent_id, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run('game1', 'a', 'rock', 'b', Date.now());
  const interaction = fakeInteraction({
    kind: 'select',
    customId: 'rps:choose:game1',
    user: { id: 'c' },
    values: ['paper'],
  });
  await rpsComponent.execute(interaction, { db });
  assert.match(interaction.calls[0][1].content, /not your game/);
  db.close();
});

test('an expired AI confirmation loses its buttons and says why', async () => {
  const interaction = fakeInteraction({
    kind: 'button',
    customId: 'aiconfirm:yes:gone',
    message: {
      content: 'Waiting for your confirmation',
      components: [
        {
          components: [
            { customId: 'aiconfirm:yes:gone' },
            { customId: 'aiconfirm:no:gone' },
          ],
        },
      ],
    },
  });
  await aiConfirm.execute(interaction, {
    ai: { enabled: true, pending: new PendingActions() },
  });
  assert.deepEqual(
    interaction.calls.map(([n]) => n),
    ['update', 'followUp'],
  );
  assert.deepEqual(interaction.calls[0][1].components, []);
  assert.match(interaction.calls[0][1].content, /Expired: not done\./);
  assert.match(
    interaction.calls[1][1].content,
    /last 2 minutes and do not survive a restart/,
  );
});
