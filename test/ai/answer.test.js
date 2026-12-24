import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { migrate } from '../../src/db/index.js';
import {
  OllamaBusyError,
  OllamaError,
  OllamaUnavailableError,
  createOllama,
} from '../../src/ai/ollama.js';
import { describeAiError } from '../../src/ai/errors.js';
import { answer, retryComponents } from '../../src/ai/index.js';
import { PendingActions } from '../../src/ai/pending.js';
import { Cooldown } from '../../src/util/cooldown.js';
import { setSettings } from '../../src/features/guildSettings.js';
import * as ask from '../../src/commands/ai/ask.js';
import * as aiRetry from '../../src/components/aiRetry.js';
import { fakeInteraction, isEphemeral, recordingLogger } from '../helpers/fakes.js';

test.afterEach(() => mock.restoreAll());

test('each AI failure has its own message, retry advice and log level', () => {
  const timeout = new DOMException('t', 'TimeoutError');
  const startFailed = Object.assign(new OllamaUnavailableError(new Error('x')), {
    startFailed: true,
  });
  const cases = [
    [new OllamaBusyError(), 'busy', true, /busy/],
    [timeout, 'timeout', true, /longer than 60s/],
    [
      new OllamaUnavailableError(new Error('x')),
      'unreachable',
      true,
      /offline.*Everything else still works/,
    ],
    [startFailed, 'start_failed', true, /could not start.*ollama serve/],
    [
      new OllamaError('Ollama returned 404: model "m" not found', 404),
      'model_missing',
      false,
      /ollama pull qwen3:8b/,
    ],
    [
      new OllamaError('exceeds the available context size', 400),
      'context',
      false,
      /shorter/,
    ],
    [new Error('weird'), 'failed', true, /has been logged/],
  ];
  for (const [error, kind, retry, pattern] of cases) {
    const described = describeAiError(error, { model: 'qwen3:8b', timeoutMs: 60000 });
    assert.equal(described.kind, kind);
    assert.equal(described.retry, retry, kind);
    assert.match(described.message, pattern, kind);
    assert.doesNotMatch(described.message, /weird|404|Ollama returned/, kind);
  }
  assert.match(describeAiError(timeout, { who: 'dm' }).message, /^The dungeon master/);
  assert.match(
    describeAiError(new OllamaError('exceeds the available context size', 400), {
      who: 'dm',
    }).message,
    /AI_NUM_CTX/,
  );
});

test('a local Ollama that fails to start is reported as "could not start"', async () => {
  mock.method(globalThis, 'fetch', async () => {
    throw Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNREFUSED' },
    });
  });
  const server = { canStart: true, acquire: async () => false, release() {} };
  const ollama = createOllama({ url: 'http://localhost:11434', model: 'm', server });
  await assert.rejects(
    () => ollama.chat({ messages: [] }),
    (error) => error instanceof OllamaUnavailableError && error.startFailed === true,
  );

  // A remote server is never started by the bot, so it is just "offline".
  const remote = { canStart: false, acquire: async () => false, release() {} };
  const far = createOllama({ url: 'http://gpu-box:11434', model: 'm', server: remote });
  await assert.rejects(
    () => far.chat({ messages: [] }),
    (error) => error instanceof OllamaUnavailableError && !error.startFailed,
  );
});

function makeCtx({ chat } = {}) {
  const db = new Database(':memory:');
  migrate(db);
  const logger = recordingLogger();
  return {
    db,
    logger,
    config: {
      ownerId: null,
      ai: {
        enabled: true,
        model: 'qwen3:8b',
        timeoutMs: 60000,
        maxHistory: 0,
        allowedChannelIds: [],
      },
    },
    client: { user: { id: 'bot', username: 'Bot' } },
    ai: {
      enabled: true,
      ollama: { chat: chat ?? (async () => ({ content: 'Hello.', toolCalls: [] })) },
      pending: new PendingActions(),
      retries: new PendingActions({ ttlMs: 600000 }),
      limiter: new Cooldown(12),
    },
  };
}

const guild = { id: 'g1', name: 'Test' };
const channel = { id: 'c1', messages: { fetch: async () => new Map() } };
const member = (id = 'u1') => ({
  id,
  displayName: 'Sam',
  permissions: { has: () => false },
});
const timeoutChat = async () => {
  throw new DOMException('timed out', 'TimeoutError');
};

test('a timed-out answer carries a Retry button that only the asker can use', async () => {
  const ctx = makeCtx({ chat: timeoutChat });
  const result = await answer({ ctx, prompt: 'hi', member: member(), channel, guild });
  assert.match(result.refused, /took longer than 60s/);
  assert.equal(result.failure.kind, 'timeout');

  const rows = retryComponents(ctx, { result, userId: 'u1', prompt: 'hi' });
  assert.equal(rows.length, 1);
  const customId = rows[0].toJSON().components[0].custom_id;
  assert.match(customId, /^airetry:/);
  const id = customId.split(':')[1];
  assert.equal(ctx.ai.retries.claim(id, 'someone-else').error, 'not_yours');
  assert.equal(ctx.ai.retries.claim(id, 'u1').action.args.prompt, 'hi');
});

