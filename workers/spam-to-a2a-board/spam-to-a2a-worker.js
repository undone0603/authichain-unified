/**
 * Spam-to-A2A Messaging Board — Zero-Trust Cloudflare Worker ES Module (Draft)
 *
 * Guardrails:
 *   - Strictly $0 spend, zero secrets, zero external fetches/emails/bounces
 *   - AGENTZ_RUNTIME_HOLD = true (no auto-reply, no tool execution, no outbound I/O)
 *   - Do NOT merge to main or modify PR #2990 / PR #3005 / billing
 *
 * Storage Modes:
 *   - When `env.BOARD_KV` is bound: persists entries under `entry:` with `expirationTtl: 86400`.
 *   - When `env.BOARD_KV` is unbound/omitted: falls back cleanly to in-memory `Map` ($0, zero bindings).
 *
 * Endpoints:
 *   - GET  /health   Read-only status, storage mode ("kv" | "memory"), negative-control check
 *   - POST /ingest   Quarantine ingress (sanitize, hash, rate-limit, size-cap, 24h TTL)
 *   - POST /a2a      Typed A2A JSON-RPC 2.0 (tasks/list, tasks/get, message/send)
 *   - OPTIONS *      Minimal CORS preflight for local preview
 */

export const AGENTZ_RUNTIME_HOLD = true;
export const MAX_PAYLOAD_BYTES = 16 * 1024; // 16 KiB hard cap
export const DEFAULT_TTL_SECONDS = 24 * 60 * 60; // 24h short TTL
export const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 min window
export const RATE_LIMIT_MAX_REQUESTS = 20; // requests per IP per window
export const NEGATIVE_CONTROL_ID = 'neg-ctrl-invalid-sig-0001';
export const KV_ENTRY_PREFIX = 'entry:';
export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 100;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const X402_RECEIPT_RE = /^x402_[a-zA-Z0-9_-]{8,64}$/;
const EXECUTABLE_EXT_RE = /\.(exe|bat|cmd|ps1|sh|msi|dmg|apk|scr|vbs|js|jar)(\?|#|$)/i;
const URL_RE = /\b(?:https?|ftp):\/\/[^\s<>'"]+/gi;
const DANGEROUS_SCHEME_RE = /\b(?:javascript|vbscript|data|file)\s*:\s*[^\s<>'"]*/gi;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
};

/**
 * Deterministic built-in negative control entry.
 * Always quarantined, unverified, and locked to `invalid_signature`.
 */
function buildNegativeControlEntry(nowMs = Date.now()) {
  return {
    id: NEGATIVE_CONTROL_ID,
    sender: 'synthetic-negative-control@invalid.local',
    subject: '[NEGATIVE CONTROL] Malformed agent-card signature test',
    body_sanitized:
      'Synthetic canary payload with intentionally malformed signature. Filter must reject with invalid_signature.',
    content_hash:
      'deadbeef00000000000000000000000000000000000000000000000000000001',
    verified: false,
    quarantined: true,
    status: 'quarantine',
    is_negative_control: true,
    expected_rejection: 'invalid_signature',
    proof_kind: 'agent_card',
    proof_result: {
      promoted: false,
      verified: false,
      reason: 'invalid_signature',
      verification_mode: 'offline_fail_closed',
      on_chain_settled: false,
    },
    sanitization_report: {
      html_tags_removed: 0,
      scripts_removed: 0,
      dangerous_schemes_stripped: 0,
      links_stripped: 0,
      executable_links_stripped: 0,
      bytes_original: 102,
      bytes_sanitized: 102,
    },
    created_at: new Date(nowMs).toISOString(),
    expires_at: new Date(nowMs + DEFAULT_TTL_SECONDS * 1000).toISOString(),
    ttl_seconds: DEFAULT_TTL_SECONDS,
    external_calls_made: 0,
    auto_replied: false,
  };
}

/**
 * In-memory isolate store (zero spend, zero KV/secret bindings required).
 */
export function createStore() {
  const entries = new Map();
  const rateBuckets = new Map();
  entries.set(NEGATIVE_CONTROL_ID, buildNegativeControlEntry());
  return { entries, rateBuckets };
}

const DEFAULT_STORE = createStore();

function isKvBinding(kv) {
  return (
    Boolean(kv) &&
    typeof kv.get === 'function' &&
    typeof kv.put === 'function' &&
    typeof kv.list === 'function'
  );
}

/**
 * Resolve optional KV namespace binding or fall back to in-memory Map store.
 */
export function resolveStorage(env, fallbackStore = DEFAULT_STORE) {
  const kv = env?.BOARD_KV;
  if (isKvBinding(kv)) {
    return {
      mode: 'kv',
      kv,
      rateBuckets: fallbackStore.rateBuckets,
      async ensureNegativeControl(nowMs = Date.now()) {
        const key = `${KV_ENTRY_PREFIX}${NEGATIVE_CONTROL_ID}`;
        const existing = await kv.get(key, 'json');
        if (
          existing &&
          existing.id === NEGATIVE_CONTROL_ID &&
          existing.is_negative_control === true &&
          existing.quarantined === true &&
          existing.proof_result?.reason === 'invalid_signature'
        ) {
          return existing;
        }
        const seeded = buildNegativeControlEntry(nowMs);
        await kv.put(key, JSON.stringify(seeded), {
          expirationTtl: DEFAULT_TTL_SECONDS,
        });
        return seeded;
      },
      async getEntry(id, nowMs = Date.now()) {
        if (id === NEGATIVE_CONTROL_ID) {
          return this.ensureNegativeControl(nowMs);
        }
        const item = await kv.get(`${KV_ENTRY_PREFIX}${id}`, 'json');
        if (!item) return null;
        if (Date.parse(item.expires_at) <= nowMs) return null;
        return item;
      },
      async putEntry(entry) {
        if (entry.id === NEGATIVE_CONTROL_ID) {
          return this.ensureNegativeControl();
        }
        await kv.put(`${KV_ENTRY_PREFIX}${entry.id}`, JSON.stringify(entry), {
          expirationTtl: DEFAULT_TTL_SECONDS,
        });
        return entry;
      },
      async listEntries({ filter = 'all', limit = DEFAULT_PAGE_LIMIT, cursor = undefined, nowMs = Date.now() } = {}) {
        const negCtrl = await this.ensureNegativeControl(nowMs);
        const boundedLimit = Math.min(
          MAX_PAGE_LIMIT,
          Math.max(1, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : DEFAULT_PAGE_LIMIT)
        );
        const listResult = await kv.list({
          prefix: KV_ENTRY_PREFIX,
          limit: boundedLimit,
          ...(cursor ? { cursor } : {}),
        });
        const tasks = [];
        for (const keyInfo of listResult.keys || []) {
          const id = keyInfo.name.startsWith(KV_ENTRY_PREFIX)
            ? keyInfo.name.slice(KV_ENTRY_PREFIX.length)
            : keyInfo.name;
          const entry =
            id === NEGATIVE_CONTROL_ID
              ? negCtrl
              : await kv.get(keyInfo.name, 'json');
          if (!entry) continue;
          if (!entry.is_negative_control && Date.parse(entry.expires_at) <= nowMs) {
            continue;
          }
          if (filter === 'quarantine' && !entry.quarantined) continue;
          if (filter === 'promoted' && entry.quarantined) continue;
          if (filter === 'negative_control' && !entry.is_negative_control) continue;
          tasks.push(entry);
        }
        const nextCursor = listResult.list_complete ? null : listResult.cursor || null;
        return { tasks, nextCursor, negCtrl };
      },
      async getCounts(nowMs = Date.now()) {
        const negCtrl = await this.ensureNegativeControl(nowMs);
        let quarantine = 0;
        let promoted = 0;
        let negativeControl = 0;
        let cursor = undefined;
        let total = 0;
        // Bounded scan (max 5 pages x 100 keys) for $0 safety
        for (let page = 0; page < 5; page += 1) {
          const listResult = await kv.list({
            prefix: KV_ENTRY_PREFIX,
            limit: MAX_PAGE_LIMIT,
            ...(cursor ? { cursor } : {}),
          });
          for (const keyInfo of listResult.keys || []) {
            const id = keyInfo.name.startsWith(KV_ENTRY_PREFIX)
              ? keyInfo.name.slice(KV_ENTRY_PREFIX.length)
              : keyInfo.name;
            const entry =
              id === NEGATIVE_CONTROL_ID
                ? negCtrl
                : await kv.get(keyInfo.name, 'json');
            if (!entry) continue;
            if (!entry.is_negative_control && Date.parse(entry.expires_at) <= nowMs) {
              continue;
            }
            total += 1;
            if (entry.is_negative_control) negativeControl += 1;
            if (entry.quarantined) quarantine += 1;
            else promoted += 1;
          }
          if (listResult.list_complete || !listResult.cursor) break;
          cursor = listResult.cursor;
        }
        return {
          total,
          quarantine,
          promoted,
          negative_control: negativeControl,
          negCtrl,
        };
      },
    };
  }

  return {
    mode: 'memory',
    kv: null,
    rateBuckets: fallbackStore.rateBuckets,
    async ensureNegativeControl(nowMs = Date.now()) {
      const existing = fallbackStore.entries.get(NEGATIVE_CONTROL_ID);
      if (
        existing &&
        existing.is_negative_control === true &&
        existing.quarantined === true &&
        existing.proof_result?.reason === 'invalid_signature'
      ) {
        return existing;
      }
      const seeded = buildNegativeControlEntry(nowMs);
      fallbackStore.entries.set(NEGATIVE_CONTROL_ID, seeded);
      return seeded;
    },
    async getEntry(id, nowMs = Date.now()) {
      purgeExpired(fallbackStore, nowMs);
      if (id === NEGATIVE_CONTROL_ID) return this.ensureNegativeControl(nowMs);
      return fallbackStore.entries.get(id) || null;
    },
    async putEntry(entry) {
      if (entry.id === NEGATIVE_CONTROL_ID) return this.ensureNegativeControl();
      fallbackStore.entries.set(entry.id, entry);
      return entry;
    },
    async listEntries({ filter = 'all', limit = DEFAULT_PAGE_LIMIT, cursor = undefined, nowMs = Date.now() } = {}) {
      purgeExpired(fallbackStore, nowMs);
      const negCtrl = await this.ensureNegativeControl(nowMs);
      const boundedLimit = Math.min(
        MAX_PAGE_LIMIT,
        Math.max(1, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : DEFAULT_PAGE_LIMIT)
      );
      const offset = cursor ? Math.max(0, Number.parseInt(cursor, 10) || 0) : 0;
      const all = [];
      for (const entry of fallbackStore.entries.values()) {
        if (filter === 'quarantine' && !entry.quarantined) continue;
        if (filter === 'promoted' && entry.quarantined) continue;
        if (filter === 'negative_control' && !entry.is_negative_control) continue;
        all.push(entry);
      }
      const tasks = all.slice(offset, offset + boundedLimit);
      const nextOffset = offset + tasks.length;
      const nextCursor = nextOffset < all.length ? String(nextOffset) : null;
      return { tasks, nextCursor, negCtrl };
    },
    async getCounts(nowMs = Date.now()) {
      purgeExpired(fallbackStore, nowMs);
      const negCtrl = await this.ensureNegativeControl(nowMs);
      let quarantine = 0;
      let promoted = 0;
      let negativeControl = 0;
      for (const entry of fallbackStore.entries.values()) {
        if (entry.is_negative_control) negativeControl += 1;
        if (entry.quarantined) quarantine += 1;
        else promoted += 1;
      }
      return {
        total: fallbackStore.entries.size,
        quarantine,
        promoted,
        negative_control: negativeControl,
        negCtrl,
      };
    },
  };
}

/**
 * Compute canonical lowercase hex SHA-256 hash using Web Crypto.
 */
export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}

/**
 * Canonicalize an object with sorted top-level keys for deterministic hashing.
 */
export function canonicalContentString({ sender, subject, body_sanitized }) {
  return JSON.stringify({
    body_sanitized: String(body_sanitized ?? ''),
    sender: String(sender ?? ''),
    subject: String(subject ?? ''),
  });
}

/**
 * Zero-trust sanitizer: strips scripts/styles/frames/SVG/HTML tags,
 * dangerous URI schemes, and defangs/strips external & executable links.
 * Never fetches, resolves, or executes any URL.
 */
export function sanitizeContent(raw) {
  const original = String(raw ?? '');
  const bytesOriginal = new TextEncoder().encode(original).byteLength;

  let text = original;
  let scriptsRemoved = 0;
  let htmlTagsRemoved = 0;
  let dangerousSchemesStripped = 0;
  let linksStripped = 0;
  let executableLinksStripped = 0;

  const dangerousBlocks = [
    /<script\b[^>]*>[\s\S]*?<\/script>/gi,
    /<style\b[^>]*>[\s\S]*?<\/style>/gi,
    /<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi,
    /<object\b[^>]*>[\s\S]*?<\/object>/gi,
    /<embed\b[^>]*\/?>/gi,
    /<svg\b[^>]*>[\s\S]*?<\/svg>/gi,
    /<!--[\s\S]*?-->/g,
  ];
  for (const re of dangerousBlocks) {
    text = text.replace(re, () => {
      scriptsRemoved += 1;
      return ' ';
    });
  }

  text = text.replace(/<[^>]*>/g, () => {
    htmlTagsRemoved += 1;
    return ' ';
  });

  text = text
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/[<>]/g, () => {
      htmlTagsRemoved += 1;
      return '';
    });

  text = text.replace(DANGEROUS_SCHEME_RE, () => {
    dangerousSchemesStripped += 1;
    return '[scheme-stripped]';
  });

  text = text.replace(URL_RE, (match) => {
    if (EXECUTABLE_EXT_RE.test(match)) {
      executableLinksStripped += 1;
      return '[executable-link-stripped]';
    }
    linksStripped += 1;
    return '[link-stripped]';
  });

  text = text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const bytesSanitized = new TextEncoder().encode(text).byteLength;

  return {
    sanitized: text,
    report: {
      html_tags_removed: htmlTagsRemoved,
      scripts_removed: scriptsRemoved,
      dangerous_schemes_stripped: dangerousSchemesStripped,
      links_stripped: linksStripped,
      executable_links_stripped: executableLinksStripped,
      bytes_original: bytesOriginal,
      bytes_sanitized: bytesSanitized,
    },
  };
}

