// 2026-12-11 "Prevent outages": Coinbase CDP status reported on its own, the
// validateCdp swallow, the alive=false hours, signal missing from re-indexing and
// the agent-bazaar 5xx loop. Every fetch here is an injected fake or a loopback
// server: no live host is contacted. No price, rail, payTo, offer or settlement
// behavior is exercised or changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import {
  AGENT_BAZAAR_BACKOFF_CAP_MS,
  CDP_MERCHANT_URL,
  CDP_ROW_STALE_MS,
  attemptAgentBazaarSync,
  bazaarBodySnippet,
  cdpAbsent,
  cdpMerchantUrl,
  cdpValidateOutcome,
  createTickGuard,
  describeListing,
  fetchCdpMerchant,
  isBazaarBackoffStatus,
  nextAgentBazaarStamp,
  parseCdpMerchant,
  publishedCdpRow,
  runCdpValidate,
  sanitizeCdpRow,
} from '../src/listing-health.mjs';
import {
  AGENT_BAZAAR_COOLDOWN_MS,
  agentBazaarNeedsSubmit,
  agentBazaarSubmitAllowed,
  listingKeepResources,
  needsBazaarIndex,
  paymentHealth,
  publishedBazaarRow,
  skipIdleSignalIndex,
} from '../src/x402.mjs';

const PAYTO = '0x5db511706FB6317cd23A7655F67450c5AC6e6AA2';
const NOW = Date.parse('2026-12-11T16:00:00.000Z');
const res = (status, body, { json = true } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Map(),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  json: async () => {
    if (!json) throw new SyntaxError('Unexpected token e');
    return typeof body === 'string' ? JSON.parse(body) : body;
  },
});

// ---- (a) CDP status parsing and separate health surfacing -------------------

test('cdpMerchantUrl builds the read-only GET for the configured payTo and refuses junk', () => {
  assert.equal(cdpMerchantUrl(PAYTO), `${CDP_MERCHANT_URL}?payTo=${PAYTO}`);
  assert.equal(CDP_MERCHANT_URL, 'https://api.cdp.coinbase.com/platform/v2/x402/discovery/merchant');
  for (const bad of ['', null, undefined, '0x123', 'not-an-address', `${PAYTO}&x=1`, `${PAYTO} `.repeat(2)]) {
    assert.equal(cdpMerchantUrl(bad), null, String(bad));
  }
});

test('parseCdpMerchant: the 2026-12-11 answer (200, total 0) is listed:false with no error', () => {
  const row = parseCdpMerchant({ httpStatus: 200, json: { pagination: { limit: 20, offset: 0, total: 0 }, payTo: PAYTO, resources: [], x402Version: 2 }, at: '2026-12-11T09:05:00.000Z' });
  assert.equal(row.listed, false);
  assert.equal(row.total, 0);
  assert.deepEqual(row.resources, []);
  assert.equal(row.signalListed, null);
  assert.equal(row.httpStatus, 200);
  assert.equal(row.error, null);
  assert.equal(row.source, 'listing-keep');
  assert.equal(row.at, '2026-12-11T09:05:00.000Z');
  assert.equal(cdpAbsent(row), true);
});

test('parseCdpMerchant: listed rows report total, resource urls and signalListed', () => {
  const both = parseCdpMerchant({ httpStatus: 200, json: { pagination: { total: 2 }, resources: [{ resource: 'https://signal.authichain.com/api/x402/signal' }, { resource: 'https://signal.authichain.com/api/x402/pass' }] } });
  assert.equal(both.listed, true);
  assert.equal(both.total, 2);
  assert.equal(both.signalListed, true);
  assert.equal(cdpAbsent(both), false);
  const noSignal = parseCdpMerchant({ httpStatus: 200, json: { pagination: { total: 1 }, resources: [{ resource: 'https://signal.authichain.com/api/x402/pass' }] } });
  assert.equal(noSignal.listed, true);
  assert.equal(noSignal.signalListed, false);
  assert.equal(cdpAbsent(noSignal), true);
  const many = parseCdpMerchant({ httpStatus: 200, json: { pagination: { total: 40 }, resources: Array.from({ length: 40 }, (_, i) => ({ resource: `https://x.example/${i}` })) } });
  assert.equal(many.resources.length, 10);
});

