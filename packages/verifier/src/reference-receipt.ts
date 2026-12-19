import { CompactSign, compactVerify, decodeProtectedHeader } from "jose";

export const AUTHICHAIN_REFERENCE_RECEIPT_VERSION = "1.0" as const;
export const AUTHICHAIN_REFERENCE_RECEIPT_TYP = "AC-REFERENCE-VALIDATION+JWS";
export const AUTHICHAIN_REFERENCE_RECEIPT_SCHEMA =
  "https://authichain.com/schemas/reference-validation-receipt/v1";

export const REFERENCE_VALIDATION_CHECKS = [
  "identity-resolved",
  "distinct-person-confirmed",
  "separate-independent-submissions-confirmed",
  "investigator-findings-affidavit-notarized",
  "first-hand-knowledge-confirmed",
  "relationship-basis-confirmed",
  "consent-confirmed",
  "supporting-evidence-reviewed",
] as const;

export const REFERENCE_RECEIPT_LIMITATIONS = [
  "does-not-prove-underlying-claim-truth",
  "does-not-certify-performance",
  "does-not-establish-procurement-eligibility",
] as const;

export type ReferenceBasis = "client" | "professional" | "observer" | "mixed";

export interface ReferenceValidationReceiptV1 {
  schema: typeof AUTHICHAIN_REFERENCE_RECEIPT_SCHEMA;
  version: typeof AUTHICHAIN_REFERENCE_RECEIPT_VERSION;
  type: "AuthiChainReferenceValidationReceipt";
  receipt_id: string;
  issuer: { id: string; key_id: string };
  issued_at: string;
  expires_at: string;
  time_assurance: "issuer-signed-time-only";
  claim: {
    type: "three-independent-human-attestations";
    required_count: 3;
    validated_count: 3;
    reference_basis: ReferenceBasis;
    distinctness: "three-distinct-natural-persons-confirmed";
    checks: typeof REFERENCE_VALIDATION_CHECKS;
  };
  evidence_commitment: {
    algorithm: "SHA-256";
    scheme: "sha256-secret-salt-v1";
    digest: `sha256:${string}`;
    salt_bytes: 32;
  };
  confidential_verifier: {
    verifier_id: string;
    access_mode: "authenticated-recipient-request";
    public_disclosure: "aggregate-only";
    disclosure_policy: "minimum-necessary";
    identity_release_policy: "per-attestor-consent-or-compelled-process";
  };
  limitations: typeof REFERENCE_RECEIPT_LIMITATIONS;
}

export interface TrustedReferenceVerifierKey {
  issuer_id: string;
  key_id: string;
  public_key: unknown;
  status: "trusted" | "suspended" | "retired";
  independent: boolean;
  permitted_purposes: string[];
}

export type ReferenceReceiptCurrentStatus = "active" | "revoked" | "unknown";

export interface VerifyReferenceReceiptOptions {
  now?: number;
  current_status?: ReferenceReceiptCurrentStatus;
}

export interface ReferenceReceiptVerificationResult {
  valid: boolean;
  decision: "verified" | "revoked" | "expired" | "indeterminate";
  reasons: string[];
  receipt?: ReferenceValidationReceiptV1;
  verifier_independence: "confirmed" | "not_confirmed";
  lifecycle: ReferenceReceiptCurrentStatus;
}

const MAX_RECEIPT_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function exactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
  path: string
): void {
  const allowed = new Set(expected);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(path + ".unexpected_field:" + key);
  }
  for (const key of expected) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw new Error(path + ".missing_field:" + key);
    }
  }
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isIdentifier(value: unknown): value is string {
  return nonEmptyString(value) && /^(https:\/\/|did:|urn:)[^\s]+$/.test(value);
}

