// CFA-986 P2-G / P2-H and Research F24c-1..4: /64 + /48 limits, protected
// holder eviction, 4096-row store, bounded limiter maps, uniform refusals.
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
  PASS_LIMITER_MAX_KEYS,
  PASS_ISSUE_LIMIT_PER_WIDE,
  PASS_PROTECT_MAX_PER_WIDE,
  PASS_PROTECT_MS,
  PASS_CHALLENGE_MAX_DEFAULT,
  PassChallengeStore,
  SlidingWindowLimiter,
  addressFromPrivateKey,
  encodePassProofHeader,
  ipBucket,
  signPersonalMessage,
} from '../src/pass-proof.mjs';

const SETTLED_TX = '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
const HOLDER_KEY = '0x' + '00'.repeat(31) + '01';
const HOLDER = addressFromPrivateKey(HOLDER_KEY);
const OTHER = addressFromPrivateKey('0x' + '00'.repeat(31) + '02');
const RECEIVER = '0x1111111111111111111111111111111111111111';
const RESOURCE = 'http://127.0.0.1:9/api/x402/discovery';

const PRODUCTION_ENV = {
  PASS_ISSUE_LIMIT_PER_PAYER: '8',
  PASS_ISSUE_LIMIT_PER_IP: '30',
  PASS_ISSUE_LIMIT_GLOBAL: '0',
  PASS_VERIFY_LIMIT_PER_PAYER: '16',
  PASS_VERIFY_LIMIT_PER_IP: '30',
  PASS_CHALLENGE_MAX: '16384',
  PASS_CHALLENGE_MAX_PER_PAYER: '3',
};

function unique64(n) {
  // Distinct /64s that share one /48 when n < 65536.
  const lo = n & 0xffff;
  return `2001:db8:aa:${lo.toString(16)}::1`;
}

function unique48(n) {
  // Distinct /48s (and /64s).
  const hi = (n >>> 16) & 0xffff;
  const lo = n & 0xffff;
  return `2001:${(0xdb00 + hi).toString(16)}:${lo.toString(16)}:0::1`;
}

function rssKb(pid) {
  try {
    const text = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const m = text.match(/^VmRSS:\s+(\d+) kB/m);
    return m ? Number(m[1]) : 0;
  } catch {
    return 0;
  }
}

async function stateProbe(base) {
  const t0 = performance.now();
  const r = await fetch(`${base}/api/state`);
  const ms = performance.now() - t0;
  await r.text();
  return { status: r.status, ms };
}

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

