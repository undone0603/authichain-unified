// CFA-964 / CFA-977: pass access requires proof of control of the holder
// address. EIP-191 personal_sign over a server-issued challenge.
// Recovery uses Jacobian coordinates and Shamir's trick (no new dependency).
// Challenges are capped, rate-limited, origin-bound, single-use even on
// failure, and issued only for active pass holders.

import { randomBytes } from 'node:crypto';
import { keccak256 as keccak256Js } from '../../src/runtime/keccak.mjs';

export const PASS_PROOF_HEADER = 'PAYMENT-PASS-PROOF';
export const PASS_PROOF_PROTOCOL = 'authichain-pass-proof-v1';
export const PASS_CHALLENGE_PATH = '/api/x402/pass-challenge';
export const PASS_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const PASS_CHALLENGE_MAX_DEFAULT = 16384; // F24c-3 / CFA-991 P2-I: a full store needs this many young rows from distinct /48s inside one 30 s protection window
export const PASS_CHALLENGE_MAX_PER_PAYER = 3;
export const PASS_ISSUE_LIMIT_PER_PAYER = 8;
export const PASS_ISSUE_LIMIT_PER_IP = 30;
export const PASS_ISSUE_LIMIT_GLOBAL = 0; // disabled; a shared global bucket is a lockout primitive (CFA-982 P2-F)
export const PASS_VERIFY_LIMIT_PER_PAYER = 16;
export const PASS_VERIFY_LIMIT_PER_IP = 30;
export const PASS_RATE_WINDOW_MS = 60 * 1000;
export const PASS_PROOF_ALLOWED_PATHS = Object.freeze([
  '/api/x402/signal',
  '/api/x402/discovery',
  '/api/x402/pass',
]);

export const PASS_ACCESS_INSTRUCTION = 'If you already hold a pass, GET /api/x402/pass-challenge?payer=<your address>&resource=<this URL>, sign the returned message with that same wallet (EIP-191 personal_sign), and retry with header PAYMENT-PASS-PROOF set to JSON {payer, resource, nonce, expiresAt, signature}. A transaction hash alone does not grant access. An unsigned authorization.from does not grant access.';
export const PASS_PROOF_REFUSED = 'pass proof was refused';

const P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2Fn;
const N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
const GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798n;
const GY = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8n;
const N_HALF = N >> 1n;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;
const SIG_RE = /^0x[0-9a-fA-F]{130}$/;

export const recoverStats = { calls: 0, lastMs: 0, totalMs: 0 };

export function resetRecoverStats() {
  recoverStats.calls = 0;
  recoverStats.lastMs = 0;
  recoverStats.totalMs = 0;
}

export function keccak256(data) {
  return keccak256Js(data);
}

export function normalizeAddress(value) {
  const raw = String(value || '').trim();
  if (!ADDRESS_RE.test(raw)) return '';
  return raw.toLowerCase();
}

export function normalizeHex32(value) {
  const raw = String(value || '').trim().toLowerCase();
  return BYTES32_RE.test(raw) ? raw : '';
}

function mod(a, m) {
  return ((a % m) + m) % m;
}

