// Research brief signal-sales-blockers-2026-11-29, blocker 3 (PR B):
// every surface quotes what the live 402 on /api/x402/signal charges. No price change.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  signalUrlQuote, paymentRequiredDocument, wellKnownCatalog, agentOpenApi, agentLlmsTxt,
  publicOffer, x402Tiers, rejectedTxInput, txRejectedReason, TX_FORMAT_REJECTED,
  DISCOVERY_AMOUNT, USDC_AMOUNT, PASS_AMOUNT, SIGNAL_DISCLAIMER,
} from '../src/x402.mjs';

const base = 'https://signal.authichain.com';
const payTo = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const unsold = { usdcIn: { discovery: 20000, alpha: 0, pass: 0 }, payers: {} };
const sold = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} };
const live = { symbol: '$T', lp: 12000, bytecode: 'RPC OK 3.5KB', status: 'WATCH' };

const states = [
  { name: 'today: pass unsold, no WATCH', revenue: unsold, hasSetup: false, want: ['pass', PASS_AMOUNT, '0.10'] },
  { name: 'pass unsold, WATCH live', revenue: unsold, hasSetup: true, want: ['pass', PASS_AMOUNT, '0.10'] },
  // Flat $0.01 quote (Dec 18 2026): same quote as idle once the pass has sold.
  { name: 'pass sold, WATCH live', revenue: sold, hasSetup: true, want: ['discovery', DISCOVERY_AMOUNT, '0.01'] },
  { name: 'pass sold, idle', revenue: sold, hasSetup: false, want: ['discovery', DISCOVERY_AMOUNT, '0.01'] },
];

for (const s of states) {
  test(`signal quote equals the live 402 (${s.name})`, () => {
    const q = signalUrlQuote({ hasSetup: s.hasSetup, revenue: s.revenue });
    assert.deepEqual([q.sku, q.amount, q.price], s.want);
    const doc = paymentRequiredDocument({ resourceUrl: `${base}/api/x402/signal`, payTo, kind: 'signal', hasSetup: s.hasSetup, revenue: s.revenue, publicUrl: base, live });
    assert.equal(doc.accepts.length, 1, 'one SKU per URL');
    assert.equal(doc.accepts[0].amount, q.amount, '402 accepts amount');
    assert.equal(doc.till.sku, q.sku, '402 sku');
  });

  test(`catalog, openapi, llms and offer agree with the 402 (${s.name})`, () => {
    const q = signalUrlQuote({ hasSetup: s.hasSetup, revenue: s.revenue });
    const cat = wellKnownCatalog({ publicUrl: base, payTo, hasSetup: s.hasSetup, live, revenue: s.revenue, tape: [], allTiers: true });
    assert.deepEqual([cat.signalQuote.sku, cat.signalQuote.amount, cat.signalQuote.price], s.want);
    for (const row of cat.resources.filter((r) => r.url.endsWith('/api/x402/signal'))) {
      assert.equal(row.amount, q.amount, 'catalog signal row amount');
      assert.deepEqual(row.accepts.map((a) => a.amount), [q.amount]);
    }
    for (const t of cat.tiers) {
      if (t.pay === `${base}/api/x402/signal`) assert.equal(t.amount, q.amount, `tier ${t.sku} at /signal must equal the 402`);
    }
    const spec = agentOpenApi({ publicUrl: base, hasSetup: s.hasSetup, allTiers: true, signalQuote: q });
    assert.deepEqual(spec.paths['/api/x402/signal'].get['x-payment-info'].price, { mode: 'dynamic', currency: 'USD', min: '0.01', max: '0.10' });
    assert.ok(spec.paths['/api/x402/signal'].get.description.includes(q.amount));
    const txt = agentLlmsTxt({ publicUrl: base, hasSetup: s.hasSetup, signalQuote: q, allTiers: true });
    const line = txt.split('\n').find((l) => l.startsWith('Signal URL:'));
    assert.ok(line.includes(`${q.price} USDC (${q.amount} atomic), sku ${q.sku}`), line);
    assert.ok(txt.includes(SIGNAL_DISCLAIMER));
    const offer = publicOffer({ publicUrl: base, payTo, hasSetup: s.hasSetup, live, revenue: s.revenue, allTiers: true });
    assert.deepEqual([offer.signalQuote.sku, offer.signalQuote.amount], [q.sku, q.amount]);
  });
}

test('today: the 0.05 tier does not point at /api/x402/signal while that URL charges 0.10', () => {
  const q = signalUrlQuote({ hasSetup: false, revenue: unsold });
  const rows = x402Tiers({ publicUrl: base, hasSetup: false, allTiers: true, signalQuote: q });
  const alpha = rows.find((r) => r.sku === 'alpha');
  assert.equal(alpha.open, false);
  assert.equal(alpha.pay, null);
  assert.equal(alpha.price, '0.05', 'alpha price itself is unchanged');
  const pendingAlpha = x402Tiers({ publicUrl: base, hasSetup: true, allTiers: true, signalQuote: signalUrlQuote({ hasSetup: true, revenue: unsold }) }).find((r) => r.sku === 'alpha');
  assert.equal(pendingAlpha.open, false);
  assert.equal(pendingAlpha.closedReason, 'pass_first');
});

test('no SKU amount constant changed', () => {
  assert.deepEqual([DISCOVERY_AMOUNT, USDC_AMOUNT, PASS_AMOUNT], ['10000', '50000', '100000']);
});

test('openapi no longer advertises a different amount settling on the signal URL', () => {
  const spec = agentOpenApi({ publicUrl: base, hasSetup: false, signalQuote: signalUrlQuote({ hasSetup: false, revenue: sold }) });
  assert.equal(/cached 50000/.test(spec.paths['/api/x402/signal'].get.description), false);
});

test('a malformed X-Payment-Tx is reported as rejected, not as a missing signature', () => {
  assert.equal(rejectedTxInput({ headerTx: '0xdeadbeef' }), true);
  assert.equal(rejectedTxInput({ queryTx: 'not-a-hash' }), true);
  assert.equal(rejectedTxInput({ headerTx: '0x' + 'a'.repeat(64) }), false);
  assert.equal(rejectedTxInput({}), false);
  assert.match(TX_FORMAT_REJECTED, /^X-Payment-Tx rejected/);
  assert.equal(txRejectedReason('no matching USDC transfer'), 'X-Payment-Tx rejected: no matching USDC transfer');
  const src = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  assert.match(src, /badTx\s*\?\s*TX_FORMAT_REJECTED/);
  assert.match(src, /transaction not found on Base/);
});

test('payTo is never rewritten by the quote helpers', () => {
  const cat = wellKnownCatalog({ publicUrl: base, payTo, hasSetup: false, revenue: unsold, tape: [], allTiers: true });
  assert.equal(cat.payTo, payTo);
  assert.ok(cat.resources.every((r) => r.accepts.every((a) => a.payTo === payTo)));
});
