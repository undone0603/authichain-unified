import test from 'node:test';
import assert from 'node:assert/strict';
import {
  x402AllTiers, x402Tiers, redactUpgradeForTier, wellKnownCatalog, agentOpenApi, publicOffer,
  DISCOVERY_AMOUNT, USDC_AMOUNT, PASS_AMOUNT, assertCheckoutInvariants,
} from '../src/x402.mjs';

const base = 'https://signal.authichain.com';
const payTo = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const sold = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} };
const live = { symbol: '$T', lp: 12000, bytecode: 'RPC OK 3.5KB', status: 'WATCH' };

test('tiers flag is opt-in via AGENTZ_X402_TIERS=all', () => {
  assert.equal(x402AllTiers({}), false);
  assert.equal(x402AllTiers({ AGENTZ_X402_TIERS: 'ALL ' }), true);
  assert.equal(x402AllTiers({ AGENTZ_X402_TIERS: '1' }), false);
});

test('tier table prices are 0.01 / 0.05 / 0.10 and match the SKU constants', () => {
  const rows = x402Tiers({ publicUrl: base, hasSetup: true, allTiers: true });
  assert.deepEqual(rows.map((r) => [r.sku, r.price, r.amount]), [
    ['discovery', '0.01', DISCOVERY_AMOUNT], ['alpha', '0.05', USDC_AMOUNT], ['pass', '0.10', PASS_AMOUNT],
  ]);
  assert.ok(rows.every((r) => r.open));
  assert.equal(rows[0].pay, `${base}/api/x402/discovery`);
  assert.equal(rows[2].pay, `${base}/api/x402/pass`);
});

test('without the flag, a live WATCH still closes 0.01 and 0.10 (old behaviour)', () => {
  const rows = x402Tiers({ publicUrl: base, hasSetup: true, allTiers: false });
  assert.deepEqual(rows.map((r) => r.open), [false, true, false]);
  assert.equal(rows[0].closedReason, 'alpha_live');
});

test('an active pass closes only the 0.10 tier', () => {
  const rows = x402Tiers({ publicUrl: base, hasSetup: true, passActive: true, allTiers: true });
  assert.deepEqual(rows.map((r) => r.open), [true, true, false]);
  assert.equal(rows[2].closedReason, 'pass_active');
});

test('0.05 tier is closed when no WATCH is live', () => {
  const rows = x402Tiers({ publicUrl: base, hasSetup: false, allTiers: true });
  assert.equal(rows[1].open, false);
  assert.equal(rows[1].closedReason, 'no_live_watch');
});

test('catalog lists all three resources with the flag while alpha is live', () => {
  const cat = wellKnownCatalog({ publicUrl: base, payTo, hasSetup: true, live, revenue: sold, tape: [], allTiers: true });
  const urls = cat.resources.map((r) => r.url);
  assert.deepEqual(urls, [`${base}/api/x402/discovery`, `${base}/api/x402/signal`, `${base}/api/x402/pass`]);
  assert.equal(cat.tiers.length, 3);
});

test('catalog still lists closed discovery and pass rows without the flag', () => {
  const cat = wellKnownCatalog({ publicUrl: base, payTo, hasSetup: true, live, revenue: sold, tape: [] });
  assert.deepEqual(cat.resources.map((r) => [new URL(r.url).pathname, r.open, r.closedReason || null]), [
    ['/api/x402/discovery', false, 'alpha_live'],
    ['/api/x402/signal', true, null],
    ['/api/x402/pass', false, 'alpha_live'],
  ]);
  assert.equal(cat.tiers, undefined);
});

test('openapi prices discovery 0.01 and pass 0.10 with the flag', () => {
  const spec = agentOpenApi({ publicUrl: base, hasSetup: true, allTiers: true });
  assert.deepEqual(spec.paths['/api/x402/signal'].get['x-payment-info'].price, { mode: 'dynamic', currency: 'USD', min: '0.01', max: '0.10' });
  assert.deepEqual(spec.paths['/api/x402/discovery'].get['x-payment-info'].price, { mode: 'fixed', currency: 'USD', amount: '0.01' });
  assert.deepEqual(spec.paths['/api/x402/pass'].get['x-payment-info'].price, { mode: 'fixed', currency: 'USD', amount: '0.10' });
  const old = agentOpenApi({ publicUrl: base, hasSetup: true });
  assert.ok(old.paths['/api/x402/discovery'].get.responses['410']);
  assert.ok(old.paths['/api/x402/pass']);
  assert.ok(old.paths['/api/x402/pass'].get.responses['410']);
});

test('offer carries the tier table only with the flag', () => {
  assert.equal(publicOffer({ publicUrl: base, payTo, hasSetup: true, live, revenue: sold, allTiers: true }).tiers.length, 3);
  assert.equal(publicOffer({ publicUrl: base, payTo, hasSetup: true, live, revenue: sold }).tiers, undefined);
});

