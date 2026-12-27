// The track record inside the Durable Object (src/index.mjs) with the real
// vendored server over SQLite: a paid token verdict settles exactly as
// before (same status, body fields and PAYMENT-RESPONSE) and now carries a
// signed receipt; the free endpoints and discovery links answer; the cron
// entry point scores without throwing (prices are loopback-blocked here).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { register } from 'node:module';
import { BUYER, PAY_TO, USDC, baseEnv, loopbackOnlyFetch, mockFacilitator, mockRpc } from './helpers.mjs';

register('./fixtures/workers-hooks.mjs', import.meta.url);
loopbackOnlyFetch();

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* Node without node:sqlite */ }

const ADMIN = 'test-admin-token-0123456789abcdef';
const TOKEN = '0x4444444444444444444444444444444444444444';
const BASE = 'https://signal.authichain.com';

function doSql(db) {
  return {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      const rows = /^\s*(SELECT|PRAGMA)/i.test(query) ? stmt.all(...params) : (stmt.run(...params), []);
      return { toArray: () => rows };
    },
  };
}

function signature(value, to = PAY_TO) {
  const now = Math.floor(Date.now() / 1000);
  return Buffer.from(JSON.stringify({
    x402Version: 2,
    scheme: 'exact',
    network: 'eip155:8453',
    accepted: { scheme: 'exact', network: 'eip155:8453', amount: value, payTo: to, asset: USDC },
    payload: {
      signature: `0x${crypto.randomBytes(65).toString('hex')}`,
      authorization: { from: BUYER, to, value, validAfter: String(now - 60), validBefore: String(now + 600), nonce: `0x${crypto.randomBytes(32).toString('hex')}` },
    },
  })).toString('base64');
}