function modPow(base, exp, m) {
  let b = mod(base, m);
  let e = exp;
  let r = 1n;
  while (e > 0n) {
    if (e & 1n) r = (r * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return r;
}

function modInv(a, m) {
  return modPow(mod(a, m), m - 2n, m);
}

function jacDouble(pt) {
  if (!pt || pt.Y === 0n) return null;
  const XX = (pt.X * pt.X) % P;
  const YY = (pt.Y * pt.Y) % P;
  const YYYY = (YY * YY) % P;
  const S = mod(2n * ((pt.X + YY) * (pt.X + YY) % P - XX - YYYY), P);
  const M = (3n * XX) % P;
  const X3 = mod(M * M - 2n * S, P);
  const Y3 = mod(M * (S - X3) - 8n * YYYY, P);
  const Z3 = (2n * pt.Y * pt.Z) % P;
  return { X: X3, Y: Y3, Z: Z3 };
}

function jacAdd(p1, p2) {
  if (!p1) return p2;
  if (!p2) return p1;
  const z1z1 = (p1.Z * p1.Z) % P;
  const z2z2 = (p2.Z * p2.Z) % P;
  const u1 = (p1.X * z2z2) % P;
  const u2 = (p2.X * z1z1) % P;
  const s1 = (p1.Y * p2.Z % P * z2z2) % P;
  const s2 = (p2.Y * p1.Z % P * z1z1) % P;
  if (u1 === u2) return s1 === s2 ? jacDouble(p1) : null;
  const h = mod(u2 - u1, P);
  const i = (2n * h * 2n * h) % P;
  const j = (h * i) % P;
  const r = (2n * mod(s2 - s1, P)) % P;
  const v = (u1 * i) % P;
  const x3 = mod(r * r - j - 2n * v, P);
  const y3 = mod(r * (v - x3) - 2n * s1 * j, P);
  const z3 = (mod((p1.Z + p2.Z) * (p1.Z + p2.Z) - z1z1 - z2z2, P) * h) % P;
  return { X: x3, Y: y3, Z: z3 };
}

function jacMul(pt, k) {
  k = mod(k, N);
  if (!pt || k === 0n) return null;
  const pre = new Array(16);
  pre[0] = null;
  pre[1] = pt;
  pre[2] = jacDouble(pt);
  for (let i = 3; i < 16; i += 1) pre[i] = jacAdd(pre[i - 1], pt);
  let acc = null;
  let started = false;
  for (const ch of k.toString(16)) {
    const n = parseInt(ch, 16);
    if (started) {
      acc = jacDouble(acc);
      acc = jacDouble(acc);
      acc = jacDouble(acc);
      acc = jacDouble(acc);
      if (n) acc = jacAdd(acc, pre[n]);
    } else if (n) {
      acc = pre[n];
      started = true;
    }
  }
  return acc;
}

function jacMul2(rPt, a, gPt, b) {
  const table = [null, gPt, rPt, jacAdd(rPt, gPt)];
  a = mod(a, N);
  b = mod(b, N);
  const aBits = a.toString(2).padStart(256, '0');
  const bBits = b.toString(2).padStart(256, '0');
  let acc = null;
  for (let i = 0; i < 256; i += 1) {
    acc = jacDouble(acc);
    const idx = (aBits[i] === '1' ? 2 : 0) + (bBits[i] === '1' ? 1 : 0);
    if (idx) acc = jacAdd(acc, table[idx]);
  }
  return acc;
}

function jacToAffine(pt) {
  if (!pt) return null;
  if (pt.Z === 1n) return { x: pt.X, y: pt.Y };
  const zInv = modInv(pt.Z, P);
  const z2 = (zInv * zInv) % P;
  const z3 = (z2 * zInv) % P;
  return { x: (pt.X * z2) % P, y: (pt.Y * z3) % P };
}

const G_JAC = { X: GX, Y: GY, Z: 1n };

function hexToBuf(hex) {
  return Buffer.from(String(hex).replace(/^0x/i, ''), 'hex');
}

function bufToHex(buf) {
  return '0x' + Buffer.from(buf).toString('hex');
}

function toBytes32(n) {
  return '0x' + n.toString(16).padStart(64, '0');
}

function pointMul(affine, scalar) {
  return jacToAffine(jacMul(affine ? { X: affine.x, Y: affine.y, Z: 1n } : null, scalar));
}

export function addressFromPublicKey(pub) {
  let bytes = Buffer.isBuffer(pub) ? pub : hexToBuf(pub);
  if (bytes.length === 65 && bytes[0] === 0x04) bytes = bytes.subarray(1);
  if (bytes.length !== 64) return '';
  return '0x' + keccak256(bytes).subarray(12).toString('hex');
}

export function personalSignDigest(message) {
  const body = Buffer.isBuffer(message) ? message : Buffer.from(String(message), 'utf8');
  const prefix = Buffer.from(`\x19Ethereum Signed Message:\n${body.length}`, 'utf8');
  return keccak256(Buffer.concat([prefix, body]));
}

function parseSignature(signature) {
  const raw = String(signature || '').trim().toLowerCase();
  if (!SIG_RE.test(raw)) return null;
  const r = BigInt('0x' + raw.slice(2, 66));
  const s = BigInt('0x' + raw.slice(66, 130));
  const v = parseInt(raw.slice(130, 132), 16);
  return { r, s, v };
}

function recIdFromV(v) {
  if (v === 0 || v === 27) return 0;
  if (v === 1 || v === 28) return 1;
  return null;
}

function recoverAddressInner(digest, signature) {
  const parsed = parseSignature(signature);
  if (!parsed) return '';
  const { r, s, v } = parsed;
  if (r === 0n || r >= N || s === 0n || s > N_HALF) return '';
  const recId = recIdFromV(v);
  if (recId === null) return '';
  const y2 = mod(modPow(r, 3n, P) + 7n, P);
  let y = modPow(y2, (P + 1n) / 4n, P);
  if ((y & 1n) !== BigInt(recId)) y = mod(P - y, P);
  if (mod(y * y, P) !== y2) return '';
  const z = BigInt(bufToHex(digest));
  const rInv = modInv(r, N);
  const q = jacToAffine(jacMul2(
    { X: r, Y: y, Z: 1n },
    (rInv * s) % N,
    G_JAC,
    (rInv * mod(-z, N)) % N,
  ));
  if (!q) return '';
  const pub = Buffer.concat([toBytes32(q.x), toBytes32(q.y)].map((h) => hexToBuf(h)));
  return addressFromPublicKey(pub);
}

export function recoverAddress(digest, signature) {
  const start = performance.now();
  recoverStats.calls += 1;
  const out = recoverAddressInner(digest, signature);
  const ms = performance.now() - start;
  recoverStats.lastMs = ms;
  recoverStats.totalMs += ms;
  return out;
}

export function verifyPersonalSignature(message, signature, expected) {
  const want = normalizeAddress(expected);
  if (!want) return false;
  const got = recoverAddress(personalSignDigest(message), signature);
  return Boolean(got) && got === want;
}

export function passChallengeMessage({ payer, resource, nonce, expiresAt }) {
  const from = normalizeAddress(payer);
  const nonceHex = normalizeHex32(nonce);
  const url = String(resource || '').trim();
  const exp = Number(expiresAt);
  if (!from || !nonceHex || !url || !Number.isFinite(exp) || exp <= 0) return '';
  return [
    'AuthiChain Signal pass access',
    `Payer: ${from}`,
    `Resource: ${url}`,
    `Nonce: ${nonceHex}`,
    `Expires: ${Math.floor(exp)}`,
  ].join('\n');
}

export function parseResourceUrl(resource) {
  try {
    const url = new URL(String(resource || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const path = url.pathname.replace(/\/$/, '') || '/';
    return { origin: url.origin, path, href: `${url.origin}${path}` };
  } catch {
    return null;
  }
}

export function resourcePathOf(resource) {
  const parsed = parseResourceUrl(resource);
  if (parsed) return parsed.path;
  const path = String(resource || '').trim();
  return path.startsWith('/') ? path.replace(/\/$/, '') || '/' : '';
}

export function isLoopbackOrigin(origin) {
  try {
    const url = new URL(String(origin || ''));
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1');
  } catch {
    return false;
  }
}

export function allowedChallengeOrigins({ publicUrl, bindHost, bindPort, allowLoopback = false } = {}) {
  const origins = new Set();
  const pub = String(publicUrl || '').replace(/\/$/, '');
  if (pub) {
    try { origins.add(new URL(pub).origin); } catch { /* ignore bad public URL */ }
  }
  if (allowLoopback && bindPort) {
    origins.add(`http://127.0.0.1:${bindPort}`);
    origins.add(`http://localhost:${bindPort}`);
    const host = String(bindHost || '').trim();
    if (host && host !== '0.0.0.0' && host !== '::' && host !== '127.0.0.1' && host !== 'localhost') {
      origins.add(`http://${host}:${bindPort}`);
    }
  }
  return [...origins];
}

export function resourcesMatch(a, b) {
  const left = parseResourceUrl(a);
  const right = parseResourceUrl(b);
  if (!left || !right) return false;
  if (left.origin !== right.origin) return false;
  if (left.path !== right.path) return false;
  return PASS_PROOF_ALLOWED_PATHS.includes(left.path);
}

export function originAllowed(resource, allowedOrigins) {
  const parsed = parseResourceUrl(resource);
  if (!parsed || !PASS_PROOF_ALLOWED_PATHS.includes(parsed.path)) return false;
  const allowed = Array.isArray(allowedOrigins) ? allowedOrigins : [];
  if (!allowed.length) return false;
  return allowed.includes(parsed.origin);
}

export function resolveChallengeResource(raw, baseUrl, allowedOrigins) {
  const text = String(raw || '').trim();
  const base = String(baseUrl || '').replace(/\/$/, '');
  const allowed = Array.isArray(allowedOrigins) ? allowedOrigins : (base ? [(() => { try { return new URL(base).origin; } catch { return ''; } })()].filter(Boolean) : []);
  if (!text) {
    const href = base ? `${base}/api/x402/signal` : '';
    return originAllowed(href, allowed) ? href : '';
  }
  if (PASS_PROOF_ALLOWED_PATHS.includes(text) || PASS_PROOF_ALLOWED_PATHS.includes(text.replace(/\/$/, ''))) {
    const path = text.startsWith('/') ? text.replace(/\/$/, '') : `/${text}`.replace(/\/$/, '');
    const href = base ? `${base}${path}` : '';
    return originAllowed(href, allowed) ? href : '';
  }
  const parsed = parseResourceUrl(text);
  if (!parsed) return '';
  return originAllowed(parsed.href, allowed) ? parsed.href : '';
}

// F24c-1/2: an IPv6 client controls at least a /64, so keying on the full
// address lets one host rotate past every per-IP limit. Limit per /64 and per /48.
function expandIpv6(s) {
  const [head, tail = ''] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = s.includes('::') ? (tail ? tail.split(':') : []) : [];
  const full = s.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return full.map((x) => (parseInt(x, 16) || 0).toString(16));
}
export function ipBucket(ip, prefix = 64) {
  let s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (s.includes('%')) s = s.split('%')[0];
  if (!s) return 'unknown';
  // IPv4: the address itself for the /64-equivalent key; the /24 for the wide (/48-equivalent) key.
  const v4Wide = (a) => (prefix === 48 ? `${a.split('.').slice(0, 3).join('.')}.0/24` : a);
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) return v4Wide(v4[1]);
  if (!s.includes(':')) return s;
  const full = expandIpv6(s);
  const padded = full.map((x) => String(x).padStart(4, '0'));
  if (padded.length >= 8 && padded.slice(0, 6).join(':') === '0000:0000:0000:0000:0000:ffff') {
    const a = parseInt(padded[6], 16);
    const b = parseInt(padded[7], 16);
    return v4Wide(`${(a >> 8) & 255}.${a & 255}.${(b >> 8) & 255}.${b & 255}`);
  }
  return full.slice(0, prefix === 48 ? 3 : 4).join(':') + `::/${prefix === 48 ? 48 : 64}`;
}
export const PASS_LIMITER_MAX_KEYS = 16384;
export const PASS_PROTECT_MS = 30 * 1000; // CFA-991 P2-I (Research): a row is protected only while young enough to be inside a signing window
export const PASS_PROTECT_MAX_PER_WIDE = 4; // CFA-991 P2-I: protect a row only if its /48 holds this many live rows or fewer
export const PASS_ISSUE_LIMIT_PER_WIDE = 120;
export const PASS_VICTIM_VISIT_CAP = 64; // CFA-992 P2-K: hard cap on index entries visited by one victim choice

// Research P3 (/24 neighbour): the IPv4 /24 groups rows and picks eviction victims, but the 120/min wide
// limiters key IPv4 per address, so a CGNAT/cloud neighbour cannot spend a holder's budget.
export function wideLimitKey(ip) {
  const wide = ipBucket(ip, 48);
  return wide.endsWith('.0/24') ? ipBucket(ip, 64) : wide;
}
export const PASS_LIMITER_PRUNE_MS = 15 * 1000;

export class SlidingWindowLimiter {
  constructor({ limit, windowMs = PASS_RATE_WINDOW_MS, maxKeys = PASS_LIMITER_MAX_KEYS } = {}) {
    this.limit = Number(limit) || 0;
    this.maxKeys = Number(maxKeys) || PASS_LIMITER_MAX_KEYS;
    this.windowMs = Number(windowMs) || PASS_RATE_WINDOW_MS;
    this.hits = new Map();
  }

  pruned(key, now = Date.now()) {
    const id = String(key || 'unknown');
    const cutoff = now - this.windowMs;
    const list = (this.hits.get(id) || []).filter((t) => t > cutoff);
    if (list.length) this.hits.set(id, list);
    else this.hits.delete(id);
    return list;
  }

  wouldAllow(key, now = Date.now()) {
    if (!(this.limit > 0)) return true;
    return this.pruned(key, now).length < this.limit;
  }

  take(key, now = Date.now()) {
    if (!(this.limit > 0)) return true;
    const list = this.pruned(key, now);
    if (list.length >= this.limit) return false;
    list.push(now);
    const id = String(key || 'unknown');
    if (!this.hits.has(id) && this.hits.size >= this.maxKeys) {
      // F24c-1: bound memory. Prune expired keys first; if still full, drop the
      // least recently created key (Map order). Never refuse because of the cap.
      this.prune(now);
      if (this.hits.size >= this.maxKeys) {
        // Drop the oldest eighth in one pass so the O(keys) prune is amortized.
        let drop = Math.ceil(this.maxKeys / 8);
        for (const k of this.hits.keys()) { this.hits.delete(k); if (--drop <= 0) break; }
      }
    }
    this.hits.set(id, list);
    return true;
  }

  // Full prune when budget is omitted (take() cap path). Request-path gc uses a budget
  // so one issue never scans every key (P2-H / F24c-1).
  prune(now = Date.now(), budget = Infinity) {
    const cutoff = now - this.windowMs;
    const max = Number.isFinite(budget) ? Math.max(0, budget) : this.hits.size + 1;
    if (!this._pruneIter) this._pruneIter = this.hits.keys();
    let left = max;
    while (left > 0) {
      const step = this._pruneIter.next();
      if (step.done) {
        this._pruneIter = this.hits.keys();
        break;
      }
      left -= 1;
      const list = (this.hits.get(step.value) || []).filter((ts) => ts > cutoff);
      if (list.length) this.hits.set(step.value, list);
      else this.hits.delete(step.value);
    }
  }
}

export function payerIpKey(payer, ip) {
  return `${normalizeAddress(payer) || 'unknown'}|${ip || 'unknown'}`;
}

export function unsignedChallenge({ payer, resource, now = Date.now(), ttlMs = PASS_CHALLENGE_TTL_MS } = {}) {
  const from = normalizeAddress(payer);
  const parsed = parseResourceUrl(resource);
  if (!from || !parsed) return { ok: false, reason: 'payer and resource are required' };
  const nonce = bufToHex(randomBytes(32));
  const ttl = Number.isFinite(Number(ttlMs)) ? Number(ttlMs) : PASS_CHALLENGE_TTL_MS;
  const expiresAtMs = now + ttl;
  const expiresAt = Math.floor(expiresAtMs / 1000);
  const url = parsed.href;
  return {
    ok: true,
    payer: from,
    resource: url,
    nonce,
    expiresAt,
    expiresAtMs,
    used: false,
    stored: false,
    ttlSeconds: Math.floor(ttl / 1000),
    message: passChallengeMessage({ payer: from, resource: url, nonce, expiresAt }),
  };
}

// Small binary min-heap (CFA-992 P2-K indexes). Entries are validated lazily when visited.
class MinHeap {
  constructor(less) { this.a = []; this.less = less; }
  get size() { return this.a.length; }
  peek() { return this.a[0]; }
  clear() { this.a = []; }
  push(x) {
    const a = this.a;
    a.push(x);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(a[i], a[p])) break;
      [a[i], a[p]] = [a[p], a[i]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) { a[0] = last; this._down(0); }
    return top;
  }
  _down(i) {
    const a = this.a;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < a.length && this.less(a[l], a[m])) m = l;
      if (r < a.length && this.less(a[r], a[m])) m = r;
      if (m === i) return;
      [a[i], a[m]] = [a[m], a[i]];
      i = m;
    }
  }
  retain(pred) {
    this.a = this.a.filter(pred);
    for (let i = (this.a.length >> 1) - 1; i >= 0; i -= 1) this._down(i);
  }
}