test('parseCdpMerchant: unreachable or malformed CDP is listed:false with error, never throws', () => {
  const down = parseCdpMerchant({ error: 'fetch failed: ECONNRESET' });
  assert.equal(down.listed, false);
  assert.equal(down.total, null);
  assert.equal(down.httpStatus, null);
  assert.match(down.error, /ECONNRESET/);
  assert.equal(cdpAbsent(down), false, 'unreachable is unknown, not absent');
  const five = parseCdpMerchant({ httpStatus: 503, json: null });
  assert.equal(five.listed, false);
  assert.equal(five.httpStatus, 503);
  assert.equal(five.error, 'http_503');
  const garbled = parseCdpMerchant({ httpStatus: 200, json: { hello: 'world' } });
  assert.equal(garbled.listed, false);
  assert.equal(garbled.error, 'unexpected_response');
  assert.doesNotThrow(() => parseCdpMerchant());
  assert.doesNotThrow(() => parseCdpMerchant({ json: 'nope', httpStatus: 'x' }));
});

test('fetchCdpMerchant sends one GET to the CDP merchant url and survives a throwing fetch', async () => {
  const calls = [];
  const row = await fetchCdpMerchant({
    payTo: PAYTO,
    now: () => '2026-12-11T09:05:00.000Z',
    fetchImpl: async (url, init) => { calls.push({ url, method: init.method }); return res(200, { pagination: { total: 0 }, resources: [] }); },
  });
  assert.deepEqual(calls, [{ url: `${CDP_MERCHANT_URL}?payTo=${PAYTO}`, method: 'GET' }]);
  assert.equal(row.listed, false);
  const boom = await fetchCdpMerchant({ payTo: PAYTO, fetchImpl: async () => { throw new Error('getaddrinfo ENOTFOUND api.cdp.coinbase.com'); } });
  assert.equal(boom.listed, false);
  assert.match(boom.error, /ENOTFOUND/);
  const badJson = await fetchCdpMerchant({ payTo: PAYTO, fetchImpl: async () => res(200, 'oops', { json: false }) });
  assert.equal(badJson.listed, false);
  const none = await fetchCdpMerchant({ payTo: 'junk', fetchImpl: async () => { throw new Error('must not be called'); } });
  assert.equal(none, null);
});

const healthArgs = (extra = {}) => ({
  payTo: PAYTO,
  facilitatorUrl: 'https://facilitator.payai.network',
  hasSetup: false,
  lastRejection: null,
  bind: '127.0.0.1:3099',
  version: '2.2.8-paper',
  publicUrl: 'https://signal.authichain.com',
  catalog: { listed: true, source: 'listing-keep' },
  ...extra,
});

test('health: PayAI listed:true never masks CDP listed:false', () => {
  const cdp = parseCdpMerchant({ httpStatus: 200, json: { pagination: { total: 0 }, resources: [] }, at: new Date(NOW - 60_000).toISOString(), validate: { status: 401 } });
  const health = paymentHealth(healthArgs({ cdpCatalog: cdp }));
  assert.equal(health.bazaar.listing.listed, true, 'PayAI view unchanged');
  assert.equal(health.bazaar.cdp.listed, false);
  assert.equal(health.bazaar.cdp.total, 0);
  assert.equal(health.bazaar.cdp.httpStatus, 200);
  assert.equal(health.bazaar.cdp.validateStatus, 401);
  assert.equal(health.bazaar.cdp.source, 'listing-keep');
  assert.ok(Number.isFinite(health.bazaar.cdp.ageSec));
});

test('health: bazaar.cdp is null until listing-keep reports and existing fields are untouched', () => {
  const plain = paymentHealth(healthArgs());
  assert.equal(plain.bazaar.cdp, null);
  assert.equal(plain.bazaar.listing.listed, true);
  assert.equal(plain.bazaar.resource, 'https://signal.authichain.com/api/x402/signal');
});