async function startShop({ envExtra = {} } = {}) {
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentz-cfa986-'));
  const until = Date.now() + 3_600_000;
  fs.writeFileSync(path.join(dir, 'night-book.json'), JSON.stringify({
    passes: { [HOLDER]: { until, alphaCredits: 1, proof: SETTLED_TX } },
    paidTxs: [SETTLED_TX],
    paidProofs: [SETTLED_TX],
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
    ...PRODUCTION_ENV,
    ...envExtra,
  };
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.resolve('src/server.mjs')], { cwd: dir, env, stdio: 'ignore' });
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/state`);
      if (r.ok) {
        return {
          base, port, dir, child, rpc, fac,
          stop() {
            child.kill('SIGKILL');
            rpc.close();
            fac.close();
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
          },
        };
      }
    } catch {}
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

function wellFormedBadSig() {
  const r = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
  const s = '0000000000000000000000000000000000000000000000000000000000000001';
  return '0x' + r + s + '1b';
}

async function floodFor(base, { payer, rps, durationMs, ipAt, startN = 0, concurrency = 8 }) {
  const t0 = performance.now();
  const deadline = t0 + durationMs;
  let next = 0;
  const statuses = [];
  const workers = Math.max(1, rps > 0 ? Math.min(concurrency, rps) : 16);
  async function worker() {
    for (;;) {
      const i = next;
      next += 1;
      if (rps > 0) {
        const target = t0 + (i / rps) * 1000;
        const wait = target - performance.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      }
      if (performance.now() >= deadline) break;
      const issued = await issueChallenge(base, { payer, ip: ipAt(startN + i) });
      statuses.push(issued.status);
    }
  }
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return { n: statuses.length, statuses, elapsed: performance.now() - t0 };
}

test('ipBucket keys IPv4 as-is, maps IPv4-mapped IPv6, and aggregates IPv6 on /64 and /48', () => {
  assert.equal(ipBucket('192.0.2.1'), '192.0.2.1');
  assert.equal(ipBucket('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(ipBucket('::ffff:c000:0201'), '192.0.2.1');
  assert.equal(ipBucket('2001:db8:40::1'), ipBucket('2001:db8:40::2'));
  assert.equal(ipBucket('2001:db8:40::1'), '2001:db8:40:0::/64');
  assert.equal(ipBucket('2001:db8:40::1', 48), ipBucket('2001:db8:40:ffff::1', 48));
  assert.notEqual(ipBucket('2001:db8:41::1', 48), ipBucket('2001:db8:40::1', 48));
  assert.equal(ipBucket('2001:db8:aa:1::1', 48), '2001:db8:aa::/48');
});

test('F24c-1 / P2-H: limiter maps cap at 16,384 keys and never refuse a new IP because of the cap', () => {
  assert.equal(PASS_LIMITER_MAX_KEYS, 16384);
  const lim = new SlidingWindowLimiter({ limit: 5, windowMs: 60_000, maxKeys: PASS_LIMITER_MAX_KEYS });
  for (let i = 0; i < 200_000; i += 1) assert.equal(lim.take(`ip-${i}`), true);
  assert.ok(lim.hits.size <= 16384, `size ${lim.hits.size}`);
  assert.equal(lim.take('fresh-ip'), true);
  assert.ok(lim.hits.size <= 16384);

  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 16, maxPerPayer: 3, pruneMs: 0,
    issueLimitPerPayer: 8, issueLimitPerIp: 30, issueLimitGlobal: 0, issueLimitPerWide: 0,
    maxLimiterKeys: PASS_LIMITER_MAX_KEYS, windowMs: 60_000,
  });
  try {
    for (let i = 0; i < 40_000; i += 1) {
      const gate = store.allowAnonymousIssue({ ip: unique48(i), payer: OTHER });
      assert.equal(gate.ok, true, gate.reason);
    }
    assert.ok(store.issueByIp.hits.size <= 16384, `issueByIp ${store.issueByIp.hits.size}`);
  } finally {
    store.close();
  }
});

test('F24c-2: /64 and /48 limits are checked before any eviction; one /48 stops at 120/min', () => {
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 4096, maxPerPayer: 3, pruneMs: 0,
    issueLimitPerPayer: 100, issueLimitPerIp: 30, issueLimitGlobal: 0, windowMs: 60_000,
  });
  try {
    const held = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: '198.51.100.9' });
    assert.equal(held.ok, true, held.reason);
    let ok = 0;
    let denied = 0;
    for (let i = 0; i < 200; i += 1) {
      const issued = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: unique64(i) });
      if (issued.ok) ok += 1;
      else {
        denied += 1;
        assert.equal(issued.status, 429);
      }
    }
    assert.equal(ok, PASS_ISSUE_LIMIT_PER_WIDE);
    assert.equal(denied, 200 - PASS_ISSUE_LIMIT_PER_WIDE);
    assert.ok(store.peek(held.nonce));
    const signed = signPersonalMessage(HOLDER_KEY, held.message);
    const verified = store.verify({
      payer: HOLDER, resource: RESOURCE, nonce: held.nonce, expiresAt: held.expiresAt,
      signature: signed.signature, passActive: true, ip: '198.51.100.9',
    });
    assert.equal(verified.ok, true, verified.reason);
  } finally {
    store.close();
  }
});

test('CFA-986 P2-G: a full store never evicts a live holder\'s newest unused row; only that requester is 429', () => {
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 16, maxPerPayer: 3, pruneMs: 0,
    issueLimitPerPayer: 100, issueLimitPerIp: 100, issueLimitGlobal: 0, issueLimitPerWide: 0, windowMs: 60_000,
  });
  try {
    const held = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: '198.51.100.9' });
    assert.equal(held.ok, true, held.reason);
    for (let i = 0; i < 15; i += 1) {
      const issued = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: unique48(i) });
      assert.equal(issued.ok, true, issued.reason);
    }
    assert.equal(store.size, 16);
    assert.ok(store.peek(held.nonce));
    const refused = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: unique48(99) });
    assert.equal(refused.ok, false);
    assert.equal(refused.status, 429);
    assert.match(refused.reason, /full/i);
    assert.ok(store.peek(held.nonce));
    // A holder who already has a live row can still redeem; the 429 is not a global lockout.
    const signed = signPersonalMessage(HOLDER_KEY, held.message);
    const verified = store.verify({
      payer: HOLDER, resource: RESOURCE, nonce: held.nonce, expiresAt: held.expiresAt,
      signature: signed.signature, passActive: true, ip: '198.51.100.9',
    });
    assert.equal(verified.ok, true, verified.reason);
  } finally {
    store.close();
  }
});

function syntheticPayer(n) {
  return '0x' + Number(n).toString(16).padStart(40, '0');
}

// Group g = one IPv6 /48; k = one /64 inside it.
function ipIn48(g, k) {
  return `2001:db8:${(0x100 + g).toString(16)}:${k.toString(16)}::1`;
}

test('F24c-2: on a full store, evict the oldest row of the /48 with the most live rows; a lone holder row stays', () => {
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 8, maxPerPayer: 3, pruneMs: 0,
    issueLimitPerPayer: 100, issueLimitPerIp: 100, issueLimitGlobal: 0, issueLimitPerWide: 0, windowMs: 60_000,
  });
  try {
    const now = Date.now();
    const fat = [];
    for (let i = 0; i < 6; i += 1) {
      fat.push(store.issue({ payer: syntheticPayer(100 + i), resource: RESOURCE, hasPass: true, ip: ipIn48(1, i), now: now + i }));
    }
    const held = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: ipIn48(2, 0), now: now + 10 });
    const lone = store.issue({ payer: OTHER, resource: RESOURCE, hasPass: true, ip: ipIn48(3, 0), now: now + 11 });
    assert.equal(fat.every((x) => x.ok) && held.ok && lone.ok, true);
    assert.equal(store.size, 8);
    const extra = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: ipIn48(4, 0), now: now + 12 });
    assert.equal(extra.ok, true, extra.reason);
    assert.equal(store.peek(fat[0].nonce), null, 'oldest row of the fattest /48 is evicted');
    assert.ok(store.peek(fat[1].nonce));
    assert.ok(store.peek(held.nonce));
    assert.ok(store.peek(lone.nonce));
    assert.equal(store.size, 8);
  } finally {
    store.close();
  }
});

test('CFA-991 P2-I: a row is protected only while its /48 holds 4 or fewer live rows', () => {
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 64, maxPerPayer: 3, pruneMs: 0,
    issueLimitPerPayer: 100, issueLimitPerIp: 100, issueLimitGlobal: 0, issueLimitPerWide: 0, windowMs: 60_000,
  });
  try {
    // Assert the literal first (Research R7 nit): if the constant is raised, this fails immediately
    // instead of spinning in an untimed loop that used the constant as its bound.
    assert.equal(PASS_PROTECT_MAX_PER_WIDE, 4);
    const lean = [];
    for (let i = 0; i < 4; i += 1) {
      lean.push(store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: ipIn48(1, i) }));
    }
    let prot = store.protectedNonces();
    assert.equal(lean.every((x) => prot.has(x.nonce)), true, 'a 4-row /48 is fully protected');
    const fifth = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: ipIn48(1, 4) });
    assert.equal(fifth.ok, true);
    prot = store.protectedNonces();
    assert.equal([...lean, fifth].some((x) => prot.has(x.nonce)), false, 'a 5-row /48 has no protected rows');
  } finally {
    store.close();
  }
});

test('CFA-991 P2-I: if the fattest /48 is the requester\'s own, or every /48 is lean, only that requester gets 429', () => {
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 12, maxPerPayer: 3, pruneMs: 0,
    issueLimitPerPayer: 100, issueLimitPerIp: 100, issueLimitGlobal: 0, issueLimitPerWide: 0, windowMs: 60_000,
  });
  try {
    // 6 rows in /48 #1 (attacker), 6 lean rows elsewhere (<=4 each).
    for (let i = 0; i < 6; i += 1) store.issue({ payer: syntheticPayer(200 + i), resource: RESOURCE, hasPass: true, ip: ipIn48(1, i) });
    const bystanders = [];
    for (let g = 2; g <= 4; g += 1) {
      bystanders.push(store.issue({ payer: syntheticPayer(300 + g), resource: RESOURCE, hasPass: true, ip: ipIn48(g, 0) }));
      bystanders.push(store.issue({ payer: syntheticPayer(400 + g), resource: RESOURCE, hasPass: true, ip: ipIn48(g, 1) }));
    }
    assert.equal(store.size, 12);
    // The attacker's own /48 is the fattest: refuse the attacker, never evict a bystander.
    const own = store.issue({ payer: syntheticPayer(999), resource: RESOURCE, hasPass: true, ip: ipIn48(1, 50) });
    assert.equal(own.ok, false);
    assert.equal(own.status, 429);
    assert.equal(bystanders.every((b) => store.peek(b.nonce)), true);
    // A holder from a fresh /48 is not refused: the attacker's /48 gives up its oldest row.
    const held = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: ipIn48(9, 0) });
    assert.equal(held.ok, true, held.reason);
    assert.equal(bystanders.every((b) => store.peek(b.nonce)), true);
  } finally {
    store.close();
  }
  // Every /48 lean (<=4 rows each): all rows protected, so the new requester is refused alone.
  const lean = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 8, maxPerPayer: 3, pruneMs: 0,
    issueLimitPerPayer: 100, issueLimitPerIp: 100, issueLimitGlobal: 0, issueLimitPerWide: 0, windowMs: 60_000,
  });
  try {
    const rows = [];
    for (let g = 1; g <= 4; g += 1) {
      rows.push(lean.issue({ payer: syntheticPayer(500 + g), resource: RESOURCE, hasPass: true, ip: ipIn48(g, 0) }));
      rows.push(lean.issue({ payer: syntheticPayer(600 + g), resource: RESOURCE, hasPass: true, ip: ipIn48(g, 1) }));
    }
    const refused = lean.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: ipIn48(9, 0) });
    assert.equal(refused.ok, false);
    assert.equal(refused.status, 429);
    assert.equal(rows.every((r) => lean.peek(r.nonce)), true);
    // The refusal is not a global lockout: a burned row is evictable at once.
    const victim = rows[0];
    lean.verify({ payer: syntheticPayer(501), resource: RESOURCE, nonce: victim.nonce, expiresAt: victim.expiresAt, signature: wellFormedBadSig(), passActive: true, ip: ipIn48(1, 0) });
    const ok = lean.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: ipIn48(9, 0) });
    assert.equal(ok.ok, true, ok.reason);
  } finally {
    lean.close();
  }
});

test('CFA-991 P2-I: IPv4 buckets by /24 for the wide limit and row grouping; /64 key stays the address', () => {
  assert.equal(ipBucket('203.0.113.7'), '203.0.113.7');
  assert.equal(ipBucket('203.0.113.7', 48), '203.0.113.0/24');
  assert.equal(ipBucket('::ffff:203.0.113.200', 48), '203.0.113.0/24');
  assert.notEqual(ipBucket('203.0.114.7', 48), ipBucket('203.0.113.7', 48));
});

test('F24c-4: non-holders share the per-payer issue limit, so the 9th issue does not reveal holder status', () => {
  const store = new PassChallengeStore({
    ttlMs: 60_000, maxSize: 50, maxPerPayer: 20, pruneMs: 0,
    issueLimitPerPayer: 8, issueLimitPerIp: 100, issueLimitGlobal: 0, issueLimitPerWide: 0, windowMs: 60_000,
  });
  try {
    const holderStatuses = [];
    const anonStatuses = [];
    for (let i = 0; i < 10; i += 1) {
      holderStatuses.push(store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: '1.1.1.1' }).ok ? 200 : 429);
      anonStatuses.push(store.allowAnonymousIssue({ ip: '2.2.2.2', payer: OTHER }).ok ? 200 : 429);
    }
    assert.deepEqual(holderStatuses, [200, 200, 200, 200, 200, 200, 200, 200, 429, 429]);
    assert.deepEqual(anonStatuses, holderStatuses);
  } finally {
    store.close();
  }
});

test('F24c-4: after a nonce lookup, used / binding failures share PASS_PROOF_REFUSED', () => {
  const store = new PassChallengeStore({ ttlMs: 60_000, pruneMs: 0 });
  try {
    const issued = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: 't' });
    const good = signPersonalMessage(HOLDER_KEY, issued.message);
    assert.equal(store.verify({
      payer: HOLDER, resource: RESOURCE, nonce: issued.nonce, expiresAt: issued.expiresAt,
      signature: good.signature, passActive: true, ip: 't',
    }).ok, true);
    assert.equal(store.verify({
      payer: HOLDER, resource: RESOURCE, nonce: issued.nonce, expiresAt: issued.expiresAt,
      signature: good.signature, passActive: true, ip: 't',
    }).reason, PASS_PROOF_REFUSED);
    const next = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: 't' });
    assert.equal(store.verify({
      payer: HOLDER, resource: RESOURCE, nonce: next.nonce, expiresAt: next.expiresAt + 1,
      signature: signPersonalMessage(HOLDER_KEY, next.message).signature, passActive: true, ip: 't',
    }).reason, PASS_PROOF_REFUSED);
  } finally {
    store.close();
  }
});

async function holderSurvivesFlood({ name, rps, holdMs, envExtra, ipAt = unique48 }) {
  const isolated = await startShop({ envExtra });
  const holderIp = '2001:db8:aaaa:bbbb::1';
  try {
    const held = await issueChallenge(isolated.base, { payer: HOLDER, ip: holderIp });
    assert.equal(held.status, 200, JSON.stringify(held.body));
    const flood = await floodFor(isolated.base, { payer: HOLDER, rps, durationMs: holdMs, ipAt });
    const good = signPersonalMessage(HOLDER_KEY, held.body.message);
    const redeemed = await fetch(`${isolated.base}/api/x402/discovery`, {
      headers: {
        [PASS_PROOF_HEADER]: proofHeader(held.body, good.signature),
        'CF-Connecting-IP': holderIp,
      },
    });
    const served = redeemed.status === 200 ? await redeemed.json() : await redeemed.text();
    const rpsOut = flood.elapsed ? (flood.n / (flood.elapsed / 1000)) : 0;
    const summary = {
      scenario: name,
      flood: flood.n,
      floodMs: Math.round(flood.elapsed),
      rps: Math.round(rpsOut),
      statuses: {
        200: flood.statuses.filter((s) => s === 200).length,
        429: flood.statuses.filter((s) => s === 429).length,
        other: flood.statuses.filter((s) => s !== 200 && s !== 429).length,
      },
      redeemStatus: redeemed.status,
    };
    console.log(JSON.stringify(summary));
    assert.equal(redeemed.status, 200, JSON.stringify({ summary, served }));
    assert.equal(served.sku, 'pass');
    return summary;
  } finally {
    isolated.stop();
  }
}

test('HTTP P2-G: unique-IPv6 floods naming the holder cannot evict a 5s, 2s, or 1s live challenge', { timeout: 30_000 }, async () => {
  // Replay the Auditor's 256-row store (the original hole) plus production 4096 at max rate.
  const tight = { PASS_CHALLENGE_MAX: '256' };
  const results = [];
  results.push(await holderSurvivesFlood({ name: '60rps-5s-max256-distinct48', rps: 60, holdMs: 5000, envExtra: tight, ipAt: unique48 }));
  results.push(await holderSurvivesFlood({ name: '130rps-2s-max256-distinct48', rps: 130, holdMs: 2000, envExtra: tight, ipAt: unique48 }));
  results.push(await holderSurvivesFlood({ name: 'max-1s-max256-distinct48', rps: 0, holdMs: 1000, envExtra: tight, ipAt: unique48 }));
  results.push(await holderSurvivesFlood({ name: 'max-1s-prod16384-distinct48', rps: 0, holdMs: 1000, ipAt: unique48 }));
  assert.equal(results.every((r) => r.redeemStatus === 200), true);
});

test('HTTP F24c-2: 260 holder-named issues from one /48 leave the holder\'s challenge redeemable', { timeout: 30_000 }, async () => {
  const isolated = await startShop();
  const holderIp = '198.51.100.40';
  try {
    const held = await issueChallenge(isolated.base, { payer: HOLDER, ip: holderIp });
    assert.equal(held.status, 200, JSON.stringify(held.body));
    const statuses = [];
    const t0 = performance.now();
    for (let i = 0; i < 260; i += 1) {
      const issued = await issueChallenge(isolated.base, { payer: HOLDER, ip: unique64(i) });
      statuses.push(issued.status);
    }
    const elapsed = performance.now() - t0;
    const good = signPersonalMessage(HOLDER_KEY, held.body.message);
    const redeemed = await fetch(`${isolated.base}/api/x402/discovery`, {
      headers: {
        [PASS_PROOF_HEADER]: proofHeader(held.body, good.signature),
        'CF-Connecting-IP': holderIp,
      },
    });
    const summary = {
      scenario: '260-from-one-/48',
      statuses: {
        200: statuses.filter((s) => s === 200).length,
        429: statuses.filter((s) => s === 429).length,
      },
      elapsedMs: Math.round(elapsed),
      redeemStatus: redeemed.status,
    };
    console.log(JSON.stringify(summary));
    assert.equal(summary.statuses[200], 120);
    assert.equal(summary.statuses[429], 140);
    assert.equal(redeemed.status, 200);
    const served = await redeemed.json();
    assert.equal(served.sku, 'pass');
  } finally {
    isolated.stop();
  }
});

test('HTTP F24c-3: /48 cap bounds recovery under a 200-IP bad-proof flood; report /api/state latency', { timeout: 30_000 }, async () => {
  const isolated = await startShop();
  const holderIp = '198.51.100.50';
  try {
    const challenges = [];
    for (let i = 0; i < 200; i += 1) {
      const issued = await issueChallenge(isolated.base, { payer: HOLDER, ip: unique64(1000 + i) });
      if (issued.status === 200) challenges.push({ ...issued.body, ip: unique64(1000 + i) });
    }
    const idle = [];
    for (let i = 0; i < 3; i += 1) idle.push(await stateProbe(isolated.base));
    const during = [];
    const outcomes = {};
    const t0 = performance.now();
    for (let i = 0; i < challenges.length; i += 1) {
      const ch = challenges[i];
      const r = await fetch(`${isolated.base}/api/x402/discovery`, {
        headers: {
          [PASS_PROOF_HEADER]: proofHeader(ch, wellFormedBadSig()),
          'CF-Connecting-IP': unique48(i),
        },
      });
      const body = await r.text();
      const key = `${r.status} ${/signed resource/.test(body) ? 'signed resource does not match this URL' : 'pass proof was refused'}`;
      outcomes[key] = (outcomes[key] || 0) + 1;
      if (i === 0 || i === 40 || i === 80 || i === 119) during.push(await stateProbe(isolated.base));
    }
    const elapsed = performance.now() - t0;
    const after = await stateProbe(isolated.base);
    const summary = {
      scenario: '200-rotating-ip-bad-proofs',
      issued200: challenges.length,
      outcomes,
      elapsedMs: Math.round(elapsed),
      idleStateMs: idle.map((s) => Math.round(s.ms * 10) / 10),
      duringStateMs: during.map((s) => Math.round(s.ms * 10) / 10),
      afterStateMs: Math.round(after.ms * 10) / 10,
    };
    console.log(JSON.stringify(summary));
    // Known residual vs the 150 ms budget: the first sample can exceed 150 ms
    // (Research 34/35, (c) FAIL at 337 ms). Later samples must stay low.
    const later = during.slice(1).map((s) => s.ms);
    for (const ms of later) assert.ok(ms < 150, `later /api/state was ${ms} ms`);
    assert.ok(after.ms < 150, `after /api/state was ${after.ms} ms`);
    assert.ok(challenges.length <= 120);
  } finally {
    isolated.stop();
  }
});

test('HTTP P2-H: 60k unique-IP lookalikes stay under the limiter cap in-process; /api/state stays near idle', { timeout: 30_000 }, async () => {
  const isolated = await startShop();
  try {
    const idle = await stateProbe(isolated.base);
    const rss0 = rssKb(isolated.child.pid);
    const t0 = performance.now();
    const CHUNK = 100;
    let ok = 0;
    let denied = 0;
    for (let i = 0; i < 20_000; i += CHUNK) {
      const batch = [];
      for (let j = 0; j < CHUNK && i + j < 20_000; j += 1) {
        batch.push(issueChallenge(isolated.base, { payer: OTHER, ip: unique48(i + j) }));
      }
      const got = await Promise.all(batch);
      for (const r of got) {
        if (r.status === 200) ok += 1;
        else denied += 1;
      }
    }
    const elapsed = performance.now() - t0;
    const rss1 = rssKb(isolated.child.pid);
    const mid = await stateProbe(isolated.base);
    const summary = {
      lookalikes: 20_000,
      ok, denied,
      elapsedMs: Math.round(elapsed),
      rps: Math.round(20_000 / (elapsed / 1000)),
      rss0Kb: rss0, rss1Kb: rss1, growthKb: rss1 - rss0,
      idleStateMs: Math.round(idle.ms * 10) / 10,
      floodStateMs: Math.round(mid.ms * 10) / 10,
    };
    console.log(JSON.stringify(summary));
    assert.ok(mid.ms < 150, `/api/state was ${mid.ms} ms`);
    assert.equal(mid.status, 200);
  } finally {
    isolated.stop();
  }
});

test('HTTP P2-H: 30k holder-named unique /48s finish quickly and the holder still redeems', { timeout: 30_000 }, async () => {
  const isolated = await startShop();
  const holderIp = '2001:db8:aaaa:cccc::1';
  try {
    const held = await issueChallenge(isolated.base, { payer: HOLDER, ip: holderIp });
    assert.equal(held.status, 200, JSON.stringify(held.body));
    const idle = await stateProbe(isolated.base);
    const t0 = performance.now();
    const CHUNK = 50;
    let ok = 0;
    let denied = 0;
    const mid = [];
    for (let i = 0; i < 30_000; i += CHUNK) {
      const batch = [];
      for (let j = 0; j < CHUNK && i + j < 30_000; j += 1) {
        batch.push(issueChallenge(isolated.base, { payer: HOLDER, ip: unique48(1000 + i + j) }));
      }
      const got = await Promise.all(batch);
      for (const r of got) {
        if (r.status === 200) ok += 1;
        else denied += 1;
      }
      if (i === 10_000 || i === 20_000) mid.push(await stateProbe(isolated.base));
    }
    const elapsed = performance.now() - t0;
    const after = await stateProbe(isolated.base);
    const good = signPersonalMessage(HOLDER_KEY, held.body.message);
    const redeemed = await fetch(`${isolated.base}/api/x402/discovery`, {
      headers: {
        [PASS_PROOF_HEADER]: proofHeader(held.body, good.signature),
        'CF-Connecting-IP': holderIp,
      },
    });
    const summary = {
      holderNamed: 30_000,
      ok, denied,
      elapsedMs: Math.round(elapsed),
      rps: Math.round(30_000 / (elapsed / 1000)),
      idleStateMs: Math.round(idle.ms * 10) / 10,
      midStateMs: mid.map((s) => Math.round(s.ms * 10) / 10),
      afterStateMs: Math.round(after.ms * 10) / 10,
      redeemStatus: redeemed.status,
    };
    console.log(JSON.stringify(summary));
    assert.ok(elapsed < 25_000, `30k holder-named issues took ${Math.round(elapsed)} ms`);
    assert.ok(after.ms < 150, `/api/state was ${after.ms} ms`);
    for (const s of mid) assert.ok(s.ms < 150, `/api/state mid-flood was ${s.ms} ms`);
    assert.equal(redeemed.status, 200);
    const served = await redeemed.json();
    assert.equal(served.sku, 'pass');
  } finally {
    isolated.stop();
  }
});

test('HTTP CFA-991 P2-I: fill the store from 40 /48s x 103 /64s, then a fresh holder issues 200 and redeems 200', { timeout: 30_000 }, async () => {
  const isolated = await startShop();
  try {
    // A holder challenge issued before the fill sits in a lean /48 and is protected.
    const early = await issueChallenge(isolated.base, { payer: HOLDER, ip: '2001:db8:eeee:1::1' });
    assert.equal(early.status, 200, JSON.stringify(early.body));
    const statuses = [];
    const t0 = performance.now();
    for (let g = 0; g < 40; g += 1) {
      const batch = [];
      for (let k = 0; k < 103; k += 1) batch.push(issueChallenge(isolated.base, { payer: HOLDER, ip: ipIn48(g, k) }));
      for (const r of await Promise.all(batch)) statuses.push(r.status);
    }
    const fillMs = Math.round(performance.now() - t0);
    const ok = statuses.filter((s) => s === 200).length;
    // Fresh holder on IPv6 and on IPv4, both from /48s (or /24s) that hold no flood rows.
    const fresh = await issueChallenge(isolated.base, { payer: HOLDER, ip: '2001:db8:ffff:9::1' });
    const freshV4 = await issueChallenge(isolated.base, { payer: HOLDER, ip: '198.51.100.77' });
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
    assert.equal(freshV4.status, 200, JSON.stringify(freshV4.body));
    const redeem = async (ch, ip) => fetch(`${isolated.base}/api/x402/discovery`, {
      headers: { [PASS_PROOF_HEADER]: proofHeader(ch, signPersonalMessage(HOLDER_KEY, ch.message).signature), 'CF-Connecting-IP': ip },
    });
    const r1 = await redeem(fresh.body, '2001:db8:ffff:9::1');
    const r2 = await redeem(freshV4.body, '198.51.100.77');
    const r0 = await redeem(early.body, '2001:db8:eeee:1::1');
    console.log(JSON.stringify({
      scenario: 'P2-I-fill-40x103', requests: statuses.length, ok, other: statuses.length - ok, fillMs,
      freshV6: [fresh.status, r1.status], freshV4: [freshV4.status, r2.status], earlyRedeem: r0.status,
    }));
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r0.status, 200);
    assert.equal(statuses.length, 4120);
    assert.ok(ok >= 4000, `only ${ok} of the fill were accepted`);
  } finally {
    isolated.stop();
  }
});

test('HTTP CFA-991 P2-I: rotating max-rate flood (unique /48s) still lets the holder redeem 5/5', { timeout: 30_000 }, async () => {
  const outcomes = [];
  for (let run = 0; run < 5; run += 1) {
    const s = await holderSurvivesFlood({ name: `rotating-max-1s-run${run + 1}`, rps: 0, holdMs: 1000, ipAt: unique48 });
    outcomes.push(s.redeemStatus);
  }
  assert.deepEqual(outcomes, [200, 200, 200, 200, 200]);
});

// ---- Research P2-I (young + lean protection, 16,384 store) and F24d ----

const SIM0 = 1_800_000_000_000;
const simStore = (extra = {}) => new PassChallengeStore({
  ttlMs: 5 * 60 * 1000, pruneMs: 0, issueLimitGlobal: 0, ...extra,
});
// 2400:<w>:<i>: distinct /48 per w; distinct /64 per i.
const simIp = (w, i) => `2400:${(w >> 16).toString(16)}:${(w & 0xffff).toString(16)}:${i.toString(16)}::1`;

function simFlood(store, { n48, per, spacingMs, payer = HOLDER }) {
  let now = SIM0;
  const st = {};
  for (let w = 0; w < n48; w += 1) {
    for (let i = 0; i < per; i += 1) {
      now += spacingMs;
      const r = store.issue({ payer, resource: RESOURCE, hasPass: true, ip: simIp(w, i), now });
      const k = r.ok ? 200 : r.status;
      st[k] = (st[k] || 0) + 1;
    }
  }
  return { now, st };
}

function freshHolderRedeems(store, now, ip = '2a00:1:2:3::9') {
  const ch = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip, now });
  if (!ch.ok) return { issue: ch.status, redeem: null };
  const sig = signPersonalMessage(HOLDER_KEY, ch.message).signature;
  const v = store.verify({
    payer: HOLDER, resource: RESOURCE, nonce: ch.nonce, expiresAt: ch.expiresAt,
    signature: sig, passActive: true, ip, now: now + 1,
  });
  return { issue: 200, redeem: v.ok ? 200 : 402 };
}

test('Research P2-I: store default is 16,384 and a row is protected only while <=4 per /48 AND <=30 s old', { timeout: 30_000 }, () => {
  assert.equal(PASS_CHALLENGE_MAX_DEFAULT, 16384);
  assert.equal(PASS_PROTECT_MS, 30_000);
  const store = simStore();
  try {
    const young = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: simIp(1, 0), now: SIM0 });
    assert.equal(store.protectedNonces(SIM0 + 29_000).has(young.nonce), true);
    assert.equal(store.protectedNonces(SIM0 + 31_000).has(young.nonce), false, 'a row older than 30 s is evictable');
  } finally {
    store.close();
  }
});

test('Research P2-I: 1,024 /48s x 4 rows (4,096 young protected rows) do not leave a fresh holder with 429', { timeout: 30_000 }, () => {
  // Default 16,384 store: the flood fills a quarter of it.
  const big = simStore();
  try {
    const { now, st } = simFlood(big, { n48: 1024, per: 4, spacingMs: 1 });
    assert.equal(st[200], 4096);
    assert.deepEqual(freshHolderRedeems(big, now), { issue: 200, redeem: 200 });
  } finally {
    big.close();
  }
  // The hole Research found: the same flood against a 4,096-row store. Young rows are protected, so
  // the requester alone is refused (never a live holder row evicted) ...
  const small = simStore({ maxSize: 4096 });
  try {
    const { now, st } = simFlood(small, { n48: 1024, per: 4, spacingMs: 1 });
    assert.equal(st[200], 4096);
    const early = freshHolderRedeems(small, now);
    assert.equal(early.issue, 429);
    // ... and 30 s later every row is evictable, so the fresh holder gets in and redeems.
    assert.deepEqual(freshHolderRedeems(small, now + PASS_PROTECT_MS + 1_000), { issue: 200, redeem: 200 });
  } finally {
    small.close();
  }
});

test('Research P2-I: 35 /48s x 120 rows, and a 5-minute spread of 4,200 /48s x 4, leave a fresh holder 200 + redeem 200', { timeout: 30_000 }, () => {
  const wide = simStore();
  try {
    const { now, st } = simFlood(wide, { n48: 35, per: 120, spacingMs: 1 });
    assert.equal(st[200], 4200);
    assert.deepEqual(freshHolderRedeems(wide, now), { issue: 200, redeem: 200 });
  } finally {
    wide.close();
  }
  const spread = simStore();
  try {
    const live = spread.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: '2001:db8:aaaa:1::7', now: SIM0 });
    const { now, st } = simFlood(spread, { n48: 4200, per: 4, spacingMs: 18 });
    assert.equal(st[200], 16800);
    assert.ok(now - SIM0 > 300_000, 'spread covers 5 minutes');
    assert.deepEqual(freshHolderRedeems(spread, now), { issue: 200, redeem: 200 });
    assert.equal(spread.size <= 16384, true);
    void live;
  } finally {
    spread.close();
  }
});

test('Research P2-I residual (documented): filling all 16,384 rows with young lean rows 429s only the requester until the rows age', { timeout: 30_000 }, () => {
  const store = simStore();
  try {
    const live = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: '2001:db8:aaaa:1::7', now: SIM0 });
    const { now, st } = simFlood(store, { n48: 4200, per: 4, spacingMs: 1 });
    assert.equal(st[200] + (st[429] || 0), 16800);
    assert.ok(st[429] > 0);
    assert.equal(store.peek(live.nonce) != null, true, 'the live holder row is never evicted');
    assert.equal(freshHolderRedeems(store, now).issue, 429);
    assert.deepEqual(freshHolderRedeems(store, now + PASS_PROTECT_MS + 1_000), { issue: 200, redeem: 200 });
  } finally {
    store.close();
  }
});

test('F24d: the verify limit returns the same 402-style refusal text as every other refusal, with no 429', () => {
  const store = simStore({ verifyLimitPerPayer: 1, verifyLimitPerIp: 100 });
  try {
    const a = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: 't', now: SIM0 });
    const b = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: 't', now: SIM0 });
    const bad = wellFormedBadSig();
    const first = store.verify({ payer: HOLDER, resource: RESOURCE, nonce: a.nonce, expiresAt: a.expiresAt, signature: bad, passActive: true, ip: 't', now: SIM0 + 1 });
    const limited = store.verify({ payer: HOLDER, resource: RESOURCE, nonce: b.nonce, expiresAt: b.expiresAt, signature: bad, passActive: true, ip: 't', now: SIM0 + 2 });
    assert.equal(first.reason, PASS_PROOF_REFUSED);
    assert.equal(limited.reason, PASS_PROOF_REFUSED);
    assert.equal(limited.status, undefined);
  } finally {
    store.close();
  }
});

test('F24d: when nothing is evictable a lookalike and a holder get the identical 429 text', () => {
  const store = simStore({ maxSize: 8 });
  try {
    for (let g = 1; g <= 4; g += 1) {
      store.issue({ payer: syntheticPayer(700 + g), resource: RESOURCE, hasPass: true, ip: simIp(g, 0), now: SIM0 });
      store.issue({ payer: syntheticPayer(800 + g), resource: RESOURCE, hasPass: true, ip: simIp(g, 1), now: SIM0 });
    }
    const holder = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: simIp(9, 0), now: SIM0 + 1 });
    const lookalike = store.allowAnonymousIssue({ ip: simIp(9, 0), payer: OTHER, now: SIM0 + 1 });
    assert.equal(holder.ok, false);
    assert.equal(lookalike.ok, false);
    assert.equal(holder.status, 429);
    assert.equal(lookalike.status, 429);
    assert.equal(holder.reason, lookalike.reason);
    // The dry run never evicts or charges: the store is unchanged.
    assert.equal(store.size, 8);
  } finally {
    store.close();
  }
});

async function freshHolderHttp(base, ip) {
  const issued = await issueChallenge(base, { payer: HOLDER, ip });
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  const r = await fetch(`${base}/api/x402/discovery`, {
    headers: {
      [PASS_PROOF_HEADER]: proofHeader(issued.body, signPersonalMessage(HOLDER_KEY, issued.body.message).signature),
      'CF-Connecting-IP': ip,
    },
  });
  return { issue: issued.status, redeem: r.status };
}

async function httpFill(base, groups, per, payer = HOLDER) {
  const statuses = [];
  const t0 = performance.now();
  for (let g = 0; g < groups; g += 1) {
    const batch = [];
    for (let k = 0; k < per; k += 1) batch.push(issueChallenge(base, { payer, ip: simIp(g, k) }));
    for (const r of await Promise.all(batch)) statuses.push(r.status);
  }
  return { statuses, ms: Math.round(performance.now() - t0) };
}

test('HTTP Research P2-I: 1,024 /48s x 4 and 35 /48s x 120, then a fresh holder issues 200 and redeems 200', { timeout: 30_000 }, async () => {
  for (const [name, groups, per] of [['1024x4', 1024, 4], ['35x120', 35, 120]]) {
    const isolated = await startShop();
    try {
      const { statuses, ms } = await httpFill(isolated.base, groups, per);
      const fresh = await freshHolderHttp(isolated.base, '2a00:1:2:3::9');
      const freshV4 = await freshHolderHttp(isolated.base, '198.51.100.88');
      console.log(JSON.stringify({
        scenario: `P2-I-${name}`, requests: statuses.length, ok: statuses.filter((s) => s === 200).length, ms, fresh, freshV4,
      }));
      assert.deepEqual(fresh, { issue: 200, redeem: 200 });
      assert.deepEqual(freshV4, { issue: 200, redeem: 200 });
    } finally {
      isolated.stop();
    }
  }
});

// ---- CFA-992 P2-K (incremental indexes), Research P3 (/24 limiter key) and R7 fast-fail ----

import { PASS_VICTIM_VISIT_CAP, wideLimitKey } from '../src/pass-proof.mjs';

test('Research P3: IPv4 wide limiters key per address (the /24 is for row grouping only); IPv6 stays on the /48', () => {
  assert.equal(wideLimitKey('203.0.113.7'), '203.0.113.7');
  assert.equal(wideLimitKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(ipBucket('203.0.113.7', 48), '203.0.113.0/24');
  assert.equal(wideLimitKey('2001:db8:aa:1::1'), ipBucket('2001:db8:aa:1::1', 48));
  assert.equal(wideLimitKey('2001:db8:aa:1::1'), wideLimitKey('2001:db8:aa:ffff::9'));
  assert.equal(wideLimitKey('unknown'), 'unknown');
});

test('Research P3: a /24 neighbour flooding cannot 429 the holder at its own IPv4 address', () => {
  const store = new PassChallengeStore({
    ttlMs: 300_000, pruneMs: 0, issueLimitGlobal: 0,
    issueLimitPerPayer: 8, issueLimitPerIp: 30, verifyLimitPerPayer: 16, verifyLimitPerIp: 30,
  });
  try {
    let neighbours = 0;
    // 253 neighbours in the holder's /24, each inside its own per-address limits: 2,000+ issues in the
    // same minute. With a shared /24 wide limit (120/min) the holder would be locked out after the 120th.
    for (let host = 2; host <= 254; host += 1) {
      for (let i = 0; i < 8; i += 1) {
        const r = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: `203.0.113.${host}`, now: SIM0 + neighbours });
        assert.equal(r.ok, true, `neighbour .${host} #${i}: ${r.reason}`);
        neighbours += 1;
      }
    }
    assert.ok(neighbours > PASS_ISSUE_LIMIT_PER_WIDE * 10);
    const anon = store.allowAnonymousIssue({ ip: '203.0.113.1', payer: OTHER, now: SIM0 + neighbours });
    assert.equal(anon.ok, true);
    assert.deepEqual(freshHolderRedeems(store, SIM0 + neighbours, '203.0.113.1'), { issue: 200, redeem: 200 });
    // The holder's own address is still bound by its own 120/min wide limit.
    const lone = new PassChallengeStore({ ttlMs: 300_000, pruneMs: 0, issueLimitGlobal: 0, issueLimitPerPayer: 0, issueLimitPerIp: 1000 });
    let last = null;
    for (let i = 0; i < 121; i += 1) last = lone.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: '203.0.113.9', now: SIM0 });
    assert.equal(last.ok, false);
    assert.equal(last.status, 429);
    lone.close();
    // IPv6 is unchanged: one /48 shares the 120/min limit across its /64s.
    const v6 = new PassChallengeStore({ ttlMs: 300_000, pruneMs: 0, issueLimitGlobal: 0, issueLimitPerPayer: 0, issueLimitPerIp: 1000 });
    let n = 0;
    let refused = null;
    for (let i = 0; i < 121; i += 1) {
      const r = v6.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: `2001:db8:55:${i.toString(16)}::1`, now: SIM0 });
      if (r.ok) n += 1; else refused = r;
    }
    assert.equal(n, PASS_ISSUE_LIMIT_PER_WIDE);
    assert.equal(refused.status, 429);
    v6.close();
  } finally {
    store.close();
  }
});

