// Signal track record: signed receipts, an append-only hash-chained call log,
// and outcomes scored against the token's Base price after fixed horizons.
//
// Lives beside the vendored server (signal/src is never edited): the Durable
// Object passes every successful paid answer from /api/x402/signal and
// /api/x402/token-verdict through recordPaid(), which logs it, signs it and
// adds the receipt as response headers. The response body, its status and
// every header the server set are passed through unchanged, so no existing
// field and no price moves.
//
// Storage is the same Durable Object SQLite database as the shop:
//   track_log       one row per paid answer; each row commits to the previous
//                   row's hash. Rows are only ever INSERTed.
//   track_outcomes  one row per (call, horizon). INSERT OR IGNORE only, so a
//                   recorded outcome can never be edited or replaced.
// There is no UPDATE or DELETE on either table anywhere in this file (a test
// greps for it).
//
// Free endpoints (no payment, GET):
//   /track-record                 summary: calls, hit rate per horizon, median
//                                 move, worst drawdown, last losses in full,
//                                 scoring rule, log head hash, signing status
//   /track-record/log?cursor=&limit=   the log, oldest first, with signatures
//                                 and the outcomes recorded so far
//   /.well-known/jwks.json        the Ed25519 public key receipts are signed with
//
// Paper signal, not financial advice; no order is placed. Nothing here trades,
// places orders, anchors on chain or changes a price.
import { createHash, randomUUID } from 'node:crypto';
import { fromDexPair } from '../signal/src/scanner.mjs';
import { SIGNAL_DISCLAIMER } from '../signal/src/x402.mjs';

export const TRACK_RECORD_PATH = '/track-record';
export const TRACK_RECORD_LOG_PATH = '/track-record/log';
export const JWKS_PATH = '/.well-known/jwks.json';
export const PAID_ROUTES = Object.freeze(['/api/x402/signal', '/api/x402/token-verdict']);
export const RECEIPT_HEADER = 'X-Signal-Receipt';
export const RECEIPT_HASH_HEADER = 'X-Signal-Receipt-Hash';
export const RECEIPT_URL_HEADER = 'X-Signal-Receipt-Url';
export const GENESIS_HASH = '0'.repeat(64);
export const RECEIPT_VERSION = 1;

export const HOUR_MS = 60 * 60 * 1000;
/** Horizons, each with the grace after it within which a price still counts for it. */
export const HORIZONS = Object.freeze([
  { name: '1h', ms: HOUR_MS, graceMs: 30 * 60 * 1000 },
  { name: '24h', ms: 24 * HOUR_MS, graceMs: 2 * HOUR_MS },
  { name: '7d', ms: 7 * 24 * HOUR_MS, graceMs: 12 * HOUR_MS },
]);
/** A baseline price must be read within this long after the call, or the call is not scored. */
export const BASELINE_WINDOW_MS = 10 * 60 * 1000;
/** PASS verdicts count as a hit while the token has not lost more than this fraction. */
export const VERDICT_RUG_MOVE = -0.5;
/** Work per scheduled run (Workers Free CPU): outcome rows and tokens priced. */
export const SCORE_BATCH = 20;
export const PRICE_BATCH = 30; // DexScreener tokens/v1 takes up to 30 addresses
export const LOG_PAGE_DEFAULT = 50;
export const LOG_PAGE_MAX = 100;
export const LAST_LOSSES = 10;
export const MAX_RANKED = 20;
export const PRICE_SOURCE = 'https://api.dexscreener.com/tokens/v1/base/';

export const SCORING_RULE = [
  'Rule v1, fixed in workers/authichain-signal/src/track-record.mjs and never applied retroactively.',
  'Which calls are scored: for /api/x402/signal, the top-ranked token (rank 1) of the paid answer, when the answer names its Base contract address; for /api/x402/token-verdict, every PASS verdict. FAIL verdicts and answers with no token address are logged but not scored.',
  'Baseline: the token\'s DexScreener priceUsd on Base (most liquid pair where it is the base token), read by the Worker right after the paid answer, at most 10 minutes later. No baseline in that window = the call is not scored.',
  'Horizons: 1h, 24h and 7d after the call. The price is read by a scheduled job; a reading more than 30 min (1h), 2 h (24h) or 12 h (7d) late is recorded as missed_window and not scored.',
  'move = price at horizon / baseline - 1.',
  'Signal (rank 1): hit when move > 0, miss otherwise.',
  'Token verdict PASS: hit when move > -50% (the token was not rugged), miss otherwise.',
  'A scored token with no DexScreener price at the horizon counts as a miss, with move null.',
  'worst_drawdown is the lowest single-call move at that horizon (0 when no priced call lost); median_move is the median of priced moves.',
  'Outcomes are written once and never edited.',
].join(' ');

