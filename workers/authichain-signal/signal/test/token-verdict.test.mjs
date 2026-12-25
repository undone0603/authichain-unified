// CD-22 token verdict + CD-17 catalog wording. In-process, every dependency
// mocked: no Base RPC, no facilitator, no live host.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOKEN_VERDICT_AMOUNT, TOKEN_VERDICT_PATH, TOKEN_VERDICT_PRICE, TOKEN_VERDICT_SKU, TOKEN_VERDICT_OUTPUT_SCHEMA,
  TOKEN_VERDICT_DESCRIPTION, TOKEN_VERDICT_QUERY_SCHEMA,
  parseTokenVerdictInput, tokenVerdictPaymentRequired, handleTokenVerdict, computeTokenVerdict,
  withTokenVerdictOpenApi, withTokenVerdictCatalog, attachTokenVerdictDeclaration, matchTokenVerdictPayment,
} from '../src/token-verdict.mjs';
import {
  agentOpenApi, wellKnownCatalog, closeCatalogForStaleTape, signalUrlQuote, decodePaymentHeader,
  USDC_AMOUNT, DISCOVERY_AMOUNT, PASS_AMOUNT, PASS_TTL_MS, ALPHA_PRICE, skuForAmount, skuAtomic, skuUsdLabel,
  recordRevenue, revenueSummary, passUnsold, emptyRevenue, OPENAPI_GUIDANCE, assertCheckoutInvariants,
  CATALOG_LIVE_QUOTE_NOTE, paymentRequiredDocument, offeredRequirements,
} from '../src/x402.mjs';
import { ERC1967_SLOT } from '../src/bytecode.mjs';

const base = 'https://signal.authichain.com';
const payTo = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const TOKEN = '0x' + 'aB'.repeat(20);
const IMPL = '0x' + 'cd'.repeat(20);
const BUYER = '0x' + '42'.repeat(20);
const SETTLED_TX = '0x' + 'ef'.repeat(32);
const SAFE_CODE = '0x6080604052' + '5b'.repeat(400);
const live = { symbol: '$T', lp: 12000, bytecode: 'RPC OK 3.5KB', status: 'WATCH' };
const sold = { usdcIn: { discovery: 10000, alpha: 50000, pass: 100000 }, payers: {} };
const unsold = { usdcIn: { discovery: 20000, alpha: 0, pass: 0 }, payers: {} };
const HEX64 = /0x[0-9a-fA-F]{64}/g;

const sig = ({ value = '50000', accepted, from = BUYER, nonce = '0x' + '22'.repeat(32) } = {}) => Buffer.from(JSON.stringify({
  x402Version: 2,
  scheme: 'exact',
  ...(accepted ? { accepted: { amount: accepted } } : {}),
  payload: { signature: '0x' + '11'.repeat(65), authorization: { from, to: payTo, value, validAfter: '0', validBefore: '9999999999', nonce } },
})).toString('base64');

function rpcFor({ code = SAFE_CODE, slot = '0x' + '00'.repeat(32), byAddress = {}, fail = false } = {}) {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push([method, params]);
    if (fail) throw new Error('rpc down');
    const addr = String(params[0]).toLowerCase();
    if (method === 'eth_getCode') return byAddress[addr]?.code ?? code;
    if (method === 'eth_getStorageAt') return (byAddress[addr]?.slots || {})[params[1]] ?? slot;
    throw new Error(`unexpected ${method}`);
  };
  return { rpc, calls };
}