export class PassChallengeStore {
  constructor({
    ttlMs = PASS_CHALLENGE_TTL_MS,
    maxSize = PASS_CHALLENGE_MAX_DEFAULT,
    maxPerPayer = PASS_CHALLENGE_MAX_PER_PAYER,
    issueLimitPerPayer = PASS_ISSUE_LIMIT_PER_PAYER,
    issueLimitPerIp = PASS_ISSUE_LIMIT_PER_IP,
    issueLimitGlobal = PASS_ISSUE_LIMIT_GLOBAL,
    issueLimitPerWide,
    verifyLimitPerPayer = PASS_VERIFY_LIMIT_PER_PAYER,
    verifyLimitPerIp = PASS_VERIFY_LIMIT_PER_IP,
    windowMs = PASS_RATE_WINDOW_MS,
    maxLimiterKeys = PASS_LIMITER_MAX_KEYS,
    pruneMs = PASS_LIMITER_PRUNE_MS,
  } = {}) {
    this.ttlMs = ttlMs;
    this.maxSize = maxSize;
    this.maxPerPayer = maxPerPayer;
    this.rows = new Map();
    this._gcIter = null;
    this._lastRefuse = '';
    // CFA-992 P2-K incremental indexes. Every live row (unused, unexpired) is in exactly one /48 group
    // (_wides), one per-(payer,/64) list (_pairs), the expiry heap and the age queue. row.c marks "indexed live";
    // _unindex is the only place that decrements, and it is a no-op unless row.c, so each path decrements once.
    this._seq = 0;
    this._verSeq = 0;
    this._wides = new Map(); // /48 key -> { b, ver, list: Map<nonce,row> } (live rows, insertion order)
    this._pairs = new Map(); // payer|/64 -> row[] (live rows, insertion order; newest = last)
    this._expiry = new MinHeap((x, y) => x.m < y.m);
    this._dead = new MinHeap((x, y) => x.row.s < y.row.s);
    this._victims = new MinHeap((x, y) => (x.count !== y.count ? x.count > y.count : x.seq < y.seq));
    this._ageQ = [];
    this._ageHead = 0;
    const keys = { maxKeys: maxLimiterKeys };
    const wideIssue = issueLimitPerWide != null ? issueLimitPerWide : (issueLimitPerIp > 0 ? PASS_ISSUE_LIMIT_PER_WIDE : 0);
    const wideVerify = verifyLimitPerIp > 0 ? PASS_ISSUE_LIMIT_PER_WIDE : 0;
    this.issueByPayer = new SlidingWindowLimiter({ limit: issueLimitPerPayer, windowMs, ...keys });
    this.issueByIp = new SlidingWindowLimiter({ limit: issueLimitPerIp, windowMs, ...keys });
    this.issueByWide = new SlidingWindowLimiter({ limit: wideIssue, windowMs, ...keys });
    this.verifyByWide = new SlidingWindowLimiter({ limit: wideVerify, windowMs, ...keys });
    this.issueGlobal = new SlidingWindowLimiter({ limit: issueLimitGlobal, windowMs, ...keys });
    this.verifyByPayer = new SlidingWindowLimiter({ limit: verifyLimitPerPayer, windowMs, ...keys });
    this.verifyByIp = new SlidingWindowLimiter({ limit: verifyLimitPerIp, windowMs, ...keys });
    this._limiters = [this.issueByPayer, this.issueByIp, this.issueByWide, this.verifyByWide, this.issueGlobal, this.verifyByPayer, this.verifyByIp];
    this._timer = null;
    if (Number(pruneMs) > 0) {
      this._timer = setInterval(() => this.sweep(Date.now()), Number(pruneMs));
      this._timer.unref?.();
    }
  }

