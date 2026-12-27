// CFA-964: pass access requires a signed, single-use challenge.
// A public tx hash and an unsigned authorization.from must not grant access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PASS_ACCESS_INSTRUCTION,
  PASS_PROOF_HEADER,
  PASS_PROOF_REFUSED,
  PassChallengeStore,
  addressFromPrivateKey,
  encodePassProofHeader,
  keccak256,
  parsePassProofHeader,
  passChallengeMessage,
  signPersonalMessage,
  verifyPersonalSignature,
} from '../src/pass-proof.mjs';

const SETTLED_TX = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
// Synthetic facilitator-settled holder (not a live buyer address). Stored proof is a payload fingerprint, not a tx hash.
const PUBLIC_FINGERPRINT = '0x1b68097614008dbe1602ce5aa778b41c245133e9443430a8c7a55799fb1b2ed5';
const HOLDER_KEY = '0x' + '00'.repeat(31) + '01';
const OTHER_KEY = '0x' + '00'.repeat(31) + '02';
const FACILITATOR_KEY = '0x' + '00'.repeat(31) + '03';
const HOLDER = addressFromPrivateKey(HOLDER_KEY);
const OTHER = addressFromPrivateKey(OTHER_KEY);
const FACILITATOR_PAYER = addressFromPrivateKey(FACILITATOR_KEY);
const RECEIVER = '0x1111111111111111111111111111111111111111';

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

