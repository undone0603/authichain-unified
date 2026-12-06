import type { Hono } from "hono";

const OWNER_PRINCIPAL = "github:undone0603";
const OWNER_KEY_ID = "161710136";
const OWNER_FINGERPRINT =
  "SHA256:1lFH2QVYsQ0YbAVRHQJLz6DL1pdo6/RlGPaiGyCc8Lg";
const OWNER_KEYS_URL = "https://api.github.com/users/undone0603/keys";
const SCOPE = "host-runtime-evidence-only";
const AUDIENCE = "agentz://execution-boundary/v1";
const REVOCATION_BASE =
  "https://authichain.com/api/agentz/delegations/";
const PROHIBITED_ACTIONS = [
  "payments",
  "contracts",
  "treasury",
  "production_release",
  "credential_management",
  "key_enrollment",
  "service_restart",
  "gate_change",
  "other_hosts_or_artifacts",
  "subdelegation",
] as const;
const ALLOWED_ACTIONS = ["collect_host_runtime_evidence"] as const;
const MAX_MANDATE_TTL_SECONDS = 86_400;
const MAX_CLOCK_SKEW_SECONDS = 30;
const MAX_EVENT_AGE_SECONDS = 300;
const MAX_PAYLOAD_BYTES = 32 * 1024;
const MAX_SIGNATURE_CHARS = 8 * 1024;
const NO_STORE = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
};

export type AgentzDelegationEnv = {
  SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
};

export type OwnerSshKey = {
  publicKeyBlob: Uint8Array;
  rawPublicKey: Uint8Array;
  fingerprint: string;
};

export type DelegationStatusRow = {
  delegation_id: string;
  owner_principal: string;
  owner_key_id: string;
  owner_key_fingerprint: string;
  delegate_did: string;
  workflow_id: string;
  handler: string;
  effect_id: string;
  request_sha256: string;
  host_id: string;
  runtime_identity_sha256: string;
  scope: string;
  audience: string;
  mandate_sha256: string;
  issued_at: string;
  expires_at: string;
};

export type DelegationEventRow = Record<string, string | null>;

export type RegistryDependencies = {
  resolveOwnerKey: () => Promise<OwnerSshKey>;
  getIssuedDelegation: (delegationId: string) => Promise<DelegationStatusRow | null>;
  insertEvent: (row: DelegationEventRow) => Promise<string>;
  now: () => number;
};

export class DelegationRegistryError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
  }
}

function fail(status: number, code: string): never {
  throw new DelegationRegistryError(status, code);
}

function asArrayBuffer(value: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy.buffer;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function encodeSshString(value: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + value.length);
  new DataView(out.buffer).setUint32(0, value.length, false);
  out.set(value, 4);
  return out;
}

function readSshString(
  value: Uint8Array,
  offset: number,
): { value: Uint8Array; next: number } {
  if (offset + 4 > value.length) throw new Error("truncated SSH string length");
  const length = new DataView(
    value.buffer,
    value.byteOffset + offset,
    4,
  ).getUint32(0, false);
  const start = offset + 4;
  const end = start + length;
  if (end > value.length) throw new Error("truncated SSH string");
  return { value: value.slice(start, end), next: end };
}

function decodeBase64(value: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("invalid base64");
  }
  const decoded = atob(value);
  return Uint8Array.from(decoded, (char) => char.charCodeAt(0));
}

function bytesToBase64(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a[i] ^ b[i];
  return mismatch === 0;
}

function publicKeyBlob(rawPublicKey: Uint8Array): Uint8Array {
  return concatBytes(
    encodeSshString(new TextEncoder().encode("ssh-ed25519")),
    encodeSshString(rawPublicKey),
  );
}

async function parsePinnedSshPublicKey(line: string): Promise<OwnerSshKey | null> {
  try {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2 || parts[0] !== "ssh-ed25519") return null;
    const blob = decodeBase64(parts[1]);
    const algorithm = readSshString(blob, 0);
    const raw = readSshString(blob, algorithm.next);
    if (
      new TextDecoder().decode(algorithm.value) !== "ssh-ed25519" ||
      raw.value.length !== 32 ||
      raw.next !== blob.length
    ) return null;
    const fingerprintBytes = new Uint8Array(
      await crypto.subtle.digest("SHA-256", asArrayBuffer(blob)),
    );
    const fingerprint =
      "SHA256:" + bytesToBase64(fingerprintBytes).replace(/=+$/, "");
    if (fingerprint !== OWNER_FINGERPRINT) return null;
    return {
      publicKeyBlob: blob,
      rawPublicKey: raw.value,
      fingerprint,
    };
  } catch {
    return null;
  }
}