  get size() {
    return this.rows.size;
  }

  get limiterKeyCount() {
    return this._limiters.reduce((n, lim) => n + lim.hits.size, 0);
  }

  close() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  // Amortized TTL scan: a request never walks every row or every limiter key.
  // The unref'd timer sweep does a full pass (P2-H / F24c-1).
  gc(now = Date.now(), rowBudget = 32, limiterBudget = 32) {
    if (this.rows.size) {
      if (!this._gcIter) this._gcIter = this.rows.keys();
      let left = Math.max(0, rowBudget);
      while (left > 0) {
        const step = this._gcIter.next();
        if (step.done) {
          this._gcIter = this.rows.keys();
          break;
        }
        left -= 1;
        const row = this.rows.get(step.value);
        if (row && Number(row.m) <= now) this.forgetRow(step.value, now);
      }
    }
    for (const lim of this._limiters) lim.prune(now, limiterBudget);
  }

  sweep(now = Date.now()) {
    this.gc(now, this.rows.size + 1, Infinity);
  }

  // ---- CFA-992 P2-K: incremental indexes (no full scans on the request path) ----

  // Register a freshly stored row as live.
  _index(nonce, row, now) {
    this._advance(now);
    row.n = nonce;
    row.s = ++this._seq;
    row.c = true;
    row.k = `${row.p}|${row.i || 'unknown'}`;
    let W = this._wides.get(row.b);
    if (!W) {
      W = { b: row.b, ver: 0, list: new Map() };
      this._wides.set(row.b, W);
    }
    W.list.set(nonce, row);
    let arr = this._pairs.get(row.k);
    if (!arr) {
      arr = [];
      this._pairs.set(row.k, arr);
    }
    arr.push(row);
    this._expiry.push({ m: Number(row.m), nonce, row });
    this._ageQ.push(row);
    this._refresh(W, now);
    if (this._expiry.size > 2 * this.rows.size + 4096) {
      this._expiry.retain((e) => e.row.c && this.rows.get(e.nonce) === e.row);
    }
  }

