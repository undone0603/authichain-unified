// Research follow-ups F-1 / F-2 (gate 12ec5bf9, regate eecfb51d): text only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PASS_AMOUNT, USDC_AMOUNT, DISCOVERY_AMOUNT, paymentFallback, paymentHealth, paymentRequiredDocument, signalPassFallback } from '../src/x402.mjs';

const base = 'https://signal.authichain.com';
const payTo = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const unsold = { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} };
const sold = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} };
const live = { symbol: '$T', lp: 20000, bytecode: 'RPC OK 1KB', status: 'WATCH' };
const health = (hasSetup, revenue) => paymentHealth({ payTo, facilitatorUrl: 'https://facilitator.payai.network', hasSetup, publicUrl: base, version: '9.9.9-paper', revenue });
const doc = (kind, hasSetup, revenue) => paymentRequiredDocument({ resourceUrl: `${base}/api/x402/${kind}`, payTo, kind, hasSetup, revenue, publicUrl: base, live, tape: [], lastClear: null });

test('F-1: live WATCH, pass unsold: health.charge quotes the pass at PASS_AMOUNT, PAYMENT-SIGNATURE only', () => {
  for (const revenue of [unsold, undefined]) {
    const c = health(true, revenue).charge;
    assert.equal(c, `Until the first pass sells, /api/x402/signal sells the 60-minute tape pass for exactly ${PASS_AMOUNT} Base USDC with PAYMENT-SIGNATURE only. X-Payment-Tx on that URL does not book the pass; do not send a raw transfer for it.`);
    assert.doesNotMatch(c, /same 50000/);
    assert.equal(doc('signal', true, revenue).accepts[0].amount, PASS_AMOUNT, 'the 402 it describes charges PASS_AMOUNT');
  }
});

test('F-1: pass sold and idle charge text name the URL and exact amount', () => {
  // Flat $0.01 quote (Dec 18 2026): pass sold + WATCH live, /signal charges 10000.
  assert.equal(health(true, sold).charge, `/api/x402/signal sells the tape snapshot for exactly ${DISCOVERY_AMOUNT} Base USDC: sign exactly ${DISCOVERY_AMOUNT} with PAYMENT-SIGNATURE, or send a confirmed transfer of exactly ${DISCOVERY_AMOUNT} and retry that URL with X-Payment-Tx. Any other amount is refused and not booked.`);
  assert.equal(doc('signal', true, sold).accepts[0].amount, DISCOVERY_AMOUNT);
  assert.equal(health(false, unsold).charge, `/api/x402/signal and /api/x402/pass each sell the 60-minute tape pass for exactly ${PASS_AMOUNT} Base USDC; /api/x402/discovery sells the tape snapshot for exactly ${DISCOVERY_AMOUNT}. Sign exactly that URL's amount with PAYMENT-SIGNATURE, or send a confirmed transfer of exactly that amount and retry the same URL with X-Payment-Tx. Each URL refuses any other amount and books nothing for it.`);
  assert.equal(health(false, sold).charge, `/api/x402/signal and /api/x402/discovery sell the tape snapshot for exactly ${DISCOVERY_AMOUNT} Base USDC; /api/x402/pass sells the 60-minute tape pass for exactly ${PASS_AMOUNT}. Sign exactly that URL's amount with PAYMENT-SIGNATURE, or send a confirmed transfer of exactly that amount and retry the same URL with X-Payment-Tx. Each URL refuses any other amount and books nothing for it.`);
});

test('F-2: /signal selling the pass never invites a raw X-Payment-Tx transfer', () => {
  for (const hasSetup of [false, true]) for (const revenue of [unsold, undefined]) {
    const d = doc('signal', hasSetup, revenue);
    assert.equal(d.accepts[0].amount, PASS_AMOUNT);
    assert.equal(d.till.sku, 'pass');
    assert.deepEqual(d.fallback, signalPassFallback());
    assert.deepEqual(d.extensions.fallback, signalPassFallback());
    assert.deepEqual(d.extensions.settlement.transfer, signalPassFallback());
    for (const t of [d.fallback.instruction, d.extensions.fallback.instruction]) {
      assert.match(t, new RegExp(`exactly ${PASS_AMOUNT} atomic Base USDC`));
      assert.doesNotMatch(t, /retry with X-Payment-Tx|Send \d+/);
      // True in both states: idle /signal books a pass transfer by value; WATCH-live /signal rejects it.
      assert.match(t, /While a WATCH is live, X-Payment-Tx on this URL does not book the pass/);
    }
  }
});

test('F-2: every other URL/state keeps its original fallback', () => {
  // Flat $0.01 quote: pass sold + WATCH live uses the discovery fallback (10000).
  assert.deepEqual(doc('signal', true, sold).fallback, paymentFallback('discovery'));
  assert.doesNotMatch(doc('signal', true, sold).fallback.instruction, /50000/);
  assert.deepEqual(doc('signal', false, sold).fallback, paymentFallback('discovery'));
  for (const revenue of [unsold, sold]) {
    assert.deepEqual(doc('pass', false, revenue).fallback, paymentFallback('pass'));
    assert.deepEqual(doc('discovery', false, revenue).fallback, paymentFallback('discovery'));
  }
  assert.match(paymentFallback('discovery').instruction, new RegExp(`^Send ${DISCOVERY_AMOUNT} `));
});
