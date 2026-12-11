import { CompactSign, compactVerify, decodeProtectedHeader } from "jose";
import type { TrustedReferenceVerifierKey } from "./reference-receipt";

export const REFERENCE_DISCLOSURE_RESPONSE_TYP =
  "AC-REFERENCE-DISCLOSURE-RESPONSE+JWS";
export const REFERENCE_DISCLOSURE_RESPONSE_SCHEMA =
  "https://authichain.com/schemas/reference-validation-response/v1";

export const REFERENCE_DISCLOSURE_CLAIMS = [
  "receipt-status",
  "verifier-independence",
  "validated-count",
  "reference-basis",
  "validation-method",
  "evidence-commitment-match",
] as const;

export type ReferenceDisclosureClaim =
  (typeof REFERENCE_DISCLOSURE_CLAIMS)[number];
export type ReferenceDisclosurePurpose =
  | "procurement-reference-check"
  | "commercial-due-diligence"
  | "professional-reference-check";

export interface ReferenceDisclosureChallengeV1 {
  version: "1.0";
  type: "AuthiChainReferenceDisclosureChallenge";
  receipt_id: string;
  recipient_id: string;
  purpose: ReferenceDisclosurePurpose;
  nonce: string;
  requested_claims: ReferenceDisclosureClaim[];
  issued_at: string;
  expires_at: string;
}

export interface ReferenceDisclosureResponseV1 {
  schema: typeof REFERENCE_DISCLOSURE_RESPONSE_SCHEMA;
  version: "1.0";
  type: "AuthiChainReferenceDisclosureResponse";
  receipt_id: string;
  recipient_id: string;
  nonce: string;
  issuer: { id: string; key_id: string };
  issued_at: string;
  expires_at: string;
  disclosures: Partial<
    Record<
      ReferenceDisclosureClaim,
      "active" | "revoked" | "unknown" | "confirmed" | 3 |
        "client" | "professional" | "observer" | "mixed" |
        "three-person-independent-review-v1" | boolean
    >
  >;
  identity_disclosed: false;
}

export interface ReferenceDisclosureVerificationResult {
  valid: boolean;
  reasons: string[];
  response?: ReferenceDisclosureResponseV1;
}

const MAX_CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;
const MAX_RESPONSE_LIFETIME_MS = 5 * 60 * 1000;
const PURPOSES: readonly ReferenceDisclosurePurpose[] = [
  "procurement-reference-check",
  "commercial-due-diligence",
  "professional-reference-check",
];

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

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(https:\/\/|did:|urn:)[^\s]+$/.test(value)
  );
}

function validTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function validNonce(value: unknown): value is string {
  // 32 random bytes encoded as unpadded base64url.
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function validateReferenceDisclosureChallenge(
  input: unknown
): ReferenceDisclosureChallengeV1 {
  if (!isRecord(input)) throw new Error("challenge.must_be_object");
  exactKeys(
    input,
    [
      "version",
      "type",
      "receipt_id",
      "recipient_id",
      "purpose",
      "nonce",
      "requested_claims",
      "issued_at",
      "expires_at",
    ],
    "challenge"
  );
  if (input.version !== "1.0") throw new Error("challenge.version_unsupported");
  if (input.type !== "AuthiChainReferenceDisclosureChallenge") {
    throw new Error("challenge.type_invalid");
  }
  if (
    typeof input.receipt_id !== "string" ||
    !/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.receipt_id
    )
  ) {
    throw new Error("challenge.receipt_id_invalid");
  }
  if (!validIdentifier(input.recipient_id)) {
    throw new Error("challenge.recipient_id_invalid");
  }
  if (!PURPOSES.includes(input.purpose as ReferenceDisclosurePurpose)) {
    throw new Error("challenge.purpose_invalid");
  }
  if (!validNonce(input.nonce)) {
    throw new Error("challenge.nonce_must_be_256_bit");
  }
  if (
    !Array.isArray(input.requested_claims) ||
    input.requested_claims.length === 0 ||
    input.requested_claims.length > REFERENCE_DISCLOSURE_CLAIMS.length ||
    input.requested_claims.some(
      claim =>
        typeof claim !== "string" ||
        !REFERENCE_DISCLOSURE_CLAIMS.includes(
          claim as ReferenceDisclosureClaim
        )
    ) ||
    new Set(input.requested_claims).size !== input.requested_claims.length
  ) {
    throw new Error("challenge.requested_claims_invalid");
  }
  if (!validTimestamp(input.issued_at) || !validTimestamp(input.expires_at)) {
    throw new Error("challenge.timestamps_invalid");
  }
  const issuedAt = Date.parse(input.issued_at);
  const expiresAt = Date.parse(input.expires_at);
  if (
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > MAX_CHALLENGE_LIFETIME_MS
  ) {
    throw new Error("challenge.lifetime_must_be_at_most_five_minutes");
  }
  return input as unknown as ReferenceDisclosureChallengeV1;
}