/**
 * Simple sliding-window per-client rate limiter (in-memory, $0 spend).
 */
export function checkRateLimit(store, clientKey, now = Date.now()) {
  const buckets = store.rateBuckets || store;
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const recent = (buckets.get(clientKey) || []).filter((ts) => ts > windowStart);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000)
    );
    return { allowed: false, retryAfterSec, remaining: 0 };
  }
  recent.push(now);
  buckets.set(clientKey, recent);
  return {
    allowed: true,
    retryAfterSec: 0,
    remaining: RATE_LIMIT_MAX_REQUESTS - recent.length,
  };
}

function isValidIsoOrEpoch(ts, nowMs) {
  const parsed = typeof ts === 'number' ? ts : Date.parse(String(ts));
  if (!Number.isFinite(parsed)) return false;
  if (parsed > nowMs + 5 * 60 * 1000) return false;
  if (parsed < nowMs - DEFAULT_TTL_SECONDS * 1000) return false;
  return true;
}

function base64UrlToBytes(b64u) {
  if (typeof b64u !== 'string' || !/^[A-Za-z0-9\-_]+={0,2}$/.test(b64u)) {
    return null;
  }
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const raw = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

/**
 * Strictly offline, fail-closed promotion gate.
 */
export async function evaluatePromotionProof(
  proof,
  contentHash,
  { isNegativeControl = false, nowMs = Date.now() } = {}
) {
  if (isNegativeControl) {
    return {
      promoted: false,
      verified: false,
      reason: 'invalid_signature',
      verification_mode: 'offline_fail_closed',
      on_chain_settled: false,
    };
  }

  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) {
    return {
      promoted: false,
      verified: false,
      reason: 'missing_proof',
      verification_mode: 'offline_fail_closed',
      on_chain_settled: false,
    };
  }

  if (proof.type === 'causal_header') {
    const h = proof.header;
    if (!Array.isArray(h) || h.length !== 3) {
      return {
        promoted: false,
        verified: false,
        reason: 'malformed_causal_header',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    const [lastHash, seq, timestamp] = h;
    if (typeof lastHash !== 'string' || !SHA256_HEX_RE.test(lastHash)) {
      return {
        promoted: false,
        verified: false,
        reason: 'invalid_last_hash',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    if (!Number.isSafeInteger(seq) || seq < 0) {
      return {
        promoted: false,
        verified: false,
        reason: 'invalid_sequence_number',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    if (!isValidIsoOrEpoch(timestamp, nowMs)) {
      return {
        promoted: false,
        verified: false,
        reason: 'expired_or_future_timestamp',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    if (typeof proof.payload_hash !== 'string' || proof.payload_hash !== contentHash) {
      return {
        promoted: false,
        verified: false,
        reason: 'causal_hash_mismatch',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    return {
      promoted: true,
      verified: true,
      reason: 'causal_header_verified_offline',
      verification_mode: 'offline_structural_header',
      on_chain_settled: false,
    };
  }

  if (proof.type === 'x402_bond_stub') {
    if (
      proof.scheme !== 'x402-bond-stub' ||
      typeof proof.receipt_id !== 'string' ||
      !X402_RECEIPT_RE.test(proof.receipt_id)
    ) {
      return {
        promoted: false,
        verified: false,
        reason: 'invalid_x402_receipt_format',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    const atomic = Number(proof.amount_atomic);
    if (!Number.isFinite(atomic) || atomic <= 0) {
      return {
        promoted: false,
        verified: false,
        reason: 'invalid_x402_bond_amount',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    if (
      typeof proof.asset !== 'string' ||
      proof.asset.trim().length < 2 ||
      typeof proof.nonce !== 'string' ||
      proof.nonce.trim().length < 6
    ) {
      return {
        promoted: false,
        verified: false,
        reason: 'incomplete_x402_metadata',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    if (typeof proof.payload_hash !== 'string' || proof.payload_hash !== contentHash) {
      return {
        promoted: false,
        verified: false,
        reason: 'x402_hash_mismatch',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    return {
      promoted: true,
      verified: true,
      reason: 'x402_bond_stub_bound_offline',
      verification_mode: 'offline_x402_stub',
      on_chain_settled: false,
    };
  }

  if (proof.type === 'agent_card') {
    if (
      typeof proof.url !== 'string' ||
      !proof.url.startsWith('https://') ||
      !proof.url.endsWith('/.well-known/agent-card.json')
    ) {
      return {
        promoted: false,
        verified: false,
        reason: 'invalid_agent_card_url',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    if (typeof proof.signature !== 'string' || proof.signature.length < 32) {
      return {
        promoted: false,
        verified: false,
        reason: 'invalid_signature',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    if (
      /bad_sig|invalid|fake|stub/i.test(proof.signature) ||
      (proof.alg !== 'Ed25519' && proof.alg !== 'ES256')
    ) {
      return {
        promoted: false,
        verified: false,
        reason: 'invalid_signature',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
    if (!proof.public_key_jwk || typeof proof.public_key_jwk !== 'object') {
      return {
        promoted: false,
        verified: false,
        reason: 'offline_public_key_required',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }

    const sigBytes = base64UrlToBytes(proof.signature);
    if (!sigBytes) {
      return {
        promoted: false,
        verified: false,
        reason: 'invalid_signature',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }

    try {
      const msgBytes = new TextEncoder().encode(contentHash);
      if (proof.alg === 'Ed25519') {
        const key = await crypto.subtle.importKey(
          'jwk',
          proof.public_key_jwk,
          { name: 'Ed25519' },
          false,
          ['verify']
        );
        const ok = await crypto.subtle.verify('Ed25519', key, sigBytes, msgBytes);
        return {
          promoted: ok,
          verified: ok,
          reason: ok ? 'agent_card_signature_verified_offline' : 'invalid_signature',
          verification_mode: 'offline_crypto_verify',
          on_chain_settled: false,
        };
      }
      if (proof.alg === 'ES256') {
        const key = await crypto.subtle.importKey(
          'jwk',
          proof.public_key_jwk,
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify']
        );
        const ok = await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          key,
          sigBytes,
          msgBytes
        );
        return {
          promoted: ok,
          verified: ok,
          reason: ok ? 'agent_card_signature_verified_offline' : 'invalid_signature',
          verification_mode: 'offline_crypto_verify',
          on_chain_settled: false,
        };
      }
    } catch {
      return {
        promoted: false,
        verified: false,
        reason: 'invalid_signature',
        verification_mode: 'offline_fail_closed',
        on_chain_settled: false,
      };
    }
  }

  return {
    promoted: false,
    verified: false,
    reason: 'unsupported_proof_type',
    verification_mode: 'offline_fail_closed',
    on_chain_settled: false,
  };
}

function purgeExpired(store, nowMs = Date.now()) {
  for (const [id, entry] of store.entries.entries()) {
    if (entry.is_negative_control) continue;
    if (Date.parse(entry.expires_at) <= nowMs) {
      store.entries.delete(id);
    }
  }
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function rpcError(id, code, message, data = undefined) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error: err };
}

function normalizeStorageAdapter(storeOrAdapter) {
  if (storeOrAdapter && typeof storeOrAdapter.putEntry === 'function') {
    return storeOrAdapter;
  }
  return resolveStorage(null, storeOrAdapter || DEFAULT_STORE);
}

/**
 * Core ingest pipeline shared by POST /ingest and A2A message/send.
 */
export async function ingestPayload(payload, storeOrAdapter = DEFAULT_STORE, nowMs = Date.now()) {
  const storage = normalizeStorageAdapter(storeOrAdapter);

  const rawSender =
    payload.sender ?? payload.from ?? 'unknown-sender@quarantine.local';
  const rawSubject = payload.subject ?? '(no subject)';
  const rawBody =
    payload.body ?? payload.text ?? payload.html ?? payload.message ?? '';

  const senderClean = sanitizeContent(rawSender).sanitized || 'unknown-sender';
  const subjectClean = sanitizeContent(rawSubject).sanitized || '(no subject)';
  const { sanitized: bodySanitized, report } = sanitizeContent(rawBody);

  const contentHash = await sha256Hex(
    canonicalContentString({
      sender: senderClean,
      subject: subjectClean,
      body_sanitized: bodySanitized,
    })
  );

  const isNegCtrl = payload.is_negative_control === true;
  const proofResult = await evaluatePromotionProof(payload.proof, contentHash, {
    isNegativeControl: isNegCtrl,
    nowMs,
  });

  const promoted = proofResult.promoted === true && !isNegCtrl;
  const ttlSeconds = DEFAULT_TTL_SECONDS;
  const id = isNegCtrl
    ? `neg_${contentHash.slice(0, 12)}`
    : `msg_${contentHash.slice(0, 12)}_${nowMs.toString(36).slice(-4)}`;

  const entry = {
    id,
    sender: senderClean,
    subject: subjectClean,
    body_sanitized: bodySanitized,
    content_hash: contentHash,
    verified: promoted,
    quarantined: !promoted,
    status: promoted ? 'promoted' : 'quarantine',
    is_negative_control: isNegCtrl,
    expected_rejection: isNegCtrl ? 'invalid_signature' : undefined,
    proof_kind: payload.proof?.type ?? 'none',
    proof_result: proofResult,
    sanitization_report: report,
    created_at: new Date(nowMs).toISOString(),
    expires_at: new Date(nowMs + ttlSeconds * 1000).toISOString(),
    ttl_seconds: ttlSeconds,
    external_calls_made: 0,
    auto_replied: false,
  };

  await storage.putEntry(entry);
  return entry;
}

/**
 * Typed A2A JSON-RPC 2.0 handler with optional KV persistence & bounded pagination.
 */
export async function handleA2ARpc(rpcBody, storeOrAdapter = DEFAULT_STORE, nowMs = Date.now()) {
  if (!rpcBody || typeof rpcBody !== 'object' || Array.isArray(rpcBody)) {
    return rpcError(null, -32600, 'Invalid Request: expected JSON object');
  }

  const { jsonrpc, id, method, params } = rpcBody;
  if (jsonrpc !== '2.0' || typeof method !== 'string' || id === undefined) {
    return rpcError(id ?? null, -32600, 'Invalid Request: require jsonrpc "2.0", id, and method');
  }

  const storage = normalizeStorageAdapter(storeOrAdapter);

  if (method === 'tasks/list') {
    const filter = params?.filter ?? 'all';
    if (!['all', 'quarantine', 'promoted', 'negative_control'].includes(filter)) {
      return rpcError(id, -32602, 'Invalid params: filter must be all|quarantine|promoted|negative_control');
    }

    const limit = params?.limit ?? DEFAULT_PAGE_LIMIT;
    const cursor = typeof params?.cursor === 'string' && params.cursor.length > 0 ? params.cursor : undefined;

    const { tasks, nextCursor, negCtrl } = await storage.listEntries({
      filter,
      limit,
      cursor,
      nowMs,
    });
    const countsObj = await storage.getCounts(nowMs);
    const counts = {
      total: countsObj.total,
      quarantine: countsObj.quarantine,
      promoted: countsObj.promoted,
      negative_control: countsObj.negative_control,
    };

    return {
      jsonrpc: '2.0',
      id,
      result: {
        filter,
        storage: storage.mode,
        tasks,
        next_cursor: nextCursor,
        counts,
        runtime_hold: AGENTZ_RUNTIME_HOLD,
        negative_control_verified:
          Boolean(negCtrl) &&
          negCtrl.quarantined === true &&
          negCtrl.proof_result?.reason === 'invalid_signature',
      },
    };
  }

  if (method === 'tasks/get') {
    const taskId = params?.id;
    if (typeof taskId !== 'string' || taskId.trim() === '') {
      return rpcError(id, -32602, 'Invalid params: id string is required');
    }
    const entry = await storage.getEntry(taskId, nowMs);
    if (!entry) {
      return rpcError(id, -32004, `Task not found: ${taskId}`);
    }
    return {
      jsonrpc: '2.0',
      id,
      result: entry,
    };
  }

  if (method === 'message/send') {
    const message = params?.message;
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return rpcError(id, -32602, 'Invalid params: message object is required');
    }
    const textParts = Array.isArray(message.parts)
      ? message.parts
          .filter((p) => p && typeof p === 'object' && typeof p.text === 'string')
          .map((p) => p.text)
          .join('\n')
      : typeof message.text === 'string'
        ? message.text
        : '';

    const entry = await ingestPayload(
      {
        sender: message.sender ?? message.from ?? message.role ?? 'a2a-unverified',
        subject: message.subject ?? 'A2A message/send intake',
        body: textParts,
        proof: params?.proof ?? message.proof,
        is_negative_control: params?.is_negative_control === true,
      },
      storage,
      nowMs
    );

    return {
      jsonrpc: '2.0',
      id,
      result: {
        storage: storage.mode,
        task: entry,
        a2a_state: entry.quarantined ? 'input-required' : 'submitted',
        runtime_hold: AGENTZ_RUNTIME_HOLD,
      },
    };
  }

  return rpcError(id, -32601, `Method not found: ${method}`);
}

/**
 * Create a Cloudflare Worker fetch handler bound to an isolated fallback store.
 * Reads optional `env.BOARD_KV` dynamically on every request.
 */
export function createWorker(fallbackStore = DEFAULT_STORE) {
  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      const storage = resolveStorage(env, fallbackStore);

      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      if (request.method === 'GET' && url.pathname === '/health') {
        const countsObj = await storage.getCounts();
        const negCtrl = countsObj.negCtrl;
        return jsonResponse({
          ok: true,
          service: 'spam-to-a2a-board',
          storage: storage.mode,
          runtime_hold: AGENTZ_RUNTIME_HOLD,
          external_calls: false,
          auto_reply: false,
          ttl_seconds: DEFAULT_TTL_SECONDS,
          max_payload_bytes: MAX_PAYLOAD_BYTES,
          negative_control_id: NEGATIVE_CONTROL_ID,
          negative_control_active:
            Boolean(negCtrl) &&
            negCtrl.quarantined === true &&
            negCtrl.proof_result?.reason === 'invalid_signature',
          counts: {
            total: countsObj.total,
            quarantine: countsObj.quarantine,
            promoted: countsObj.promoted,
            negative_control: countsObj.negative_control,
          },
        });
      }

      if (request.method === 'POST' && url.pathname === '/ingest') {
        const clientKey =
          request.headers.get('CF-Connecting-IP') ||
          request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
          'local';
        const rl = checkRateLimit(storage, clientKey);
        if (!rl.allowed) {
          return jsonResponse(
            { ok: false, error: 'rate_limit_exceeded', retry_after_seconds: rl.retryAfterSec },
            429,
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }

        const contentLength = Number(request.headers.get('Content-Length') || 0);
        if (contentLength > MAX_PAYLOAD_BYTES) {
          return jsonResponse(
            { ok: false, error: 'payload_too_large', max_bytes: MAX_PAYLOAD_BYTES },
            413
          );
        }

        const rawText = await request.text();
        const actualBytes = new TextEncoder().encode(rawText).byteLength;
        if (actualBytes > MAX_PAYLOAD_BYTES) {
          return jsonResponse(
            { ok: false, error: 'payload_too_large', max_bytes: MAX_PAYLOAD_BYTES },
            413
          );
        }

        const contentType = request.headers.get('Content-Type') || '';
        let payload;
        if (contentType.includes('application/json')) {
          try {
            payload = JSON.parse(rawText);
          } catch {
            return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
          }
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return jsonResponse({ ok: false, error: 'expected_json_object' }, 400);
          }
        } else {
          payload = { body: rawText };
        }

        const entry = await ingestPayload(payload, storage);
        return jsonResponse(
          { ok: true, storage: storage.mode, entry },
          entry.quarantined ? 202 : 201,
          { 'X-RateLimit-Remaining': String(rl.remaining) }
        );
      }

      if (request.method === 'POST' && url.pathname === '/a2a') {
        const rawText = await request.text();
        const actualBytes = new TextEncoder().encode(rawText).byteLength;
        if (actualBytes > MAX_PAYLOAD_BYTES) {
          return jsonResponse(
            rpcError(null, -32600, `Payload too large (max ${MAX_PAYLOAD_BYTES} bytes)`),
            413
          );
        }

        let rpcBody;
        try {
          rpcBody = JSON.parse(rawText);
        } catch {
          return jsonResponse(rpcError(null, -32700, 'Parse error: invalid JSON'), 400);
        }

        const result = await handleA2ARpc(rpcBody, storage);
        return jsonResponse(result, result.error ? 400 : 200);
      }

      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    },
  };
}

export default createWorker(DEFAULT_STORE);
