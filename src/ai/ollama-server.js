/**
 * Start Ollama only when the bot needs it, stop it when it has been idle.
 *
 * Omar no longer keeps Ollama running in the background (its brew service is
 * stopped on purpose). The first AI request finds nothing listening, starts
 * `ollama serve` as a child process and owns it. After `idleMs` without a
 * request the bot's model is unloaded and, if this bot started the server, the
 * child is stopped by PID. A server somebody else started (Omar's, or a Docker
 * `ollama` host) is used as it is and never stopped.
 */

import { spawn as nodeSpawn } from 'node:child_process';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLocalUrl(url) {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} options
 * @param {string} options.url
 * @param {string} options.model        the model this bot loads (unloaded on idle)
 * @param {() => Promise<{ok: boolean}>} options.health   cheap reachability check
 * @param {number} [options.idleMs]     0 disables the idle stop
 */
export function createOllamaServer({
  url,
  model,
  health,
  idleMs = 10 * 60 * 1000,
  startupMs = 30000,
  pollMs = 250,
  spawn = nodeSpawn,
  command = 'ollama',
  fetchImpl = (...args) => fetch(...args),
  logger = { info() {}, warn() {} },
}) {
  const endpoint = String(url).replace(/\/+$/, '');
  let child = null;
  let childExited = true;
  let starting = null;
  let stopping = null; // the idle stop while it runs; new requests wait for it
  let timer = null;
  let inFlight = 0;

  async function launch() {
    const parsed = new URL(url);
    const proc = spawn(command, ['serve'], {
      env: {
        ...process.env,
        OLLAMA_HOST: `${parsed.hostname}:${parsed.port || '11434'}`,
      },
      stdio: 'ignore',
    });
    let spawnError = null;
    let exited = false;
    proc.on?.('error', (error) => {
      spawnError = error;
    });
    proc.on?.('exit', () => {
      exited = true;
      if (child === proc) child = null;
    });
    child = proc;
    childExited = false;
    logger.info('Ollama was not running; started it for the bot');

    const deadline = Date.now() + startupMs;
    while (Date.now() < deadline && !spawnError && !exited) {
      await sleep(pollMs);
      if ((await health()).ok) return true;
    }
    logger.warn({ err: spawnError }, 'could not start ollama serve');
    await stopChild();
    return false;
  }

  async function stopChild() {
    const proc = child;
    if (!proc) return;
    child = null;
    let exited = false;
    proc.on?.('exit', () => {
      exited = true;
    });
    if (proc.pid) {
      try {
        process.kill(proc.pid, 'SIGTERM');
      } catch {
        exited = true;
      }
      const until = Date.now() + 5000;
      while (!exited && Date.now() < until) await sleep(50);
      if (!exited) {
        try {
          process.kill(proc.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }
    }
    childExited = true;
  }

  async function unloadModel() {
    try {
      const response = await fetchImpl(`${endpoint}/api/ps`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return;
      const data = await response.json();
      const resident = (data.models ?? []).map((m) => m.name);
      if (!resident.some((name) => name === model || name === `${model}:latest`)) return;
      await fetchImpl(`${endpoint}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, keep_alive: 0 }),
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      // cleanup only
    }
  }

  async function idleStop() {
    logger.info('Ollama idle; unloading the model');
    await unloadModel();
    // A request that arrived while the model was unloading needs the server.
    if (!child || inFlight > 0) return;
    await stopChild();
    logger.info('stopped the Ollama server this bot started');
  }

  function armIdle() {
    clearTimeout(timer);
    timer = null;
    if (!idleMs || inFlight > 0) return;
    timer = setTimeout(() => {
      timer = null;
      if (inFlight > 0) return;
      stopping = idleStop().finally(() => {
        stopping = null;
      });
    }, idleMs);
    timer.unref?.();
  }

  return {
    /** Whether this manager would start a server (only for a local URL). */
    get canStart() {
      return isLocalUrl(url);
    },

    /** Whether this bot started the running server. */
    get owned() {
      return child !== null && !childExited;
    },

    /**
     * Call before every request. Makes sure a server answers (starting one if
     * the URL is local and nothing does), and holds the idle timer off until
     * `release` is called.
     */
    async acquire() {
      inFlight++;
      clearTimeout(timer);
      timer = null;
      // A server on its way out still answers health checks. Let the stop
      // finish (or notice this request), then look.
      if (stopping) await stopping;
      if ((await health()).ok) return true;
      if (!isLocalUrl(url)) return false;
      starting ??= launch().finally(() => {
        starting = null;
      });
      return starting;
    },

    release() {
      inFlight = Math.max(0, inFlight - 1);
      armIdle();
    },

    /** Shutdown: unload and stop what we started, at once. */
    async stop() {
      clearTimeout(timer);
      timer = null;
      if (stopping) await stopping;
      if (child) {
        await unloadModel();
        await stopChild();
      }
    },
  };
}
