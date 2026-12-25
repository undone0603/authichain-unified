// Flat $0.01 quote on GET /api/x402/signal (Zac go, Dec 18 2026, Research chat t1221u;
// Research brief signal-receipt-sales-reality-2026-12-13 moves #2 and #4). Money-guard tests:
// /signal quotes 10000 atomic (0.01 Base USDC) both when hasSetup is false and when it is true,
// never 50000, once the first pass has sold; server.json states $0.01 per call and paper-tape output.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DISCOVERY_AMOUNT, USDC_AMOUNT, PASS_AMOUNT,
  signalUrlQuote, liveTerminalHtml, x402Tiers, paymentRequiredDocument, wellKnownCatalog, publicOffer, paymentHealth,
  matchRequirements, txSettlementSku, quotedAmountGuard, indexSignalAmount, listingKeepResources,
  agentBazaarWant, stateLiveCard, agentLlmsTxt,
} from '../src/x402.mjs';
import { SIGNAL_MCP_SERVER_JSON } from '../src/signal-mcp.mjs';
import { signalAgentCard } from '../src/signal-agent-card.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = 'https://signal.authichain.com';
const payTo = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const sold = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payments: 3, payers: {} };
const unsold = { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} };
const live = { symbol: '$T', status: 'WATCH', lp: 40000, bytecode: 'RPC OK 1KB', amount: '50000', sku: 'alpha', pay: `${base}/api/x402/signal` };
const sig = (amount) => ({ accepted: { amount }, payload: { authorization: { value: amount } } });

for (const hasSetup of [false, true]) {
  test(`flat quote: /api/x402/signal quotes 10000 (never 50000) with hasSetup=${hasSetup}, pass sold`, () => {
    const q = signalUrlQuote({ hasSetup, revenue: sold });
    assert.deepEqual([q.sku, q.amount, q.price], ['discovery', '10000', '0.01']);

    const doc = paymentRequiredDocument({ resourceUrl: `${base}/api/x402/signal`, payTo, kind: 'signal', hasSetup, revenue: sold, publicUrl: base, live, shopReady: hasSetup });
    assert.deepEqual(doc.accepts.map((a) => a.amount), [DISCOVERY_AMOUNT]);
    assert.equal(doc.till.sku, 'discovery');
    const docText = JSON.stringify({ resource: doc.resource, accepts: doc.accepts, fallback: doc.fallback, extensions: { fallback: doc.extensions?.fallback, settlement: doc.extensions?.settlement } });
    assert.doesNotMatch(docText, /50000|0\.05 USDC/);

    const cat = wellKnownCatalog({ publicUrl: base, payTo, hasSetup, live, revenue: sold, tape: [] });
    const row = cat.resources.find((r) => r.url.endsWith('/api/x402/signal'));
    assert.equal(row.amount, DISCOVERY_AMOUNT);
    assert.deepEqual(row.accepts.map((a) => a.amount), [DISCOVERY_AMOUNT]);
    assert.deepEqual([cat.signalQuote.sku, cat.signalQuote.amount], ['discovery', DISCOVERY_AMOUNT]);
    if (cat.live && String(cat.live.pay || cat.live.x402?.resource || '').endsWith('/api/x402/signal')) {
      assert.notEqual(cat.live.amount, USDC_AMOUNT, 'catalog live card paying /signal must not show 50000');
      assert.notEqual(cat.live.x402?.amount, USDC_AMOUNT);
    }

    // Money guard: 10000 settles/books on /signal; 50000 is refused on both rails.
    assert.equal(matchRequirements({ payTo, hasSetup, kind: 'signal', revenue: sold, payload: sig(DISCOVERY_AMOUNT) }).amount, DISCOVERY_AMOUNT);
    assert.equal(matchRequirements({ payTo, hasSetup, kind: 'signal', revenue: sold, payload: sig(USDC_AMOUNT) }), null);
    assert.equal(txSettlementSku({ kind: 'signal', live: hasSetup, value: DISCOVERY_AMOUNT, revenue: sold }).sku, 'discovery');
    assert.equal(txSettlementSku({ kind: 'signal', live: hasSetup, value: USDC_AMOUNT, revenue: sold }).ok, false);
    assert.equal(quotedAmountGuard({ kind: 'signal', hasSetup, revenue: sold, amount: USDC_AMOUNT }).ok, false);

    // Listing-keep / Bazaar index targets match the live 402.
    assert.equal(indexSignalAmount({ hasSetup, passSold: true }), DISCOVERY_AMOUNT);
    assert.equal(listingKeepResources({ hasSetup, revenue: sold }).find((r) => r.path === '/api/x402/signal').amount, DISCOVERY_AMOUNT);
  });
}

test('flat quote: both hasSetup states give the identical /signal quote', () => {
  assert.deepEqual(signalUrlQuote({ hasSetup: true, revenue: sold }), signalUrlQuote({ hasSetup: false, revenue: sold }));
});

