// Refused raw X-Payment-Tx / ?tx= logging (Zac option (a), Nov 30 2026).
// Log-only: a REFUSED_TRANSFER row is written only when the receipt shows a
// Base USDC Transfer to payTo. Malformed, not-found, RPC-fail, wrong-payTo
// and replay requests write nothing. Does not settle, book, or change status/body. Real server processes on loopback with
// a mock Base RPC and a mock facilitator. No live host is contacted; all
// addresses are test-only placeholders.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DISCOVERY_AMOUNT, PASS_AMOUNT } from '../src/x402.mjs';
import {
  claimedUsdcTransfer,
  rememberRefused,
  sanitizeLogText,
  sanitizeLogToken,
  REFUSED_TX_CAP,
} from '../src/refused-log.mjs';

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const RECEIVER = '0x1111111111111111111111111111111111111111'; // test-only address
const BUYER = '0x4444444444444444444444444444444444444444'; // test-only address
const OTHER = '0x2222222222222222222222222222222222222222'; // test-only address
const pad = (a) => '0x' + a.slice(2).padStart(64, '0');
const hexAmount = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const TX_OK = '0x' + 'a1'.repeat(32);           // 10000 to payTo — books on /discovery
const TX_WRONG_AMT = '0x' + 'b2'.repeat(32);    // 50000 to payTo — refused on /discovery
const TX_BELOW = '0x' + 'c3'.repeat(32);        // 5000 to payTo — refused
const TX_WRONG_TO = '0x' + 'd4'.repeat(32);     // 10000 to OTHER
const TX_MISSING = '0x' + 'e5'.repeat(32);      // no receipt
const TX_RPC_FAIL = '0x' + 'f6'.repeat(32);     // eth_getTransactionReceipt errors
const TX_PASS = '0x' + '17'.repeat(32);         // 100000 to payTo — books on /pass, refused on /discovery


const padTopic = (a) => '0x' + a.slice(2).padStart(64, '0');

test('claimedUsdcTransfer uses only a USDC transfer to payTo; otherwise no claim', () => {
  const payTo = RECEIVER;
  const toPayTo = { address: USDC, topics: [TRANSFER, padTopic(BUYER), padTopic(RECEIVER)], data: hexAmount('50000') };
  const toOther = { address: USDC, topics: [TRANSFER, padTopic(BUYER), padTopic(OTHER)], data: hexAmount('10000') };
  assert.deepEqual(claimedUsdcTransfer({ logs: [toPayTo] }, payTo), { from: BUYER, to: RECEIVER, value: '50000' });
  assert.equal(claimedUsdcTransfer({ logs: [toOther] }, payTo), null);
  assert.deepEqual(claimedUsdcTransfer({ logs: [toOther, toPayTo] }, payTo), { from: BUYER, to: RECEIVER, value: '50000' });
  assert.equal(claimedUsdcTransfer({ logs: [] }, payTo), null);
  assert.equal(claimedUsdcTransfer(null, payTo), null);
});

test('sanitizeLogToken hex-encodes control characters and leaves a tx hash readable', () => {
  const hash = TX_OK;
  assert.equal(sanitizeLogToken(hash), hash);
  const raw = `not-a-hash${String.fromCharCode(27)}[31m`;
  const encoded = sanitizeLogToken(raw);
  assert.equal(encoded.includes(String.fromCharCode(27)), false);
  assert.match(encoded, /\\x1b/);
  assert.equal(sanitizeLogText(`ok${String.fromCharCode(27)}text`), 'ok\\x1btext');
  assert.equal(sanitizeLogText('quoting exactly 10000 (discovery)'), 'quoting exactly 10000 (discovery)');
});

