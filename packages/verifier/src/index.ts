import {
  calculateJwkThumbprint,
  CompactSign,
  compactVerify,
  decodeProtectedHeader,
  exportJWK,
  importJWK,
  importPKCS8,
} from "jose";

export type KeyLike = any;

export const AUTHICHAIN_ATTESTATION_V01 = "0.1" as const;
export const AUTHICHAIN_ATTESTATION_TYP = "AC-ATTESTATION+JWS";

async function resolvePrivateKey(key?: KeyLike): Promise<KeyLike> {
  if (key) return key;
  const raw = process.env.AUTHICHAIN_ATTESTATION_PRIVATE_KEY_B64;
  if (!raw) {
    throw new Error(
      "AuthiChain attestation private key is not configured; set AUTHICHAIN_ATTESTATION_PRIVATE_KEY_B64"
    );
  }
  return importPKCS8(Buffer.from(raw, "base64").toString("utf8"), "EdDSA");
}

export async function getKeyId(key?: KeyLike): Promise<string> {
  return calculateJwkThumbprint(await publicJwkFromPrivateKey(key));
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type AttestationDecision = "verified" | "warning" | "blocked";
export type AttestationStatus = "active" | "revoked" | "unknown";

export interface AuthiChainEvidence {
  id: string;
  type: string;
  digest: `sha256:${string}`;
  uri?: string;
}

export interface AuthiChainAttestationV01 {
  version: "0.1";
  attestation_id: string;
  issuer: { id: string; name: string };
  subject: {
    object_id: string;
    product_class?: string;
    gtin?: string;
    serial?: string;
    lot?: string;
  };
  decision: AttestationDecision;
  status: AttestationStatus;
  issued_at: string;
  expires_at?: string;
  evidence: AuthiChainEvidence[];
}

export interface AttestationVerificationOptions {
  expectedObjectId?: string;
  now?: number;
}

const ISO_DATE_TIME = (value: unknown) =>
  typeof value === "string" && !Number.isNaN(Date.parse(value));

export function canonicalize(value: Json): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    // JSON.stringify(undefined) is undefined, and a template string would
    // then emit the raw token `undefined`, which is not JSON.
    if (typeof encoded !== "string") {
      throw new Error("cannot canonicalize undefined");
    }
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const record = value as { [key: string]: Json | undefined };
  return `{${Object.keys(record)
    .filter(key => record[key] !== undefined)
    .sort()
    .map(key => `${JSON.stringify(key)}:${canonicalize(record[key] as Json)}`)
    .join(",")}}`;
}