test('flat quote: until the first pass sells, /signal still sells the pass (100000), unchanged', () => {
  for (const hasSetup of [false, true]) {
    assert.equal(signalUrlQuote({ hasSetup, revenue: unsold }).amount, PASS_AMOUNT);
    assert.equal(indexSignalAmount({ hasSetup, passSold: false }), PASS_AMOUNT);
  }
});

test('flat quote: /discovery and /pass keep their own fixed amounts', () => {
  assert.equal(quotedAmountGuard({ kind: 'discovery', amount: DISCOVERY_AMOUNT }).ok, true);
  assert.equal(quotedAmountGuard({ kind: 'discovery', amount: USDC_AMOUNT }).ok, false);
  assert.equal(quotedAmountGuard({ kind: 'pass', amount: PASS_AMOUNT }).ok, true);
  assert.equal(quotedAmountGuard({ kind: 'pass', amount: DISCOVERY_AMOUNT }).ok, false);
});

test('server.json is valid JSON stating $0.01 per call and paper-tape output', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'server.json'), 'utf8');
  const j = JSON.parse(raw);
  assert.equal(j.description, 'Base launchpad paper-tape JSON via x402: $0.01/call, Base USDC. Paper signal only.');
  assert.ok(j.description.length <= 100);
  const meta = j._meta['io.modelcontextprotocol.registry/publisher-provided'];
  assert.equal(meta.pricing.price, '0.01 USDC (10000 atomic) per call');
  assert.match(meta.pricing.unit, /per HTTP GET call/);
  assert.equal(meta.pricing.alphaLiveWatch, undefined);
  assert.equal(meta.pricing.discoveryIdle, undefined);
  assert.match(meta.output, /paper-tape/i);
  assert.doesNotMatch(raw, /0\.05|50000|live WATCH/);
  assert.deepEqual(j, JSON.parse(JSON.stringify(SIGNAL_MCP_SERVER_JSON)));
});

// F1051-1: after the first pass sells, the alpha card is closed for good.
const alphaCard = (page) => {
  const m = page.match(/<article class="tier[^"]*" data-sku="alpha"[\s\S]*?<\/article>/);
  assert.ok(m, 'alpha card present');
  return m[0];
};

for (const hasSetup of [false, true]) {
  for (const allTiers of [false, true]) {
  test(`F1051-1: pass sold closes the alpha card (hasSetup=${hasSetup}, allTiers=${allTiers})`, () => {
      const html = fs.readFileSync(path.join(ROOT, 'src/terminal.html'), 'utf8');
      const page = liveTerminalHtml(html, hasSetup, { allTiers, passSold: true });
      const card = alphaCard(page);
      assert.equal(card.includes('$0.05'), false, 'no $0.05 on the closed alpha card');
      assert.equal(page.includes('$0.05'), false, 'no $0.05 anywhere on the page');
      assert.equal(card.includes('data-pay'), false, 'no alpha pay link');
      assert.equal(card.includes('GET /api/x402/signal'), false, 'no alpha path text');
      assert.equal(card.includes('Pass first'), false);
      assert.equal((page.match(/class="tier/g) || []).length, (html.match(/class="tier/g) || []).length, 'cards stay');

      const quote = signalUrlQuote({ hasSetup, revenue: sold });
      const alpha = x402Tiers({ publicUrl: base, hasSetup, allTiers, signalQuote: quote }).find((r) => r.sku === 'alpha');
      assert.equal(alpha.open, false);
      assert.equal(alpha.closedReason, 'alpha_live', 'existing closed-card reason');
      assert.notEqual(alpha.closedReason, 'pass_first');
      assert.equal(alpha.price, null, 'no 0.05 price for the client to write back');
      assert.equal(alpha.pay, null);
      // The existing closed-label wording for closedReason alpha_live.
      assert.equal(html.includes("alpha_live: 'Pending ship'"), true);
    });

  test(`F1051-1: before the pass sells the alpha card is unchanged (hasSetup=${hasSetup}, allTiers=${allTiers})`, () => {
      const html = fs.readFileSync(path.join(ROOT, 'src/terminal.html'), 'utf8');
      assert.equal(liveTerminalHtml(html, hasSetup, { allTiers, passSold: false }), liveTerminalHtml(html, hasSetup, { allTiers }));
      const card = alphaCard(liveTerminalHtml(html, hasSetup, { allTiers, passSold: false }));
      assert.equal(card.includes('$0.05'), true);
      assert.equal(card.includes('data-pay href="/api/x402/signal"'), true);
      const quote = signalUrlQuote({ hasSetup, revenue: unsold });
      const alpha = x402Tiers({ publicUrl: base, hasSetup, allTiers, signalQuote: quote }).find((r) => r.sku === 'alpha');
      assert.equal(alpha.price, '0.05');
      assert.equal(alpha.closedReason, hasSetup ? 'pass_first' : 'no_live_watch');
    });
  }
}