/** Resolve the exact existing public key on every call; never cache success. */
export async function resolvePinnedOwnerSshKey(
  fetcher: typeof fetch = fetch,
): Promise<OwnerSshKey> {
  let response: Response;
  try {
    response = await fetcher(OWNER_KEYS_URL, {
      method: "GET",
      cache: "no-store",
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Cache-Control": "no-cache, no-store, max-age=0",
        Pragma: "no-cache",
        "User-Agent": "AuthiChain-AgentZ-Delegation-Registry/1",
      },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    fail(503, "OWNER_KEY_LOOKUP_UNAVAILABLE");
  }
  if (!response.ok) fail(503, "OWNER_KEY_LOOKUP_UNAVAILABLE");
  let text: string;
  try {
    text = await response.text();
    if (new TextEncoder().encode(text).length > 256 * 1024) {
      fail(503, "OWNER_KEY_RESPONSE_TOO_LARGE");
    }
  } catch {
    fail(503, "OWNER_KEY_LOOKUP_UNAVAILABLE");
  }
  let records: unknown;
  try {
    records = JSON.parse(text);
  } catch {
    fail(503, "OWNER_KEY_RESPONSE_INVALID");
  }
  if (!Array.isArray(records)) fail(503, "OWNER_KEY_RESPONSE_INVALID");
  const matches = records.filter(
    (record) =>
      record &&
      typeof record === "object" &&
      (record as Record<string, unknown>).id === Number(OWNER_KEY_ID),
  ) as Array<Record<string, unknown>>;
  if (matches.length !== 1 || typeof matches[0].key !== "string") {
    fail(403, "OWNER_KEY_NOT_CURRENT");
  }
  const key = await parsePinnedSshPublicKey(matches[0].key);
  if (!key) fail(403, "OWNER_KEY_FINGERPRINT_MISMATCH");
  return key;
}

/** Verify OpenSSH SIG armor (ssh-keygen -Y sign) against the pinned key. */
export async function verifyOpenSshSignature(
  message: Uint8Array,
  armor: string,
  expectedNamespace: string,
  key: OwnerSshKey,
): Promise<boolean> {
  try {
    const match = armor.match(
      /^-----BEGIN SSH SIGNATURE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END SSH SIGNATURE-----\s*$/,
    );
    if (!match) return false;
    const encoded = match[1].replace(/\r?\n/g, "");
    const binary = decodeBase64(encoded);
    const magic = new TextEncoder().encode("SSHSIG");
    if (!equalBytes(binary.slice(0, magic.length), magic)) return false;
    let offset = magic.length;
    if (offset + 4 > binary.length) return false;
    const version = new DataView(
      binary.buffer,
      binary.byteOffset + offset,
      4,
    ).getUint32(0, false);
    if (version !== 1) return false;
    offset += 4;
    const publicBlob = readSshString(binary, offset);
    offset = publicBlob.next;
    const namespace = readSshString(binary, offset);
    offset = namespace.next;
    const reserved = readSshString(binary, offset);
    offset = reserved.next;
    const hashAlgorithm = readSshString(binary, offset);
    offset = hashAlgorithm.next;
    const signatureField = readSshString(binary, offset);
    offset = signatureField.next;
    if (offset !== binary.length) return false;
    if (!equalBytes(publicBlob.value, key.publicKeyBlob)) return false;
    if (new TextDecoder().decode(namespace.value) !== expectedNamespace) return false;
    if (reserved.value.length !== 0) return false;
    const hashName = new TextDecoder().decode(hashAlgorithm.value);
    if (hashName !== "sha256" && hashName !== "sha512") return false;

    const signatureAlgorithm = readSshString(signatureField.value, 0);
    const signatureValue = readSshString(signatureField.value, signatureAlgorithm.next);
    if (
      new TextDecoder().decode(signatureAlgorithm.value) !== "ssh-ed25519" ||
      signatureValue.value.length !== 64 ||
      signatureValue.next !== signatureField.value.length
    ) return false;

    const messageHash = new Uint8Array(
      await crypto.subtle.digest(hashName === "sha256" ? "SHA-256" : "SHA-512", asArrayBuffer(message)),
    );
    const signedData = concatBytes(
      magic,
      encodeSshString(namespace.value),
      encodeSshString(reserved.value),
      encodeSshString(hashAlgorithm.value),
      encodeSshString(messageHash),
    );
    const verifyKey = await crypto.subtle.importKey(
      "raw",
      asArrayBuffer(key.rawPublicKey),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      verifyKey,
      asArrayBuffer(signatureValue.value),
      asArrayBuffer(signedData),
    );
  } catch {
    return false;
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("only safe integers are canonical");
    return String(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return "{" + keys.map(
      (key) => JSON.stringify(key) + ":" + canonicalJson(record[key]),
    ).join(",") + "}";
  }
  throw new Error("unsupported canonical JSON value");
}

function parseCanonicalPayload(signedPayload: string): Record<string, unknown> {
  if (
    typeof signedPayload !== "string" ||
    !signedPayload ||
    new TextEncoder().encode(signedPayload).length > MAX_PAYLOAD_BYTES
  ) fail(400, "SIGNED_PAYLOAD_INVALID");
  let payload: unknown;
  try {
    payload = JSON.parse(signedPayload);
    if (canonicalJson(payload) !== signedPayload) fail(400, "SIGNED_PAYLOAD_NOT_CANONICAL");
  } catch {
    fail(400, "SIGNED_PAYLOAD_INVALID");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    fail(400, "SIGNED_PAYLOAD_INVALID");
  }
  return payload as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length &&
    actual.every((key, index) => key === expected[index]);
}

function isIsoUtc(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    return false;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function isSafeId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{8,128}$/.test(value);
}

function isSafeText(value: unknown, max = 200): value is string {
  return typeof value === "string" &&
    value.length >= 1 && value.length <= max &&
    /^[A-Za-z0-9._:-]+$/.test(value);
}

function isDid(value: unknown): value is string {
  return typeof value === "string" &&
    /^did:(?:key|web):[A-Za-z0-9:._%-]{8,200}$/.test(value);
}


function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("invalid base64url");
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return decodeBase64(padded);
}

function decodeBase58(value: string): Uint8Array {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = 0n;
  for (const char of value) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) throw new Error("invalid base58");
    number = number * 58n + BigInt(digit);
  }
  let hex = number.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const body = number === 0n ? new Uint8Array() :
    Uint8Array.from(hex.match(/.{2}/g) || [], (byte) => Number.parseInt(byte, 16));
  let leading = 0;
  while (leading < value.length && value[leading] === "1") leading++;
  return concatBytes(new Uint8Array(leading), body);
}

