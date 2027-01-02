// Throughput fix #3 + FB-2: settle budget under 125 s, settlement_pending is
// pending, success:true without a tx is never paid.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  readSettleResult,
  SETTLEMENT_PENDING,
  nextAfterCdp,
  nextFacilitatorUrl,
  isTransientFacilitator,
  buyerSettleReason,
  CDP_FACILITATOR_URL,
} from '../src/x402.mjs';
import { runSettleLoop, SETTLE_BUDGET_MS, SETTLE_ATTEMPT_TIMEOUT_MS, SETTLE_MAX_ATTEMPTS } from '../src/settle-loop.mjs';

const TX = `0x${'ab'.repeat(32)}`;
const CLOUDFLARE_PROXY_READ_TIMEOUT_MS = 125_000;
const PAYAI = 'https://facilitator.payai.network';

test('readSettleResult: success with a tx is paid (tx lowercased)', () => {
  assert.deepEqual(readSettleResult({ success: true, transaction: TX.toUpperCase().replace('0X', '0x'), payer: '0xp' }), { ok: true, tx: TX, payer: '0xp' });
  assert.equal(readSettleResult({ transaction: TX }).ok, true, 'no success flag but a valid tx (legacy shape)');
});

test('FB-2: success:true without a transaction is not paid', () => {
  for (const json of [{ success: true }, { success: true, transaction: '' }, { success: true, transaction: '0x1234' }, { success: true, txHash: 'pending' }]) {
    const r = readSettleResult(json);
    assert.equal(r.ok, false, JSON.stringify(json));
    assert.equal(r.unconfirmed, true);
    assert.equal(r.tx, '');
  }
});

test('settlement_pending is pending, never ok and never a plain failure, whatever the success flag says', () => {
  for (const json of [
    { success: false, errorReason: SETTLEMENT_PENDING, transaction: TX },
    { success: true, errorReason: SETTLEMENT_PENDING, transaction: TX },
    { success: false, errorReason: SETTLEMENT_PENDING },
    { status: SETTLEMENT_PENDING },
  ]) {
    const r = readSettleResult(json);
    assert.equal(r.ok, false, JSON.stringify(json));
    assert.equal(r.pending, true);
    assert.equal(r.reason, SETTLEMENT_PENDING);
  }
  assert.equal(readSettleResult({ success: false, errorReason: SETTLEMENT_PENDING, transaction: TX }).tx, TX);
});

test('ordinary failures are unchanged', () => {
  assert.deepEqual(readSettleResult({ success: false, errorReason: 'insufficient_funds' }), { ok: false, reason: 'insufficient_funds' });
  assert.equal(readSettleResult(null).ok, false);
});

function fakeClock() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms) => { t += ms; }, sleep: async (ms) => { t += ms; } };
}

function loop(clock, respond, extra = {}) {
  const calls = [];
  const run = runSettleLoop({
    startUrl: extra.startUrl || PAYAI,
    configuredUrl: PAYAI,
    post: async (url, timeoutMs) => {
      calls.push({ url, timeoutMs, at: clock.now() });
      return respond({ url, timeoutMs, n: calls.length });
    },
    readResult: readSettleResult,
    nextAfterCdp,
    nextFacilitatorUrl: (url, reason) => nextFacilitatorUrl(url, reason),
    isTransient: isTransientFacilitator,
    buyerReason: buyerSettleReason,
    now: clock.now,
    sleep: clock.sleep,
    ...extra,
  });
  return { run, calls };
}

test('the old worst case was 144 s, over the 125 s tunnel timeout', () => {
  const old = 5 * 28_000 + 400 + 800 + 1200 + 1600;
  assert.equal(old, 144_000);
  assert.ok(old > CLOUDFLARE_PROXY_READ_TIMEOUT_MS);
  assert.ok(SETTLE_BUDGET_MS < CLOUDFLARE_PROXY_READ_TIMEOUT_MS);
});

