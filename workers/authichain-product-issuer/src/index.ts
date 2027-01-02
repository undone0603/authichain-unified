import {
  calculateJwkThumbprint,
  CompactSign,
  compactVerify,
  decodeProtectedHeader,
  importJWK,
  importPKCS8,
  type JWK,
} from "jose";

export interface Env {
  DB: D1Database;
  PRODUCT_ISSUER_ID?: string;
  PRODUCT_ISSUER_NAME?: string;
  PRODUCT_ISSUER_DID?: string;
  PRODUCT_ISSUER_JWKS_URL?: string;
  PRODUCT_ISSUER_ENABLED?: string;
  PRODUCT_ISSUER_PRIVATE_KEY_B64?: string;
  PRODUCT_ISSUER_PUBLIC_JWK?: string;
  PRODUCT_ISSUER_KEY_ID?: string;
  PRODUCT_ISSUER_API_TOKEN?: string;
  PRODUCT_ISSUER_OWNER_ROOT_DID?: string;
  PRODUCT_ISSUER_OWNER_ROOT_PUBLIC_JWK?: string;
  PRODUCT_ISSUER_AUTHORITY_JWS?: string;
  PRODUCT_ISSUER_APPRAISER_JWKS?: string;
}

type PublicKeyRecord = {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
  kid: string;
  issuer: string;
};
type Readiness = {
  ready: boolean;
  reasons: string[];
  key?: CryptoKey;
  publicJwk?: Record<string, unknown>;
  kid?: string;
  appraisers?: PublicKeyRecord[];
};

const NO_STORE = { "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8" };
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_EVIDENCE_BYTES = 512 * 1024;
const MAX_TOTAL_EVIDENCE_BYTES = 4 * 1024 * 1024;
const MAX_EVIDENCE = 50;
const ISSUER_KEY_TYPE = "AUTHICHAIN-PRODUCT-ATTESTATION+JWT";
const APPRAISAL_KEY_TYPE = "AC-INDEPENDENT-APPRAISAL+JWT";

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: NO_STORE });
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const size = Math.max(x.length, y.length);
  for (let i = 0; i < size; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  const record = value as Record<string, unknown>;
  return "{" + Object.keys(record).sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => JSON.stringify(key) + ":" + canonicalize(record[key]))
    .join(",") + "}";
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return "sha256:" + Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeBase64(value: string): string {
  return atob(value.replace(/\s+/g, ""));
}

function parsePublicJwk(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (value.kty !== "OKP" || value.crv !== "Ed25519" || typeof value.x !== "string" || "d" in value) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

function parseAppraiserJwks(raw: string | undefined): PublicKeyRecord[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { keys?: unknown };
    if (!Array.isArray(parsed.keys)) return [];
    const seen = new Set<string>();
    const output: PublicKeyRecord[] = [];
    for (const item of parsed.keys) {
      if (!item || typeof item !== "object") continue;
      const key = item as Record<string, unknown>;
      if (key.kty !== "OKP" || key.crv !== "Ed25519" ||
          typeof key.x !== "string" || typeof key.kid !== "string" ||
          typeof key.issuer !== "string" || !key.issuer.startsWith("did:") ||
          "d" in key || seen.has(key.kid)) continue;
      seen.add(key.kid);
      output.push({
        kty: "OKP",
        crv: "Ed25519",
        x: key.x,
        kid: key.kid,
        issuer: key.issuer,
      });
    }
    return output;
  } catch {
    return [];
  }
}

function issuerId(env: Env): string {
  return env.PRODUCT_ISSUER_ID || "https://product-issuer.authichain.com";
}

function issuerDid(env: Env): string {
  return env.PRODUCT_ISSUER_DID || "did:web:product-issuer.authichain.com";
}

