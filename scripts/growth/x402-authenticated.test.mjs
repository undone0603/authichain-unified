import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {reconcileAuthenticated} from './x402-reconcile.mjs';
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const pub=publicKey.export({type:'spki',format:'pem'});
const txHash='0x'+'a'.repeat(64),payTo='0x'+'b'.repeat(40),sender='0x'+'c'.repeat(40),resource='/api/x402/discovery';
const token='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const topic='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const word=x=>'0x'+x.slice(2).padStart(64,'0');
function fixture(){const delivery={requestId:'req-1',txHash,resource,status:'fulfilled',httpStatus:200};
const message=JSON.stringify(delivery);delivery.signature=sign(null,Buffer.from(message),privateKey).toString('base64url');
return {requests:[{requestId:'req-1',offerVersion:'signal-2026-11-13',txHash,network:'eip155:8453',token,payTo,amount:'10000',resource,payerClass:'external',payerClassEvidence:'independently_verified',authorized:true,occurredAt:'2026-11-13T20:00:00Z'}],offerEvidence:{version:'signal-2026-11-13',source:'https://signal.authichain.com/offer',observedAt:'2026-11-13T19:00:00Z',validFrom:'2026-11-13T00:00:00Z',validUntil:'2026-11-14T00:00:00Z',network:'eip155:8453',token,amount:'10000',payTo,resource},deliveries:[delivery]};}
const receipt={transactionHash:txHash,status:'0x1',blockNumber:'0x64',logs:[{address:token,topics:[topic,word(sender),word(payTo)],data:'0x'+BigInt(10000).toString(16).padStart(64,'0')}]};
function mockFetch(result=receipt){return async(_url,options)=>{const {method}=JSON.parse(options.body);return {ok:true,json:async()=>({jsonrpc:'2.0',id:1,result:method==='eth_getTransactionReceipt'?result:'0x70'})};};}
test('authenticated receipt and signed delivery remain partial evidence',async()=>{const x=await reconcileAuthenticated(fixture(),{trustedDeliveryPublicKey:pub,trustedRecipient:payTo,fetchImpl:mockFetch()});assert.equal(x.totals.verifiedExternalFulfilled,0);assert.equal(x.totals.verifiedAtomicUSDC,'0');assert.equal(x.totals.settlementDeliveryVerified,1);assert.equal(x.totals.settlementDeliveryAtomicUSDC,'10000');assert.equal(x.rows[0].status,'settlement_delivery_verified_payer_unconfirmed');});
test('forged delivery signature fails closed',async()=>{const x=fixture();x.deliveries[0].httpStatus=402;assert.equal((await reconcileAuthenticated(x,{trustedDeliveryPublicKey:pub,trustedRecipient:payTo,fetchImpl:mockFetch()})).totals.settlementDeliveryVerified,0);});
test('wrong trusted key fails closed',async()=>{const other=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});assert.equal((await reconcileAuthenticated(fixture(),{trustedDeliveryPublicKey:other,trustedRecipient:payTo,fetchImpl:mockFetch()})).totals.settlementDeliveryVerified,0);});
test('RPC failure never becomes revenue',async()=>{const x=await reconcileAuthenticated(fixture(),{trustedDeliveryPublicKey:pub,trustedRecipient:payTo,fetchImpl:async()=>{throw Error('offline');}});assert.equal(x.totals.settlementDeliveryVerified,0);});
test('missing trusted public key rejected',async()=>await assert.rejects(reconcileAuthenticated(fixture(),{})));
test('failed onchain receipt cannot qualify',async()=>{const x=await reconcileAuthenticated(fixture(),{trustedDeliveryPublicKey:pub,trustedRecipient:payTo,fetchImpl:mockFetch({...receipt,status:'0x0'})});assert.equal(x.totals.settlementDeliveryVerified,0);});

test('missing trusted recipient rejected before an RPC request',async()=>await assert.rejects(reconcileAuthenticated(fixture(),{trustedDeliveryPublicKey:pub,fetchImpl:()=>{throw Error('unexpected network');}}),/trusted recipient/));
test('manifest payee mismatch against independently configured recipient fails closed',async()=>{const x=await reconcileAuthenticated(fixture(),{trustedDeliveryPublicKey:pub,trustedRecipient:'0x'+'d'.repeat(40),fetchImpl:mockFetch()});assert.equal(x.totals.settlementDeliveryVerified,0);});

