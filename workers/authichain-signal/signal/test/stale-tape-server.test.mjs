// End-to-end checks against a real server process on loopback with a mock
// Base RPC and a mock facilitator. No live host is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const PRE_BOOT_SEC = Math.floor(Date.now() / 1000) - 120; // fixed before any server boots

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const RECEIVER = '0x1111111111111111111111111111111111111111'; // test-only address
const BUYER = '0x2222222222222222222222222222222222222222';
const HOLDER = '0x3333333333333333333333333333333333333333';
const TX = '0x' + 'ab'.repeat(32);
const pad = (a) => '0x' + a.slice(2).padStart(64, '0');

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

let rpc; let fac; let child; let port; let dir; const facilitatorHits = [];

test.before(async () => {
  rpc = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let msg = {};
      try { msg = JSON.parse(body); } catch {}
      const reply = (result) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })); };
      if (msg.method === 'eth_blockNumber') return reply('0x65');
      // F8: the transfer block predates the stale window (boot time) and is a plausible
      // Base block time (F8-2 refuses 0, ancient or future timestamps), so F1(a) stays honoured.
      if (msg.method === 'eth_getBlockByNumber') return reply({ number: '0x64', timestamp: '0x' + PRE_BOOT_SEC.toString(16) });
      if (msg.method === 'eth_getTransactionReceipt') return reply({ status: '0x1', blockNumber: '0x64', logs: [{ address: USDC, topics: [TRANSFER, pad(BUYER), pad(RECEIVER)], data: '0x' + (10000).toString(16).padStart(64, '0') }] });
      return reply('0x0');
    });
  });
  fac = await listen((req, res) => { facilitatorHits.push(req.url); res.statusCode = 500; res.end('{}'); });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-stale-'));
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({ passes: { [HOLDER]: { until: Date.now() + 3_600_000, alphaCredits: 1, proof: '0x' + 'cd'.repeat(32) } } }));
  // F989-1: free port from the OS (listen on 0, read it back, release it), not a random range.
  const probe = await listen(() => {});
  port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  child = spawn(process.execPath, [path.resolve('src/server.mjs')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, PORT: String(port), HOST: '127.0.0.1',
      BASE_RPC_URL: `http://127.0.0.1:${rpc.address().port}`,
      X402_FACILITATOR_URL: `http://127.0.0.1:${fac.address().port}`,
      X402_RECEIVER: RECEIVER, PAYAI_ENV_FILE: path.join(dir, 'none.env'),
      LM_STUDIO_URL: 'http://127.0.0.1:9', CDP_API_KEY_ID: '', CDP_API_KEY_SECRET: '',
      CHAIN_FILE: path.join(dir, 'night-chain.jsonl'), BOOK_FILE: path.join(dir, 'night-book.json'), LOG_FILE: path.join(dir, 'log.txt'),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/state`); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});

test.after(() => {
  child?.kill('SIGKILL');
  rpc?.close(); fac?.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});

const sig = (from) => Buffer.from(JSON.stringify({ x402Version: 2, scheme: 'exact', payload: { signature: '0x' + '11'.repeat(65), authorization: { from, to: RECEIVER, value: '100000', validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce: '0x' + '22'.repeat(32) } } })).toString('base64');

test('F2: a pass holder with PAYMENT-SIGNATURE on /signal while stale gets 503 and nothing is settled', async () => {
  const r = await fetch(`http://127.0.0.1:${port}/api/x402/signal`, { headers: { 'PAYMENT-SIGNATURE': sig(HOLDER) } });
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('retry-after'), '900');
  assert.equal((await r.json()).closedReason, 'stale_tape');
  assert.equal(facilitatorHits.length, 0, 'facilitator never called');
});

