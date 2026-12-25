// Research brief signal-sales-blockers-2026-11-29, blocker 1 (PR A):
// stale-tape guard, 6-72 h Base candidate feed, ledger payment counter.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  staleTapeHours, tapeFreshness, scannerIsBooting, staleTapeBody, x402Tiers,
  closeCatalogForStaleTape, closeOfferForStaleTape, wellKnownCatalog, publicOffer,
  agentLlmsTxt, agentOpenApi, recordRevenue, outsideRevenue, emptyRevenue,
  ledgerPaymentSummary, revenueFromReceipts, passUnsold, SIGNAL_DISCLAIMER,
  STALE_TAPE_REASON, STALE_TAPE_RETRY_AFTER_SECONDS, STALE_TAPE_POLICY_LINE, staleTapeSentence, signalUrlQuote, closeHealthForStaleTape, paymentHealth,
} from '../src/x402.mjs';
import { sizePosition } from '../src/kelly.mjs';
import { collectGeckoAgedPools, mergeAgedFeed, passedTapeCards, rugScreen, RUG_DEFAULTS, WATCH_MIN_LP_USD, WATCH_MAX_LP_USD } from '../src/scanner.mjs';

const base = 'https://signal.authichain.com';
const payTo = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const NOW = Date.parse('2026-11-29T17:38:00Z');
const H = 3_600_000;

test('STALE_TAPE_HOURS defaults to 24, accepts a number, 0 turns the guard off', () => {
  assert.equal(staleTapeHours({}), 24);
  assert.equal(staleTapeHours({ STALE_TAPE_HOURS: '6' }), 6);
  assert.equal(staleTapeHours({ STALE_TAPE_HOURS: '0' }), 0);
  assert.equal(staleTapeHours({ STALE_TAPE_HOURS: 'abc' }), 24);
  assert.equal(staleTapeHours({ STALE_TAPE_HOURS: '-3' }), 24);
});

test('the Nov 21 tape is stale on Nov 29 and closes with stale_tape', () => {
  const f = tapeFreshness({ latestSignalAt: '2026-11-21T04:43:50.841Z', hours: 24, now: NOW });
  assert.equal(f.stale, true);
  assert.equal(f.closedReason, STALE_TAPE_REASON);
  assert.equal(f.cause, 'signal_older_than_limit');
  assert.ok(f.ageHours > 200);
});

test('a fresh signal is not stale; the guard is off at 0 hours', () => {
  assert.equal(tapeFreshness({ latestSignalAt: new Date(NOW - 2 * H).toISOString(), hours: 24, now: NOW }).stale, false);
  assert.equal(tapeFreshness({ latestSignalAt: '2026-11-01T00:00:00Z', hours: 0, now: NOW }).stale, false);
  assert.equal(tapeFreshness({ latestSignalAt: null, booting: true, hours: 0, now: NOW }).stale, false);
});

test('a booting scanner or a missing signal is stale', () => {
  assert.equal(scannerIsBooting({ polledAt: null, lastAction: 'next $X' }), true);
  assert.equal(scannerIsBooting({ polledAt: '2026-11-29T17:00:00Z', lastAction: 'booting DexScreener + Gecko tape' }), true);
  assert.equal(scannerIsBooting({ polledAt: '2026-11-29T17:00:00Z', lastAction: 'next $X · spike 2x · 40 Base tape' }), false);
  const booting = tapeFreshness({ latestSignalAt: new Date(NOW - H).toISOString(), booting: true, now: NOW });
  assert.equal(booting.stale, true);
  assert.equal(booting.cause, 'scanner_booting');
  assert.equal(tapeFreshness({ latestSignalAt: null, now: NOW }).cause, 'no_signal');
});

