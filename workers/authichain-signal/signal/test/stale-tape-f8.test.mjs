// F8 (Research gate gate-signal-pr11-9542493b): while the tape is stale, a bare
// X-Payment-Tx is honoured only when the transfer's block time is before the
// stale window began. Real server processes on loopback with a mock Base RPC
// and a mock facilitator. No live host is contacted; all addresses are
// test-only placeholders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { staleTransferVerdict, staleWindowStartMs, STALE_TRANSFER_REFUSED_REASON } from '../src/x402.mjs';

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const RECEIVER = '0x1111111111111111111111111111111111111111'; // test-only address
const BUYER = '0x4444444444444444444444444444444444444444'; // test-only address
const TX_PRE = '0x' + 'a1'.repeat(32); // block 0x60, timestamp before boot
const TX_POST = '0x' + 'b2'.repeat(32); // block 0x61, timestamp after boot
const TX_LOOKUP_FAIL = '0x' + 'c3'.repeat(32); // block 0x62, eth_getBlockByNumber errors
const TX_FRESH = '0x' + 'd4'.repeat(32); // block 0x61, used on the fresh-tape server
const pad = (a) => '0x' + a.slice(2).padStart(64, '0');
const nowSec = () => Math.floor(Date.now() / 1000);
const PRE_BOOT_SEC = nowSec() - 120; // fixed before any server boots: before the stale window, plausible Base time
const TX_ZERO = '0x' + 'e5'.repeat(32); // block 0x63, timestamp 0
const TX_FUTURE = '0x' + 'f6'.repeat(32); // block 0x64, timestamp 1 h ahead
const TX_ANCIENT = '0x' + '17'.repeat(32); // block 0x66, timestamp 2 h ago
const TX_MISSING = '0x' + '28'.repeat(32); // block 0x67, no timestamp field
const TX_FLIP = '0x' + '39'.repeat(32); // block 0x68: lookup fails first, then a pre-boot time
const TX_CONC = '0x' + '4a'.repeat(32); // block 0x60 (pre-boot), sent 10x concurrently
const TX_RESTART = '0x' + '5b'.repeat(32); // block 0x61 (post-boot), refused, then booked after a fresh restart
let flipFailed = false;
const BLOCK_OF = { [TX_PRE]: '0x60', [TX_POST]: '0x61', [TX_LOOKUP_FAIL]: '0x62', [TX_FRESH]: '0x61', [TX_ZERO]: '0x63', [TX_FUTURE]: '0x64', [TX_ANCIENT]: '0x66', [TX_MISSING]: '0x67', [TX_FLIP]: '0x68', [TX_CONC]: '0x60', [TX_RESTART]: '0x61' };

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

const rpcCalls = [];
const facilitatorHits = [];
let rpc; let fac;
const servers = [];

async function startServer(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-f8-'));
  // Ask the OS for a free port (listen on 0, read it back, release it) instead of guessing in a small
  // random range that other test files also use; the full suite runs files in parallel.
  const probe = await listen(() => {});
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, [path.resolve('src/server.mjs')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, PORT: String(port), HOST: '127.0.0.1',
      BASE_RPC_URL: `http://127.0.0.1:${rpc.address().port}`,
      X402_FACILITATOR_URL: `http://127.0.0.1:${fac.address().port}`,
      X402_RECEIVER: RECEIVER, PAYAI_ENV_FILE: path.join(dir, 'none.env'),
      LM_STUDIO_URL: 'http://127.0.0.1:9', CDP_API_KEY_ID: '', CDP_API_KEY_SECRET: '',
      CHAIN_FILE: path.join(dir, 'night-chain.jsonl'), BOOK_FILE: path.join(dir, 'night-book.json'), LOG_FILE: path.join(dir, 'log.txt'),
      ...extraEnv,
    },
    stdio: 'ignore',
  });
  const srv = { dir, port, child, base: `http://127.0.0.1:${port}`, chain: path.join(dir, 'night-chain.jsonl') };
  servers.push(srv);
  let exited = false;
  child.once('exit', () => { exited = true; });
  // 60 s, not 10 s: a cold start under the full parallel suite can take far longer than when run alone.
  for (let i = 0; i < 600 && !exited; i += 1) {
    try { const r = await fetch(`${srv.base}/api/state`); if (r.ok) return srv; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(exited ? 'server exited before it started' : 'server did not start');
}

let stale; let fresh;

test.before(async () => {
  rpc = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let msg = {};
      try { msg = JSON.parse(body); } catch {}
      rpcCalls.push(msg.method);
      res.setHeader('content-type', 'application/json');
      const reply = (result) => res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      const fail = () => res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'block lookup failed' } }));
      if (msg.method === 'eth_blockNumber') return reply('0x70');
      if (msg.method === 'eth_getTransactionReceipt') {
        const tx = String(msg.params?.[0] || '').toLowerCase();
        const blockNumber = BLOCK_OF[tx];
        if (!blockNumber) return reply(null);
        return reply({ status: '0x1', blockNumber, logs: [{ address: USDC, topics: [TRANSFER, pad(BUYER), pad(RECEIVER)], data: '0x' + (10000).toString(16).padStart(64, '0') }] });
      }
      if (msg.method === 'eth_getBlockByNumber') {
        const n = msg.params?.[0];
        if (n === '0x60') return reply({ number: n, timestamp: '0x' + PRE_BOOT_SEC.toString(16) }); // before boot
        if (n === '0x61') return reply({ number: n, timestamp: '0x' + (nowSec() + 60).toString(16) }); // after boot (within the 5 min skew)
        if (n === '0x63') return reply({ number: n, timestamp: '0x0' });
        if (n === '0x64') return reply({ number: n, timestamp: '0x' + (nowSec() + 3600).toString(16) });
        if (n === '0x66') return reply({ number: n, timestamp: '0x' + (nowSec() - 7200).toString(16) });
        if (n === '0x67') return reply({ number: n });
        if (n === '0x68') {
          if (!flipFailed) { flipFailed = true; return fail(); }
          return reply({ number: n, timestamp: '0x' + PRE_BOOT_SEC.toString(16) });
        }
        return fail();
      }
      return reply('0x0');
    });
  });
  fac = await listen((req, res) => { facilitatorHits.push(req.url); res.statusCode = 500; res.end('{}'); });
  // Stale because no signal has cleared since boot (cause scanner_booting / no_signal → staleSince = boot time).
  stale = await startServer();
  // Guard off: the tape is never stale, so the pre-F8 bare-tx path runs unchanged.
  fresh = await startServer({ STALE_TAPE_HOURS: '0' });
});