async function didKeyEd25519PublicKey(did: string): Promise<Uint8Array> {
  if (!did.startsWith("did:key:z")) throw new Error("not an Ed25519 did:key");
  const decoded = decodeBase58(did.slice("did:key:z".length));
  if (decoded.length !== 34 || decoded[0] !== 0xed || decoded[1] !== 0x01) {
    throw new Error("did:key is not Ed25519 multicodec");
  }
  return decoded.slice(2);
}

export type AgentzEffectClaimPayload = {
  schema: "authichain.agentz.effect-claim/1";
  delegation_id: string;
  mandate_sha256: string;
  delegate_did: string;
  workflow_id: string;
  handler: string;
  effect_id: "collect_host_runtime_evidence";
  request_sha256: string;
  host_id: string;
  runtime_identity_sha256: string;
  issued_at: string;
  nonce: string;
};

export type AgentzEffectClaimDependencies = {
  resolveOwnerKey: () => Promise<OwnerSshKey>;
  getCurrentStatus: (delegationId: string) => Promise<Record<string, unknown> | null>;
  checkIndependentRevocation: (
    delegationId: string,
    mandateSha256: string,
  ) => Promise<"active" | "revoked" | "unknown">;
  claimEffect: (payload: AgentzEffectClaimPayload) => Promise<string>;
  now: () => number;
};

/**
 * Verify an AgentZ-signed one-use claim against the exact owner mandate.
 * The production route intentionally supplies no independent-witness adapter
 * yet and therefore fails closed until a separately administered source is
 * selected and verified.
 */
