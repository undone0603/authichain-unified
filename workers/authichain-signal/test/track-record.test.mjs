// Track record (src/track-record.mjs) on real SQLite (node:sqlite, the same
// exec() shape as ctx.storage.sql): hash chaining, Ed25519 receipt
// signatures, the scoring rule and the scheduled scorer, log pagination, and
// that a paid answer passes through with every field and header unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import {
  GENESIS_HASH, HOUR_MS, RECEIPT_HEADER, RECEIPT_HASH_HEADER, RECEIPT_URL_HEADER, SCORING_RULE, TrackRecord,
  canonicalJson, describePaidAnswer, entryCore, entryHash, handleTrackRecord, horizonStats, isHit, loadSigner,
  median, moveFrom, rankedFromSignal, verifyChainLinks, verifyReceipt, withTrackRecordLinks,
} from '../src/track-record.mjs';
import { WORKER_DIR } from './helpers.mjs';

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* Node without node:sqlite */ }
const skip = !DatabaseSync && 'node:sqlite unavailable';

function doSql(db) {
  return {
    exec(query, ...params) {
      const stmt = db.prepare(query);
      const rows = /^\s*(SELECT|PRAGMA)/i.test(query) ? stmt.all(...params) : (stmt.run(...params), []);
      return { toArray: () => rows };
    },
  };
}

function freshJwk() {
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  return JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: jwk.x, d: jwk.d });
}

const TOKEN_A = '0x' + 'a1'.repeat(20);
const TOKEN_B = '0x' + 'b2'.repeat(20);

function dexPair(token, priceUsd, liq = 10000) {
  return { chainId: 'base', pairAddress: '0x' + 'cc'.repeat(20), baseToken: { address: token, symbol: 'TKN' }, priceUsd: String(priceUsd), liquidity: { usd: liq }, txns: {}, volume: {} };
}

function priceFeed(prices) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const tokens = url.split('/').pop().split(',');
    const pairs = tokens.filter((t) => prices[t] !== undefined && prices[t] !== null).map((t) => dexPair(t, prices[t]));
    return new Response(JSON.stringify(pairs), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { impl, calls };
}

function makeTrack({ env = {}, prices = {}, clock = { t: Date.parse('2026-12-25T12:00:00Z') } } = {}) {
  const db = new DatabaseSync(':memory:');
  const feed = priceFeed(prices);
  const track = new TrackRecord(doSql(db), { env: { PUBLIC_BASE_URL: 'https://signal.authichain.com', ...env }, now: () => clock.t, fetchImpl: feed.impl });
  return { db, track, feed, clock, prices };
}

const signalAnswer = (token = TOKEN_A) => ({
  protocol: 'x402-base-v2', mode: 'paper', sku: 'alpha', tx: '0xabc', txHash: '0xabc', amount: '10000', verifiedLedgerHead: 'h', payer: '0x2222222222222222222222222222222222222222', passUntil: null,
  signal: { status: 'WATCH', symbol: 'TKN', tokenAddress: token, pairAddress: '0x' + 'cc'.repeat(20), volSpike: 3.2, lp: 12000, m5Sells: 4, entryPriceUsd: 0.5 },
  repeat: { pay: 'https://signal.authichain.com/api/x402/signal', sku: 'alpha', interval: 'each call', note: 'x' },
});

// ---------------------------------------------------------------------------

test('canonical JSON sorts keys at every level and the hash commits to every field', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: null }], c: 'x' } }), '{"a":{"c":"x","d":[2,{"y":null,"z":1}]},"b":1}');
  const core = entryCore({ seq: 1, call_id: 'c', issued_at: 't', route: '/r', inputs: { a: 1 }, result: { b: 2 }, prev_hash: GENESIS_HASH });
  const h = entryHash(core);
  assert.match(h, /^[0-9a-f]{64}$/);
  for (const key of ['seq', 'call_id', 'issued_at', 'route', 'inputs', 'result', 'prev_hash']) {
    assert.notEqual(entryHash({ ...core, [key]: key === 'seq' ? 2 : { changed: true } }), h, `${key} is hashed`);
  }
});