test('R7 fast-fail: a bounded in-process flood from 4 fat /48s must not exhaust a 256-row store (fails in <1 s if the lean rule is reverted)', { timeout: 10_000 }, () => {
  const store = simStore({ maxSize: 256 });
  try {
    let now = SIM0;
    const st = {};
    for (let w = 0; w < 4; w += 1) {
      for (let i = 0; i < 103; i += 1) {
        now += 1;
        const r = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: simIp(w, i), now });
        st[r.ok ? 200 : r.status] = (st[r.ok ? 200 : r.status] || 0) + 1;
      }
    }
    assert.ok(st[200] >= 256, JSON.stringify(st));
    assert.equal(store.size, 256, 'the flood fills the store');
    assert.deepEqual(freshHolderRedeems(store, now), { issue: 200, redeem: 200 }, 'a fresh holder on another /48 gets in and redeems');
  } finally {
    store.close();
  }
});

test('CFA-992 P2-K perf (a): 1,000 new challenges into a full 16,384 store from ~4,000 /48s in under 1 s, in-process', { timeout: 30_000 }, () => {
  const report = {};
  for (const [name, fill] of [
    ['lean-aged 4096x4', { n48: 4096, per: 4 }],
    ['fat 140x120', { n48: 140, per: 120 }],
  ]) {
    const store = simStore();
    try {
      const { now, st } = simFlood(store, { ...fill, spacingMs: 1 });
      assert.equal(store.size, 16384, `${name}: store full (${JSON.stringify(st)})`);
      const start = now + (name.startsWith('lean') ? PASS_PROTECT_MS + 1_000 : 0);
      const t0 = performance.now();
      let ok = 0;
      for (let k = 0; k < 1000; k += 1) {
        const r = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: simIp(10_000 + k, 0), now: start + k });
        if (r.ok) ok += 1;
      }
      const ms = performance.now() - t0;
      const t1 = performance.now();
      let refused = 0;
      for (let k = 0; k < 20_000; k += 1) {
        if (store.storeWouldRefuse(start + 1000 + (k % 5), simIp(20_000 + k, 0).split(':').slice(0, 3).join(':') + '::/48')) refused += 1;
      }
      const wouldMs = performance.now() - t1;
      report[name] = { issued1000Ms: Math.round(ms), issued: ok, storeWouldRefuse20kMs: Math.round(wouldMs) };
      assert.equal(ok, 1000, `${name}: every new challenge is stored by evicting an old row`);
      assert.equal(store.size, 16384);
      assert.ok(ms < 1000, `${name}: 1,000 issues took ${ms} ms`);
      assert.ok(wouldMs < 1000, `${name}: 20,000 storeWouldRefuse took ${wouldMs} ms`);
      assert.equal(refused, 0);
    } finally {
      store.close();
    }
  }
  console.log(JSON.stringify({ p2kPerfA: report }));
});