function harness({ rpc = rpcFor().rpc, settleResult = { ok: true, tx: SETTLED_TX, payer: BUYER }, used = new Set(), stale = false } = {}) {
  const sent = [];
  const settles = [];
  const books = [];
  const deps = {
    payTo,
    publicUrl: base,
    send: (res, status, body, headers = {}) => sent.push({ status, body, headers }),
    rpc,
    settle: async (payload, requirements, resourceUrl, declare) => {
      settles.push({ payload, requirements, resourceUrl, declared: declare(payload, resourceUrl) });
      return typeof settleResult === 'function' ? settleResult() : settleResult;
    },
    isUsed: (proof) => used.has(proof),
    book: (row) => books.push(row),
    ledgerHead: () => 'a'.repeat(64),
    tapeStatus: () => (stale ? { stale: true, cause: 'no_signal', staleTapeHours: 24 } : { stale: false }),
    staleBody: (f) => ({ status: 'CLOSED', closedReason: 'stale_tape', cause: f.cause, charged: false }),
    retryAfterSeconds: 900,
  };
  const call = async ({ query = '', headers = {}, method = 'GET' } = {}) => {
    const before = sent.length;
    const url = new URL(`http://127.0.0.1${TOKEN_VERDICT_PATH}${query}`);
    await handleTokenVerdict({ method, headers }, {}, url, deps);
    assert.equal(sent.length, before + 1, 'exactly one response');
    return sent[sent.length - 1];
  };
  return { call, sent, settles, books, deps };
}

function assertMatchesSchema(value, schema, where = 'body') {
  if (schema.const !== undefined) assert.equal(value, schema.const, `${where} const`);
  if (schema.enum) assert.ok(schema.enum.includes(value), `${where} enum ${value}`);
  if (schema.pattern && typeof value === 'string') assert.match(value, new RegExp(schema.pattern), `${where} pattern`);
  const types = [].concat(schema.type || []);
  if (types.length) {
    const t = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    assert.ok(types.includes(t === 'number' ? 'number' : t), `${where} type ${t} not in ${types}`);
  }
  if (schema.type === 'object' && value && typeof value === 'object') {
    for (const key of schema.required || []) assert.ok(key in value, `${where}.${key} required`);
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) assert.ok(key in (schema.properties || {}), `${where}.${key} is not in the schema`);
    }
    for (const [key, sub] of Object.entries(schema.properties || {})) {
      if (key in value) assertMatchesSchema(value[key], sub, `${where}.${key}`);
    }
  }
}

test('CD-22: price is exactly 50000 atomic USDC (0.05); every existing SKU amount is unchanged', () => {
  assert.equal(TOKEN_VERDICT_AMOUNT, '50000');
  assert.equal(TOKEN_VERDICT_PRICE, '0.05');
  assert.equal(TOKEN_VERDICT_SKU, 'verdict');
  assert.equal(DISCOVERY_AMOUNT, '10000');
  assert.equal(USDC_AMOUNT, '50000');
  assert.equal(PASS_AMOUNT, '100000');
  assert.equal(PASS_TTL_MS, 60 * 60 * 1000);
  assert.equal(skuForAmount('10000'), 'discovery');
  assert.equal(skuForAmount('50000'), 'alpha', 'amount-to-SKU map for the old URLs is untouched');
  assert.equal(skuForAmount('100000'), 'pass');
  assert.equal(skuAtomic('verdict'), '50000');
  assert.equal(skuUsdLabel('verdict'), '0.05 USDC');
  assert.deepEqual([skuAtomic('discovery'), skuAtomic('alpha'), skuAtomic('pass')], ['10000', '50000', '100000']);
  assert.deepEqual([skuUsdLabel('discovery'), skuUsdLabel('alpha'), skuUsdLabel('pass')], ['0.01 USDC', '0.05 USDC', '0.10 USDC']);
  for (const [revenue, hasSetup] of [[sold, true], [sold, false], [unsold, true], [unsold, false]]) {
    const q = signalUrlQuote({ hasSetup, revenue });
    assert.ok(['10000', '50000', '100000'].includes(q.amount));
  }
});

test('CD-22: input validation is free and strict', () => {
  assert.deepEqual(parseTokenVerdictInput(new URLSearchParams(`token=${TOKEN}`)), { ok: true, token: TOKEN.toLowerCase(), chain: 'base' });
  assert.equal(parseTokenVerdictInput(new URLSearchParams(`token=${TOKEN}&chain=BASE`)).ok, true);
  assert.equal(parseTokenVerdictInput(new URLSearchParams(`token=${TOKEN}&chain=eip155:8453`)).ok, true);
  assert.equal(parseTokenVerdictInput(new URLSearchParams('')).missing, true);
  for (const bad of ['0x123', TOKEN + 'aa', 'abc', TOKEN.slice(2), '0x' + 'g'.repeat(40), '0x' + '0'.repeat(40), `${TOKEN} OR 1=1`]) {
    const r = parseTokenVerdictInput(new URLSearchParams({ token: bad }));
    assert.equal(r.ok, false, bad);
    assert.equal(r.missing, false, bad);
  }
  assert.equal(parseTokenVerdictInput(new URLSearchParams(`token=${TOKEN}&chain=solana`)).ok, false, 'no Solana');
  assert.equal(parseTokenVerdictInput(new URLSearchParams(`token=${TOKEN}&chain=eip155:1`)).ok, false);
});