function didKeyX(did: string): string | null {
  const encoded = did.split("#")[0].replace(/^did:key:/, "");
  if (!encoded.startsWith("z")) return null;
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = 0n;
  for (const char of encoded.slice(1)) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value & 255n));
    value >>= 8n;
  }
  for (const char of encoded.slice(1)) {
    if (char !== "1") break;
    bytes.unshift(0);
  }
  if (bytes.length !== 34 || bytes[0] !== 0xed || bytes[1] !== 0x01) return null;
  const raw = new Uint8Array(bytes.slice(2));
  let binary = "";
  for (const byte of raw) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function readiness(env: Env): Promise<Readiness> {
  const reasons: string[] = [];
  if (env.PRODUCT_ISSUER_ENABLED !== "true") reasons.push("issuer_disabled");
  if (!env.PRODUCT_ISSUER_API_TOKEN || env.PRODUCT_ISSUER_API_TOKEN.length < 32) {
    reasons.push("api_token_missing_or_too_short");
  }

  let key: CryptoKey | undefined;
  let publicJwk: Record<string, unknown> | undefined;
  let kid: string | undefined;
  publicJwk = parsePublicJwk(env.PRODUCT_ISSUER_PUBLIC_JWK) || undefined;
  if (!publicJwk) reasons.push("issuer_public_key_missing_or_invalid");
  if (!env.PRODUCT_ISSUER_PRIVATE_KEY_B64) {
    reasons.push("issuer_signing_key_missing");
  } else {
    try {
      const pem = decodeBase64(env.PRODUCT_ISSUER_PRIVATE_KEY_B64);
      key = await importPKCS8(pem, "EdDSA");
      if (publicJwk) {
        kid = await calculateJwkThumbprint(publicJwk as JWK);
        if (env.PRODUCT_ISSUER_KEY_ID && env.PRODUCT_ISSUER_KEY_ID !== kid) {
          reasons.push("issuer_key_id_mismatch");
        }
        // The private CryptoKey is intentionally non-extractable. Prove that
        // it matches the separately supplied public JWK with a fresh challenge
        // instead of exporting the private key or deriving public material
        // from a non-extractable CryptoKey.
        const publicKey = await importJWK(publicJwk as JWK, "EdDSA");
        const challenge = crypto.getRandomValues(new Uint8Array(32));
        const signature = await crypto.subtle.sign({ name: "Ed25519" }, key, challenge);
        const matches = await crypto.subtle.verify({ name: "Ed25519" }, publicKey as CryptoKey, signature, challenge);
        if (!matches) reasons.push("issuer_public_private_key_mismatch");
      }
    } catch {
      reasons.push("issuer_signing_key_invalid");
    }
  }

  const root = parsePublicJwk(env.PRODUCT_ISSUER_OWNER_ROOT_PUBLIC_JWK);
  if (!root) reasons.push("owner_root_public_key_missing_or_invalid");
  const appraisers = parseAppraiserJwks(env.PRODUCT_ISSUER_APPRAISER_JWKS);
  if (appraisers.length === 0) reasons.push("independent_appraiser_keys_missing");
  if (!env.PRODUCT_ISSUER_AUTHORITY_JWS) reasons.push("owner_delegation_missing");
  if (!env.PRODUCT_ISSUER_OWNER_ROOT_DID || !env.PRODUCT_ISSUER_OWNER_ROOT_DID.startsWith("did:")) {
    reasons.push("owner_root_did_missing");
  }

  if (root && env.PRODUCT_ISSUER_AUTHORITY_JWS && env.PRODUCT_ISSUER_OWNER_ROOT_DID && kid) {
    try {
      const header = decodeProtectedHeader(env.PRODUCT_ISSUER_AUTHORITY_JWS);
      if (header.alg !== "EdDSA" || header.typ !== "AUTHICHAIN-OWNER-GRANT+JWT" ||
          typeof header.kid !== "string") {
        throw new Error("owner_grant_header_invalid");
      }
      const rootKid = await calculateJwkThumbprint(root as JWK);
      if (header.kid !== rootKid) throw new Error("owner_root_kid_mismatch");
      const rootKey = await importJWK(root as JWK, "EdDSA");
      const verified = await compactVerify(env.PRODUCT_ISSUER_AUTHORITY_JWS, rootKey);
      const claims = JSON.parse(new TextDecoder().decode(verified.payload)) as Record<string, unknown>;
      const aud = claims.aud;
      const audienceMatches = typeof aud === "string"
        ? aud === issuerId(env)
        : Array.isArray(aud) && aud.includes(issuerId(env));
      if (claims.iss !== env.PRODUCT_ISSUER_OWNER_ROOT_DID ||
          claims.sub !== issuerDid(env) ||
          !audienceMatches ||
          !(Array.isArray(claims.scope) && claims.scope.length === 1 && claims.scope[0] === "product:issue") ||
          claims.allow_redelegation !== false ||
          claims.product_attestation_signing !== true ||
          claims.payment_authorization !== false ||
          claims.contract_authority !== false ||
          claims.deployment_authority !== false ||
          typeof claims.jti !== "string" || !claims.jti ||
          typeof claims.iat !== "number" || typeof claims.exp !== "number" ||
          claims.iat > Math.floor(Date.now() / 1000) + 60 ||
          claims.iat < Math.floor(Date.now() / 1000) - 90 * 24 * 60 * 60 ||
          (typeof claims.nbf === "number" && claims.nbf > Math.floor(Date.now() / 1000)) ||
          claims.exp <= Math.floor(Date.now() / 1000) ||
          claims.exp - claims.iat > 90 * 24 * 60 * 60) {
        throw new Error("owner_delegation_claims_invalid");
      }
    } catch {
      reasons.push("owner_delegation_invalid_or_expired");
    }
  }

  const ownX = typeof publicJwk?.x === "string" ? publicJwk.x : undefined;
  const ownerX = typeof root?.x === "string" ? root.x : undefined;
  const agentzX = didKeyX("did:key:z6MkinQCrMW7nC1FLNVRUgoMX7ZdKR2b8go5xhZajZzSvjn9");
  if (ownX && (ownX === ownerX || ownX === agentzX)) {
    reasons.push("issuer_key_not_separate_from_owner_or_agentz");
  }
  for (const appraiser of appraisers) {
    if (appraiser.x === ownX || appraiser.x === ownerX || appraiser.x === agentzX ||
        appraiser.issuer === issuerDid(env) ||
        appraiser.issuer === "did:web:authichain.com:agents:agentz") {
      reasons.push("appraiser_not_independent");
      break;
    }
  }

  return {
    ready: reasons.length === 0,
    reasons,
    ...(key ? { key } : {}),
    ...(publicJwk ? { publicJwk } : {}),
    ...(kid ? { kid } : {}),
    appraisers,
  };
}

