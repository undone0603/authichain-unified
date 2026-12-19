export const AUTHORITY_POLICY_ID = "AC-AUTHORITY-001" as const;
export const AUTHORITY_SCHEMA_VERSION = "1.0.0" as const;

export const AUTHORITY_STATUSES = [
  "CLAIMED",
  "DOCUMENTED",
  "AUTHENTICATED",
  "INDEPENDENTLY_CORROBORATED",
  "ACTIVE",
  "DISPUTED",
  "EXPIRED",
  "REVOKED",
  "HOLD",
] as const;

export type AuthorityStatus = (typeof AUTHORITY_STATUSES)[number];
export const REVIEWER_ROLES = [
  "instrument-authentication",
  "independent-review",
  "authority-activation",
] as const;
export type AuthorityReviewerRole = (typeof REVIEWER_ROLES)[number];

export interface AuthorityInstrument {
  uri: string;
  sha256: string;
}

export interface AuthorityScope {
  actions: string[];
  subjects: string[];
  purposes: string[];
}

export interface AuthorityReviewerTrust {
  reviewerId: string;
  keyId: string;
  publicKeyBase64Url: string;
  roles: AuthorityReviewerRole[];
  status: "trusted" | "suspended" | "revoked";
  validFrom: string;
  validUntil?: string;
}

export interface ReviewerSignature {
  reviewerId: string;
  keyId: string;
  signedAt: string;
  signatureBase64Url: string;
}

export interface InstrumentAuthentication extends ReviewerSignature {
  evidenceDigest: string;
}

export interface IndependentAuthorityReview extends ReviewerSignature {
  evidenceDigest: string;
  disposition: "corroborated" | "disputed";
  sourceStatus: "clear" | "revoked" | "unknown";
  sourceStatusCheckedAt: string;
  sourceStatusUri: string;
}

export interface AuthorityActivationDecision extends ReviewerSignature {
  evidenceDigest: string;
  independentReviewerId: string;
  independentReviewSignedAt: string;
  decision: "activate";
}

export interface AuthorityClaim {
  schemaVersion: typeof AUTHORITY_SCHEMA_VERSION;
  claimId: string;
  principalId: string;
  holderId: string;
  submittedBy: string;
  establishingInstrument?: AuthorityInstrument;
  holderAuthorizationInstrument?: AuthorityInstrument;
  jurisdiction?: string;
  scope?: AuthorityScope;
  effectiveAt?: string;
  expiresAt?: string;
  evidenceDigest?: string;
  instrumentAuthentication?: InstrumentAuthentication;
  independentReview?: IndependentAuthorityReview;
  activationDecision?: AuthorityActivationDecision;
}

export interface AuthorityEvaluation {
  policyId: typeof AUTHORITY_POLICY_ID;
  claimId: string;
  status: AuthorityStatus;
  evaluatedAt: string;
  evidenceDigest?: string;
  reasonCodes: string[];
  verifiedReviewers: string[];
}

const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$/;
const MAX_STATUS_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is string {
  return typeof value === "string" && ID_RE.test(value);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isHttps(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isInstrument(value: unknown): value is AuthorityInstrument {
  return isRecord(value) && isHttps(value.uri) &&
    typeof value.sha256 === "string" && SHA256_RE.test(value.sha256);
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
}

function signingBytes(value: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(sorted(value)));
}

export function authoritySigningBytes(payload: Record<string, unknown>): Uint8Array {\n  return signingBytes(payload);\n}\n\nfunction decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - value.length % 4) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  } catch {
    return null;
  }
}

function reviewerKey(
  trust: readonly AuthorityReviewerTrust[],
  reviewerId: string,
  keyId: string,
  role: AuthorityReviewerRole,
  at: string,
): AuthorityReviewerTrust | null {
  const entry = trust.find(row => row.reviewerId === reviewerId && row.keyId === keyId);
  if (!entry || entry.status !== "trusted" || !entry.roles.includes(role)) return null;
  const from = Date.parse(entry.validFrom);
  const until = entry.validUntil ? Date.parse(entry.validUntil) : Infinity;
  const when = Date.parse(at);
  if (!Number.isFinite(from) || !Number.isFinite(when) || when < from || when >= until) return null;
  return entry;
}

