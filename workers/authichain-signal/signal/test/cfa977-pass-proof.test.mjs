// CFA-977 / F24-1, F24-2, F24-3: burn-on-failure, cheap pass check first,
// caps, rate limits, origin binding, and a 40-bad-proof load check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PASS_PROOF_HEADER,
  PASS_PROOF_REFUSED,
  PassChallengeStore,
  addressFromPrivateKey,
  allowedChallengeOrigins,
  encodePassProofHeader,
  personalSignDigest,
  recoverAddress,
  recoverStats,
  resetRecoverStats,
  resolveChallengeResource,
  resourcesMatch,
  signPersonalMessage,
} from '../src/pass-proof.mjs';

const SETTLED_TX = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
const FINGERPRINT = '0x1b68097614008dbe1602ce5aa778b41c245133e9443430a8c7a55799fb1b2ed5';
const HOLDER_KEY = '0x' + '00'.repeat(31) + '01';
const FACILITATOR_KEY = '0x' + '00'.repeat(31) + '03';
const HOLDER = addressFromPrivateKey(HOLDER_KEY);
const OTHER = addressFromPrivateKey('0x' + '00'.repeat(31) + '02');
const FACILITATOR_PAYER = addressFromPrivateKey(FACILITATOR_KEY);
const RECEIVER = '0x1111111111111111111111111111111111111111';
const STATE_LATENCY_LIMIT_MS = 150;

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

const unsignedFrom = (from) => Buffer.from(JSON.stringify({
  x402Version: 2,
  scheme: 'exact',
  payload: { authorization: { from } },
})).toString('base64');

function wellFormedBadSig() {
  const r = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const s = '0000000000000000000000000000000000000000000000000000000000000001';
  return '0x' + r + s + '1b';
}