test.after(() => {
  for (const s of servers) {
    s.child?.kill('SIGKILL');
    try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch {}
  }
  rpc?.close(); fac?.close();
});

function chainRows(srv) {
  try {
    return fs.readFileSync(srv.chain, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}
const paymentsFor = (srv, tx) => chainRows(srv).filter((r) => r.tag === 'PAYMENT' && r.meta?.tx === tx);
async function ledger(srv) {
  const st = await (await fetch(`${srv.base}/api/state`)).json();
  return { receipts: st.revenue.ledger.receipts, outside: st.revenue.ledger.outsideReceipts, stale: st.tapeStatus.stale, revenue: st.revenue };
}

test('F8 (a): a stale post-pause transfer gets 503, charged:false, revenue delta 0, no PAYMENT receipt, UNBOOKED_TRANSFER logged', async () => {
  const before = await ledger(stale);
  assert.equal(before.stale, true);
  for (const p of ['/api/x402/discovery', '/api/x402/signal', '/api/x402/pass']) {
    const r = await fetch(`${stale.base}${p}`, { headers: { 'X-Payment-Tx': TX_POST } });
    assert.equal(r.status, 503, p);
    assert.equal(r.headers.get('retry-after'), '900', p);
    const body = await r.json();
    assert.equal(body.closedReason, 'stale_tape', p);
    assert.equal(body.charged, false, p);
    assert.equal(body.reason, STALE_TRANSFER_REFUSED_REASON, p);
  }
  // ?tx= carrier too
  const q = await fetch(`${stale.base}/api/x402/discovery?tx=${TX_POST}`);
  assert.equal(q.status, 503);
  const after = await ledger(stale);
  assert.equal(after.receipts, before.receipts, 'no PAYMENT receipt');
  assert.equal(after.outside, before.outside, 'outside revenue unchanged');
  assert.deepEqual(after.revenue, before.revenue, 'revenue delta 0');
  assert.equal(paymentsFor(stale, TX_POST).length, 0);
  const unbooked = chainRows(stale).filter((r) => r.tag === 'UNBOOKED_TRANSFER' && r.meta?.tx === TX_POST);
  assert.equal(unbooked.length, 1, 'one UNBOOKED_TRANSFER per tx');
  assert.equal(unbooked[0].meta.from, BUYER);
  assert.equal(unbooked[0].meta.value, '10000');
  assert.ok(Date.parse(unbooked[0].meta.blockTime) >= Date.parse(unbooked[0].meta.staleSince));
  // Not added to paidTxs: a retry is refused the same way (503), not a 409 replay.
  const again = await fetch(`${stale.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_POST } });
  assert.equal(again.status, 503);
  assert.equal(facilitatorHits.length, 0);
});

test('F8 (b): a stale pre-pause transfer gets 200 with staleTape and is booked once', async () => {
  const before = await ledger(stale);
  const r = await fetch(`${stale.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_PRE } });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.ok(body.staleTape, 'staleTape block present');
  const after = await ledger(stale);
  assert.equal(after.receipts, before.receipts + 1);
  assert.equal(paymentsFor(stale, TX_PRE).length, 1);
  assert.equal(facilitatorHits.length, 0);
});

test('F8 (c): fresh tape is unchanged: a transfer of any block time is booked and no block lookup is made', async () => {
  const calls = rpcCalls.length;
  const before = await ledger(fresh);
  assert.equal(before.stale, false);
  const r = await fetch(`${fresh.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_FRESH } });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.staleTape, undefined);
  const after = await ledger(fresh);
  assert.equal(after.receipts, before.receipts + 1);
  assert.equal(paymentsFor(fresh, TX_FRESH).length, 1);
  assert.equal(rpcCalls.slice(calls).includes('eth_getBlockByNumber'), false);
});

test('F8 (d): a block lookup failure while stale gets 503 and is not booked', async () => {
  const before = await ledger(stale);
  const r = await fetch(`${stale.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_LOOKUP_FAIL } });
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('retry-after'), '900');
  const body = await r.json();
  assert.equal(body.charged, false);
  assert.match(body.reason, /Retry with the same X-Payment-Tx/);
  const after = await ledger(stale);
  assert.equal(after.receipts, before.receipts);
  assert.deepEqual(after.revenue, before.revenue);
  assert.equal(paymentsFor(stale, TX_LOOKUP_FAIL).length, 0);
  const rows = chainRows(stale).filter((x) => x.tag === 'UNBOOKED_LOOKUP_FAILED' && x.meta?.tx === TX_LOOKUP_FAIL);
  assert.equal(rows.length, 1, 'F8-3: a failed block lookup is logged as UNBOOKED_LOOKUP_FAILED with the tx');
  assert.equal(rows[0].meta.from, BUYER);
  assert.equal(rows[0].meta.refund, 'decision pending (Zac)');
});

