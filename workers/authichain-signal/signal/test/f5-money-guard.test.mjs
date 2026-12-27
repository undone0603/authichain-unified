import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DISCOVERY_AMOUNT,
  USDC_AMOUNT,
  PASS_AMOUNT,
  matchRequirements,
  txSettlementSku,
  resourceLiveQuote,
  quotedAmountGuard,
  signalUrlQuote,
} from '../src/x402.mjs';

const PAY_TO = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const AMOUNTS = [DISCOVERY_AMOUNT, USDC_AMOUNT, PASS_AMOUNT];
const RESOURCES = ['signal', 'discovery', 'pass'];
const METHODS = ['sig', 'tx'];
const TIER_FLAGS = [false, true];
const STATES = [
  { name: 'idle', watch: false, stale: false, sold: false },
  { name: 'watch_unsold', watch: true, stale: false, sold: false },
  { name: 'stale_booting', watch: true, stale: true, sold: false },
  { name: 'stale_idle', watch: false, stale: true, sold: false },
  { name: 'watch_sold', watch: true, stale: false, sold: true },
  { name: 'idle_sold', watch: false, stale: false, sold: true },
];

function revenueFor(sold) {
  return sold
    ? { usdcIn: { discovery: 0, alpha: 0, pass: 100000 }, payers: {} }
    : { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} };
}

function expectedQuote(kind, watch, sold) {
  if (kind === 'pass') return { sku: 'pass', amount: PASS_AMOUNT };
  if (kind === 'discovery') return { sku: 'discovery', amount: DISCOVERY_AMOUNT };
  return signalUrlQuote({ hasSetup: watch, revenue: revenueFor(sold) });
}

function expectAccept({ method, kind, watch, sold, amount }) {
  const quote = expectedQuote(kind, watch, sold);
  if (String(amount) !== String(quote.amount)) return false;
  // F-2: while a WATCH is live and /signal sells the pass, X-Payment-Tx does not book it.
  if (method === 'tx' && kind === 'signal' && watch && quote.sku === 'pass') return false;
  return true;
}


function sigPayload(amount) {
  return { accepted: { amount }, payload: { authorization: { value: amount } } };
}

function settle({ method, kind, watch, sold, amount }) {
  const revenue = revenueFor(sold);
  if (method === 'sig') {
    const row = matchRequirements({
      payTo: PAY_TO,
      hasSetup: watch,
      kind,
      revenue,
      payload: sigPayload(amount),
    });
    return { ok: Boolean(row), sku: row ? (resourceLiveQuote({ kind, hasSetup: watch, revenue }).sku) : null, amount: row?.amount || null };
  }
  return txSettlementSku({ kind, live: watch, value: amount, revenue });
}

test('F-5 unit: PAYMENT-SIGNATURE / x402 header (matchRequirements)', () => {
  const sold = revenueFor(true);
  const unsold = revenueFor(false);

  // Named hole: idle_sold /signal 50000 must be refused.
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: false, kind: 'signal', revenue: sold,
    payload: sigPayload(USDC_AMOUNT),
  }), null);
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: false, kind: 'signal', revenue: sold,
    payload: { payload: { authorization: { value: USDC_AMOUNT } } },
  }), null);
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: false, kind: 'signal', revenue: sold,
    payload: sigPayload(DISCOVERY_AMOUNT),
  }).amount, DISCOVERY_AMOUNT);

  // Flat $0.01 quote (Dec 18 2026): watch_sold /signal quotes 10000 only; 50000 is refused.
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: true, kind: 'signal', revenue: sold,
    payload: sigPayload(DISCOVERY_AMOUNT),
  }).amount, DISCOVERY_AMOUNT);
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: true, kind: 'signal', revenue: sold,
    payload: sigPayload(USDC_AMOUNT),
  }), null);
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: true, kind: 'signal', revenue: sold,
    payload: sigPayload(PASS_AMOUNT),
  }), null);

  // idle unsold /signal quotes the pass; signatures of 100000 match.
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: false, kind: 'signal', revenue: unsold,
    payload: sigPayload(PASS_AMOUNT),
  }).amount, PASS_AMOUNT);
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: false, kind: 'signal', revenue: unsold,
    payload: sigPayload(USDC_AMOUNT),
  }), null);

  // /discovery and /pass are fixed quotes.
  assert.equal(matchRequirements({
    payTo: PAY_TO, kind: 'discovery',
    payload: sigPayload(DISCOVERY_AMOUNT),
  }).amount, DISCOVERY_AMOUNT);
  assert.equal(matchRequirements({
    payTo: PAY_TO, kind: 'discovery',
    payload: sigPayload(PASS_AMOUNT),
  }), null);
  assert.equal(matchRequirements({
    payTo: PAY_TO, kind: 'pass',
    payload: sigPayload(PASS_AMOUNT),
  }).amount, PASS_AMOUNT);
  assert.equal(matchRequirements({
    payTo: PAY_TO, kind: 'pass',
    payload: sigPayload(USDC_AMOUNT),
  }), null);

  // FIX-1: the signed authorization.value is what must match the quote.
  // accepted.amount alone is refused; a split accepted/value is refused;
  // value alone that equals the quote is accepted.
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: true, kind: 'signal', revenue: sold,
    payload: { accepted: { amount: USDC_AMOUNT } },
  }), null);
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: true, kind: 'signal', revenue: sold,
    payload: { accepted: { amount: USDC_AMOUNT }, payload: { authorization: { value: PASS_AMOUNT } } },
  }), null);
  assert.equal(matchRequirements({
    payTo: PAY_TO, hasSetup: true, kind: 'signal', revenue: sold,
    payload: { payload: { authorization: { value: DISCOVERY_AMOUNT } } },
  }).amount, DISCOVERY_AMOUNT);
});