// ---------------------------------------------------------------------------
// Canonical JSON and hashing

/** JSON with object keys sorted at every level and no whitespace. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The hashed part of a log entry, in a fixed shape. */
export function entryCore({ seq, call_id, issued_at, route, inputs, result, prev_hash }) {
  return { v: RECEIPT_VERSION, seq, call_id, issued_at, route, inputs, result, prev_hash };
}

export function entryHash(core) {
  return sha256Hex(canonicalJson(core));
}

// ---------------------------------------------------------------------------
// Ed25519 signing (WebCrypto: works in workerd and in Node 22)

function b64url(bytes) {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text) {
  return new Uint8Array(Buffer.from(String(text).replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
}

/** RFC 7638 thumbprint of an OKP public key. */
export function jwkThumbprint(jwk) {
  const json = canonicalJson({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  return b64url(createHash('sha256').update(json, 'utf8').digest());
}

export function publicJwk(jwk) {
  return { kty: 'OKP', crv: 'Ed25519', x: jwk.x, kid: jwk.kid || jwkThumbprint(jwk), alg: 'EdDSA', use: 'sig' };
}

/**
 * Load the signing key from SIGNAL_RECEIPT_PRIVATE_JWK. Never throws: an unset
 * or unusable secret gives { signed: false, reason }.
 */
export async function loadSigner(raw) {
  const text = String(raw || '').trim();
  if (!text) return { signed: false, reason: 'SIGNAL_RECEIPT_PRIVATE_JWK is not set: receipts are logged and hash-chained but unsigned' };
  let jwk;
  try { jwk = JSON.parse(text); } catch { return { signed: false, reason: 'SIGNAL_RECEIPT_PRIVATE_JWK is not valid JSON: receipts are unsigned' }; }
  if (jwk?.kty !== 'OKP' || jwk?.crv !== 'Ed25519' || !jwk?.d || !jwk?.x) {
    return { signed: false, reason: 'SIGNAL_RECEIPT_PRIVATE_JWK is not an Ed25519 private JWK (kty OKP, crv Ed25519, d, x): receipts are unsigned' };
  }
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', d: jwk.d, x: jwk.x }, { name: 'Ed25519' }, false, ['sign']);
    const pub = publicJwk(jwk);
    // Prove the pair matches before publishing it.
    const probe = new TextEncoder().encode('authichain-signal-receipt-key-check');
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, probe));
    if (!(await verifyBytes(pub, probe, sig))) return { signed: false, reason: 'SIGNAL_RECEIPT_PRIVATE_JWK: d does not match x: receipts are unsigned' };
    return {
      signed: true,
      kid: pub.kid,
      alg: 'EdDSA',
      publicJwk: pub,
      sign: async (text) => b64url(new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, new TextEncoder().encode(text)))),
    };
  } catch (error) {
    return { signed: false, reason: `SIGNAL_RECEIPT_PRIVATE_JWK could not be imported (${String(error?.message || error).slice(0, 80)}): receipts are unsigned` };
  }
}

async function verifyBytes(pub, bytes, sig) {
  const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: pub.x }, { name: 'Ed25519' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'Ed25519' }, key, sig, bytes);
}

/** Verify one receipt: its hash re-derives from its fields, and (if signed) the signature over that hash. */
export async function verifyReceipt(receipt, jwks) {
  const core = entryCore(receipt);
  if (entryHash(core) !== receipt.hash) return { ok: false, reason: 'hash mismatch' };
  if (!receipt.signature) return { ok: true, signed: false };
  const key = (jwks?.keys || []).find((k) => k.kid === receipt.signature.kid);
  if (!key) return { ok: false, reason: 'unknown kid' };
  const ok = await verifyBytes(key, new TextEncoder().encode(receipt.hash), b64urlDecode(receipt.signature.sig));
  return ok ? { ok: true, signed: true } : { ok: false, reason: 'bad signature' };
}

/** Verify a run of receipts (oldest first) links hash to prev_hash. */
export function verifyChainLinks(receipts, { startPrev = GENESIS_HASH } = {}) {
  let prev = startPrev;
  for (const r of receipts) {
    if (r.prev_hash !== prev) return { ok: false, seq: r.seq, reason: 'prev_hash does not match the previous entry' };
    if (entryHash(entryCore(r)) !== r.hash) return { ok: false, seq: r.seq, reason: 'hash mismatch' };
    prev = r.hash;
  }
  return { ok: true, head: prev };
}