  // The single live -> not-live transition. Decrements counts / pair lists exactly once (row.c guard).
  _unindex(row, now) {
    if (!row.c) return false;
    row.c = false;
    const W = this._wides.get(row.b);
    if (W) W.list.delete(row.n);
    const arr = this._pairs.get(row.k);
    if (arr) {
      const i = arr.lastIndexOf(row);
      if (i >= 0) arr.splice(i, 1);
      if (!arr.length) this._pairs.delete(row.k);
    }
    if (W) this._refresh(W, now);
    return true;
  }

  // A row that is used or expired stays in the store (evictable first) but leaves the live indexes.
  _die(row, now) {
    if (!this._unindex(row, now)) return;
    this._dead.push({ nonce: row.n, row });
    if (this._dead.size > 2 * this.rows.size + 4096) {
      this._dead.retain((e) => this.rows.get(e.nonce) === e.row);
    }
  }

  // Burn path (verify): mark used, then leave the live indexes once.
  _burn(row, now) {
    row.u = true;
    this._die(row, now);
  }

  // Reconcile silent expiry and protection aging up to \`now\`. Each row expires once and ages once, so
  // this is amortised O(1) per row; it runs at the start of every victim choice and insert.
  reconcile(now = Date.now()) {
    this._advance(now);
  }

  _advance(now) {
    const ex = this._expiry;
    while (ex.size && ex.peek().m <= now) {
      const e = ex.pop();
      if (e.row.c && this.rows.get(e.nonce) === e.row) this._die(e.row, now);
    }
    const q = this._ageQ;
    let h = this._ageHead;
    while (h < q.length && now - Number(q[h].t) > PASS_PROTECT_MS) {
      const row = q[h];
      q[h] = null;
      h += 1;
      if (row.c) {
        const W = this._wides.get(row.b);
        // A fat /48 has no protected rows, so aging cannot change its victim.
        if (W && W.list.size <= PASS_PROTECT_MAX_PER_WIDE) this._refresh(W, now);
      }
    }
    this._ageHead = h;
    if (h > 1024 && h * 2 > q.length) {
      q.splice(0, h);
      this._ageHead = 0;
    }
  }

  // Protected = newest live row of its (payer,/64) list AND its /48 holds <= 4 live rows AND <= 30 s old.
  _isProtected(row, groupSize, now) {
    if (groupSize > PASS_PROTECT_MAX_PER_WIDE) return false;
    const arr = this._pairs.get(row.k);
    return Boolean(arr) && arr[arr.length - 1] === row && now - Number(row.t) <= PASS_PROTECT_MS;
  }

  _pushVictim(W, now) {
    const n = W.list.size;
    let pick = null;
    if (n > PASS_PROTECT_MAX_PER_WIDE) {
      pick = W.list.values().next().value; // fat /48: nothing is protected; oldest live row
    } else {
      for (const row of W.list.values()) {
        if (!this._isProtected(row, n, now)) { pick = row; break; } // <= 4 rows
      }
    }
    if (pick) this._victims.push({ count: n, seq: pick.s, b: W.b, ver: W.ver, row: pick });
  }

  _refresh(W, now) {
    W.ver = ++this._verSeq;
    if (!W.list.size) {
      this._wides.delete(W.b);
      return;
    }
    this._pushVictim(W, now);
    if (this._victims.size > 4 * this._wides.size + 4096) this._rebuildVictims(now);
  }

  _rebuildVictims(now) {
    this._victims.clear();
    for (const W of this._wides.values()) {
      W.ver = ++this._verSeq;
      this._pushVictim(W, now);
    }
  }

  // Live check of a candidate when it is visited (expiry, use and protection are re-evaluated now).
  _evictableNow(W, row, now) {
    return row.c && !row.u && Number(row.m) > now && W.list.get(row.n) === row && !this._isProtected(row, W.list.size, now);
  }