async function parseJson(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.headers.get("content-type")?.includes("application/json")) return null;
  const declared = Number(request.headers.get("content-length") || "0");
  if (declared > MAX_BODY_BYTES) return null;
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function validSubject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const subject = value as Record<string, unknown>;
  if (typeof subject.object_id !== "string" || !subject.object_id.trim() || subject.object_id.length > 200) {
    return false;
  }
  if (subject.gtin !== undefined &&
      (typeof subject.gtin !== "string" || !/^\d{8,14}$/.test(subject.gtin))) return false;
  for (const field of ["serial", "lot", "product_class"]) {
    if (subject[field] !== undefined &&
        (typeof subject[field] !== "string" || (subject[field] as string).length > 200)) return false;
  }
  return true;
}

async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  // Copy to an owned ArrayBuffer so TS 7 / Workers types do not widen the
  // input to SharedArrayBuffer in the SubtleCrypto BufferSource overload.
  const ownedBytes = new Uint8Array(bytes.byteLength);
  ownedBytes.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", ownedBytes.buffer);
  return "sha256:" + Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function decodeEvidence(value: unknown): Promise<Array<Record<string, unknown>> | null> {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_EVIDENCE) return null;
  const output: Array<Record<string, unknown>> = [];
  let totalBytes = 0;
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const evidence = item as Record<string, unknown>;
    if (typeof evidence.id !== "string" || evidence.id.length === 0 || evidence.id.length > 120 ||
        typeof evidence.type !== "string" || evidence.type.length === 0 || evidence.type.length > 120 ||
        typeof evidence.content_base64 !== "string" ||
        (evidence.uri !== undefined && (typeof evidence.uri !== "string" || !evidence.uri.startsWith("https://")))) {
      return null;
    }
    const encoded = evidence.content_base64;
    if (encoded.length === 0 || encoded.length > Math.ceil(MAX_EVIDENCE_BYTES * 4 / 3) + 8 ||
        encoded.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
      return null;
    }
    let binary: string;
    try { binary = atob(encoded); } catch { return null; }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    if (bytes.length === 0 || bytes.length > MAX_EVIDENCE_BYTES) return null;
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_EVIDENCE_BYTES) return null;
    output.push({
      id: evidence.id,
      type: evidence.type,
      digest: await sha256Bytes(bytes),
      bytes: bytes.length,
      ...(typeof evidence.uri === "string" ? { uri: evidence.uri } : {}),
    });
  }
  return output;
}