test('rememberRefused caps the dedupe set and evicts the oldest key', () => {
  const set = new Set();
  for (let i = 0; i < 5; i += 1) rememberRefused(set, `k${i}`, 3);
  assert.equal(set.size, 3);
  assert.equal(set.has('k0'), false);
  assert.equal(set.has('k1'), false);
  assert.equal(set.has('k2'), true);
  assert.equal(set.has('k4'), true);
  rememberRefused(set, 'k2', 3); // refresh
  rememberRefused(set, 'k5', 3);
  assert.equal(set.has('k2'), true);
  assert.equal(set.has('k3'), false);
  assert.equal(set.size, 3);
  assert.equal(REFUSED_TX_CAP, 1024);
});

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

const facilitatorHits = [];
let rpc;
let fac;
const servers = [];

function receiptFor(tx) {
  const blockNumber = '0x60';
  if (tx.startsWith('0x5ca1')) {
    // replay-flood fixture: 1 atomic unit of USDC to payTo per tx
    return { status: '0x1', blockNumber, logs: [{ address: USDC, topics: [TRANSFER, pad(BUYER), pad(RECEIVER)], data: hexAmount('1') }] };
  }
  if (tx === TX_OK) {
    return { status: '0x1', blockNumber, logs: [{ address: USDC, topics: [TRANSFER, pad(BUYER), pad(RECEIVER)], data: hexAmount(DISCOVERY_AMOUNT) }] };
  }
  if (tx === TX_WRONG_AMT) {
    return { status: '0x1', blockNumber, logs: [{ address: USDC, topics: [TRANSFER, pad(BUYER), pad(RECEIVER)], data: hexAmount('50000') }] };
  }
  if (tx === TX_BELOW) {
    return { status: '0x1', blockNumber, logs: [{ address: USDC, topics: [TRANSFER, pad(BUYER), pad(RECEIVER)], data: hexAmount('5000') }] };
  }
  if (tx === TX_WRONG_TO) {
    return { status: '0x1', blockNumber, logs: [{ address: USDC, topics: [TRANSFER, pad(BUYER), pad(OTHER)], data: hexAmount(DISCOVERY_AMOUNT) }] };
  }
  if (tx === TX_PASS) {
    return { status: '0x1', blockNumber, logs: [{ address: USDC, topics: [TRANSFER, pad(BUYER), pad(RECEIVER)], data: hexAmount(PASS_AMOUNT) }] };
  }
  return null;
}

async function startServer(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-refused-'));
  // F989-1: ask the OS for a free port (listen on 0, read it back, release it) instead of a random range.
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
      STALE_TAPE_HOURS: '0',
      ...extraEnv,
    },
    stdio: 'ignore',
  });
  const srv = { dir, port, child, base: `http://127.0.0.1:${port}`, chain: path.join(dir, 'night-chain.jsonl') };
  servers.push(srv);
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(`${srv.base}/api/state`); if (r.ok) return srv; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

let shop;

test.before(async () => {
  rpc = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let msg = {};
      try { msg = JSON.parse(body); } catch {}
      res.setHeader('content-type', 'application/json');
      const reply = (result) => res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      const fail = () => res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'rpc failed' } }));
      if (msg.method === 'eth_blockNumber') return reply('0x70');
      if (msg.method === 'eth_getTransactionReceipt') {
        const tx = String(msg.params?.[0] || '').toLowerCase();
        if (tx === TX_RPC_FAIL) return fail();
        return reply(receiptFor(tx));
      }
      if (msg.method === 'eth_getBlockByNumber') {
        return reply({ number: msg.params?.[0], timestamp: '0x1' });
      }
      return reply('0x0');
    });
  });
  fac = await listen((req, res) => {
    facilitatorHits.push(req.url);
    res.statusCode = 500;
    res.end('{}');
  });
  shop = await startServer();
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
const refusedFor = (srv, tx) => chainRows(srv).filter((r) => r.tag === 'REFUSED_TRANSFER' && (r.meta?.tx === tx || r.meta?.rawTx === tx));
async function ledger(srv) {
  const st = await (await fetch(`${srv.base}/api/state`)).json();
  return { receipts: st.revenue.ledger.receipts, outside: st.revenue.ledger.outsideReceipts, revenue: st.revenue, logs: st.logs };
}