async function verifyReviewerSignature(
  entry: AuthorityReviewerTrust,
  signature: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const rawKey = decodeBase64Url(entry.publicKeyBase64Url);
  const rawSignature = decodeBase64Url(signature);
  if (!rawKey || rawKey.length !== 32 || !rawSignature || rawSignature.length !== 64) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      rawKey,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      rawSignature,
      signingBytes(payload),
    );
  } catch {
    return false;
  }
}

/** Canonical signing payload for the instrument-authentication reviewer. */
export function instrumentAuthenticationPayload(
  claim: AuthorityClaim,
  decision: Pick<InstrumentAuthentication, "reviewerId" | "keyId" | "signedAt" | "evidenceDigest">,
): Record<string, unknown> {
  return {
    type: "authichain.authority.instrument-authentication.v1",
    policyId: AUTHORITY_POLICY_ID,
    claimId: claim.claimId,
    principalId: claim.principalId,
    holderId: claim.holderId,
    submittedBy: claim.submittedBy,
    establishingInstrument: claim.establishingInstrument,
    holderAuthorizationInstrument: claim.holderAuthorizationInstrument,
    jurisdiction: claim.jurisdiction,
    scope: claim.scope,
    effectiveAt: claim.effectiveAt,
    expiresAt: claim.expiresAt ?? null,
    evidenceDigest: decision.evidenceDigest,
    reviewerId: decision.reviewerId,
    keyId: decision.keyId,
    signedAt: decision.signedAt,
  };
}

/** Canonical signing payload for the independent corroboration reviewer. */
export function independentReviewPayload(
  claim: AuthorityClaim,
  decision: Pick<IndependentAuthorityReview,
    "reviewerId" | "keyId" | "signedAt" | "evidenceDigest" |
    "disposition" | "sourceStatus" | "sourceStatusCheckedAt" | "sourceStatusUri">,
): Record<string, unknown> {
  return {
    type: "authichain.authority.independent-review.v1",
    policyId: AUTHORITY_POLICY_ID,
    claimId: claim.claimId,
    principalId: claim.principalId,
    holderId: claim.holderId,
    submittedBy: claim.submittedBy,
    evidenceDigest: decision.evidenceDigest,
    disposition: decision.disposition,
    sourceStatus: decision.sourceStatus,
    sourceStatusCheckedAt: decision.sourceStatusCheckedAt,
    sourceStatusUri: decision.sourceStatusUri,
    reviewerId: decision.reviewerId,
    keyId: decision.keyId,
    signedAt: decision.signedAt,
  };
}

/** Canonical signing payload for the separate, explicit activation reviewer. */
export function authorityActivationPayload(
  claim: AuthorityClaim,
  decision: Pick<AuthorityActivationDecision,
    "reviewerId" | "keyId" | "signedAt" | "evidenceDigest" |
    "independentReviewerId" | "independentReviewSignedAt" | "decision">,
): Record<string, unknown> {
  return {
    type: "authichain.authority.activation.v1",
    policyId: AUTHORITY_POLICY_ID,
    claimId: claim.claimId,
    principalId: claim.principalId,
    holderId: claim.holderId,
    submittedBy: claim.submittedBy,
    evidenceDigest: decision.evidenceDigest,
    independentReviewerId: decision.independentReviewerId,
    independentReviewSignedAt: decision.independentReviewSignedAt,
    decision: decision.decision,
    reviewerId: decision.reviewerId,
    keyId: decision.keyId,
    signedAt: decision.signedAt,
  };
}

/**
 * Parse the reviewer trust store from operator-controlled configuration.
 * The caller must never take this value from the authority-claim request.
 */
