/**
 * Common Bell & Bellbook — Self-contained Cloudflare Worker Module
 * $0 spend, zero external dependencies, no PII.
 *
 * Exports:
 *   - default { fetch(request, env) }
 *   - handleBellRequest(request, env, options)
 *   - createMemoryKV()
 *   - canonicalJson(value)
 *   - sha256Hex(input)
 *   - computeEntryHash(prevHash, entryCore)
 *   - verifyLogChain(entries)
 *   - validateBellListing(payload)
 *   - stripHtmlAndControl(input)
 *   - isDisallowedHost(hostname)
 *   - BELL_CONSTANTS
 */

export const BELL_CONSTANTS = Object.freeze({
  BEL_CHAR: "\u0007",
  BEL_HEX: "0x07",
  RATE_LIMIT_MS: 10_000,
  ENTRY_TTL_DAYS: 30,
  ENTRY_TTL_MS: 30 * 24 * 60 * 60 * 1000,
  MAX_BODY_BYTES: 4096,
  MAX_RECENT_RINGS: 5,
  MAX_LOG_ENTRIES: 500,
  MAX_JWKS_BYTES: 32_768,
  JWKS_TIMEOUT_MS: 4000,
  SUPPORTED_ALGS: Object.freeze(["ES256", "Ed25519"]),
  GENESIS_HASH: "0".repeat(64),
  HANDLE_MIN: 3,
  HANDLE_MAX: 32,
  LABEL_MAX: 48,
  MESSAGE_MAX: 60,
  TAG_MAX_COUNT: 3,
  TAG_MAX_LEN: 20,
});

const KV_KEYS = Object.freeze({
  STATE: "bell:state",
  LOG: "bell:log",
  DIRECTORY: "bell:directory",
  RATE_PREFIX: "bell:rl:",
});

const HANDLE_RE = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;
const TAG_RE = /^[a-z0-9][a-z0-9-]{0,19}$/;
const EMAIL_RE = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/;
const PHONE_RE = /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]\d{3}[\s.-]\d{4}(?!\w)|\b\d{10,15}\b/;
const ADDRESS_RE = /\b(?:p\.?\s*o\.?\s*box\s+\d+|\d{1,6}\s+(?:[a-z0-9.'-]+\s+){1,4}(?:st|street|ave|avenue|rd|road|blvd|boulevard|ln|lane|dr|drive|way|ct|court|pl|place|pkwy|parkway|cir|circle|hwy|highway|suite|ste|apt|apartment)\b\.?)/i;

// ---------------------------------------------------------------------------
// Crypto & Canonical JSON (Web Crypto API, Node 18+ & Cloudflare Workers)
// ---------------------------------------------------------------------------

async function getCrypto() {
  if (globalThis.crypto && globalThis.crypto.subtle) {
    return globalThis.crypto;
  }
  const nodeCrypto = await import("node:crypto");
  return nodeCrypto.webcrypto;
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
}

export async function sha256Hex(input) {
  const c = await getCrypto();
  const data = new TextEncoder().encode(input);
  const digest = await c.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function randomTokenHex(byteLen = 24) {
  const c = await getCrypto();
  const bytes = new Uint8Array(byteLen);
  c.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function base64UrlToBytes(b64u) {
  if (typeof b64u !== "string" || !/^[A-Za-z0-9_-]+$/.test(b64u)) {
    return null;
  }
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64u.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function computeEntryHash(prevHash, entryCore) {
  return sha256Hex(prevHash + canonicalJson(entryCore));
}

export async function verifyLogChain(entries, options = {}) {
  if (!Array.isArray(entries)) {
    return { valid: false, reason: "log must be an array" };
  }
  const anchorHash =
    typeof options.anchorHash === "string" && options.anchorHash
      ? options.anchorHash
      : BELL_CONSTANTS.GENESIS_HASH;
  const anchorSeq =
    typeof options.anchorSeq === "number" && Number.isInteger(options.anchorSeq) && options.anchorSeq >= 0
      ? options.anchorSeq
      : 0;
  let expectedPrev = anchorHash;
  let expectedSeq = anchorSeq;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || typeof entry !== "object") {
      return { valid: false, index: i, reason: "invalid entry object" };
    }
    const { entry_hash, prev_hash, ...core } = entry;
    if (prev_hash !== expectedPrev) {
      return { valid: false, index: i, seq: entry.seq, reason: "prev_hash mismatch" };
    }
    if (typeof entry.seq !== "number" || entry.seq <= expectedSeq) {
      return { valid: false, index: i, seq: entry.seq, reason: "non-monotonic seq" };
    }
    const recomputed = await computeEntryHash(prev_hash, core);
    if (!constantTimeEqualHex(recomputed, entry_hash)) {
      return { valid: false, index: i, seq: entry.seq, reason: "entry_hash mismatch" };
    }
    expectedPrev = entry_hash;
    expectedSeq = entry.seq;
  }
  return { valid: true, count: entries.length, head_hash: expectedPrev };
}

// ---------------------------------------------------------------------------
// SSRF Guard & Signed-Ring Verification (ES256 / Ed25519 via Web Crypto)
// ---------------------------------------------------------------------------

export function isDisallowedHost(hostname) {
  if (typeof hostname !== "string" || !hostname) return true;
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h) return true;

  // Local / reserved hostnames
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h === "metadata.google.internal" ||
    h === "0.0.0.0"
  ) {
    return true;
  }

  // IPv6 literals (reject loopback, unspecified, link-local, unique-local, IPv4-mapped)
  if (h.includes(":")) {
    if (
      h === "::1" ||
      h === "::" ||
      h.startsWith("fe80:") ||
      h.startsWith("fc") ||
      h.startsWith("fd") ||
      h.startsWith("::ffff:")
    ) {
      return true;
    }
    // Reject all raw IPv6 literals for extra safety on JWKS fetches
    return true;
  }

  // IPv4 literal checks
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number(n));
    if (octets.some((o) => o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  }

  // Require a dotted hostname (reject bare single-label internal service names)
  if (!h.includes(".")) return true;

  return false;
}

function jwkMatchesAlg(jwk, alg) {
  if (!jwk || typeof jwk !== "object") return false;
  if (jwk.alg && jwk.alg !== alg) return false;
  if (alg === "ES256") {
    return jwk.kty === "EC" && jwk.crv === "P-256" && typeof jwk.x === "string" && typeof jwk.y === "string";
  }
  if (alg === "Ed25519") {
    return jwk.kty === "OKP" && jwk.crv === "Ed25519" && typeof jwk.x === "string";
  }
  return false;
}

async function readResponseTextBounded(res, maxBytes) {
  const cl = res.headers?.get?.("Content-Length");
  if (cl && Number(cl) > maxBytes) {
    return { ok: false, error: "JWKS response exceeds maximum size" };
  }

  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel errors
          }
          return { ok: false, error: "JWKS response exceeds maximum size" };
        }
        chunks.push(value);
      }
    } catch {
      return { ok: false, error: "Unable to read JWKS response body" };
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, text: new TextDecoder().decode(merged) };
  }

  const text = await res.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    return { ok: false, error: "JWKS response exceeds maximum size" };
  }
  return { ok: true, text };
}