async function startShop({ book, envExtra = {}, bindPublicBase = false } = {}) {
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
  const fac = await listen((req, res) => { res.statusCode = 500; res.end('{}'); });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-cfa977-'));
  const until = Date.now() + 3_600_000;
  const defaultBook = {
    passes: {
      [HOLDER]: { until, alphaCredits: 1, proof: SETTLED_TX },
      [FACILITATOR_PAYER.toLowerCase()]: { until, alphaCredits: 1, proof: FINGERPRINT },
    },
    paidTxs: [SETTLED_TX],
    paidProofs: [SETTLED_TX, FINGERPRINT],
  };
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify(book || defaultBook));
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
    PASS_ISSUE_LIMIT_PER_PAYER: '100',
    PASS_ISSUE_LIMIT_PER_IP: '200',
    PASS_ISSUE_LIMIT_GLOBAL: '400',
    PASS_VERIFY_LIMIT_PER_PAYER: '100',
    PASS_VERIFY_LIMIT_PER_IP: '200',
    PASS_CHALLENGE_MAX: '256',
    PASS_CHALLENGE_MAX_PER_PAYER: '20',
    ...envExtra,
  };
  const base = `http://127.0.0.1:${port}`;
  if (bindPublicBase) env.PUBLIC_BASE_URL = base;
  const child = spawn(process.execPath, [path.resolve('src/server.mjs')], { cwd: dir, env, stdio: 'ignore' });
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(`${base}/api/state`); if (r.ok) {
      return {
        base, port, dir, child, rpc, fac,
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

async function issueChallenge(base, { payer, resource = '/api/x402/discovery', ip } = {}) {
  const headers = {};
  if (ip) headers['CF-Connecting-IP'] = ip;
  const r = await fetch(`${base}/api/x402/pass-challenge?payer=${payer}&resource=${encodeURIComponent(resource)}`, { headers });
  const body = await r.json();
  return { status: r.status, body };
}

function proofHeader(challenge, signature) {
  return encodePassProofHeader({
    payer: challenge.payer,
    resource: challenge.resource,
    nonce: challenge.nonce,
    expiresAt: challenge.expiresAt,
    signature,
  });
}

test('a failed proof burns the nonce, and a second attempt with the same nonce is refused', () => {
  const store = new PassChallengeStore({ ttlMs: 60_000 });
  const resource = 'http://127.0.0.1:9/api/x402/discovery';
  const issued = store.issue({ payer: HOLDER, resource, hasPass: true, ip: 't' });
  const first = store.verify({
    payer: HOLDER, resource, nonce: issued.nonce, expiresAt: issued.expiresAt,
    signature: wellFormedBadSig(), passActive: true, ip: 't',
  });
  assert.equal(first.ok, false);
  assert.equal(first.reason, PASS_PROOF_REFUSED);
  assert.equal(store.peek(issued.nonce).used, true);
  const good = signPersonalMessage(HOLDER_KEY, issued.message);
  const second = store.verify({
    payer: HOLDER, resource, nonce: issued.nonce, expiresAt: issued.expiresAt,
    signature: good.signature, passActive: true, ip: 't',
  });
  assert.equal(second.ok, false);
  assert.match(second.reason, /pass proof was refused/);
});

test('a payer with no pass is refused without calling recovery', () => {
  const store = new PassChallengeStore({ ttlMs: 60_000 });
  const resource = 'http://127.0.0.1:9/api/x402/discovery';
  const issued = store.issue({ payer: HOLDER, resource, hasPass: true, ip: 't' });
  const signed = signPersonalMessage(HOLDER_KEY, issued.message);
  resetRecoverStats();
  const noIssue = store.issue({ payer: OTHER, resource, hasPass: false, ip: 't' });
  assert.equal(noIssue.ok, false);
  assert.match(noIssue.reason, /pass proof was refused|no active pass/);
  assert.equal(recoverStats.calls, 0);
  const verified = store.verify({
    payer: HOLDER, resource, nonce: issued.nonce, expiresAt: issued.expiresAt,
    signature: signed.signature, passActive: false, ip: 't',
  });
  assert.equal(verified.ok, false);
  assert.match(verified.reason, /pass proof was refused|no active pass/);
  assert.equal(recoverStats.calls, 0);
  assert.equal(store.peek(issued.nonce).used, true);
});

test('challenge issuance is rate-limited per payer+IP and globally, not per payer alone', () => {
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 50, maxPerPayer: 20,
    issueLimitPerPayer: 2, issueLimitPerIp: 100, issueLimitGlobal: 10, windowMs: 60_000,
  });
  const resource = 'http://127.0.0.1:9/api/x402/discovery';
  const a = store.issue({ payer: HOLDER, resource, hasPass: true, ip: '1.1.1.1' });
  const b = store.issue({ payer: HOLDER, resource, hasPass: true, ip: '1.1.1.1' });
  const c = store.issue({ payer: HOLDER, resource, hasPass: true, ip: '1.1.1.1' });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(c.ok, false);
  assert.equal(c.status, 429);
  assert.match(c.reason, /rate limited/);
  // Same holder, different IP, is not locked out by the attacker's issue limit.
  const otherIp = store.issue({ payer: HOLDER, resource, hasPass: true, ip: '2.2.2.2' });
  assert.equal(otherIp.ok, true, otherIp.reason);
  const global = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 50, maxPerPayer: 20,
    issueLimitPerPayer: 100, issueLimitPerIp: 100, issueLimitGlobal: 2, windowMs: 60_000,
  });
  assert.equal(global.issue({ payer: HOLDER, resource, hasPass: true, ip: '1.1.1.1' }).ok, true);
  assert.equal(global.issue({ payer: OTHER, resource, hasPass: true, ip: '2.2.2.2' }).ok, true);
  const capped = global.issue({ payer: OTHER, resource, hasPass: true, ip: '3.3.3.3' });
  assert.equal(capped.ok, false);
  assert.equal(capped.status, 429);
  assert.match(capped.reason, /rate limited/);
});