test('publishedCdpRow flags a row listing-keep stopped refreshing', () => {
  const fresh = publishedCdpRow({ at: new Date(NOW - 60_000).toISOString(), listed: true }, NOW);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.ageSec, 60);
  const old = publishedCdpRow({ at: new Date(NOW - CDP_ROW_STALE_MS - 1000).toISOString(), listed: true }, NOW);
  assert.equal(old.stale, true);
  assert.equal(publishedCdpRow({ at: 'garbage' }, NOW).stale, true);
  assert.equal(publishedCdpRow(null, NOW), null);
});

test('sanitizeCdpRow keeps known keys, bounds sizes and rejects rows without a time', () => {
  assert.equal(sanitizeCdpRow(null), null);
  assert.equal(sanitizeCdpRow({ listed: true }), null);
  const row = sanitizeCdpRow({
    at: '2026-12-11T09:05:00.000Z', listed: 'yes', total: '3', resources: Array.from({ length: 30 }, (_, i) => `u${i}`.padEnd(500, 'x')),
    signalListed: 'true', httpStatus: '200', error: 'e'.repeat(500), validateStatus: 401, validateError: null, source: 'attacker', extra: 'dropped', secret: 'x',
  });
  assert.equal(row.listed, false, 'only a real boolean true counts');
  assert.equal(row.total, 3);
  assert.equal(row.resources.length, 10);
  assert.ok(row.resources.every((r) => r.length <= 200));
  assert.equal(row.signalListed, null);
  assert.equal(row.httpStatus, 200);
  assert.equal(row.error.length, 80);
  assert.equal(row.source, 'listing-keep');
  assert.equal('extra' in row, false);
  assert.equal('secret' in row, false);
});

// ---- (b) validateCdp is no longer silent ------------------------------------

test('runCdpValidate returns and traces the status of a 4xx/5xx instead of swallowing it', async () => {
  const lines = [];
  const outcome = await runCdpValidate({
    resource: 'https://signal.authichain.com/api/x402/signal',
    trace: (l) => lines.push(l),
    fetchImpl: async () => res(401, { error: 'unauthorized: missing bearer' }),
  });
  assert.equal(outcome.status, 401);
  assert.equal(outcome.error, null);
  assert.match(outcome.detail, /unauthorized/);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /cdp validate https:\/\/signal\.authichain\.com\/api\/x402\/signal status=401/);
});

test('runCdpValidate traces a network error and a 200 and never throws', async () => {
  const lines = [];
  const errored = await runCdpValidate({ resource: 'r', trace: (l) => lines.push(l), fetchImpl: async () => { throw new Error('socket hang up'); } });
  assert.equal(errored.status, null);
  assert.match(errored.error, /socket hang up/);
  assert.match(lines[0], /error=socket hang up/);
  const ok = await runCdpValidate({ resource: 'r', trace: (l) => lines.push(l), fetchImpl: async () => res(200, { ok: true }) });
  assert.equal(ok.status, 200);
  assert.match(lines[1], /status=200 error= detail=$/);
  const throwingTrace = await runCdpValidate({ resource: 'r', trace: () => { throw new Error('disk full'); }, fetchImpl: async () => res(200, {}) });
  assert.equal(throwingTrace.status, 200, 'a failing trace must not break the loop');
});

test('cdpValidateOutcome clips long detail to one line', () => {
  const o = cdpValidateOutcome({ status: 500, body: `line1\nline2\t${'z'.repeat(300)}` });
  assert.equal(o.detail.length, 80);
  assert.equal(/[\r\n\t]/.test(o.detail), false);
});

// ---- (c) alive=false root cause ---------------------------------------------

test('describeListing shows the facilitator probe next to the origin probe', () => {
  const line = describeListing(
    { listed: true, alive: false, lastProbe: { at: '2026-12-11T04:56:48.457Z', status: 'down', httpStatus: 530 } },
    { httpStatus: 402, status: 'alive' },
  );
  assert.equal(line, 'facilitatorProbe=down/530@2026-12-11T04:56:48.457Z origin=402');
  assert.equal(describeListing({ listed: false }, null), 'facilitatorProbe=none origin=none');
});