// ---------------------------------------------------------------------------
// What a paid answer says (read from the body the server already produced)

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const lcAddress = (a) => (typeof a === 'string' && ADDRESS_RE.test(a) ? a.toLowerCase() : null);
const symbolKey = (s) => String(s || '').trim().toUpperCase();
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

/** Ranked tokens in a paid /api/x402/signal answer (rank 1 first). */
export function rankedFromSignal(signal) {
  if (!signal || typeof signal !== 'object') return [];
  const direct = lcAddress(signal.tokenAddress);
  if (signal.symbol && direct) {
    return [{
      rank: 1,
      symbol: String(signal.symbol),
      tokenAddress: direct,
      pairAddress: lcAddress(signal.pairAddress),
      status: signal.status || null,
      score: { volSpike: num(signal.volSpike), lp: num(signal.lp), m5Sells: num(signal.m5Sells), entryPriceUsd: num(signal.entryPriceUsd) },
    }];
  }
  if (!Array.isArray(signal.tape)) return [];
  // Discovery tape rows carry symbols only; the watch/upgrade card, when the
  // answer includes it, carries the address of its symbol.
  const known = new Map();
  for (const card of [signal.watch, signal.upgrade]) {
    const addr = lcAddress(card?.tokenAddress);
    if (card?.symbol && addr) known.set(symbolKey(card.symbol), { tokenAddress: addr, pairAddress: lcAddress(card.pairAddress) });
  }
  return signal.tape.slice(0, MAX_RANKED).filter((row) => row?.symbol).map((row, i) => ({
    rank: i + 1,
    symbol: String(row.symbol),
    tokenAddress: known.get(symbolKey(row.symbol))?.tokenAddress || null,
    pairAddress: known.get(symbolKey(row.symbol))?.pairAddress || null,
    status: null,
    score: { spike: num(row.spike), lp: num(row.lp), m5Sells: num(row.m5Sells), source: row.source || null },
  }));
}

function cleanQuery(url) {
  const out = {};
  for (const [k, v] of url.searchParams) {
    if (/pay|sig|proof|tx|auth|token$/i.test(k) && k !== 'token') continue;
    out[k] = String(v).slice(0, 120);
  }
  return out;
}

/**
 * The receipt's inputs/result and what gets scored. Payer and transaction are
 * left out on purpose: they would tie a public log row to a wallet.
 */
export function describePaidAnswer(route, url, body) {
  if (route === '/api/x402/token-verdict') {
    const v = body?.verdict || {};
    const token = lcAddress(v.token) || lcAddress(url.searchParams.get('token'));
    const result = { sku: body?.sku || 'verdict', verdict: v.verdict || null, badge: v.badge || null, detail: v.detail ?? null, proxy: v.proxy ?? null, checkedAt: v.checkedAt || null };
    const pass = v.verdict === 'PASS' && token;
    return {
      inputs: { token, chain: 'base' },
      result,
      scoreToken: pass ? token : null,
      scoreKind: pass ? 'verdict_pass' : null,
      unscoredReason: pass ? null : (token ? 'verdict_not_pass' : 'no_token_address'),
    };
  }
  const ranked = rankedFromSignal(body?.signal);
  const top = ranked[0] || null;
  const result = { sku: body?.sku || null, status: body?.signal?.status || null, ranked };
  return {
    inputs: { sku: body?.sku || null, query: cleanQuery(url) },
    result,
    scoreToken: top?.tokenAddress || null,
    scoreKind: top?.tokenAddress ? 'signal_top' : null,
    unscoredReason: top ? (top.tokenAddress ? null : 'top_rank_has_no_address') : 'no_ranked_tokens',
  };
}

// ---------------------------------------------------------------------------
// Scoring rule (pure)

/** hit (true/false) for one scored call at a horizon; price null = no quote. */
export function isHit(kind, move) {
  if (move === null || move === undefined || !Number.isFinite(move)) return false;
  if (kind === 'verdict_pass') return move > VERDICT_RUG_MOVE;
  return move > 0;
}

export function moveFrom(baseline, price) {
  if (!(baseline > 0) || !(price > 0)) return null;
  return price / baseline - 1;
}

