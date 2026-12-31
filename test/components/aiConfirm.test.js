import test from 'node:test';
import assert from 'node:assert/strict';
import { PermissionFlagsBits } from 'discord.js';
import { PendingActions } from '../../src/ai/pending.js';
import { afterAnswer, execute } from '../../src/components/aiConfirm.js';
import { fakeInteraction, recordingLogger } from '../helpers/fakes.js';

const row = (id, n) => ({
  components: [
    { customId: `aiconfirm:yes:${id}`, label: `Confirm ${n}` },
    { customId: `aiconfirm:no:${id}`, label: `Cancel ${n}` },
  ],
});

test('answering one action keeps the buttons of the others', () => {
  const message = {
    content: 'Two things need confirming.',
    components: [row('a', 1), row('b', 2)],
  };
  const next = afterAnswer(message, 'a', 'Done: give **VIP** to <@1>.');
  assert.equal(next.components.length, 1);
  assert.equal(next.components[0].components[0].customId, 'aiconfirm:yes:b');
  assert.equal(
    next.content,
    'Two things need confirming.\n\nDone: give **VIP** to <@1>.',
  );
});

test('the last answer leaves no buttons', () => {
  const next = afterAnswer(
    { content: 'x', components: [row('b', 2)] },
    'b',
    'Cancelled: y.',
  );
  assert.deepEqual(next.components, []);
});

test('an id that is a suffix of another does not remove the wrong row', () => {
  const next = afterAnswer(
    { content: '', components: [row('1', 1), row('11', 2)] },
    '1',
    'Done.',
  );
  assert.deepEqual(
    next.components.map((r) => r.components[0].customId),
    ['aiconfirm:yes:11'],
  );
  assert.equal(next.content, 'Done.');
});

test('a message near the length limit keeps only the status', () => {
  const next = afterAnswer(
    { content: 'x'.repeat(1995), components: [] },
    'a',
    'Done: something.',
  );
  assert.equal(next.content, 'Done: something.');
});

/** Newest first, as Discord answers; ids are plain numbers here. */
function fakeChannel(messages, { hold } = {}) {
  const deleted = [];
  return {
    deleted,
    permissionsFor: () => ({ has: () => true }),
    messages: {
      fetch: async ({ limit, before }) => {
        await hold;
        return new Map(
          messages
            .filter((m) => !before || Number(m.id) < Number(before))
            .slice(0, limit)
            .map((m) => [m.id, m]),
        );
      },
    },
    bulkDelete: async (list) => {
      deleted.push(...list.map((m) => m.id));
      return { size: list.length };
    },
  };
}
const said = (id, author) => ({ id: String(id), author: { id: author } });

function confirmSetup(actions, message, channel) {
  const pending = new PendingActions();
  const ids = actions.map((args) =>
    pending.add({
      requesterId: 'user-1',
      toolName: 'delete_messages',
      args,
      description: `delete ${args.count}`,
    }),
  );
  message.components = ids.map((id, i) => row(id, i + 1));
  const ctx = {
    db: { prepare: () => ({ get: () => ({}), run: () => ({}) }) },
    logger: recordingLogger(),
    ai: { enabled: true, pending },
  };
  const press = (id, decision = 'yes') => {
    const interaction = fakeInteraction({
      kind: 'button',
      customId: `aiconfirm:${decision}:${id}`,
      channel,
      guild: { id: 'guild-1' },
      member: {
        id: 'user-1',
        permissions: { has: (p) => p === PermissionFlagsBits.ManageMessages },
      },
      message,
    });
    return { interaction, done: execute(interaction, ctx) };
  };
  return { ids, press };
}

test('deleting messages counts back from the request, not from the Confirm button', async () => {
  // 6 is the question with the buttons, 5 the request it replies to.
  const channel = fakeChannel([
    said(7, 'b'),
    said(6, 'bot'),
    said(5, 'user-1'),
    said(4, 'a'),
    said(3, 'b'),
    said(2, 'a'),
    said(1, 'a'),
  ]);
  const message = { id: '6', content: 'Sure?', reference: { messageId: '5' } };
  const { ids, press } = confirmSetup(
    [{ count: 2 }, { count: 2, user_id: 'a' }],
    message,
    channel,
  );

  await press(ids[0]).done;
  assert.deepEqual(channel.deleted.splice(0), ['4', '3']);
  await press(ids[1]).done;
  assert.deepEqual(
    channel.deleted,
    ['4', '2'],
    'two of theirs, not theirs among the last two',
  );
});

test('two actions answered at once keep both status lines, and a second press does nothing', async () => {
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  const channel = fakeChannel([said(1, 'a')], { hold });
  const message = { id: '16', content: 'Sure?' };
  const { ids, press } = confirmSetup([{ count: 1 }, { count: 9 }], message, channel);

  const slow = press(ids[0]);
  const again = press(ids[0]);
  await again.done;
  assert.match(again.interaction.calls[0][1].content, /already being done/);

  const other = press(ids[1], 'no');
  await other.done;
  release();
  await slow.done;

  const last = slow.interaction.calls.at(-1)[1];
  assert.equal(last.content, 'Sure?\n\nCancelled: delete 9.\n\nDone: delete 1.');
  assert.deepEqual(last.components, []);
});