function assertRefusedShape(row, { tx, claimedAmount, quotedAmount, resource, reasonIncludes }) {
  assert.equal(row.tag, 'REFUSED_TRANSFER');
  assert.equal(row.rightNote, 'not booked');
  assert.equal(row.meta.tx, tx);
  assert.equal(row.meta.claimedAmount, claimedAmount);
  assert.equal(row.meta.quotedAmount, quotedAmount);
  assert.equal(row.meta.resource, resource);
  assert.ok(row.iso && !Number.isNaN(Date.parse(row.iso)), 'ISO time');
  assert.match(String(row.meta.reason || ''), reasonIncludes);
  if (claimedAmount) {
    assert.equal(row.meta.from, BUYER);
    assert.equal(row.meta.refund, 'pending');
  }
}

test('wrong amount: 50000 on /discovery is 402, REFUSED_TRANSFER logged, 0 books, 0 settles', async () => {
  const before = await ledger(shop);
  const facBefore = facilitatorHits.length;
  const r = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_WRONG_AMT } });
  const body = await r.json();
  assert.equal(r.status, 402);
  assert.equal(body.success, undefined);
  assert.equal(paymentsFor(shop, TX_WRONG_AMT).length, 0);
  const after = await ledger(shop);
  assert.equal(after.receipts, before.receipts, 'no PAYMENT receipt');
  assert.deepEqual(after.revenue.usdcIn, before.revenue.usdcIn, 'revenue unchanged');
  assert.equal(facilitatorHits.length, facBefore, 'facilitator was not called');
  const rows = refusedFor(shop, TX_WRONG_AMT);
  assert.equal(rows.length, 1);
  assertRefusedShape(rows[0], {
    tx: TX_WRONG_AMT,
    claimedAmount: '50000',
    quotedAmount: DISCOVERY_AMOUNT,
    resource: `http://127.0.0.1:${shop.port}/api/x402/discovery`,
    reasonIncludes: /quoting exactly 10000/,
  });
});

test('below-quote transfer to payTo is logged; a transfer to a different address writes no row; not-found writes no row', async () => {
  const before = await ledger(shop);
  const below = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_BELOW } });
  assert.equal(below.status, 402);
  const wrongTo = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_WRONG_TO } });
  assert.equal(wrongTo.status, 402);
  const missing = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_MISSING } });
  assert.equal(missing.status, 402);
  const after = await ledger(shop);
  assert.equal(after.receipts, before.receipts);
  assert.equal(paymentsFor(shop, TX_BELOW).length, 0);
  assert.equal(paymentsFor(shop, TX_WRONG_TO).length, 0);
  assert.equal(paymentsFor(shop, TX_MISSING).length, 0);

  const belowRow = refusedFor(shop, TX_BELOW);
  assert.equal(belowRow.length, 1);
  assertRefusedShape(belowRow[0], {
    tx: TX_BELOW,
    claimedAmount: '5000',
    quotedAmount: DISCOVERY_AMOUNT,
    resource: `http://127.0.0.1:${shop.port}/api/x402/discovery`,
    reasonIncludes: /quoting exactly 10000|not booked/,
  });

  assert.equal(refusedFor(shop, TX_WRONG_TO).length, 0, 'USDC to a different address is not a refund-pending row');
  assert.equal(refusedFor(shop, TX_MISSING).length, 0, 'not-found writes no row');
});

test('exact-match 10000 on /discovery books once; retry is 409 and writes no REFUSED row, still 1 PAYMENT', async () => {
  const before = await ledger(shop);
  const ok = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_OK } });
  assert.equal(ok.status, 200);
  const okBody = await ok.json();
  assert.equal(okBody.sku, 'discovery');
  assert.equal(okBody.tx, TX_OK);
  assert.equal(paymentsFor(shop, TX_OK).length, 1);
  const mid = await ledger(shop);
  assert.equal(mid.receipts, before.receipts + 1);
  assert.equal(refusedFor(shop, TX_OK).length, 0, 'a booked transfer is not logged as refused');

  const retry = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_OK } });
  assert.equal(retry.status, 409);
  const retryBody = await retry.json();
  assert.equal(retryBody.error, 'payment_proof_already_used');
  assert.equal(paymentsFor(shop, TX_OK).length, 1, 'still one book');
  const after = await ledger(shop);
  assert.equal(after.receipts, mid.receipts);
  assert.equal(refusedFor(shop, TX_OK).length, 0, 'replay writes no REFUSED_TRANSFER row');
});