export async function verifyAndClaimAgentzEffect(
  input: { signed_payload: unknown; signature: unknown },
  dependencies: AgentzEffectClaimDependencies,
): Promise<{ status: string; delegation_id: string; mandate_sha256: string }> {
  if (typeof input.signed_payload !== "string" ||
      typeof input.signature !== "string" ||
      input.signature.length > 256) {
    fail(400, "EFFECT_CLAIM_REQUEST_INVALID");
  }
  const payload = parseCanonicalPayload(input.signed_payload);
  const keys = [
    "schema", "delegation_id", "mandate_sha256", "delegate_did",
    "workflow_id", "handler", "effect_id", "request_sha256", "host_id",
    "runtime_identity_sha256", "issued_at", "nonce",
  ];
  if (!exactKeys(payload, keys)) fail(400, "EFFECT_CLAIM_SCHEMA_MISMATCH");
  if (payload.schema !== "authichain.agentz.effect-claim/1" ||
      !isSafeId(payload.delegation_id) ||
      !isSha256(payload.mandate_sha256) ||
      !isDid(payload.delegate_did) ||
      !isSafeText(payload.workflow_id) ||
      !isSafeText(payload.handler) ||
      payload.effect_id !== "collect_host_runtime_evidence" ||
      !isSha256(payload.request_sha256) ||
      typeof payload.host_id !== "string" || !payload.host_id || payload.host_id.length > 200 ||
      !isSha256(payload.runtime_identity_sha256) ||
      !isIsoUtc(payload.issued_at) ||
      typeof payload.nonce !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(payload.nonce)) {
    fail(400, "EFFECT_CLAIM_FIELDS_INVALID");
  }
  const nonceBytes = decodeBase64Url(payload.nonce);
  if (nonceBytes.length !== 32) fail(400, "EFFECT_CLAIM_NONCE_INVALID");
  const now = dependencies.now();
  const issuedAt = Date.parse(payload.issued_at);
  if (Math.abs(now - issuedAt) > 60_000) fail(403, "EFFECT_CLAIM_STALE");

  const ownerKey = await dependencies.resolveOwnerKey();
  if (ownerKey.fingerprint !== OWNER_FINGERPRINT) fail(403, "OWNER_KEY_NOT_CURRENT");
  const status = await dependencies.getCurrentStatus(String(payload.delegation_id));
  if (!status) fail(404, "UNKNOWN_DELEGATION");
  if (status.status === "revoked") fail(403, "GRANT_REVOKED");
  if (status.status === "expired" || Date.parse(String(status.expires_at)) <= now) {
    fail(403, "GRANT_EXPIRED");
  }
  if (status.status !== "active") fail(503, "REVOCATION_STATUS_UNKNOWN");

  const exact = [
    ["mandate_sha256", payload.mandate_sha256],
    ["delegate_did", payload.delegate_did],
    ["workflow_id", payload.workflow_id],
    ["handler", payload.handler],
    ["effect_id", payload.effect_id],
    ["request_sha256", payload.request_sha256],
    ["host_id", payload.host_id],
    ["runtime_identity_sha256", payload.runtime_identity_sha256],
    ["scope", SCOPE],
    ["audience", AUDIENCE],
    ["owner_principal", OWNER_PRINCIPAL],
    ["owner_key_id", OWNER_KEY_ID],
    ["owner_key_fingerprint", OWNER_FINGERPRINT],
  ] as const;
  for (const [field, expected] of exact) {
    if (status[field] !== expected) fail(409, "EFFECT_CLAIM_MANDATE_MISMATCH");
  }

  const signatureBytes = decodeBase64Url(input.signature);
  if (signatureBytes.length !== 64) fail(401, "EFFECT_CLAIM_SIGNATURE_INVALID");
  let delegatePublic: Uint8Array;
  try {
    delegatePublic = await didKeyEd25519PublicKey(String(payload.delegate_did));
  } catch {
    fail(401, "EFFECT_CLAIM_DELEGATE_KEY_INVALID");
  }
  const verifyKey = await crypto.subtle.importKey(
    "raw", asArrayBuffer(delegatePublic), { name: "Ed25519" }, false, ["verify"],
  );
  const valid = await crypto.subtle.verify(
    { name: "Ed25519" },
    verifyKey,
    asArrayBuffer(signatureBytes),
    asArrayBuffer(new TextEncoder().encode(input.signed_payload)),
  );
  if (!valid) fail(401, "EFFECT_CLAIM_SIGNATURE_INVALID");

  const independent = await dependencies.checkIndependentRevocation(
    String(payload.delegation_id),
    String(payload.mandate_sha256),
  );
  if (independent === "revoked") fail(403, "INDEPENDENT_REVOCATION_REPORTED");
  if (independent !== "active") fail(503, "INDEPENDENT_REVOCATION_UNAVAILABLE");

  // SQL transaction locks the issued mandate row and checks status/request
  // digest before inserting the one-use effect claim.
  const claimResult = await dependencies.claimEffect(payload as unknown as AgentzEffectClaimPayload);
  if (claimResult === "revoked") fail(403, "GRANT_REVOKED");
  if (claimResult === "expired") fail(403, "GRANT_EXPIRED");
  if (claimResult === "unknown") fail(404, "UNKNOWN_OR_MISMATCHED_EFFECT");
  if (claimResult === "replay") fail(409, "EFFECT_REPLAY");
  if (claimResult !== "claimed") fail(503, "EFFECT_CLAIM_UNAVAILABLE");
  return {
    status: "claimed",
    delegation_id: String(payload.delegation_id),
    mandate_sha256: String(payload.mandate_sha256),
  };
}

function requireFixedOwner(payload: Record<string, unknown>): void {
  if (
    payload.owner_principal !== OWNER_PRINCIPAL ||
    payload.owner_key_id !== OWNER_KEY_ID ||
    payload.owner_key_fingerprint !== OWNER_FINGERPRINT
  ) fail(403, "OWNER_IDENTITY_MISMATCH");
}

function revocationReference(delegationId: string): string {
  return REVOCATION_BASE + encodeURIComponent(delegationId) + "/status";
}