test('DO: paid verdict keeps its answer and gains a signed receipt; free track-record endpoints answer', { skip: !DatabaseSync && 'node:sqlite unavailable' }, async () => {
  const rpc = await mockRpc();
  const fac = await mockFacilitator();
  const saved = { ...process.env };
  try {
    const jwk = crypto.generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    const env = {
      ...baseEnv({ rpcPort: rpc.address().port, facPort: fac.server.address().port, dir: '/nonexistent' }),
      SIGNAL_ADMIN_TOKEN: ADMIN,
      SIGNAL_TICK_SECONDS: '300',
      STALE_TAPE_HOURS: '0',
      SIGNAL_RECEIPT_PRIVATE_JWK: JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: jwk.x, d: jwk.d }),
    };
    const { SignalShop } = await import('../src/index.mjs');
    const { verifyReceipt, RECEIPT_HEADER } = await import('../src/track-record.mjs');
    const waits = [];
    const ctx = { storage: { sql: doSql(new DatabaseSync(':memory:')), getAlarm: async () => 1, setAlarm: async () => {} }, waitUntil: (p) => waits.push(p) };
    const shop = new SignalShop(ctx, env);

    // Free endpoints answer even before the state is committed.
    const early = await shop.fetch(new Request(`${BASE}/track-record`));
    assert.equal(early.status, 200);
    assert.equal((await early.json()).calls.total, 0);

    const commit = await shop.fetch(new Request(`${BASE}/__signal-admin/commit?fresh=start-with-empty-history`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}` } }));
    assert.equal(commit.status, 200, await commit.clone().text());

    // The 402 quote is not a paid answer: no receipt, nothing logged.
    const quote = await shop.fetch(new Request(`${BASE}/api/x402/token-verdict?token=${TOKEN}`));
    assert.equal(quote.status, 402);
    assert.equal(quote.headers.get('x-payment-amount'), '50000', 'price unchanged');
    assert.equal(quote.headers.get(RECEIPT_HEADER), null);

    const paid = await shop.fetch(new Request(`${BASE}/api/x402/token-verdict?token=${TOKEN}`, { headers: { 'payment-signature': signature('50000') } }));
    const text = await paid.text();
    assert.equal(paid.status, 200, text);
    const body = JSON.parse(text);
    assert.deepEqual(Object.keys(body).sort(), ['amount', 'mode', 'protocol', 'repeat', 'sku', 'tx', 'txHash', 'verdict', 'verifiedLedgerHead'], 'same fields as before; additionalProperties:false schema still holds');
    assert.equal(body.amount, '50000');
    assert.equal(body.verdict.verdict, 'PASS');
    assert.ok(paid.headers.get('payment-response'), 'PAYMENT-RESPONSE kept');
    const receipt = JSON.parse(Buffer.from(paid.headers.get(RECEIPT_HEADER), 'base64url').toString('utf8'));
    assert.equal(receipt.route, '/api/x402/token-verdict');
    assert.equal(receipt.inputs.token, TOKEN);
    assert.equal(receipt.result.verdict, 'PASS');
    assert.equal(receipt.signed, true);

    const jwks = await (await shop.fetch(new Request(`${BASE}/.well-known/jwks.json`))).json();
    assert.deepEqual(await verifyReceipt(receipt, jwks), { ok: true, signed: true });

    const summary = await (await shop.fetch(new Request(`${BASE}/track-record`))).json();
    assert.equal(summary.calls.total, 1);
    assert.equal(summary.calls.scored, 1);
    assert.equal(summary.log.head_hash, receipt.hash);
    assert.equal(summary.signing.signed, true);
    const log = await (await shop.fetch(new Request(`${BASE}/track-record/log?cursor=0&limit=10`))).json();
    assert.equal(log.entries[0].hash, receipt.hash);

    // Discovery documents link it; their own fields are still there.
    const card = await (await shop.fetch(new Request(`${BASE}/.well-known/agent.json`))).json();
    assert.equal(card.trackRecord.url, `${BASE}/track-record`);
    assert.ok(Array.isArray(card.skills) && card.skills.length > 0);
    const catalog = await (await shop.fetch(new Request(`${BASE}/.well-known/x402`))).json();
    assert.equal(catalog.trackRecord.paid, false);
    const llms = await (await shop.fetch(new Request(`${BASE}/llms.txt`))).text();
    assert.match(llms, /\/track-record/);

    // /api/x402/signal: whatever its live quote is, the paid answer keeps it and is logged.
    const sigQuote = await shop.fetch(new Request(`${BASE}/api/x402/signal`));
    const sigAmount = sigQuote.headers.get('x-payment-amount');
    if (sigQuote.status === 402 && sigAmount) {
      const sigPaid = await shop.fetch(new Request(`${BASE}/api/x402/signal`, { headers: { 'payment-signature': signature(sigAmount) } }));
      const sigText = await sigPaid.text();
      assert.equal(sigPaid.status, 200, sigText);
      const sigBody = JSON.parse(sigText);
      assert.equal(sigBody.amount, sigAmount, 'price unchanged');
      for (const key of ['protocol', 'mode', 'sku', 'tx', 'txHash', 'amount', 'verifiedLedgerHead', 'payer', 'passUntil', 'signal', 'repeat']) assert.ok(key in sigBody, key);
      assert.equal(sigBody.trackRecord, undefined, 'receipt is not added to the body');
      const sigReceipt = JSON.parse(Buffer.from(sigPaid.headers.get(RECEIPT_HEADER), 'base64url').toString('utf8'));
      assert.equal(sigReceipt.route, '/api/x402/signal');
      assert.equal(sigReceipt.prev_hash, receipt.hash, 'chained after the verdict');
      assert.equal(JSON.stringify(sigReceipt).includes(BUYER.slice(2)), false, 'payer not in the public receipt');
    } else {
      assert.fail(`expected a 402 quote on /api/x402/signal, got ${sigQuote.status}: ${await sigQuote.text()}`);
    }

    // Cron entry point: the price source is blocked here, so nothing is scored and nothing throws.
    await Promise.allSettled(waits);
    const report = await shop.scoreTrackRecord();
    assert.equal(typeof report.at, 'string');
    assert.equal(report.priced, 0);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    rpc.close();
    fac.server.close();
  }
});