function isIsoUtc(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function validateStringArray(
  value: unknown,
  expected: readonly string[],
  path: string
): void {
  if (
    !Array.isArray(value) ||
    value.length !== expected.length ||
    value.some(item => typeof item !== "string") ||
    new Set(value).size !== expected.length ||
    expected.some(item => !value.includes(item))
  ) {
    throw new Error(path + ".must_match_required_values");
  }
}

/**
 * Strict allow-list validation. Unknown properties are rejected so callers
 * cannot add names, emails, phone numbers, or per-attestor metadata publicly.
 */
export function validateReferenceReceiptPayload(
  input: unknown
): ReferenceValidationReceiptV1 {
  if (!isRecord(input)) throw new Error("receipt.must_be_object");
  exactKeys(
    input,
    [
      "schema",
      "version",
      "type",
      "receipt_id",
      "issuer",
      "issued_at",
      "expires_at",
      "time_assurance",
      "claim",
      "evidence_commitment",
      "confidential_verifier",
      "limitations",
    ],
    "receipt"
  );

  if (input.schema !== AUTHICHAIN_REFERENCE_RECEIPT_SCHEMA) {
    throw new Error("receipt.schema_unsupported");
  }
  if (input.version !== AUTHICHAIN_REFERENCE_RECEIPT_VERSION) {
    throw new Error("receipt.version_unsupported");
  }
  if (input.type !== "AuthiChainReferenceValidationReceipt") {
    throw new Error("receipt.type_invalid");
  }
  if (
    typeof input.receipt_id !== "string" ||
    !/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.receipt_id
    )
  ) {
    throw new Error("receipt.receipt_id_must_be_uuid_urn");
  }

  if (!isRecord(input.issuer)) throw new Error("receipt.issuer_invalid");
  exactKeys(input.issuer, ["id", "key_id"], "receipt.issuer");
  if (!isIdentifier(input.issuer.id)) throw new Error("receipt.issuer.id_invalid");
  if (!nonEmptyString(input.issuer.key_id)) {
    throw new Error("receipt.issuer.key_id_required");
  }

  if (!isIsoUtc(input.issued_at) || !isIsoUtc(input.expires_at)) {
    throw new Error("receipt.timestamps_must_be_iso_utc");
  }
  const issuedAt = Date.parse(input.issued_at);
  const expiresAt = Date.parse(input.expires_at);
  if (expiresAt <= issuedAt) {
    throw new Error("receipt.expires_at_must_follow_issued_at");
  }
  if (expiresAt - issuedAt > MAX_RECEIPT_LIFETIME_MS) {
    throw new Error("receipt.lifetime_exceeds_180_days");
  }
  if (input.time_assurance !== "issuer-signed-time-only") {
    throw new Error("receipt.time_assurance_invalid");
  }

  if (!isRecord(input.claim)) throw new Error("receipt.claim_invalid");
  exactKeys(
    input.claim,
    [
      "type",
      "required_count",
      "validated_count",
      "reference_basis",
      "distinctness",
      "checks",
    ],
    "receipt.claim"
  );
  if (input.claim.type !== "three-independent-human-attestations") {
    throw new Error("receipt.claim.type_invalid");
  }
  if (input.claim.required_count !== 3 || input.claim.validated_count !== 3) {
    throw new Error("receipt.requires_exactly_three_validated_attestations");
  }
  if (
    !["client", "professional", "observer", "mixed"].includes(
      String(input.claim.reference_basis)
    )
  ) {
    throw new Error("receipt.claim.reference_basis_invalid");
  }
  if (input.claim.distinctness !== "three-distinct-natural-persons-confirmed") {
    throw new Error("receipt.claim.distinctness_not_confirmed");
  }
  validateStringArray(input.claim.checks, REFERENCE_VALIDATION_CHECKS, "receipt.claim.checks");

  if (!isRecord(input.evidence_commitment)) {
    throw new Error("receipt.evidence_commitment_invalid");
  }
  exactKeys(
    input.evidence_commitment,
    ["algorithm", "scheme", "digest", "salt_bytes"],
    "receipt.evidence_commitment"
  );
  if (input.evidence_commitment.algorithm !== "SHA-256") {
    throw new Error("receipt.evidence_commitment.algorithm_invalid");
  }
  if (input.evidence_commitment.scheme !== "sha256-secret-salt-v1") {
    throw new Error("receipt.evidence_commitment.scheme_invalid");
  }
  if (
    typeof input.evidence_commitment.digest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(input.evidence_commitment.digest)
  ) {
    throw new Error("receipt.evidence_commitment.digest_invalid");
  }
  if (input.evidence_commitment.salt_bytes !== 32) {
    throw new Error("receipt.evidence_commitment.requires_256_bit_salt");
  }

  if (!isRecord(input.confidential_verifier)) {
    throw new Error("receipt.confidential_verifier_invalid");
  }
  exactKeys(
    input.confidential_verifier,
    [
      "verifier_id",
      "access_mode",
      "public_disclosure",
      "disclosure_policy",
      "identity_release_policy",
    ],
    "receipt.confidential_verifier"
  );
  if (
    input.confidential_verifier.verifier_id !== input.issuer.id ||
    input.confidential_verifier.access_mode !== "authenticated-recipient-request" ||
    input.confidential_verifier.public_disclosure !== "aggregate-only" ||
    input.confidential_verifier.disclosure_policy !== "minimum-necessary" ||
    input.confidential_verifier.identity_release_policy !==
      "per-attestor-consent-or-compelled-process"
  ) {
    throw new Error("receipt.confidential_verifier_policy_invalid");
  }

  validateStringArray(input.limitations, REFERENCE_RECEIPT_LIMITATIONS, "receipt.limitations");
  return input as unknown as ReferenceValidationReceiptV1;
}