function validateDisclosureValue(
  claim: ReferenceDisclosureClaim,
  value: unknown
): boolean {
  switch (claim) {
    case "receipt-status":
      return ["active", "revoked", "unknown"].includes(String(value));
    case "verifier-independence":
      return value === "confirmed";
    case "validated-count":
      return value === 3;
    case "reference-basis":
      return ["client", "professional", "observer", "mixed"].includes(String(value));
    case "validation-method":
      return value === "three-person-independent-review-v1";
    case "evidence-commitment-match":
      return typeof value === "boolean";
  }
}

export function validateReferenceDisclosureResponse(
  input: unknown,
  challengeInput: unknown
): ReferenceDisclosureResponseV1 {
  const challenge = validateReferenceDisclosureChallenge(challengeInput);
  if (!isRecord(input)) throw new Error("response.must_be_object");
  exactKeys(
    input,
    [
      "schema",
      "version",
      "type",
      "receipt_id",
      "recipient_id",
      "nonce",
      "issuer",
      "issued_at",
      "expires_at",
      "disclosures",
      "identity_disclosed",
    ],
    "response"
  );
  if (input.schema !== REFERENCE_DISCLOSURE_RESPONSE_SCHEMA) {
    throw new Error("response.schema_unsupported");
  }
  if (
    input.version !== "1.0" ||
    input.type !== "AuthiChainReferenceDisclosureResponse"
  ) {
    throw new Error("response.version_or_type_invalid");
  }
  if (
    input.receipt_id !== challenge.receipt_id ||
    input.recipient_id !== challenge.recipient_id ||
    input.nonce !== challenge.nonce
  ) {
    throw new Error("response.challenge_binding_mismatch");
  }
  if (!isRecord(input.issuer)) throw new Error("response.issuer_invalid");
  exactKeys(input.issuer, ["id", "key_id"], "response.issuer");
  if (
    !validIdentifier(input.issuer.id) ||
    typeof input.issuer.key_id !== "string" ||
    !input.issuer.key_id
  ) {
    throw new Error("response.issuer_fields_invalid");
  }
  if (!validTimestamp(input.issued_at) || !validTimestamp(input.expires_at)) {
    throw new Error("response.timestamps_invalid");
  }
  if (!isRecord(input.disclosures)) {
    throw new Error("response.disclosures_invalid");
  }
  const requested = new Set(challenge.requested_claims);
  for (const key of Object.keys(input.disclosures)) {
    if (!requested.has(key as ReferenceDisclosureClaim)) {
      throw new Error("response.unrequested_disclosure:" + key);
    }
  }
  const disclosures = input.disclosures as Record<string, unknown>;
  for (const claim of challenge.requested_claims) {
    if (
      !Object.prototype.hasOwnProperty.call(disclosures, claim) ||
      !validateDisclosureValue(claim, disclosures[claim])
    ) {
      throw new Error("response.requested_disclosure_missing_or_invalid:" + claim);
    }
  }
  if (input.identity_disclosed !== false) {
    throw new Error("response.identity_must_not_be_disclosed");
  }

  const issuedAt = Date.parse(input.issued_at);
  const expiresAt = Date.parse(input.expires_at);
  if (
    issuedAt < Date.parse(challenge.issued_at) ||
    issuedAt > Date.parse(challenge.expires_at) ||
    expiresAt <= issuedAt ||
    expiresAt > Date.parse(challenge.expires_at) ||
    expiresAt - issuedAt > MAX_RESPONSE_LIFETIME_MS
  ) {
    throw new Error("response.outside_challenge_time_window");
  }
  return input as unknown as ReferenceDisclosureResponseV1;
}

