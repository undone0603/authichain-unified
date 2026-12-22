// Read-only listing-health helpers for scripts/x402-listing-keep.mjs and
// /api/x402/health (2026-12-11 "Prevent outages"). No prices, rails, payTo,
// offers or settlement logic live here; nothing in this file moves money.
//
// What went wrong on 2026-12-11 and what these helpers answer:
//   1. health said bazaar.listing.listed=true while Coinbase CDP had 0 resources
//      for our payTo: listed came from PayAI only. cdpMerchant* report CDP
//      separately.
//   2. listing-keep's validateCdp swallowed every error: cdpValidateOutcome keeps
//      the status so it can be traced.
//   3. the agent-bazaar submit endpoint answered 500 (Cloudflare error 1101 body,
//      not JSON) 817 times at a fixed 3 minute cadence: nextAgentBazaarStamp backs
//      off exponentially on 5xx and errors, bazaarBodySnippet keeps the body.

export const CDP_MERCHANT_URL = 'https://api.cdp.coinbase.com/platform/v2/x402/discovery/merchant';
export const CDP_CHECK_MS = 5 * 60 * 1000;
export const CDP_ROW_STALE_MS = 15 * 60 * 1000;
export const SIGNAL_PATH = '/api/x402/signal';
const MAX_CDP_RESOURCES = 10;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const oneLineText = (value, max = 120) => String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// GET url for the CDP discovery lookup by merchant address. Returns null for a
// missing or malformed address so the caller never sends a junk query.
export function cdpMerchantUrl(payTo) {
  const address = String(payTo || '').trim();
  if (!ADDRESS.test(address)) return null;
  return `${CDP_MERCHANT_URL}?payTo=${address}`;
}

// Turn one CDP merchant lookup into the row published at /api/x402/health
// bazaar.cdp. Never throws. `listed` is true only for a clean 200 with
// pagination.total > 0; an unreachable or malformed answer is listed:false with
// `error` set, so a PayAI listed:true can never hide a CDP drop and a CDP
// outage can never crash the loop.
export function parseCdpMerchant({ httpStatus = null, json = null, error = null, at = new Date().toISOString(), validate = null } = {}) {
  const status = Number.isFinite(Number(httpStatus)) && httpStatus !== null ? Number(httpStatus) : null;
  const total = Number(json?.pagination?.total);
  const rows = Array.isArray(json?.resources) ? json.resources : [];
  const resources = rows
    .map((row) => oneLineText(row?.resource || row?.url || '', 200))
    .filter(Boolean)
    .slice(0, MAX_CDP_RESOURCES);
  let err = error ? oneLineText(error, 80) : null;
  const clean = !err && status === 200 && Number.isFinite(total) && total >= 0;
  if (!err && !clean) err = status !== 200 ? `http_${status ?? 'none'}` : 'unexpected_response';
  return {
    at,
    listed: clean && total > 0,
    total: clean ? total : null,
    resources: clean ? resources : [],
    // null when no resource URLs came back to inspect
    signalListed: clean && resources.length ? resources.some((url) => url.endsWith(SIGNAL_PATH)) : null,
    httpStatus: status,
    error: err,
    validateStatus: validate?.status ?? null,
    validateError: validate?.error ? oneLineText(validate.error, 80) : null,
    source: 'listing-keep',
  };
}

// Outcome of the CDP validate POST that listing-keep used to throw away.
export function cdpValidateOutcome({ status = null, error = null, body = '' } = {}) {
  return {
    status: Number.isFinite(Number(status)) && status !== null ? Number(status) : null,
    error: error ? oneLineText(error, 80) : null,
    detail: body ? oneLineText(body, 80) : null,
  };
}

// Server side: accept a cdp row from loopback listing-keep, keep only known keys
// with bounded sizes. Returns null when there is nothing usable.
export function sanitizeCdpRow(input) {
  if (!input || typeof input !== 'object') return null;
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const at = Number.isFinite(Date.parse(input.at)) ? new Date(input.at).toISOString() : null;
  if (!at) return null;
  const resources = Array.isArray(input.resources)
    ? input.resources.map((r) => oneLineText(r, 200)).filter(Boolean).slice(0, MAX_CDP_RESOURCES)
    : [];
  return {
    at,
    listed: input.listed === true,
    total: num(input.total),
    resources,
    signalListed: typeof input.signalListed === 'boolean' ? input.signalListed : null,
    httpStatus: num(input.httpStatus),
    error: input.error ? oneLineText(input.error, 80) : null,
    validateStatus: num(input.validateStatus),
    validateError: input.validateError ? oneLineText(input.validateError, 80) : null,
    source: 'listing-keep',
  };
}