  outstandingFor(payer, now = Date.now(), ip) {
    const from = normalizeAddress(payer);
    const arr = this._pairs.get(`${from}|${ip || 'unknown'}`);
    let n = 0;
    if (arr) for (const row of arr) if (!row.u && Number(row.m) > now) n += 1;
    return n;
  }

  evictOldestUnused(payer, ip, now = Date.now()) {
    const from = normalizeAddress(payer);
    const arr = this._pairs.get(`${from}|${ip || 'unknown'}`);
    if (!arr) return '';
    for (const row of arr) {
      if (!row.u && Number(row.m) > now) {
        this.forgetRow(row.n, now);
        return row.n;
      }
    }
    return '';
  }

  // TEST-ONLY REFERENCE: live unused row count per /48 (or IPv4 /24), from scratch.
  liveCountsByWide(now = Date.now()) {
    const counts = new Map();
    for (const row of this.rows.values()) {
      if (row.u || Number(row.m) <= now) continue;
      counts.set(row.b, (counts.get(row.b) || 0) + 1);
    }
    return counts;
  }

  // Newest unused row of each (payer, /64) is protected from flood eviction (CFA-986 P2-G),
  // but only while its /48 holds PASS_PROTECT_MAX_PER_WIDE or fewer live rows (CFA-991 P2-I).
  // A /48 cannot fill the store with protected rows: past the threshold its rows are evictable.
  protectedNonces(now = Date.now(), counts = this.liveCountsByWide(now)) {
    const best = new Map();
    for (const [nonce, row] of this.rows) {
      if (row.u || Number(row.m) <= now) continue;
      if ((counts.get(row.b) || 0) > PASS_PROTECT_MAX_PER_WIDE) continue;
      const k = `${row.p}|${row.i || 'unknown'}`;
      const prev = best.get(k);
      const t = Number(row.t) || 0;
      if (!prev || t >= prev.t) best.set(k, { nonce, t });
    }
    // Research P2-I: protection also expires. Only a row issued within PASS_PROTECT_MS is protected, so
    // a store full of lean /48s (e.g. 4,096 /48s x 4 rows) cannot stay protected: after 30 s every row is
    // evictable and the fattest-/48 rule applies again.
    return new Set([...best.values()].filter((x) => now - x.t <= PASS_PROTECT_MS).map((x) => x.nonce));
  }

  // TEST-ONLY REFERENCE (CFA-992 P2-K): the from-scratch O(rows) logic of 76d8d245. Production uses the
  // incremental indexes; the property test compares both after every operation.
  // Pick (without mutating) the row to evict when the store is full:
  //  (a) the oldest used/expired row; else
  //  (b) the oldest UNPROTECTED live row of the /48 holding the most live rows.
  // If that /48 is the requester's own, refuse ('own'); if no live row is unprotected, refuse ('all').
  // Either way only this requester is refused; there is no global budget.
  chooseVictimReference(now = Date.now(), ownWide = '') {
    let used = '', usedT = Infinity;
    for (const [nonce, row] of this.rows) {
      if (!(row.u || Number(row.m) <= now)) continue;
      const t = Number(row.t) || 0;
      if (t < usedT) { usedT = t; used = nonce; }
    }
    if (used) return { nonce: used, refuse: '' };
    const counts = this.liveCountsByWide(now);
    const protectedSet = this.protectedNonces(now, counts);
    const oldest = new Map();
    for (const [nonce, row] of this.rows) {
      if (row.u || Number(row.m) <= now || protectedSet.has(nonce)) continue;
      const ts = Number(row.t) || 0;
      const prev = oldest.get(row.b);
      if (!prev || ts < prev.t) oldest.set(row.b, { nonce, t: ts });
    }
    let fat = '';
    let fatN = -1;
    for (const b of oldest.keys()) {
      const n = counts.get(b) || 0;
      if (n > fatN) { fatN = n; fat = b; }
    }
    if (!fat) return { nonce: '', refuse: 'all' };
    if (ownWide && fat === ownWide) return { nonce: '', refuse: 'own' };
    return { nonce: oldest.get(fat).nonce, refuse: '' };
  }

  evictOldestUnusedAny(now = Date.now(), ownWide = '') {
    const pick = this.chooseVictim(now, ownWide);
    this._lastRefuse = pick.refuse;
    if (!pick.nonce) return '';
    this.forgetRow(pick.nonce, now);
    return pick.nonce;
  }

  // Victim choice, same rule as chooseVictimReference (76d8d245) but from the indexes:
  //  (a) oldest used/expired row; else (b) the oldest unprotected live row of the /48 with the most live rows.
  // 'own' when that /48 is the requester's; 'all' when no live row is unprotected. Stale victim-index entries
  // are skipped (a cursor into the heap that persists across requests). The _victims loop visits at most
  // PASS_VICTIM_VISIT_CAP entries per request, then rebuilds once (bounded by the /48 group count) and fails
  // closed with 'all' if it still cannot settle.
  // Research F24e-1 / Auditor CFA-993: stale _dead entries (rows already forgotten by gc or sweep) are popped
  // without a cap. Each is pushed once and popped once, so this is amortised O(log n). Capping it made the
  // choice fail closed ('all') while used/expired (or later live) rows were still evictable. The _victims
  // loop has its own visit budget; dead-loop pops cannot spend it. The _dead loop is finite: every iteration
  // either returns or pops, so it cannot run forever.
  chooseVictim(now = Date.now(), ownWide = '') {
    this._advance(now);
    for (;;) {
      const d = this._dead.peek();
      if (!d) break;
      if (this.rows.get(d.nonce) === d.row) return { nonce: d.nonce, refuse: '' };
      this._dead.pop();
    }
    let visits = 0;
    let rebuilt = false;
    for (;;) {
      if (visits >= PASS_VICTIM_VISIT_CAP) {
        if (rebuilt) return { nonce: '', refuse: 'all' };
        rebuilt = true;
        visits = 0;
        this._rebuildVictims(now);
      }
      const e = this._victims.peek();
      if (!e) return { nonce: '', refuse: 'all' };
      const W = this._wides.get(e.b);
      const current = W && W.ver === e.ver;
      if (current && this._evictableNow(W, e.row, now)) {
        if (ownWide && e.b === ownWide) return { nonce: '', refuse: 'own' };
        return { nonce: e.row.n, refuse: '' };
      }
      this._victims.pop();
      visits += 1;
      if (current) this._refresh(W, now); // live check failed: repair this group's entry
    }
  }