test('F1(b) live: stale llms.txt, openapi, offer and /api/state carry no payment invitation', async () => {
  const llms = await (await fetch(`http://127.0.0.1:${port}/llms.txt`)).text();
  assert.match(llms, /Sales are paused: the tape is stale/);
  assert.equal(/Pay to |Settle with |Signal URL:|Tape pass:/.test(llms), false);
  const spec = await (await fetch(`http://127.0.0.1:${port}/openapi.json`)).json();
  assert.equal(spec.paths['/api/x402/signal'].get['x-payment-info'], undefined);
  const offer = await (await fetch(`http://127.0.0.1:${port}/offer`)).json();
  assert.equal(offer.amount, null);
  assert.equal(offer.signalQuote, null);
  const st = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
  assert.equal(st.signalQuote, null);
  assert.equal(st.pass, null, 'F6(a): no pass card while stale');
  assert.equal(st.offerAlpha, false);
  assert.equal(st.live?.pay ?? null, null);
  for (const [p, row] of Object.entries(spec.paths)) assert.equal(/Payable|Settle with|quote right now/.test(JSON.stringify(row)), false, p);
  const health = await (await fetch(`http://127.0.0.1:${port}/api/x402/health`)).json();
  assert.equal(health.amount, null, 'F5 live');
  assert.equal(health.next, null);
  assert.equal(health.open, false);
  assert.match(health.charge, /^Sales are paused: the tape is stale/);
  assert.equal(typeof health.ok, 'boolean');
  assert.equal(st.equity.voids, 0);
});

async function expectStaleRefusal(pathname, headers, label) {
  const before = facilitatorHits.length;
  const r = await fetch(`http://127.0.0.1:${port}${pathname}`, { headers });
  assert.equal(r.status, 503, label);
  assert.equal(r.headers.get('retry-after'), '900', label);
  const body = await r.json();
  assert.equal(body.closedReason, 'stale_tape', label);
  assert.equal(body.charged, false, label);
  assert.equal(facilitatorHits.length, before, `${label}: facilitator never called`);
}

test('CFA-953: an active pass holder sending a payment payload on /discovery or /pass while stale gets 503 and nothing settles', async () => {
  for (const p of ['/api/x402/discovery', '/api/x402/pass']) {
    await expectStaleRefusal(p, { 'PAYMENT-SIGNATURE': sig(HOLDER) }, `holder ${p} PAYMENT-SIGNATURE`);
    await expectStaleRefusal(p, { 'X-PAYMENT': sig(HOLDER) }, `holder ${p} X-PAYMENT`);
  }
});

test('CFA-953: a non-holder payment payload on /discovery or /pass while stale gets 503 and nothing settles', async () => {
  for (const p of ['/api/x402/discovery', '/api/x402/pass']) {
    await expectStaleRefusal(p, { 'PAYMENT-SIGNATURE': sig(BUYER) }, `buyer ${p}`);
  }
});

test('CFA-953: a payment payload with a tx hash riding along is still refused while stale (payload branch would settle first)', async () => {
  for (const p of ['/api/x402/signal', '/api/x402/discovery', '/api/x402/pass']) {
    await expectStaleRefusal(p, { 'PAYMENT-SIGNATURE': sig(HOLDER), 'X-Payment-Tx': TX }, `holder+tx ${p}`);
    await expectStaleRefusal(`${p}?tx=${TX}`, { 'PAYMENT-SIGNATURE': sig(BUYER) }, `buyer+?tx ${p}`);
  }
  assert.equal(facilitatorHits.length, 0);
});

test('N1: closed tier rows carry no pay link while stale (/api/state, /.well-known/x402, /offer)', async () => {
  const st = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
  assert.ok(Array.isArray(st.tiers) && st.tiers.length > 0);
  for (const row of st.tiers) { assert.equal(row.pay, null, `state ${row.sku}`); assert.equal(row.open, false); }
  const cat = await (await fetch(`http://127.0.0.1:${port}/.well-known/x402`)).json();
  for (const row of cat.tiers || []) assert.equal(row.pay, null, `catalog ${row.sku}`);
  const offer = await (await fetch(`http://127.0.0.1:${port}/offer`)).json();
  for (const row of offer.tiers || []) assert.equal(row.pay, null, `offer ${row.sku}`);
});

test('F1(a): an already-sent transfer is honoured with X-Payment-Tx and shows the tape age', async () => {
  const r = await fetch(`http://127.0.0.1:${port}/api/x402/discovery`, { headers: { 'X-Payment-Tx': TX } });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.ok(body.staleTape, 'staleTape block present');
  assert.deepEqual(Object.keys(body.staleTape).sort(), ['ageHours', 'cause', 'latestSignalAt', 'staleTapeHours']);
  assert.equal(body.staleTape.staleTapeHours, 24);
  assert.equal(facilitatorHits.length, 0);
});

test('CFA-953: across every stale request in this file the facilitator was never called', () => {
  assert.deepEqual(facilitatorHits, []);
});