test('the challenge store evicts the oldest unused challenge per payer+IP and never grows past its caps, with TTL eviction', () => {
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 3, maxPerPayer: 2,
    issueLimitPerPayer: 100, issueLimitPerIp: 100, issueLimitGlobal: 0,
  });
  const resource = 'http://127.0.0.1:9/api/x402/discovery';
  const a = store.issue({ payer: HOLDER, resource, hasPass: true, ip: 't' });
  const b = store.issue({ payer: HOLDER, resource, hasPass: true, ip: 't' });
  const c = store.issue({ payer: HOLDER, resource, hasPass: true, ip: 't' });
  assert.equal(a.ok && b.ok && c.ok, true, c.reason);
  // Oldest unused for (HOLDER, t) was evicted; store did not grow past per-key or global caps.
  assert.equal(store.peek(a.nonce), null);
  assert.ok(store.peek(b.nonce));
  assert.ok(store.peek(c.nonce));
  assert.equal(store.size, 2);
  assert.ok(store.size <= 3);
  assert.equal(store.outstandingFor(HOLDER, Date.now(), 't'), 2);
  const d = store.issue({ payer: OTHER, resource, hasPass: true, ip: 't' });
  assert.equal(d.ok, true);
  assert.equal(store.size, 3);
  const e = store.issue({ payer: OTHER, resource, hasPass: true, ip: 't' });
  // CFA-991 P2-I: every row here is the newest of its pair in a lean /48 (<=4 live rows), so all
  // are protected. The full store refuses this requester (429) instead of evicting a live row.
  assert.equal(e.ok, false);
  assert.equal(e.status, 429);
  assert.match(e.reason, /full/);
  assert.ok(store.peek(b.nonce));
  assert.ok(store.peek(c.nonce));
  assert.ok(store.peek(d.nonce));
  assert.equal(store.size, 3);
  // Per-requester, not a global lockout: once a row is burned it is evictable and a new issue works.
  store.verify({ payer: OTHER, resource, nonce: d.nonce, expiresAt: d.expiresAt, signature: wellFormedBadSig(), passActive: true, ip: 't' });
  const otherIp = store.issue({ payer: HOLDER, resource, hasPass: true, ip: 'u' });
  assert.equal(otherIp.ok, true, otherIp.reason);
  assert.equal(store.size, 3);
  const expired = new PassChallengeStore({
    ttlMs: 10, maxSize: 2, maxPerPayer: 2,
    issueLimitPerPayer: 100, issueLimitPerIp: 100, issueLimitGlobal: 0,
  });
  expired.issue({ payer: HOLDER, resource, hasPass: true, ip: 't', now: Date.now() - 1_000, ttlMs: 10 });
  expired.issue({ payer: OTHER, resource, hasPass: true, ip: 't', now: Date.now() - 1_000, ttlMs: 10 });
  const fresh = expired.issue({ payer: HOLDER, resource, hasPass: true, ip: 't' });
  assert.equal(fresh.ok, true);
  assert.equal(expired.size, 1);
});

test('resourcesMatch and resolveChallengeResource refuse a foreign origin', () => {
  const allowed = allowedChallengeOrigins({ publicUrl: 'http://127.0.0.1:9', allowLoopback: false });
  assert.equal(resourcesMatch('https://evil.example/api/x402/discovery', 'http://127.0.0.1:9/api/x402/discovery'), false);
  assert.equal(resolveChallengeResource('https://evil.example/api/x402/discovery', 'http://127.0.0.1:9', allowed), '');
  assert.equal(resolveChallengeResource('/api/x402/discovery', 'http://127.0.0.1:9', allowed), 'http://127.0.0.1:9/api/x402/discovery');
});

test('a signed https://evil.example challenge is refused on the real shop path', () => {
  const store = new PassChallengeStore({ ttlMs: 60_000 });
  const evil = 'https://evil.example/api/x402/discovery';
  const real = 'http://127.0.0.1:9/api/x402/discovery';
  const issued = store.issue({ payer: HOLDER, resource: evil, hasPass: true, ip: 't' });
  assert.equal(issued.ok, true, issued.reason);
  const signed = signPersonalMessage(HOLDER_KEY, issued.message);
  const allowed = allowedChallengeOrigins({ publicUrl: real, allowLoopback: false });
  const v = store.verify({
    payer: HOLDER, resource: evil, nonce: issued.nonce, expiresAt: issued.expiresAt,
    signature: signed.signature, passActive: true, ip: 't', allowedOrigins: allowed,
  });
  assert.equal(v.ok, false);
  assert.match(v.reason, /origin|shop|pass proof was refused/);
  assert.equal(resourcesMatch(evil, real), false);
  const refused = store.issue({ payer: HOLDER, resource: evil, hasPass: true, ip: 't', allowedOrigins: allowed });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /origin|shop|pass proof was refused/);
});