test('worst case now: every attempt hangs to its timeout and the loop still answers under 125 s', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const { run, calls } = loop(clock, ({ timeoutMs }) => {
    clock.advance(timeoutMs);
    throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
  });
  const out = await run;
  const elapsed = clock.now() - start;
  assert.equal(out.ok, false);
  assert.match(out.reason, /facilitator unreachable/);
  assert.ok(elapsed <= SETTLE_BUDGET_MS, `elapsed ${elapsed}`);
  assert.ok(elapsed < CLOUDFLARE_PROXY_READ_TIMEOUT_MS);
  assert.ok(calls.length >= 3 && calls.length <= SETTLE_MAX_ATTEMPTS, `attempts ${calls.length}`);
  for (const c of calls) {
    assert.ok(c.timeoutMs <= SETTLE_ATTEMPT_TIMEOUT_MS);
    assert.ok(c.at + c.timeoutMs <= start + SETTLE_BUDGET_MS, 'no attempt may run past the budget');
  }
});

test('worst case with transient 503s and slow answers also stays under budget', async () => {
  const clock = fakeClock();
  const start = clock.now();
  const { run } = loop(clock, ({ timeoutMs }) => {
    clock.advance(timeoutMs - 1);
    return { json: { success: false, errorReason: 'upstream 503' } };
  });
  const out = await run;
  assert.equal(out.ok, false);
  assert.ok(clock.now() - start <= SETTLE_BUDGET_MS);
});

test('settlement_pending stops at once: one attempt, no retry, no failover from CDP', async () => {
  const clock = fakeClock();
  const { run, calls } = loop(clock, () => ({ json: { success: false, errorReason: SETTLEMENT_PENDING, transaction: TX } }), { startUrl: CDP_FACILITATOR_URL });
  const out = await run;
  assert.equal(out.ok, false);
  assert.equal(out.pending, true);
  assert.equal(out.tx, TX);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, CDP_FACILITATOR_URL);
});

test('success:true without a tx stops at once too and is not paid', async () => {
  const clock = fakeClock();
  const { run, calls } = loop(clock, () => ({ json: { success: true } }), { startUrl: CDP_FACILITATOR_URL });
  const out = await run;
  assert.equal(out.ok, false);
  assert.equal(out.unconfirmed, true);
  assert.equal(calls.length, 1);
});

test('failover order is unchanged: a failed CDP settle goes to the configured facilitator', async () => {
  const clock = fakeClock();
  const { run, calls } = loop(clock, ({ url }) => (url === CDP_FACILITATOR_URL
    ? { json: { success: false, errorReason: 'invalid_payload' } }
    : { json: { success: true, transaction: TX, payer: '0xp' } }), { startUrl: CDP_FACILITATOR_URL });
  const out = await run;
  assert.equal(out.ok, true);
  assert.equal(out.tx, TX);
  assert.deepEqual(calls.map((c) => c.url), [CDP_FACILITATOR_URL, PAYAI]);
});

test('a non-transient failure returns after one attempt, as before', async () => {
  const clock = fakeClock();
  const { run, calls } = loop(clock, () => ({ json: { success: false, errorReason: 'insufficient_funds' } }));
  const out = await run;
  assert.deepEqual([out.ok, out.reason, calls.length], [false, 'insufficient_funds', 1]);
});

test('a transient failure then success books on the retry', async () => {
  const clock = fakeClock();
  const { run, calls } = loop(clock, ({ n }) => (n === 1 ? { json: { success: false, errorReason: 'timeout' } } : { json: { success: true, transaction: TX } }));
  const out = await run;
  assert.equal(out.ok, true);
  assert.equal(calls.length, 2);
});

test('server.mjs routes settles through runSettleLoop and never books a pending or tx-less settle', () => {
  const src = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('async function settleAuthorization('), src.indexOf('function markProofUsed('));
  assert.match(fn, /runSettleLoop\(/);
  assert.doesNotMatch(fn, /attempt < 5/);
  const handler = src.slice(src.indexOf('const settled = await settleAuthorization('), src.indexOf('bookPayment({ payer, sku: paidSku, tx: settled.tx, proof })'));
  assert.match(handler, /settled\.pending/);
  assert.match(handler, /TX_RE\.test\(String\(settled\.tx/);
});
