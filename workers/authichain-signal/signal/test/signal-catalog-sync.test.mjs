// Catalog-sync (PR B): listings follow the live 402, AuthiChain Signal naming,
// stable tags/leads, HTML /offer, and no public payer data. Display only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendReceipt, genesisHash } from '../src/ledger.mjs';
import {
  SIGNAL_SERVICE_NAME, SIGNAL_RESOURCE_TAGS, CONTACT_EMAIL, OPENAPI_GUIDANCE, SIGNAL_DISCLAIMER, closeHealthForStaleTape, closeOfferForStaleTape,
  X402_PAYMENT_PROTOCOLS, DISCOVERY_AMOUNT, USDC_AMOUNT, PASS_AMOUNT,
  DISCOVERY_PRICE, PASS_PRICE, ALPHA_PRICE,
  signalUrlQuote, paymentRequiredDocument, wellKnownCatalog, paymentHealth,
  publicOffer, agentOpenApi, bazaarExtension, resourceDescriptor,
  listingKeepResources, agentBazaarWant, wantsOfferHtml, offerHtmlPage,
  lowestOpenAmount, usdcPrice, omitPublicPayerFields, isWashPayer, isHousePayer,
  HOUSE_PAYERS, stableResourceLead, signalServiceName, legacyRoutesClosed,
  agentLlmsTxt, publicOperatingRecord, operatingRecord, redactPublicText, outsideRevenue,
  ledgerPaymentSummary, outsidePaymentEvents, outsideDaySeries, repeatPurchaseCount,
} from '../src/x402.mjs';

const base = 'https://signal.authichain.com';
const payTo = '0xC0D26735fd9e868eacc60400ef3171Fa4161177f';
const unsold = { usdcIn: { discovery: 0, alpha: 0, pass: 0 }, payers: {} };
const sold = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} };
const live = { symbol: '$T', status: 'WATCH', lp: 12000, bytecode: 'RPC OK 3.5KB' };
const tapeHead = { symbol: '$1KTO10', lp: 10065, status: 'TAPE' };
const BUYER = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

const states = [
  { name: 'pass unsold, no WATCH', hasSetup: false, revenue: unsold, passActive: false, want: ['pass', PASS_AMOUNT] },
  { name: 'pass unsold, WATCH live', hasSetup: true, revenue: unsold, passActive: false, want: ['pass', PASS_AMOUNT] },
  // Flat $0.01 quote (Dec 18 2026).
  { name: 'post-sale, WATCH live', hasSetup: true, revenue: sold, passActive: true, want: ['discovery', DISCOVERY_AMOUNT] },
  { name: 'post-sale, idle', hasSetup: false, revenue: sold, passActive: false, want: ['discovery', DISCOVERY_AMOUNT] },
];

function firstSentence(text) {
  return String(text || '').split('.')[0];
}

function assertStableLead(text, label) {
  const lead = firstSentence(text);
  assert.equal(/\$[A-Z0-9]{2,}/i.test(lead), false, `${label} first sentence has a tape symbol: ${lead}`);
  assert.equal(/\$TICKER/i.test(lead), false, `${label} first sentence has $TICKER`);
  assert.equal(/\bLP\s+\d+/i.test(lead), false, `${label} first sentence has LP numbers: ${lead}`);
}

function catalogByPath(cat, suffix) {
  return (cat.resources || []).find((row) => String(row.url || '').endsWith(suffix));
}