test('failures a retry cannot fix get no button', async () => {
  const ctx = makeCtx({
    chat: async () => {
      throw new OllamaError('Ollama returned 404: model "x" not found', 404);
    },
  });
  const result = await answer({ ctx, prompt: 'hi', member: member(), channel, guild });
  assert.match(result.refused, /ollama pull qwen3:8b/);
  assert.deepEqual(retryComponents(ctx, { result, userId: 'u1', prompt: 'hi' }), []);
});

test('the rate limit refusal says when to ask again', async () => {
  const ctx = makeCtx();
  await answer({ ctx, prompt: 'one', member: member(), channel, guild });
  const second = await answer({ ctx, prompt: 'two', member: member(), channel, guild });
  assert.match(second.refused, /try again <t:\d+:R>/);
});

function askInteraction(ctx, { isPrivate = false, prompt = 'hi' } = {}) {
  return fakeInteraction({
    commandName: 'ask',
    guildId: guild.id,
    guild,
    channel,
    member: member(),
    user: { id: 'u1' },
    options: {
      getString: () => prompt,
      getBoolean: () => isPrivate,
      getSubcommand: () => null,
    },
  });
}

test('/ask refuses privately, before deferring, when the AI is off in the server', async () => {
  const ctx = makeCtx();
  setSettings(ctx.db, guild.id, { ai_enabled: 0 });
  const interaction = askInteraction(ctx);
  await ask.execute(interaction, ctx);
  assert.equal(interaction.calls.length, 1);
  assert.equal(interaction.calls[0][0], 'reply');
  assert.ok(isEphemeral(interaction.calls[0][1]));
  assert.match(interaction.calls[0][1].content, /\/ai enable/);
});

test('/ask shows a public failure only to the asker, with Retry', async () => {
  const ctx = makeCtx({ chat: timeoutChat });
  const interaction = askInteraction(ctx);
  await ask.execute(interaction, ctx);
  assert.deepEqual(
    interaction.calls.map(([n]) => n),
    ['deferReply', 'deleteReply', 'followUp'],
  );
  const shown = interaction.calls[2][1];
  assert.ok(isEphemeral(shown));
  assert.match(shown.content, /took longer/);
  assert.equal(shown.components.length, 1);
});

test('/ask delivers an answer into the placeholder', async () => {
  const ctx = makeCtx();
  const interaction = askInteraction(ctx);
  await ask.execute(interaction, ctx);
  assert.deepEqual(
    interaction.calls.map(([n]) => n),
    ['deferReply', 'editReply'],
  );
  assert.equal(interaction.calls[1][1].content, 'Hello.');
});

function retryInteraction(id, userId = 'u1') {
  return fakeInteraction({
    kind: 'button',
    customId: `airetry:${id}`,
    guildId: guild.id,
    guild,
    channel,
    member: member(userId),
    user: { id: userId },
  });
}

test('Retry: someone else is told no; an expired one loses its button', async () => {
  const ctx = makeCtx();
  const id = ctx.ai.retries.add({
    requesterId: 'u1',
    toolName: 'retry',
    args: { prompt: 'hi', isPrivate: false },
    description: 'retry',
  });

  const stranger = retryInteraction(id, 'u2');
  await aiRetry.execute(stranger, ctx);
  assert.match(stranger.calls[0][1].content, /Only the person who asked/);

  const expired = retryInteraction('nope');
  await aiRetry.execute(expired, ctx);
  assert.deepEqual(
    expired.calls.map(([n]) => n),
    ['update', 'followUp'],
  );
  assert.deepEqual(expired.calls[0][1].components, []);
  assert.match(expired.calls[1][1].content, /expired.*10 minutes/);
});

test('Retry asks again and replaces the failure with the answer', async () => {
  const ctx = makeCtx();
  const id = ctx.ai.retries.add({
    requesterId: 'u1',
    toolName: 'retry',
    args: { prompt: 'hi', isPrivate: false },
    description: 'retry',
  });
  const interaction = retryInteraction(id);
  await aiRetry.execute(interaction, ctx);
  assert.deepEqual(
    interaction.calls.map(([n]) => n),
    ['update', 'editReply'],
  );
  assert.equal(interaction.calls[1][1].content, 'Hello.');
  assert.equal(ctx.ai.retries.size, 0, 'used up');
});

test('Retry while rate limited keeps the button usable', async () => {
  const ctx = makeCtx();
  ctx.ai.limiter.check('u1'); // just asked
  const id = ctx.ai.retries.add({
    requesterId: 'u1',
    toolName: 'retry',
    args: { prompt: 'hi', isPrivate: false },
    description: 'retry',
  });
  const interaction = retryInteraction(id);
  await aiRetry.execute(interaction, ctx);
  assert.match(interaction.calls[0][1].content, /try again <t:/);
  assert.ok(isEphemeral(interaction.calls[0][1]));
  assert.equal(ctx.ai.retries.size, 1, 'restored for later');
});