async function verifyAppraisal(
  jws: string,
  keys: PublicKeyRecord[],
  expectedSubject: Record<string, unknown>,
  expectedEvidence: Array<Record<string, unknown>>,
  env: Env,
): Promise<{ ok: true; payload: Record<string, unknown>; kid: string; issuer: string } | { ok: false; reason: string }> {
  try {
    const header = decodeProtectedHeader(jws);
    if (header.alg !== "EdDSA" || header.typ !== APPRAISAL_KEY_TYPE || typeof header.kid !== "string") {
      return { ok: false, reason: "appraisal_header_invalid" };
    }
    const appraiser = keys.find((candidate) => candidate.kid === header.kid);
    if (!appraiser) return { ok: false, reason: "appraiser_not_trusted" };

    const publicJwk = { kty: appraiser.kty, crv: appraiser.crv, x: appraiser.x };
    const key = await importJWK(publicJwk, "EdDSA");
    const verified = await compactVerify(jws, key);
    const payload = JSON.parse(new TextDecoder().decode(verified.payload)) as Record<string, unknown>;
    const now = Math.floor(Date.now() / 1000);
    const aud = payload.aud;
    const audienceMatches = typeof aud === "string"
      ? aud === issuerId(env)
      : Array.isArray(aud) && aud.includes(issuerId(env));
    const subjectHash = await sha256(canonicalize(expectedSubject));
    const evidenceHash = await sha256(canonicalize(expectedEvidence));
    if (payload.iss !== appraiser.issuer) return { ok: false, reason: "appraisal_issuer_mismatch" };
    if (!audienceMatches) return { ok: false, reason: "appraisal_audience_mismatch" };
    if (payload.sub !== expectedSubject.object_id) return { ok: false, reason: "appraisal_subject_mismatch" };
    if (payload.subject_sha256 !== subjectHash) return { ok: false, reason: "appraisal_subject_digest_mismatch" };
    if (payload.evidence_sha256 !== evidenceHash) return { ok: false, reason: "appraisal_evidence_digest_mismatch" };
    if (!["verified", "warning", "blocked"].includes(String(payload.decision))) {
      return { ok: false, reason: "appraisal_decision_invalid" };
    }
    if (typeof payload.iat !== "number" || typeof payload.exp !== "number" ||
        payload.iat > now + 60 || payload.iat < now - 24 * 60 * 60 ||
        payload.exp <= now || payload.exp - payload.iat > 60 * 60) {
      return { ok: false, reason: "appraisal_time_window_invalid" };
    }
    if (typeof payload.jti !== "string" || payload.jti.length < 8) {
      return { ok: false, reason: "appraisal_jti_missing" };
    }
    return { ok: true, payload, kid: appraiser.kid, issuer: appraiser.issuer };
  } catch {
    return { ok: false, reason: "appraisal_signature_invalid" };
  }
}