function canonicalJson(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    const encoded = JSON.stringify(value);
    if (typeof encoded !== "string") throw new Error("canonical_json.invalid_scalar");
    return encoded;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("canonical_json.non_finite_number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error("canonical_json.circular_reference");
    seen.add(value);
    const result = "[" + value.map(item => canonicalJson(item, seen)).join(",") + "]";
    seen.delete(value);
    return result;
  }
  if (isRecord(value)) {
    if (seen.has(value)) throw new Error("canonical_json.circular_reference");
    seen.add(value);
    const entries = Object.keys(value)
      .sort()
      .map(key => {
        if (value[key] === undefined) throw new Error("canonical_json.undefined_value");
        return JSON.stringify(key) + ":" + canonicalJson(value[key], seen);
      });
    seen.delete(value);
    return "{" + entries.join(",") + "}";
  }
  throw new Error("canonical_json.unsupported_value");
}

/**
 * Create a salted commitment for the verifier's private evidence packet.
 * Keep the 32-byte salt and packet confidential. A digest commits to bytes;
 * it is not proof that the underlying statements are true.
 */
export async function createReferenceEvidenceCommitment(
  confidentialEvidencePacket: unknown,
  secretSalt: Uint8Array
): Promise<`sha256:${string}`> {
  if (!(secretSalt instanceof Uint8Array) || secretSalt.byteLength !== 32) {
    throw new Error("evidence_commitment.requires_32_byte_secret_salt");
  }
  const evidenceBytes = new TextEncoder().encode(canonicalJson(confidentialEvidencePacket));
  const input = new Uint8Array(secretSalt.byteLength + evidenceBytes.byteLength);
  input.set(secretSalt, 0);
  input.set(evidenceBytes, secretSalt.byteLength);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
  const hex = Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
  return "sha256:" + hex;
}

/**
 * The independent verifier signs with its own Ed25519 key. AuthiChain must not
 * invoke this helper on the verifier's behalf or present an AuthiChain key as
 * an independent verifier key.
 */
export async function signReferenceReceipt(
  payload: ReferenceValidationReceiptV1,
  verifierPrivateKey: unknown
): Promise<string> {
  const receipt = validateReferenceReceiptPayload(payload);
  return new CompactSign(new TextEncoder().encode(canonicalJson(receipt)))
    .setProtectedHeader({
      alg: "EdDSA",
      kid: receipt.issuer.key_id,
      typ: AUTHICHAIN_REFERENCE_RECEIPT_TYP,
    })
    .sign(verifierPrivateKey as never);
}