function validateIssuedMandate(
  payload: Record<string, unknown>,
  now: number,
): void {
  const keys = [
    "schema", "event_type", "owner_principal", "owner_key_id",
    "owner_key_fingerprint", "delegation_id", "delegate_did", "workflow_id",
    "handler", "effect_id", "request_sha256", "host_id",
    "runtime_identity_sha256", "scope", "audience", "issued_at", "expires_at",
    "allowed_actions", "prohibited_actions", "spend_limit_usd",
    "redelegation_allowed", "revocation_reference",
  ];
  if (!exactKeys(payload, keys)) fail(400, "MANDATE_SCHEMA_MISMATCH");
  requireFixedOwner(payload);
  if (payload.schema !== "authichain.host-runtime-mandate/1" ||
      payload.event_type !== "owner_delegation.issued") {
    fail(400, "MANDATE_SCHEMA_MISMATCH");
  }
  if (!isSafeId(payload.delegation_id) || !isDid(payload.delegate_did) ||
      typeof payload.workflow_id !== "string" || !payload.workflow_id || payload.workflow_id.length > 200 ||
      typeof payload.handler !== "string" || !payload.handler || payload.handler.length > 200 ||
      payload.effect_id !== "collect_host_runtime_evidence" ||
      !isSha256(payload.request_sha256) ||
      !isSafeText(payload.host_id) ||
      !isSha256(payload.runtime_identity_sha256)) {
    fail(400, "MANDATE_IDENTITY_INVALID");
  }
  if (payload.scope !== SCOPE || payload.audience !== AUDIENCE) {
    fail(403, "MANDATE_SCOPE_INVALID");
  }
  if (JSON.stringify(payload.allowed_actions) !== JSON.stringify(ALLOWED_ACTIONS) ||
      JSON.stringify(payload.prohibited_actions) !== JSON.stringify(PROHIBITED_ACTIONS) ||
      payload.spend_limit_usd !== 0 || payload.redelegation_allowed !== false) {
    fail(403, "MANDATE_PERMISSIONS_INVALID");
  }
  if (payload.revocation_reference !== revocationReference(payload.delegation_id)) {
    fail(400, "MANDATE_REVOCATION_REFERENCE_INVALID");
  }
  if (!isIsoUtc(payload.issued_at) || !isIsoUtc(payload.expires_at)) {
    fail(400, "MANDATE_TIME_INVALID");
  }
  const issued = Date.parse(payload.issued_at);
  const expires = Date.parse(payload.expires_at);
  const nowSeconds = Math.floor(now / 1000);
  const issuedSeconds = Math.floor(issued / 1000);
  if (
    issuedSeconds > nowSeconds + MAX_CLOCK_SKEW_SECONDS ||
    nowSeconds - issuedSeconds > MAX_EVENT_AGE_SECONDS ||
    expires <= now ||
    expires <= issued ||
    expires - issued > MAX_MANDATE_TTL_SECONDS * 1000
  ) fail(403, "MANDATE_EXPIRED_OR_STALE");
}

function validateRevocation(
  payload: Record<string, unknown>,
  now: number,
): void {
  const keys = [
    "schema", "event_type", "owner_principal", "owner_key_id",
    "owner_key_fingerprint", "delegation_id", "delegate_did", "workflow_id",
    "handler", "effect_id", "request_sha256", "host_id",
    "runtime_identity_sha256", "scope", "audience", "mandate_sha256",
    "issued_at", "expires_at", "effective_at", "reason_code",
    "revocation_reference",
  ];
  if (!exactKeys(payload, keys)) fail(400, "REVOCATION_SCHEMA_MISMATCH");
  requireFixedOwner(payload);
  if (payload.schema !== "authichain.host-runtime-revocation/1" ||
      payload.event_type !== "owner_delegation.revoked") {
    fail(400, "REVOCATION_SCHEMA_MISMATCH");
  }
  if (!isSafeId(payload.delegation_id) || !isDid(payload.delegate_did) ||
      typeof payload.workflow_id !== "string" || !payload.workflow_id || payload.workflow_id.length > 200 ||
      typeof payload.handler !== "string" || !payload.handler || payload.handler.length > 200 ||
      payload.effect_id !== "collect_host_runtime_evidence" ||
      !isSha256(payload.request_sha256) ||
      typeof payload.host_id !== "string" || !payload.host_id ||
      payload.host_id.length > 200 ||
      !isSha256(payload.runtime_identity_sha256) ||
      !isSha256(payload.mandate_sha256)) {
    fail(400, "REVOCATION_IDENTITY_INVALID");
  }
  if (payload.scope !== SCOPE || payload.audience !== AUDIENCE) {
    fail(403, "REVOCATION_SCOPE_INVALID");
  }
  if (payload.revocation_reference !== revocationReference(payload.delegation_id)) {
    fail(400, "REVOCATION_REFERENCE_INVALID");
  }
  if (!isIsoUtc(payload.issued_at) || !isIsoUtc(payload.expires_at) ||
      !isIsoUtc(payload.effective_at)) {
    fail(400, "REVOCATION_TIME_INVALID");
  }
  const effective = Date.parse(payload.effective_at);
  if (
    effective > now + MAX_CLOCK_SKEW_SECONDS * 1000 ||
    now - effective > MAX_EVENT_AGE_SECONDS * 1000
  ) fail(403, "REVOCATION_EVENT_STALE");
  if (
    typeof payload.reason_code !== "string" ||
    !/^[A-Z0-9_:-]{3,64}$/.test(payload.reason_code)
  ) fail(400, "REVOCATION_REASON_INVALID");
}