test('CD-22: the 402 quotes 50000 on Base USDC to the same payTo, with input and output schemas', () => {
  const doc = tokenVerdictPaymentRequired({ resourceUrl: `${base}${TOKEN_VERDICT_PATH}`, payTo });
  assert.equal(doc.x402Version, 2);
  assert.equal(doc.accepts.length, 1, 'one price on this URL');
  assert.deepEqual(doc.accepts[0], { scheme: 'exact', network: 'eip155:8453', amount: '50000', asset: USDC, payTo, maxTimeoutSeconds: 180, extra: { name: 'USD Coin', version: '2' } });
  assert.deepEqual(doc.accepts[0], { ...offeredRequirements({ payTo, hasSetup: true })[0] }, 'same requirement shape as the alpha 402');
  assert.equal(doc.resource.url, `${base}${TOKEN_VERDICT_PATH}`);
  assert.equal(doc.resource.serviceName, 'AuthiChain Signal');
  assert.ok(doc.resource.description.startsWith('AuthiChain Signal'));
  assert.ok(doc.resource.description.length <= 500, 'CDP rejects descriptions over 500 chars');
  assert.match(doc.resource.description, /Paper signal, not financial advice; no order is placed/);
  const bazaar = doc.extensions.bazaar;
  assert.deepEqual(Object.keys(bazaar).sort(), ['info', 'schema']);
  assert.deepEqual(bazaar.info.input, { type: 'http', method: 'GET', queryParams: { token: USDC } });
  assert.deepEqual(bazaar.schema.properties.input.properties.queryParams, TOKEN_VERDICT_QUERY_SCHEMA);
  assert.deepEqual(bazaar.schema.properties.input.required, ['type', 'method', 'queryParams']);
  assert.deepEqual(bazaar.schema.properties.output.properties.example, TOKEN_VERDICT_OUTPUT_SCHEMA);
  assertMatchesSchema(bazaar.info.output.example, TOKEN_VERDICT_OUTPUT_SCHEMA, 'example');
  assert.equal(doc.extensions.settlement.transfer, null, 'no raw-transfer rail offered');
  assert.match(doc.extensions.settlement.instruction, /exactly 50000/);
  assert.equal(doc.outputSchema, TOKEN_VERDICT_OUTPUT_SCHEMA);
  const text = JSON.stringify(doc);
  for (const hex of text.match(HEX64) || []) assert.equal(hex, '0x' + '00'.repeat(32), 'only the zeroed example tx');
  assert.equal(/solana/i.test(text), false);
});

test('CD-22: route returns 402 without a token or payment, 400 on bad input, and never settles either', async () => {
  const h = harness();
  const bare = await h.call();
  assert.equal(bare.status, 402);
  assert.equal(bare.headers['X-Payment-Amount'], '50000');
  assert.equal(bare.headers['X-Payment-Receiver'], payTo);
  assert.equal(bare.headers['X-Payment-Network'], 'eip155:8453');
  const header = decodePaymentHeader(bare.headers['PAYMENT-REQUIRED']);
  assert.equal(header.accepts[0].amount, '50000');
  assert.ok(header.extensions.bazaar.schema.properties.output);
  const quoted = await h.call({ query: `?token=${TOKEN}` });
  assert.equal(quoted.status, 402);
  assert.equal(quoted.body.accepts[0].amount, '50000');
  for (const query of ['?token=0x123', '?token=nope', `?token=${TOKEN}&chain=solana`]) {
    const r = await h.call({ query });
    assert.equal(r.status, 400, query);
    assert.equal(r.body.charged, false);
  }
  const badPaid = await h.call({ query: '?token=0x123', headers: { 'payment-signature': sig() } });
  assert.equal(badPaid.status, 400, 'bad input with a payment is refused before settle');
  const missingPaid = await h.call({ headers: { 'payment-signature': sig() } });
  assert.equal(missingPaid.status, 400, 'missing token with a payment is refused before settle');
  assert.equal(h.settles.length, 0);
  assert.equal(h.books.length, 0);
});