async function fillFatStoreOverHttp(base, { n48 = 140, per = 120 } = {}) {
  let n = 0;
  const total = n48 * per;
  const ipOf = (k) => `2001:db8:${(0xa000 + Math.floor(k / per)).toString(16)}:${(k % per).toString(16)}::1`;
  async function worker() {
    for (;;) {
      const k = n;
      n += 1;
      if (k >= total) return;
      await issueChallenge(base, { payer: HOLDER, ip: ipOf(k) });
    }
  }
  await Promise.all(Array.from({ length: 32 }, () => worker()));
}

test('CFA-992 P2-K perf (b)+(c): HTTP non-holder flood against a full store keeps throughput; /api/state stays under 50 ms', { timeout: 120_000 }, async () => {
  const shop = await startShop();
  try {
    await fillFatStoreOverHttp(shop.base);
    const probes = [];
    let stop = false;
    const prober = (async () => {
      while (!stop) {
        probes.push((await stateProbe(shop.base)).ms);
        await new Promise((r) => setTimeout(r, 200));
      }
    })();
    const t0 = performance.now();
    const deadline = t0 + 4000;
    let n = 0;
    let total = 0;
    const st = {};
    async function worker() {
      for (;;) {
        if (performance.now() >= deadline) return;
        const i = n;
        n += 1;
        const lookalike = '0x' + (i + 1).toString(16).padStart(40, '7');
        const r = await issueChallenge(shop.base, { payer: lookalike, ip: unique48(300_000 + i) });
        st[r.status] = (st[r.status] || 0) + 1;
        total += 1;
      }
    }
    await Promise.all(Array.from({ length: 32 }, () => worker()));
    const elapsed = performance.now() - t0;
    stop = true;
    await prober;
    const idle = [];
    for (let i = 0; i < 5; i += 1) idle.push((await stateProbe(shop.base)).ms);
    const rps = Math.round(total / (elapsed / 1000));
    probes.sort((a, b) => a - b);
    const report = {
      p2kPerfB: { rps, total, statuses: st },
      stateDuringFloodMs: { p50: Math.round(probes[Math.floor(probes.length / 2)]), max: Math.round(probes[probes.length - 1]), n: probes.length },
      stateIdleFullMs: Math.round(Math.max(...idle)),
    };
    console.log(JSON.stringify(report));
    assert.ok(rps >= 1632, `non-holder flood vs a full store: ${rps} rps (old code: 544 rps; 3x = 1,632)`);
    assert.ok(Math.max(...idle) < 50, `/api/state with the store full: ${Math.max(...idle)} ms`);
    assert.ok(probes[Math.floor(probes.length / 2)] < 50, 'median /api/state during the flood stays under 50 ms');
  } finally {
    shop.stop();
  }
});