export function median(values) {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

// ---------------------------------------------------------------------------
// Prices (DexScreener, the free source the scanner already reads)

/**
 * token (lowercase) -> priceUsd of its most liquid Base pair where it is the
 * base token, parsed with the scanner's own fromDexPair. Tokens with no such
 * pair are absent from the map. Throws when the source does not answer.
 */
export async function fetchBasePrices(tokens, fetchImpl = fetch) {
  const list = [...new Set(tokens.map(lcAddress).filter(Boolean))].slice(0, PRICE_BATCH);
  const out = new Map();
  if (!list.length) return out;
  const res = await fetchImpl(`${PRICE_SOURCE}${list.join(',')}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`price source answered ${res.status}`);
  const data = await res.json();
  const pairs = Array.isArray(data) ? data : (data?.pairs || []);
  const best = new Map();
  for (const p of pairs) {
    if (p?.chainId && p.chainId !== 'base') continue;
    const q = fromDexPair(p);
    const token = lcAddress(q.tokenAddress);
    if (!token || !list.includes(token) || !(q.priceUsd > 0)) continue;
    const prev = best.get(token);
    if (!prev || q.liquidityUsd > prev.liquidityUsd) best.set(token, q);
  }
  for (const [token, q] of best) out.set(token, { priceUsd: q.priceUsd, pairAddress: lcAddress(q.pairAddress) });
  return out;
}

// ---------------------------------------------------------------------------
// The store

const rowsOf = (cursor) => (cursor && typeof cursor.toArray === 'function' ? cursor.toArray() : []);

export class TrackRecord {
  /**
   * @param {object} sql   ctx.storage.sql (or the node:sqlite stand-in in tests)
   * @param {object} o
   * @param {object} o.env           Worker env (SIGNAL_RECEIPT_PRIVATE_JWK, PUBLIC_BASE_URL)
   * @param {() => number} [o.now]
   * @param {typeof fetch} [o.fetchImpl]
   */
  constructor(sql, { env = {}, now = () => Date.now(), fetchImpl = (...a) => fetch(...a) } = {}) {
    this.sql = sql;
    this.env = env;
    this.now = now;
    this.fetchImpl = fetchImpl;
    this.signerPromise = null;
    this.lock = Promise.resolve();
    sql.exec(`CREATE TABLE IF NOT EXISTS track_log (
      seq INTEGER PRIMARY KEY,
      call_id TEXT NOT NULL UNIQUE,
      issued_at TEXT NOT NULL,
      issued_ms INTEGER NOT NULL,
      route TEXT NOT NULL,
      core TEXT NOT NULL,
      prev_hash TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      sig_alg TEXT,
      sig_kid TEXT,
      sig TEXT,
      score_token TEXT,
      score_kind TEXT,
      unscored_reason TEXT
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS track_outcomes (
      call_id TEXT NOT NULL,
      horizon TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      status TEXT NOT NULL,
      price_usd REAL,
      move REAL,
      hit INTEGER,
      source TEXT,
      PRIMARY KEY (call_id, horizon)
    )`);
    sql.exec('CREATE INDEX IF NOT EXISTS track_log_issued ON track_log (issued_ms)');
  }

  base() {
    return String(this.env.PUBLIC_BASE_URL || 'https://signal.authichain.com').replace(/\/$/, '');
  }

  signer() {
    if (!this.signerPromise) this.signerPromise = loadSigner(this.env.SIGNAL_RECEIPT_PRIVATE_JWK);
    return this.signerPromise;
  }

  async signingStatus() {
    const s = await this.signer();
    return s.signed
      ? { signed: true, alg: 'EdDSA', crv: 'Ed25519', kid: s.kid, jwks: `${this.base()}${JWKS_PATH}`, covers: 'the 64 ASCII hex characters of each entry hash' }
      : { signed: false, reason: s.reason, jwks: `${this.base()}${JWKS_PATH}` };
  }

  head() {
    const row = rowsOf(this.sql.exec('SELECT seq, hash FROM track_log ORDER BY seq DESC LIMIT 1'))[0];
    return row ? { seq: Number(row.seq), hash: String(row.hash) } : { seq: 0, hash: GENESIS_HASH };
  }

  /** Serialize appends: each one reads the head and inserts while holding the lock. */
  withLock(fn) {
    const run = this.lock.then(fn, fn);
    this.lock = run.then(() => {}, () => {});
    return run;
  }

  /** Append one paid answer to the chain; returns the receipt. */
  append({ route, inputs, result, scoreToken = null, scoreKind = null, unscoredReason = null }) {
    return this.withLock(async () => {
      const signer = await this.signer();
      const head = this.head();
      const issuedMs = this.now();
      const core = entryCore({
        seq: head.seq + 1,
        call_id: randomUUID(),
        issued_at: new Date(issuedMs).toISOString(),
        route,
        inputs,
        result,
        prev_hash: head.hash,
      });
      const hash = entryHash(core);
      const signature = signer.signed ? { alg: 'EdDSA', kid: signer.kid, sig: await signer.sign(hash) } : null;
      this.sql.exec(
        `INSERT INTO track_log (seq, call_id, issued_at, issued_ms, route, core, prev_hash, hash, sig_alg, sig_kid, sig, score_token, score_kind, unscored_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        core.seq, core.call_id, core.issued_at, issuedMs, route, canonicalJson(core), head.hash, hash,
        signature?.alg ?? null, signature?.kid ?? null, signature?.sig ?? null, scoreToken, scoreKind, unscoredReason,
      );
      return { ...core, hash, signature, signed: Boolean(signature) };
    });
  }

  receiptFromRow(row) {
    const core = JSON.parse(String(row.core));
    const signature = row.sig ? { alg: String(row.sig_alg), kid: String(row.sig_kid), sig: String(row.sig) } : null;
    return { ...core, hash: String(row.hash), signature, signed: Boolean(signature) };
  }

  outcomesFor(callIds) {
    const map = new Map();
    if (!callIds.length) return map;
    const marks = callIds.map(() => '?').join(',');
    for (const o of rowsOf(this.sql.exec(`SELECT * FROM track_outcomes WHERE call_id IN (${marks})`, ...callIds))) {
      if (!map.has(o.call_id)) map.set(o.call_id, {});
      map.get(o.call_id)[o.horizon] = outcomeView(o);
    }
    return map;
  }

  /** Insert an outcome once; a second write for the same (call, horizon) is ignored. */
  recordOutcome(callId, horizon, { status, priceUsd = null, move = null, hit = null, observedMs = this.now() }) {
    this.sql.exec(
      `INSERT OR IGNORE INTO track_outcomes (call_id, horizon, observed_at, status, price_usd, move, hit, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      callId, horizon, new Date(observedMs).toISOString(), status, priceUsd, move,
      hit === null ? null : (hit ? 1 : 0), status === 'priced' || status === 'no_price' ? 'dexscreener' : null,
    );
  }

  // -------------------------------------------------------------------------
  // Paid answers

  /**
   * Log a successful paid answer and return the same response with the
   * receipt headers added. Any failure here leaves the paid answer untouched.
   */
  async recordPaid(request, response, { waitUntil = () => {} } = {}) {
    const url = new URL(request.url);
    if (request.method !== 'GET' || !PAID_ROUTES.includes(url.pathname) || response.status !== 200 || !response.headers.has('payment-response')) return response;
    const bytes = new Uint8Array(await response.arrayBuffer());
    const passThrough = () => new Response(bytes, { status: response.status, statusText: response.statusText, headers: response.headers });
    try {
      const body = JSON.parse(new TextDecoder().decode(bytes));
      const described = describePaidAnswer(url.pathname, url, body);
      const receipt = await this.append({ route: url.pathname, ...described });
      if (described.scoreToken) waitUntil(this.captureBaseline(receipt.call_id, described.scoreToken).catch(() => {}));
      const headers = new Headers(response.headers);
      headers.set(RECEIPT_HEADER, b64url(new TextEncoder().encode(JSON.stringify(receipt))));
      headers.set(RECEIPT_HASH_HEADER, receipt.hash);
      headers.set(RECEIPT_URL_HEADER, `${this.base()}${TRACK_RECORD_LOG_PATH}?cursor=${receipt.seq - 1}&limit=1`);
      const expose = headers.get('access-control-expose-headers');
      if (expose !== null) headers.set('access-control-expose-headers', `${expose}, ${RECEIPT_HEADER}, ${RECEIPT_HASH_HEADER}, ${RECEIPT_URL_HEADER}`);
      return new Response(bytes, { status: response.status, statusText: response.statusText, headers });
    } catch (error) {
      console.log(JSON.stringify({ trackRecord: 'receipt_failed', route: url.pathname, error: String(error?.message || error).slice(0, 200) }));
      return passThrough();
    }
  }

  async captureBaseline(callId, token) {
    let prices;
    try {
      prices = await fetchBasePrices([token], this.fetchImpl);
    } catch {
      return; // the scheduled job retries inside BASELINE_WINDOW_MS
    }
    const p = prices.get(token);
    // No pair at issue: retried by the scheduled job until the window closes.
    if (p) this.recordOutcome(callId, 'baseline', { status: 'priced', priceUsd: p.priceUsd });
  }

  // -------------------------------------------------------------------------
  // Scheduled scoring (cron trigger). Bounded: at most SCORE_BATCH outcome
  // rows and one price request of at most PRICE_BATCH tokens per run.

  async scoreDue({ limit = SCORE_BATCH } = {}) {
    const t = this.now();
    const report = { at: new Date(t).toISOString(), baselines: 0, priced: 0, no_price: 0, missed_window: 0, no_baseline: 0, priceError: null };
    const work = []; // { callId, horizon, token, kind, baseline }

    // 1. Calls still missing a baseline.
    const needBase = rowsOf(this.sql.exec(
      `SELECT l.call_id, l.issued_ms, l.score_token FROM track_log l
       WHERE l.score_token IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM track_outcomes o WHERE o.call_id = l.call_id AND o.horizon = 'baseline')
       ORDER BY l.seq LIMIT ?`, limit,
    ));
    for (const row of needBase) {
      if (t - Number(row.issued_ms) > BASELINE_WINDOW_MS) {
        this.recordOutcome(row.call_id, 'baseline', { status: 'no_baseline', observedMs: t });
        report.no_baseline += 1;
      } else {
        work.push({ callId: row.call_id, horizon: 'baseline', token: row.score_token });
      }
    }

    // 2. Horizons that have come due for calls with a priced baseline.
    for (const h of HORIZONS) {
      if (work.length >= limit) break;
      const due = rowsOf(this.sql.exec(
        `SELECT l.call_id, l.issued_ms, l.score_token, l.score_kind, b.price_usd AS baseline FROM track_log l
         JOIN track_outcomes b ON b.call_id = l.call_id AND b.horizon = 'baseline' AND b.status = 'priced'
         WHERE l.issued_ms <= ?
           AND NOT EXISTS (SELECT 1 FROM track_outcomes o WHERE o.call_id = l.call_id AND o.horizon = ?)
         ORDER BY l.seq LIMIT ?`, t - h.ms, h.name, limit - work.length,
      ));
      for (const row of due) {
        if (t > Number(row.issued_ms) + h.ms + h.graceMs) {
          this.recordOutcome(row.call_id, h.name, { status: 'missed_window', observedMs: t });
          report.missed_window += 1;
        } else {
          work.push({ callId: row.call_id, horizon: h.name, token: row.score_token, kind: row.score_kind, baseline: Number(row.baseline) });
        }
      }
    }
    if (!work.length) return report;

    let prices;
    try {
      prices = await fetchBasePrices(work.map((w) => w.token), this.fetchImpl);
    } catch (error) {
      report.priceError = String(error?.message || error).slice(0, 160);
      return report; // nothing recorded; the next run retries inside each window
    }
    const observedMs = this.now();
    for (const w of work) {
      const p = prices.get(w.token);
      if (w.horizon === 'baseline') {
        if (p) { this.recordOutcome(w.callId, 'baseline', { status: 'priced', priceUsd: p.priceUsd, observedMs }); report.baselines += 1; }
        continue;
      }
      if (!p) {
        this.recordOutcome(w.callId, w.horizon, { status: 'no_price', hit: false, observedMs });
        report.no_price += 1;
        continue;
      }
      const move = moveFrom(w.baseline, p.priceUsd);
      this.recordOutcome(w.callId, w.horizon, { status: 'priced', priceUsd: p.priceUsd, move, hit: isHit(w.kind, move), observedMs });
      report.priced += 1;
    }
    return report;
  }

  // -------------------------------------------------------------------------
  // Public reads

  async log({ cursor = 0, limit = LOG_PAGE_DEFAULT } = {}) {
    const c = Math.max(0, Math.floor(Number(cursor) || 0));
    const asked = limit === null || limit === undefined || limit === '' ? NaN : Number(limit);
    const n = Number.isFinite(asked) ? Math.min(LOG_PAGE_MAX, Math.max(1, Math.floor(asked))) : LOG_PAGE_DEFAULT;
    const rows = rowsOf(this.sql.exec('SELECT * FROM track_log WHERE seq > ? ORDER BY seq LIMIT ?', c, n + 1));
    const page = rows.slice(0, n);
    const outcomes = this.outcomesFor(page.map((r) => String(r.call_id)));
    const entries = page.map((r) => ({
      ...this.receiptFromRow(r),
      scored: r.score_kind ? { kind: String(r.score_kind), token: String(r.score_token) } : { kind: null, reason: r.unscored_reason || null },
      outcomes: outcomes.get(String(r.call_id)) || {},
    }));
    const head = this.head();
    return {
      entries,
      cursor: c,
      limit: n,
      next_cursor: rows.length > n ? Number(page[page.length - 1].seq) : null,
      head: { seq: head.seq, hash: head.hash },
      signing: await this.signingStatus(),
      verify: 'hash = SHA-256 of the canonical JSON (keys sorted, no whitespace) of {v, seq, call_id, issued_at, route, inputs, result, prev_hash}; each prev_hash equals the previous entry\'s hash (the first is 64 zeros); signature.sig is Ed25519 (base64url) over the 64 ASCII hex characters of hash, key by kid in /.well-known/jwks.json.',
      disclaimer: SIGNAL_DISCLAIMER,
    };
  }

  async summary() {
    const head = this.head();
    const byRoute = {};
    for (const r of rowsOf(this.sql.exec('SELECT route, COUNT(*) AS n FROM track_log GROUP BY route'))) byRoute[r.route] = Number(r.n);
    const unscored = {};
    for (const r of rowsOf(this.sql.exec('SELECT unscored_reason AS why, COUNT(*) AS n FROM track_log WHERE score_kind IS NULL GROUP BY unscored_reason'))) unscored[r.why || 'unknown'] = Number(r.n);
    const scoredCalls = Number(rowsOf(this.sql.exec('SELECT COUNT(*) AS n FROM track_log WHERE score_kind IS NOT NULL'))[0]?.n || 0);
    const signedCalls = Number(rowsOf(this.sql.exec('SELECT COUNT(*) AS n FROM track_log WHERE sig IS NOT NULL'))[0]?.n || 0);
    const baselines = {};
    for (const r of rowsOf(this.sql.exec("SELECT status, COUNT(*) AS n FROM track_outcomes WHERE horizon = 'baseline' GROUP BY status"))) baselines[r.status] = Number(r.n);

    const horizons = {};
    for (const h of HORIZONS) {
      const rows = rowsOf(this.sql.exec(
        `SELECT o.status, o.move, o.hit, l.score_kind FROM track_outcomes o JOIN track_log l ON l.call_id = o.call_id WHERE o.horizon = ?`, h.name,
      ));
      horizons[h.name] = horizonStats(rows);
      horizons[h.name].by_kind = {
        signal_top: horizonStats(rows.filter((r) => r.score_kind === 'signal_top')),
        verdict_pass: horizonStats(rows.filter((r) => r.score_kind === 'verdict_pass')),
      };
    }

    const lossRows = rowsOf(this.sql.exec(
      `SELECT l.*, o.horizon AS loss_horizon FROM track_outcomes o JOIN track_log l ON l.call_id = o.call_id
       WHERE o.hit = 0 ORDER BY o.observed_at DESC, l.seq DESC LIMIT ?`, LAST_LOSSES,
    ));
    const lossOutcomes = this.outcomesFor([...new Set(lossRows.map((r) => String(r.call_id)))]);
    const lastLosses = lossRows.map((r) => ({
      horizon: String(r.loss_horizon),
      receipt: this.receiptFromRow(r),
      outcomes: lossOutcomes.get(String(r.call_id)) || {},
    }));

    const base = this.base();
    return {
      service: 'AuthiChain Signal track record',
      generated_at: new Date(this.now()).toISOString(),
      paid: false,
      disclaimer: SIGNAL_DISCLAIMER,
      scoring_rule: SCORING_RULE,
      rule_version: 1,
      calls: { total: head.seq, by_route: byRoute, scored: scoredCalls, signed: signedCalls, unscored_by_reason: unscored, baselines },
      horizons,
      last_losses: lastLosses,
      log: { head_seq: head.seq, head_hash: head.hash, url: `${base}${TRACK_RECORD_LOG_PATH}` },
      signing: await this.signingStatus(),
      price_source: 'DexScreener tokens/v1 (Base), free; read by the Worker, never by the buyer',
    };
  }

  async jwks() {
    const s = await this.signer();
    return { keys: s.signed ? [s.publicJwk] : [] };
  }
}

function outcomeView(o) {
  return {
    status: String(o.status),
    observed_at: String(o.observed_at),
    price_usd: o.price_usd === null ? null : Number(o.price_usd),
    move: o.move === null ? null : Number(o.move),
    hit: o.hit === null ? null : Boolean(Number(o.hit)),
  };
}

export function horizonStats(rows) {
  const resolved = rows.filter((r) => r.hit !== null && r.hit !== undefined);
  const hits = resolved.filter((r) => Number(r.hit) === 1).length;
  const moves = resolved.map((r) => (r.move === null ? null : Number(r.move))).filter((m) => m !== null && Number.isFinite(m));
  return {
    resolved: resolved.length,
    hits,
    misses: resolved.length - hits,
    hit_rate: resolved.length ? hits / resolved.length : null,
    median_move: median(moves),
    worst_drawdown: moves.length ? Math.min(0, ...moves) : null,
    no_price: rows.filter((r) => r.status === 'no_price').length,
    missed_window: rows.filter((r) => r.status === 'missed_window').length,
  };
}

// ---------------------------------------------------------------------------
// HTTP: the free endpoints and the discovery-document links

export function isTrackRecordPath(pathname) {
  return pathname === TRACK_RECORD_PATH || pathname === `${TRACK_RECORD_PATH}/` || pathname === TRACK_RECORD_LOG_PATH || pathname === JWKS_PATH;
}

const JSON_HEADERS = { 
  'content-type': 'application/json; charset=utf-8', 
  'cache-control': 'no-store', 
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS, HEAD',
  'access-control-allow-headers': 'payment-signature, x-payment, x-payment-tx, payment-pass-proof, x-pass-proof, content-type, authorization, mcp-protocol-version, mcp-method, mcp-name, x-requested-with',
  'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE, x-payment-amount, x-payment-pay-to, x-payment-required',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'"
};

/**
 * @param {Request} request
 * @param {TrackRecord} track
 * @param {object} [o]
 * @param {() => Promise<Response|null>} [o.upstreamJwks]  the server's own JWKS, merged when it has one
 */
export async function handleTrackRecord(request, track, { upstreamJwks = async () => null } = {}) {
  const url = new URL(request.url);
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'method not allowed' }), { status: 405, headers: { ...JSON_HEADERS, allow: 'GET, HEAD' } });
  }
  let body;
  if (url.pathname === JWKS_PATH) {
    body = await track.jwks();
    try {
      const up = await upstreamJwks();
      if (up && up.ok) {
        const doc = await up.json();
        const ours = new Set(body.keys.map((k) => k.kid));
        if (Array.isArray(doc?.keys)) body = { ...doc, keys: [...doc.keys.filter((k) => !ours.has(k?.kid)), ...body.keys] };
      }
    } catch { /* no upstream JWKS */ }
  } else if (url.pathname === TRACK_RECORD_LOG_PATH) {
    body = await track.log({ cursor: url.searchParams.get('cursor'), limit: url.searchParams.get('limit') });
  } else {
    body = await track.summary();
  }
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(body, null, 2), { status: 200, headers: JSON_HEADERS });
}

export function trackRecordLinks(base) {
  const b = String(base || 'https://signal.authichain.com').replace(/\/$/, '');
  return {
    url: `${b}${TRACK_RECORD_PATH}`,
    log: `${b}${TRACK_RECORD_LOG_PATH}`,
    jwks: `${b}${JWKS_PATH}`,
    paid: false,
    description: 'Optional, free: every paid answer is logged in a hash-chained, Ed25519-signed log and scored against the token\'s Base price at 1h, 24h and 7d by a fixed published rule. Not a paid resource.',
    disclaimer: SIGNAL_DISCLAIMER,
  };
}

const LLMS_PATHS = ['/llms.txt', '/.well-known/llms.txt'];
const X402_DOC_PATHS = ['/.well-known/x402', '/.well-known/x402.json', '/api/x402.json'];

/**
 * Add the free track-record links to the agent card, /.well-known/x402 and
 * llms.txt. Everything the server wrote stays as it was; only a `trackRecord`
 * key (JSON) or a trailing section (llms.txt) is added.
 */
export async function withTrackRecordLinks(request, response, { base, isAgentCardPath = () => false } = {}) {
  const { pathname } = new URL(request.url);
  const isLlms = LLMS_PATHS.includes(pathname);
  const isJson = X402_DOC_PATHS.includes(pathname) || isAgentCardPath(pathname);
  if (request.method !== 'GET' || response.status !== 200 || (!isLlms && !isJson)) return response;
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  const links = trackRecordLinks(base);
  let out = text;
  try {
    if (isLlms) {
      out = `${text.replace(/\s*$/, '\n')}\n## Track record (free, optional)\n\n- Summary: ${links.url}\n- Signed log: ${links.log}?cursor=0&limit=50\n- Public key: ${links.jwks}\n- Every paid answer from /api/x402/signal and /api/x402/token-verdict is logged in a hash-chained, Ed25519-signed log and scored at 1h, 24h and 7d against the token's Base price by a fixed rule (see the summary's scoring_rule). Not a paid resource. ${SIGNAL_DISCLAIMER}\n`;
    } else {
      const doc = JSON.parse(text);
      if (doc && typeof doc === 'object' && !Array.isArray(doc)) out = JSON.stringify({ ...doc, trackRecord: links }, null, 2);
    }
  } catch {
    out = text;
  }
  return new Response(out, { status: response.status, statusText: response.statusText, headers });
}
