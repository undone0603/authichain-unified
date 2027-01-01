// Free ?dry_run=true on every paid Signal route: the unpaid quote as HTTP 200
// with charged:false, and payment inputs are stripped so nothing settles or
// books even when a valid-looking proof or confirmed tx is attached.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  BUYER, PAY_TO, USDC, baseEnv, loopbackOnlyFetch, mockFacilitator, mockRpc, seedFiles, startWorkerApp,
} from './helpers.mjs';
import { MemoryStore } from '../src/runtime/memory-store.mjs';

loopbackOnlyFetch();

const TOKEN = '0x4444444444444444444444444444444444444444';
const RAW_TX = `0x${'cd'.repeat(32)}`;

function signature(value) {
  const now = Math.floor(Date.now() / 1000);
  return Buffer.from(JSON.stringify({
    x402Version: 2,
    scheme: 'exact',
    network: 'eip155:8453',
    accepted: { scheme: 'exact', network: 'eip155:8453', amount: value, payTo: PAY_TO, asset: USDC },
    payload: {
      signature: `0x${crypto.randomBytes(65).toString('hex')}`,
      authorization: { from: BUYER, to: PAY_TO, value, validAfter: String(now - 60), validBefore: String(now + 600), nonce: `0x${crypto.randomBytes(32).toString('hex')}` },
    },
  })).toString('base64');
}

test('worker: dry_run answers 200 with the unchanged quote and never settles or books', async () => {
  const rpc = await mockRpc();
  const fac = await mockFacilitator({ tx: `0x${'ef'.repeat(32)}` });
  const env = { ...baseEnv({ rpcPort: rpc.address().port, facPort: fac.server.address().port, dir: '/nonexistent' }), STALE_TAPE_HOURS: '0' };
  const shop = await startWorkerApp({ env, files: seedFiles(), store: new MemoryStore() });
  try {
    const unpaid = await shop.request(`/api/x402/token-verdict?token=${TOKEN}`);
    assert.equal(unpaid.status, 402);

    const dry = await shop.request(`/api/x402/token-verdict?token=${TOKEN}&dry_run=true`, {
      headers: { 'payment-signature': signature('50000') },
    });
    assert.equal(dry.status, 200, dry.body.toString());
    const body = JSON.parse(dry.body);
    assert.equal(body.dryRun, true);
    assert.equal(body.charged, false);
    assert.equal(body.unpaidStatus, 402);
    assert.equal(body.payable, true);
    assert.equal(body.accepts[0].amount, unpaid.headers['x-payment-amount']);
    assert.equal(body.accepts[0].payTo, PAY_TO);
    assert.equal(dry.headers['payment-required'], undefined);

    const rawDry = await shop.request('/api/x402/discovery?dry_run=1', { headers: { 'x-payment-tx': RAW_TX } });
    assert.equal(rawDry.status, 200, rawDry.body.toString());
    const rawBody = JSON.parse(rawDry.body);
    assert.equal(rawBody.dryRun, true);
    assert.equal(rawBody.charged, false);

    // Nothing settled; the confirmed tx was not booked by the dry run, so the
    // real paid call with it still succeeds (no 409 replay).
    assert.equal(fac.hits.filter((h) => h.url.endsWith('/settle')).length, 0);
    const paid = await shop.request('/api/x402/discovery', { headers: { 'x-payment-tx': RAW_TX } });
    assert.equal(paid.status, 200, paid.body.toString());
  } finally {
    shop.restoreEnv?.();
    await shop.close?.();
    rpc.close();
    fac.server.close();
  }
});
