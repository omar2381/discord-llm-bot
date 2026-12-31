import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { migrate } from '../../src/db/index.js';
import { execute } from '../../src/components/rps.js';
import { examples } from '../../src/commands/fun/rps.js';
import { CHOICES } from '../../src/features/rps.js';
import { fakeInteraction } from '../helpers/fakes.js';

test('a played challenge loses its Accept button, and the player sees the result', async () => {
  const db = new Database(':memory:');
  migrate(db);
  db.prepare(
    `INSERT INTO rps_games (id, challenger_id, choice, opponent_id, created_at)
     VALUES ('game-1', 'user-1', 'rock', NULL, 0)`,
  ).run();

  const edits = [];
  const posted = [];
  const channel = {
    messages: { edit: async (id, payload) => edits.push([id, payload]) },
    send: async (payload) => posted.push(payload.content),
  };
  const player = { user: { id: 'user-2' }, channel };

  const accept = fakeInteraction({
    kind: 'button',
    customId: 'rps:accept:game-1',
    message: { id: 'challenge-1' },
    ...player,
  });
  await execute(accept, { db });
  const customId = accept.calls[0][1].components[0].toJSON().components[0].custom_id;

  const choose = fakeInteraction({
    kind: 'select',
    customId,
    values: ['scissors'],
    message: { id: 'private-menu' },
    ...player,
  });
  await execute(choose, { db });

  assert.deepEqual(edits, [['challenge-1', { components: [] }]]);
  assert.equal(posted.length, 1);
  assert.equal(choose.calls[0][1].content, posted[0]);
  db.close();
});

test('the examples in /help use choices that exist', () => {
  for (const example of examples) {
    assert.ok(CHOICES.includes(/choice:(\w+)/.exec(example)[1]), example);
  }
});
