import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createOllamaServer, isLocalUrl } from '../../src/ai/ollama-server.js';
import { createOllama } from '../../src/ai/ollama.js';

// The timers under test are unref'd (they must not keep the bot's process alive),
// and here nothing else does: on Node 22 the run would end while they are pending.
const alive = setInterval(() => {}, 1000);
after(() => clearInterval(alive));

const LOCAL = 'http://127.0.0.1:11434';

function harness({ upAfter = 0 } = {}) {
  let checks = 0;
  const spawned = [];
  const killed = [];
  const fetched = [];
  const realKill = process.kill;
  process.kill = (pid, sig) => {
    killed.push([pid, sig]);
    spawned.at(-1)?.child.emit('exit');
    return true;
  };
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
    child.pid = 999999992;
    spawned.push({ command, args, options, child });
    return child;
  };
  const fetchImpl = async (url, init) => {
    fetched.push([url, init?.body]);
    if (String(url).endsWith('/api/ps')) {
      return new Response(JSON.stringify({ models: [{ name: 'm' }] }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };
  const health = async () => ({ ok: ++checks > upAfter });
  return {
    spawn,
    fetchImpl,
    health,
    spawned,
    killed,
    fetched,
    restore: () => (process.kill = realKill),
  };
}

test('isLocalUrl', () => {
  assert.equal(isLocalUrl('http://localhost:11434'), true);
  assert.equal(isLocalUrl('http://ollama:11434'), false);
});

test('an already running server is used and never stopped, even on idle', async () => {
  const h = harness();
  try {
    const server = createOllamaServer({
      url: LOCAL,
      model: 'm',
      idleMs: 20,
      pollMs: 1,
      ...h,
    });
    assert.equal(await server.acquire(), true);
    server.release();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(h.spawned.length, 0);
    assert.equal(h.killed.length, 0);
    assert.equal(server.owned, false);
  } finally {
    h.restore();
  }
});

test('a non-local URL is never spawned', async () => {
  const h = harness({ upAfter: 1e9 });
  try {
    const server = createOllamaServer({
      url: 'http://ollama:11434',
      model: 'm',
      pollMs: 1,
      ...h,
    });
    assert.equal(await server.acquire(), false);
    assert.equal(h.spawned.length, 0);
  } finally {
    h.restore();
  }
});

test('starts on first request, unloads and stops by pid after the idle period', async () => {
  const h = harness({ upAfter: 2 });
  try {
    const server = createOllamaServer({
      url: LOCAL,
      model: 'm',
      idleMs: 30,
      pollMs: 1,
      ...h,
    });
    // two concurrent requests share one start
    const [a, b] = await Promise.all([server.acquire(), server.acquire()]);
    assert.equal(a && b, true);
    assert.equal(h.spawned.length, 1);
    assert.deepEqual(h.spawned[0].args, ['serve']);
    assert.equal(h.spawned[0].options.env.OLLAMA_HOST, '127.0.0.1:11434');
    assert.equal(server.owned, true);
    server.release();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(h.killed.length, 0, 'still in flight: one request not released');
    server.release();
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(h.killed, [[999999992, 'SIGTERM']]);
    const generate = h.fetched.find(([u]) => u.endsWith('/api/generate'));
    assert.match(generate[1], /"keep_alive":0/);
    assert.equal(server.owned, false);
  } finally {
    h.restore();
  }
});

test('a new request resets the idle timer', async () => {
  const h = harness({ upAfter: 1 });
  try {
    const server = createOllamaServer({
      url: LOCAL,
      model: 'm',
      idleMs: 60,
      pollMs: 1,
      ...h,
    });
    await server.acquire();
    server.release();
    await new Promise((r) => setTimeout(r, 35));
    await server.acquire();
    server.release();
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(h.killed.length, 0);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(h.killed.length, 1);
  } finally {
    h.restore();
  }
});

test('a request arriving while the idle model unloads keeps the server', async () => {
  const h = harness({ upAfter: 1 });
  let finishUnload;
  const unloading = new Promise((resolve) => {
    h.fetchImpl = async (url) => {
      if (String(url).endsWith('/api/ps')) {
        return new Response(JSON.stringify({ models: [{ name: 'm' }] }), { status: 200 });
      }
      resolve();
      await new Promise((done) => (finishUnload = done));
      return new Response('{}', { status: 200 });
    };
  });
  try {
    const server = createOllamaServer({
      url: LOCAL,
      model: 'm',
      idleMs: 10,
      pollMs: 1,
      ...h,
    });
    await server.acquire();
    server.release();
    await unloading;
    const next = server.acquire();
    finishUnload();
    assert.equal(await next, true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(h.killed.length, 0, 'the server in use was not stopped');
    assert.equal(server.owned, true);
  } finally {
    h.restore();
  }
});

test('a request arriving while the server is stopping waits, then starts a new one', async () => {
  // Like the real one, a server told to stop answers until it has exited.
  const h = harness();
  let up = false;
  h.health = async () => ({ ok: up });
  const spawn = h.spawn;
  h.spawn = (...args) => {
    const child = spawn(...args);
    up = true;
    child.on('exit', () => (up = false));
    return child;
  };
  let killedOne;
  const killing = new Promise((resolve) => (killedOne = resolve));
  process.kill = (pid, sig) => {
    h.killed.push([pid, sig]);
    const { child } = h.spawned.at(-1);
    setTimeout(() => child.emit('exit'), 40);
    killedOne();
    return true;
  };
  try {
    const server = createOllamaServer({
      url: LOCAL,
      model: 'm',
      idleMs: 10,
      pollMs: 1,
      ...h,
    });
    await server.acquire();
    server.release();
    await killing;
    assert.equal(await server.acquire(), true);
    assert.equal(up, true, 'the server handed out is one that is running');
    assert.equal(h.spawned.length, 2);
  } finally {
    h.restore();
  }
});

test('stop() at shutdown stops only an owned server', async () => {
  const h = harness();
  try {
    const theirs = createOllamaServer({ url: LOCAL, model: 'm', pollMs: 1, ...h });
    await theirs.acquire();
    await theirs.stop();
    assert.equal(h.killed.length, 0);
    assert.equal(h.fetched.length, 0, 'does not even unload a server it did not start');
  } finally {
    h.restore();
  }
});

test('createOllama.chat acquires before and releases after, even on failure', async () => {
  const calls = [];
  const server = {
    acquire: async () => calls.push('acquire'),
    release: () => calls.push('release'),
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    calls.push('fetch');
    return new Response('{"error":"boom"}', { status: 500 });
  };
  try {
    const ollama = createOllama({ url: 'http://host', model: 'm', server });
    await assert.rejects(ollama.chat({ messages: [] }));
    assert.deepEqual(calls, ['acquire', 'fetch', 'release']);
  } finally {
    globalThis.fetch = realFetch;
  }
});