async function fetchJwksSafe(origin, fetchFn) {
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return { ok: false, status: 400, error: "Invalid reach origin URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, status: 400, error: "JWKS origin must use https://" };
  }
  if (isDisallowedHost(parsed.hostname)) {
    return { ok: false, status: 400, error: "JWKS origin rejected (loopback/private/internal host)" };
  }

  const jwksUrl = `${parsed.origin}/.well-known/jwks.json`;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), BELL_CONSTANTS.JWKS_TIMEOUT_MS)
    : null;

  let res;
  try {
    res = await fetchFn(jwksUrl, {
      method: "GET",
      redirect: "manual",
      headers: { Accept: "application/json" },
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err) {
    return {
      ok: false,
      status: 400,
      error: `Unable to fetch JWKS from ${parsed.origin}: ${err?.name === "AbortError" ? "timeout" : "network error"}`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (res && res.status >= 300 && res.status < 400) {
    return {
      ok: false,
      status: 400,
      error: `JWKS redirects are not allowed (HTTP ${res.status})`,
    };
  }
  if (!res || !res.ok) {
    return {
      ok: false,
      status: 400,
      error: `JWKS fetch failed with HTTP ${res ? res.status : "error"}`,
    };
  }

  const bounded = await readResponseTextBounded(res, BELL_CONSTANTS.MAX_JWKS_BYTES);
  if (!bounded.ok) {
    return { ok: false, status: 400, error: bounded.error };
  }

  let data;
  try {
    data = JSON.parse(bounded.text);
  } catch {
    return { ok: false, status: 400, error: "Malformed JWKS JSON" };
  }

  if (!data || typeof data !== "object" || !Array.isArray(data.keys)) {
    return { ok: false, status: 400, error: "Malformed JWKS: missing keys array" };
  }

  return { ok: true, origin: parsed.origin, keys: data.keys };
}

async function verifySignedRing({ auth, handle, reach, latestSeq, latestHash, fetchFn, nowIso }) {
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) {
    return { ok: false, status: 400, error: "auth must be an object" };
  }

  if (!handle || !reach) {
    return {
      ok: false,
      status: 400,
      error: "Signed rings require handle and reach (e.g. list: true)",
    };
  }

  const { challenge_seq, challenge_hash, alg, kid, sig } = auth;
  if (typeof challenge_seq !== "number" || typeof challenge_hash !== "string") {
    return { ok: false, status: 400, error: "auth.challenge_seq and auth.challenge_hash are required" };
  }
  if (!BELL_CONSTANTS.SUPPORTED_ALGS.includes(alg)) {
    return { ok: false, status: 400, error: 'auth.alg must be "ES256" or "Ed25519"' };
  }
  if (typeof sig !== "string" || !sig.trim()) {
    return { ok: false, status: 400, error: "auth.sig (base64url) is required" };
  }

  // (a) Check replay / challenge head match
  if (challenge_seq !== latestSeq || !constantTimeEqualHex(challenge_hash, latestHash)) {
    return {
      ok: false,
      status: 401,
      error: "Challenge mismatch or stale chain head (replay rejected)",
    };
  }

  // (b) Fetch JWKS from <reach_origin>/.well-known/jwks.json with SSRF guard
  const jwksRes = await fetchJwksSafe(reach, fetchFn);
  if (!jwksRes.ok) return jwksRes;

  // (c) Match kid (or single matching key for alg)
  let candidates = jwksRes.keys.filter((k) => jwkMatchesAlg(k, alg));
  if (typeof kid === "string" && kid.trim()) {
    const wanted = kid.trim();
    candidates = candidates.filter((k) => k.kid === wanted);
    if (candidates.length === 0) {
      return { ok: false, status: 401, error: `No matching ${alg} key found for kid "${wanted}"` };
    }
  } else if (candidates.length !== 1) {
    return {
      ok: false,
      status: 401,
      error:
        candidates.length === 0
          ? `No matching ${alg} key found in JWKS`
          : "Multiple matching keys in JWKS; specify auth.kid",
    };
  }

  const jwk = candidates[0];
  const sigBytes = base64UrlToBytes(sig.trim());
  if (!sigBytes) {
    return { ok: false, status: 400, error: "auth.sig is not valid base64url" };
  }

  // Construct canonical challenge payload
  const challengePayload = canonicalJson({
    hash: challenge_hash,
    handle,
    reach,
    seq: challenge_seq,
  });
  const payloadBytes = new TextEncoder().encode(challengePayload);

  const c = await getCrypto();
  let verified = false;
  try {
    if (alg === "ES256") {
      const pubJwk = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
      const key = await c.subtle.importKey(
        "jwk",
        pubJwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"]
      );
      verified = await c.subtle.verify(
        { name: "ECDSA", hash: { name: "SHA-256" } },
        key,
        sigBytes,
        payloadBytes
      );
    } else if (alg === "Ed25519") {
      const pubJwk = { kty: "OKP", crv: "Ed25519", x: jwk.x };
      const key = await c.subtle.importKey("jwk", pubJwk, { name: "Ed25519" }, false, ["verify"]);
      verified = await c.subtle.verify({ name: "Ed25519" }, key, sigBytes, payloadBytes);
    }
  } catch (err) {
    return {
      ok: false,
      status: 401,
      error: `Signature verification failed: ${err?.message || "crypto error"}`,
    };
  }

  if (!verified) {
    return { ok: false, status: 401, error: "Invalid signature" };
  }

  return {
    ok: true,
    value: {
      status: "verified",
      verified_at: nowIso,
      verified_origin: jwksRes.origin,
      key_id: typeof jwk.kid === "string" ? jwk.kid : null,
      alg,
    },
  };
}

// ---------------------------------------------------------------------------
// Storage Adapter (Cloudflare KV + In-Memory Fallback)
// ---------------------------------------------------------------------------

export function createMemoryKV() {
  const store = new Map();
  return {
    async get(key, type = "text") {
      const entry = store.get(key);
      if (!entry) return null;
      if (entry.expiresAt && Date.now() > entry.expiresAt) {
        store.delete(key);
        return null;
      }
      if (type === "json") return JSON.parse(entry.value);
      return entry.value;
    },
    async put(key, value, options = {}) {
      const str = typeof value === "string" ? value : JSON.stringify(value);
      const expiresAt =
        options && typeof options.expirationTtl === "number"
          ? Date.now() + options.expirationTtl * 1000
          : null;
      store.set(key, { value: str, expiresAt });
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

const defaultMemoryKV = createMemoryKV();

function resolveKV(env) {
  if (env && env.BELL_KV && typeof env.BELL_KV.get === "function") {
    return env.BELL_KV;
  }
  return defaultMemoryKV;
}

async function readJson(kv, key, fallback) {
  const raw = await kv.get(key, "text");
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJson(kv, key, value, options) {
  await kv.put(key, JSON.stringify(value), options);
}

function getChainHead(state, log) {
  const latestSeq = log.length > 0 ? log[log.length - 1].seq : state.seq || 0;
  const latestHash =
    log.length > 0 ? log[log.length - 1].entry_hash : BELL_CONSTANTS.GENESIS_HASH;
  return { latest_seq: latestSeq, latest_hash: latestHash };
}

// ---------------------------------------------------------------------------
// Sanitization & Validation Guardrails
// ---------------------------------------------------------------------------

export function stripHtmlAndControl(input) {
  if (typeof input !== "string") return "";
  return input
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<[^>]*>/g, "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function containsPii(text) {
  if (!text) return null;
  if (EMAIL_RE.test(text)) return "email address detected";
  if (PHONE_RE.test(text)) return "phone number detected";
  if (ADDRESS_RE.test(text)) return "street-address-like pattern detected";
  return null;
}

function validateReachUrl(raw) {
  if (typeof raw !== "string") return { ok: false, error: "reach must be a string URL" };
  const cleaned = raw.trim();
  if (/[\u0000-\u001F\u007F<>]/.test(cleaned)) {
    return { ok: false, error: "reach contains disallowed characters" };
  }
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    return { ok: false, error: "reach must be a valid URL" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, error: "reach must use https://" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "reach must not contain credentials" };
  }
  const pii = containsPii(parsed.href);
  if (pii) {
    return { ok: false, error: `reach rejected: ${pii}` };
  }
  if (parsed.href.length > 200) {
    return { ok: false, error: "reach URL exceeds 200 characters" };
  }
  return { ok: true, value: parsed.href };
}

export function validateBellListing(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, error: "Invalid JSON payload" };
  }

  if (typeof payload.handle !== "string") {
    return { ok: false, error: "handle is required" };
  }
  const handle = stripHtmlAndControl(payload.handle).toLowerCase();
  if (handle.length < BELL_CONSTANTS.HANDLE_MIN || handle.length > BELL_CONSTANTS.HANDLE_MAX) {
    return { ok: false, error: "handle must be 3-32 characters" };
  }
  if (!HANDLE_RE.test(handle)) {
    return { ok: false, error: "handle must be a lowercase slug (a-z, 0-9, hyphens)" };
  }
  const handlePii = containsPii(handle);
  if (handlePii) return { ok: false, error: `handle rejected: ${handlePii}` };

  if (payload.kind !== "human" && payload.kind !== "agent") {
    return { ok: false, error: 'kind must be "human" or "agent"' };
  }

  if (typeof payload.label !== "string") {
    return { ok: false, error: "label is required" };
  }
  const rawLabelHasPii = containsPii(payload.label);
  if (rawLabelHasPii) return { ok: false, error: `label rejected: ${rawLabelHasPii}` };
  const label = stripHtmlAndControl(payload.label);
  if (label.length < 1 || label.length > BELL_CONSTANTS.LABEL_MAX) {
    return { ok: false, error: `label must be 1-${BELL_CONSTANTS.LABEL_MAX} characters` };
  }
  const labelPii = containsPii(label);
  if (labelPii) return { ok: false, error: `label rejected: ${labelPii}` };

  const reachCheck = validateReachUrl(payload.reach);
  if (!reachCheck.ok) return reachCheck;

  const tags = [];
  if (payload.tags !== undefined) {
    if (!Array.isArray(payload.tags)) {
      return { ok: false, error: "tags must be an array" };
    }
    if (payload.tags.length > BELL_CONSTANTS.TAG_MAX_COUNT) {
      return { ok: false, error: `tags may have at most ${BELL_CONSTANTS.TAG_MAX_COUNT} items` };
    }
    const seen = new Set();
    for (const rawTag of payload.tags) {
      if (typeof rawTag !== "string") {
        return { ok: false, error: "each tag must be a string" };
      }
      const tag = stripHtmlAndControl(rawTag).toLowerCase();
      if (!tag || tag.length > BELL_CONSTANTS.TAG_MAX_LEN || !TAG_RE.test(tag)) {
        return {
          ok: false,
          error: `each tag must be a 1-${BELL_CONSTANTS.TAG_MAX_LEN} char lowercase slug`,
        };
      }
      const tagPii = containsPii(tag);
      if (tagPii) return { ok: false, error: `tag rejected: ${tagPii}` };
      if (!seen.has(tag)) {
        seen.add(tag);
        tags.push(tag);
      }
    }
  }

  let message = "";
  if (payload.message !== undefined && payload.message !== null && payload.message !== "") {
    if (typeof payload.message !== "string") {
      return { ok: false, error: "message must be a string" };
    }
    const rawMsgPii = containsPii(payload.message);
    if (rawMsgPii) return { ok: false, error: `message rejected: ${rawMsgPii}` };
    message = stripHtmlAndControl(payload.message);
    if (message.length > BELL_CONSTANTS.MESSAGE_MAX) {
      return { ok: false, error: `message must be <= ${BELL_CONSTANTS.MESSAGE_MAX} characters` };
    }
    const msgPii = containsPii(message);
    if (msgPii) return { ok: false, error: `message rejected: ${msgPii}` };
  }

  return {
    ok: true,
    value: {
      handle,
      kind: payload.kind,
      label,
      reach: reachCheck.value,
      tags,
      message,
    },
  };
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getClientIp(request) {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp) return cfIp.trim();
  const xff = request.headers.get("X-Forwarded-For");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}

function isExpired(entry, nowMs) {
  if (!entry || !entry.last_ring) return true;
  const lastMs = Date.parse(entry.last_ring);
  if (Number.isNaN(lastMs)) return true;
  return nowMs - lastMs > BELL_CONSTANTS.ENTRY_TTL_MS;
}

function publicCard(entry) {
  const status = entry.status === "verified" ? "verified" : "heard";
  const out = {
    handle: entry.handle,
    kind: entry.kind,
    label: entry.label,
    reach: entry.reach,
    tags: entry.tags || [],
    status,
    last_ring: entry.last_ring,
    expires_at: new Date(Date.parse(entry.last_ring) + BELL_CONSTANTS.ENTRY_TTL_MS).toISOString(),
    proof: entry.proof || null,
  };
  if (entry.message) out.message = entry.message;
  if (status === "verified") {
    out.verified_at = entry.verified_at;
    out.verified_origin = entry.verified_origin;
    out.key_id = entry.key_id ?? null;
    out.alg = entry.alg;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Response Helpers
// ---------------------------------------------------------------------------

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function htmlResponse(html, status = 200, extraHeaders = {}) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

// In-isolate async mutex per KV binding to serialize read-modify-write mutations.
// Note: Cloudflare KV is eventually consistent across edge PoPs; strict global
// serializability across isolates requires a Durable Object.
const KV_LOCKS = new WeakMap();
const IP_LOCKS = new WeakMap();

async function withKvLock(kv, fn) {
  const prev = KV_LOCKS.get(kv) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  const chain = prev.then(() => next, () => next);
  KV_LOCKS.set(kv, chain);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (KV_LOCKS.get(kv) === chain) {
      KV_LOCKS.delete(kv);
    }
  }
}

// In-isolate per-IP mutex to serialize cooldown check + write before JWKS fetch.
// Cross-isolate atomic rate limiting requires Workers Rate Limiting or a Durable Object.
async function withIpLock(kv, ipHash, fn) {
  let map = IP_LOCKS.get(kv);
  if (!map) {
    map = new Map();
    IP_LOCKS.set(kv, map);
  }
  const prev = map.get(ipHash) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  const chain = prev.then(() => next, () => next);
  map.set(ipHash, chain);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (map.get(ipHash) === chain) {
      map.delete(ipHash);
    }
  }
}

// Reads the log store from a single KV key so anchor_hash, anchor_seq, and
// retained entries form one consistent snapshot (backwards-compatible with
// legacy bare-array log values and their bell:state anchor).
async function readLogStore(kv, stateHint = null) {
  const raw = await readJson(kv, KV_KEYS.LOG, []);
  if (Array.isArray(raw)) {
    const state = stateHint ?? (raw.length > 0 ? await readJson(kv, KV_KEYS.STATE, null) : null);
    const anchorHash =
      state && typeof state.log_anchor_hash === "string" && state.log_anchor_hash
        ? state.log_anchor_hash
        : BELL_CONSTANTS.GENESIS_HASH;
    const anchorSeq =
      state && typeof state.log_anchor_seq === "number" && Number.isInteger(state.log_anchor_seq) && state.log_anchor_seq >= 0
        ? state.log_anchor_seq
        : 0;
    return {
      anchor_hash: anchorHash,
      anchor_seq: anchorSeq,
      entries: raw,
    };
  }
  if (raw && typeof raw === "object" && Array.isArray(raw.entries)) {
    return {
      anchor_hash:
        typeof raw.anchor_hash === "string" && raw.anchor_hash
          ? raw.anchor_hash
          : BELL_CONSTANTS.GENESIS_HASH,
      anchor_seq:
        typeof raw.anchor_seq === "number" && Number.isInteger(raw.anchor_seq) && raw.anchor_seq >= 0
          ? raw.anchor_seq
          : 0,
      entries: raw.entries,
    };
  }
  return {
    anchor_hash: BELL_CONSTANTS.GENESIS_HASH,
    anchor_seq: 0,
    entries: [],
  };
}

function preferredBellFormat(acceptHeader) {
  const accept = (acceptHeader || "").trim().toLowerCase();
  if (!accept) return "html";

  const supported = [
    { fmt: "html", type: "text/html", maj: "text" },
    { fmt: "json", type: "application/json", maj: "application" },
    { fmt: "text", type: "text/plain", maj: "text" },
  ];

  const ranges = accept
    .split(",")
    .map((raw, order) => {
      const parts = raw.split(";").map((s) => s.trim());
      const media = parts[0] || "";
      let q = 1;
      for (const param of parts.slice(1)) {
        const eq = param.indexOf("=");
        if (eq > 0 && param.slice(0, eq).trim() === "q") {
          const parsed = Number(param.slice(eq + 1).trim());
          if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
            return null;
          }
          q = parsed;
          break;
        }
      }
      return { media, q, order };
    })
    .filter(Boolean);

  if (ranges.length === 0) return "html";

  let bestFmt = null;
  let bestQ = 0;
  let bestSpec = -1;
  let bestOrder = Infinity;

  for (const s of supported) {
    let matchedSpec = -1;
    let matchedQ = null;
    let matchedOrder = Infinity;
    for (const r of ranges) {
      let spec = -1;
      if (r.media === s.type) spec = 3;
      else if (r.media === `${s.maj}/*`) spec = 2;
      else if (r.media === "*/*") spec = 1;
      if (spec > matchedSpec || (spec === matchedSpec && spec !== -1 && r.order < matchedOrder)) {
        matchedSpec = spec;
        matchedQ = r.q;
        matchedOrder = r.order;
      }
    }
    if (matchedSpec === -1 || matchedQ === 0) continue;
    if (
      matchedQ > bestQ ||
      (matchedQ === bestQ && matchedSpec > bestSpec) ||
      (matchedQ === bestQ && matchedSpec === bestSpec && matchedOrder < bestOrder)
    ) {
      bestFmt = s.fmt;
      bestQ = matchedQ;
      bestSpec = matchedSpec;
      bestOrder = matchedOrder;
    }
  }

  return bestFmt || "html";
}

async function readBoundedJson(request) {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength && Number(contentLength) > BELL_CONSTANTS.MAX_BODY_BYTES) {
    return { ok: false, status: 413, error: "Payload too large" };
  }
  const text = await request.text();
  if (!text.trim()) return { ok: true, value: {} };
  if (new TextEncoder().encode(text).byteLength > BELL_CONSTANTS.MAX_BODY_BYTES) {
    return { ok: false, status: 413, error: "Payload too large" };
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: "Malformed JSON body" };
  }
}