test('CD-22: only an exact 50000 signature settles; X-Payment-Tx, other amounts, HEAD and POST never do', async () => {
  const h = harness();
  const q = `?token=${TOKEN}`;
  const tx = await h.call({ query: q, headers: { 'x-payment-tx': '0x' + 'ab'.repeat(32) } });
  assert.equal(tx.status, 402);
  assert.match(tx.body.error, /X-Payment-Tx is not accepted/);
  for (const value of ['10000', '49999', '50001', '100000']) {
    const r = await h.call({ query: q, headers: { 'payment-signature': sig({ value }) } });
    assert.equal(r.status, 402, value);
    assert.match(r.body.error, /exactly 50000/);
  }
  const mismatch = await h.call({ query: q, headers: { 'payment-signature': sig({ accepted: '10000' }) } });
  assert.equal(mismatch.status, 402);
  const head = await h.call({ query: q, method: 'HEAD', headers: { 'payment-signature': sig() } });
  assert.equal(head.status, 402, 'HEAD never settles (no body to deliver)');
  const post = await h.call({ query: q, method: 'POST', headers: { 'payment-signature': sig() } });
  assert.equal(post.status, 405);
  assert.equal(h.settles.length, 0);
  assert.equal(h.books.length, 0);
  assert.equal(matchTokenVerdictPayment({ payload: decodePaymentHeader(sig()), payTo }).amount, '50000');
});

test('CD-22: paid path reads the bytecode, settles 50000 to payTo once, books sku verdict, and returns only schema fields', async () => {
  const { rpc, calls } = rpcFor();
  const h = harness({ rpc });
  const r = await h.call({ query: `?token=${TOKEN}`, headers: { 'payment-signature': sig() } });
  assert.equal(r.status, 200);
  assert.equal(h.settles.length, 1);
  const s = h.settles[0];
  assert.equal(s.requirements.amount, '50000');
  assert.equal(s.requirements.payTo, payTo);
  assert.equal(s.requirements.network, 'eip155:8453');
  assert.equal(s.resourceUrl, `${base}${TOKEN_VERDICT_PATH}`);
  assert.equal(s.declared.resource.url, `${base}${TOKEN_VERDICT_PATH}`);
  assert.deepEqual(s.declared.extensions.bazaar.info.input.queryParams, { token: USDC }, 'catalog declaration is the token-verdict one, not /signal');
  assert.deepEqual(h.books, [{ payer: BUYER, tx: SETTLED_TX, proof: '0x' + '22'.repeat(32) }]);
  assert.ok(calls.length >= 1 && calls[0][0] === 'eth_getCode' && calls[0][1][0] === TOKEN.toLowerCase());
  assertMatchesSchema(r.body, TOKEN_VERDICT_OUTPUT_SCHEMA);
  assert.equal(r.body.sku, 'verdict');
  assert.equal(r.body.amount, '50000');
  assert.equal(r.body.tx, SETTLED_TX);
  assert.equal(r.body.verdict.token, TOKEN.toLowerCase());
  assert.equal(r.body.verdict.verdict, 'PASS');
  assert.equal(r.body.verdict.mode, 'paper');
  assert.equal(r.body.repeat.pay, `${base}${TOKEN_VERDICT_PATH}`);
  const resp = JSON.parse(Buffer.from(r.headers['PAYMENT-RESPONSE'], 'base64').toString('utf8'));
  assert.deepEqual(resp, { success: true, txHash: SETTLED_TX, network: 'eip155:8453', amount: '50000', sku: 'verdict' });
  // No leak: no payer, payTo, signature, authorization, revenue or pass state in the paid body.
  const text = JSON.stringify(r.body);
  for (const needle of [BUYER.toLowerCase(), payTo.toLowerCase(), '11'.repeat(65), 'authorization', 'signature', 'revenue', 'passes', 'lastPayer', 'payers', 'secret', 'CDP_']) {
    assert.equal(text.toLowerCase().includes(needle.toLowerCase()), false, needle);
  }
  for (const [key, val] of Object.entries(r.body)) {
    if (typeof val === 'string' && HEX64.test(val)) assert.ok(['tx', 'txHash'].includes(key), key);
    HEX64.lastIndex = 0;
  }
  assert.equal((JSON.stringify(r.body.verdict).match(HEX64) || []).length, 0, 'no 32-byte value inside the verdict');
});