test('same refusal is logged once; ?tx= and a second header retry do not add a row', async () => {
  const first = refusedFor(shop, TX_WRONG_AMT).length;
  assert.equal(first, 1);
  const again = await fetch(`${shop.base}/api/x402/discovery?tx=${TX_WRONG_AMT}`);
  assert.equal(again.status, 402);
  const third = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_WRONG_AMT } });
  assert.equal(third.status, 402);
  assert.equal(refusedFor(shop, TX_WRONG_AMT).length, 1, 'once per tx+resource+reason');
  assert.equal(paymentsFor(shop, TX_WRONG_AMT).length, 0);
});

test('the same transfer refused on two URLs gets two rows; neither is booked', async () => {
  const beforePay = paymentsFor(shop, TX_WRONG_AMT).length;
  assert.equal(refusedFor(shop, TX_WRONG_AMT).length, 1);
  const pass = await fetch(`${shop.base}/api/x402/pass`, { headers: { 'X-Payment-Tx': TX_WRONG_AMT } });
  assert.equal(pass.status, 402);
  const rows = refusedFor(shop, TX_WRONG_AMT);
  assert.equal(rows.length, 2);
  const resources = new Set(rows.map((r) => r.meta.resource));
  assert.equal(resources.has(`http://127.0.0.1:${shop.port}/api/x402/discovery`), true);
  assert.equal(resources.has(`http://127.0.0.1:${shop.port}/api/x402/pass`), true);
  for (const row of rows) {
    assert.equal(row.meta.claimedAmount, '50000');
    assert.ok(row.iso && !Number.isNaN(Date.parse(row.iso)));
  }
  assert.equal(rows.find((r) => String(r.meta.resource).endsWith('/api/x402/pass')).meta.quotedAmount, PASS_AMOUNT);
  assert.equal(paymentsFor(shop, TX_WRONG_AMT).length, beforePay);
});

test('exact 100000 on /pass books and is not logged as refused', async () => {
  const before = await ledger(shop);
  const r = await fetch(`${shop.base}/api/x402/pass`, { headers: { 'X-Payment-Tx': TX_PASS } });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.sku, 'pass');
  assert.equal(body.tx, TX_PASS);
  const after = await ledger(shop);
  assert.equal(after.receipts, before.receipts + 1);
  assert.equal(paymentsFor(shop, TX_PASS).length, 1);
  // earlier /discovery and /signal refusals remain; no new refused row for /pass
  const passRefused = chainRows(shop).filter((row) => row.tag === 'REFUSED_TRANSFER' && row.meta?.tx === TX_PASS && String(row.meta?.resource || '').endsWith('/api/x402/pass'));
  assert.equal(passRefused.length, 0);
});

test('invalid X-Payment-Tx format is 402 and writes no REFUSED_TRANSFER row', async () => {
  const before = await ledger(shop);
  const raw = 'not-a-tx-hash';
  const r = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': raw } });
  assert.equal(r.status, 402);
  const bodyText = JSON.stringify(await r.json());
  assert.match(bodyText, /not a 0x-prefixed 32-byte/);
  const after = await ledger(shop);
  assert.equal(after.receipts, before.receipts);
  assert.equal(refusedFor(shop, raw).length, 0);
});

test('RPC verify failure is 402, writes no row, and does not call the facilitator', async () => {
  const facBefore = facilitatorHits.length;
  const before = await ledger(shop);
  const r = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX_RPC_FAIL } });
  assert.equal(r.status, 402);
  const after = await ledger(shop);
  assert.equal(after.receipts, before.receipts);
  assert.equal(paymentsFor(shop, TX_RPC_FAIL).length, 0);
  assert.equal(facilitatorHits.length, facBefore, 'bare-tx path does not settle via facilitator');
  assert.equal(refusedFor(shop, TX_RPC_FAIL).length, 0);
});