export function parseAuthorityReviewerTrustStore(raw: string | undefined): AuthorityReviewerTrust[] {
  if (!raw || raw.length > 32768) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed) || parsed.length > 100) return [];
  const seen = new Set<string>();
  const rows: AuthorityReviewerTrust[] = [];
  for (const value of parsed) {
    if (!isRecord(value)) return [];
    const { reviewerId, keyId, publicKeyBase64Url, roles, status, validFrom, validUntil } = value;
    if (!isId(reviewerId) || !isId(keyId) ||
        typeof publicKeyBase64Url !== "string" ||
        !decodeBase64Url(publicKeyBase64Url) ||
        !Array.isArray(roles) ||
        roles.length === 0 ||
        !roles.every(role => (REVIEWER_ROLES as readonly unknown[]).includes(role)) ||
        !["trusted", "suspended", "revoked"].includes(String(status)) ||
        !isIsoDate(validFrom) ||
        (validUntil !== undefined && !isIsoDate(validUntil))) return [];
    const unique = reviewerId + "\u0000" + keyId;
    if (seen.has(unique)) return [];
    seen.add(unique);
    rows.push({
      reviewerId,
      keyId,
      publicKeyBase64Url,
      roles: [...new Set(roles as AuthorityReviewerRole[])],
      status: status as AuthorityReviewerTrust["status"],
      validFrom,
      ...(typeof validUntil === "string" ? { validUntil } : {}),
    });
  }
  return rows;
}

function result(
  claim: AuthorityClaim,
  status: AuthorityStatus,
  evaluatedAt: string,
  reasonCodes: string[],
  verifiedReviewers: string[] = [],
): AuthorityEvaluation {
  return {
    policyId: AUTHORITY_POLICY_ID,
    claimId: isId(claim.claimId) ? claim.claimId : "invalid-claim",
    status,
    evaluatedAt,
    ...(typeof claim.evidenceDigest === "string" ? { evidenceDigest: claim.evidenceDigest } : {}),
    reasonCodes,
    verifiedReviewers,
  };
}

/**
 * Deterministic, read-only evaluation. ACTIVE is possible only after three
 * distinct trusted reviewer roles sign matching evidence; no caller boolean
 * or missing record can create ACTIVE. This function never writes or grants.
 */