test('health keeps the facilitator-side probe when the shop probe is overlaid on lastProbe', () => {
  const row = publishedBazaarRow({
    listed: true,
    lastProbe: { at: '2026-12-11T04:56:48.457Z', status: 'down', httpStatus: 530 },
    shopProbe: { at: '2026-12-11T16:41:58.234Z', httpStatus: 402, status: 'alive', amount: '10000' },
  });
  assert.equal(row.lastProbe.status, 'alive', 'display overlay is unchanged');
  assert.equal(row.lastProbe.httpStatus, 402);
  assert.deepEqual(row.facilitatorProbe, { at: '2026-12-11T04:56:48.457Z', status: 'down', httpStatus: 530 });
  const same = publishedBazaarRow({ lastProbe: { at: 'x', status: 'alive', httpStatus: 402 }, shopProbe: { httpStatus: 402, status: 'alive' } });
  assert.equal('facilitatorProbe' in same, false, 'nothing is added when they agree');
});

// ---- (d) /api/x402/signal is re-indexed ---------------------------------------

test('signal at the idle price is skipped only while its listing is healthy', () => {
  const idle = { path: '/api/x402/signal', amount: '10000', advertised: '10000' };
  // callers that pass no listing keep the old answer (existing behavior)
  assert.equal(skipIdleSignalIndex(idle), true);
  // healthy listing: still skipped (no spam)
  assert.equal(skipIdleSignalIndex({ ...idle, listing: { listed: true, alive: true } }), true);
  // the 2026-12-11 state: PayAI last probe down/530 so alive=false. Must not skip.
  assert.equal(skipIdleSignalIndex({ ...idle, listing: { listed: true, alive: false } }), false);
  assert.equal(skipIdleSignalIndex({ ...idle, listing: { listed: false, alive: false } }), false);
  assert.equal(skipIdleSignalIndex({ ...idle, advertised: null, listing: { listed: true, alive: false } }), false);
  // other paths and amounts are unchanged
  assert.equal(skipIdleSignalIndex({ path: '/api/x402/discovery', amount: '10000', advertised: '10000', listing: { listed: true, alive: true } }), false);
  assert.equal(skipIdleSignalIndex({ path: '/api/x402/signal', amount: '50000', advertised: '50000', listing: { listed: true, alive: true } }), false);
  assert.equal(skipIdleSignalIndex({ path: '/api/x402/signal', amount: '10000', advertised: '50000', listing: { listed: true, alive: true } }), false);
});

test('an idle shop with a down signal probe re-indexes signal alongside discovery and pass', () => {
  const resources = listingKeepResources({ hasSetup: false, passActive: false, signalAmount: '10000' });
  assert.deepEqual(resources.map((r) => r.path), ['/api/x402/discovery', '/api/x402/signal', '/api/x402/pass']);
  const stale = { listed: true, alive: false };
  const picked = resources.filter((r) => {
    const skip = skipIdleSignalIndex({ path: r.path, amount: r.amount, advertised: r.amount, listing: stale });
    return !skip && needsBazaarIndex(stale, { liveAmount: r.amount, listedAmount: r.amount });
  });
  assert.deepEqual(picked.map((r) => r.path), ['/api/x402/discovery', '/api/x402/signal', '/api/x402/pass']);
  const healthy = { listed: true, alive: true };
  const quiet = resources.filter((r) => {
    const skip = skipIdleSignalIndex({ path: r.path, amount: r.amount, advertised: r.amount, listing: healthy });
    return !skip && needsBazaarIndex(healthy, { liveAmount: r.amount, listedAmount: r.amount });
  });
  assert.deepEqual(quiet, [], 'healthy listings are not re-indexed');
  // prices come from the existing quote functions and are untouched
  assert.deepEqual(resources.map((r) => r.amount), ['10000', '10000', '100000']);
});