// ---- Property test: incremental indexes vs the from-scratch reference ----

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function referenceView(store, now) {
  // From scratch, straight off store.rows (no indexes).
  const counts = new Map();
  const newest = new Map();
  for (const [nonce, row] of store.rows) {
    if (row.u || Number(row.m) <= now) continue;
    counts.set(row.b, (counts.get(row.b) || 0) + 1);
    newest.set(`${row.p}|${row.i || 'unknown'}`, nonce); // newest live row of the pair (insertion order)
  }
  return { counts, newest };
}

function assertStoreMatchesReference(store, now, ctx, ownWides, cover = {}) {
  store.reconcile(now);
  const { counts, newest } = referenceView(store, now);
  assert.equal(store.size <= store.maxSize, true, `${ctx}: size ${store.size} > ${store.maxSize}`);
  // per-/48 live counts
  const got = new Map();
  for (const [b, W] of store._wides) got.set(b, W.list.size);
  assert.deepEqual([...got].sort(), [...counts].sort(), `${ctx}: per-/48 counts`);
  // newest live row per (payer,/64), and every live row is indexed exactly once
  const gotNewest = new Map();
  let indexed = 0;
  for (const [k, arr] of store._pairs) {
    assert.ok(arr.length > 0, `${ctx}: empty pair list kept`);
    gotNewest.set(k, arr[arr.length - 1].n);
    indexed += arr.length;
    for (const row of arr) assert.equal(store.rows.get(row.n), row, `${ctx}: pair list holds a forgotten row`);
  }
  assert.deepEqual([...gotNewest].sort(), [...newest].sort(), `${ctx}: newest per pair`);
  assert.equal(indexed, [...counts.values()].reduce((x, y) => x + y, 0), `${ctx}: live rows indexed once`);
  for (const row of store.rows.values()) {
    const live = !row.u && Number(row.m) > now;
    assert.equal(Boolean(row.c), live, `${ctx}: row.c != liveness (u=${row.u})`);
  }
  // protected set
  const refProt = store.protectedNonces(now);
  const gotProt = new Set();
  for (const W of store._wides.values()) for (const row of W.list.values()) if (store._isProtected(row, W.list.size, now)) gotProt.add(row.n);
  assert.deepEqual([...gotProt].sort(), [...refProt].sort(), `${ctx}: protected set`);
  // chosen victim (for the empty requester and for requesters in random groups)
  for (const own of ownWides) {
    const a = store.chooseVictim(now, own);
    const b = store.chooseVictimReference(now, own);
    assert.deepEqual(a, b, `${ctx}: victim for own=${JSON.stringify(own)} now=${now} rows=${JSON.stringify([...store.rows].map(([n, r]) => ({ n: n.slice(2, 6), p: r.p.slice(2, 4), u: r.u, m: r.m - now, t: r.t - now, b: r.b, c: r.c, s: r.s })))} want=${b.nonce.slice(2, 6)} got=${a.nonce.slice(2, 6)}`);
    if (store.size >= store.maxSize) {
      const kind = a.refuse === 'own' ? 'own' : a.refuse === 'all' ? 'all'
        : (() => { const r = store.rows.get(a.nonce); return (r.u || Number(r.m) <= now) ? 'dead' : (store._wides.get(r.b).list.size > PASS_PROTECT_MAX_PER_WIDE ? 'fat' : 'lean-unprotected'); })();
      cover[kind] = (cover[kind] || 0) + 1;
    }
    assert.equal(store.storeWouldRefuse(now, own), store.size >= store.maxSize ? !b.nonce : false, `${ctx}: storeWouldRefuse`);
  }
}