for (const s of states) {
  const quote = signalUrlQuote({ hasSetup: s.hasSetup, revenue: s.revenue });
  const card = s.hasSetup ? live : tapeHead;

  test(`live 402, catalog, well-known and Bazaar amounts match (${s.name})`, () => {
    assert.deepEqual([quote.sku, quote.amount], s.want);
    const doc = paymentRequiredDocument({
      resourceUrl: `${base}/api/x402/signal`, payTo, kind: 'signal',
      hasSetup: s.hasSetup, revenue: s.revenue, publicUrl: base, live: card, passActive: s.passActive,
    });
    assert.equal(doc.accepts[0].amount, quote.amount, '402 amount');
    const cat = wellKnownCatalog({
      publicUrl: base, payTo, hasSetup: s.hasSetup, live: card, revenue: s.revenue,
      tape: [], passActive: s.passActive,
    });
    const signalRow = catalogByPath(cat, '/api/x402/signal');
    const discoveryRow = catalogByPath(cat, '/api/x402/discovery');
    const passRow = catalogByPath(cat, '/api/x402/pass');
    assert.ok(signalRow && discoveryRow && passRow, 'catalog lists discovery, signal and pass');
    assert.equal(signalRow.amount, quote.amount, 'catalog /signal amount');
    assert.deepEqual(signalRow.accepts.map((a) => a.amount), [quote.amount]);
    assert.equal(cat.signalQuote.amount, quote.amount);
    const closed = legacyRoutesClosed(s.hasSetup, false);
    assert.equal(discoveryRow.open, !closed);
    if (discoveryRow.open) assert.equal(discoveryRow.amount, DISCOVERY_AMOUNT);
    else {
      assert.equal(discoveryRow.closedReason, 'alpha_live');
      assert.equal(discoveryRow.amount, undefined, 'closed catalog rows omit amount');
    }
    if (closed || s.passActive) {
      assert.equal(passRow.open, false);
      assert.ok(passRow.closedReason === 'alpha_live' || passRow.closedReason === 'pass_active');
      assert.equal(passRow.amount, undefined, 'closed catalog rows omit amount');
    } else {
      assert.equal(passRow.open, true);
      assert.equal(passRow.amount, PASS_AMOUNT);
    }
    const health = paymentHealth({
      payTo, facilitatorUrl: 'https://facilitator.payai.network', hasSetup: s.hasSetup,
      publicUrl: base, revenue: s.revenue, live: card, passActive: s.passActive,
    });
    assert.equal(health.bazaar.amount, quote.amount, 'health bazaar amount');
    assert.ok(String(health.bazaar.resource).endsWith('/api/x402/signal'));
    const keep = listingKeepResources({ hasSetup: s.hasSetup, passActive: s.passActive, signalAmount: quote.amount });
    const keepSignal = keep.find((row) => row.path === '/api/x402/signal');
    assert.equal(keepSignal.amount, quote.amount);
    const want = agentBazaarWant({ publicBase: base, hasSetup: s.hasSetup, signalAmount: quote.amount });
    assert.equal(want.amount, quote.amount);
    assert.ok(want.resource.endsWith('/api/x402/signal'));
  });

  test(`next.pay never points at a 410 path (${s.name})`, () => {
    const closed = legacyRoutesClosed(s.hasSetup, false);
    const docs = [
      paymentRequiredDocument({
        resourceUrl: `${base}/api/x402/signal`, payTo, kind: 'signal',
        hasSetup: s.hasSetup, revenue: s.revenue, publicUrl: base, live: card, passActive: s.passActive,
      }),
      paymentRequiredDocument({
        resourceUrl: `${base}/api/x402/discovery`, payTo, kind: 'discovery',
        hasSetup: s.hasSetup, revenue: s.revenue, publicUrl: base, live: card, passActive: s.passActive, shopReady: s.hasSetup,
      }),
      wellKnownCatalog({
        publicUrl: base, payTo, hasSetup: s.hasSetup, live: card, revenue: s.revenue,
        tape: [], passActive: s.passActive,
      }),
      paymentHealth({
        payTo, facilitatorUrl: 'https://facilitator.example', hasSetup: s.hasSetup,
        publicUrl: base, revenue: s.revenue, live: card, passActive: s.passActive,
      }),
    ];
    for (const doc of docs) {
      for (const link of [doc.next?.pay, doc.next?.x402?.resource].filter(Boolean)) {
        const pathname = new URL(link, base).pathname;
        if (pathname.endsWith('/api/x402/pass')) {
          assert.equal(closed, false, 'next.pay /pass while routes closed');
          assert.equal(s.passActive, false, 'next.pay /pass while pass_active');
        }
      }
    }
  });

  test(`AuthiChain Signal name, stable tags, stable lead (${s.name})`, () => {
    for (const kind of ['signal', 'discovery']) {
      const doc = paymentRequiredDocument({
        resourceUrl: `${base}/api/x402/${kind}`, payTo, kind,
        hasSetup: s.hasSetup, revenue: s.revenue, publicUrl: base, live: card, passActive: s.passActive, shopReady: s.hasSetup,
      });
      // 410 bodies are not built here; paymentRequiredDocument still describes the resource.
      assert.equal(doc.resource.serviceName, SIGNAL_SERVICE_NAME, `${kind} 402 serviceName`);
      assert.deepEqual(Object.keys(doc.extensions.bazaar).sort(), ['info', 'schema'], `${kind} bazaar keys`);
      assert.deepEqual(doc.resource.tags, SIGNAL_RESOURCE_TAGS, `${kind} tags`);
      assert.equal(doc.resource.tags.includes('alpha'), false, `${kind} tags have alpha`);
      assertStableLead(doc.resource.description, `${kind} 402`);
      assert.equal(signalServiceName(kind, `${base}/api/x402/${kind}`), SIGNAL_SERVICE_NAME);
    }
    const cat = wellKnownCatalog({
      publicUrl: base, payTo, hasSetup: s.hasSetup, live: card, revenue: s.revenue,
      tape: [], passActive: s.passActive,
    });
    for (const suffix of ['/api/x402/signal', '/api/x402/discovery', '/api/x402/pass']) {
      const row = catalogByPath(cat, suffix);
      assert.equal(row.serviceName, SIGNAL_SERVICE_NAME, `${suffix} catalog serviceName`);
      assert.equal(row.tags.includes('alpha'), false);
      assertStableLead(row.description, `catalog ${suffix}`);
    }
  });
}

test('bazaar extension has output schema and a fake paid example, no real payer', () => {
  const ext = bazaarExtension({ sku: 'discovery', symbol: '$SUZY' });
  assert.deepEqual(Object.keys(ext.bazaar).sort(), ['info', 'schema']);
  assert.ok(ext.bazaar.schema.properties.output);
  const example = ext.bazaar.info.output.example;
  assert.equal(example.protocol, 'x402-base-v2');
  assert.equal(example.mode, 'paper');
  assert.ok(example.sku);
  assert.equal(example.payer, '0x0000000000000000000000000000000000000000');
  assert.equal(example.tx, '0x' + '0'.repeat(64));
  assert.equal(example.txHash, '0x' + '0'.repeat(64));
  assert.equal(String(example.signal?.symbol || '').includes('$SUZY'), false);
  assert.equal(JSON.stringify(example).includes(BUYER), false);
});