/** Read a signature payload. Signature bytes are checked before this runs. */
export function parseAttestationPayload(bytes: Uint8Array): unknown {
  const text = new TextDecoder().decode(bytes);
  try {
    return JSON.parse(text);
  } catch (error) {
    // Living QR image evidence used `uri: undefined` for data URLs. The old
    // canonicalizer wrote that as the raw token `undefined`. Drop only that
    // token; the Ed25519 signature still covers the original bytes.
    const repaired = text
      .replace(/,"uri":undefined\b/g, "")
      .replace(/\{"uri":undefined,/g, "{");
    if (repaired === text) throw error;
    return JSON.parse(repaired);
  }
}

// Utility functions for base64url encoding/decoding using standard APIs
export function b64url(value: Uint8Array | string): string {
  const bytes =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

function fromB64url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = base64.length % 4;
  const padded = pad ? base64 + "=".repeat(4 - pad) : base64;
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function canonicalizeGtin(gtin: string): string {
  if (!/^\d{8,14}$/.test(gtin)) {
    throw new Error("GTIN must be 8-14 digits");
  }
  return gtin.padStart(14, "0");
}

export function validateAttestation(input: unknown): AuthiChainAttestationV01 {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("attestation must be an object");
  }
  const value = input as Record<string, unknown>;

  if (value.version !== "0.1") throw new Error("version must be 0.1");
  if (
    typeof value.attestation_id !== "string" ||
    !value.attestation_id.trim()
  ) {
    throw new Error("attestation_id is required");
  }

  if (
    !value.issuer ||
    typeof value.issuer !== "object" ||
    Array.isArray(value.issuer)
  ) {
    throw new Error("issuer is required");
  }
  const issuer = value.issuer as Record<string, unknown>;
  if (typeof issuer.id !== "string" || !issuer.id.trim()) {
    throw new Error("issuer.id is required");
  }
  if (typeof issuer.name !== "string" || !issuer.name.trim()) {
    throw new Error("issuer.name is required");
  }

  if (
    !value.subject ||
    typeof value.subject !== "object" ||
    Array.isArray(value.subject)
  ) {
    throw new Error("subject is required");
  }
  const subject = value.subject as Record<string, unknown>;
  if (typeof subject.object_id !== "string" || !subject.object_id.trim()) {
    throw new Error("subject.object_id is required");
  }
  if (
    subject.gtin !== undefined &&
    (typeof subject.gtin !== "string" || !/^\d{8,14}$/.test(subject.gtin))
  ) {
    throw new Error("subject.gtin must contain 8-14 digits");
  }
  for (const field of ["product_class", "serial", "lot"] as const) {
    if (subject[field] !== undefined && typeof subject[field] !== "string") {
      throw new Error(`subject.${field} must be a string`);
    }
  }

  if (!["verified", "warning", "blocked"].includes(String(value.decision))) {
    throw new Error("invalid decision");
  }
  if (!["active", "revoked", "unknown"].includes(String(value.status))) {
    throw new Error("invalid status");
  }
  if (!ISO_DATE_TIME(value.issued_at)) {
    throw new Error("issued_at must be an ISO timestamp");
  }
  if (value.expires_at !== undefined && !ISO_DATE_TIME(value.expires_at)) {
    throw new Error("expires_at must be an ISO timestamp");
  }
  if (
    value.expires_at !== undefined &&
    Date.parse(value.expires_at as string) <=
      Date.parse(value.issued_at as string)
  ) {
    throw new Error("expires_at must be after issued_at");
  }

  if (!Array.isArray(value.evidence)) {
    throw new Error("evidence must be an array");
  }
  for (const [index, item] of value.evidence.entries()) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`evidence[${index}] must be an object`);
    }
    const evidence = item as Record<string, unknown>;
    if (typeof evidence.id !== "string" || !evidence.id.trim()) {
      throw new Error(`evidence[${index}].id is required`);
    }
    if (typeof evidence.type !== "string" || !evidence.type.trim()) {
      throw new Error(`evidence[${index}].type is required`);
    }
    if (
      typeof evidence.digest !== "string" ||
      !/^sha256:[A-Fa-f0-9]{64}$/.test(evidence.digest)
    ) {
      throw new Error(
        `evidence[${index}].digest must be sha256:<64 hex chars>`
      );
    }
    if (evidence.uri !== undefined && typeof evidence.uri !== "string") {
      throw new Error(`evidence[${index}].uri must be a string`);
    }
  }

  return input as AuthiChainAttestationV01;
}

export async function publicJwkFromPrivateKey(key?: KeyLike) {
  const jwk = await exportJWK(await resolvePrivateKey(key));
  const { d: _d, ...publicJwk } = jwk;
  return publicJwk;
}

export async function signAttestation(
  input: AuthiChainAttestationV01,
  privateKey: KeyLike,
  keyId: string
): Promise<string> {
  // Enforce canonical GTIN-14
  if (input.subject.gtin) {
    input.subject.gtin = canonicalizeGtin(input.subject.gtin);
  }
  const attestation = validateAttestation(input);
  const protectedHeader = {
    alg: "EdDSA",
    kid: keyId,
    typ: AUTHICHAIN_ATTESTATION_TYP,
  };
  const payload = new TextEncoder().encode(
    canonicalize(attestation as unknown as Json)
  );
  return new CompactSign(payload)
    .setProtectedHeader(protectedHeader)
    .sign(privateKey);
}

/**
 * Check what a signature can prove, and nothing else: the protected header,
 * the key id, the Ed25519 signature, the v0.1 schema and (when given) that the
 * subject is the object in hand. Status, decision and expiry are NOT judged
 * here, so a revoked or blocked attestation can still be inspected; use
 * evaluateAttestation() for the trust decision.
 */
export async function inspectAttestationJws(
  jws: string,
  publicJwk: Record<string, unknown>,
  options: AttestationVerificationOptions = {}
): Promise<AuthiChainAttestationV01> {
  const header = decodeProtectedHeader(jws);
  if (header.typ !== AUTHICHAIN_ATTESTATION_TYP || header.alg !== "EdDSA") {
    throw new Error("unsupported attestation JWS header");
  }

  if (typeof header.kid !== "string" || !header.kid) {
    throw new Error("attestation JWS kid is required");
  }
  const expectedKid =
    typeof publicJwk.kid === "string"
      ? publicJwk.kid
      : await calculateJwkThumbprint(publicJwk);
  if (header.kid !== expectedKid) {
    throw new Error("attestation JWS kid does not match verification key");
  }

  const key = await importJWK(publicJwk, "EdDSA");
  const { payload } = await compactVerify(jws, key);
  const parsed = validateAttestation(parseAttestationPayload(payload));

  if (
    options.expectedObjectId !== undefined &&
    parsed.subject.object_id !== options.expectedObjectId
  ) {
    throw new Error(
      "attestation subject object_id does not match expected object"
    );
  }
  return parsed;
}