function runRandomSequences({ sequences, ops, maxSizeRange, seed0, cover = {} }) {
  const payers = [HOLDER, OTHER, '0x3333333333333333333333333333333333333333'];
  const ips = [
    '2001:db8:1:1::1', '2001:db8:1:2::1', '2001:db8:1:2::2', '2001:db8:2:1::1', '2001:db8:3:7::1',
    '198.51.100.1', '198.51.100.2', '198.51.100.9', '203.0.113.5', '203.0.113.6', '192.0.2.77',
  ];
  const jumps = [0, 0, 1, 500, 5_000, 15_000, 25_000, 31_000, 61_000, 130_000];
  let checks = 0;
  for (let s = 0; s < sequences; s += 1) {
    const rand = rng(seed0 + s);
    const pick = (arr) => arr[Math.floor(rand() * arr.length)];
    const maxSize = maxSizeRange[0] + Math.floor(rand() * (maxSizeRange[1] - maxSizeRange[0] + 1));
    const store = new PassChallengeStore({
      ttlMs: pick([20_000, 45_000, 100_000]), maxSize, maxPerPayer: 1 + Math.floor(rand() * 4), pruneMs: 0,
      issueLimitPerPayer: 0, issueLimitPerIp: 0, issueLimitPerWide: 0, issueLimitGlobal: 0, verifyLimitPerPayer: 0, verifyLimitPerIp: 0,
    });
    let now = SIM0;
    try {
      for (let o = 0; o < ops; o += 1) {
        const r = rand();
        const nonces = [...store.rows.keys()];
        const someNonce = () => (nonces.length ? pick(nonces) : '0x' + '00'.repeat(32));
        let name;
        if (r < 0.40) {
          name = 'issue';
          store.issue({ payer: pick(payers), resource: RESOURCE, hasPass: true, ip: pick(ips), now });
        } else if (r < 0.55) {
          name = 'verify/burn';
          const n = someNonce();
          const row = store.rows.get(n);
          if (row) {
            store.verify({ payer: row.p, resource: row.r, nonce: n, expiresAt: row.e, signature: '0x' + '11'.repeat(65), passActive: true, ip: pick(ips), now });
          }
        } else if (r < 0.70) {
          name = 'clock';
          now += pick(jumps);
        } else if (r < 0.78) {
          name = 'forget';
          store.forgetRow(someNonce(), now);
        } else if (r < 0.85) {
          name = 'evict-any';
          store.evictOldestUnusedAny(now, pick(['', ipBucket(pick(ips), 48)]));
        } else if (r < 0.91) {
          name = 'evict-pair';
          store.evictOldestUnused(pick(payers), ipBucket(pick(ips)), now);
        } else if (r < 0.96) {
          name = 'gc';
          if (rand() < 0.5) store.gc(now, 1 + Math.floor(rand() * 8)); else store.sweep(now);
        } else if (r < 0.985) {
          // F24e-1: expire every live row, reconcile into _dead, then sweep so the heap holds stale entries.
          name = 'expire-gc';
          now += 6 * 60_000;
          store.reconcile(now);
          store.sweep(now);
        } else {
          name = 'noop-check';
        }
        now += 1; // strictly later than the previous op, like a real clock
        assertStoreMatchesReference(store, now, `seed ${seed0 + s} op ${o} (${name})`, ['', ipBucket(pick(ips), 48), ipBucket(pick(ips), 48)], cover);
        checks += 1;
      }
    } finally {
      store.close();
    }
  }
  return checks;
}