test('in-process recovery is far faster than the 133-149 ms affine path', () => {
  const { signature } = signPersonalMessage(HOLDER_KEY, 'speed');
  const digest = personalSignDigest('speed');
  const times = [];
  for (let i = 0; i < 5; i += 1) {
    const t = performance.now();
    recoverAddress(digest, signature);
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const median = times[2];
  assert.ok(median < 20, `median recover ${median} ms should be well under the old 133-149 ms`);
});

let shop;

test.before(async () => {
  shop = await startShop();
});

test.after(() => {
  shop?.stop();
});

test('HTTP: a challenge for a payer with no pass looks like a real issue but cannot be redeemed', { timeout: 30_000 }, async () => {
  const { status, body } = await issueChallenge(shop.base, { payer: OTHER });
  assert.equal(status, 200);
  assert.equal(body.payer, OTHER);
  assert.ok(body.nonce && body.message && body.expiresAt);
  const signed = signPersonalMessage('0x' + '00'.repeat(31) + '02', body.message);
  const r = await fetch(`${shop.base}/api/x402/discovery`, {
    headers: { [PASS_PROOF_HEADER]: proofHeader(body, signed.signature) },
  });
  assert.notEqual(r.status, 200);
  const denied = await r.json();
  assert.match(String(denied.error || ''), new RegExp(PASS_PROOF_REFUSED));
});

test('HTTP: issuance is rate-limited', { timeout: 30_000 }, async () => {
  const tight = await startShop({ envExtra: { PASS_ISSUE_LIMIT_PER_PAYER: '2', PASS_ISSUE_LIMIT_GLOBAL: '2', PASS_RATE_WINDOW_MS: '60000' } });
  try {
    const a = await issueChallenge(tight.base, { payer: HOLDER });
    const b = await issueChallenge(tight.base, { payer: HOLDER });
    const c = await issueChallenge(tight.base, { payer: HOLDER });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(c.status, 429);
    assert.match(String(c.body.error || ''), /rate limited|too many|full/);
  } finally {
    tight.stop();
  }
});

test('HTTP: a https://evil.example challenge is refused at issue and cannot be used on the real path', { timeout: 30_000 }, async () => {
  const bound = await startShop({ bindPublicBase: true });
  try {
    const evil = await issueChallenge(bound.base, { payer: HOLDER, resource: 'https://evil.example/api/x402/discovery' });
    assert.notEqual(evil.status, 200);
    assert.ok(evil.status === 400 || evil.status === 429);
    assert.match(String(evil.body.error || ''), /origin|resource|shop/);
    assert.notEqual(evil.body.resource, 'https://evil.example/api/x402/discovery');
    const issued = await issueChallenge(bound.base, { payer: HOLDER, resource: '/api/x402/discovery' });
    assert.equal(issued.status, 200);
    assert.equal(issued.body.resource, `${bound.base}/api/x402/discovery`);
    const spoofMsg = issued.body.message.replaceAll(issued.body.resource, 'https://evil.example/api/x402/discovery');
    const spoof = signPersonalMessage(HOLDER_KEY, spoofMsg);
    const r = await fetch(`${bound.base}/api/x402/discovery`, {
      headers: { [PASS_PROOF_HEADER]: proofHeader({ ...issued.body, resource: 'https://evil.example/api/x402/discovery' }, spoof.signature) },
    });
    assert.notEqual(r.status, 200);
    const body = await r.json();
    assert.notEqual(body.sku, 'pass');
  } finally {
    bound.stop();
  }
});

test('HTTP: a failed proof burns the nonce (a later genuine signature on it is refused)', { timeout: 30_000 }, async () => {
  const issued = await issueChallenge(shop.base, { payer: HOLDER });
  assert.equal(issued.status, 200);
  const bad = await fetch(`${shop.base}/api/x402/discovery`, {
    headers: { [PASS_PROOF_HEADER]: proofHeader(issued.body, wellFormedBadSig()) },
  });
  assert.equal(bad.status, 402);
  const good = signPersonalMessage(HOLDER_KEY, issued.body.message);
  const again = await fetch(`${shop.base}/api/x402/discovery`, {
    headers: { [PASS_PROOF_HEADER]: proofHeader(issued.body, good.signature) },
  });
  assert.equal(again.status, 402);
  const againBody = await again.json();
  assert.match(String(againBody.error || ''), /pass proof was refused/);
});

test('facilitator-settled pass (proof is a payload fingerprint): the public hash is not a bearer token, unsigned from is refused, and a stored holder with a test key still signs in', async () => {
  // Facilitator-settled pass: row.proof is a payload fingerprint, and a
  // previously settled tx hash is in paidTxs. Replay of that hash must not be
  // 200 (409 already-used). The holder still signs in with a challenge.
  const replay = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'X-Payment-Tx': SETTLED_TX } });
  assert.notEqual(replay.status, 200);
  assert.ok(replay.status === 409 || replay.status === 402, `got ${replay.status}`);
  if (replay.status === 409) {
    const body = await replay.json();
    assert.equal(body.error, 'payment_proof_already_used');
  }
  const unsigned = await fetch(`${shop.base}/api/x402/discovery`, { headers: { 'PAYMENT-SIGNATURE': unsignedFrom(FACILITATOR_PAYER) } });
  assert.notEqual(unsigned.status, 200);
  assert.ok(unsigned.status === 402 || unsigned.status === 409);
  const issued = await issueChallenge(shop.base, { payer: HOLDER });
  assert.equal(issued.status, 200);
  const good = signPersonalMessage(HOLDER_KEY, issued.body.message);
  const ok = await fetch(`${shop.base}/api/x402/discovery`, {
    headers: { [PASS_PROOF_HEADER]: proofHeader(issued.body, good.signature) },
  });
  assert.equal(ok.status, 200);
  const served = await ok.json();
  assert.equal(served.sku, 'pass');
  assert.equal(String(served.payer).toLowerCase(), HOLDER);
});

