// Money paths through the Worker runtime: facilitator settle, raw-transfer
// X-Payment-Tx, replay refusal, and that all of it survives a restart (a new
// Durable Object instance over the same storage). Loopback mocks only.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { MemoryStore } from '../src/runtime/memory-store.mjs';
import { STATE_DIR } from '../src/runtime/signal-app.mjs';
import { VirtualFs } from '../src/runtime/virtual-fs.mjs';
import {
  BUYER, PAY_TO, USDC, baseEnv, loopbackOnlyFetch, mockFacilitator, mockRpc, seedFiles, startWorkerApp,
} from './helpers.mjs';

loopbackOnlyFetch();

const SETTLED_TX = `0x${'ef'.repeat(32)}`;
const RAW_TX = `0x${'ab'.repeat(32)}`;
const TOKEN = '0x4444444444444444444444444444444444444444';

function signature(value, to = PAY_TO) {
  const now = Math.floor(Date.now() / 1000);
  return Buffer.from(JSON.stringify({
    x402Version: 2,
    scheme: 'exact',
    network: 'eip155:8453',
    accepted: { scheme: 'exact', network: 'eip155:8453', amount: value, payTo: to, asset: USDC },
    payload: {
      signature: `0x${crypto.randomBytes(65).toString('hex')}`,
      authorization: { from: BUYER, to, value, validAfter: String(now - 60), validBefore: String(now + 600), nonce: `0x${crypto.randomBytes(32).toString('hex')}` },
    },
  })).toString('base64');
}

test('worker: paid verdict settles once, raw transfer books, replays refused, state survives a restart', async () => {
  const rpc = await mockRpc();
  const fac = await mockFacilitator({ tx: SETTLED_TX });
  const env = { ...baseEnv({ rpcPort: rpc.address().port, facPort: fac.server.address().port, dir: '/nonexistent' }), STALE_TAPE_HOURS: '0' };
  const store = new MemoryStore();
  let shop = await startWorkerApp({ env, files: seedFiles(), store });
  try {
    // Unpaid: a 402 quote for 50000 to the treasury, nothing settled.
    const quote = await shop.request(`/api/x402/token-verdict?token=${TOKEN}`);
    assert.equal(quote.status, 402);
    assert.equal(quote.headers['x-payment-amount'], '50000');
    assert.equal(quote.headers['x-payment-receiver'], PAY_TO);
    const required = JSON.parse(Buffer.from(quote.headers['payment-required'], 'base64').toString('utf8'));
    assert.equal(required.accepts[0].payTo, PAY_TO);
    assert.equal(required.accepts[0].network, 'eip155:8453');
    assert.equal(required.accepts[0].asset, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913');
    assert.equal(fac.hits.length, 0);

    // Paid: facilitator settles once, the verdict is real bytecode analysis.
    const paid = await shop.request(`/api/x402/token-verdict?token=${TOKEN}`, { headers: { 'payment-signature': signature('50000') } });
    assert.equal(paid.status, 200, paid.body.toString());
    const body = JSON.parse(paid.body);
    assert.equal(body.sku, 'verdict');
    assert.equal(body.verdict.token, TOKEN);
    assert.equal(body.verdict.verdict, 'PASS');
    assert.ok(paid.headers['payment-response'], 'PAYMENT-RESPONSE header on the paid answer');
    assert.equal(fac.hits.filter((h) => h.url.endsWith('/settle')).length, 1);

    // Raw transfer fallback on /api/x402/discovery: confirmed on the mock RPC.
    const raw = await shop.request('/api/x402/discovery', { headers: { 'x-payment-tx': RAW_TX } });
    assert.equal(raw.status, 200, raw.body.toString());
    const rawBody = JSON.parse(raw.body);
    assert.equal(rawBody.sku, 'discovery');
    assert.ok(Array.isArray(rawBody.signal?.tape), 'tape delivered');
    const replay = await shop.request('/api/x402/discovery', { headers: { 'x-payment-tx': RAW_TX } });
    assert.equal(replay.status, 409);

    // The paid ledger and chain are in storage, not in memory only.
    const vfs = new VirtualFs(store);
    const ledger = vfs.readFileSync(`${STATE_DIR}/night-book.paid.jsonl`, 'utf8');
    assert.ok(ledger.includes(SETTLED_TX));
    assert.ok(ledger.includes(RAW_TX));
    const before = JSON.parse((await shop.request('/api/verify')).body);
    assert.equal(before.valid, true);
    shop.restoreEnv();

    // Restart: a fresh boot over the same storage (Durable Object eviction or redeploy).
    shop = await startWorkerApp({ env, files: {}, store });
    const again = await shop.request('/api/x402/discovery', { headers: { 'x-payment-tx': RAW_TX } });
    assert.equal(again.status, 409, 'replay protection survives the restart');
    const after = JSON.parse((await shop.request('/api/verify')).body);
    assert.equal(after.valid, true);
    assert.ok(after.count >= before.count + 1, 'chain kept and extended by the BOOT receipt');
    const state = JSON.parse((await shop.request('/api/state')).body);
    assert.equal(JSON.stringify(state).includes(BUYER), false, 'no payer address on /api/state');
    // Revenue is rebuilt from the stored receipt chain: both sales are counted.
    const quoteAfter = JSON.parse((await shop.request('/api/x402/signal')).body);
    assert.equal(quoteAfter.till.payments, 2, JSON.stringify(quoteAfter.till));
    assert.equal(quoteAfter.till.usdcInTotal, 60000);
  } finally {
    shop.restoreEnv();
    rpc.close();
    fac.server.close();
  }
});

test('worker: setInterval loops are captured and run from the alarm hook', async () => {
  const rpc = await mockRpc();
  const fac = await mockFacilitator();
  const env = baseEnv({ rpcPort: rpc.address().port, facPort: fac.server.address().port, dir: '/nonexistent' });
  let t = Date.now();
  const shop = await startWorkerApp({ env, files: seedFiles() });
  try {
    const intervals = shop.app.loops.map((l) => l.ms).sort((a, b) => a - b);
    assert.deepEqual(intervals, [9000, 60000], 'scanner tick (9 s) and payer-cover refresh (60 s)');
    // Nothing armed with real timers: runDue is the only driver.
    const wait = shop.app.nextDueIn();
    assert.ok(wait <= 9000);
    for (const loop of shop.app.loops) loop.lastRun = 0; // make both due
    t += 1;
    const next = await shop.app.runDue();
    assert.ok(next > 0 && next <= 9000);
    const health = await shop.request('/api/health');
    assert.equal(health.status, 200);
  } finally {
    shop.restoreEnv();
    rpc.close();
    fac.server.close();
  }
});