test('chaining: each entry commits to the previous hash; tampering breaks the chain', { skip }, async () => {
  const { track } = makeTrack();
  const receipts = [];
  for (let i = 0; i < 4; i += 1) receipts.push(await track.append({ route: '/api/x402/signal', inputs: { i }, result: { i } }));
  assert.equal(receipts[0].prev_hash, GENESIS_HASH);
  for (let i = 1; i < receipts.length; i += 1) assert.equal(receipts[i].prev_hash, receipts[i - 1].hash);
  assert.deepEqual(receipts.map((r) => r.seq), [1, 2, 3, 4]);
  const page = await track.log({ cursor: 0, limit: 10 });
  const check = verifyChainLinks(page.entries);
  assert.equal(check.ok, true);
  assert.equal(check.head, receipts[3].hash);
  assert.equal(page.head.hash, receipts[3].hash);

  const tampered = page.entries.map((e) => ({ ...e }));
  tampered[1] = { ...tampered[1], result: { i: 99 } };
  assert.equal(verifyChainLinks(tampered).ok, false);
  const relinked = page.entries.filter((_, i) => i !== 2); // a dropped entry
  assert.equal(verifyChainLinks(relinked).ok, false);

  // Concurrent appends are serialized: no two entries share a prev_hash.
  const burst = await Promise.all(Array.from({ length: 5 }, (_, i) => track.append({ route: '/r', inputs: { burst: i }, result: {} })));
  const prevs = new Set(burst.map((r) => r.prev_hash));
  assert.equal(prevs.size, 5);
  assert.equal(verifyChainLinks((await track.log({ limit: 100 })).entries).ok, true);
});

test('signatures: Ed25519 over the hash, verifiable from /.well-known/jwks.json; unsigned mode says so', { skip }, async () => {
  const signed = makeTrack({ env: { SIGNAL_RECEIPT_PRIVATE_JWK: freshJwk() } });
  const r = await signed.track.append({ route: '/api/x402/token-verdict', inputs: { token: TOKEN_A }, result: { verdict: 'PASS' } });
  assert.equal(r.signed, true);
  assert.equal(r.signature.alg, 'EdDSA');
  const jwksRes = await handleTrackRecord(new Request('https://signal.authichain.com/.well-known/jwks.json'), signed.track);
  const jwks = await jwksRes.json();
  assert.equal(jwks.keys.length, 1);
  assert.equal(jwks.keys[0].kid, r.signature.kid);
  assert.equal(jwks.keys[0].d, undefined, 'private part never published');
  assert.deepEqual(await verifyReceipt(r, jwks), { ok: true, signed: true });
  const fromLog = (await signed.track.log()).entries[0];
  assert.deepEqual(await verifyReceipt(fromLog, jwks), { ok: true, signed: true });
  // A forged result fails the hash; a re-hashed forgery fails the signature.
  const forged = { ...r, result: { verdict: 'FAIL' } };
  assert.equal((await verifyReceipt(forged, jwks)).ok, false);
  const rehashed = { ...forged, hash: entryHash(entryCore(forged)) };
  assert.deepEqual(await verifyReceipt(rehashed, jwks), { ok: false, reason: 'bad signature' });

  // Upstream JWKS keys are merged, ours kept.
  const merged = await (await handleTrackRecord(new Request('https://signal.authichain.com/.well-known/jwks.json'), signed.track, {
    upstreamJwks: async () => Response.json({ keys: [{ kid: 'other', kty: 'OKP', crv: 'Ed25519', x: 'AA' }] }),
  })).json();
  assert.deepEqual(merged.keys.map((k) => k.kid), ['other', r.signature.kid]);

  // No secret: logged and chained, unsigned, and every public view says why.
  const unsigned = makeTrack();
  const u = await unsigned.track.append({ route: '/api/x402/signal', inputs: {}, result: {} });
  assert.equal(u.signed, false);
  assert.equal(u.signature, null);
  const summary = await unsigned.track.summary();
  assert.equal(summary.signing.signed, false);
  assert.match(summary.signing.reason, /SIGNAL_RECEIPT_PRIVATE_JWK is not set/);
  assert.equal(summary.calls.total, 1);
  assert.deepEqual((await unsigned.track.jwks()).keys, []);
  assert.deepEqual(await verifyReceipt(u, { keys: [] }), { ok: true, signed: false });

  // Broken secrets never throw.
  assert.equal((await loadSigner('not json')).signed, false);
  assert.equal((await loadSigner('{"kty":"EC"}')).signed, false);
  const other = JSON.parse(freshJwk());
  const mismatched = JSON.stringify({ ...JSON.parse(freshJwk()), x: other.x });
  assert.equal((await loadSigner(mismatched)).signed, false);
});