export async function ingestOwnerSignedDelegationEvent(
  input: { signed_payload: unknown; signature_ssh: unknown },
  dependencies: RegistryDependencies,
): Promise<{ event_id: string; event_type: string; event_sha256: string }> {
  if (
    typeof input.signed_payload !== "string" ||
    typeof input.signature_ssh !== "string" ||
    input.signature_ssh.length > MAX_SIGNATURE_CHARS
  ) fail(400, "REQUEST_SCHEMA_INVALID");

  const payload = parseCanonicalPayload(input.signed_payload);
  const eventType = payload.event_type;
  const namespace =
    eventType === "owner_delegation.issued"
      ? "authichain-owner-delegation-v1"
      : eventType === "owner_delegation.revoked"
        ? "authichain-owner-revocation-v1"
        : null;
  if (!namespace) fail(400, "EVENT_TYPE_UNSUPPORTED");

  const ownerKey = await dependencies.resolveOwnerKey();
  if (ownerKey.fingerprint !== OWNER_FINGERPRINT) {
    fail(403, "OWNER_KEY_FINGERPRINT_MISMATCH");
  }
  const payloadBytes = new TextEncoder().encode(input.signed_payload);
  const signatureValid = await verifyOpenSshSignature(
    payloadBytes,
    input.signature_ssh,
    namespace,
    ownerKey,
  );
  if (!signatureValid) fail(401, "OWNER_SIGNATURE_INVALID");

  const now = dependencies.now();
  if (eventType === "owner_delegation.issued") {
    validateIssuedMandate(payload, now);
  } else {
    validateRevocation(payload, now);
    const existing = await dependencies.getIssuedDelegation(
      String(payload.delegation_id),
    );
    if (!existing) fail(409, "ISSUED_DELEGATION_NOT_FOUND");
    const exactMatch =
      payload.mandate_sha256 === existing.mandate_sha256 &&
      payload.owner_principal === existing.owner_principal &&
      payload.owner_key_id === existing.owner_key_id &&
      payload.owner_key_fingerprint === existing.owner_key_fingerprint &&
      payload.delegate_did === existing.delegate_did &&
      payload.workflow_id === existing.workflow_id &&
      payload.handler === existing.handler &&
      payload.effect_id === existing.effect_id &&
      payload.request_sha256 === existing.request_sha256 &&
      payload.host_id === existing.host_id &&
      payload.runtime_identity_sha256 === existing.runtime_identity_sha256 &&
      payload.scope === existing.scope &&
      payload.audience === existing.audience &&
      payload.issued_at === existing.issued_at &&
      payload.expires_at === existing.expires_at;
    if (!exactMatch) fail(409, "REVOCATION_DOES_NOT_MATCH_ISSUED_MANDATE");
  }

  const eventSha = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", payloadBytes)),
  ).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const issued = eventType === "owner_delegation.issued";
  const row: DelegationEventRow = {
    event_type: String(payload.event_type),
    delegation_id: String(payload.delegation_id),
    owner_principal: OWNER_PRINCIPAL,
    owner_key_id: OWNER_KEY_ID,
    owner_key_fingerprint: OWNER_FINGERPRINT,
    delegate_did: String(payload.delegate_did),
    workflow_id: String(payload.workflow_id),
    handler: String(payload.handler),
    effect_id: String(payload.effect_id),
    request_sha256: String(payload.request_sha256),
    host_id: String(payload.host_id),
    runtime_identity_sha256: String(payload.runtime_identity_sha256),
    scope: SCOPE,
    audience: AUDIENCE,
    mandate_sha256: issued ? eventSha : String(payload.mandate_sha256),
    event_sha256: eventSha,
    signature_namespace: namespace,
    signature_ssh: input.signature_ssh,
    signed_payload: input.signed_payload,
    issued_at: String(payload.issued_at),
    expires_at: String(payload.expires_at),
    effective_at: issued ? String(payload.issued_at) : String(payload.effective_at),
    reason_code: issued ? null : String(payload.reason_code),
  };
  const eventId = await dependencies.insertEvent(row);
  return {
    event_id: eventId,
    event_type: String(payload.event_type),
    event_sha256: eventSha,
  };
}