test('tick guard skips overlapping ticks, frees itself after maxMs and survives a throw', async () => {
  let t = 0;
  const guard = createTickGuard({ maxMs: 1000, now: () => t });
  let release;
  const first = guard.run(() => new Promise((r) => { release = r; }));
  assert.equal(guard.busy, true);
  assert.equal(await guard.run(async () => { throw new Error('must not run'); }), 'skipped');
  t = 999;
  assert.equal(await guard.run(async () => {}), 'skipped');
  t = 1001;
  assert.equal(guard.busy, false, 'a hung tick no longer blocks after maxMs');
  assert.equal(await guard.run(async () => {}), 'ran');
  release();
  assert.equal(await first, 'ran');
  const seen = [];
  assert.equal(await guard.run(async () => { throw new Error('boom'); }, (e) => seen.push(e.message)), 'error');
  assert.deepEqual(seen, ['boom']);
  assert.equal(await guard.run(async () => {}), 'ran', 'guard is free after an error');
  assert.equal(await guard.run(async () => { throw new Error('x'); }, () => { throw new Error('reporter'); }), 'error');
});

// ---- (e) agent-bazaar 5xx handling -------------------------------------------

test('nextAgentBazaarStamp backs off 3,6,12,24,48 then 60 minutes on 5xx and resets on success', () => {
  let stamp = {};
  const minutes = [];
  for (let i = 0; i < 8; i += 1) {
    const next = nextAgentBazaarStamp({ status: 500, prior: stamp });
    minutes.push(next.cooldownMs / 60000);
    stamp = next;
  }
  assert.deepEqual(minutes, [3, 6, 12, 24, 48, 60, 60, 60]);
  assert.equal(AGENT_BAZAAR_BACKOFF_CAP_MS, 60 * 60 * 1000);
  const ok = nextAgentBazaarStamp({ status: 200, prior: stamp });
  assert.equal(ok.cooldownMs, AGENT_BAZAAR_COOLDOWN_MS);
  assert.equal(ok.consecutiveFail, 0);
  const err = nextAgentBazaarStamp({ status: 'error', prior: { consecutiveFail: 1 } });
  assert.equal(err.cooldownMs, 6 * 60 * 1000);
  const client = nextAgentBazaarStamp({ status: 400, prior: { consecutiveFail: 3 } });
  assert.equal(client.cooldownMs, AGENT_BAZAAR_COOLDOWN_MS);
  assert.equal(client.consecutiveFail, 0);
});

test('nextAgentBazaarStamp keeps the existing 429 rule', () => {
  assert.equal(nextAgentBazaarStamp({ status: 429, prior: {}, retryAfterMs: 90_000 }).cooldownMs, 90_000);
  assert.equal(nextAgentBazaarStamp({ status: 429, prior: {} }).cooldownMs, AGENT_BAZAAR_COOLDOWN_MS);
  const second = nextAgentBazaarStamp({ status: 429, prior: { consecutive429: 1 } });
  assert.equal(second.cooldownMs, 15 * 60 * 1000);
  assert.equal(second.consecutive429, 2);
  assert.equal(second.consecutiveFail, 0);
});

test('agentBazaarSubmitAllowed honors a 5xx backoff longer than 3 minutes', () => {
  const want = { amount: '10000' };
  const stamp = { at: 1_000, status: 500, cooldownMs: 24 * 60 * 1000 };
  assert.equal(agentBazaarSubmitAllowed(stamp, want, 1_000 + AGENT_BAZAAR_COOLDOWN_MS), false, 'the old code allowed a retry here');
  assert.equal(agentBazaarSubmitAllowed(stamp, want, 1_000 + 24 * 60 * 1000 - 1), false);
  assert.equal(agentBazaarSubmitAllowed(stamp, want, 1_000 + 24 * 60 * 1000), true);
  assert.equal(agentBazaarSubmitAllowed({ at: 1_000, status: 'error', cooldownMs: 6 * 60 * 1000 }, want, 1_000 + 5 * 60 * 1000), false);
  // a non-backoff status is still capped at 3 minutes
  assert.equal(agentBazaarSubmitAllowed({ at: 1_000, status: 200, cooldownMs: 60 * 60 * 1000 }, want, 1_000 + AGENT_BAZAAR_COOLDOWN_MS), true);
  assert.equal(isBazaarBackoffStatus(502), true);
  assert.equal(isBazaarBackoffStatus('503'), true);
  assert.equal(isBazaarBackoffStatus(404), false);
  assert.equal(isBazaarBackoffStatus(200), false);
});