test('CD-22: replay, RPC failure, settle failure and stale tape charge nothing', async () => {
  const used = new Set(['0x' + '22'.repeat(32)]);
  const replay = harness({ used });
  const r1 = await replay.call({ query: `?token=${TOKEN}`, headers: { 'payment-signature': sig() } });
  assert.equal(r1.status, 409);
  assert.equal(replay.settles.length, 0);

  const down = harness({ rpc: rpcFor({ fail: true }).rpc });
  const r2 = await down.call({ query: `?token=${TOKEN}`, headers: { 'payment-signature': sig() } });
  assert.equal(r2.status, 503);
  assert.equal(r2.body.charged, false);
  assert.equal(down.settles.length, 0, 'RPC is read before settle, so the buyer pays nothing');

  const refused = harness({ settleResult: { ok: false, reason: 'invalid_signature' } });
  const r3 = await refused.call({ query: `?token=${TOKEN}`, headers: { 'payment-signature': sig() } });
  assert.equal(r3.status, 402);
  assert.equal(refused.books.length, 0);

  const thrown = harness({ settleResult: () => { throw new Error('boom'); } });
  const r4 = await thrown.call({ query: `?token=${TOKEN}`, headers: { 'payment-signature': sig() } });
  assert.equal(r4.status, 402);
  assert.equal(thrown.books.length, 0);

  const stale = harness({ stale: true });
  const r5 = await stale.call({ query: `?token=${TOKEN}`, headers: { 'payment-signature': sig() } });
  assert.equal(r5.status, 503);
  assert.equal(r5.headers['Retry-After'], '900');
  assert.equal(r5.body.charged, false);
  assert.equal(stale.settles.length, 0);
});

test('CD-22: verdict follows ERC-1967 proxies and fails SELFDESTRUCT / empty code', async () => {
  const proxied = await computeTokenVerdict(TOKEN, rpcFor({ byAddress: {
    [TOKEN.toLowerCase()]: { code: SAFE_CODE, slots: { [ERC1967_SLOT]: '0x' + '0'.repeat(24) + IMPL.slice(2) } },
    [IMPL]: { code: SAFE_CODE },
  } }).rpc, { now: () => new Date('2026-12-11T00:00:00Z') });
  assert.equal(proxied.ok, true);
  assert.equal(proxied.verdict.proxy.followed, true);
  assert.equal(proxied.verdict.proxy.implementation, IMPL);
  assert.equal(proxied.verdict.verdict, 'PASS');
  assert.match(proxied.verdict.badge, /^IMPL RPC OK/);
  assert.equal(proxied.verdict.checkedAt, '2026-12-11T00:00:00.000Z');
  assertMatchesSchema(proxied.verdict, TOKEN_VERDICT_OUTPUT_SCHEMA.properties.verdict, 'verdict');

  const killable = await computeTokenVerdict(TOKEN, rpcFor({ code: '0x6080604052' + '5b'.repeat(40) + 'ff' }).rpc);
  assert.equal(killable.verdict.verdict, 'FAIL');
  assert.equal(killable.verdict.badge, 'SELFDESTRUCT');
  const eoa = await computeTokenVerdict(TOKEN, rpcFor({ code: '0x' }).rpc);
  assert.equal(eoa.verdict.verdict, 'FAIL');
  assert.equal(eoa.verdict.badge, 'EOA/EMPTY');
});

