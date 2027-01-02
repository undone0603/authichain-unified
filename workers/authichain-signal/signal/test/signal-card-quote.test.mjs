// Display-only: the live /signal card on health, state and the discovery 402
// (tiers-on) must show the amount signalUrlQuote / the /signal 402 charges.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  signalUrlQuote, paymentHealth, paymentRequiredDocument, stateLiveCard,
  closeHealthForStaleTape,
  DISCOVERY_AMOUNT, USDC_AMOUNT, PASS_AMOUNT,
} from '../src/x402.mjs';

const base = 'https://signal.authichain.com';
const payTo = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const live = { symbol: '$T', lp: 20000, bytecode: 'RPC OK 1KB', status: 'WATCH' };
const unsold = { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} };
const sold = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} };

const states = [
  { name: 'first pass unsold, WATCH live', hasSetup: true, revenue: unsold, allTiers: false },
  { name: 'first pass unsold, tiers-on', hasSetup: true, revenue: unsold, allTiers: true },
  { name: 'pass sold, WATCH live', hasSetup: true, revenue: sold, allTiers: false },
  { name: 'pass sold, tiers-on', hasSetup: true, revenue: sold, allTiers: true },
];

for (const s of states) {
  test(`displayed /signal amount equals the quoted amount (${s.name})`, () => {
    const q = signalUrlQuote({ hasSetup: s.hasSetup, revenue: s.revenue });
    const health = paymentHealth({
      payTo,
      facilitatorUrl: 'https://facilitator.payai.network',
      hasSetup: s.hasSetup,
      publicUrl: base,
      version: 'test-paper',
      revenue: s.revenue,
      live,
    });
    assert.equal(health.amount, q.amount, 'health.amount');
    assert.equal(health.live.amount, q.amount, 'health.live.amount');
    assert.equal(health.live.sku, q.sku, 'health.live.sku');
    assert.equal(health.live.pay, `${base}/api/x402/signal`, 'health.live.pay');
    assert.equal(health.live.x402.amount, q.amount, 'health.live.x402.amount');
    assert.equal(health.live.x402.sku, q.sku, 'health.live.x402.sku');
    assert.equal(health.live.x402.resource, `${base}/api/x402/signal`, 'health.live.x402.resource');
    assert.equal(health.amounts[q.sku], q.amount, 'health.amounts[sku]');

    const card = stateLiveCard(live, { hasSetup: s.hasSetup, publicUrl: base, revenue: s.revenue });
    assert.equal(card.amount, q.amount, 'stateLiveCard.amount');
    assert.equal(card.sku, q.sku, 'stateLiveCard.sku');
    assert.equal(card.pay, `${base}/api/x402/signal`, 'stateLiveCard.pay');

    // Discovery 402 is reachable alongside /signal in tiers-on mode. accepts stays
    // the discovery amount; only the /signal next card follows the quote.
    const doc = paymentRequiredDocument({
      resourceUrl: `${base}/api/x402/discovery`,
      payTo,
      kind: 'discovery',
      hasSetup: s.hasSetup,
      revenue: s.revenue,
      publicUrl: base,
      live,
      allTiers: s.allTiers,
      shopReady: s.hasSetup,
    });
    assert.equal(doc.accepts.length, 1, 'discovery still one accept');
    assert.equal(doc.accepts[0].amount, DISCOVERY_AMOUNT, 'discovery accepts unchanged');
    assert.equal(doc.next.sku, q.sku, 'discovery 402 next.sku');
    assert.equal(doc.next.amount, q.amount, 'discovery 402 next.amount');
    assert.equal(doc.next.pay, `${base}/api/x402/signal`, 'discovery 402 next.pay');
    assert.equal(doc.next.x402.amount, q.amount, 'discovery 402 next.x402.amount');
    assert.equal(doc.next.x402.sku, q.sku, 'discovery 402 next.x402.sku');
    assert.equal(doc.next.x402.resource, `${base}/api/x402/signal`, 'discovery 402 next.x402.resource');
  });
}

test('constants and idle display are unchanged', () => {
  assert.deepEqual([DISCOVERY_AMOUNT, USDC_AMOUNT, PASS_AMOUNT], ['10000', '50000', '100000']);
  const idle = stateLiveCard(live, { hasSetup: false, publicUrl: base, revenue: unsold });
  assert.equal(idle.pay, `${base}/api/x402/discovery`);
  assert.equal(idle.sku, 'discovery');
  assert.equal(idle.amount, DISCOVERY_AMOUNT);
  const health = paymentHealth({
    payTo,
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: false,
    publicUrl: base,
    revenue: unsold,
    live,
  });
  assert.equal(health.amount, DISCOVERY_AMOUNT);
  assert.equal(health.live.x402.amount, DISCOVERY_AMOUNT);
  assert.equal(health.live.x402.sku, 'discovery');
});

test('F23-1: stale closer strips pay, sku, amount and x402 from a live unsold health card', () => {
  const fresh = paymentHealth({
    payTo,
    facilitatorUrl: 'https://facilitator.payai.network',
    hasSetup: true,
    publicUrl: base,
    version: 'test-paper',
    revenue: unsold,
    live,
  });
  assert.equal(fresh.amount, PASS_AMOUNT, 'precondition: unsold live card shows the pass');
  assert.equal(fresh.live.pay, `${base}/api/x402/signal`);
  assert.equal(fresh.live.sku, 'pass');
  assert.equal(fresh.live.amount, PASS_AMOUNT);
  assert.equal(fresh.live.x402.amount, PASS_AMOUNT);

  const closed = closeHealthForStaleTape(fresh, { stale: true });
  assert.equal(closed.amount, null, 'top-level amount');
  assert.equal(closed.amounts, null, 'top-level amounts');
  assert.equal(closed.pay, undefined, 'no top-level pay');
  assert.equal(closed.sku, undefined, 'no top-level sku');
  assert.equal(closed.live.pay, null, 'live.pay');
  assert.equal(closed.live.sku, null, 'live.sku');
  assert.equal(closed.live.amount, null, 'live.amount');
  assert.equal(closed.live.x402, undefined, 'live.x402');
  assert.equal(closed.open, false);
  const invited = JSON.stringify(closed);
  assert.equal(/\/api\/x402\/signal/.test(invited) && /"pay":"[^"]*\/api\/x402\/signal"/.test(invited), false, '/signal is not invited');
  assert.doesNotMatch(invited, /"x402":\s*\{/);
});