test('F8 (e): reverting the check fails (a): the decision refuses post-pause transfers and the tx branch calls it before bookPayment', () => {
  const boot = Date.parse('2026-11-29T12:00:00Z');
  const staleNoSignal = { stale: true, cause: 'no_signal', latestSignalAt: null, staleTapeHours: 24 };
  // Decision: post-pause refused, pre-pause honoured, unreadable block refused, fresh honoured.
  const nowMs = boot + 60_000;
  assert.equal(staleTransferVerdict({ freshness: staleNoSignal, block: { timestamp: '0x' + ((boot + 1000) / 1000).toString(16) }, bootedAtMs: boot, nowMs }).honour, false);
  assert.equal(staleTransferVerdict({ freshness: staleNoSignal, block: { timestamp: '0x' + ((boot - 1000) / 1000).toString(16) }, bootedAtMs: boot, nowMs }).honour, true);
  // F8-2: 0, 1970, ancient, future, missing and garbage timestamps fail closed as lookup failures.
  for (const timestamp of ['0x0', 0, '0x1', '0x' + ((boot - 7_200_000) / 1000).toString(16), '0x' + ((boot + 3_600_000) / 1000).toString(16), undefined, 'zz']) {
    const v = staleTransferVerdict({ freshness: staleNoSignal, block: { timestamp }, bootedAtMs: boot, nowMs });
    assert.equal(v.honour, false, `timestamp ${timestamp}`);
    assert.equal(v.lookupFailed, true, `timestamp ${timestamp}`);
  }
  assert.equal(staleTransferVerdict({ freshness: staleNoSignal, block: null, bootedAtMs: boot }).honour, false);
  assert.equal(staleTransferVerdict({ freshness: staleNoSignal, lookupFailed: true, bootedAtMs: boot }).honour, false);
  assert.equal(staleTransferVerdict({ freshness: { stale: false }, block: null }).honour, true);
  // staleSince per cause.
  const sig = '2026-11-28T00:00:00.000Z';
  assert.equal(staleWindowStartMs({ stale: true, cause: 'signal_older_than_limit', latestSignalAt: sig, staleTapeHours: 24 }, { bootedAtMs: boot }), Date.parse(sig) + 24 * 3_600_000);
  // F8-1: restart while already stale: the window starts at latestSignalAt + hours, not at the new boot.
  const staleBooting = { stale: true, cause: 'scanner_booting', latestSignalAt: sig, staleTapeHours: 24 };
  assert.equal(staleWindowStartMs(staleBooting, { bootedAtMs: boot }), Date.parse(sig) + 24 * 3_600_000);
  assert.equal(staleTransferVerdict({ freshness: staleBooting, block: { timestamp: '0x' + ((boot - 600_000) / 1000).toString(16) }, bootedAtMs: boot, nowMs }).honour, false, 'a stale-period transfer sent before the restart is refused');
  // Restart while the persisted signal was still fresh: the window starts at boot.
  const freshSig = '2026-11-29T06:00:00.000Z';
  assert.equal(staleWindowStartMs({ stale: true, cause: 'scanner_booting', latestSignalAt: freshSig, staleTapeHours: 24 }, { bootedAtMs: boot }), boot);
  assert.equal(staleWindowStartMs(staleNoSignal, { bootedAtMs: boot }), boot);
  // Wiring: in handlePaid's bare-tx branch the F8 check sits between assessUsdcPayment and bookPayment.
  const src = fs.readFileSync(path.resolve('src/server.mjs'), 'utf8');
  const start = src.indexOf("rpcCall('eth_getTransactionReceipt'");
  const end = src.indexOf('bookPayment({ payer: verdict.from', start);
  assert.ok(start > 0 && end > start, 'bare-tx branch found');
  const branch = src.slice(start, end);
  assert.match(branch, /staleTransferVerdict\(/);
  assert.match(branch, /if \(!f8\.honour\) \{\s*refuseStaleTransfer\([^)]*\);\s*return;/);
});

test('F8-2 (f): while stale, a block timestamp of 0, missing, 2 h old or 1 h ahead is refused, not booked, and logged UNBOOKED_LOOKUP_FAILED', async () => {
  const before = await ledger(stale);
  for (const tx of [TX_ZERO, TX_MISSING, TX_ANCIENT, TX_FUTURE]) {
    const r = await fetch(`${stale.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': tx } });
    assert.equal(r.status, 503, tx);
    const body = await r.json();
    assert.equal(body.charged, false, tx);
    assert.equal(paymentsFor(stale, tx).length, 0, tx);
    assert.equal(chainRows(stale).filter((x) => x.tag === 'UNBOOKED_LOOKUP_FAILED' && x.meta?.tx === tx).length, 1, tx);
  }
  const after = await ledger(stale);
  assert.deepEqual(after.revenue, before.revenue);
  assert.equal(facilitatorHits.length, 0);
});

test('F8-4 (g): a tx booked after an earlier unbooked entry logs BOOKED_AFTER_UNBOOKED with the tx', async () => {
  const r1 = await fetch(`${stale.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_FLIP } });
  assert.equal(r1.status, 503);
  assert.equal(chainRows(stale).filter((x) => x.tag === 'UNBOOKED_LOOKUP_FAILED' && x.meta?.tx === TX_FLIP).length, 1);
  const r2 = await fetch(`${stale.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_FLIP } });
  assert.equal(r2.status, 200);
  assert.equal(paymentsFor(stale, TX_FLIP).length, 1);
  const rows = chainRows(stale).filter((x) => x.tag === 'BOOKED_AFTER_UNBOOKED' && x.meta?.tx === TX_FLIP);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].meta.earlierTag, 'UNBOOKED_LOOKUP_FAILED');
});

test('F8-4 (h): the unbooked record survives a restart: refused while stale, booked after a fresh restart, BOOKED_AFTER_UNBOOKED logged', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-f8-restart-'));
  const files = { CHAIN_FILE: path.join(dir, 'chain.jsonl'), BOOK_FILE: path.join(dir, 'book.json'), LOG_FILE: path.join(dir, 'log.txt') };
  const a = await startServer(files);
  const r1 = await fetch(`${a.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_RESTART } });
  assert.equal(r1.status, 503);
  a.child.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 200));
  const b = await startServer({ ...files, STALE_TAPE_HOURS: '0' });
  const r2 = await fetch(`${b.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_RESTART } });
  assert.equal(r2.status, 200);
  const rows = fs.readFileSync(files.CHAIN_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(rows.filter((x) => x.tag === 'UNBOOKED_TRANSFER' && x.meta?.tx === TX_RESTART).length, 1);
  assert.equal(rows.filter((x) => x.tag === 'PAYMENT' && x.meta?.tx === TX_RESTART).length, 1);
  assert.equal(rows.filter((x) => x.tag === 'BOOKED_AFTER_UNBOOKED' && x.meta?.tx === TX_RESTART).length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('F8-5 (i): ten concurrent requests with one honoured transfer book it exactly once', async () => {
  const rs = await Promise.all(Array.from({ length: 10 }, () => fetch(`${stale.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_CONC } })));
  const codes = rs.map((r) => r.status);
  assert.equal(codes.filter((c) => c === 200).length, 1, `statuses ${codes}`);
  assert.equal(paymentsFor(stale, TX_CONC).length, 1);
});