export async function evaluateAuthorityClaim(
  input: unknown,
  trust: readonly AuthorityReviewerTrust[],
  now: Date = new Date(),
): Promise<AuthorityEvaluation> {
  const claim = isRecord(input) ? input as unknown as AuthorityClaim : ({} as AuthorityClaim);
  const evaluatedAt = now.toISOString();
  const verified: string[] = [];
  const hold = (reason: string) => result(claim, "HOLD", evaluatedAt, [reason], verified);

  if (claim.schemaVersion !== AUTHORITY_SCHEMA_VERSION ||
      !isId(claim.claimId) || !isId(claim.principalId) ||
      !isId(claim.holderId) || !isId(claim.submittedBy) ||
      claim.principalId === claim.holderId ||
      claim.submittedBy === claim.principalId ||
      claim.submittedBy === claim.holderId) return hold("claim_identity_or_schema_invalid");

  if (!claim.establishingInstrument && !claim.holderAuthorizationInstrument) {
    return result(claim, "CLAIMED", evaluatedAt, ["source_instruments_not_supplied"]);
  }
  if (!isInstrument(claim.establishingInstrument) ||
      !isInstrument(claim.holderAuthorizationInstrument) ||
      !isId(claim.jurisdiction) ||
      !isRecord(claim.scope) ||
      !Array.isArray(claim.scope.actions) || claim.scope.actions.length === 0 ||
      !claim.scope.actions.every(isId) ||
      !Array.isArray(claim.scope.subjects) || claim.scope.subjects.length === 0 ||
      !claim.scope.subjects.every(isId) ||
      !Array.isArray(claim.scope.purposes) || claim.scope.purposes.length === 0 ||
      !claim.scope.purposes.every(isId) ||
      !isIsoDate(claim.effectiveAt) ||
      (claim.expiresAt !== undefined && !isIsoDate(claim.expiresAt)) ||
      typeof claim.evidenceDigest !== "string" || !SHA256_RE.test(claim.evidenceDigest)) {
    return hold("authority_instrument_scope_or_digest_incomplete");
  }

  if (Date.parse(claim.effectiveAt!) > now.getTime()) return hold("authority_not_yet_effective");
  if (claim.expiresAt && Date.parse(claim.expiresAt) <= now.getTime()) {
    return result(claim, "EXPIRED", evaluatedAt, ["authority_expired"]);
  }

  if (!claim.instrumentAuthentication) {
    return result(claim, "DOCUMENTED", evaluatedAt, ["instrument_authentication_missing"]);
  }
  const auth = claim.instrumentAuthentication;
  if (!isId(auth.reviewerId) || !isId(auth.keyId) || !isIsoDate(auth.signedAt) ||
      auth.evidenceDigest !== claim.evidenceDigest ||
      !isId(auth.signatureBase64Url) ||
      [claim.principalId, claim.holderId, claim.submittedBy].includes(auth.reviewerId)) {
    return hold("instrument_authentication_record_invalid");
  }
  const authKey = reviewerKey(trust, auth.reviewerId, auth.keyId, "instrument-authentication", auth.signedAt);
  if (!authKey || !await verifyReviewerSignature(
    authKey, auth.signatureBase64Url, instrumentAuthenticationPayload(claim, auth),
  )) return hold("instrument_authentication_signature_or_trust_invalid");
  verified.push(auth.reviewerId);

  if (!claim.independentReview) {
    return result(claim, "AUTHENTICATED", evaluatedAt, ["independent_review_missing"], verified);
  }
  const review = claim.independentReview;
  if (!isId(review.reviewerId) || !isId(review.keyId) || !isIsoDate(review.signedAt) ||
      review.evidenceDigest !== claim.evidenceDigest ||
      !["corroborated", "disputed"].includes(review.disposition) ||
      !["clear", "revoked", "unknown"].includes(review.sourceStatus) ||
      !isIsoDate(review.sourceStatusCheckedAt) ||
      !isHttps(review.sourceStatusUri) ||
      !isId(review.signatureBase64Url) ||
      [claim.principalId, claim.holderId, claim.submittedBy, auth.reviewerId].includes(review.reviewerId)) {
    return hold("independent_review_record_invalid");
  }
  const reviewKey = reviewerKey(trust, review.reviewerId, review.keyId, "independent-review", review.signedAt);
  if (!reviewKey || !await verifyReviewerSignature(
    reviewKey, review.signatureBase64Url, independentReviewPayload(claim, review),
  )) return hold("independent_review_signature_or_trust_invalid");
  verified.push(review.reviewerId);

  if (review.sourceStatus === "revoked") {
    return result(claim, "REVOKED", evaluatedAt, ["authoritative_source_reports_revocation"], verified);
  }
  if (review.sourceStatus === "unknown") return hold("authoritative_source_status_unknown");
  const checkedAt = Date.parse(review.sourceStatusCheckedAt);
  if (checkedAt > now.getTime() || now.getTime() - checkedAt > MAX_STATUS_AGE_MS) {
    return hold("authoritative_source_status_stale_or_future");
  }
  if (review.disposition === "disputed") {
    return result(claim, "DISPUTED", evaluatedAt, ["independent_reviewer_disputed_claim"], verified);
  }

  if (!claim.activationDecision) {
    return result(claim, "INDEPENDENTLY_CORROBORATED", evaluatedAt, ["separate_activation_not_supplied"], verified);
  }
  const activation = claim.activationDecision;
  if (!isId(activation.reviewerId) || !isId(activation.keyId) ||
      !isIsoDate(activation.signedAt) || activation.evidenceDigest !== claim.evidenceDigest ||
      activation.independentReviewerId !== review.reviewerId ||
      activation.independentReviewSignedAt !== review.signedAt ||
      activation.decision !== "activate" || !isId(activation.signatureBase64Url) ||
      [claim.principalId, claim.holderId, claim.submittedBy, auth.reviewerId, review.reviewerId]
        .includes(activation.reviewerId)) {
    return hold("separate_activation_decision_invalid");
  }
  const activationKey = reviewerKey(
    trust, activation.reviewerId, activation.keyId, "authority-activation", activation.signedAt,
  );
  if (!activationKey || !await verifyReviewerSignature(
    activationKey, activation.signatureBase64Url, authorityActivationPayload(claim, activation),
  )) return hold("activation_signature_or_trust_invalid");
  verified.push(activation.reviewerId);
  return result(claim, "ACTIVE", evaluatedAt, ["three_distinct_trusted_reviews_verified"], verified);
}