test('CD-22: /openapi.json carries the token-verdict op with x402scan fields; the existing ops are unchanged', () => {
  for (const [hasSetup, revenue] of [[true, sold], [false, sold], [true, unsold], [false, unsold]]) {
    const plain = agentOpenApi({ publicUrl: base, hasSetup, signalQuote: signalUrlQuote({ hasSetup, revenue }) });
    const spec = withTokenVerdictOpenApi(plain);
    for (const [route, item] of Object.entries(plain.paths)) assert.deepEqual(spec.paths[route], item, `${route} unchanged`);
    assert.equal(spec.info['x-guidance'], OPENAPI_GUIDANCE);
    assert.equal(spec.openapi, '3.1.0');
    const op = spec.paths[TOKEN_VERDICT_PATH].get;
    assert.equal(op.operationId, 'tokenVerdict');
    assert.deepEqual(op['x-payment-info'], { protocols: [{ x402: {} }], price: { mode: 'fixed', currency: 'USD', amount: '0.05' }, asset: 'USDC', network: 'eip155:8453' });
    assert.ok(op['x-payment-info'].protocols.every((p) => p && typeof p === 'object'));
    const token = op.parameters.find((p) => p.name === 'token');
    assert.equal(token.in, 'query');
    assert.equal(token.required, true);
    assert.equal(token.schema.pattern, '^0x[0-9a-fA-F]{40}$');
    assert.ok(op.parameters.some((p) => p.name === 'PAYMENT-SIGNATURE'));
    assert.equal(op.parameters.some((p) => p.name === 'X-Payment-Tx'), false, 'no raw-transfer rail on this URL');
    const schema = op.responses['200'].content['application/json'].schema;
    assert.equal(schema.type, 'object');
    assert.ok(schema.required.includes('amount') && schema.required.includes('verdict'));
    assert.ok(op.responses['402'] && op.responses['400']);
    assert.equal(op.security, undefined, 'paid, not free');
    JSON.parse(JSON.stringify(spec));
  }
  const staleSpec = agentOpenApi({ publicUrl: base, hasSetup: true, signalQuote: signalUrlQuote({ hasSetup: true, revenue: sold }), staleTape: { stale: true, hours: 30 } });
  const stale = withTokenVerdictOpenApi(staleSpec, { stale: true, staleSentence: staleSpec.info.description }).paths[TOKEN_VERDICT_PATH].get;
  assert.equal(stale['x-payment-info'], undefined);
  assert.deepEqual(stale.security, []);
  assert.equal(/Payable|Settle with|quote right now/.test(JSON.stringify(stale)), false);
});

test('CD-22: /.well-known/x402 lists the token verdict at 50000; the three existing rows keep their amounts', () => {
  for (const [hasSetup, revenue] of [[true, sold], [false, sold], [true, unsold], [false, unsold]]) {
    const plain = wellKnownCatalog({ publicUrl: base, payTo, hasSetup, live, revenue, tape: [] });
    const cat = withTokenVerdictCatalog(plain, { publicUrl: base, payTo });
    assert.equal(cat.resources.length, plain.resources.length + 1);
    plain.resources.forEach((row, i) => assert.deepEqual(cat.resources[i], row));
    const row = cat.resources.at(-1);
    assert.equal(row.url, `${base}${TOKEN_VERDICT_PATH}`);
    assert.equal(row.amount, '50000');
    assert.equal(row.sku, 'verdict');
    assert.equal(row.accepts[0].amount, '50000');
    assert.equal(row.accepts[0].payTo, payTo);
    assert.equal(row.description, TOKEN_VERDICT_DESCRIPTION);
    assert.deepEqual(row.inputSchema.queryParams, TOKEN_VERDICT_QUERY_SCHEMA);
    assert.ok(row.outputSchema.required.includes('sku'));
    assert.equal(cat.payTo, payTo);
    assert.equal(closeCatalogForStaleTape(cat, { stale: true }).resources.length, 0, 'a stale catalog lists nothing');
  }
});

