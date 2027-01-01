import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { guardDeadline, runAutocomplete } from '../../src/util/deadline.js';
import {
  fakeInteraction,
  isEphemeral,
  recordingLogger,
  sleep,
} from '../helpers/fakes.js';

// The timers under test are unref'd (they must not keep the bot's process alive),
// and here nothing else does: on Node 22 the run would end while they are pending.
const alive = setInterval(() => {}, 1000);
after(() => clearInterval(alive));

const names = (interaction) => interaction.calls.map(([name]) => name);

test('a handler that answers in time is left alone', async () => {
  const interaction = fakeInteraction();
  const guard = guardDeadline(interaction, { afterMs: 20 });
  await interaction.reply({ content: 'quick' });
  await sleep(40);
  guard.stop();
  assert.deepEqual(names(interaction), ['reply']);
  assert.equal(guard.autoDeferred, false);
});

test('a slow command is deferred for it, and its reply becomes an edit', async () => {
  const interaction = fakeInteraction();
  let how = null;
  const guard = guardDeadline(interaction, {
    afterMs: 10,
    onAutoDefer: (h) => (how = h),
  });
  await sleep(30);
  const result = await interaction.reply({ content: 'late', withResponse: true });
  guard.stop();
  assert.equal(how, 'reply');
  assert.equal(guard.autoDeferred, true);
  assert.deepEqual(names(interaction), ['deferReply', 'editReply']);
  assert.equal(interaction.calls[1][1].content, 'late');
  assert.equal('withResponse' in interaction.calls[1][1], false);
  assert.deepEqual(result, { resource: { message: { id: 'original' } } });
});

test('a late private reply removes the public placeholder and follows up privately', async () => {
  const interaction = fakeInteraction();
  const guard = guardDeadline(interaction, { afterMs: 10 });
  await sleep(30);
  await interaction.reply({ content: 'only you', flags: 64 });
  guard.stop();
  assert.deepEqual(names(interaction), ['deferReply', 'deleteReply', 'followUp']);
  assert.ok(isEphemeral(interaction.calls[2][1]));
});

test('a late deferReply is absorbed; a private one moves the answer to a private follow-up', async () => {
  const interaction = fakeInteraction();
  const guard = guardDeadline(interaction, { afterMs: 10 });
  await sleep(30);
  await interaction.deferReply({ flags: 64 });
  await interaction.editReply({ content: 'first' });
  await interaction.editReply({ content: 'second' });
  guard.stop();
  assert.deepEqual(names(interaction), [
    'deferReply',
    'deleteReply',
    'followUp',
    'editReply',
  ]);
  assert.ok(isEphemeral(interaction.calls[2][1]));
  assert.equal(interaction.calls[3][1].message, 'followup-1', 'edits the follow-up');
});

test('a slow button is acknowledged silently; update becomes an edit, reply a follow-up', async () => {
  const interaction = fakeInteraction({ kind: 'button' });
  const guard = guardDeadline(interaction, { afterMs: 10 });
  await sleep(30);
  await interaction.update({ content: 'changed', components: [] });
  await interaction.reply({ content: 'also', flags: 64 });
  guard.stop();
  assert.deepEqual(names(interaction), ['deferUpdate', 'editReply', 'followUp']);
});

test('a reply racing the timer never double-acknowledges', async () => {
  const interaction = fakeInteraction();
  // A reply that takes longer than the guard's timer to come back.
  const original = interaction.reply;
  interaction.reply = async (payload) => {
    await sleep(30);
    return original.call(interaction, payload);
  };
  const guard = guardDeadline(interaction, { afterMs: 10 });
  await interaction.reply({ content: 'slow network' });
  await sleep(20);
  guard.stop();
  assert.deepEqual(names(interaction), ['reply']);
});

test('autocomplete that throws or hangs still answers with no suggestions', async () => {
  const logger = recordingLogger();
  const throwing = fakeInteraction({ kind: 'autocomplete' });
  await runAutocomplete(
    throwing,
    () => {
      throw new Error('db gone');
    },
    { logger },
  );
  assert.deepEqual(throwing.calls, [['respond', []]]);
  assert.ok(logger.lines.some((l) => l.level === 'error'));

  const hanging = fakeInteraction({ kind: 'autocomplete' });
  await runAutocomplete(hanging, () => new Promise(() => {}), { afterMs: 10, logger });
  assert.deepEqual(hanging.calls, [['respond', []]]);

  const fine = fakeInteraction({ kind: 'autocomplete' });
  await runAutocomplete(fine, () => fine.respond([{ name: 'a', value: 'a' }]));
  assert.deepEqual(fine.calls, [['respond', [{ name: 'a', value: 'a' }]]]);
});