// Public health view: adds stale:true when listing-keep has not refreshed the
// row recently (listing-keep down is itself an outage signal).
export function publishedCdpRow(row, now = Date.now()) {
  if (!row || typeof row !== 'object') return null;
  const at = Date.parse(row.at || '');
  const ageSec = Number.isFinite(at) ? Math.max(0, Math.round((now - at) / 1000)) : null;
  return { ...row, ageSec, stale: ageSec === null || now - at > CDP_ROW_STALE_MS };
}

// True when CDP answered cleanly and said our merchant has no resources (or no
// signal resource). An unreachable CDP is not "absent": it is unknown.
export function cdpAbsent(row) {
  if (!row || row.error) return false;
  return row.listed === false || row.signalListed === false;
}

// Facilitator (PayAI) probe as listing-keep sees it, for the trace line. The
// public health overlays the shop's own probe onto lastProbe (publishedBazaarRow),
// so only this raw view shows that PayAI last saw the URL down.
export function describeListing(listing, shopProbe) {
  const probe = listing?.lastProbe;
  const facilitator = probe ? `${probe.status || '?'}/${probe.httpStatus ?? '?'}@${probe.at || ''}` : 'none';
  const origin = shopProbe?.httpStatus ?? shopProbe?.status ?? 'none';
  return `facilitatorProbe=${facilitator} origin=${origin}`;
}

// ---- agent-bazaar submit backoff -------------------------------------------

export const AGENT_BAZAAR_BASE_MS = 3 * 60 * 1000;
export const AGENT_BAZAAR_BACKOFF_CAP_MS = 60 * 60 * 1000;

export function isBazaarBackoffStatus(status) {
  const s = String(status ?? '');
  return s === '429' || s === 'error' || (/^\d{3}$/.test(s) && Number(s) >= 500);
}

// One line of the upstream body when it is not JSON (Cloudflare "error code: 1101").
export function bazaarBodySnippet(text) {
  return oneLineText(text, 80);
}

// Stamp fields after a submit attempt. 429 keeps the existing rule (Retry-After
// capped, then 15 minutes from the second in a row). 5xx and network errors back
// off 3, 6, 12, 24, 48 minutes, capped at 60. Anything else resets to 3 minutes.
export function nextAgentBazaarStamp({ status, prior = {}, retryAfterMs = null } = {}) {
  const s = String(status ?? '');
  const consecutive429 = s === '429' ? (Number(prior.consecutive429) || 0) + 1 : 0;
  const failing = s !== '429' && isBazaarBackoffStatus(s);
  const consecutiveFail = failing ? (Number(prior.consecutiveFail) || 0) + 1 : 0;
  let cooldownMs = AGENT_BAZAAR_BASE_MS;
  if (s === '429') {
    cooldownMs = consecutive429 >= 2 ? 15 * 60 * 1000 : (Number(retryAfterMs) > 0 ? Number(retryAfterMs) : AGENT_BAZAAR_BASE_MS);
  } else if (failing) {
    cooldownMs = Math.min(AGENT_BAZAAR_BASE_MS * 2 ** (consecutiveFail - 1), AGENT_BAZAAR_BACKOFF_CAP_MS);
  }
  return { cooldownMs, consecutive429, consecutiveFail };
}

// ---- tick re-entrancy ------------------------------------------------------

// listing-keep runs tick() on a 30 s setInterval, but a tick is a chain of
// sequential fetches with 8-15 s timeouts and easily outlasts 30 s when PayAI is
// slow, so ticks overlapped and each one repeated nudges and index spawns. The
// guard skips a tick while one is running, frees itself after maxMs in case a
// tick hangs, and turns a thrown error into a callback instead of an unhandled
// rejection that would kill the process.
export function createTickGuard({ maxMs = 5 * 60 * 1000, now = () => Date.now() } = {}) {
  let running = null;
  return {
    get busy() { return running !== null && now() - running < maxMs; },
    async run(fn, onError = () => {}) {
      if (running !== null && now() - running < maxMs) return 'skipped';
      const mine = now();
      running = mine;
      try {
        await fn();
        return 'ran';
      } catch (error) {
        try { onError(error); } catch { /* reporting must not throw */ }
        return 'error';
      } finally {
        if (running === mine) running = null;
      }
    },
  };
}

