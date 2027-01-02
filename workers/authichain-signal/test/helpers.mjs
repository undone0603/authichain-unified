// Shared helpers for the Worker-path tests: mock Base RPC and facilitator on
// loopback, a real Node Signal process (the PC setup), and the same server
// booted in-process through the Worker runtime (VirtualFs + Fetch adapter).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MemoryStore } from '../src/runtime/memory-store.mjs';
import { STATE_DIR, bootSignalApp } from '../src/runtime/signal-app.mjs';
import { VirtualFs } from '../src/runtime/virtual-fs.mjs';

export const WORKER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SERVER = path.join(WORKER_DIR, 'signal', 'src', 'server.mjs');
export const TERMINAL_HTML = fs.readFileSync(path.join(WORKER_DIR, 'signal', 'src', 'terminal.html'), 'utf8');
export const LOOPBACK_ONLY = path.join(WORKER_DIR, 'signal', 'test', 'fixtures', 'loopback-only.mjs');

export const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
export const PAY_TO = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
export const BUYER = '0x2222222222222222222222222222222222222222';
export const pad = (a) => `0x${a.slice(2).padStart(64, '0')}`;

export function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

export async function freePort() {
  const probe = await listen(() => {});
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Mock Base RPC: every tx is a confirmed USDC transfer BUYER -> PAY_TO of `amountFor(tx)`. */
export async function mockRpc({ amountFor = () => 10000, blockSec = () => Math.floor(Date.now() / 1000) - 30 } = {}) {
  return listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let msg = {};
      try { msg = JSON.parse(body); } catch { /* empty */ }
      const reply = (result) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })); };
      if (msg.method === 'eth_blockNumber') return reply('0x65');
      if (msg.method === 'eth_getBlockByNumber') return reply({ number: '0x64', timestamp: `0x${blockSec().toString(16)}` });
      if (msg.method === 'eth_getTransactionReceipt') {
        const tx = msg.params?.[0];
        return reply({ status: '0x1', blockNumber: '0x64', transactionHash: tx, logs: [{ address: USDC, topics: [TRANSFER, pad(BUYER), pad(PAY_TO)], data: `0x${amountFor(tx).toString(16).padStart(64, '0')}` }] });
      }
      if (msg.method === 'eth_getCode') return reply(`0x6080604052${'5b'.repeat(400)}`);
      if (msg.method === 'eth_getStorageAt') return reply(`0x${'00'.repeat(32)}`);
      return reply('0x0');
    });
  });
}

/** Mock facilitator: /settle answers success with a fixed tx for the payer. */
export async function mockFacilitator({ tx = `0x${'ef'.repeat(32)}`, payer = BUYER } = {}) {
  const hits = [];
  const server = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      hits.push({ url: req.url, body });
      res.setHeader('content-type', 'application/json');
      if (req.url.endsWith('/settle')) res.end(JSON.stringify({ success: true, transaction: tx, network: 'eip155:8453', payer }));
      else if (req.url.endsWith('/verify')) res.end(JSON.stringify({ isValid: true, payer }));
      else res.end('{}');
    });
  });
  return { server, hits };
}

export function baseEnv({ rpcPort, facPort, dir }) {
  return {
    PUBLIC_BASE_URL: 'https://signal.authichain.com',
    PORT: '3099',
    HOST: '127.0.0.1',
    BASE_RPC_URL: `http://127.0.0.1:${rpcPort}`,
    X402_FACILITATOR_URL: `http://127.0.0.1:${facPort}`,
    LM_STUDIO_URL: 'http://127.0.0.1:9',
    CDP_API_KEY_ID: '',
    CDP_API_KEY_SECRET: '',
    PAYAI_ENV_FILE: path.join(dir, 'none.env'),
    AGENTZ_COINBASE_CHALLENGE_PATH: path.join(dir, 'coinbase-challenge.json'),
  };
}

export const CLAIM = (name) => `claim:${name}`;