test('scoring rule: published, and hit/miss/move as stated', () => {
  assert.match(SCORING_RULE, /hit when move > 0/);
  assert.match(SCORING_RULE, /hit when move > -50%/);
  assert.equal(isHit('signal_top', 0.01), true);
  assert.equal(isHit('signal_top', 0), false);
  assert.equal(isHit('signal_top', -0.2), false);
  assert.equal(isHit('signal_top', null), false, 'no price = miss');
  assert.equal(isHit('verdict_pass', -0.49), true);
  assert.equal(isHit('verdict_pass', -0.5), false);
  assert.equal(isHit('verdict_pass', null), false);
  assert.equal(moveFrom(2, 3), 0.5);
  assert.equal(moveFrom(0, 3), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  const stats = horizonStats([
    { status: 'priced', move: 0.2, hit: 1 }, { status: 'priced', move: -0.3, hit: 0 },
    { status: 'no_price', move: null, hit: 0 }, { status: 'missed_window', move: null, hit: null },
  ]);
  assert.equal(stats.resolved, 3);
  assert.equal(stats.hits, 1);
  assert.equal(stats.hit_rate, 1 / 3);
  assert.equal(stats.worst_drawdown, -0.3);
  assert.equal(stats.missed_window, 1);
});

test('what gets scored: signal rank 1 with an address, PASS verdicts only', () => {
  const url = new URL('https://signal.authichain.com/api/x402/signal');
  const d = describePaidAnswer('/api/x402/signal', url, signalAnswer());
  assert.equal(d.scoreKind, 'signal_top');
  assert.equal(d.scoreToken, TOKEN_A);
  assert.equal(d.result.ranked[0].rank, 1);
  assert.equal(JSON.stringify(d).includes('0x2222'), false, 'payer is not logged');
  assert.equal(JSON.stringify(d).includes('0xabc'), false, 'tx is not logged');

  const tape = rankedFromSignal({ status: 'DISCOVERY', tape: [{ symbol: 'AAA', spike: 4, lp: 9000 }, { symbol: 'BBB', spike: 2 }], watch: { symbol: 'bbb', tokenAddress: TOKEN_B } });
  assert.deepEqual(tape.map((r) => [r.rank, r.symbol, r.tokenAddress]), [[1, 'AAA', null], [2, 'BBB', TOKEN_B]]);
  const disc = describePaidAnswer('/api/x402/signal', url, { sku: 'discovery', signal: { status: 'DISCOVERY', tape: [{ symbol: 'AAA' }] } });
  assert.equal(disc.scoreKind, null);
  assert.equal(disc.unscoredReason, 'top_rank_has_no_address');

  const vurl = new URL(`https://signal.authichain.com/api/x402/token-verdict?token=${TOKEN_A.toUpperCase().replace('0X', '0x')}`);
  const pass = describePaidAnswer('/api/x402/token-verdict', vurl, { sku: 'verdict', verdict: { token: TOKEN_A, verdict: 'PASS', badge: 'ok' } });
  assert.equal(pass.scoreKind, 'verdict_pass');
  const fail = describePaidAnswer('/api/x402/token-verdict', vurl, { sku: 'verdict', verdict: { token: TOKEN_A, verdict: 'FAIL' } });
  assert.equal(fail.scoreKind, null);
  assert.equal(fail.unscoredReason, 'verdict_not_pass');
});

test('scheduled scorer: baseline, horizons, no-price misses, missed windows, never edits, bounded batches', { skip }, async () => {
  const clock = { t: Date.parse('2026-12-25T12:00:00Z') };
  const prices = { [TOKEN_A]: 1.0, [TOKEN_B]: 2.0 };
  const { track, feed } = makeTrack({ clock, prices });
  const url = new URL('https://signal.authichain.com/api/x402/signal');
  const a = await track.append({ route: '/api/x402/signal', ...describePaidAnswer('/api/x402/signal', url, signalAnswer(TOKEN_A)) });
  const b = await track.append({ route: '/api/x402/token-verdict', inputs: { token: TOKEN_B }, result: { verdict: 'PASS' }, scoreToken: TOKEN_B, scoreKind: 'verdict_pass' });
  const late = await track.append({ route: '/api/x402/signal', ...describePaidAnswer('/api/x402/signal', url, signalAnswer('0x' + 'dd'.repeat(20))) });

  // Baselines: A and B priced right after the call; the third has no pair.
  await track.captureBaseline(a.call_id, TOKEN_A);
  let r = await track.scoreDue();
  assert.equal(r.baselines, 1, JSON.stringify(r)); // B (A already has one); late token unpriced, retried later
  clock.t += 11 * 60 * 1000;
  r = await track.scoreDue();
  assert.equal(r.no_baseline, 1, 'past the 10-minute window: not scored');

  // 1h: A up (hit), B down 60% (PASS miss: rugged).
  prices[TOKEN_A] = 1.1;
  prices[TOKEN_B] = 0.8;
  clock.t = Date.parse('2026-12-25T13:05:00Z');
  r = await track.scoreDue();
  assert.equal(r.priced, 2, JSON.stringify(r));
  let page = await track.log();
  const byId = Object.fromEntries(page.entries.map((e) => [e.call_id, e]));
  assert.equal(byId[a.call_id].outcomes['1h'].hit, true);
  assert.ok(Math.abs(byId[a.call_id].outcomes['1h'].move - 0.1) < 1e-9);
  assert.equal(byId[b.call_id].outcomes['1h'].hit, false);
  assert.equal(byId[late.call_id].outcomes.baseline.status, 'no_baseline');
  assert.equal(byId[late.call_id].outcomes['1h'], undefined);

  // Never edits: a second write for the same horizon is ignored.
  track.recordOutcome(a.call_id, '1h', { status: 'priced', priceUsd: 0.1, move: -0.9, hit: false });
  page = await track.log();
  assert.equal(page.entries.find((e) => e.call_id === a.call_id).outcomes['1h'].hit, true);
  r = await track.scoreDue();
  assert.equal(r.priced + r.no_price + r.missed_window, 0, 'nothing re-scored');

  // 24h: A delisted (no price = miss); B priced.
  delete prices[TOKEN_A];
  clock.t = Date.parse('2026-12-26T12:10:00Z');
  r = await track.scoreDue();
  assert.equal(r.no_price, 1);
  assert.equal(r.priced, 1);
  // 7d: scorer down for days -> missed_window, never a stale price.
  clock.t = Date.parse('2027-01-02T12:00:00Z') + 13 * HOUR_MS;
  const fetchesBefore = feed.calls.length;
  r = await track.scoreDue();
  assert.equal(r.missed_window, 2);
  assert.equal(feed.calls.length, fetchesBefore, 'no price read for a missed window');

  const s = await track.summary();
  assert.equal(s.calls.total, 3);
  assert.equal(s.horizons['1h'].resolved, 2);
  assert.equal(s.horizons['1h'].hit_rate, 0.5);
  assert.equal(s.horizons['24h'].misses >= 1, true);
  assert.equal(s.horizons['7d'].missed_window, 2);
  assert.ok(s.last_losses.length >= 2);
  assert.ok(s.last_losses.every((l) => l.receipt.hash && l.receipt.route), 'losses in full');
  assert.equal(s.log.head_hash, late.hash);
  assert.match(s.disclaimer, /Paper signal, not financial advice; no order is placed\./);

  // Price source down: nothing recorded, retried next run.
  const { track: t2 } = makeTrack({ clock: { t: Date.now() } });
  t2.fetchImpl = async () => new Response('down', { status: 503 });
  await t2.append({ route: '/r', inputs: {}, result: {}, scoreToken: TOKEN_A, scoreKind: 'signal_top' });
  const down = await t2.scoreDue();
  assert.match(down.priceError, /503/);
  assert.equal((await t2.log()).entries[0].outcomes.baseline, undefined);
});

test('scheduled scorer stays bounded per run', { skip }, async () => {
  const clock = { t: Date.parse('2026-12-25T12:00:00Z') };
  const tokens = Array.from({ length: 50 }, (_, i) => `0x${i.toString(16).padStart(40, '0')}`);
  const prices = Object.fromEntries(tokens.map((t) => [t, 1]));
  const { track, feed } = makeTrack({ clock, prices });
  for (const t of tokens) await track.append({ route: '/r', inputs: {}, result: {}, scoreToken: t, scoreKind: 'signal_top' });
  const r = await track.scoreDue();
  assert.equal(r.baselines, 20);
  assert.equal(feed.calls.length, 1, 'one price request per run');
  assert.ok(feed.calls[0].split('/').pop().split(',').length <= 30);
});

test('log pagination: cursor is the last seq seen, limit clamped to 1..100', { skip }, async () => {
  const { track } = makeTrack();
  for (let i = 0; i < 7; i += 1) await track.append({ route: '/r', inputs: { i }, result: {} });
  const p1 = await track.log({ cursor: 0, limit: 3 });
  assert.deepEqual(p1.entries.map((e) => e.seq), [1, 2, 3]);
  assert.equal(p1.next_cursor, 3);
  const p2 = await track.log({ cursor: p1.next_cursor, limit: 3 });
  assert.deepEqual(p2.entries.map((e) => e.seq), [4, 5, 6]);
  const p3 = await track.log({ cursor: p2.next_cursor, limit: 3 });
  assert.deepEqual(p3.entries.map((e) => e.seq), [7]);
  assert.equal(p3.next_cursor, null);
  assert.equal(verifyChainLinks([...p1.entries, ...p2.entries, ...p3.entries]).ok, true);
  assert.equal(verifyChainLinks(p2.entries, { startPrev: p1.entries[2].hash }).ok, true);
  assert.equal((await track.log({ limit: 0 })).limit, 1);
  assert.equal((await track.log({ limit: 5000 })).limit, 100);
  assert.equal((await track.log({ cursor: 'junk' })).cursor, 0);
  const res = await handleTrackRecord(new Request('https://signal.authichain.com/track-record/log?cursor=5&limit=1'), track);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).entries.map((e) => e.seq), [6]);
  const post = await handleTrackRecord(new Request('https://signal.authichain.com/track-record', { method: 'POST' }), track);
  assert.equal(post.status, 405);
});