test('0.01/0.10 snapshot never carries the live print contract or pair address', () => {
  const up = redactUpgradeForTier({ sku: 'alpha', symbol: '$T', tokenAddress: '0xabc', pairAddress: '0xdef', lp: 1 });
  assert.equal(up.tokenAddress, undefined);
  assert.equal(up.pairAddress, undefined);
  assert.equal(up.symbol, '$T');
  assert.equal(redactUpgradeForTier(null), null);
});

test('existing checkout invariants still hold', () => {
  assert.doesNotThrow(() => assertCheckoutInvariants());
});

// Research gate PR #5 @ 1756ffcd, items 6/7/9 + CF Deploy review P2-1/P2-2.
import fs from 'node:fs';
import { redactAddresses, resourceDescriptor } from '../src/x402.mjs';

const PASS_COPY = 'AuthiChain Signal 60-minute tape pass plus one alpha credit, used only if a WATCH goes live within the hour.';
const PASS_BULLET = 'One alpha credit for /api/x402/signal if a WATCH goes live within 60 minutes; redeem with the paying wallet or the pass payment tx';

test('pass descriptor uses the Research-gated wording', () => {
  assert.ok(resourceDescriptor(`${base}/api/x402/pass`, 'pass').description.startsWith(PASS_COPY));
});

test('unpaid catalog lastClear never carries token or pair address', () => {
  const lastClear = { symbol: '$T', lp: 12000, bytecode: 'RPC OK 3.5KB', tokenAddress: '0x' + 'a'.repeat(40), pairAddress: '0x' + 'b'.repeat(40) };
  for (const allTiers of [false, true]) {
    const cat = wellKnownCatalog({ publicUrl: base, payTo, hasSetup: false, live, revenue: { usdcIn: {}, payers: {} }, tape: [], lastClear, allTiers });
    const json = JSON.stringify(cat);
    assert.equal(json.includes('a'.repeat(40)), false, `token address leaked (allTiers=${allTiers})`);
    assert.equal(json.includes('b'.repeat(40)), false, `pair address leaked (allTiers=${allTiers})`);
    const row = cat.resources.find((r) => r.lastClear);
    assert.ok(row, 'lastClear still advertised while the first pass is unsold');
    assert.equal(row.lastClear.symbol, '$T');
  }
  assert.equal(lastClear.tokenAddress.length, 42, 'input object is not mutated');
});

test('public lastTradeCard redaction keeps the fields the page renders', () => {
  const card = { symbol: '$X', tokenAddress: '0x1', pairAddress: '0x2', entryPrice: 1, exitPrice: 2, slippagePct: 1.2, sizePct: 14, sizeUsd: 9.7, pnlUsd: 1.81, reason: 'r', exitReason: 'e', status: 'CLOSED' };
  const out = redactAddresses(card);
  assert.equal(out.tokenAddress, undefined);
  assert.equal(out.pairAddress, undefined);
  for (const k of ['symbol', 'entryPrice', 'exitPrice', 'slippagePct', 'sizePct', 'sizeUsd', 'pnlUsd', 'reason', 'exitReason', 'status']) assert.equal(out[k], card[k], k);
  assert.equal(redactAddresses(null), null);
});

test('terminal page carries the gated copy and never reads token/pair addresses', () => {
  const html = fs.readFileSync(new URL('../src/terminal.html', import.meta.url), 'utf8');
  assert.ok(html.includes(PASS_COPY));
  assert.ok(html.includes(PASS_BULLET));
  assert.match(html, /<title>AuthiChain Signal Terminal/);
  assert.match(html, /<h1>AuthiChain Signal /);
  assert.match(html, /AuthiChain Signal: paper marks/);
  assert.match(html, /not from AuthiChain Signal/);
  assert.match(html, /does not pause AuthiChain Signal/);
  assert.match(html, /AuthiChain Signal Base ranked launchpad tape: last rejections, LP, and bytecode\./);
  assert.match(html, /AuthiChain Signal paper setup that passed bytecode, liquidity, and flow checks\./);
  assert.ok(html.includes('>Just filtered out<'));
  assert.ok(html.includes('LP, sell-flow, honeypot, bytecode and RPC checks'));
  assert.equal(/Just screened|live alpha unlock|from the same wallet|PLACEHOLDER/.test(html), false);
  assert.equal(/tokenAddress|pairAddress/.test(html), false);
});

// Research re-gate PR #5 @ b4d882cc, F1/F2: machine-readable pass strings.
import { passOfferDescription, agentOpenApi as openApiF2 } from '../src/x402.mjs';

test('pass catalog strings use the Research-gated wording', () => {
  const tapeOnly = passOfferDescription({ symbol: '$T', lp: 1, status: 'TAPE' });
  assert.ok(tapeOnly.startsWith(PASS_COPY));
  assert.equal(tapeOnly.includes('One alpha credit, used only if a name clears RPC OK within the hour.'), false, 'no repeated alpha-credit sentence');
  assert.equal(tapeOnly.includes('banks until'), false);
  const spec = openApiF2({ publicUrl: base, hasSetup: true, allTiers: true });
  assert.equal(spec.paths['/api/x402/pass'].get.summary, '60-minute tape pass plus one alpha credit if a WATCH goes live within the hour');
});