test('stale body is free and honest: no accepts, no amount, charged false, empty tape, disclaimer kept', () => {
  const body = staleTapeBody(tapeFreshness({ latestSignalAt: '2026-11-21T04:43:50Z', now: NOW }), { kind: 'discovery' });
  assert.equal(body.closedReason, 'stale_tape');
  assert.equal(body.charged, false);
  assert.deepEqual(body.tape, []);
  assert.equal(body.retryAfterSeconds, STALE_TAPE_RETRY_AFTER_SECONDS);
  assert.equal(body.accepts, undefined);
  assert.equal(body.amount, undefined);
  assert.equal(body.mode, 'paper');
  assert.equal(body.disclaimer, SIGNAL_DISCLAIMER);
  assert.match(body.message, /Nothing is charged/);
});

test('stale closes every tier with stale_tape; not stale leaves tiers as before', () => {
  const open = x402Tiers({ publicUrl: base, hasSetup: false, allTiers: true });
  assert.deepEqual(open.map((r) => r.open), [true, false, true]);
  const closed = x402Tiers({ publicUrl: base, hasSetup: false, allTiers: true, stale: true });
  assert.deepEqual(closed.map((r) => r.open), [false, false, false]);
  assert.ok(closed.every((r) => r.closedReason === 'stale_tape'));
  // Prices are unchanged: the guard closes sales, it does not reprice.
  assert.deepEqual(closed.map((r) => r.amount), open.map((r) => r.amount));
});

test('stale catalog lists no payable resource and no pay/next link', () => {
  const f = tapeFreshness({ latestSignalAt: '2026-11-21T04:43:50Z', now: NOW });
  const cat = wellKnownCatalog({ publicUrl: base, payTo, hasSetup: false, revenue: { usdcIn: {}, payers: {} }, tape: [], allTiers: true });
  assert.ok(cat.resources.length > 0);
  const closed = closeCatalogForStaleTape(cat, f);
  assert.deepEqual(closed.resources, []);
  assert.equal(closed.pay, undefined);
  assert.equal(closed.next, undefined);
  assert.equal(closed.closedReason, 'stale_tape');
  assert.ok(closed.tiers.every((r) => !r.open));
  assert.equal(closed.payTo, payTo, 'payTo is passed through untouched');
  assert.equal(closeCatalogForStaleTape(cat, { stale: false }), cat);
});

test('stale offer stays a 200 card but offers nothing to pay', () => {
  const f = tapeFreshness({ latestSignalAt: null, now: NOW });
  const offer = publicOffer({ publicUrl: base, payTo, hasSetup: false, allTiers: true });
  const closed = closeOfferForStaleTape(offer, f);
  assert.equal(closed.pay, null);
  assert.equal(closed.open, false);
  assert.equal(closed.closedReason, 'stale_tape');
  assert.match(closed.buy[0], /503/);
  assert.equal(closeOfferForStaleTape(offer, { stale: false }), offer);
});

test('llms.txt and openapi document the 503 and keep the paper wording', () => {
  for (const hasSetup of [false, true]) {
    const txt = agentLlmsTxt({ hasSetup });
    assert.match(txt, /HTTP 503/);
    assert.ok(txt.includes(SIGNAL_DISCLAIMER));
  }
  const spec = agentOpenApi({ publicUrl: base, hasSetup: false, allTiers: true });
  for (const p of ['/api/x402/signal', '/api/x402/discovery', '/api/x402/pass']) {
    assert.ok(spec.paths[p].get.responses['503'], p);
  }
  assert.equal(spec.paths['/offer'].get.responses['503'], undefined);
});