test('paid answers keep their body, status and headers; the receipt rides in headers only', { skip }, async () => {
  const { track } = makeTrack({ env: { SIGNAL_RECEIPT_PRIVATE_JWK: freshJwk() } });
  const bodyText = JSON.stringify(signalAnswer(), null, 2);
  const serverHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'payment-response': 'eyJzdWNjZXNzIjp0cnVlfQ==' };
  const pending = [];
  const out = await track.recordPaid(
    new Request('https://signal.authichain.com/api/x402/signal'),
    new Response(bodyText, { status: 200, headers: serverHeaders }),
    { waitUntil: (p) => pending.push(p) },
  );
  assert.equal(out.status, 200);
  assert.equal(await out.clone().text(), bodyText, 'body byte-for-byte');
  for (const [k, v] of Object.entries(serverHeaders)) assert.equal(out.headers.get(k), v, k);
  const receipt = JSON.parse(Buffer.from(out.headers.get(RECEIPT_HEADER), 'base64url').toString('utf8'));
  assert.equal(receipt.hash, out.headers.get(RECEIPT_HASH_HEADER));
  assert.equal(out.headers.get(RECEIPT_URL_HEADER), 'https://signal.authichain.com/track-record/log?cursor=0&limit=1');
  assert.equal(receipt.route, '/api/x402/signal');
  assert.equal(receipt.result.ranked[0].tokenAddress, TOKEN_A);
  assert.deepEqual(await verifyReceipt(receipt, await track.jwks()), { ok: true, signed: true });
  assert.equal(pending.length, 1, 'baseline price read after the answer, not before it');
  await Promise.all(pending);

  // Not a successful paid answer: untouched, nothing logged.
  const quote = new Response('{"x402Version":2}', { status: 402, headers: { 'content-type': 'application/json' } });
  assert.equal(await track.recordPaid(new Request('https://signal.authichain.com/api/x402/signal'), quote), quote);
  const free = new Response('{}', { status: 200, headers: { 'payment-response': 'x' } });
  assert.equal(await track.recordPaid(new Request('https://signal.authichain.com/api/state'), free), free);
  const stale = new Response('{"error":"stale_tape","charged":false}', { status: 503 });
  assert.equal(await track.recordPaid(new Request('https://signal.authichain.com/api/x402/token-verdict?token=0x1'), stale), stale);
  assert.equal((await track.summary()).calls.total, 1);

  // A body the track record cannot read still reaches the buyer unchanged.
  const odd = await track.recordPaid(new Request('https://signal.authichain.com/api/x402/signal'), new Response('not json', { status: 200, headers: { 'payment-response': 'x' } }));
  assert.equal(await odd.text(), 'not json');
  assert.equal(odd.headers.get(RECEIPT_HEADER), null);
});