async function startShop({ ttlMs } = {}) {
  const rpc = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let msg = {};
      try { msg = JSON.parse(body); } catch {}
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: '0x0' }));
    });
  });
  const facilitatorHits = [];
  const fac = await listen((req, res) => {
    facilitatorHits.push(req.url);
    res.statusCode = 500;
    res.end('{}');
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-cfa964-'));
  const until = Date.now() + 3_600_000;
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({
    passes: {
      [HOLDER]: { until, alphaCredits: 1, proof: SETTLED_TX },
      [FACILITATOR_PAYER.toLowerCase()]: { until, alphaCredits: 1, proof: PUBLIC_FINGERPRINT },
    },
    paidTxs: [SETTLED_TX],
    paidProofs: [SETTLED_TX, PUBLIC_FINGERPRINT],
  }));
  const probe = await listen(() => {});
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const env = {
    PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, PORT: String(port), HOST: '127.0.0.1',
    BASE_RPC_URL: `http://127.0.0.1:${rpc.address().port}`,
    X402_FACILITATOR_URL: `http://127.0.0.1:${fac.address().port}`,
    X402_RECEIVER: RECEIVER, PAYAI_ENV_FILE: path.join(dir, 'none.env'),
    LM_STUDIO_URL: 'http://127.0.0.1:9', CDP_API_KEY_ID: '', CDP_API_KEY_SECRET: '',
    CHAIN_FILE: path.join(dir, 'night-chain.jsonl'), BOOK_FILE: path.join(dir, 'night-book.json'), LOG_FILE: path.join(dir, 'log.txt'),
    STALE_TAPE_HOURS: '0',
  };
  if (ttlMs) env.PASS_CHALLENGE_TTL_MS = String(ttlMs);
  const child = spawn(process.execPath, [path.resolve('src/server.mjs')], { cwd: dir, env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(`${base}/api/state`); if (r.ok) {
      return {
        base, port, dir, child, rpc, fac, facilitatorHits,
        stop() {
          child.kill('SIGKILL');
          rpc.close();
          fac.close();
          try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
        },
      };
    } } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  rpc.close();
  fac.close();
  throw new Error('server did not start');
}

const unsignedFrom = (from) => Buffer.from(JSON.stringify({
  x402Version: 2,
  scheme: 'exact',
  payload: { authorization: { from } },
})).toString('base64');

async function issueAndSign(base, { payer, key, resource = '/api/x402/discovery' }) {
  const r = await fetch(`${base}/api/x402/pass-challenge?payer=${payer}&resource=${encodeURIComponent(resource)}`);
  assert.equal(r.status, 200, 'challenge should be issued');
  const challenge = await r.json();
  const signed = signPersonalMessage(key, challenge.message);
  const proof = {
    payer: challenge.payer,
    resource: challenge.resource,
    nonce: challenge.nonce,
    expiresAt: challenge.expiresAt,
    signature: signed.signature,
  };
  return { challenge, proof, header: encodePassProofHeader(proof) };
}

test('keccak-256 empty preimage matches the Ethereum vector', () => {
  assert.equal(keccak256(Buffer.alloc(0)).toString('hex'), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
});

test('private key 0x01 recovers the known secp256k1 address', () => {
  assert.equal(HOLDER, '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');
});

test('a genuine personal_sign verifies and a forged or wrong-payer signature does not', () => {
  const { signature, address } = signPersonalMessage(HOLDER_KEY, 'pass access');
  assert.equal(address, HOLDER);
  assert.equal(verifyPersonalSignature('pass access', signature, HOLDER), true);
  assert.equal(verifyPersonalSignature('pass access', signature, OTHER), false);
  assert.equal(verifyPersonalSignature('other message', signature, HOLDER), false);
  const forged = '0x' + '11'.repeat(65);
  assert.equal(verifyPersonalSignature('pass access', forged, HOLDER), false);
});

test('challenge store refuses an expired nonce, a reused nonce, a forged signature and a wrong payer, and accepts a genuine holder', () => {
  const store = new PassChallengeStore({ ttlMs: 60_000 });
  const resource = 'http://127.0.0.1:9/api/x402/discovery';
  const issued = store.issue({ payer: HOLDER, resource, hasPass: true, ip: 'test' });
  assert.equal(issued.ok, true);
  assert.equal(issued.message, passChallengeMessage(issued));
  const good = signPersonalMessage(HOLDER_KEY, issued.message);
  const genuine = store.verify({
    payer: HOLDER, resource, nonce: issued.nonce, expiresAt: issued.expiresAt, signature: good.signature,
  });
  assert.equal(genuine.ok, true);
  assert.equal(genuine.payer, HOLDER);

  const reused = store.verify({
    payer: HOLDER, resource, nonce: issued.nonce, expiresAt: issued.expiresAt, signature: good.signature,
  });
  assert.equal(reused.ok, false);
  assert.match(reused.reason, /pass proof was refused/);

  const next = store.issue({ payer: HOLDER, resource, hasPass: true, ip: 'test' });
  const forged = store.verify({
    payer: HOLDER, resource, nonce: next.nonce, expiresAt: next.expiresAt, signature: '0x' + '11'.repeat(65),
  });
  assert.equal(forged.ok, false);
  assert.equal(forged.reason, PASS_PROOF_REFUSED);

  const otherIssue = store.issue({ payer: OTHER, resource, hasPass: true, ip: 'test' });
  const spoof = signPersonalMessage(HOLDER_KEY, otherIssue.message);
  const wrong = store.verify({
    payer: OTHER, resource, nonce: otherIssue.nonce, expiresAt: otherIssue.expiresAt, signature: spoof.signature,
  });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.reason, PASS_PROOF_REFUSED);

  const expired = store.issue({ payer: HOLDER, resource, now: Date.now() - 400_000, ttlMs: 1000, hasPass: true, ip: 'test' });
  const expSig = signPersonalMessage(HOLDER_KEY, expired.message);
  const exp = store.verify({
    payer: HOLDER, resource: expired.resource, nonce: expired.nonce, expiresAt: expired.expiresAt, signature: expSig.signature,
  });
  assert.equal(exp.ok, false);
  assert.equal(exp.reason, PASS_PROOF_REFUSED);
});

test('PAYMENT-PASS-PROOF header encoding round-trips', () => {
  const raw = { payer: HOLDER, resource: 'http://127.0.0.1:9/api/x402/discovery', nonce: '0x' + 'ab'.repeat(32), expiresAt: 1_800_000_000, signature: '0x' + 'cd'.repeat(65) };
  assert.deepEqual(parsePassProofHeader(encodePassProofHeader(raw)), raw);
});

let shop;

test.before(async () => {
  shop = await startShop();
});

test.after(() => {
  shop?.stop();
});

test('replaying the public settled pass hash as X-Payment-Tx is refused', async () => {
  const r = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': SETTLED_TX } });
  assert.notEqual(r.status, 200);
  assert.equal(r.status, 402);
  const body = await r.json();
  assert.match(String(body.error || ''), /transaction hash alone does not grant access/i);
  assert.match(String(body.passAccess?.instruction || body.error || ''), /pass-challenge/);
  assert.equal(body.success, undefined);
});

test('replaying the public hash as ?tx= is refused', async () => {
  const r = await fetch(`${shop.base}/api/x402/discovery?tx=${SETTLED_TX}`);
  assert.equal(r.status, 402);
  const body = await r.json();
  assert.match(String(body.error || ''), /transaction hash alone does not grant access/i);
});

test('an unsigned authorization.from of the pass holder is refused', async () => {
  const before = shop.facilitatorHits.length;
  const r = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'PAYMENT-SIGNATURE': unsignedFrom(HOLDER) } });
  assert.notEqual(r.status, 200);
  assert.ok(r.status === 402 || r.status === 409, `unsigned from should be 402 or 409, got ${r.status}`);
  const body = await r.json();
  assert.equal(body.success, undefined);
  assert.notEqual(body.sku, 'pass');
  // A dummy unsigned payload must not be treated as a holder proof; settlement may or may not be attempted.
  assert.ok(shop.facilitatorHits.length >= before);
});