const WANT = { resource: 'https://signal.authichain.com/api/x402/signal', amount: '10000' };

test('the 2026-12-11 upstream: search and submit both 500 with a non-JSON body are traced and back off', async () => {
  const lines = [];
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${new URL(url).pathname}`);
    return res(500, 'error code: 1101', { json: false });
  };
  const first = await attemptAgentBazaarSync({ fetchImpl, publicBase: 'https://signal.authichain.com', want: WANT, prior: {}, needsSubmit: agentBazaarNeedsSubmit, trace: (l) => lines.push(l), now: () => 5 });
  assert.equal(first.action, 'submitted');
  assert.deepEqual(calls, ['GET /discovery/search', 'POST /submit']);
  assert.equal(first.stamp.status, 500);
  assert.equal(first.stamp.cooldownMs, 3 * 60 * 1000);
  assert.equal(first.stamp.consecutiveFail, 1);
  assert.match(lines[0], /agent-bazaar search 500 body=error code: 1101/);
  assert.match(lines[1], /agent-bazaar submit 500 .*searchOk=false msg=error code: 1101$/, 'msg is no longer empty');
  const second = await attemptAgentBazaarSync({ fetchImpl, publicBase: 'https://signal.authichain.com', want: WANT, prior: first.stamp, needsSubmit: agentBazaarNeedsSubmit, trace: () => {}, now: () => 6 });
  assert.equal(second.stamp.cooldownMs, 6 * 60 * 1000);
  // and the next attempt is blocked until the backoff elapses
  assert.equal(agentBazaarSubmitAllowed({ ...second.stamp, at: 1_000 }, WANT, 1_000 + 5 * 60 * 1000), false);
});

test('agent-bazaar: healthy search with the resource listed makes no submit; a thrown submit backs off', async () => {
  const listed = [{ resource: WANT.resource, accepts: [{ amount: '10000' }], verified: true }];
  const calls = [];
  const noop = await attemptAgentBazaarSync({
    fetchImpl: async (url, init = {}) => { calls.push(init.method || 'GET'); return res(200, { resources: listed }); },
    publicBase: 'https://signal.authichain.com', want: WANT, prior: {}, needsSubmit: agentBazaarNeedsSubmit, trace: () => {},
  });
  assert.equal(noop.action, 'noop');
  assert.equal(noop.stamp, null);
  assert.deepEqual(calls, ['GET']);
  const lines = [];
  const thrown = await attemptAgentBazaarSync({
    fetchImpl: async (url, init = {}) => {
      if (init.method === 'POST') throw new Error('The operation was aborted due to timeout');
      return res(200, { resources: [] });
    },
    publicBase: 'https://signal.authichain.com', want: WANT, prior: { consecutiveFail: 2 }, needsSubmit: agentBazaarNeedsSubmit, trace: (l) => lines.push(l),
  });
  assert.equal(thrown.action, 'error');
  assert.equal(thrown.stamp.status, 'error');
  assert.equal(thrown.stamp.cooldownMs, 12 * 60 * 1000);
  assert.match(lines[0], /agent-bazaar The operation was aborted/);
});

test('agent-bazaar: a clean submit resets the failure counter and posts the unchanged manifest url', async () => {
  let body = null;
  const out = await attemptAgentBazaarSync({
    fetchImpl: async (url, init = {}) => {
      if (init.method === 'POST') { body = JSON.parse(init.body); return res(200, { resourceCount: 3, host: 'signal.authichain.com' }); }
      return res(200, { resources: [] });
    },
    publicBase: 'https://signal.authichain.com', want: WANT, prior: { consecutiveFail: 4, consecutive429: 0 }, needsSubmit: agentBazaarNeedsSubmit, trace: () => {},
  });
  assert.deepEqual(body, { manifestUrl: 'https://signal.authichain.com/.well-known/x402.json' });
  assert.equal(out.stamp.status, 200);
  assert.equal(out.stamp.consecutiveFail, 0);
  assert.equal(out.stamp.cooldownMs, AGENT_BAZAAR_COOLDOWN_MS);
  assert.equal(bazaarBodySnippet('a\nb   c'), 'a b c');
});

// ---- route level: loopback server, no outside host ---------------------------

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function startShop(dir) {
  const probe = await listen(() => {});
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const base = `http://127.0.0.1:${port}`;
  const dead = 'http://127.0.0.1:9';
  const env = {
    PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, PORT: String(port), HOST: '127.0.0.1',
    BASE_RPC_URL: dead, X402_FACILITATOR_URL: dead, X402_RECEIVER: PAYTO, PAYAI_ENV_FILE: path.join(dir, 'none.env'),
    LM_STUDIO_URL: dead, CDP_API_KEY_ID: '', CDP_API_KEY_SECRET: '',
    CHAIN_FILE: path.join(dir, 'night-chain.jsonl'), BOOK_FILE: path.join(dir, 'night-book.json'), LOG_FILE: path.join(dir, 'log.txt'),
    STALE_TAPE_HOURS: '0', PUBLIC_BASE_URL: base,
  };
  const errs = [];
  const child = spawn(process.execPath, ['--import', path.resolve('test/fixtures/loopback-only.mjs'), path.resolve('src/server.mjs')], { cwd: dir, env, stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (c) => errs.push(String(c)));
  for (let i = 0; i < 100; i += 1) {
    try {
      const r = await fetch(`${base}/api/state`);
      if (r.ok) {
        return { base, async stop() { const done = new Promise((r2) => child.once('exit', r2)); child.kill('SIGTERM'); await done; } };
      }
    } catch { /* not up yet */ }
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  throw new Error(`server did not start: ${errs.join('').slice(0, 400)}`);
}

test('route: catalog-status stores the cdp row separately and /api/x402/health shows it beside PayAI listed:true', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-outage-'));
  const shop = await startShop(dir);
  try {
    const post = (body) => fetch(`${shop.base}/api/x402/catalog-status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const before = await (await fetch(`${shop.base}/api/x402/health`)).json();
    assert.equal(before.bazaar.cdp, null);
    // PayAI says listed (what listing-keep always published)
    const payai = await post({ resource: `${shop.base}/api/x402/signal`, source: 'listing-keep', listed: true, httpStatus: 200 });
    assert.equal(payai.status, 200);
    // CDP says nothing is listed
    const cdp = parseCdpMerchant({ httpStatus: 200, json: { pagination: { total: 0 }, resources: [] }, validate: { status: 400, error: null } });
    const posted = await post({ source: 'cdp-merchant', cdp });
    assert.equal(posted.status, 200);
    const health = await (await fetch(`${shop.base}/api/x402/health`)).json();
    assert.equal(health.bazaar.listing.listed, true);
    assert.equal(health.bazaar.cdp.listed, false);
    assert.equal(health.bazaar.cdp.total, 0);
    assert.equal(health.bazaar.cdp.httpStatus, 200);
    assert.equal(health.bazaar.cdp.validateStatus, 400);
    assert.equal(health.bazaar.cdp.stale, false);
    // a garbage cdp row is refused and the stored row is untouched
    const bad = await post({ source: 'cdp-merchant', cdp: { listed: true } });
    assert.equal(bad.status, 400);
    const after = await (await fetch(`${shop.base}/api/x402/health`)).json();
    assert.equal(after.bazaar.cdp.listed, false);
    // an unreachable CDP is recorded, not fatal
    const down = parseCdpMerchant({ error: 'fetch failed' });
    assert.equal((await post({ source: 'cdp-merchant', cdp: down })).status, 200);
    const afterDown = await (await fetch(`${shop.base}/api/x402/health`)).json();
    assert.equal(afterDown.bazaar.cdp.listed, false);
    assert.equal(afterDown.bazaar.cdp.error, 'fetch failed');
    assert.equal(afterDown.ok, true);
  } finally {
    await shop.stop();
  }
});