export function seedFiles(seed = {}) {
  const startedAt = seed.startedAt ?? 1795236228741;
  return {
    'night-book.json': JSON.stringify({ startedAt, passes: {}, ...(seed.book || {}) }),
    ...(seed.chain ? { 'night-chain.jsonl': seed.chain } : {}),
    ...(seed.paid ? { 'night-book.paid.jsonl': seed.paid } : {}),
    ...(seed.claims || {}),
  };
}

/** The PC setup: node signal/src/server.mjs on loopback, state files in a temp dir. */
export async function startNodeServer({ env, files }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-node-'));
  const claimsDir = path.join(dir, 'claims');
  for (const [name, body] of Object.entries(files)) {
    const isClaim = name.startsWith('claim:');
    const target = isClaim
      ? path.join(claimsDir, name.slice('claim:'.length))
      : path.join(dir, name);
    if (isClaim) fs.mkdirSync(claimsDir, { recursive: true });
    fs.writeFileSync(target, body);
  }
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', pathToFileURL(LOOPBACK_ONLY).href, SERVER], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, ...env,
      PORT: String(port),
      PC_CLAIM_DIR: claimsDir,
      CHAIN_FILE: path.join(dir, 'night-chain.jsonl'),
      BOOK_FILE: path.join(dir, 'night-book.json'),
      LOG_FILE: path.join(dir, 'night.log'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/state`); if (r.ok) break; } catch { /* booting */ }
    await new Promise((r) => setTimeout(r, 100));
    if (i === 99) throw new Error(`node server did not start: ${stderr}`);
  }
  return {
    port,
    dir,
    request: (p, init = {}) => rawRequest(port, p, init),
    stop: () => { child.kill('SIGKILL'); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } },
  };
}

/**
 * HTTP to the Node server with the headers cloudflared adds (Host is the
 * public name, cf-connecting-ip is the buyer). fetch() cannot set Host.
 */
export function rawRequest(port, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { host: 'signal.authichain.com', 'cf-connecting-ip': '198.51.100.7', 'cf-ray': 'test', ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

let bootCount = 0;

/** The Worker setup, in-process: same server module over VirtualFs/MemoryStore. */
export async function startWorkerApp({ env, files, store = new MemoryStore() }) {
  const vfs = new VirtualFs(store);
  const claimsDir = `${STATE_DIR}/claims`;
  for (const [name, body] of Object.entries(files)) {
    const file = name.startsWith('claim:')
      ? `${claimsDir}/${name.slice('claim:'.length)}`
      : `${STATE_DIR}/${name}`;
    vfs.writeFileSync(file, body);
  }
  const saved = { ...process.env };
  Object.assign(process.env, env, {
    PC_CLAIM_DIR: claimsDir,
    CHAIN_FILE: `${STATE_DIR}/night-chain.jsonl`,
    BOOK_FILE: `${STATE_DIR}/night-book.json`,
    LOG_FILE: `${STATE_DIR}/night.log`,
  });
  delete globalThis.__SIGNAL_RUNTIME__;
  bootCount += 1;
  const app = await bootSignalApp({
    store,
    terminalHtml: TERMINAL_HTML,
    importServer: () => import(`${pathToFileURL(SERVER).href}?boot=${bootCount}`),
  });
  return {
    app,
    store,
    request: async (p, { method = 'GET', headers = {}, body } = {}) => {
      const res = await app.fetch(new Request(`https://signal.authichain.com${p}`, {
        method,
        headers: { host: 'signal.authichain.com', 'cf-connecting-ip': '198.51.100.7', 'cf-ray': 'test', ...headers },
        body,
        redirect: 'manual',
      }));
      const buf = Buffer.from(await res.arrayBuffer());
      return { status: res.status, headers: Object.fromEntries(res.headers), body: buf };
    },
    restoreEnv: () => {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    },
  };
}

/** Block every non-loopback fetch in this process (same rule as the upstream preload). */
export function loopbackOnlyFetch() {
  const real = globalThis.fetch;
  if (real.__loopbackOnly) return;
  const guarded = async (input, init) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') throw new Error(`loopback-only: blocked ${u.hostname}`);
    return real(input, init);
  };
  guarded.__loopbackOnly = true;
  globalThis.fetch = guarded;
}