test('CD-17: /.well-known/x402 descriptions drop the fixed 0.01 USDC figure and point at the live 402; amounts unchanged', () => {
  for (const [hasSetup, revenue] of [[true, sold], [false, sold], [true, unsold], [false, unsold]]) {
    const cat = wellKnownCatalog({ publicUrl: base, payTo, hasSetup, live, revenue, tape: [] });
    for (const row of cat.resources) {
      assert.equal(String(row.description).includes('0.01 USDC'), false, `${row.url}: ${row.description}`);
    }
    const signal = cat.resources.find((r) => r.url.endsWith('/api/x402/signal'));
    const discovery = cat.resources.find((r) => r.url.endsWith('/api/x402/discovery'));
    const quote = signalUrlQuote({ hasSetup, revenue });
    if (quote.sku !== 'pass') assert.ok(signal.description.includes(CATALOG_LIVE_QUOTE_NOTE), signal.description);
    if (quote.sku === 'alpha') assert.ok(signal.description.includes(`${ALPHA_PRICE} USDC`), 'checkout invariant keeps the alpha figure');
    assert.ok(discovery.description.includes(CATALOG_LIVE_QUOTE_NOTE));
    assert.equal(signal.amount, quote.amount, 'signal amount unchanged');
    if (discovery.open) assert.equal(discovery.amount, DISCOVERY_AMOUNT);
  }
  assert.doesNotThrow(() => assertCheckoutInvariants());
  // The /signal 402 copy is not changed by CD-17.
  const doc = paymentRequiredDocument({ resourceUrl: `${base}/api/x402/signal`, payTo, kind: 'signal', hasSetup: false, revenue: sold, publicUrl: base });
  assert.match(doc.resource.description, /0\.01 USDC/);
});

test('CD-22: booking a verdict counts 50000 under its own SKU and does not touch the pass state', () => {
  let rev = recordRevenue(emptyRevenue(), { payer: BUYER, sku: 'verdict', at: 1 });
  assert.equal(rev.usdcIn.verdict, 50000);
  assert.equal(rev.usdcIn.alpha, 0);
  assert.equal(rev.usdcIn.pass, 0);
  assert.equal(passUnsold(rev), true, 'a verdict sale is not a pass sale');
  assert.equal(revenueSummary(rev).usdcInTotal, 50000);
  rev = recordRevenue(rev, { payer: BUYER, sku: 'alpha', at: 2 });
  assert.equal(revenueSummary(rev).usdcInTotal, 100000);
  assert.equal(revenueSummary(emptyRevenue()).usdcInTotal, 0);
  assert.equal(attachTokenVerdictDeclaration({}, `${base}${TOKEN_VERDICT_PATH}`).resource.serviceName, 'AuthiChain Signal');
});

test('B1: RPC eth_getCode result null or missing result is a free 503 with zero settles and zero bookings', async () => {
  const cases = [
    ['result null', async () => null],
    ['missing result', async () => undefined],
    ['non-hex string', async () => 'not-hex'],
    ['odd-length hex', async () => '0xabc'],
  ];
  for (const [label, reply] of cases) {
    const calls = [];
    const h = harness({ rpc: async (method) => { calls.push(method); if (method === 'eth_getCode') return reply(); return '0x' + '00'.repeat(32); } });
    const r = await h.call({ query: `?token=${TOKEN}`, headers: { 'payment-signature': sig({ nonce: '0x' + '55'.repeat(32) }) } });
    assert.equal(r.status, 503, label);
    assert.equal(r.body.charged, false, label);
    assert.equal(h.settles.length, 0, `${label}: nothing settled`);
    assert.equal(h.books.length, 0, `${label}: nothing booked`);
    assert.ok(calls.includes('eth_getCode'), label);
  }
  // A real empty contract ("0x") still gets its paid FAIL verdict; only a
  // missing or malformed result is refused.
  const empty = harness({ rpc: rpcFor({ code: '0x' }).rpc });
  const ok = await empty.call({ query: `?token=${TOKEN}`, headers: { 'payment-signature': sig({ nonce: '0x' + '56'.repeat(32) }) } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.verdict.badge, 'EOA/EMPTY');
  assert.equal(empty.settles.length, 1);
});