/**
 * Verify the external verifier's signature and caller-supplied current trust
 * and lifecycle. The caller must obtain current_status from the authoritative
 * status source. Token-provided URLs are never used to resolve signing keys.
 */
export async function verifyReferenceReceipt(
  compactJws: string,
  trustedVerifierKeys: readonly TrustedReferenceVerifierKey[],
  options: VerifyReferenceReceiptOptions = {}
): Promise<ReferenceReceiptVerificationResult> {
  const lifecycle = options.current_status ?? "unknown";
  const fail = (
    reason: string,
    decision: ReferenceReceiptVerificationResult["decision"] = "indeterminate",
    verifierIndependence: "confirmed" | "not_confirmed" = "not_confirmed"
  ): ReferenceReceiptVerificationResult => ({
    valid: false,
    decision,
    reasons: [reason],
    verifier_independence: verifierIndependence,
    lifecycle,
  });

  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(compactJws);
  } catch {
    return fail("protected_header_invalid");
  }
  if (
    header.alg !== "EdDSA" ||
    header.typ !== AUTHICHAIN_REFERENCE_RECEIPT_TYP ||
    typeof header.kid !== "string"
  ) {
    return fail("protected_header_not_allowed");
  }

  const matches = trustedVerifierKeys.filter(key => key.key_id === header.kid);
  if (matches.length === 0) return fail("verifier_key_not_registered");
  if (matches.length !== 1) return fail("verifier_key_id_ambiguous");
  const trusted = matches[0];
  if (trusted.status !== "trusted") return fail("verifier_not_currently_trusted");
  if (trusted.independent !== true) return fail("independent_verifier_not_confirmed");
  if (!trusted.permitted_purposes.includes("human-reference-validation")) {
    return fail("verifier_purpose_not_authorized");
  }

  let rawPayload: Uint8Array;
  try {
    const verified = await compactVerify(compactJws, trusted.public_key as never, {
      algorithms: ["EdDSA"],
    });
    if (
      verified.protectedHeader.alg !== "EdDSA" ||
      verified.protectedHeader.typ !== AUTHICHAIN_REFERENCE_RECEIPT_TYP ||
      verified.protectedHeader.kid !== trusted.key_id
    ) {
      return fail("protected_header_mismatch");
    }
    rawPayload = verified.payload;
  } catch {
    return fail("signature_invalid");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawPayload));
  } catch {
    return fail("receipt_payload_invalid");
  }

  let receipt: ReferenceValidationReceiptV1;
  try {
    receipt = validateReferenceReceiptPayload(parsed);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "receipt_schema_invalid");
  }

  if (
    receipt.issuer.id !== trusted.issuer_id ||
    receipt.issuer.key_id !== trusted.key_id ||
    receipt.confidential_verifier.verifier_id !== trusted.issuer_id
  ) {
    return fail("receipt_issuer_does_not_match_trusted_verifier");
  }

  const now = options.now ?? Date.now();
  const issuedAt = Date.parse(receipt.issued_at);
  const expiresAt = Date.parse(receipt.expires_at);
  if (issuedAt > now + MAX_FUTURE_CLOCK_SKEW_MS) {
    return fail("receipt_issued_in_future", "indeterminate", "confirmed");
  }
  if (expiresAt <= now) return fail("receipt_expired", "expired", "confirmed");
  if (lifecycle === "revoked") return fail("receipt_revoked", "revoked", "confirmed");
  if (lifecycle !== "active") {
    return fail("current_receipt_status_unavailable", "indeterminate", "confirmed");
  }

  return {
    valid: true,
    decision: "verified",
    reasons: [],
    receipt,
    verifier_independence: "confirmed",
    lifecycle,
  };
}