test('openapi documents guidance, contact, protocols, dynamic/fixed prices, offer security, and the pass', () => {
  const spec = agentOpenApi({ publicUrl: base, version: '2.2.8-paper', hasSetup: false, signalQuote: signalUrlQuote({ hasSetup: false, revenue: sold }) });
  assert.equal(spec.info['x-guidance'], OPENAPI_GUIDANCE);
  assert.equal(spec.info.contact.email, CONTACT_EMAIL);
  assert.deepEqual(spec.paths['/api/x402/signal'].get['x-payment-info'].protocols, X402_PAYMENT_PROTOCOLS);
  assert.deepEqual(spec.paths['/api/x402/signal'].get['x-payment-info'].price, { mode: 'dynamic', currency: 'USD', min: DISCOVERY_PRICE, max: PASS_PRICE });
  assert.deepEqual(spec.paths['/api/x402/discovery'].get['x-payment-info'].price, { mode: 'fixed', currency: 'USD', amount: DISCOVERY_PRICE });
  assert.deepEqual(spec.paths['/offer'].get.security, []);
  assert.equal(spec.info.title, SIGNAL_SERVICE_NAME);
  assert.ok(spec.paths['/api/x402/pass']);
  assert.equal(spec.paths['/api/x402/pass'].get['x-payment-info'].price.amount, PASS_PRICE);
  assert.match(spec.paths['/api/x402/pass'].get.description, /60-minute/);
  assert.match(spec.paths['/api/x402/pass'].get.description, /410 pass_active/);
  assert.ok(spec.paths['/api/x402/pass'].get.responses['410']);
  const liveClosed = agentOpenApi({ publicUrl: base, hasSetup: true, allTiers: false });
  assert.equal(liveClosed.paths['/api/x402/discovery'].get['x-payment-info'], undefined);
  assert.equal(liveClosed.paths['/api/x402/pass'].get['x-payment-info'], undefined);
  const passHeld = agentOpenApi({ publicUrl: base, hasSetup: false, passActive: true });
  assert.equal(passHeld.paths['/api/x402/pass'].get['x-payment-info'], undefined);
  assert.ok(passHeld.paths['/api/x402/discovery'].get['x-payment-info']);
  const llms = agentLlmsTxt({ publicUrl: base, hasSetup: false });
  assert.match(llms, /^# AuthiChain Signal/m);
  assert.equal(/AgentZ/.test(llms), false);
});

test('HTML /offer uses AuthiChain Signal, a derived from $price, og tags, and escapes values', () => {
  assert.equal(wantsOfferHtml('text/html'), true);
  assert.equal(wantsOfferHtml('application/json'), false);
  assert.equal(wantsOfferHtml('text/html, application/json;q=0.9'), true);
  assert.equal(wantsOfferHtml('application/json, text/html;q=0.8'), false);
  assert.equal(wantsOfferHtml('*/*'), false);
  const offer = publicOffer({ publicUrl: base, payTo, hasSetup: false, revenue: sold, live: tapeHead });
  const from = usdcPrice(lowestOpenAmount({ hasSetup: false, revenue: sold, passActive: false }));
  assert.equal(from, DISCOVERY_PRICE);
  const html = offerHtmlPage({ ...offer, sku: 'discovery<script>', amount: DISCOVERY_AMOUNT }, { canonical: `${base}/offer`, fromPrice: from });
  assert.match(html, /<title>AuthiChain Signal<\/title>/);
  assert.match(html, new RegExp(`from \\$${from.replace('.', '\\.')}`));
  assert.match(html, /property="og:title"/);
  assert.match(html, /property="og:description"/);
  assert.match(html, /name="twitter:card"/);
  assert.match(html, new RegExp(`rel="canonical" href="${base}/offer"`));
  assert.equal(html.includes('<script>'), false);
  assert.match(html, /How to pay/);
  const liveFrom = usdcPrice(lowestOpenAmount({ hasSetup: true, revenue: unsold, passActive: false }));
  assert.equal(liveFrom, PASS_PRICE, 'only /signal is open, from $0.10');
});

test('F25-2/F25-3: offer JSON uses a stable lead, later tape head, and the paper disclaimer', () => {
  const alpha = publicOffer({ publicUrl: base, payTo, hasSetup: true, revenue: sold, live: { symbol: '$SUZY', lp: 20547, status: 'WATCH', bytecode: 'RPC OK 1KB' } });
  // Flat $0.01 quote (Dec 18 2026): with the pass sold, /offer follows the 10000 /signal quote.
  assert.equal(alpha.sku, 'discovery');
  assert.equal(alpha.amount, DISCOVERY_AMOUNT);
  assert.doesNotMatch(alpha.description, /0\.05|50000/);
  assert.equal(/\$SUZY/.test(firstSentence(alpha.description)), false);
  assert.match(alpha.description, /Paper signal, not financial advice; no order is placed/);
  assert.equal(alpha.product.includes('$SUZY'), false);
  const idle = publicOffer({ publicUrl: base, payTo, hasSetup: false, revenue: sold, live: tapeHead });
  assert.equal(idle.sku, 'discovery');
  assert.match(idle.description, /Paper signal, not financial advice; no order is placed/);
  assert.ok(idle.description.includes(SIGNAL_DISCLAIMER));
});

test('P2-A: stale HTML /offer and health.bazaar advertise no price', () => {
  const freshness = { stale: true, cause: 'stale_tape', latestSignalAt: '2026-11-01T00:00:00.000Z', ageHours: 30, staleTapeHours: 24 };
  const offer = closeOfferForStaleTape(publicOffer({ publicUrl: base, payTo, hasSetup: true, revenue: unsold, live }), freshness);
  assert.equal(offer.amount, null);
  const html = offerHtmlPage(offer, { canonical: `${base}/offer`, fromPrice: null });
  assert.match(html, /Sales paused/);
  assert.equal(/from \$/.test(html), false);
  assert.equal(/0\.10/.test(html), false);
  const health = closeHealthForStaleTape(paymentHealth({
    payTo, facilitatorUrl: 'https://facilitator.example', hasSetup: true, publicUrl: base, revenue: unsold, live,
  }), freshness);
  assert.equal(health.bazaar.amount, undefined);
  assert.equal(health.bazaar.sku, undefined);
  assert.equal(health.amount, null);
});

test('omitPublicPayerFields drops lastPayer and the first-buyer prefix', () => {
  const zeroTx = '0x' + '0'.repeat(64);
  const body = omitPublicPayerFields({
    payTo,
    asset: ASSET,
    lastPayer: '0xaaaa…',
    revenue: { lastPayer: BUYER, payments: 1, usdcInTotal: 100000, payers: { [BUYER.toLowerCase()]: { count: 1 } } },
    note: `payer ${BUYER} 0xaaaa…`,
    lastClear: { symbol: '$T', tokenAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', pairAddress: '0xcccccccccccccccccccccccccccccccccccccccc' },
    example: { tx: zeroTx, txHash: zeroTx, payer: BUYER },
    reason: `facilitator ${zeroTx} from ${BUYER}`,
  }, { payTo, asset: ASSET });
  assert.equal(body.lastPayer, undefined);
  assert.equal(body.revenue.lastPayer, undefined);
  assert.equal(body.revenue.payers, undefined);
  assert.equal(body.revenue.payments, 1);
  assert.equal(body.lastClear.tokenAddress, undefined);
  assert.equal(body.lastClear.pairAddress, undefined);
  assert.equal(body.example.tx, zeroTx);
  assert.equal(body.example.txHash, zeroTx);
  assert.equal(body.example.payer, undefined);
  // Free-text 64-hex is redacted (F987-3); only the tx/txHash keys keep the hash.
  assert.equal(body.reason, 'facilitator [payer] from [payer]');
  assert.equal(body.reason.includes('…'), false);
  const text = JSON.stringify(body);
  assert.equal(text.toLowerCase().includes('0xaaaa'), false, text);
  assert.equal(text.includes(BUYER), false);
  assert.match(text, new RegExp(payTo, 'i'));
  assert.equal(text.includes('[payer]'), true);
  assert.equal(text.includes(zeroTx), true);
  assert.equal(/\[payer\]…/.test(text), false);
});

test('F987-3/F987-4: free-text 64-hex is redacted; tx keys kept; no trailing ellipsis after [payer]', () => {
  const zeroTx = '0x' + '0'.repeat(64);
  const padded = '0x' + '0'.repeat(24) + BUYER.slice(2);
  const addrPlus = BUYER + 'ab'.repeat(12);
  const keylike = '0x' + '11'.repeat(32);
  const sigR = '0x' + 'ab'.repeat(32);
  const sigS = '0x' + 'cd'.repeat(32);
  const nonce = '0x' + 'ef'.repeat(32);
  const scan = `https://basescan.org/tx/${sigR}`;
  const body = omitPublicPayerFields({
    payTo,
    asset: ASSET,
    example: { tx: zeroTx, txHash: zeroTx },
    note: `padded ${padded} plus ${addrPlus} key ${keylike} r ${sigR} s ${sigS} nonce ${nonce} ${scan} from ${BUYER} 0xaaaa…`,
  }, { payTo, asset: ASSET });
  assert.equal(body.example.tx, zeroTx);
  assert.equal(body.example.txHash, zeroTx);
  const text = JSON.stringify(body);
  assert.equal(text.includes(zeroTx), true);
  assert.equal(text.includes(padded), false, text);
  assert.equal(text.includes(addrPlus), false, text);
  assert.equal(text.includes(keylike), false, text);
  assert.equal(text.includes(sigR), false, text);
  assert.equal(text.includes(sigS), false, text);
  assert.equal(text.includes(nonce), false, text);
  assert.equal(text.includes(BUYER), false, text);
  assert.equal(text.toLowerCase().includes('0xaaaa'), false, text);
  assert.match(body.note, /\[payer\]/);
  assert.equal(/\[payer\]…/.test(text), false, text);
  assert.equal(body.note.includes('…'), false, body.note);
});

test('house self-pay is a wash payer; payTo is not changed', () => {
  assert.equal(isWashPayer(payTo, payTo), true);
  assert.equal(isWashPayer('0x92dd23e0ef520d30ed1fd10b93586e6188934ae7', payTo), true);
  assert.equal(isHousePayer('0x92dd23e0ef520d30ed1fd10b93586e6188934ae7'), true);
  assert.equal(isWashPayer(BUYER, payTo), false);
  assert.ok(HOUSE_PAYERS.has('0x5db511706fb6317cd23a7655f67450c5ac6e6aa2'));
  const out = outsideRevenue({
    payers: {
      [payTo.toLowerCase()]: { count: 2, usdcAtomic: 100000, lastSku: 'alpha', lastAt: 3 },
      '0x5db511706fb6317cd23a7655f67450c5ac6e6aa2': { count: 1, usdcAtomic: 50000, lastSku: 'alpha', lastAt: 2 },
      [BUYER]: { count: 1, usdcAtomic: 10000, lastSku: 'discovery', lastAt: 1 },
    },
  }, { payTo });
  assert.equal(out.payerCount, 1);
  assert.equal(out.payments, 1);
  assert.equal(out.usdcInTotal, 10000);

  const legacyPayer = '0x5db511706fb6317cd23a7655f67450c5ac6e6aa2';
  const customPayTo = '0x2222222222222222222222222222222222222222';
  const now = Date.parse('2026-12-29T12:00:00Z');
  const iso = new Date(now).toISOString();
  const makeReceipts = (payer) => [
    { tag: 'PAYMENT', iso, rightNote: '0.01 USDC', meta: { sku: 'discovery', payer } },
    { tag: 'PAYMENT', iso, rightNote: '0.01 USDC', meta: { sku: 'discovery', payer } },
  ];
  const makeRev = (payer) => ({
    payers: { [payer.toLowerCase()]: { count: 2, usdcAtomic: 20000, lastSku: 'discovery', lastAt: now } },
  });

  for (const [selfPayer, cfgPayTo] of [
    [payTo, payTo],
    [legacyPayer, payTo],
    [customPayTo, customPayTo],
  ]) {
    const receipts = makeReceipts(selfPayer);
    const rev = makeRev(selfPayer);
    assert.equal(ledgerPaymentSummary(receipts, { verified: true, payTo: cfgPayTo }).outsideReceipts, 0);
    assert.equal(outsidePaymentEvents(receipts, { payTo: cfgPayTo }).length, 0);
    assert.equal(outsideDaySeries(receipts, { now, payTo: cfgPayTo }).today.outsideUsd, 0);
    assert.equal(repeatPurchaseCount(rev, { payTo: cfgPayTo }), 0);
  }

  const buyerReceipts = makeReceipts(BUYER);
  assert.equal(ledgerPaymentSummary(buyerReceipts, { verified: true, payTo }).outsideReceipts, 2);
  assert.equal(outsidePaymentEvents(buyerReceipts, { payTo }).length, 2);
  assert.equal(outsideDaySeries(buyerReceipts, { now, payTo }).today.outsideUsd, 0.02);
  assert.equal(repeatPurchaseCount(makeRev(BUYER), { payTo }), 1);
});

// Live server crawl: no 0x40-hex besides payTo/asset, and no buyer prefix.
function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

test('public GET routes omit lastPayer and the buyer address, including /api/x402/ops; HTML offer negotiates and sets nosniff/Vary', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-catalog-'));
  // F25-4: boot loads revenue from the receipt chain, not book.revenue.
  const chainFile = path.join(dir, 'night-chain.jsonl');
  appendReceipt(chainFile, {
    tag: 'PAYMENT',
    symbol: 'PASS',
    reason: 'pass sale',
    iso: new Date().toISOString(),
    seq: 1,
    prevHash: genesisHash(),
    rightNote: '0.10 USDC',
    meta: { sku: 'pass', payer: BUYER },
  });
  const book = {
    lastClear: { symbol: '$SUZY', lp: 20547, bytecode: 'RPC OK 1KB', at: new Date().toISOString() },
  };
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify(book));
  const rpc = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1' }));
    });
  });
  const fac = await listen((req, res) => { res.statusCode = 500; res.end('{}'); });
  const port = await new Promise((resolve) => {
    const tmp = net.createServer();
    tmp.listen(0, '127.0.0.1', () => {
      const { port: p } = tmp.address();
      tmp.close(() => resolve(p));
    });
  });
  const child = spawn(process.execPath, [path.resolve('src/server.mjs')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, PORT: String(port), HOST: '127.0.0.1',
      BASE_RPC_URL: `http://127.0.0.1:${rpc.address().port}`,
      X402_FACILITATOR_URL: `http://127.0.0.1:${fac.address().port}`,
      X402_RECEIVER: payTo, PAYAI_ENV_FILE: path.join(dir, 'none.env'),
      LM_STUDIO_URL: 'http://127.0.0.1:9', CDP_API_KEY_ID: '', CDP_API_KEY_SECRET: '',
      CHAIN_FILE: path.join(dir, 'night-chain.jsonl'), BOOK_FILE: path.join(dir, 'night-book.json'), LOG_FILE: path.join(dir, 'log.txt'),
      AGENTZ_PUBLIC_URL: `http://127.0.0.1:${port}`,
      STALE_TAPE_HOURS: '0',
    },
    stdio: 'ignore',
  });
  const origin = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 100; i += 1) {
      try { const r = await fetch(`${origin}/api/health`); if (r.ok) break; } catch {}
      if (i === 99) throw new Error('server did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
    const html = await fetch(`${origin}/offer`, { headers: { accept: 'text/html' } });
    assert.equal(html.headers.get('content-type').includes('text/html'), true);
    assert.equal(html.headers.get('x-content-type-options'), 'nosniff');
    assert.match(String(html.headers.get('vary') || ''), /Accept/i);
    const htmlBody = await html.text();
    assert.match(htmlBody, /<title>AuthiChain Signal<\/title>/);
    assert.match(htmlBody, /from \$/);
    assert.match(htmlBody, /og:title/);
    const json = await fetch(`${origin}/offer`, { headers: { accept: 'application/json' } });
    assert.equal(json.headers.get('content-type').includes('application/json'), true);
    const offer = await json.json();
    assert.equal(offer.lastPayer, undefined);
    const routes = [
      '/', '/offer', '/api/x402/offer', '/llms.txt', '/openapi.json', '/.well-known/x402', '/.well-known/x402.json',
      '/api/state', '/api/health', '/api/x402/health', '/api/x402/signal', '/api/x402/discovery', '/api/x402/pass',
      '/api/x402/coinbase.json', '/sitemap.xml', '/robots.txt', '/api/x402/ops',
    ];
    const allow = new Set([payTo.toLowerCase(), ASSET.toLowerCase()]);
    for (const route of routes) {
      const res = await fetch(`${origin}${route}`, { redirect: 'manual' });
      const text = await res.text();
      assert.equal(text.toLowerCase().includes('lastpayer'), false, `${route} leaked lastPayer`);
      assert.equal(text.toLowerCase().includes(BUYER.toLowerCase()), false, `${route} leaked buyer`);
      assert.equal(text.toLowerCase().includes('0xaaaa'), false, `${route} leaked buyer prefix`);
      // 32-byte tx hashes are 0x + 64 hex; do not treat their first 40 as an address.
      const addrs = text.match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) || [];
      for (const addr of addrs) {
        assert.ok(allow.has(addr.toLowerCase()), `${route} has unexpected address ${addr}`);
      }
    }
    const ops = await (await fetch(`${origin}/api/x402/ops`)).json();
    assert.equal(ops.outside?.lastPayer, undefined);
    const state = await (await fetch(`${origin}/api/state`)).json();
    const publicText = JSON.stringify(state);
    assert.equal(/AGENTZ/i.test(publicText), false, 'F983-2: /api/state must not serve symbol AGENTZ');
    const boot = (state.logs || []).find((row) => row.tag === 'BOOT');
    if (boot) assert.equal(boot.symbol, SIGNAL_SERVICE_NAME);
  } finally {
    child.kill('SIGKILL');
    rpc.close();
    fac.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

test('F983-1/F987-1: served 402 keeps the zero example tx; /api/state has no 64-hex hash', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-f983-'));
  const chainFile = path.join(dir, 'night-chain.jsonl');
  const zeroTx = '0x' + '0'.repeat(64);
  const firstHash = appendReceipt(chainFile, {
    tag: 'PAYMENT',
    symbol: 'PASS',
    reason: 'pass sale',
    iso: new Date().toISOString(),
    seq: 1,
    prevHash: genesisHash(),
    rightNote: '0.10 USDC',
    meta: { sku: 'pass', payer: BUYER },
  });
  appendReceipt(chainFile, {
    tag: 'PAYMENT',
    symbol: 'USDC',
    reason: `facilitator ${zeroTx.slice(0, 10)} from ${BUYER}`,
    iso: new Date().toISOString(),
    seq: 2,
    prevHash: firstHash,
    rightNote: '0.01 USDC',
    meta: { sku: 'discovery', payer: BUYER, from: BUYER, tx: zeroTx },
  });
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({}));
  const injectedTx = '0x' + 'bb'.repeat(32);
  const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
  const padAddr = (a) => '0x' + a.slice(2).padStart(64, '0');
  const rpc = await listen((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let msg = {};
      try { msg = JSON.parse(raw); } catch {}
      const reply = (result) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id ?? 1, result }));
      };
      if (msg.method === 'eth_blockNumber') return reply('0x65');
      if (msg.method === 'eth_getBlockByNumber') {
        return reply({ number: '0x64', timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16) });
      }
      if (msg.method === 'eth_getTransactionReceipt') {
        const want = String(msg.params?.[0] || '').toLowerCase();
        if (want === injectedTx) {
          return reply({
            status: '0x1',
            blockNumber: '0x64',
            logs: [{ address: ASSET, topics: [TRANSFER, padAddr(BUYER), padAddr(payTo)], data: '0x' + (1).toString(16).padStart(64, '0') }],
          });
        }
        return reply(null);
      }
      return reply('0x0');
    });
  });
  const fac = await listen((req, res) => { res.statusCode = 500; res.end('{}'); });
  const port = await new Promise((resolve) => {
    const tmp = net.createServer();
    tmp.listen(0, '127.0.0.1', () => {
      const { port: p } = tmp.address();
      tmp.close(() => resolve(p));
    });
  });
  const child = spawn(process.execPath, [path.resolve('src/server.mjs')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, PORT: String(port), HOST: '127.0.0.1',
      BASE_RPC_URL: `http://127.0.0.1:${rpc.address().port}`,
      X402_FACILITATOR_URL: `http://127.0.0.1:${fac.address().port}`,
      X402_RECEIVER: payTo, PAYAI_ENV_FILE: path.join(dir, 'none.env'),
      LM_STUDIO_URL: 'http://127.0.0.1:9', CDP_API_KEY_ID: '', CDP_API_KEY_SECRET: '',
      CHAIN_FILE: chainFile, BOOK_FILE: path.join(dir, 'night-book.json'), LOG_FILE: path.join(dir, 'log.txt'),
      AGENTZ_PUBLIC_URL: `http://127.0.0.1:${port}`,
      STALE_TAPE_HOURS: '0',
    },
    stdio: 'ignore',
  });
  const origin = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 100; i += 1) {
      try { const r = await fetch(`${origin}/api/health`); if (r.ok) break; } catch {}
      if (i === 99) throw new Error('server did not start');
      await new Promise((r) => setTimeout(r, 100));
    }
    const res = await fetch(`${origin}/api/x402/signal`);
    assert.equal(res.status, 402);
    const body = await res.json();
    const headerRaw = res.headers.get('payment-required') || res.headers.get('PAYMENT-REQUIRED') || '';
    let header = null;
    if (headerRaw) {
      try { header = JSON.parse(Buffer.from(headerRaw, 'base64').toString('utf8')); } catch {
        try { header = JSON.parse(headerRaw); } catch { header = null; }
      }
    }
    const example = body?.accepts?.[0]?.extra?.data?.[0]?.output?.example
      || body?.accepts?.[0]?.extensions?.bazaar?.info?.output?.example
      || body?.extensions?.bazaar?.info?.output?.example
      || body?.bazaar?.info?.output?.example;
    assert.ok(example, `402 body missing bazaar example: ${JSON.stringify(body).slice(0, 400)}`);
    assert.match(String(example.tx), /^0x0{64}$/);
    assert.match(String(example.txHash), /^0x0{64}$/);
    assert.equal(example.tx, zeroTx);
    assert.equal(example.txHash, zeroTx);
    const blob = JSON.stringify({ body, header });
    assert.equal(blob.includes('[payer]'), false, blob.slice(0, 500));
    assert.equal(blob.toLowerCase().includes(BUYER.toLowerCase()), false);
    assert.equal(blob.toLowerCase().includes('0xaaaa'), false);
    if (header) {
      const hex = JSON.stringify(header);
      assert.equal(hex.includes(zeroTx), true, 'PAYMENT-REQUIRED header should keep the zero tx hash');
    }
    const state = await (await fetch(`${origin}/api/state`)).json();
    assert.equal(/AGENTZ/i.test(JSON.stringify(state)), false);
    const boot = (state.logs || []).find((row) => row.tag === 'BOOT');
    if (boot) assert.equal(boot.symbol, SIGNAL_SERVICE_NAME);
    const payLog = (state.logs || []).find((row) => row.tag === 'PAYMENT' && String(row.reason || '').includes('facilitator'));
    assert.ok(payLog, 'expected a facilitator payment log on /api/state');
    assert.equal(payLog.reason, 'facilitator [tx] from [payer]', payLog.reason);
    assert.equal(/0x[0-9a-fA-F]{64}/.test(JSON.stringify(state)), false, 'F987-1: /api/state must not carry a 0x+64 hex value');
    assert.equal(String(payLog.reason).includes('…'), false, payLog.reason);
    const refused = await fetch(`${origin}/api/x402/signal`, { headers: { 'X-Payment-Tx': injectedTx } });
    assert.ok(refused.status === 402 || refused.status === 409, `refused X-Payment-Tx status ${refused.status}`);
    const stateAfter = await (await fetch(`${origin}/api/state`)).json();
    const afterText = JSON.stringify(stateAfter);
    assert.equal(/0x[0-9a-fA-F]{64}/.test(afterText), false, afterText.slice(0, 800));
    const refusedLog = (stateAfter.logs || []).find((row) => row.tag === 'REFUSED_TRANSFER');
    assert.ok(refusedLog, 'expected a REFUSED_TRANSFER log after a refused X-Payment-Tx');
    assert.match(String(refusedLog.reason), /\[tx\]/);
    assert.equal(/0x[0-9a-fA-F]{64}/.test(String(refusedLog.reason)), false, refusedLog.reason);
    assert.equal(String(refusedLog.reason).includes(injectedTx), false);
    assert.equal(String(refusedLog.reason).includes('…'), false, refusedLog.reason);
  } finally {
    child.kill('SIGKILL');
    rpc.close();
    fac.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

// ---- CFA-989 P3s and PM items (a)/(b) --------------------------------------------------

for (const s of states) {
  test(`PM (b): indexed catalog record has no tape symbol and an output schema (${s.name})`, () => {
    const quote = signalUrlQuote({ hasSetup: s.hasSetup, revenue: s.revenue });
    const card = s.hasSetup ? live : tapeHead;
    const symbol = card.symbol;
    const docs = ['signal', 'discovery', 'pass'].map((kind) => paymentRequiredDocument({
      resourceUrl: `${base}/api/x402/${kind}`, payTo, kind,
      hasSetup: s.hasSetup, revenue: s.revenue, publicUrl: base, live: card, passActive: s.passActive, shopReady: s.hasSetup,
    }));
    const cat = wellKnownCatalog({
      publicUrl: base, payTo, hasSetup: s.hasSetup, live: card, revenue: s.revenue, tape: [], passActive: s.passActive,
    });
    const descriptions = [
      ...docs.map((doc) => ['402', doc.resource.description]),
      ...cat.resources.map((row) => [`catalog ${row.url}`, row.description]),
    ];
    for (const [label, text] of descriptions) {
      assert.equal(String(text).includes(symbol), false, `${label} carries the tape symbol: ${text}`);
      assert.equal(/\bHead \$/.test(String(text)), false, `${label}: ${text}`);
      assert.equal(/\$[A-Z0-9]{2,}/.test(String(text.replace(/\$\d/g, ''))), false, `${label}: ${text}`);
      assert.equal(String(text).startsWith('AuthiChain Signal'), true, `${label}: ${text}`);
    }
    // The state logic still drives the price; the symbol stays in the body, not the indexed text.
    const signalDoc = docs[0];
    assert.equal(signalDoc.accepts[0].amount, quote.amount);
    if (quote.sku === 'alpha') assert.match(signalDoc.resource.description, new RegExp(`${ALPHA_PRICE.replace('.', '\\.')} USDC`));
    for (const row of cat.resources) {
      assert.equal(row.outputSchema?.required?.includes('sku'), true, `${row.url} output schema`);
      assert.equal(row.inputSchema?.method, 'GET');
    }
    assert.ok(docs[0].extensions.bazaar.schema.properties.output, '402 keeps the bazaar output schema');
    if (s.hasSetup) assert.equal(JSON.stringify(docs[0]).includes(symbol), true, 'symbol still in the response body (live/signal), just not in the indexed text');
  });

  test(`PM (a): /openapi.json paid ops carry x402scan input/output schemas, closed ops are declared free (${s.name})`, () => {
    const quote = signalUrlQuote({ hasSetup: s.hasSetup, revenue: s.revenue });
    const spec = agentOpenApi({ publicUrl: base, hasSetup: s.hasSetup, signalQuote: quote, passActive: s.passActive });
    assert.equal(spec.openapi, '3.1.0');
    assert.ok(spec.info.title && spec.info.version && spec.info['x-guidance'] && spec.info.contact.email);
    assert.ok(spec.paths && typeof spec.paths === 'object');
    for (const [route, item] of Object.entries(spec.paths)) {
      const op = item.get;
      const paid = Boolean(op['x-payment-info']);
      if (!route.startsWith('/api/x402/')) continue;
      assert.ok(op.responses['402'], `${route} documents 402`);
      if (paid) {
        const info = op['x-payment-info'];
        assert.ok(Array.isArray(info.protocols) && info.protocols.every((p) => p && typeof p === 'object'), `${route} protocols are objects`);
        assert.ok(['fixed', 'dynamic'].includes(info.price.mode) && info.price.currency === 'USD', `${route} price mode`);
        if (info.price.mode === 'fixed') assert.match(info.price.amount, /^\d+\.\d+$/);
        else assert.ok(info.price.min && info.price.max);
        assert.ok(Array.isArray(op.parameters) && op.parameters.some((p) => p.name === 'X-Payment-Tx'), `${route} input schema`);
        const schema = op.responses['200']?.content?.['application/json']?.schema;
        assert.equal(schema?.type, 'object', `${route} output schema`);
        assert.ok(schema.required.includes('amount'));
        assert.equal(op.security, undefined, `${route} is paid, not free`);
      } else {
        assert.deepEqual(op.security, [], `${route} closed ops are declared free so the scanner skips them`);
      }
    }
    assert.deepEqual(spec.paths['/offer'].get.security, []);
  });
}

test('PM (a): stale tape declares the paid ops free (no probe of a 503) and still documents the 503', () => {
  const spec = agentOpenApi({ publicUrl: base, hasSetup: true, signalQuote: signalUrlQuote({ hasSetup: true, revenue: sold }), staleTape: { stale: true, hours: 30 } });
  for (const route of ['/api/x402/signal', '/api/x402/discovery', '/api/x402/pass']) {
    assert.equal(spec.paths[route].get['x-payment-info'], undefined);
    assert.deepEqual(spec.paths[route].get.security, []);
    assert.ok(spec.paths[route].get.responses['503']);
  }
});

test('F989-2: redaction matches 0X (uppercase prefix) addresses and 32-byte values', () => {
  const upperAddr = '0X' + 'AB'.repeat(20);
  const upperHash = '0X' + 'cd'.repeat(32);
  const body = omitPublicPayerFields({ note: `from ${upperAddr} and ${upperHash} and ${BUYER.toUpperCase().replace('0X', '0x')}`, example: { tx: '0x' + '0'.repeat(64) } }, { payTo, asset: ASSET });
  const text = JSON.stringify(body);
  assert.equal(text.toLowerCase().includes('abab'), false, text);
  assert.equal(text.toLowerCase().includes('cdcd'), false, text);
  assert.equal(text.includes('0X'), false, text);
  assert.equal(body.example.tx, '0x' + '0'.repeat(64));
  assert.equal(/0X[0-9a-fA-F]{40}/.test(redactPublicText(upperAddr)), false);
});

test('F989-3: /llms.txt pay-to follows the configured payTo; the constant is only the fallback', () => {
  const other = '0x1111111111111111111111111111111111111111';
  const quote = signalUrlQuote({ hasSetup: true, revenue: sold });
  const configured = agentLlmsTxt({ publicUrl: base, hasSetup: true, signalQuote: quote, payTo: other });
  assert.match(configured, new RegExp(`Pay to ${other}\\.`));
  assert.equal(configured.includes(payTo), false);
  const fallback = agentLlmsTxt({ publicUrl: base, hasSetup: true, signalQuote: quote });
  assert.match(fallback, new RegExp(`Pay to ${payTo}\\.`));
  const bad = agentLlmsTxt({ publicUrl: base, hasSetup: true, signalQuote: quote, payTo: 'not-an-address' });
  assert.match(bad, new RegExp(`Pay to ${payTo}\\.`));
  // The live 402 and /llms.txt agree for the same payTo.
  const doc = paymentRequiredDocument({ resourceUrl: `${base}/api/x402/signal`, payTo: other, kind: 'signal', hasSetup: true, revenue: sold, publicUrl: base, live });
  assert.equal(doc.accepts[0].payTo, other);
});