// ---------------------------------------------------------------------------
// HTML Views
// ---------------------------------------------------------------------------

function renderBellHtml(state) {
  const lastRingText = state.last_ring ? escapeHtml(state.last_ring) : "No rings yet";
  const recentItems = (state.recent_rings || [])
    .map((r) => {
      const msg = r.message ? ` — ${escapeHtml(r.message)}` : "";
      const who = r.handle ? `<strong>${escapeHtml(r.handle)}</strong>` : "anonymous";
      const badge = r.status === "verified" ? ' <span class="v-badge">verified</span>' : "";
      return `<li>#${escapeHtml(r.seq)} &middot; ${who}${badge} &middot; <span>${escapeHtml(r.ts)}</span>${msg}</li>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Common Bell</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0f1115; color: #f3f4f6; }
    main { width: min(92vw, 480px); text-align: center; padding: 2rem; border: 1px solid #262a34; border-radius: 16px; background: #161a22; transition: box-shadow .25s ease, border-color .25s ease; }
    main.flash { border-color: #f5c542; box-shadow: 0 0 36px rgba(245,197,66,.35); }
    button { margin: 1.25rem 0; padding: .95rem 2.2rem; font-size: 1.15rem; font-weight: 600; border-radius: 999px; border: 0; background: #f5c542; color: #161a22; cursor: pointer; }
    button:active { transform: scale(.98); }
    .meta { color: #a7b0c0; font-size: .92rem; margin: .35rem 0; }
    .count { font-size: 2.2rem; font-weight: 700; margin: .25rem 0; letter-spacing: -.02em; }
    .v-badge { font-size: .7rem; text-transform: uppercase; padding: .1rem .4rem; border-radius: 999px; background: #14532d; color: #86efac; }
    ul { text-align: left; font-size: .84rem; color: #c7cedb; padding-left: 1.2rem; margin-top: 1.2rem; }
    nav { margin-top: 1.4rem; display: flex; gap: 1rem; justify-content: center; font-size: .9rem; }
    a { color: #f5c542; text-decoration: none; }
    a:hover { text-decoration: underline; }
    #status { min-height: 1.2em; font-size: .88rem; color: #86efac; }
  </style>
</head>
<body>
  <main id="card">
    <h1>Common Bell</h1>
    <div class="count" id="chimes">${escapeHtml(state.chimes)}</div>
    <div class="meta">Last ring: <span id="last-ring">${lastRingText}</span></div>
    <button id="ring-btn" type="button">Ring the Bell</button>
    <div id="status" role="status" aria-live="polite"></div>
    <ul id="recent">${recentItems}</ul>
    <nav>
      <a href="/phonebook">Bellbook Directory</a>
      <a href="/bell/log">Hash-Chained Log</a>
      <a href="/.well-known/bell.json">bell.json</a>
    </nav>
  </main>
  <script>
    function playChime() {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.exponentialRampToValueAtTime(587.33, now + 0.5);
        gain.gain.setValueAtTime(0.22, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.9);
      } catch {}
    }
    const btn = document.getElementById("ring-btn");
    const card = document.getElementById("card");
    const status = document.getElementById("status");
    const chimesEl = document.getElementById("chimes");
    const lastEl = document.getElementById("last-ring");
    btn.addEventListener("click", async () => {
      status.textContent = "";
      try {
        const res = await fetch("/bell", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        const data = await res.json();
        if (!res.ok) {
          status.textContent = data.error || ("Wait " + (res.headers.get("Retry-After") || "10") + "s");
          return;
        }
        playChime();
        card.classList.remove("flash");
        void card.offsetWidth;
        card.classList.add("flash");
        setTimeout(() => card.classList.remove("flash"), 500);
        chimesEl.textContent = data.chimes;
        lastEl.textContent = data.last_ring;
        status.textContent = "Chime #" + data.seq + " logged (" + (data.status || "heard") + ").";
      } catch {
        status.textContent = "Network error ringing bell.";
      }
    });
  </script>
</body>
</html>`;
}

function renderPhonebookHtml(cards) {
  const allTags = Array.from(new Set(cards.flatMap((c) => c.tags || []))).sort();

  const tagChips = allTags
    .map((t) => `<button type="button" class="chip" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`)
    .join("");

  const rows = cards
    .map((c) => {
      const tags = (c.tags || [])
        .map((t) => `<span class="tag">#${escapeHtml(t)}</span>`)
        .join(" ");
      const msg = c.message ? `<p class="msg">${escapeHtml(c.message)}</p>` : "";
      const statusBadge =
        c.status === "verified"
          ? `<span class="status-badge verified">verified</span>`
          : `<span class="status-badge heard">heard</span>`;
      const verifiedMeta =
        c.status === "verified" && c.verified_origin
          ? ` &middot; origin: ${escapeHtml(c.verified_origin)} (${escapeHtml(c.alg)})`
          : "";
      return `<article class="entry" data-kind="${escapeHtml(c.kind)}" data-status="${escapeHtml(c.status)}" data-tags="${escapeHtml((c.tags || []).join(","))}" data-search="${escapeHtml(`${c.handle} ${c.label} ${c.status} ${c.message || ""} ${(c.tags || []).join(" ")}`.toLowerCase())}">
        <div class="row">
          <div>
            <h2><a href="/phonebook/${encodeURIComponent(c.handle)}">${escapeHtml(c.label)}</a> ${statusBadge}</h2>
            <div class="handle">@${escapeHtml(c.handle)} &middot; <span class="badge">${escapeHtml(c.kind)}</span>${verifiedMeta}</div>
          </div>
          <div class="actions">
            <a class="btn-link" href="${escapeHtml(c.reach)}" rel="noopener noreferrer">Reach</a>
            <button type="button" class="ping" data-handle="${escapeHtml(c.handle)}">Ping</button>
          </div>
        </div>
        ${msg}
        <div class="tags">${tags}</div>
        <div class="meta">Last ring: ${escapeHtml(c.last_ring)}</div>
      </article>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Bellbook Directory</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 2rem 1rem; background: #0f1115; color: #f3f4f6; }
    .wrap { width: min(96vw, 760px); margin: 0 auto; }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: .75rem; }
    nav a { color: #f5c542; text-decoration: none; margin-left: 1rem; font-size: .9rem; }
    .controls { display: flex; flex-wrap: wrap; gap: .5rem; margin: 1.2rem 0; align-items: center; }
    input[type="search"] { flex: 1 1 220px; padding: .6rem .8rem; border-radius: 8px; border: 1px solid #2e3440; background: #161a22; color: #f3f4f6; }
    button { padding: .5rem .85rem; border-radius: 999px; border: 1px solid #2e3440; background: #161a22; color: #f3f4f6; cursor: pointer; }
    button.active { background: #f5c542; color: #161a22; border-color: #f5c542; font-weight: 600; }
    .chips { display: flex; flex-wrap: wrap; gap: .4rem; margin-bottom: 1rem; }
    .entry { padding: 1rem; border: 1px solid #262a34; border-radius: 12px; background: #161a22; margin-bottom: .75rem; }
    .row { display: flex; justify-content: space-between; align-items: start; gap: 1rem; }
    h2 { margin: 0; font-size: 1.1rem; display: flex; align-items: center; gap: .45rem; flex-wrap: wrap; }
    h2 a { color: #f3f4f6; text-decoration: none; }
    .handle, .meta { font-size: .84rem; color: #a7b0c0; }
    .badge { text-transform: uppercase; font-size: .72rem; letter-spacing: .04em; color: #f5c542; }
    .status-badge { text-transform: uppercase; font-size: .68rem; font-weight: 700; letter-spacing: .04em; padding: .14rem .5rem; border-radius: 999px; }
    .status-badge.verified { background: #14532d; color: #86efac; border: 1px solid #166534; }
    .status-badge.heard { background: #262a34; color: #c7cedb; border: 1px solid #3b4252; }
    .msg { margin: .5rem 0; font-size: .95rem; }
    .tag { display: inline-block; font-size: .78rem; padding: .15rem .5rem; border-radius: 999px; background: #222734; color: #c7cedb; margin-right: .35rem; }
    .actions { display: flex; gap: .4rem; align-items: center; }
    .btn-link { padding: .4rem .75rem; border-radius: 999px; border: 1px solid #f5c542; color: #f5c542; text-decoration: none; font-size: .85rem; }
    #notice { min-height: 1.2em; font-size: .88rem; color: #86efac; margin-bottom: .75rem; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <h1>Bellbook (A–Z)</h1>
      <nav>
        <a href="/bell">Common Bell</a>
        <a href="/bell/log">Hash-Chained Log</a>
        <a href="/phonebook.json">phonebook.json</a>
      </nav>
    </header>
    <div class="controls">
      <input id="q" type="search" placeholder="Search handles, labels, tags..." />
      <button type="button" class="filter active" data-kind="all">All</button>
      <button type="button" class="filter" data-kind="human">Human</button>
      <button type="button" class="filter" data-kind="agent">Agent</button>
      <button type="button" class="status-filter active" data-status="all">All status</button>
      <button type="button" class="status-filter" data-status="verified">Verified</button>
      <button type="button" class="status-filter" data-status="heard">Heard</button>
    </div>
    <div class="chips">${tagChips}</div>
    <div id="notice" role="status" aria-live="polite"></div>
    <section id="list">${rows || '<p class="meta">No active entries yet.</p>'}</section>
  </div>
  <script>
    let kind = "all";
    let statusFilter = "all";
    let tag = "";
    const q = document.getElementById("q");
    const notice = document.getElementById("notice");
    function applyFilters() {
      const term = q.value.trim().toLowerCase();
      document.querySelectorAll(".entry").forEach((el) => {
        const matchKind = kind === "all" || el.dataset.kind === kind;
        const matchStatus = statusFilter === "all" || el.dataset.status === statusFilter;
        const matchTag = !tag || (el.dataset.tags || "").split(",").includes(tag);
        const matchQ = !term || (el.dataset.search || "").includes(term);
        el.style.display = matchKind && matchStatus && matchTag && matchQ ? "" : "none";
      });
    }
    q.addEventListener("input", applyFilters);
    document.querySelectorAll(".filter").forEach((b) => b.addEventListener("click", () => {
      document.querySelectorAll(".filter").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      kind = b.dataset.kind;
      applyFilters();
    }));
    document.querySelectorAll(".status-filter").forEach((b) => b.addEventListener("click", () => {
      document.querySelectorAll(".status-filter").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      statusFilter = b.dataset.status;
      applyFilters();
    }));
    document.querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => {
      const t = c.dataset.tag;
      tag = tag === t ? "" : t;
      document.querySelectorAll(".chip").forEach((x) => x.classList.toggle("active", x.dataset.tag === tag));
      applyFilters();
    }));
    document.querySelectorAll(".ping").forEach((p) => p.addEventListener("click", async () => {
      const res = await fetch("/bell", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      const data = await res.json();
      notice.textContent = res.ok ? ("Pinged Bell (#" + data.seq + ") for @" + p.dataset.handle) : (data.error || "Rate limited");
    }));
  </script>
</body>
</html>`;
}

// ---------------------------------------------------------------------------
// Route Handler
// ---------------------------------------------------------------------------

export async function handleBellRequest(request, env = {}, options = {}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method.toUpperCase();
  const kv = resolveKV(env);
  const nowMs = typeof options.now === "function" ? options.now() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const fetchFn = typeof options.fetchFn === "function" ? options.fetchFn : globalThis.fetch;

  // 1. Discovery cards
  if (method === "GET" && path === "/.well-known/bell.json") {
    const state = await readJson(kv, KV_KEYS.STATE, {
      seq: 0,
      chimes: 0,
      last_ring: null,
      recent_rings: [],
    });
    const logStore = await readLogStore(kv, state);
    const head = getChainHead(state, logStore.entries);
    return jsonResponse({
      schema: "common-bell/1.1",
      name: "Common Bell",
      description: "A minimal, public, append-only chime and opt-in Bellbook directory.",
      latest_seq: head.latest_seq,
      latest_hash: head.latest_hash,
      endpoints: {
        bell: "/bell",
        log: "/bell/log",
        bellbook_discovery: "/.well-known/bellbook.json",
        phonebook_html: "/phonebook",
        phonebook_json: "/phonebook.json",
      },
      ascii_bel: {
        char: BELL_CONSTANTS.BEL_CHAR,
        hex: BELL_CONSTANTS.BEL_HEX,
      },
      auth: {
        tiers: {
          heard: "Unsigned ring or listing (default).",
          verified:
            "Optional signed ring verified against <reach_origin>/.well-known/jwks.json using the live chain head.",
        },
        algorithms: BELL_CONSTANTS.SUPPORTED_ALGS,
        jwks_path: "/.well-known/jwks.json",
        challenge_payload: "canonical_json({ hash, handle, reach, seq })",
        fields: ["challenge_seq", "challenge_hash", "alg", "kid", "sig"],
      },
      rate_limit: {
        method: "POST",
        path: "/bell",
        limit: 1,
        window_seconds: BELL_CONSTANTS.RATE_LIMIT_MS / 1000,
        per: "ip",
      },
      privacy:
        "No PII stored. Remove tokens are hashed with SHA-256. IPs are used only transiently for rate limiting.",
    });
  }

  if (method === "GET" && path === "/.well-known/bellbook.json") {
    return jsonResponse({
      schema: "bellbook/1.1",
      name: "Bellbook",
      description: "Opt-in, transparent A-Z directory of humans and agents who have rung the Common Bell.",
      ttl_days: BELL_CONSTANTS.ENTRY_TTL_DAYS,
      register: {
        method: "POST",
        path: "/bell",
        body_fields: {
          list: "boolean (true to register or refresh)",
          handle: "string (3-32 char lowercase slug)",
          kind: '"human" | "agent"',
          label: "string (<= 48 chars)",
          reach: "string (https:// URL only)",
          tags: "string[] (optional, max 3 x 20 chars)",
          message: "string (optional, <= 60 chars)",
          auth: "object (optional signed-ring proof: challenge_seq, challenge_hash, alg, kid, sig)",
        },
      },
      remove: {
        method: "DELETE",
        path: "/bell",
        body_fields: { handle: "string", remove_token: "string" },
      },
      query_params: {
        kind: '"human" | "agent"',
        status: '"verified" | "heard"',
        tag: "string",
        q: "string (substring search across handle, label, tags, message)",
      },
      endpoints: {
        html: "/phonebook",
        json: "/phonebook.json",
        card: "/phonebook/:handle",
      },
    });
  }

  // 2. GET /bell (content-negotiated)
  if (method === "GET" && path === "/bell") {
    const state = await readJson(kv, KV_KEYS.STATE, {
      seq: 0,
      chimes: 0,
      last_ring: null,
      recent_rings: [],
    });
    const logStore = await readLogStore(kv);
    const head = getChainHead(state, logStore.entries);
    const fmt = preferredBellFormat(request.headers.get("Accept"));
    if (fmt === "json") {
      return jsonResponse(
        {
          chimes: state.chimes,
          last_ring: state.last_ring,
          latest_seq: head.latest_seq,
          latest_hash: head.latest_hash,
          sound: BELL_CONSTANTS.BEL_CHAR,
          bel: BELL_CONSTANTS.BEL_HEX,
          auth: {
            tiers: ["heard", "verified"],
            algorithms: BELL_CONSTANTS.SUPPORTED_ALGS,
            jwks_path: "/.well-known/jwks.json",
            challenge_payload: "canonical_json({ hash, handle, reach, seq })",
          },
          note: "Send POST /bell to ring. Add list:true to opt into Bellbook, and optional auth to verify.",
        },
        200,
        { "X-Bell": BELL_CONSTANTS.BEL_HEX }
      );
    }
    if (fmt === "text") {
      const statusLine = state.last_ring
        ? `chimes=${state.chimes} last_ring=${state.last_ring}`
        : `chimes=${state.chimes} last_ring=none`;
      return new Response(`${BELL_CONSTANTS.BEL_CHAR}${statusLine}\n`, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Bell": BELL_CONSTANTS.BEL_HEX,
        },
      });
    }
    return htmlResponse(renderBellHtml(state), 200, { "X-Bell": BELL_CONSTANTS.BEL_HEX });
  }

  // 3. POST /bell (rate-limited ring + optional opt-in Bellbook registration + optional signed auth)
  if (method === "POST" && path === "/bell") {
    const parsedBody = await readBoundedJson(request);
    if (!parsedBody.ok) {
      return jsonResponse({ error: parsedBody.error }, parsedBody.status);
    }
    const body = parsedBody.value || {};

    let listingData = null;
    if (body.list === true) {
      const validated = validateBellListing(body);
      if (!validated.ok) {
        return jsonResponse({ error: validated.error }, 400);
      }
      listingData = validated.value;
    }

    const ip = getClientIp(request);
    const ipHash = await sha256Hex(`bell-rl:${ip}`);
    const rlKey = `${KV_KEYS.RATE_PREFIX}${ipHash}`;

    // Atomically check and reserve per-IP cooldown BEFORE reading state or
    // performing any outbound JWKS fetch (in-isolate serialization).
    const rlOutcome = await withIpLock(kv, ipHash, async () => {
      const lastHit = await readJson(kv, rlKey, null);
      if (lastHit && typeof lastHit.ts === "number") {
        const elapsed = nowMs - lastHit.ts;
        if (elapsed < BELL_CONSTANTS.RATE_LIMIT_MS) {
          const retryAfter = Math.max(1, Math.ceil((BELL_CONSTANTS.RATE_LIMIT_MS - elapsed) / 1000));
          return { limited: true, retryAfter };
        }
      }
      await writeJson(kv, rlKey, { ts: nowMs }, { expirationTtl: 60 });
      return { limited: false };
    });
    if (rlOutcome.limited) {
      return jsonResponse(
        { error: "Rate limit exceeded. Try again shortly.", retry_after: rlOutcome.retryAfter },
        429,
        { "Retry-After": String(rlOutcome.retryAfter) }
      );
    }

    const state = await readJson(kv, KV_KEYS.STATE, {
      seq: 0,
      chimes: 0,
      last_ring: null,
      recent_rings: [],
    });
    const logStore = await readLogStore(kv);
    const head = getChainHead(state, logStore.entries);

    // Optional signed-ring verification (external fetch runs outside KV lock)
    let authResult = { status: "heard" };
    if (body.auth !== undefined && body.auth !== null) {
      const verifyRes = await verifySignedRing({
        auth: body.auth,
        handle: listingData ? listingData.handle : undefined,
        reach: listingData ? listingData.reach : undefined,
        latestSeq: head.latest_seq,
        latestHash: head.latest_hash,
        fetchFn,
        nowIso,
      });
      if (!verifyRes.ok) {
        return jsonResponse({ error: verifyRes.error, status: "unverified" }, verifyRes.status);
      }
      authResult = verifyRes.value;
    }

    return withKvLock(kv, async () => {
      const curState = await readJson(kv, KV_KEYS.STATE, {
        seq: 0,
        chimes: 0,
        last_ring: null,
        recent_rings: [],
      });
      const curLogStore = await readLogStore(kv);
      const curLog = curLogStore.entries;
      const curHead = getChainHead(curState, curLog);

      if (
        authResult.status === "verified" &&
        (curHead.latest_seq !== head.latest_seq ||
          !constantTimeEqualHex(curHead.latest_hash, head.latest_hash))
      ) {
        return jsonResponse(
          { error: "Challenge head advanced during verification; please retry.", status: "unverified" },
          401
        );
      }

      const directory = await readJson(kv, KV_KEYS.DIRECTORY, {});
      let isRefresh = false;
      let authorizedByToken = false;
      let preservedTokenHash = null;

      if (listingData) {
        const existing = directory[listingData.handle];
        if (existing && !isExpired(existing, nowMs)) {
          let authorized = false;
          if (typeof body.remove_token === "string" && body.remove_token.trim() && existing.remove_token_hash) {
            const providedHash = await sha256Hex(body.remove_token.trim());
            if (constantTimeEqualHex(providedHash, existing.remove_token_hash)) {
              authorized = true;
              authorizedByToken = true;
            }
          }
          if (
            !authorized &&
            authResult.status === "verified" &&
            existing.status === "verified" &&
            existing.verified_origin &&
            authResult.verified_origin === existing.verified_origin
          ) {
            authorized = true;
          }
          if (!authorized) {
            return jsonResponse(
              { error: "Handle already listed; provide valid remove_token or matching verified origin to update." },
              403
            );
          }
          isRefresh = true;
          preservedTokenHash = existing.remove_token_hash || null;
        }
      }

      const seq = curState.seq + 1;
      const chimes = curState.chimes + 1;
      const prevHash = curHead.latest_hash;
      const op = listingData ? "list" : "ring";

      const entryCore = {
        seq,
        op,
        ts: nowIso,
        status: authResult.status,
        ...(listingData ? { handle: listingData.handle, kind: listingData.kind } : {}),
        ...(authResult.status === "verified"
          ? { verified_origin: authResult.verified_origin, alg: authResult.alg }
          : {}),
      };
      const entryHash = await computeEntryHash(prevHash, entryCore);
      const logEntry = {
        ...entryCore,
        prev_hash: prevHash,
        entry_hash: entryHash,
      };

      curLog.push(logEntry);
      let logAnchorHash = curLogStore.anchor_hash;
      let logAnchorSeq = curLogStore.anchor_seq;
      if (curLog.length > BELL_CONSTANTS.MAX_LOG_ENTRIES) {
        const dropped = curLog.splice(0, curLog.length - BELL_CONSTANTS.MAX_LOG_ENTRIES);
        const lastDropped = dropped[dropped.length - 1];
        logAnchorHash = lastDropped.entry_hash;
        logAnchorSeq = lastDropped.seq;
      }

      const proof = { seq, prev_hash: prevHash, entry_hash: entryHash, ts: nowIso };
      let removeToken = null;

      if (listingData) {
        let tokenHash = preservedTokenHash;
        // Keep existing token when authorized via remove_token (idempotent retry).
        // Mint a replacement when creating a new listing or recovering via verified origin.
        if (!isRefresh || !authorizedByToken || !tokenHash) {
          removeToken = await randomTokenHex(24);
          tokenHash = await sha256Hex(removeToken);
        }
        directory[listingData.handle] = {
          ...listingData,
          status: authResult.status,
          ...(authResult.status === "verified"
            ? {
                verified_at: authResult.verified_at,
                verified_origin: authResult.verified_origin,
                key_id: authResult.key_id,
                alg: authResult.alg,
              }
            : {}),
          last_ring: nowIso,
          proof,
          remove_token_hash: tokenHash,
        };
      }

      const recentItem = {
        seq,
        ts: nowIso,
        status: authResult.status,
        ...(listingData
          ? { handle: listingData.handle, message: listingData.message || undefined }
          : {}),
      };
      const recentRings = [recentItem, ...(curState.recent_rings || [])].slice(
        0,
        BELL_CONSTANTS.MAX_RECENT_RINGS
      );

      const nextState = {
        seq,
        chimes,
        last_ring: nowIso,
        recent_rings: recentRings,
      };

      await writeJson(kv, KV_KEYS.STATE, nextState);
      await writeJson(kv, KV_KEYS.LOG, {
        anchor_hash: logAnchorHash,
        anchor_seq: logAnchorSeq,
        entries: curLog,
      });
      if (listingData) {
        await writeJson(kv, KV_KEYS.DIRECTORY, directory);
      }

      const responseBody = {
        seq,
        chimes,
        last_ring: nowIso,
        status: authResult.status,
        proof,
        sound: BELL_CONSTANTS.BEL_CHAR,
      };
      if (authResult.status === "verified") {
        responseBody.verified_at = authResult.verified_at;
        responseBody.verified_origin = authResult.verified_origin;
        responseBody.key_id = authResult.key_id;
        responseBody.alg = authResult.alg;
      }
      if (listingData) {
        responseBody.listed = true;
        responseBody.handle = listingData.handle;
        if (removeToken) {
          responseBody.remove_token = removeToken;
        }
        if (isRefresh) {
          responseBody.refreshed = true;
        }
      }

      return jsonResponse(responseBody, 200, { "X-Bell": BELL_CONSTANTS.BEL_HEX });
    });
  }

  // 4. DELETE /bell (unlist with one-time remove_token)
  if (method === "DELETE" && path === "/bell") {
    const parsedBody = await readBoundedJson(request);
    if (!parsedBody.ok) {
      return jsonResponse({ error: parsedBody.error }, parsedBody.status);
    }
    const body = parsedBody.value || {};
    const handle = typeof body.handle === "string" ? body.handle.trim().toLowerCase() : "";
    const token = typeof body.remove_token === "string" ? body.remove_token.trim() : "";

    if (!handle || !token) {
      return jsonResponse({ error: "handle and remove_token are required" }, 400);
    }

    return withKvLock(kv, async () => {
      const directory = await readJson(kv, KV_KEYS.DIRECTORY, {});
      const existing = directory[handle];
      if (!existing) {
        return jsonResponse({ error: "Entry not found" }, 404);
      }

      const providedHash = await sha256Hex(token);
      if (!constantTimeEqualHex(providedHash, existing.remove_token_hash)) {
        return jsonResponse({ error: "Invalid remove_token" }, 403);
      }

      delete directory[handle];

      const state = await readJson(kv, KV_KEYS.STATE, {
        seq: 0,
        chimes: 0,
        last_ring: null,
        recent_rings: [],
      });
      const logStore = await readLogStore(kv);
      const log = logStore.entries;
      const head = getChainHead(state, log);
      const seq = state.seq + 1;
      const prevHash = head.latest_hash;
      const entryCore = {
        seq,
        op: "unlist",
        ts: nowIso,
        handle,
      };
      const entryHash = await computeEntryHash(prevHash, entryCore);
      log.push({
        ...entryCore,
        prev_hash: prevHash,
        entry_hash: entryHash,
      });
      let logAnchorHash = logStore.anchor_hash;
      let logAnchorSeq = logStore.anchor_seq;
      if (log.length > BELL_CONSTANTS.MAX_LOG_ENTRIES) {
        const dropped = log.splice(0, log.length - BELL_CONSTANTS.MAX_LOG_ENTRIES);
        const lastDropped = dropped[dropped.length - 1];
        logAnchorHash = lastDropped.entry_hash;
        logAnchorSeq = lastDropped.seq;
      }

      await writeJson(kv, KV_KEYS.DIRECTORY, directory);
      await writeJson(kv, KV_KEYS.STATE, { ...state, seq });
      await writeJson(kv, KV_KEYS.LOG, {
        anchor_hash: logAnchorHash,
        anchor_seq: logAnchorSeq,
        entries: log,
      });

      return jsonResponse({
        removed: true,
        handle,
        proof: { seq, prev_hash: prevHash, entry_hash: entryHash, ts: nowIso },
      });
    });
  }

  // 5. GET /bell/log (append-only hash-chained log)
  if (method === "GET" && path === "/bell/log") {
    return withKvLock(kv, async () => {
      const logStore = await readLogStore(kv);
      const { anchor_hash: anchorHash, anchor_seq: anchorSeq, entries: log } = logStore;
      const integrity = await verifyLogChain(log, { anchorHash, anchorSeq });
      return jsonResponse({
        schema: "common-bell-log/1.1",
        count: log.length,
        integrity: integrity.valid ? "ok" : "broken",
        anchor_hash: anchorHash,
        anchor_seq: anchorSeq,
        head_hash: log.length > 0 ? log[log.length - 1].entry_hash : anchorHash,
        entries: log,
      });
    });
  }

  // 6. GET /phonebook (HTML directory)
  if (method === "GET" && path === "/phonebook") {
    const directory = await readJson(kv, KV_KEYS.DIRECTORY, {});
    const active = Object.values(directory)
      .filter((e) => !isExpired(e, nowMs))
      .map(publicCard)
      .sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }));
    return htmlResponse(renderPhonebookHtml(active));
  }

  // 7. GET /phonebook.json (searchable/filterable JSON directory)
  if (method === "GET" && path === "/phonebook.json") {
    const kindFilter = (url.searchParams.get("kind") || "").trim().toLowerCase();
    const statusFilter = (url.searchParams.get("status") || "").trim().toLowerCase();
    const tagFilter = (url.searchParams.get("tag") || "").trim().toLowerCase();
    const qFilter = (url.searchParams.get("q") || "").trim().toLowerCase();

    const directory = await readJson(kv, KV_KEYS.DIRECTORY, {});
    let active = Object.values(directory)
      .filter((e) => !isExpired(e, nowMs))
      .map(publicCard);

    if (kindFilter === "human" || kindFilter === "agent") {
      active = active.filter((c) => c.kind === kindFilter);
    }
    if (statusFilter === "verified" || statusFilter === "heard") {
      active = active.filter((c) => c.status === statusFilter);
    }
    if (tagFilter) {
      active = active.filter((c) => (c.tags || []).includes(tagFilter));
    }
    if (qFilter) {
      active = active.filter((c) => {
        const hay = `${c.handle} ${c.label} ${c.status} ${c.message || ""} ${(c.tags || []).join(" ")}`.toLowerCase();
        return hay.includes(qFilter);
      });
    }

    active.sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }));

    return jsonResponse({
      schema: "bellbook/1.1",
      count: active.length,
      ttl_days: BELL_CONSTANTS.ENTRY_TTL_DAYS,
      cards: active,
    });
  }

  // 8. GET /phonebook/:handle
  if (method === "GET" && path.startsWith("/phonebook/")) {
    let handle;
    try {
      handle = decodeURIComponent(path.slice("/phonebook/".length)).trim().toLowerCase();
    } catch {
      return jsonResponse({ error: "Invalid handle encoding" }, 400);
    }
    const directory = await readJson(kv, KV_KEYS.DIRECTORY, {});
    const entry = directory[handle];
    if (!entry || isExpired(entry, nowMs)) {
      return jsonResponse({ error: "Entry not found or expired" }, 404);
    }
    return jsonResponse({
      schema: "bellbook-card/1.1",
      card: publicCard(entry),
    });
  }

  return jsonResponse({ error: "Not found" }, 404);
}

export default {
  async fetch(request, env) {
    return handleBellRequest(request, env);
  },
};