// ---- network wrappers (fetch injected so tests never touch a live host) -----

// GET the CDP merchant lookup and turn it into a published row. Never throws.
// Returns null when payTo is not a valid address (nothing is requested).
export async function fetchCdpMerchant({ fetchImpl = globalThis.fetch, payTo, validate = null, now = () => new Date().toISOString(), timeoutMs = 10000 } = {}) {
  const url = cdpMerchantUrl(payTo);
  if (!url) return null;
  let httpStatus = null;
  let json = null;
  let error = null;
  try {
    const res = await fetchImpl(url, { method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    httpStatus = res.status;
    json = await res.json().catch(() => null);
  } catch (err) {
    error = err?.message || String(err);
  }
  return parseCdpMerchant({ httpStatus, json, error, at: now(), validate });
}

// The CDP validate probe listing-keep always sent. Same request as before; the
// difference is that the outcome is returned and traced instead of swallowed.
export async function runCdpValidate({ fetchImpl = globalThis.fetch, resource, trace = () => {}, timeoutMs = 15000 } = {}) {
  let outcome;
  try {
    const res = await fetchImpl('https://api.cdp.coinbase.com/platform/v2/x402/validate', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ resource, method: 'GET' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text().catch(() => '');
    outcome = cdpValidateOutcome({ status: res.status, body: res.ok ? '' : text });
  } catch (error) {
    outcome = cdpValidateOutcome({ error: error?.message || String(error) });
  }
  try {
    trace(`cdp validate ${resource} status=${outcome.status ?? ''} error=${outcome.error || ''} detail=${outcome.detail || ''}`);
  } catch { /* tracing must not break the loop */ }
  return outcome;
}

// One agent-bazaar sync attempt: search, then submit only when the resource is
// missing or the search itself failed, and always record the outcome with backoff.
// Returns { action, stamp } where stamp is null when nothing was attempted.
export async function attemptAgentBazaarSync({ fetchImpl = globalThis.fetch, publicBase, want, prior = {}, needsSubmit, retryAfterMs = () => null, trace = () => {}, now = () => Date.now() } = {}) {
  const t = (line) => { try { trace(line); } catch { /* tracing must not break the loop */ } };
  try {
    let searchOk = false;
    let rows = [];
    try {
      const searchRes = await fetchImpl('https://bazaar.saylorinnovations.com/discovery/search?urlSubstring=signal.authichain.com&limit=10', {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      });
      const searchText = await searchRes.text().catch(() => '');
      let search = null;
      try { search = JSON.parse(searchText); } catch { search = null; }
      searchOk = Boolean(searchRes.ok) && search != null;
      rows = search?.resources || search?.results || [];
      if (!searchOk) t(`agent-bazaar search ${searchRes.status} body=${bazaarBodySnippet(searchText)}`);
    } catch (error) {
      t(`agent-bazaar search ${error?.message || error}`);
    }
    if (searchOk && !needsSubmit(rows, want)) return { action: 'noop', stamp: null };
    const res = await fetchImpl('https://bazaar.saylorinnovations.com/submit', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ manifestUrl: `${publicBase}/.well-known/x402.json` }),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    const next = nextAgentBazaarStamp({ status: res.status, prior, retryAfterMs: retryAfterMs(res) });
    t(`agent-bazaar submit ${res.status} count=${json?.resourceCount ?? ''} host=${json?.host || ''} cooldownMs=${next.cooldownMs} amount=${want.amount} consecutive429=${next.consecutive429} consecutiveFail=${next.consecutiveFail} searchOk=${searchOk} msg=${json?.message || json?.error || bazaarBodySnippet(text)}`);
    return { action: 'submitted', stamp: { at: now(), status: res.status, wantAmount: want.amount, ...next } };
  } catch (error) {
    const next = nextAgentBazaarStamp({ status: 'error', prior });
    t(`agent-bazaar ${error?.message || error} cooldownMs=${next.cooldownMs} consecutiveFail=${next.consecutiveFail}`);
    return { action: 'error', stamp: { at: now(), status: 'error', wantAmount: want?.amount, ...next } };
  }
}