test('HTTP load: 40 bad proofs on one challenge do not push /api/state past the threshold', { timeout: 30_000 }, async () => {
  const idleStart = performance.now();
  const idle = await fetch(`${shop.base}/api/state`);
  assert.equal(idle.ok, true);
  await idle.arrayBuffer();
  const healthMsIdle = Math.round(performance.now() - idleStart);

  const issued = await issueChallenge(shop.base, { payer: HOLDER, resource: '/api/x402/signal' });
  assert.equal(issued.status, 200);
  const header = () => proofHeader(issued.body, wellFormedBadSig());
  const oneStart = performance.now();
  const one = await fetch(`${shop.base}/api/x402/signal`, { headers: { [PASS_PROOF_HEADER]: header() } });
  await one.arrayBuffer();
  const oneBadProofMs = Math.round(performance.now() - oneStart);
  assert.notEqual(one.status, 200);

  // A fresh challenge so the 40-proof burst still has one recoverable first request
  const burst = await issueChallenge(shop.base, { payer: HOLDER, resource: '/api/x402/signal' });
  assert.equal(burst.status, 200);
  const t0 = performance.now();
  const attackers = Promise.all(Array.from({ length: 40 }, async () => {
    const r = await fetch(`${shop.base}/api/x402/signal`, { headers: { [PASS_PROOF_HEADER]: proofHeader(burst.body, wellFormedBadSig()) } });
    await r.arrayBuffer();
    return r.status;
  }));
  await new Promise((r) => setTimeout(r, 50));
  const midStart = performance.now();
  const mid = await fetch(`${shop.base}/api/state`);
  assert.equal(mid.ok, true);
  await mid.arrayBuffer();
  const healthMsDuring = Math.round(performance.now() - midStart);
  const statuses = await attackers;
  const attack40TotalMs = Math.round(performance.now() - t0);
  assert.ok(statuses.every((s) => s === 402 || s === 429), `unexpected statuses ${JSON.stringify(statuses)}`);
  assert.ok(healthMsDuring <= STATE_LATENCY_LIMIT_MS, `/api/state during 40 bad proofs was ${healthMsDuring} ms (limit ${STATE_LATENCY_LIMIT_MS}); idle=${healthMsIdle} oneBad=${oneBadProofMs} attack40=${attack40TotalMs}`);
  // eslint-style report for the brief
  console.log(JSON.stringify({
    after: { healthMsIdle, oneBadProofMs, healthMsDuring_40_bad_proofs: healthMsDuring, attack40TotalMs, limit: STATE_LATENCY_LIMIT_MS },
    before_auditor: { healthMs_idle: 3, oneBadProofMs: 158, healthMs_during_attack_40: 1183, attack40_total_ms: 5579 },
    before_research: { recoverMedianMs: 149, oneBadProofMs: 161, healthMs_during_attack_40: 1394 },
  }));
});

