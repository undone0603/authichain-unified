// Boots the vendored Signal server (signal/src/server.mjs) on a VirtualFs and
// exposes it as a Fetch handler plus a "run what is due" hook for alarms.
//
// server.mjs is a long-running Node process: it reads its state files at
// import, calls server.listen(), and inside the listen callback starts
// setInterval loops (scanner tick every 9 s, payer-cover refresh every 60 s).
// Here the listen callback runs inside a capture, so those setInterval calls
// are recorded instead of armed. The Durable Object alarm then calls runDue(),
// which runs every recorded loop whose interval has elapsed. Nothing else in
// the server changes: same handler, same state, same responses.
import { dispatchToHandler } from './http.mjs';
import { VirtualFs } from './virtual-fs.mjs';
import { WORKER_SOURCE_DIR } from './source-dir.mjs';

export const STATE_DIR = '/signal/state';

/** Env defaults that make the Worker answer exactly like the PC process. */
export const SIGNAL_ENV_DEFAULTS = Object.freeze({
  // The PC ran PORT=3099 HOST=127.0.0.1; /api/x402/health reports this bind.
  PORT: '3099',
  HOST: '127.0.0.1',
  PUBLIC_BASE_URL: 'https://signal.authichain.com',
  LOG_FILE: `${STATE_DIR}/night.log`,
  CHAIN_FILE: `${STATE_DIR}/night-chain.jsonl`,
  BOOK_FILE: `${STATE_DIR}/night-book.json`,
  // No LM Studio in the cloud; the scanner treats an unreachable LM as "ok".
  LM_STUDIO_URL: 'http://127.0.0.1:1234/v1/chat/completions',
  AGENTZ_COINBASE_CHALLENGE_PATH: `${STATE_DIR}/agentz-coinbase-challenge.json`,
  // Credentials come from Worker secrets, never from a file.
  PAYAI_ENV_FILE: `${STATE_DIR}/no-payer-env`,
});

/** Files an operator may import/export (relative to STATE_DIR). */
export const STATE_FILES = Object.freeze([
  'night-book.json',
  'night-book.paid.jsonl',
  'night-chain.jsonl',
  'night.log',
]);

// server.mjs reads four PC files by their literal Windows path. They change
// live answers: /.well-known/402index-verify.txt, /.well-known/agent-
// discovery-board.txt, `agentToolsVerify` in the discovery 402, and the
// treasury figures on /api/x402/ops. VirtualFs keys are plain strings, so the
// imported copies are stored under exactly those paths and the server code
// stays unchanged. They are a snapshot: whatever rewrote them on the PC does
// not run in the Worker.
export const PC_CLAIM_DIR = 'C:\\Users\\rac\\.grok\\long-running-background-tasks';
export const CLAIM_FILES = Object.freeze([
  'agent-tools-claim.json',
  'sarnai-claim.json',
  '402index-claim.json',
  'agentz-flywheel.json',
]);

/** Store path for an importable file name, or null when the name is not one. */
export function importPath(name) {
  if (STATE_FILES.includes(name)) return `${STATE_DIR}/${name}`;
  if (CLAIM_FILES.includes(name)) return `${PC_CLAIM_DIR}\\${name}`;
  return null;
}

export function applyEnvDefaults(target, env = {}) {
  for (const [key, value] of Object.entries(SIGNAL_ENV_DEFAULTS)) {
    const given = env[key] ?? target[key];
    target[key] = given === undefined || given === null || given === '' ? value : String(given);
  }
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && target[key] === undefined) target[key] = value;
  }
  return target;
}

/**
 * @param {object} o
 * @param {object} o.store              SqlStore (Durable Object) or MemoryStore (tests)
 * @param {string} o.terminalHtml       bundled signal/src/terminal.html
 * @param {() => Promise<unknown>} o.importServer  imports signal/src/server.mjs
 * @param {() => number} [o.now]
 */
export async function bootSignalApp({ store, terminalHtml, importServer, now = () => Date.now() }) {
  if (globalThis.__SIGNAL_RUNTIME__?.booted) throw new Error('Signal server already booted in this isolate');
  const vfs = new VirtualFs(store, {
    staticFiles: { [`${WORKER_SOURCE_DIR}/terminal.html`]: terminalHtml },
    now,
  });
  const loops = [];
  let handler = null;
  let errorHandler = null;
  let listenCallback = null;
  const runtime = {
    booted: false,
    fs: vfs,
    createServer(fn) {
      handler = fn;
      return {
        on(event, cb) { if (event === 'error') errorHandler = cb; return this; },
        listen(...args) {
          // node:http calls this back after the module has finished
          // evaluating (the callback uses consts declared below listen()).
          listenCallback = args.find((a) => typeof a === 'function') || null;
          return this;
        },
        close(cb) { if (typeof cb === 'function') cb(); return this; },
        address() { return { address: process.env.HOST, port: Number(process.env.PORT), family: 'IPv4' }; },
      };
    },
  };
  globalThis.__SIGNAL_RUNTIME__ = runtime;
  await importServer();
  if (!handler) throw new Error('server.mjs did not call http.createServer');
  if (listenCallback) captureIntervals(loops, listenCallback, now);
  runtime.booted = true;

  return {
    vfs,
    loops,
    fetch(request) {
      return dispatchToHandler(handler, request, { remoteAddress: '127.0.0.1' });
    },
    /** Run every captured loop whose interval has elapsed; returns ms until the next one. */
    async runDue() {
      const t = now();
      const due = loops.filter((loop) => t - loop.lastRun >= loop.ms);
      for (const loop of due) loop.lastRun = t;
      await Promise.allSettled(due.map((loop) => loop.run()));
      return nextDueIn(loops, now());
    },
    nextDueIn: () => nextDueIn(loops, now()),
    onError: (error) => errorHandler?.(error),
  };
}

function nextDueIn(loops, t) {
  if (!loops.length) return null;
  return Math.max(0, Math.min(...loops.map((loop) => loop.lastRun + loop.ms - t)));
}

// Record setInterval(fn, ms) calls made synchronously inside cb. Each loop's
// fn may return a promise (tick() is async); runDue awaits it, so an alarm
// does not finish while the scanner is still writing the book.
function captureIntervals(loops, cb, now) {
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = (fn, ms, ...args) => {
    const loop = { ms: Number(ms) || 0, lastRun: now(), run: async () => fn(...args) };
    loops.push(loop);
    return { loop, unref() { return this; }, ref() { return this; }, [Symbol.toPrimitive]: () => loops.indexOf(loop) + 1 };
  };
  try {
    cb();
  } finally {
    globalThis.setInterval = realSetInterval;
  }
}