test('unattested buyer claims cannot become qualified revenue',async()=>{
  const x=await reconcileAuthenticated(fixture(),{trustedDeliveryPublicKey:pub,trustedRecipient:payTo,fetchImpl:mockFetch()});
  assert.equal(x.totals.verifiedExternalFulfilled,0);
  assert.equal(x.totals.settlementDeliveryVerified,1);
});

test('authenticated reconciliation rejects missing dated offer',async()=>{const x=fixture();delete x.offerEvidence;const result=await reconcileAuthenticated(x,{trustedDeliveryPublicKey:pub,trustedRecipient:payTo,fetchImpl:mockFetch()});assert.equal(result.totals.settlementDeliveryVerified,0);assert.equal(result.totals.verifiedExternalFulfilled,0);});
test('authenticated reconciliation rejects expired dated offer',async()=>{const x=fixture();x.offerEvidence.validUntil='2026-11-12T00:00:00Z';const result=await reconcileAuthenticated(x,{trustedDeliveryPublicKey:pub,trustedRecipient:payTo,fetchImpl:mockFetch()});assert.equal(result.totals.settlementDeliveryVerified,0);assert.equal(result.totals.verifiedExternalFulfilled,0);});

test('invalid dated offers never trigger RPC or qualify revenue',async()=>{
  for (const mutate of [
    x=>delete x.offerEvidence,
    x=>delete x.requests[0].offerVersion,
    x=>x.requests[0].offerVersion='wrong',
    x=>x.requests[0].occurredAt=x.offerEvidence.validUntil,
    x=>x.requests[0].occurredAt='2026-02-30T12:00:00Z',
    x=>x.offerEvidence.source='https://user:pass@signal.authichain.com/offer',
    x=>x.offerEvidence.amount='20000'
  ]) {
    const x=fixture();mutate(x);
    let rpcCalls=0;
    const result=await reconcileAuthenticated(x,{trustedDeliveryPublicKey:pub,trustedRecipient:payTo,
      fetchImpl:async()=>{rpcCalls++;throw Error('invalid offer reached RPC');}});
    assert.equal(rpcCalls,0);
    assert.equal(result.totals.settlementDeliveryVerified,0);
    assert.equal(result.totals.verifiedExternalFulfilled,0);
  }
});


import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify as verifyReceipt } from 'node:crypto';
import {
  createGhostClearingServer, JsonFileLedger, signGhostRequest, ghostKeyFingerprint,
} from './ghost-clearing-lifecycle.mjs';