async function readBoundedBytes(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("response too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return concatBytes(...chunks);
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const bytes = await readBoundedBytes(response.body, maxBytes);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

async function readBoundedRequestText(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const bytes = await readBoundedBytes(request.body, maxBytes);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function supabaseSettings(env: AgentzDelegationEnv): { root: string; key: string } {
  const root = (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/+$/, "");
  const key = env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!root.startsWith("https://") || !key || key.length > 8192) {
    fail(503, "DELEGATION_REGISTRY_UNAVAILABLE");
  }
  return { root, key };
}

async function supabaseFetch(
  env: AgentzDelegationEnv,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const { root, key } = supabaseSettings(env);
  try {
    return await fetch(root + path, {
      ...init,
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
      headers: {
        apikey: key,
        Authorization: "Bearer " + key,
        Accept: "application/json",
        "Cache-Control": "no-cache, no-store, max-age=0",
        Pragma: "no-cache",
        ...(init.headers || {}),
      },
    });
  } catch {
    fail(503, "DELEGATION_REGISTRY_UNAVAILABLE");
  }
}

async function getIssuedFromSupabase(
  env: AgentzDelegationEnv,
  delegationId: string,
): Promise<DelegationStatusRow | null> {
  const query = new URLSearchParams({
    select: "delegation_id,owner_principal,owner_key_id,owner_key_fingerprint,delegate_did,workflow_id,handler,effect_id,request_sha256,host_id,runtime_identity_sha256,scope,audience,mandate_sha256,issued_at,expires_at",
    delegation_id: "eq." + delegationId,
    event_type: "eq.owner_delegation.issued",
  });
  const response = await supabaseFetch(
    env,
    "/rest/v1/agentz_owner_delegation_status_events?" + query.toString(),
  );
  if (!response.ok) fail(503, "DELEGATION_REGISTRY_READ_FAILED");
  let data: unknown;
  try {
    data = await readBoundedJson(response, 64 * 1024);
  } catch {
    fail(503, "DELEGATION_REGISTRY_READ_INVALID");
  }
  if (!Array.isArray(data)) fail(503, "DELEGATION_REGISTRY_READ_INVALID");
  if (data.length === 0) return null;
  if (data.length !== 1 || !data[0] || typeof data[0] !== "object") {
    fail(503, "DELEGATION_REGISTRY_AMBIGUOUS");
  }
  return data[0] as DelegationStatusRow;
}

async function insertEventIntoSupabase(
  env: AgentzDelegationEnv,
  row: DelegationEventRow,
): Promise<string> {
  const response = await supabaseFetch(
    env,
    "/rest/v1/agentz_owner_delegation_status_events",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify(row),
    },
  );
  if (response.status === 409) fail(409, "DELEGATION_EVENT_ALREADY_RECORDED");
  if (!response.ok) fail(503, "DELEGATION_REGISTRY_WRITE_FAILED");
  let data: unknown;
  try {
    data = await readBoundedJson(response, 32 * 1024);
  } catch {
    fail(503, "DELEGATION_REGISTRY_WRITE_UNCONFIRMED");
  }
  if (
    !Array.isArray(data) ||
    data.length !== 1 ||
    !data[0] ||
    typeof data[0] !== "object" ||
    typeof (data[0] as Record<string, unknown>).event_id !== "string"
  ) fail(503, "DELEGATION_REGISTRY_WRITE_UNCONFIRMED");
  return String((data[0] as Record<string, unknown>).event_id);
}

async function getCurrentStatus(
  env: AgentzDelegationEnv,
  delegationId: string,
): Promise<Record<string, unknown> | null> {
  const query = new URLSearchParams({
    select: "delegation_id,mandate_sha256,status,event_id,event_sha256,owner_principal,owner_key_id,owner_key_fingerprint,delegate_did,workflow_id,handler,effect_id,request_sha256,host_id,runtime_identity_sha256,scope,audience,issued_at,expires_at,effective_at,checked_at",
    delegation_id: "eq." + delegationId,
  });
  const response = await supabaseFetch(
    env,
    "/rest/v1/agentz_owner_delegation_current_status?" + query.toString(),
  );
  if (!response.ok) fail(503, "DELEGATION_REGISTRY_READ_FAILED");
  let data: unknown;
  try {
    data = await readBoundedJson(response, 32 * 1024);
  } catch {
    fail(503, "DELEGATION_REGISTRY_READ_INVALID");
  }
  if (!Array.isArray(data)) fail(503, "DELEGATION_REGISTRY_READ_INVALID");
  if (data.length === 0) return null;
  if (data.length !== 1 || !data[0] || typeof data[0] !== "object") {
    fail(503, "DELEGATION_REGISTRY_AMBIGUOUS");
  }
  return data[0] as Record<string, unknown>;
}

async function claimEffectIntoSupabase(
  env: AgentzDelegationEnv,
  payload: AgentzEffectClaimPayload,
): Promise<string> {
  const response = await supabaseFetch(
    env,
    "/rest/v1/rpc/claim_agentz_delegation_effect",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        p_delegation_id: payload.delegation_id,
        p_mandate_sha256: payload.mandate_sha256,
        p_request_sha256: payload.request_sha256,
      }),
    },
  );
  if (!response.ok) fail(503, "EFFECT_CLAIM_RPC_UNAVAILABLE");
  let result: unknown;
  try {
    result = await readBoundedJson(response, 4096);
  } catch {
    fail(503, "EFFECT_CLAIM_RPC_INVALID");
  }
  if (typeof result !== "string") fail(503, "EFFECT_CLAIM_RPC_INVALID");
  return result;
}

export function registerAgentzDelegationRegistry<
  E extends AgentzDelegationEnv,
  V extends Record<string, unknown> = Record<string, never>,