test('discovery documents link the free track record and keep every existing field', async () => {
  const base = 'https://signal.authichain.com';
  const card = { name: 'AuthiChain Signal', skills: [{ id: 'x' }], capabilities: { extensions: [] } };
  const res = await withTrackRecordLinks(new Request(`${base}/.well-known/agent.json`), Response.json(card), { base, isAgentCardPath: (p) => p === '/.well-known/agent.json' });
  const out = await res.json();
  for (const k of Object.keys(card)) assert.deepEqual(out[k], card[k]);
  assert.equal(out.trackRecord.url, `${base}/track-record`);
  assert.equal(out.trackRecord.paid, false);
  const x402 = await (await withTrackRecordLinks(new Request(`${base}/.well-known/x402`), Response.json({ resources: ['a'] }), { base })).json();
  assert.deepEqual(x402.resources, ['a']);
  assert.equal(x402.trackRecord.jwks, `${base}/.well-known/jwks.json`);
  const llms = await (await withTrackRecordLinks(new Request(`${base}/llms.txt`), new Response('# Signal\n\nbody\n'), { base })).text();
  assert.ok(llms.startsWith('# Signal\n\nbody\n'));
  assert.match(llms, /## Track record \(free, optional\)/);
  assert.match(llms, /Paper signal, not financial advice; no order is placed\./);
  const other = Response.json({ a: 1 });
  assert.equal(await withTrackRecordLinks(new Request(`${base}/api/state`), other, { base }), other);
});

test('append-only: no UPDATE or DELETE touches the track-record tables', () => {
  const src = fs.readFileSync(path.join(WORKER_DIR, 'src', 'track-record.mjs'), 'utf8');
  assert.doesNotMatch(src, /\bUPDATE\s+track_/i);
  assert.doesNotMatch(src, /\bDELETE\s+FROM\s+track_/i);
  assert.doesNotMatch(src, /INSERT\s+OR\s+REPLACE/i);
  assert.match(src, /INSERT OR IGNORE INTO track_outcomes/);
});