test('in-tree recovery matches every committed ethers vector and rejects every must-reject vector', () => {
  const fixturePath = path.resolve('test/fixtures/secp256k1-eip191-vectors.json');
  const vectors = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  assert.equal(vectors.valid.length, 96);
  assert.equal(vectors.reject.length, 42);
  let validOk = 0;
  for (const row of vectors.valid) {
    const got = recoverAddress(personalSignDigest(row.message), row.signature);
    assert.equal(got, String(row.address).toLowerCase(), `valid vector failed for ${row.address}`);
    validOk += 1;
  }
  let rejectOk = 0;
  for (const row of vectors.reject) {
    const got = recoverAddress(personalSignDigest(row.message), row.signature);
    assert.equal(got, '', `must-reject "${row.why}" recovered ${got}`);
    rejectOk += 1;
  }
  assert.equal(validOk, 96);
  assert.equal(rejectOk, 42);
});

test('HTTP: an attacker IP filling challenges for a holder does not lock the holder out on a second IP', { timeout: 30_000 }, async () => {
  const isolated = await startShop();
  try {
    const attacker = '203.0.113.10';
    const holderIp = '198.51.100.20';
    const fromAttacker = [];
    for (let i = 0; i < 5; i += 1) {
      const issued = await issueChallenge(isolated.base, { payer: HOLDER, resource: '/api/x402/discovery', ip: attacker });
      assert.equal(issued.status, 200, JSON.stringify(issued.body));
      fromAttacker.push(issued.body);
    }
    const held = await issueChallenge(isolated.base, { payer: HOLDER, resource: '/api/x402/discovery', ip: holderIp });
    assert.equal(held.status, 200, JSON.stringify(held.body));
    const good = signPersonalMessage(HOLDER_KEY, held.body.message);
    const redeemed = await fetch(`${isolated.base}/api/x402/discovery`, {
      headers: {
        [PASS_PROOF_HEADER]: proofHeader(held.body, good.signature),
        'CF-Connecting-IP': holderIp,
      },
    });
    assert.equal(redeemed.status, 200);
    const served = await redeemed.json();
    assert.equal(served.sku, 'pass');
    assert.equal(String(served.payer).toLowerCase(), HOLDER);
  } finally {
    isolated.stop();
  }
});

test('SlidingWindowLimiter.prune removes stale keys and does not keep empty lists', () => {
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 10, maxPerPayer: 3,
    issueLimitPerPayer: 8, issueLimitPerIp: 8, issueLimitGlobal: 8, windowMs: 50,
  });
  const resource = 'http://127.0.0.1:9/api/x402/discovery';
  const now = Date.now();
  store.issue({ payer: HOLDER, resource, hasPass: true, ip: '1.1.1.1', now });
  assert.ok(store.issueByIp.hits.size >= 1);
  store.gc(now + 200);
  assert.equal(store.issueByIp.hits.size, 0);
  assert.equal(store.issueGlobal.hits.size, 0);
  assert.equal(store.issueByPayer.hits.size, 0);
});