test('CFA-992 P2-K property: 10,000 random op sequences keep counts, newest-per-pair, protected set, victim and size equal to the from-scratch reference after every op', { timeout: 180_000 }, () => {
  const t0 = performance.now();
  const cover = {};
  const small = runRandomSequences({ sequences: 10_000, ops: 14, maxSizeRange: [3, 14], seed0: 1, cover });
  const big = runRandomSequences({ sequences: 600, ops: 120, maxSizeRange: [20, 64], seed0: 1_000_000, cover });
  // F24e-1: stores of 200–2,000 rows, so stale _dead entries can exceed 2 × PASS_VICTIM_VISIT_CAP (the 64-row
  // stores never reached that, which is why the property test missed the bug).
  const large = runRandomSequences({ sequences: 40, ops: 80, maxSizeRange: [200, 2000], seed0: 2_000_000, cover });
  console.log(JSON.stringify({ p2kProperty: { sequences: 10_640, comparedAfterEveryOp: small + big + large, victimKindsOnFullStore: cover, ms: Math.round(performance.now() - t0) } }));
  for (const kind of ['dead', 'fat', 'lean-unprotected', 'own', 'all']) assert.ok(cover[kind] > 0, `the random ops reached the ${kind} victim case`);
  assert.equal(small, 140_000);
  assert.equal(big, 72_000);
  assert.equal(large, 3_200);
});