export interface AttestationEvaluation {
  /** True only when the decision is verified, the status active and it is unexpired. */
  valid: boolean;
  decision: AttestationDecision;
  /** The signed status, or "expired" once expires_at has passed. Status is as of issuance. */
  status: AttestationStatus | "expired";
  expired: boolean;
  /** Why `valid` is false; empty when valid. */
  reasons: string[];
}

/**
 * The trust decision for a signature-checked attestation
 * (docs/attestation/v0.1.md): valid=true only when it is unexpired, `active`
 * and `verified`. `warning` and `blocked` are the issuer's decisions, not
 * signature failures, so they come back valid=false with the decision kept.
 */
export function evaluateAttestation(
  attestation: AuthiChainAttestationV01,
  now: number = Date.now()
): AttestationEvaluation {
  const expired =
    attestation.expires_at !== undefined &&
    Date.parse(attestation.expires_at) <= now;
  const reasons: string[] = [];
  if (expired) reasons.push("expired");
  if (attestation.status !== "active")
    reasons.push(`status_${attestation.status}`);
  if (attestation.decision !== "verified")
    reasons.push(`decision_${attestation.decision}`);
  return {
    valid: reasons.length === 0,
    decision: attestation.decision,
    status: expired ? "expired" : attestation.status,
    expired,
    reasons,
  };
}

/**
 * Signature check plus the status and expiry gates, throwing on any failure.
 * Kept for existing callers. It does not judge `decision`: a `blocked` or
 * `warning` attestation passes. Anything answering "is this valid?" must use
 * evaluateAttestation() as well.
 */
export async function verifyAttestationJws(
  jws: string,
  publicJwk: Record<string, unknown>,
  options: AttestationVerificationOptions = {}
) {
  const parsed = await inspectAttestationJws(jws, publicJwk, options);

  if (parsed.status !== "active") {
    throw new Error(`attestation status is ${parsed.status}`);
  }

  if (
    parsed.expires_at !== undefined &&
    Date.parse(parsed.expires_at) <= (options.now ?? Date.now())
  ) {
    throw new Error("attestation has expired");
  }

  return parsed;
}

export function parseJws(jws: string) {
  const [encodedHeader, encodedPayload, encodedSignature] = jws.split(".");
  if (!encodedHeader || !encodedPayload || !encodedSignature) {
    throw new Error("invalid compact JWS");
  }
  return {
    protected: JSON.parse(new TextDecoder().decode(fromB64url(encodedHeader))),
    payload: JSON.parse(new TextDecoder().decode(fromB64url(encodedPayload))),
    signature: encodedSignature,
  };
}

export function toW3cVerifiableCredential(
  attestation: AuthiChainAttestationV01
): Record<string, unknown> {
  return {
    "@context": [
      "https://www.w3.org/ns/credentials/v2",
      "https://w3id.org/security/suites/jws-2020/v1",
    ],
    id: `urn:uuid:${attestation.attestation_id}`,
    type: ["VerifiableCredential", "AuthiChainAttestation"],
    issuer: {
      id: attestation.issuer.id,
      name: attestation.issuer.name,
    },
    issuanceDate: attestation.issued_at,
    expirationDate: attestation.expires_at,
    credentialSubject: {
      id: attestation.subject.object_id,
      ...attestation.subject,
    },
    // The AuthiChain evidence and decision status are included as specific claims
    credentialStatus: {
      type: "StatusList2021Entry",
      statusPurpose: attestation.status,
    },
    metadata: {
      decision: attestation.decision,
      evidence: attestation.evidence,
      version: attestation.version,
    },
  };
}

export { resolveVerificationDecision } from "./verification-decision";
export type {
  IssuerCheckState,
  VerificationDecision,
  VerificationDecisionInput,
  VerificationDecisionResult,
} from "./verification-decision";
export {
  isVerificationDecisionResponse,
  projectVerificationDecision,
} from "./verification-decision-response";
export type { VerificationDecisionResponse } from "./verification-decision-response";
export {
  DEFAULT_CANONICAL_VERIFY_URL,
  resolveCanonicalVerifyUrl,
  verifyWithCanonicalWorker,
  type CanonicalVerificationResponse,
} from "./canonical-worker-client";
export {
  CANONICAL_VERIFY_PATH,
  REGISTRY_DECISION_CONTRACT,
  registryLookupDecision,
  type RegistryDecision,
  type RegistryRecord,
} from "./registry-decision";


// Trust Envelope v1 is additive; existing attestation v0.1 exports remain stable.
export * from "./trust-envelope-v1";