test('F-5 unit: X-Payment-Tx / ?tx= direct-transfer fallback (txSettlementSku)', () => {
  const sold = revenueFor(true);
  const unsold = revenueFor(false);

  // Named hole: idle_sold /signal tx 50000 refused; only 10000 books discovery.
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: USDC_AMOUNT, revenue: sold }).ok, false);
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: PASS_AMOUNT, revenue: sold }).ok, false);
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: DISCOVERY_AMOUNT, revenue: sold }).sku, 'discovery');

  // Flat $0.01 quote: watch_sold /signal books only 10000; 50000 is refused.
  assert.equal(txSettlementSku({ kind: 'signal', live: true, value: DISCOVERY_AMOUNT, revenue: sold }).sku, 'discovery');
  assert.equal(txSettlementSku({ kind: 'signal', live: true, value: USDC_AMOUNT, revenue: sold }).ok, false);
  assert.equal(txSettlementSku({ kind: 'signal', live: true, value: PASS_AMOUNT, revenue: sold }).ok, false);

  // idle unsold /signal: matching 100000 books the pass; 50000 refused.
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: PASS_AMOUNT, revenue: unsold }).sku, 'pass');
  assert.equal(txSettlementSku({ kind: 'signal', live: false, value: USDC_AMOUNT, revenue: unsold }).ok, false);

  // F-2: watch_unsold /signal quotes 100000 but a raw tx still does not book the pass.
  assert.equal(txSettlementSku({ kind: 'signal', live: true, value: PASS_AMOUNT, revenue: unsold }).ok, false);
  assert.equal(txSettlementSku({ kind: 'signal', live: true, value: USDC_AMOUNT, revenue: unsold }).ok, false);

  // /discovery only 10000; /pass only 100000. Closes the loose skuForAmount path
  // that previously booked a pass from a 100000 transfer on /discovery.
  assert.equal(txSettlementSku({ kind: 'discovery', live: false, value: DISCOVERY_AMOUNT }).sku, 'discovery');
  assert.equal(txSettlementSku({ kind: 'discovery', live: false, value: USDC_AMOUNT }).ok, false);
  assert.equal(txSettlementSku({ kind: 'discovery', live: false, value: PASS_AMOUNT }).ok, false);
  assert.equal(txSettlementSku({ kind: 'pass', live: false, value: PASS_AMOUNT }).sku, 'pass');
  assert.equal(txSettlementSku({ kind: 'pass', live: false, value: USDC_AMOUNT }).ok, false);
  assert.equal(txSettlementSku({ kind: 'pass', live: false, value: DISCOVERY_AMOUNT }).ok, false);

  // Exact match, not a minimum: 100001 is refused.
  assert.equal(txSettlementSku({ kind: 'pass', live: false, value: '100001' }).ok, false);
  assert.equal(quotedAmountGuard({ kind: 'pass', amount: '100001' }).ok, false);
});

test('F-5 unit: Coinbase and F8 honour share txSettlementSku / matchRequirements', () => {
  // Coinbase routes and the F8 stale-honour path both call handlePaid, which
  // now passes state.revenue into the same two functions. A pre-stale
  // X-Payment-Tx whose amount is not the live quote is still refused.
  const sold = revenueFor(true);
  const booked = txSettlementSku({ kind: 'signal', live: false, value: USDC_AMOUNT, revenue: sold });
  assert.equal(booked.ok, false);
  assert.match(String(booked.reason), /10000 \(discovery\)/);
});

test('F-5: payTo and published tier amounts are unchanged', () => {
  assert.equal(DISCOVERY_AMOUNT, '10000');
  assert.equal(USDC_AMOUNT, '50000');
  assert.equal(PASS_AMOUNT, '100000');
  const row = matchRequirements({
    payTo: PAY_TO,
    hasSetup: true,
    kind: 'signal',
    revenue: revenueFor(true),
    payload: sigPayload(DISCOVERY_AMOUNT),
  });
  assert.equal(row.payTo, PAY_TO);
  assert.equal(row.amount, DISCOVERY_AMOUNT);
});

test('F-5 216-variant fuzz: 6 states × tiers on/off × 3 resources × sig/tx × 3 amounts', () => {
  const rows = [];
  for (const state of STATES) {
    for (const tiers of TIER_FLAGS) {
      for (const kind of RESOURCES) {
        for (const method of METHODS) {
          for (const amount of AMOUNTS) {
            const want = expectAccept({
              method, kind, watch: state.watch, sold: state.sold, amount,
            });
            const got = settle({
              method, kind, watch: state.watch, sold: state.sold, amount,
            });
            rows.push({
              state: state.name, stale: state.stale, tiers, kind, method, amount,
              want, ok: Boolean(got.ok),
            });
          }
        }
      }
    }
  }
  assert.equal(rows.length, 216);
  const mismatches = rows.filter((row) => row.ok !== row.want);
  assert.deepEqual(mismatches, []);
  // Named hole must appear in the matrix and be a refusal.
  const hole = rows.filter((row) => (
    row.state === 'idle_sold' && row.kind === 'signal' && row.amount === USDC_AMOUNT
  ));
  assert.equal(hole.length, 4); // 2 tiers × sig/tx
  assert.ok(hole.every((row) => row.want === false && row.ok === false));
  const accepted = rows.filter((row) => row.ok).length;
  const refused = rows.filter((row) => !row.ok).length;
  assert.equal(accepted + refused, 216);
  // Keep the counts on the test name via this assertion message for the PR body.
  assert.ok(refused >= 1, `accepted=${accepted} refused=${refused}`);
});