/** Only the confidential verifier signs a disclosure response. */
export async function signReferenceDisclosureResponse(
  response: ReferenceDisclosureResponseV1,
  challenge: ReferenceDisclosureChallengeV1,
  verifierPrivateKey: unknown
): Promise<string> {
  const valid = validateReferenceDisclosureResponse(response, challenge);
  return new CompactSign(new TextEncoder().encode(JSON.stringify(valid)))
    .setProtectedHeader({
      alg: "EdDSA",
      kid: valid.issuer.key_id,
      typ: REFERENCE_DISCLOSURE_RESPONSE_TYP,
    })
    .sign(verifierPrivateKey as never);
}

/**
 * Verify a recipient-bound disclosure. The endpoint must also authenticate
 * the recipient and atomically consume the nonce; this function verifies the
 * signed response but cannot enforce server-side replay storage.
 */
export async function verifyReferenceDisclosureResponse(
  compactJws: string,
  challengeInput: unknown,
  trustedVerifierKeys: readonly TrustedReferenceVerifierKey[],
  now = Date.now()
): Promise<ReferenceDisclosureVerificationResult> {
  let challenge: ReferenceDisclosureChallengeV1;
  try {
    challenge = validateReferenceDisclosureChallenge(challengeInput);
  } catch (error) {
    return {
      valid: false,
      reasons: [error instanceof Error ? error.message : "challenge_invalid"],
    };
  }
  if (Date.parse(challenge.expires_at) <= now) {
    return { valid: false, reasons: ["challenge_expired"] };
  }

  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(compactJws);
  } catch {
    return { valid: false, reasons: ["response_protected_header_invalid"] };
  }
  if (
    header.alg !== "EdDSA" ||
    header.typ !== REFERENCE_DISCLOSURE_RESPONSE_TYP ||
    typeof header.kid !== "string"
  ) {
    return { valid: false, reasons: ["response_protected_header_not_allowed"] };
  }
  const matches = trustedVerifierKeys.filter(key => key.key_id === header.kid);
  if (matches.length !== 1) {
    return {
      valid: false,
      reasons: [
        matches.length === 0
          ? "verifier_key_not_registered"
          : "verifier_key_id_ambiguous",
      ],
    };
  }
  const trusted = matches[0];
  if (
    trusted.status !== "trusted" ||
    trusted.independent !== true ||
    !trusted.permitted_purposes.includes("reference-disclosure-response")
  ) {
    return { valid: false, reasons: ["verifier_not_trusted_for_disclosure"] };
  }

  let payload: Uint8Array;
  try {
    const verified = await compactVerify(compactJws, trusted.public_key as never, {
      algorithms: ["EdDSA"],
    });
    if (
      verified.protectedHeader.alg !== "EdDSA" ||
      verified.protectedHeader.typ !== REFERENCE_DISCLOSURE_RESPONSE_TYP ||
      verified.protectedHeader.kid !== trusted.key_id
    ) {
      return { valid: false, reasons: ["response_protected_header_mismatch"] };
    }
    payload = verified.payload;
  } catch {
    return { valid: false, reasons: ["response_signature_invalid"] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return { valid: false, reasons: ["response_payload_invalid"] };
  }
  let response: ReferenceDisclosureResponseV1;
  try {
    response = validateReferenceDisclosureResponse(parsed, challenge);
  } catch (error) {
    return {
      valid: false,
      reasons: [error instanceof Error ? error.message : "response_schema_invalid"],
    };
  }
  if (
    response.issuer.id !== trusted.issuer_id ||
    response.issuer.key_id !== trusted.key_id
  ) {
    return { valid: false, reasons: ["response_issuer_not_trusted"] };
  }
  if (Date.parse(response.issued_at) > now + 60_000) {
    return { valid: false, reasons: ["response_issued_in_future"] };
  }
  if (Date.parse(response.expires_at) <= now) {
    return { valid: false, reasons: ["response_expired"] };
  }
  return { valid: true, reasons: [], response };
}