test('a PAYMENT-SIGNATURE refusal is not logged as REFUSED_TRANSFER', async () => {
  const before = chainRows(shop).filter((r) => r.tag === 'REFUSED_TRANSFER').length;
  const r = await fetch(`${shop.base}/api/x402/discovery`, {
    headers: { 'PAYMENT-SIGNATURE': Buffer.from(JSON.stringify({
      accepted: { amount: '50000' },
      payload: { authorization: { value: '50000' } },
    }), 'utf8').toString('base64') },
  });
  assert.equal(r.status, 402);
  const after = chainRows(shop).filter((r) => r.tag === 'REFUSED_TRANSFER').length;
  assert.equal(after, before, 'signature-path refusals are not raw-transfer rows');
});

test('a 500-junk-request loop writes 0 REFUSED_TRANSFER rows', async () => {
  const beforeRows = chainRows(shop).filter((r) => r.tag === 'REFUSED_TRANSFER').length;
  const beforeLedger = await ledger(shop);
  const jobs = [];
  for (let i = 0; i < 250; i += 1) {
    jobs.push(fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': `junk-${i}` } }));
  }
  for (let i = 0; i < 250; i += 1) {
    const hash = '0x99' + i.toString(16).padStart(62, '0');
    jobs.push(fetch(`${shop.base}/api/x402/discovery?tx=${hash}`));
  }
  const results = await Promise.all(jobs);
  assert.equal(results.length, 500);
  for (const r of results) {
    assert.equal(r.status, 402, 'junk must not book');
    await r.arrayBuffer();
  }
  const afterRows = chainRows(shop).filter((r) => r.tag === 'REFUSED_TRANSFER').length;
  const afterLedger = await ledger(shop);
  assert.equal(afterRows, beforeRows, 'junk requests must not append REFUSED_TRANSFER rows');
  assert.equal(afterLedger.receipts, beforeLedger.receipts);
});

test('control characters in raw ?tx= are encoded and never reach log.txt or the chain raw', async () => {
  const esc = String.fromCharCode(27);
  const raw = `${esc}[31mnot-a-hash`;
  const r = await fetch(`${shop.base}/api/x402/discovery?tx=${encodeURIComponent(raw)}`);
  assert.equal(r.status, 402);
  await r.arrayBuffer();
  const chain = fs.existsSync(shop.chain) ? fs.readFileSync(shop.chain, 'utf8') : '';
  const log = fs.existsSync(path.join(shop.dir, 'log.txt')) ? fs.readFileSync(path.join(shop.dir, 'log.txt'), 'utf8') : '';
  assert.equal(chain.includes(esc), false, 'ESC must not appear in the chain');
  assert.equal(log.includes(esc), false, 'ESC must not appear in log.txt');
  assert.equal(refusedFor(shop, raw).length, 0);
  assert.equal(sanitizeLogToken(raw).includes(esc), false);
  assert.match(sanitizeLogToken(raw), /\\x1b/);
});

test('more than 1024 small transfers to payTo: replaying them writes no new rows (no dedupe eviction)', async () => {
  const txs = Array.from({ length: 1100 }, (_, i) => '0x5ca1' + i.toString(16).padStart(60, '0'));
  const refusedCount = () => chainRows(shop).filter((r) => r.tag === 'REFUSED_TRANSFER').length;
  const start = refusedCount();
  for (const tx of txs) await (await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': tx } })).arrayBuffer();
  const afterFirst = refusedCount();
  assert.equal(afterFirst - start, txs.length, 'each real transfer to payTo is logged once');
  for (const tx of txs) await (await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': tx } })).arrayBuffer();
  assert.equal(refusedCount(), afterFirst, 'free replays must not re-append rows');
});