  // Make room without going over maxSize. Never evict a protected live holder row.
  // When nothing is evictable, refuse this requester only (429).
  ensureStoreRoom(now = Date.now(), ownWide = '') {
    if (this.rows.size < this.maxSize) return true;
    if (this.evictOldestUnusedAny(now, ownWide) && this.rows.size < this.maxSize) return true;
    return this.rows.size < this.maxSize;
  }

  // F24d-2: dry run of ensureStoreRoom for a non-holder, so "store is full" is the same answer for a
  // holder and a lookalike. Never evicts. O(1) amortised.
  storeWouldRefuse(now = Date.now(), ownWide = '') {
    if (this.rows.size < this.maxSize) return false;
    return !this.chooseVictim(now, ownWide).nonce;
  }

  forgetRow(nonce, now = Date.now()) {
    const row = this.rows.get(nonce);
    if (!row) return;
    this._unindex(row, now);
    this.rows.delete(nonce);
  }

  // Lookalike non-holder replies are charged per-IP only, never the global bucket (CFA-982 P2-F).
  allowAnonymousIssue({ ip, payer, now = Date.now() } = {}) {
    const ipKey = ipBucket(ip);
    const wide = ipBucket(ip, 48);
    const wideKey = wideLimitKey(ip); // per-address for IPv4 (Research P3); the /48 for IPv6
    const payerIp = payerIpKey(payer, ipKey);
    if (!this.issueByIp.wouldAllow(ipKey, now) || !this.issueByWide.wouldAllow(wideKey, now) || (payer && !this.issueByPayer.wouldAllow(payerIp, now))) {
      return { ok: false, reason: 'challenge issuance rate limited', status: 429 };
    }
    // F24d-2: a holder gets 429 'challenge store is full' when nothing is evictable; give a lookalike
    // the same answer in the same order, so the store-full state is not a holder oracle.
    if (this.storeWouldRefuse(now, wide)) {
      return { ok: false, reason: 'challenge store is full', status: 429 };
    }
    this.issueByIp.take(ipKey, now);
    this.issueByWide.take(wideKey, now);
    if (payer) this.issueByPayer.take(payerIp, now);
    return { ok: true };
  }

  issue({ payer, resource, now = Date.now(), ttlMs, hasPass, ip, allowedOrigins } = {}) {
    const from = normalizeAddress(payer);
    const parsed = parseResourceUrl(resource);
    if (!from || !parsed) return { ok: false, reason: 'payer and resource are required' };
    if (!PASS_PROOF_ALLOWED_PATHS.includes(parsed.path)) {
      return { ok: false, reason: 'resource is not a pass-access URL' };
    }
    if (allowedOrigins && !originAllowed(parsed.href, allowedOrigins)) {
      return { ok: false, reason: 'resource origin is not this shop' };
    }
    if (!hasPass) return { ok: false, reason: 'no active pass for this payer' };
    this.gc(now);
    const ipKey = ipBucket(ip);
    const wide = ipBucket(ip, 48);
    const wideKey = wideLimitKey(ip); // per-address for IPv4 (Research P3); the /48 for IPv6
    const payerIp = payerIpKey(from, ipKey);
    if (!this.issueGlobal.wouldAllow('g', now) || !this.issueByPayer.wouldAllow(payerIp, now) || !this.issueByIp.wouldAllow(ipKey, now) || !this.issueByWide.wouldAllow(wideKey, now)) {
      return { ok: false, reason: 'challenge issuance rate limited', status: 429 };
    }
    if (this.outstandingFor(from, now, ipKey) >= this.maxPerPayer) {
      // CFA-979 P2-C: evict the oldest unused challenge for this (payer, IP)
      // instead of locking the holder out with 429.
      this.evictOldestUnused(from, ipKey, now);
    }
    if (this.rows.size >= this.maxSize && !this.ensureStoreRoom(now, wide)) {
      return { ok: false, reason: 'challenge store is full', status: 429 };
    }
    this.issueGlobal.take('g', now);
    this.issueByPayer.take(payerIp, now);
    this.issueByIp.take(ipKey, now);
    this.issueByWide.take(wideKey, now);
    const nonce = bufToHex(randomBytes(32));
    const ttl = Number.isFinite(Number(ttlMs)) ? Number(ttlMs) : this.ttlMs;
    const expiresAtMs = now + ttl;
    const expiresAt = Math.floor(expiresAtMs / 1000);
    const url = parsed.href;
    const message = passChallengeMessage({ payer: from, resource: url, nonce, expiresAt });
    const row = { p: from, r: url, e: expiresAt, m: expiresAtMs, u: false, i: ipKey, b: wide, t: now };
    this.rows.set(nonce, row);
    this._index(nonce, row, now);
    if (this.rows.size > this.maxSize) this.ensureStoreRoom(now, wide);
    return {
      ok: true,
      payer: from,
      resource: url,
      nonce,
      expiresAt,
      expiresAtMs,
      used: false,
      ttlSeconds: Math.floor(ttl / 1000),
      message,
    };
  }

  peek(nonce) {
    const key = normalizeHex32(nonce);
    const row = key ? this.rows.get(key) : null;
    if (!row) return null;
    return { payer: row.p, resource: row.r, nonce: key, expiresAt: row.e, expiresAtMs: row.m, used: row.u };
  }