async function startGhostLab(t, ledgerPath, buyerKeys, receiptKeys, options = {}) {
  const server = createGhostClearingServer({
    ledger: new JsonFileLedger(ledgerPath),
    buyerPublicKey: buyerKeys.publicKey,
    receiptPrivateKey: receiptKeys.privateKey,
    receiptKid: 'ghost-lab-receipt-v1',
    ...options,
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let closed = false;
  const close = () => {
    if (closed) return Promise.resolve();
    closed = true;
    return new Promise(resolve => server.close(resolve));
  };
  t.after(close);
  return { base: 'http://127.0.0.1:' + server.address().port, close };
}

async function ghostRequest(base, method, path, body, keys, fixedHeaders) {
  const headers = fixedHeaders || signGhostRequest({
    method, path, body, privateKey: keys.privateKey,
    publicKeyPem: keys.publicKey.export({ format: 'pem', type: 'spki' }),
  });
  return fetch(base + path, {
    method, headers,
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
  });
}

test('ghost-clearing persists before network cut and recovers without a second payment', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'authichain-ghost-lab-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const ledgerPath = join(directory, 'ledger.json');
  const buyer = generateKeyPairSync('ed25519');
  const receiptSigner = generateKeyPairSync('ed25519');
  const buyerKeys = {
    ...buyer,
    publicKey: buyer.publicKey.export({ format: 'pem', type: 'spki' }),
  };
  const receiptKeys = receiptSigner;
  const lab1 = await startGhostLab(t, ledgerPath, buyerKeys, receiptKeys);
  const base1 = lab1.base;
  const intent = { tx_ref: 'ghost-recovery-1', amount_atomic: '10000' };
  const intentHeaders = signGhostRequest({
    method: 'POST', path: '/intent', body: intent, privateKey: buyer.privateKey,
    publicKeyPem: buyerKeys.publicKey, nonce: 'b'.repeat(32),
  });
  assert.equal((await ghostRequest(base1, 'POST', '/intent', intent, buyer, intentHeaders)).status, 200);
  const concurrentSettlements = await Promise.all([
    ghostRequest(base1, 'POST', '/settle', intent, buyer),
    ghostRequest(base1, 'POST', '/settle', intent, buyer),
  ]);
  assert.deepEqual(concurrentSettlements.map(response => response.status).sort(), [200, 409]);
  await assert.rejects(ghostRequest(base1, 'POST', '/execute', intent, buyer));

  // Recreate the ledger and HTTP server to model a process restart.
  // The same signing key is supplied explicitly; no key is generated or persisted by the lab.
  await lab1.close();
  const recoveredLedger = new JsonFileLedger(ledgerPath);
  assert.equal(recoveredLedger.getRecord('ghost-recovery-1').state, 'RESULT_PERSISTED');
  const lab2 = await startGhostLab(t, ledgerPath, buyerKeys, receiptKeys);
  const base2 = lab2.base;
  const replayAfterRestart = await ghostRequest(base2, 'POST', '/intent', intent, buyer, intentHeaders);
  assert.equal(replayAfterRestart.status, 409);
  assert.equal((await replayAfterRestart.json()).error, 'replayed_nonce');
  const recoveredResponse = await ghostRequest(
    base2, 'GET', '/recover/ghost-recovery-1', null, buyer,
  );
  assert.equal(recoveredResponse.status, 200);
  const recovered = await recoveredResponse.json();
  assert.equal(recovered.state, 'RESULT_PERSISTED');
  assert.equal(recovered.buyer_acknowledged, false);
  assert.equal(recovered.signed_receipt, null);
  assert.equal(recovered.no_new_payment, true);
  assert.equal(
    createHash('sha256').update(JSON.stringify(recovered.result)).digest('hex'),
    recovered.result_sha256,
  );

  const ack = { tx_ref: 'ghost-recovery-1', result_sha256: recovered.result_sha256 };
  assert.equal((await ghostRequest(base2, 'POST', '/ack', ack, buyer)).status, 200);
  const finalResponse = await ghostRequest(
    base2, 'GET', '/recover/ghost-recovery-1', null, buyer,
  );
  const final = await finalResponse.json();
  assert.equal(final.state, 'SETTLED_AND_DELIVERED');
  assert.equal(final.buyer_acknowledged, true);
  assert.equal(final.signed_receipt.kid, 'ghost-lab-receipt-v1');
  const payload = Buffer.from(final.signed_receipt.payload, 'base64url');
  assert.equal(
    verifyReceipt(null, payload, receiptSigner.publicKey, Buffer.from(final.signed_receipt.signature, 'base64url')),
    true,
  );
  assert.equal(JSON.parse(payload.toString()).real_chain_transfers, 0);
  assert.equal((await ghostRequest(base2, 'POST', '/settle', intent, buyer)).status, 409);
  assert.equal((await ghostRequest(base2, 'POST', '/execute', intent, buyer)).status, 409);
  assert.equal((await ghostRequest(base2, 'POST', '/ack', ack, buyer)).status, 409);
});

test('ghost-clearing rejects wrong buyers, replayed nonces, tampering, and revoked keys', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'authichain-ghost-negative-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const ledgerPath = join(directory, 'ledger.json');
  const buyer = generateKeyPairSync('ed25519');
  const stranger = generateKeyPairSync('ed25519');
  const receiptSigner = generateKeyPairSync('ed25519');
  const buyerKeys = {
    ...buyer,
    publicKey: buyer.publicKey.export({ format: 'pem', type: 'spki' }),
  };
  const lab = await startGhostLab(t, ledgerPath, buyerKeys, receiptSigner);
  const base = lab.base;
  const intent = { tx_ref: 'ghost-negative-1', amount_atomic: '10000' };
  const headers = signGhostRequest({
    method: 'POST', path: '/intent', body: intent, privateKey: buyer.privateKey,
    publicKeyPem: buyerKeys.publicKey, nonce: 'a'.repeat(32),
  });
  assert.equal((await ghostRequest(base, 'POST', '/intent', intent, buyer, headers)).status, 200);
  assert.equal((await ghostRequest(base, 'POST', '/intent', intent, buyer, headers)).status, 409);

  const strangerKeys = {
    ...stranger,
    publicKey: stranger.publicKey.export({ format: 'pem', type: 'spki' }),
  };
  assert.equal(
    (await ghostRequest(base, 'GET', '/recover/ghost-negative-1', null, stranger)).status,
    403,
  );

  const tampered = { tx_ref: 'ghost-tampered', amount_atomic: '99999' };
  const signedOriginal = signGhostRequest({
    method: 'POST', path: '/intent', body: intent, privateKey: buyer.privateKey,
    publicKeyPem: buyerKeys.publicKey,
  });
  const tamperedResponse = await ghostRequest(base, 'POST', '/intent', tampered, buyer, signedOriginal);
  assert.equal(tamperedResponse.status, 401);
  const expiredHeaders = signGhostRequest({
    method: 'POST', path: '/intent', body: { tx_ref: 'expired-1' },
    privateKey: buyer.privateKey, publicKeyPem: buyerKeys.publicKey,
    nonce: 'c'.repeat(32), expiresAt: Date.now() - 1,
  });
  assert.equal(
    (await ghostRequest(base, 'POST', '/intent', { tx_ref: 'expired-1' }, buyer, expiredHeaders)).status,
    401,
  );

  const revokedLab = await startGhostLab(
    t, join(directory, 'revoked-ledger.json'), buyerKeys, receiptSigner,
    { revokedKeyFingerprints: [ghostKeyFingerprint(buyerKeys.publicKey)] },
  );
  assert.equal(
    (await ghostRequest(revokedLab.base, 'POST', '/intent', { tx_ref: 'revoked-1' }, buyer)).status,
    403,
  );

  const rotatedBuyer = generateKeyPairSync('ed25519');
  const rotatedKeys = {
    ...rotatedBuyer,
    publicKey: rotatedBuyer.publicKey.export({ format: 'pem', type: 'spki' }),
  };
  const rotatedLab = await startGhostLab(
    t, join(directory, 'rotated-ledger.json'), rotatedKeys, receiptSigner,
  );
  assert.equal(
    (await ghostRequest(rotatedLab.base, 'POST', '/intent', { tx_ref: 'old-key-1' }, buyer)).status,
    403,
  );
  assert.equal(
    (await ghostRequest(rotatedLab.base, 'POST', '/intent', { tx_ref: 'new-key-1' }, rotatedBuyer)).status,
    200,
  );
});
test('JsonFileLedger ignores prototype keys and rolls back failed persist', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ghost-ledger-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const ledger = new JsonFileLedger(join(directory, 'ledger.json'));

  // Prototype-inherited keys must return null instead of crashing structuredClone.
  assert.equal(ledger.getRecord('toString'), null);
  assert.equal(ledger.getRecord('constructor'), null);
  assert.equal(ledger.getRecord('valueOf'), null);

  // Save a baseline record, then simulate a persist failure on both insert and overwrite.
  ledger.setRecord('rec-1', { state: 'created', seq: 1 });
  const originalPersist = ledger.persist;
  ledger.persist = () => { throw new Error('disk_full'); };

  assert.throws(() => ledger.setRecord('rec-new', { state: 'draft', seq: 2 }), /disk_full/);
  assert.equal(ledger.getRecord('rec-new'), null);

  assert.throws(() => ledger.setRecord('rec-1', { state: 'corrupted', seq: 99 }), /disk_full/);
  assert.deepEqual(ledger.getRecord('rec-1'), { state: 'created', seq: 1 });

  ledger.persist = originalPersist;
  ledger.setRecord('rec-1', { state: 'updated', seq: 2 });
  assert.deepEqual(ledger.getRecord('rec-1'), { state: 'updated', seq: 2 });
});