function syntheticPayer(n) {
  return '0x' + Number(n).toString(16).padStart(40, '0');
}

const PRODUCTION_ISSUE_ENV = {
  PASS_ISSUE_LIMIT_PER_PAYER: '8',
  PASS_ISSUE_LIMIT_PER_IP: '30',
  PASS_ISSUE_LIMIT_GLOBAL: '0',
  PASS_VERIFY_LIMIT_PER_PAYER: '16',
  PASS_VERIFY_LIMIT_PER_IP: '30',
  PASS_CHALLENGE_MAX: '256',
  PASS_CHALLENGE_MAX_PER_PAYER: '3',
};

test('a lookalike nonce and a real nonce with a bad signature are refused with the same text', async () => {
  const lookalike = await issueChallenge(shop.base, { payer: OTHER });
  assert.equal(lookalike.status, 200);
  const badLookalike = signPersonalMessage('0x' + '00'.repeat(31) + '02', lookalike.body.message);
  const a = await fetch(`${shop.base}/api/x402/discovery`, {
    headers: { [PASS_PROOF_HEADER]: proofHeader(lookalike.body, badLookalike.signature) },
  });
  const aBody = await a.json();
  const issued = await issueChallenge(shop.base, { payer: HOLDER });
  assert.equal(issued.status, 200);
  const b = await fetch(`${shop.base}/api/x402/discovery`, {
    headers: { [PASS_PROOF_HEADER]: proofHeader(issued.body, wellFormedBadSig()) },
  });
  const bBody = await b.json();
  assert.equal(a.status, b.status);
  assert.notEqual(a.status, 200);
  assert.equal(String(aBody.error || ''), String(bBody.error || ''));
  assert.match(String(aBody.error || ''), new RegExp(PASS_PROOF_REFUSED));
});

test('HTTP drain: 60 non-holder issues from 2 IPs do not lock a holder on a fresh IP', { timeout: 30_000 }, async () => {
  const isolated = await startShop({ envExtra: PRODUCTION_ISSUE_ENV });
  try {
    const t0 = performance.now();
    const ips = ['203.0.113.1', '203.0.113.2'];
    const statuses = [];
    for (let i = 0; i < 60; i += 1) {
      const issued = await issueChallenge(isolated.base, {
        payer: syntheticPayer(1000 + i),
        resource: '/api/x402/discovery',
        ip: ips[i % 2],
      });
      statuses.push(issued.status);
    }
    const drainMs = Math.round(performance.now() - t0);
    const holderIp = '198.51.100.20';
    const t1 = performance.now();
    const held = await issueChallenge(isolated.base, { payer: HOLDER, resource: '/api/x402/discovery', ip: holderIp });
    const issueMs = Math.round(performance.now() - t1);
    assert.equal(held.status, 200, JSON.stringify(held.body));
    const good = signPersonalMessage(HOLDER_KEY, held.body.message);
    const redeemed = await fetch(`${isolated.base}/api/x402/discovery`, {
      headers: { [PASS_PROOF_HEADER]: proofHeader(held.body, good.signature), 'CF-Connecting-IP': holderIp },
    });
    assert.equal(redeemed.status, 200);
    const served = await redeemed.json();
    assert.equal(served.sku, 'pass');
    console.log(JSON.stringify({
      drain: 'non-holder-2-ips',
      requests: 60,
      statuses: { 200: statuses.filter((s) => s === 200).length, other: statuses.filter((s) => s !== 200) },
      drainMs, holderIssueMs: issueMs, holderIssueStatus: held.status, redeemStatus: redeemed.status,
    }));
  } finally {
    isolated.stop();
  }
});