  verify({ payer, resource, nonce, expiresAt, signature, now = Date.now(), passActive, ip, allowedOrigins } = {}) {
    const from = normalizeAddress(payer);
    const nonceHex = normalizeHex32(nonce);
    const url = String(resource || '').trim();
    const exp = Number(expiresAt);
    if (!from) return { ok: false, reason: 'payer must be a 0x-prefixed 20-byte address' };
    if (!url) return { ok: false, reason: 'resource is required' };
    if (!nonceHex) return { ok: false, reason: 'nonce is required' };
    if (!Number.isFinite(exp) || exp <= 0) return { ok: false, reason: 'expiresAt is required' };
    if (!SIG_RE.test(String(signature || '').trim())) return { ok: false, reason: 'signature must be a 65-byte hex value' };
    const row = this.rows.get(nonceHex);
    if (!row) {
      this.gc(now);
      return { ok: false, reason: PASS_PROOF_REFUSED };
    }
    if (row.u) return { ok: false, reason: PASS_PROOF_REFUSED };
    if (Number(row.m) <= now || Number(row.e) <= Math.floor(now / 1000)) {
      this.forgetRow(nonceHex, now);
      this.gc(now);
      return { ok: false, reason: PASS_PROOF_REFUSED };
    }
    this.gc(now);
    if (row.p !== from) return { ok: false, reason: PASS_PROOF_REFUSED };
    if (row.r !== url) return { ok: false, reason: PASS_PROOF_REFUSED };
    if (Number(row.e) !== Math.floor(exp)) return { ok: false, reason: PASS_PROOF_REFUSED };
    if (allowedOrigins && !originAllowed(url, allowedOrigins)) {
      this._burn(row, now);
      return { ok: false, reason: PASS_PROOF_REFUSED };
    }
    // CFA-977 / F24-1: burn before any recovery so a failed proof cannot be retried.
    this._burn(row, now);
    const active = typeof passActive === 'function' ? Boolean(passActive(from)) : passActive !== false;
    if (!active) return { ok: false, reason: PASS_PROOF_REFUSED };
    const ipKey = ipBucket(ip);
    const wide = ipBucket(ip, 48);
    const wideKey = wideLimitKey(ip); // per-address for IPv4 (Research P3); the /48 for IPv6
    const payerIp = payerIpKey(from, ipKey);
    if (!this.verifyByPayer.wouldAllow(payerIp, now) || !this.verifyByIp.wouldAllow(ipKey, now) || !this.verifyByWide.wouldAllow(wideKey, now)) {
      // F24d-2: same outcome as every other refusal (no recovery runs), so the verify limiter,
      // which only real rows reach, does not reveal that the payer holds a pass.
      return { ok: false, reason: PASS_PROOF_REFUSED };
    }
    this.verifyByPayer.take(payerIp, now);
    this.verifyByIp.take(ipKey, now);
    this.verifyByWide.take(wideKey, now);
    const message = passChallengeMessage({ payer: from, resource: url, nonce: nonceHex, expiresAt: row.e });
    if (!verifyPersonalSignature(message, signature, from)) {
      return { ok: false, reason: PASS_PROOF_REFUSED };
    }
    return { ok: true, payer: from, resource: url, nonce: nonceHex };
  }
}

export function parsePassProofHeader(header) {
  const raw = String(header || '').trim();
  if (!raw) return null;
  for (const text of [raw, Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')]) {
    try {
      const json = JSON.parse(text);
      if (json && typeof json === 'object') return json;
    } catch {
      continue;
    }
  }
  return null;
}

export function encodePassProofHeader(proof) {
  return Buffer.from(JSON.stringify({
    payer: normalizeAddress(proof.payer),
    resource: String(proof.resource || '').trim(),
    nonce: normalizeHex32(proof.nonce),
    expiresAt: Number(proof.expiresAt),
    signature: String(proof.signature || '').trim(),
  }), 'utf8').toString('base64');
}

export function challengeDocument(issued, { publicUrl } = {}) {
  const base = String(publicUrl || '').replace(/\/$/, '');
  return {
    protocol: PASS_PROOF_PROTOCOL,
    payer: issued.payer,
    resource: issued.resource,
    nonce: issued.nonce,
    expiresAt: issued.expiresAt,
    ttlSeconds: issued.ttlSeconds,
    sign: 'personal_sign',
    header: PASS_PROOF_HEADER,
    challenge: base ? `${base}${PASS_CHALLENGE_PATH}` : PASS_CHALLENGE_PATH,
    message: issued.message,
    instruction: PASS_ACCESS_INSTRUCTION,
  };
}

function privateKeyScalar(privateKey) {
  const hex = String(privateKey || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('private key must be 32 bytes');
  const d = BigInt('0x' + hex);
  if (d === 0n || d >= N) throw new Error('private key is out of range');
  return d;
}

export function addressFromPrivateKey(privateKey) {
  const pub = pointMul({ x: GX, y: GY }, privateKeyScalar(privateKey));
  if (!pub) throw new Error('invalid private key');
  return addressFromPublicKey(Buffer.concat([toBytes32(pub.x), toBytes32(pub.y)].map((h) => hexToBuf(h))));
}

// Test helper. Production access checks only verify; they never call this.
export function signPersonalMessage(privateKey, message) {
  const d = privateKeyScalar(privateKey);
  const want = addressFromPrivateKey(privateKey);
  const digest = personalSignDigest(message);
  const z = BigInt(bufToHex(digest));
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const k = privateKeyScalar(bufToHex(randomBytes(32)));
    const R = pointMul({ x: GX, y: GY }, k);
    if (!R) continue;
    const r = mod(R.x, N);
    if (r === 0n) continue;
    let s = mod(modInv(k, N) * mod(z + r * d, N), N);
    if (s === 0n) continue;
    let recId = Number(R.y & 1n);
    if (s > N_HALF) {
      s = N - s;
      recId ^= 1;
    }
    const sig = '0x' + toBytes32(r).slice(2) + toBytes32(s).slice(2) + (27 + recId).toString(16).padStart(2, '0');
    // Check v without counting as a production recovery in stats.
    const before = recoverStats.calls;
    const recovered = recoverAddressInner(digest, sig);
    recoverStats.calls = before;
    if (recovered === want) return { signature: sig, address: want };
  }
  throw new Error('could not find a recovery id for the signature');
}