async function issue(request: Request, env: Env): Promise<Response> {
  const config = await readiness(env);
  if (!config.ready || !config.key || !config.kid) {
    return reply({ error: "product issuer is not ready", status: "HOLD", reasons: config.reasons }, 503);
  }
  const auth = request.headers.get("authorization") || "";
  const supplied = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!env.PRODUCT_ISSUER_API_TOKEN || !constantTimeEqual(supplied, env.PRODUCT_ISSUER_API_TOKEN)) {
    return reply({ error: "unauthorized" }, 401);
  }

  const body = await parseJson(request);
  if (!body) return reply({ error: "invalid or oversized JSON body" }, 400);
  const attestationId = typeof body.attestation_id === "string" ? body.attestation_id : "";
  const idempotencyKey = typeof body.idempotency_key === "string" ? body.idempotency_key : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/.test(attestationId) ||
      !/^[A-Za-z0-9._:-]{8,180}$/.test(idempotencyKey) ||
      !validSubject(body.subject) ||
      typeof body.appraisal_jws !== "string" || body.appraisal_jws.length > 24000) {
    return reply({ error: "attestation_id, idempotency_key, subject, evidence, and appraisal_jws are required and must be valid" }, 400);
  }

  const evidence = await decodeEvidence(body.evidence);
  if (!evidence) {
    return reply({ error: "evidence must contain 1-50 base64 artifacts; each artifact is hashed by the issuer (512 KiB each, 4 MiB total)" }, 400);
  }
  const appraisal = await verifyAppraisal(
    body.appraisal_jws,
    config.appraisers || [],
    body.subject,
    evidence,
    env,
  );
  if (!appraisal.ok) return reply({ error: appraisal.reason }, 403);

  const now = new Date();
  const issuedAt = now.toISOString();
  const requestedExpiry = typeof body.expires_at === "string" ? Date.parse(body.expires_at) : NaN;
  const maxExpiry = now.getTime() + 90 * 24 * 60 * 60 * 1000;
  const expiresAt = Number.isFinite(requestedExpiry)
    ? new Date(Math.min(requestedExpiry, maxExpiry))
    : new Date(maxExpiry);
  if (expiresAt.getTime() <= now.getTime()) return reply({ error: "expires_at must be in the future" }, 400);

  const requestPayload = {
    attestation_id: attestationId,
    subject: body.subject,
    evidence,
    appraisal_jws: body.appraisal_jws,
    expires_at: body.expires_at ?? null,
  };
  const requestHash = await sha256(canonicalize(requestPayload));
  const evidenceHash = await sha256(canonicalize(evidence));
  const appraisalDigest = await sha256(body.appraisal_jws);
  const decision = appraisal.payload.decision as "verified" | "warning" | "blocked";
  const payload = {
    version: "1.0",
    attestation_id: attestationId,
    issuer: { id: issuerId(env), did: issuerDid(env), name: env.PRODUCT_ISSUER_NAME || "AuthiChain Remote Product Issuer" },
    subject: body.subject,
    decision,
    status: "active",
    issued_at: issuedAt,
    expires_at: expiresAt.toISOString(),
    evidence,
    evidence_sha256: evidenceHash,
    appraisal: {
      issuer: appraisal.issuer,
      kid: appraisal.kid,
      jti: appraisal.payload.jti,
      jws_sha256: appraisalDigest,
      decision,
    },
    semantics: "This signature binds an issuer statement to an independently signed appraisal and the supplied evidence digests. It does not prove physical authenticity by itself.",
  };

  const jws = await new CompactSign(new TextEncoder().encode(canonicalize(payload)))
    .setProtectedHeader({ alg: "EdDSA", kid: config.kid, typ: ISSUER_KEY_TYPE })
    .sign(config.key);
  const recordHash = await sha256(jws);
  const db = env.DB;
  const existing = await db.prepare(
    "SELECT attestation_id, request_hash, jws, record_hash FROM product_issuer_records WHERE issuer_id = ? AND idempotency_key = ?"
  ).bind(issuerId(env), idempotencyKey).first<Record<string, unknown>>();
  if (existing) {
    if (existing.request_hash !== requestHash) return reply({ error: "idempotency key reused with different content" }, 409);
    return reply({
      attestation_id: existing.attestation_id,
      jws: existing.jws,
      record_hash: existing.record_hash,
      issuer_kid: config.kid,
      replayed: true,
      status: "issued",
    }, 200);
  }

  const eventId = crypto.randomUUID();
  try {
    await db.batch([
      db.prepare(
        "INSERT INTO product_issuer_records (attestation_id, issuer_id, issuer_kid, idempotency_key, request_hash, record_hash, payload_json, jws, appraisal_jws, issued_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(attestationId, issuerId(env), config.kid, idempotencyKey, requestHash, recordHash, canonicalize(payload), jws, body.appraisal_jws, issuedAt),
      db.prepare(
        "INSERT INTO product_issuer_events (event_id, issuer_id, attestation_id, event_type, idempotency_key, occurred_at) VALUES (?, ?, ?, 'attestation.issued', ?, ?)"
      ).bind(eventId, issuerId(env), attestationId, "issued:" + idempotencyKey, issuedAt),
    ]);
  } catch {
    const raced = await db.prepare(
      "SELECT attestation_id, request_hash, jws, record_hash FROM product_issuer_records WHERE issuer_id = ? AND idempotency_key = ?"
    ).bind(issuerId(env), idempotencyKey).first<Record<string, unknown>>();
    if (raced && raced.request_hash === requestHash) {
      return reply({
        attestation_id: raced.attestation_id,
        jws: raced.jws,
        record_hash: raced.record_hash,
        issuer_kid: config.kid,
        replayed: true,
        status: "issued",
      }, 200);
    }
    return reply({ error: "record persistence failed" }, 503);
  }

  return reply({
    attestation_id: attestationId,
    issuer: issuerId(env),
    issuer_kid: config.kid,
    decision,
    status: "issued",
    issued_at: issuedAt,
    expires_at: expiresAt.toISOString(),
    evidence_sha256: evidenceHash,
    appraisal_jws_sha256: appraisalDigest,
    record_hash: recordHash,
    jws,
    replayed: false,
    semantics: payload.semantics,
  }, 201);
}