test('HTTP drain: 64 issues naming one holder from 8 rotating IPs do not lock the holder on a fresh IP', { timeout: 30_000 }, async () => {
  const isolated = await startShop({ envExtra: PRODUCTION_ISSUE_ENV });
  try {
    const t0 = performance.now();
    const ips = Array.from({ length: 8 }, (_, i) => `198.51.100.${10 + i}`);
    const statuses = [];
    for (let i = 0; i < 64; i += 1) {
      const issued = await issueChallenge(isolated.base, {
        payer: HOLDER,
        resource: '/api/x402/discovery',
        ip: ips[i % 8],
      });
      statuses.push(issued.status);
    }
    const drainMs = Math.round(performance.now() - t0);
    const holderIp = '198.51.100.99';
    const t1 = performance.now();
    const held = await issueChallenge(isolated.base, { payer: HOLDER, resource: '/api/x402/discovery', ip: holderIp });
    const issueMs = Math.round(performance.now() - t1);
    assert.equal(held.status, 200, JSON.stringify(held.body));
    const good = signPersonalMessage(HOLDER_KEY, held.body.message);
    const redeemed = await fetch(`${isolated.base}/api/x402/discovery`, {
      headers: { [PASS_PROOF_HEADER]: proofHeader(held.body, good.signature), 'CF-Connecting-IP': holderIp },
    });
    assert.equal(redeemed.status, 200);
    const served = await redeemed.json();
    assert.equal(served.sku, 'pass');
    console.log(JSON.stringify({
      drain: 'holder-8-ips',
      requests: 64,
      statuses: { 200: statuses.filter((s) => s === 200).length, other: statuses.filter((s) => s !== 200) },
      drainMs, holderIssueMs: issueMs, holderIssueStatus: held.status, redeemStatus: redeemed.status,
    }));
  } finally {
    isolated.stop();
  }
});

test('HTTP: a full store evicts the oldest unused row and a holder on a fresh IP still gets in', { timeout: 30_000 }, async () => {
  const isolated = await startShop({
    envExtra: {
      ...PRODUCTION_ISSUE_ENV,
      PASS_CHALLENGE_MAX: '8',
      PASS_ISSUE_LIMIT_PER_PAYER: '100',
      PASS_ISSUE_LIMIT_PER_IP: '100',
    },
  });
  try {
    // Fill the 8-row store with unused challenges from several IPs (3 per IP).
    const fillIps = ['203.0.113.10', '203.0.113.11', '203.0.113.12'];
    const first = await issueChallenge(isolated.base, { payer: HOLDER, ip: fillIps[0] });
    assert.equal(first.status, 200);
    const firstNonce = first.body.nonce;
    for (let i = 1; i < 8; i += 1) {
      const issued = await issueChallenge(isolated.base, { payer: HOLDER, ip: fillIps[Math.floor(i / 3)] });
      assert.equal(issued.status, 200, JSON.stringify(issued.body));
    }
    const holderIp = '198.51.100.40';
    const held = await issueChallenge(isolated.base, { payer: HOLDER, ip: holderIp });
    assert.equal(held.status, 200, JSON.stringify(held.body));
    // The globally oldest unused row (the first fill) must have been evicted.
    const stale = await fetch(`${isolated.base}/api/x402/discovery`, {
      headers: {
        [PASS_PROOF_HEADER]: proofHeader(first.body, signPersonalMessage(HOLDER_KEY, first.body.message).signature),
        'CF-Connecting-IP': fillIps[0],
      },
    });
    assert.notEqual(stale.status, 200);
    const staleBody = await stale.json();
    assert.match(String(staleBody.error || ''), new RegExp(PASS_PROOF_REFUSED));
    const good = signPersonalMessage(HOLDER_KEY, held.body.message);
    const redeemed = await fetch(`${isolated.base}/api/x402/discovery`, {
      headers: { [PASS_PROOF_HEADER]: proofHeader(held.body, good.signature), 'CF-Connecting-IP': holderIp },
    });
    assert.equal(redeemed.status, 200);
    const served = await redeemed.json();
    assert.equal(served.sku, 'pass');
    void firstNonce;
  } finally {
    isolated.stop();
  }
});