>(app: Hono<{ Bindings: E; Variables: V }>): void {
  app.post("/api/agentz/delegations/events", async (c) => {
    c.header("Cache-Control", NO_STORE["Cache-Control"]);
    c.header("Pragma", "no-cache");
    const declaredLength = Number(c.req.header("content-length") || "0");
    if (declaredLength > 64 * 1024) {
      return c.json({ error: "REQUEST_TOO_LARGE" }, 413, NO_STORE);
    }
    let body: unknown;
    try {
      const rawBody = await readBoundedRequestText(c.req.raw, 64 * 1024);
      body = JSON.parse(rawBody);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === "response too large";
      return c.json(
        { error: tooLarge ? "REQUEST_TOO_LARGE" : "REQUEST_JSON_INVALID" },
        tooLarge ? 413 : 400,
        NO_STORE,
      );
    }
    if (
      !body || typeof body !== "object" || Array.isArray(body) ||
      !exactKeys(body as Record<string, unknown>, ["signed_payload", "signature_ssh"])
    ) return c.json({ error: "REQUEST_SCHEMA_INVALID" }, 400, NO_STORE);
    try {
      const result = await ingestOwnerSignedDelegationEvent(
        body as { signed_payload: unknown; signature_ssh: unknown },
        {
          resolveOwnerKey: () => resolvePinnedOwnerSshKey(),
          getIssuedDelegation: (id) => getIssuedFromSupabase(c.env, id),
          insertEvent: (row) => insertEventIntoSupabase(c.env, row),
          now: () => Date.now(),
        },
      );
      return c.json({ ok: true, ...result }, 201, NO_STORE);
    } catch (error) {
      if (error instanceof DelegationRegistryError) {
        return c.json({ error: error.code }, error.status as any, NO_STORE);
      }
      return c.json({ error: "DELEGATION_EVENT_REJECTED" }, 503, NO_STORE);
    }
  });

  app.post("/api/agentz/delegations/:delegationId/claim", async (c) => {
    c.header("Cache-Control", NO_STORE["Cache-Control"]);
    c.header("Pragma", "no-cache");
    const delegationId = c.req.param("delegationId");
    if (!isSafeId(delegationId)) {
      return c.json({ error: "INVALID_DELEGATION_ID" }, 400, NO_STORE);
    }
    let body: unknown;
    try {
      const rawBody = await readBoundedRequestText(c.req.raw, 16 * 1024);
      body = JSON.parse(rawBody);
    } catch (error) {
      const tooLarge = error instanceof Error && error.message === "response too large";
      return c.json(
        { error: tooLarge ? "REQUEST_TOO_LARGE" : "REQUEST_JSON_INVALID" },
        tooLarge ? 413 : 400,
        NO_STORE,
      );
    }
    if (
      !body || typeof body !== "object" || Array.isArray(body) ||
      !exactKeys(body as Record<string, unknown>, ["signed_payload", "signature"])
    ) return c.json({ error: "EFFECT_CLAIM_REQUEST_INVALID" }, 400, NO_STORE);
    try {
      const parsed = parseCanonicalPayload(
        (body as Record<string, unknown>).signed_payload as string,
      );
      if (parsed.delegation_id !== delegationId) {
        fail(409, "EFFECT_CLAIM_DELEGATION_ID_MISMATCH");
      }
      const result = await verifyAndClaimAgentzEffect(
        body as { signed_payload: unknown; signature: unknown },
        {
          resolveOwnerKey: () => resolvePinnedOwnerSshKey(),
          getCurrentStatus: (id) => getCurrentStatus(c.env, id),
          // No external authority has been selected and independently
          // verified yet. This route MUST fail closed until that dependency
          // is supplied; the AuthiChain-hosted DB is not itself independent.
          checkIndependentRevocation: async () => {
            fail(503, "INDEPENDENT_REVOCATION_UNAVAILABLE");
          },
          claimEffect: (payload) => claimEffectIntoSupabase(c.env, payload),
          now: () => Date.now(),
        },
      );
      return c.json({ ok: true, ...result }, 200, NO_STORE);
    } catch (error) {
      if (error instanceof DelegationRegistryError) {
        return c.json({ error: error.code }, error.status as any, NO_STORE);
      }
      return c.json({ error: "EFFECT_CLAIM_UNAVAILABLE" }, 503, NO_STORE);
    }
  });

  app.get("/api/agentz/delegations/:delegationId/status", async (c) => {
    c.header("Cache-Control", NO_STORE["Cache-Control"]);
    c.header("Pragma", "no-cache");
    const delegationId = c.req.param("delegationId");
    if (!isSafeId(delegationId)) {
      return c.json({ status: "unknown", error: "INVALID_DELEGATION_ID" }, 400, NO_STORE);
    }
    try {
      const status = await getCurrentStatus(c.env, delegationId);
      if (!status) {
        return c.json(
          { delegation_id: delegationId, status: "unknown", error: "UNKNOWN_DELEGATION" },
          404,
          NO_STORE,
        );
      }
      try {
        await resolvePinnedOwnerSshKey();
      } catch (error) {
        if (error instanceof DelegationRegistryError && error.status === 403) {
          return c.json(
            {
              ...status,
              registry_status: status.status,
              status: "revoked",
              revocation_reason: "OWNER_KEY_NOT_CURRENT",
            },
            200,
            NO_STORE,
          );
        }
        throw error;
      }
      return c.json(status, 200, NO_STORE);
    } catch (error) {
      const code =
        error instanceof DelegationRegistryError
          ? error.code
          : "DELEGATION_REGISTRY_UNAVAILABLE";
      return c.json({ delegation_id: delegationId, status: "unavailable", error: code }, 503, NO_STORE);
    }
  });
}