async function getRecord(id: string, env: Env): Promise<Response> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,179}$/.test(id)) return reply({ error: "invalid attestation id" }, 400);
  const record = await env.DB.prepare(
    "SELECT attestation_id, issuer_id, issuer_kid, record_hash, payload_json, jws, issued_at FROM product_issuer_records WHERE attestation_id = ?"
  ).bind(id).first<Record<string, unknown>>();
  if (!record) return reply({ error: "record not found" }, 404);
  const events = await env.DB.prepare(
    "SELECT event_type, reason_code, occurred_at FROM product_issuer_events WHERE attestation_id = ? ORDER BY occurred_at DESC"
  ).bind(id).all<Record<string, unknown>>();
  const latest = events.results?.[0];
  return reply({
    ...record,
    claim_status: latest?.event_type === "attestation.revoked" ? "revoked" :
      latest?.event_type === "attestation.superseded" ? "superseded" : "active",
    lifecycle_event: latest || null,
    semantics: "An issued signature proves issuer attribution and signed content integrity; status and external evidence must still be evaluated."
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      const config = await readiness(env);
      return reply({
        worker: "authichain-product-issuer",
        status: config.ready ? "ready" : "HOLD",
        ready: config.ready,
        reasons: config.reasons,
      }, config.ready ? 200 : 503);
    }
    if (request.method === "GET" && url.pathname === "/protocol/issuer.json") {
      const config = await readiness(env);
      return reply({
        issuer: issuerId(env),
        did: issuerDid(env),
        name: env.PRODUCT_ISSUER_NAME || "AuthiChain Remote Product Issuer",
        jwks: env.PRODUCT_ISSUER_JWKS_URL || "https://product-issuer.authichain.com/.well-known/jwks.json",
        status: config.ready ? "trusted-by-owner-grant" : "suspended",
        capabilities: ["product:issue"],
        appraisal_required: true,
        independent_appraiser_keys: config.appraisers?.length || 0,
        self_appraisal_allowed: false,
        payment_authorization: false,
        contract_authority: false,
        deployment_authority: false,
        redelegation: false,
      }, 200);
    }
    if (request.method === "GET" && url.pathname === "/.well-known/jwks.json") {
      const config = await readiness(env);
      if (!config.publicJwk || !config.kid) return reply({ keys: [] }, 503);
      return reply({
        keys: [{ ...config.publicJwk, kid: config.kid, use: "sig", alg: "EdDSA" }],
      });
    }
    if (request.method === "POST" && url.pathname === "/v1/issue") {
      return issue(request, env);
    }
    if (request.method === "GET" && url.pathname.startsWith("/v1/records/")) {
      return getRecord(decodeURIComponent(url.pathname.slice("/v1/records/".length)), env);
    }
    return reply({ error: "not found" }, 404);
  },
};

export const __test = { canonicalize, sha256, readiness, verifyAppraisal, issuerId, issuerDid, didKeyX, decodeEvidence };