test('server wires the guard into handlePaid before any settlement', () => {
  const src = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const guard = src.indexOf('if (staleTapeRefusal(res, { kind, tx, payload })) return;');
  assert.ok(guard > 0, 'guard call present');
  assert.ok(guard < src.indexOf('const settled = await settleAuthorization('), 'guard runs before facilitator settle');
  assert.ok(guard < src.indexOf("rpcCall('eth_getTransactionReceipt'"), 'guard runs before tx verification');
  assert.match(src, /send\(res, 503, staleTapeBody\(/);
  assert.match(src, /'Retry-After': String\(STALE_TAPE_RETRY_AFTER_SECONDS\)/);
});

test('server keeps scanning while a paper position is open', () => {
  const src = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('async function runPipeline()'), src.indexOf('function tapeLimits()'));
  assert.match(body, /await quoteOpenTrade\(\);\s*if \(state\.activeTrade\) \{[\s\S]*runScanner\(\);\s*refreshTapeOnly\(candidates\);/);
  assert.match(src, /paper position voided unmarked, no order placed/);
});

// ---- 6-72 h Base candidate feed ----
const pool = (addr, hoursOld) => ({
  relationships: { base_token: { data: { id: `base_${addr}` } } },
  attributes: { pool_created_at: new Date(NOW - hoursOld * H).toISOString() },
});
const A = '0x' + '1'.repeat(40);
const B = '0x' + '2'.repeat(40);
const C = '0x' + '3'.repeat(40);
const D = '0x' + '4'.repeat(40);

test('aged feed keeps only pools 6-72 h old', () => {
  const rows = collectGeckoAgedPools({ data: [pool(A, 2), pool(B, 7), pool(C, 71), pool(D, 80)] }, { now: NOW });
  assert.deepEqual(rows.map((r) => r.tokenAddress), [B, C]);
  assert.deepEqual(collectGeckoAgedPools(null, { now: NOW }), []);
  assert.deepEqual(collectGeckoAgedPools({ data: [{ relationships: {}, attributes: {} }] }, { now: NOW }), []);
});

test('aged feed cache merges, dedupes, drops rows past 72 h and caps', () => {
  const first = mergeAgedFeed([], collectGeckoAgedPools({ data: [pool(B, 7), pool(C, 70)] }, { now: NOW }), { now: NOW });
  assert.equal(first.length, 2);
  const later = mergeAgedFeed(first, collectGeckoAgedPools({ data: [pool(B, 7)] }, { now: NOW + 3 * H }), { now: NOW + 3 * H });
  assert.deepEqual(later.map((r) => r.tokenAddress), [B], 'C aged past 72 h and dropped');
  const many = Array.from({ length: 60 }, (_, i) => ({ tokenAddress: '0x' + String(i).padStart(40, '0'), poolCreatedAt: new Date(NOW - (10 + i) * H).toISOString() }));
  assert.equal(mergeAgedFeed([], many, { now: NOW, cap: 40 }).length, 40);
});

test('the rug screen and LP band are unchanged (screen not loosened)', () => {
  assert.deepEqual(RUG_DEFAULTS, { MAX_BUY_PRESSURE_PCT: 85, MIN_SELLS: 5, MIN_PAIR_AGE_MIN: 360 });
  assert.equal(WATCH_MIN_LP_USD, 4000);
  assert.equal(WATCH_MAX_LP_USD, 50000);
  assert.equal(rugScreen({ buyFlowPct: 60, m5Sells: 9, pairAgeMin: 120 }).pass, false, 'pair under 6 h');
  assert.equal(rugScreen({ buyFlowPct: 90, m5Sells: 9, pairAgeMin: 600 }).pass, false, 'one-sided flow');
  assert.equal(rugScreen({ buyFlowPct: 60, m5Sells: 2, pairAgeMin: 600 }).pass, false, 'too few sells');
  assert.equal(rugScreen({ buyFlowPct: 60, m5Sells: 9, pairAgeMin: 600 }).pass, true);
  const cand = (lp) => ({ symbol: '$X', tokenAddress: A, pairAddress: B, source: 'launchpad', liquidityUsd: lp });
  assert.equal(passedTapeCards([cand(3000)], {}).length, 0, 'LP under band');
  assert.equal(passedTapeCards([cand(60000)], {}).length, 0, 'LP over band');
  assert.equal(passedTapeCards([cand(12000)], {}).length, 1);
});

// ---- ledger payment counter ----
test('F3: a payment with no readable payer is not an outside buyer; it is shown beside the totals', () => {
  let rev = emptyRevenue();
  rev = recordRevenue(rev, { payer: '', sku: 'discovery', at: 1 });
  rev = recordRevenue(rev, { payer: '0xd34ea7278e6bd48defe656bbe263aef11101469c', sku: 'discovery', at: 2 });
  const out = outsideRevenue(rev);
  assert.equal(out.payments, 1);
  assert.equal(out.payerCount, 1);
  assert.equal(out.usdcInTotal, 10000);
  assert.deepEqual(out.unattributed, { count: 1, usdcAtomic: 10000 });
  assert.equal(passUnsold(rev), true, 'pass price hold is unaffected');
});

test('F3: ledger counter splits outside, house and unattributed; counts nothing on a broken chain', () => {
  const rows = [
    { tag: 'BOOT', symbol: 'AGENTZ' },
    { tag: 'ENTER', symbol: '$LAPTOP' },
    { tag: 'PAYMENT', rightNote: '0.01 USDC', meta: { sku: 'discovery', payer: '0xa1d1000000000000000000000000000000000001' } },
    { tag: 'PAYMENT', rightNote: '0.05 USDC', meta: { sku: 'alpha', payer: '0x92dd23e0ef520d30ed1fd10b93586e6188934ae7' } },
    { tag: 'PAYMENT', rightNote: '0.01 USDC', reason: 'facilitator 0xabc from unknown', meta: { sku: 'discovery', payer: null } },
  ];
  const ok = ledgerPaymentSummary(rows, { verified: true });
  assert.equal(ok.receipts, 3);
  assert.equal(ok.houseReceipts, 1);
  assert.equal(ok.unattributedReceipts, 1);
  assert.equal(ok.outsideReceipts, 1);
  assert.equal(ledgerPaymentSummary(rows, { verified: false }).receipts, 0);
  const out = outsideRevenue(revenueFromReceipts(rows));
  assert.equal(out.payments, 1, 'only the attributed outside payer');
  assert.equal(out.unattributed.count, 1);
});

test('ledger with only BOOT/ENTER receipts honestly reads 0', () => {
  const ok = ledgerPaymentSummary([{ tag: 'BOOT' }, { tag: 'ENTER' }], { verified: true });
  assert.equal(ok.receipts, 0);
});

// ---- F1: no payment invitation while stale ----
const STALE = tapeFreshness({ latestSignalAt: '2026-11-21T04:43:50.841Z', hours: 24, now: NOW });

test('F1(b): stale llms.txt leads with the pause sentence and drops every payment line', () => {
  const txt = agentLlmsTxt({ publicUrl: base, hasSetup: false, allTiers: true, signalQuote: signalUrlQuote({ hasSetup: false, revenue: { usdcIn: {} } }), staleTape: STALE });
  const lines = txt.split('\n');
  assert.equal(lines[3], `Sales are paused: the tape is stale (newest signal ${STALE.ageHours}h old, limit 24h). Paid URLs answer HTTP 503 with Retry-After 900. Do not send a transfer now.`);
  for (const gone of ['Idle tape:', 'Signal URL:', 'Tape pass:', 'Pay to ', 'Settle with ', 'The payable SKU', 'USDC (', 'Use /offer for the currently payable']) {
    assert.equal(txt.includes(gone), false, gone);
  }
  assert.ok(txt.includes(SIGNAL_DISCLAIMER));
  assert.ok(txt.includes(STALE_TAPE_POLICY_LINE));
  const fresh = agentLlmsTxt({ publicUrl: base, hasSetup: false, allTiers: true });
  assert.ok(fresh.includes('Signal URL:') && fresh.includes('Its 402 is authoritative'));
});

test('F1(b): stale sentence covers booting and no-signal causes too', () => {
  assert.match(staleTapeSentence(tapeFreshness({ booting: true, latestSignalAt: null, now: NOW })), /^Sales are paused: the tape is stale \(scanner still booting, limit 24h\)\. .*Do not send a transfer now\.$/);
  assert.match(staleTapeSentence(tapeFreshness({ latestSignalAt: null, now: NOW })), /\(no signal yet, limit 24h\)/);
});

test('F1(b): stale openapi has no x-payment-info, keeps the 503, and uses the pause sentence', () => {
  const spec = agentOpenApi({ publicUrl: base, hasSetup: false, allTiers: true, signalQuote: signalUrlQuote({ hasSetup: false, revenue: { usdcIn: {} } }), staleTape: STALE });
  assert.equal(spec.info.description, staleTapeSentence(STALE));
  for (const p of ['/api/x402/signal', '/api/x402/discovery', '/api/x402/pass']) {
    assert.equal(spec.paths[p].get['x-payment-info'], undefined, p);
    assert.ok(spec.paths[p].get.responses['503'], p);
  }
  const fresh = agentOpenApi({ publicUrl: base, hasSetup: false, allTiers: true });
  assert.ok(fresh.paths['/api/x402/discovery'].get['x-payment-info']);
});

test('F1(c): stale catalog drops signalQuote', () => {
  const cat = wellKnownCatalog({ publicUrl: base, payTo, hasSetup: false, revenue: { usdcIn: {}, payers: {} }, tape: [], allTiers: true });
  assert.ok(cat.signalQuote);
  assert.equal('signalQuote' in closeCatalogForStaleTape(cat, STALE), false);
});

test('F1(d): stale offer nulls amount, sku, settlement and signalQuote and replaces the description', () => {
  const offer = publicOffer({ publicUrl: base, payTo, hasSetup: false, allTiers: true, revenue: { usdcIn: {}, payers: {} } });
  const closed = closeOfferForStaleTape(offer, STALE);
  for (const k of ['amount', 'sku', 'settlement', 'signalQuote', 'pay']) assert.equal(closed[k], null, k);
  assert.equal(closed.description, 'Sales are paused because the tape is stale. Nothing is offered for payment right now.');
  assert.equal(/0\.01 USDC|10000/.test(JSON.stringify({ d: closed.description, b: closed.buy })), false);
});

test('F1(e): stale policy line is the exact gate text', () => {
  assert.equal(STALE_TAPE_POLICY_LINE, 'Stale tape: when no signal has cleared within the stale-tape window, paid URLs answer HTTP 503 with Retry-After and closedReason stale_tape, and no payment is requested. A transfer already sent is still honoured with X-Payment-Tx and served the stale tape with its age shown.');
});

// ---- F4: voids are public ----
test('F4: voided paper trades are a distinct VOID receipt and appear in every public W/L', () => {
  const src = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  assert.match(src, /logDecision\('VOID', trade\.symbol, reason, 'paper void', \{[^}]*void: true/);
  assert.match(src, /state\.equity\.voids = Number\(state\.equity\.voids \|\| 0\) \+ 1/);
  assert.equal(/logDecision\('SKIP', trade\.symbol, reason, '(paper|entry) void'/.test(src), false);
  assert.match(src, /logDecision\('VOID', trade\.symbol, reason, 'entry void'/);
  const html = fs.readFileSync(new URL('../src/terminal.html', import.meta.url), 'utf8');
  assert.match(html, /\$\('res-wl'\)\.textContent = [^\n]*eq\.voids/);
  assert.match(html, /\$\('f-wl'\)\.innerHTML = [^\n]*eq\.voids/);
  const brief = fs.readFileSync(new URL('../src/daily-briefing.mjs', import.meta.url), 'utf8');
  assert.match(brief, /Win \/ Loss Record: [^\n]*voids/);
});

test('F4: the public Kelly win rate counts voids in the denominator; sizing math unchanged', () => {
  const args = { wins: 3, losses: 1, grossWinPct: 60, grossLossPct: 6, consecutiveLosses: 0, equity: 100, minPct: 0.1, maxPct: 0.05, defaultPct: 0.28 };
  const plain = sizePosition(args);
  const withVoid = sizePosition({ ...args, voids: 1 });
  assert.match(plain.formula, /W:75%/);
  assert.match(withVoid.formula, /^Half-Kelly \(W:75% on 3W\/1L · 1 void, win rate incl voids 60% R:/);
  assert.match(plain.formula, /^Half-Kelly \(W:75% on 3W\/1L R:/);
  assert.equal(withVoid.pct, plain.pct);
  assert.match(sizePosition({ ...args, wins: 0, losses: 3, voids: 2 }).formula, /0W\/3L\/2V/);
});

test('F4: VOID receipts still seed the scanner re-entry cooldown like the old SKIP did', async () => {
  const { seedRejectionsFromChain } = await import('../src/scanner.mjs');
  const now = Date.parse('2026-11-29T12:00:00Z');
  const seeded = seedRejectionsFromChain([{ tag: 'VOID', symbol: '$LAPTOP', reason: 'no live quote 24h', iso: '2026-11-29T11:55:00Z', meta: { void: true } }], now);
  assert.equal(seeded.length, 1);
});

test('F5: stale /api/x402/health invites no payment and keeps ok unchanged', () => {
  const health = paymentHealth({ payTo, facilitatorUrl: 'https://facilitator.example', hasSetup: false, revenue: { usdcIn: {}, payers: {} }, publicUrl: base });
  assert.ok(health.amount && health.next && /X-Payment-Tx/.test(health.charge), 'fresh health invites payment');
  const closed = closeHealthForStaleTape(health, STALE);
  assert.equal(closed.ok, health.ok);
  for (const k of ['amount', 'amounts', 'next']) assert.equal(closed[k], null, k);
  assert.equal(closed.charge, staleTapeSentence(STALE));
  assert.equal(closed.offer.pay, null);
  assert.equal(closed.offer.amount, null);
  assert.equal(closed.open, false);
  assert.equal(closed.closedReason, 'stale_tape');
  assert.deepEqual(Object.keys(closed.staleTape).sort(), ['ageHours', 'cause', 'latestSignalAt', 'staleTapeHours']);
  assert.equal(/Settle with|settles with|Payable|quote right now/.test(JSON.stringify(closed)), false);
  assert.equal(closeHealthForStaleTape(health, { stale: false }), health);
});

test('F6(b): no openapi path text invites payment while stale', () => {
  for (const hasSetup of [false, true]) {
    const spec = agentOpenApi({ publicUrl: base, hasSetup, allTiers: true, signalQuote: signalUrlQuote({ hasSetup, revenue: { usdcIn: {} } }), staleTape: STALE });
    for (const [p, row] of Object.entries(spec.paths)) {
      assert.equal(/Payable|Settle with|quote right now/.test(JSON.stringify(row)), false, p);
    }
    assert.equal(spec.paths['/api/x402/signal'].get.summary, 'Sales paused: stale tape');
    assert.equal(spec.paths['/api/x402/signal'].get.description, staleTapeSentence(STALE));
    assert.equal(spec.paths['/offer'].get.summary, 'Offer card (sales paused while the tape is stale)');
  }
  const fresh = agentOpenApi({ publicUrl: base, hasSetup: false, allTiers: true });
  assert.match(JSON.stringify(fresh.paths), /Settle with/);
});

test('N1: x402Tiers blanks every pay link while stale and keeps them when fresh', () => {
  const fresh = x402Tiers({ publicUrl: base, hasSetup: false, allTiers: true });
  assert.ok(fresh.some((row) => row.pay));
  const stale = x402Tiers({ publicUrl: base, hasSetup: false, allTiers: true, stale: true });
  for (const row of stale) {
    assert.equal(row.pay, null, row.sku);
    assert.equal(row.open, false);
    assert.equal(row.closedReason, 'stale_tape');
  }
  const offer = closeOfferForStaleTape({ amount: 10000, tiers: fresh }, STALE);
  for (const row of offer.tiers) assert.equal(row.pay, null);
  const cat = closeCatalogForStaleTape({ resources: [], tiers: fresh }, STALE);
  for (const row of cat.tiers) assert.equal(row.pay, null);
});

test('CFA-953: the stale guard refuses any new payment payload, pass holder or not; only a bare tx is honoured', () => {
  const src = fs.readFileSync(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('function staleTapeRefusal'), src.indexOf('async function handlePaid'));
  assert.match(fn, /if \(tx && !looksLikePaymentPayload\(payload\)\) return false;/);
  assert.equal(/activePassFor/.test(fn), false, 'no pass-holder bypass');
});
