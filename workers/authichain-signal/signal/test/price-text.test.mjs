import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALPHA_PRICE, DISCOVERY_AMOUNT, DISCOVERY_PRICE, PASS_AMOUNT, PASS_PRICE, USDC_AMOUNT,
  agentLlmsTxt, agentOpenApi, passOfferDescription, signalUrlQuote, skuUsdLabel, usdcPrice, x402Tiers,
} from '../src/x402.mjs';

const unsold = {};
const sold = { usdcIn: { pass: Number(PASS_AMOUNT) }, payments: 1 };
const live = { symbol: '$T', lp: 20000, bytecode: 'RPC OK 1KB', status: 'WATCH' };

test('prices derive from the charged atomic amounts', () => {
  assert.equal(usdcPrice(10000), '0.01');
  assert.equal(usdcPrice(50000), '0.05');
  assert.equal(usdcPrice(100000), '0.10');
  assert.equal(usdcPrice(5000), '0.005');
  assert.equal(DISCOVERY_PRICE, usdcPrice(DISCOVERY_AMOUNT));
  assert.equal(ALPHA_PRICE, usdcPrice(USDC_AMOUNT));
  assert.equal(PASS_PRICE, usdcPrice(PASS_AMOUNT));
  assert.equal(skuUsdLabel('pass'), `${PASS_PRICE} USDC`);
  for (const row of x402Tiers({ publicUrl: 'https://x', allTiers: true })) assert.equal(row.price, usdcPrice(row.amount));
});

test('pass description never quotes the alpha print price while /signal still sells the pass', () => {
  assert.equal(signalUrlQuote({ hasSetup: true, revenue: unsold }).amount, PASS_AMOUNT);
  const d = passOfferDescription(live, { revenue: unsold });
  assert.doesNotMatch(d, new RegExp(`${ALPHA_PRICE.replace('.', '\\.')}`));
  assert.match(d, new RegExp(`${PASS_PRICE.replace('.', '\\.')} USDC holds \\$T`));
  assert.match(passOfferDescription(live), /holds \$T/);
  assert.doesNotMatch(passOfferDescription(live), /signal is one print/);
});

test('after the first pass sells the alpha sentence returns at the alpha amount /signal charges', () => {
  const q = signalUrlQuote({ hasSetup: true, revenue: sold });
  // Flat $0.01 quote (Dec 18 2026): /signal charges 10000 even while a WATCH is live.
  assert.equal(q.amount, DISCOVERY_AMOUNT);
  assert.match(passOfferDescription(live, { revenue: sold }), new RegExp(`The ${q.price.replace('.', '\\.')} signal is one print`));
});

test('llms lead matches the /signal quote', () => {
  const qUnsold = signalUrlQuote({ hasSetup: true, revenue: unsold });
  const t = agentLlmsTxt({ hasSetup: true, signalQuote: qUnsold });
  assert.doesNotMatch(t.split('\n')[3], /WATCH print at/);
  assert.match(t.split('\n')[3], new RegExp(`tape pass at ${PASS_PRICE.replace('.', '\\.')} USDC`));
  const qSold = signalUrlQuote({ hasSetup: true, revenue: sold });
  // Flat $0.01 quote: the lead names the /signal tape quote and never the 0.05 print.
  const lead = agentLlmsTxt({ hasSetup: true, signalQuote: qSold }).split('\n')[3];
  assert.doesNotMatch(lead, /WATCH print at|0\.05/);
  assert.match(lead, new RegExp(`/api/x402/signal at ${qSold.price.replace('.', '\\.')} USDC`));
});

test('openapi x-payment-info price equals the quoted amount on every path', () => {
  for (const revenue of [unsold, sold]) for (const hasSetup of [false, true]) {
    const q = signalUrlQuote({ hasSetup, revenue });
    const spec = agentOpenApi({ hasSetup, allTiers: true, signalQuote: q });
    assert.deepEqual(spec.paths['/api/x402/signal'].get['x-payment-info'].price, { mode: 'dynamic', currency: 'USD', min: DISCOVERY_PRICE, max: PASS_PRICE });
    assert.deepEqual(spec.paths['/api/x402/discovery'].get['x-payment-info'].price, { mode: 'fixed', currency: 'USD', amount: DISCOVERY_PRICE });
    assert.deepEqual(spec.paths['/api/x402/pass'].get['x-payment-info'].price, { mode: 'fixed', currency: 'USD', amount: PASS_PRICE });
  }
});