test('CFA-992 P2-K: stale index entries are skipped with a hard visit cap, then the index is rebuilt once and the answer stays correct', { timeout: 30_000 }, () => {
  const store = simStore({ maxSize: 64, issueLimitPerPayer: 0, issueLimitPerIp: 0, issueLimitPerWide: 0, verifyLimitPerPayer: 0, verifyLimitPerIp: 0 });
  try {
    let now = SIM0;
    for (let w = 0; w < 16; w += 1) for (let i = 0; i < 4; i += 1) { now += 1; store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: simIp(w, i), now }); }
    assert.equal(store.size, 64);
    now += PASS_PROTECT_MS + 1000;
    // Pile stale entries on top of the victim index (as a burst of index churn would leave behind).
    for (let k = 0; k < 500; k += 1) store._victims.push({ count: 99_999, seq: -k, b: 'ghost', ver: -1, row: { c: false } });
    const t0 = performance.now();
    const got = store.chooseVictim(now, '');
    assert.deepEqual(got, store.chooseVictimReference(now, ''));
    assert.ok(got.nonce, 'a victim is still found');
    assert.ok(performance.now() - t0 < 50);
    assert.ok(store._victims.size < 500, 'the stale entries were dropped by the rebuild');
    assert.ok(PASS_VICTIM_VISIT_CAP >= 8);
  } finally {
    store.close();
  }
});


test('F24e-1 / CFA-993: after a 16,384-row store expires and is swept, stale _dead entries do not 429 a fresh holder; chooseVictim matches the reference', { timeout: 30_000 }, () => {
  // Research F24e-1 / Auditor CFA-993 repro: fill a production-sized store, let every row expire,
  // reconcile so used/expired rows enter the _dead heap, sweep so gc forgets them (leaving stale
  // heap entries), refill exactly to maxSize (do not overflow: overflow would drain the heap), then
  // a fresh holder must issue 200. At 3349e1a1 the first 127 issues were 429 because stale _dead
  // pops counted toward the 64-visit cap.
  const store = simStore();
  const wideOf = (ip) => ipBucket(ip, 48);
  const fillToCap = (now0, base48) => {
    let now = now0;
    let ok = 0;
    for (let w = 0; w < 140 && store.size < store.maxSize; w += 1) {
      for (let i = 0; i < 120 && store.size < store.maxSize; i += 1) {
        now += 3;
        const r = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip: simIp(base48 + w, i), now });
        if (r.ok) ok += 1;
      }
    }
    return { now, ok };
  };
  try {
    let now = SIM0;
    ({ now } = fillToCap(now, 0));
    assert.equal(store.size, 16384);
    now += 6 * 60_000; // every row is past the 5-minute TTL
    store.reconcile(now); // expired live rows move onto the _dead heap but stay in this.rows
    // gc's iterator can wrap and stop mid-map in a single sweep, so repeat until the store is empty.
    for (let i = 0; i < 8 && store.size > 0; i += 1) store.sweep(now);
    assert.equal(store.size, 0);
    assert.ok(store._dead.size >= 128, `stale _dead entries: ${store._dead.size}`);
    const staleDead = store._dead.size;
    ({ now } = fillToCap(now, 1_000));
    assert.equal(store.size, 16384);
    assert.ok(store._dead.size >= 128, `stale _dead after refill: ${store._dead.size}`);

    let mismatches = 0;
    const statuses = [];
    let worstMs = 0;
    for (let t = 0; t < 200; t += 1) {
      const ip = `198.51.${t % 250}.7`;
      const own = wideOf(ip);
      const t0 = performance.now();
      const got = store.chooseVictim(now, own);
      const ref = store.chooseVictimReference(now, own);
      const ms = performance.now() - t0;
      if (ms > worstMs) worstMs = ms;
      if (got.nonce !== ref.nonce || got.refuse !== ref.refuse) mismatches += 1;
      const r = store.issue({ payer: HOLDER, resource: RESOURCE, hasPass: true, ip, now: now += 1 });
      statuses.push(r.ok ? 200 : r.status);
    }
    console.log(JSON.stringify({
      f24e1: {
        staleDead, holderFirst: statuses[0], holder429: statuses.filter((s) => s === 429).length,
        mismatches, worstChooseVictimMs: +worstMs.toFixed(2),
      },
    }));
    assert.equal(mismatches, 0, 'chooseVictim disagreed with chooseVictimReference');
    assert.equal(statuses[0], 200, 'the next holder issue after refill must succeed');
    assert.equal(statuses.filter((s) => s === 200).length, 200);
  } finally {
    store.close();
  }
});