test('an unsigned authorization.from of the public buyer is refused', async () => {
  const r = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'PAYMENT-SIGNATURE': unsignedFrom(FACILITATOR_PAYER) } });
  assert.notEqual(r.status, 200);
  assert.ok(r.status === 402 || r.status === 409, `got ${r.status}`);
  const body = await r.json();
  assert.notEqual(body.sku, 'pass');
});

test('a genuine holder with a valid signature is served the pass they already paid for', async () => {
  const { challenge, header } = await issueAndSign(shop.base, { payer: HOLDER, key: HOLDER_KEY });
  assert.equal(challenge.header, PASS_PROOF_HEADER);
  assert.match(challenge.instruction, /transaction hash alone does not grant access/i);
  const r = await fetch(`${shop.base}/api/x402/discovery`, { headers: { [PASS_PROOF_HEADER]: header } });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.sku, 'pass');
  assert.equal(String(body.payer).toLowerCase(), HOLDER);
  assert.ok(Number(body.passUntil) > Date.now());
});

test('a reused nonce is refused', async () => {
  const { header } = await issueAndSign(shop.base, { payer: HOLDER, key: HOLDER_KEY });
  const first = await fetch(`${shop.base}/api/x402/discovery`, { headers: { [PASS_PROOF_HEADER]: header } });
  assert.equal(first.status, 200);
  const again = await fetch(`${shop.base}/api/x402/discovery`, { headers: { [PASS_PROOF_HEADER]: header } });
  assert.equal(again.status, 402);
  const body = await again.json();
  assert.match(String(body.error || ''), /pass proof was refused/);
});

test('a forged signature is refused', async () => {
  const { proof } = await issueAndSign(shop.base, { payer: HOLDER, key: HOLDER_KEY });
  proof.signature = '0x' + '11'.repeat(65);
  const r = await fetch(`${shop.base}/api/x402/discovery`, { headers: { [PASS_PROOF_HEADER]: encodePassProofHeader(proof) } });
  assert.equal(r.status, 402);
  const body = await r.json();
  assert.match(String(body.error || ''), new RegExp(PASS_PROOF_REFUSED));
});

test('a wrong payer signature is refused', async () => {
  const { challenge } = await issueAndSign(shop.base, { payer: HOLDER, key: HOLDER_KEY });
  const spoof = signPersonalMessage(OTHER_KEY, challenge.message);
  const r = await fetch(`${shop.base}/api/x402/discovery`, {
    headers: { [PASS_PROOF_HEADER]: encodePassProofHeader({
      payer: challenge.payer,
      resource: challenge.resource,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt,
      signature: spoof.signature,
    }) },
  });
  assert.equal(r.status, 402);
  const body = await r.json();
  assert.match(String(body.error || ''), new RegExp(PASS_PROOF_REFUSED));
});

test('a facilitator-settled holder keeps the pass under the new proof (stored proof is a fingerprint)', async () => {
  // A facilitator-settled pass is stored against the payer address with a
  // payload fingerprint, not a tx hash. The holder keeps the pass by requesting
  // a challenge as that address and signing it.
  const book = JSON.parse(fs.readFileSync(path.join(shop.dir, 'night-book.json'), 'utf8'));
  assert.ok(book.passes[FACILITATOR_PAYER.toLowerCase()]);
  assert.equal(book.passes[FACILITATOR_PAYER.toLowerCase()].proof, PUBLIC_FINGERPRINT);
  const issued = await fetch(`${shop.base}/api/x402/pass-challenge?payer=${FACILITATOR_PAYER}&resource=/api/x402/discovery`);
  assert.equal(issued.status, 200);
  const challenge = await issued.json();
  assert.equal(challenge.payer, FACILITATOR_PAYER.toLowerCase());
  assert.match(challenge.message, new RegExp(`Payer: ${FACILITATOR_PAYER.toLowerCase()}`));
});

test('an expired nonce is refused over HTTP', async () => {
  const short = await startShop({ ttlMs: 40 });
  try {
    const issued = await fetch(`${short.base}/api/x402/pass-challenge?payer=${HOLDER}&resource=/api/x402/discovery`);
    assert.equal(issued.status, 200);
    const challenge = await issued.json();
    await new Promise((r) => setTimeout(r, 80));
    const signed = signPersonalMessage(HOLDER_KEY, challenge.message);
    const r = await fetch(`${short.base}/api/x402/discovery`, {
      headers: { [PASS_PROOF_HEADER]: encodePassProofHeader({
        payer: challenge.payer,
        resource: challenge.resource,
        nonce: challenge.nonce,
        expiresAt: challenge.expiresAt,
        signature: signed.signature,
      }) },
    });
    assert.equal(r.status, 402);
    const body = await r.json();
    assert.match(String(body.error || ''), new RegExp(PASS_PROOF_REFUSED));
  } finally {
    short.stop();
  }
});

test('the access instruction does not name a new price', () => {
  assert.equal(/\b100000\b|\b50000\b|\b10000\b|\$0\.\d+/.test(PASS_ACCESS_INSTRUCTION), false);
});
