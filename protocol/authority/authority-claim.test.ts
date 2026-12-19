import { beforeAll, describe, expect, it } from "vitest";
import {
  authorityActivationPayload,
  authoritySigningBytes,
  evaluateAuthorityClaim,
  independentReviewPayload,
  instrumentAuthenticationPayload,
  parseAuthorityReviewerTrustStore,
  type AuthorityClaim,
  type AuthorityReviewerTrust,
} from "./authority-claim";

const NOW = new Date("2026-12-19T12:00:00.000Z");
const DIGEST = "sha256:" + "a".repeat(64);

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

async function makeReviewer(reviewerId: string, role: AuthorityReviewerTrust["roles"][number]) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const trust: AuthorityReviewerTrust = {
    reviewerId,
    keyId: reviewerId + ":key-1",
    publicKeyBase64Url: b64url(publicRaw),
    roles: [role],
    status: "trusted",
    validFrom: "2026-01-01T00:00:00.000Z",
    validUntil: "2028-01-01T00:00:00.000Z",
  };
  return {
    trust,
    sign: async (payload: Record<string, unknown>) =>
      b64url(new Uint8Array(await crypto.subtle.sign(
        { name: "Ed25519" }, pair.privateKey, authoritySigningBytes(payload),
      ))),
  };
}

describe("AuthiChain authority claim evaluator", () => {
  let instrumentReviewer: Awaited<ReturnType<typeof makeReviewer>>;
  let independentReviewer: Awaited<ReturnType<typeof makeReviewer>>;
  let activationReviewer: Awaited<ReturnType<typeof makeReviewer>>;
  let trust: AuthorityReviewerTrust[];

  beforeAll(async () => {
    instrumentReviewer = await makeReviewer("reviewer:instrument", "instrument-authentication");
    independentReviewer = await makeReviewer("reviewer:independent", "independent-review");
    activationReviewer = await makeReviewer("reviewer:activation", "authority-activation");
    trust = [instrumentReviewer.trust, independentReviewer.trust, activationReviewer.trust];
  });

  async function completeClaim(): Promise<AuthorityClaim> {
    const claim: AuthorityClaim = {
      schemaVersion: "1.0.0",
      claimId: "urn:authichain:authority:fixture-1",
      principalId: "principal:michigan-sos",
      holderId: "organization:authichain",
      submittedBy: "operator:owner",
      establishingInstrument: {
        uri: "https://www.legislature.mi.gov/Laws/MCL?objectName=mcl-15-",
        sha256: "sha256:" + "1".repeat(64),
      },
      holderAuthorizationInstrument: {
        uri: "https://www.michigan.gov/sos",
        sha256: "sha256:" + "2".repeat(64),
      },
      jurisdiction: "US-MI",
      scope: {
        actions: ["read:authorized-records", "reconcile:supplied-evidence"],
        subjects: ["vehicle-record"],
        purposes: ["case-support"],
      },
      effectiveAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2027-12-31T23:59:59.000Z",
      evidenceDigest: DIGEST,
    };

    const authUnsigned = {
      reviewerId: instrumentReviewer.trust.reviewerId,
      keyId: instrumentReviewer.trust.keyId,
      signedAt: "2026-12-18T12:00:00.000Z",
      evidenceDigest: DIGEST,
    };
    claim.instrumentAuthentication = {
      ...authUnsigned,
      signatureBase64Url: await instrumentReviewer.sign(
        instrumentAuthenticationPayload(claim, authUnsigned),
      ),
    };

    const reviewUnsigned = {
      reviewerId: independentReviewer.trust.reviewerId,
      keyId: independentReviewer.trust.keyId,
      signedAt: "2026-12-19T10:00:00.000Z",
      evidenceDigest: DIGEST,
      disposition: "corroborated" as const,
      sourceStatus: "clear" as const,
      sourceStatusCheckedAt: "2026-12-19T09:00:00.000Z",
      sourceStatusUri: "https://www.michigan.gov/sos",
    };
    claim.independentReview = {
      ...reviewUnsigned,
      signatureBase64Url: await independentReviewer.sign(
        independentReviewPayload(claim, reviewUnsigned),
      ),
    };
    return claim;
  }

  it("does not infer authority from a claim without instruments", async () => {
    const response = await evaluateAuthorityClaim({
      schemaVersion: "1.0.0",
      claimId: "urn:test:claim",
      principalId: "principal:agency",
      holderId: "holder:vendor",
      submittedBy: "operator:one",
    }, trust, NOW);
    expect(response.status).toBe("CLAIMED");
  });

  it("classifies a documented instrument set before signed authentication", async () => {
    const claim = await completeClaim();
    delete claim.instrumentAuthentication;
    delete claim.independentReview;
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("DOCUMENTED");
  });

  it("requires trusted instrument authentication before independent review", async () => {
    const claim = await completeClaim();
    delete claim.instrumentAuthentication;
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("DOCUMENTED");
  });

  it("allows AUTHENTICATED but not ACTIVE after only instrument authentication", async () => {
    const claim = await completeClaim();
    delete claim.independentReview;
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("AUTHENTICATED");
  });

  it("independent corroboration never automatically becomes ACTIVE", async () => {
    const claim = await completeClaim();
    const response = await evaluateAuthorityClaim(claim, trust, NOW);
    expect(response.status).toBe("INDEPENDENTLY_CORROBORATED");
    expect(response.reasonCodes).toContain("separate_activation_not_supplied");
  });

  it("requires a third distinct, trusted, explicitly signing activation reviewer for ACTIVE", async () => {
    const claim = await completeClaim();
    const decision = {
      reviewerId: activationReviewer.trust.reviewerId,
      keyId: activationReviewer.trust.keyId,
      signedAt: "2026-12-19T11:00:00.000Z",
      evidenceDigest: DIGEST,
      independentReviewerId: claim.independentReview!.reviewerId,
      independentReviewSignedAt: claim.independentReview!.signedAt,
      decision: "activate" as const,
    };
    claim.activationDecision = {
      ...decision,
      signatureBase64Url: await activationReviewer.sign(authorityActivationPayload(claim, decision)),
    };
    const response = await evaluateAuthorityClaim(claim, trust, NOW);
    expect(response.status).toBe("ACTIVE");
    expect(response.verifiedReviewers).toEqual([
      "reviewer:instrument", "reviewer:independent", "reviewer:activation",
    ]);
  });

  it("rejects tampering after signed review", async () => {
    const claim = await completeClaim();
    claim.scope!.actions.push("issue:title");
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("HOLD");
  });

  it("rejects reuse of the instrument reviewer as independent reviewer", async () => {
    const claim = await completeClaim();
    claim.independentReview!.reviewerId = instrumentReviewer.trust.reviewerId;
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("HOLD");
  });

  it("returns REVOKED when the signed independent source-status review reports revocation", async () => {
    const claim = await completeClaim();
    const review = claim.independentReview!;
    const unsigned = {
      reviewerId: review.reviewerId,
      keyId: review.keyId,
      signedAt: review.signedAt,
      evidenceDigest: review.evidenceDigest,
      disposition: review.disposition,
      sourceStatus: "revoked" as const,
      sourceStatusCheckedAt: review.sourceStatusCheckedAt,
      sourceStatusUri: review.sourceStatusUri,
    };
    claim.independentReview = {
      ...unsigned,
      signatureBase64Url: await independentReviewer.sign(independentReviewPayload(claim, unsigned)),
    };
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("REVOKED");
  });

  it("keeps unknown or stale external status on HOLD", async () => {
    const claim = await completeClaim();
    const review = claim.independentReview!;
    const unknown = {
      reviewerId: review.reviewerId,
      keyId: review.keyId,
      signedAt: review.signedAt,
      evidenceDigest: review.evidenceDigest,
      disposition: review.disposition,
      sourceStatus: "unknown" as const,
      sourceStatusCheckedAt: review.sourceStatusCheckedAt,
      sourceStatusUri: review.sourceStatusUri,
    };
    claim.independentReview = {
      ...unknown,
      signatureBase64Url: await independentReviewer.sign(independentReviewPayload(claim, unknown)),
    };
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("HOLD");

    const stale = { ...unknown, sourceStatus: "clear" as const, sourceStatusCheckedAt: "2026-10-01T00:00:00.000Z" };
    claim.independentReview = {
      ...stale,
      signatureBase64Url: await independentReviewer.sign(independentReviewPayload(claim, stale)),
    };
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("HOLD");
  });

  it("classifies a formally disputed claim as DISPUTED", async () => {
    const claim = await completeClaim();
    const review = claim.independentReview!;
    const disputed = {
      reviewerId: review.reviewerId,
      keyId: review.keyId,
      signedAt: review.signedAt,
      evidenceDigest: review.evidenceDigest,
      disposition: "disputed" as const,
      sourceStatus: "clear" as const,
      sourceStatusCheckedAt: review.sourceStatusCheckedAt,
      sourceStatusUri: review.sourceStatusUri,
    };
    claim.independentReview = {
      ...disputed,
      signatureBase64Url: await independentReviewer.sign(independentReviewPayload(claim, disputed)),
    };
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("DISPUTED");
  });

  it("returns HOLD when reviewer trust is absent or revoked", async () => {
    const claim = await completeClaim();
    expect((await evaluateAuthorityClaim(claim, [], NOW)).status).toBe("HOLD");
    const revokedTrust = trust.map(row => row.reviewerId === "reviewer:instrument" ? { ...row, status: "revoked" as const } : row);
    expect((await evaluateAuthorityClaim(claim, revokedTrust, NOW)).status).toBe("HOLD");
  });

  it("returns EXPIRED rather than ACTIVE after the authorization end date", async () => {
    const claim = await completeClaim();
    claim.expiresAt = "2026-12-18T00:00:00.000Z";
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("EXPIRED");
  });

  it("rejects a bad Ed25519 signature and mismatched evidence digest", async () => {
    const claim = await completeClaim();
    claim.instrumentAuthentication!.signatureBase64Url = "A".repeat(86);
    expect((await evaluateAuthorityClaim(claim, trust, NOW)).status).toBe("HOLD");
    const changed = await completeClaim();
    changed.evidenceDigest = "sha256:" + "b".repeat(64);
    expect((await evaluateAuthorityClaim(changed, trust, NOW)).status).toBe("HOLD");
  });

  it("fails closed on malformed or duplicate reviewer trust entries", () => {
    const good = {
      reviewerId: "reviewer:a",
      keyId: "key:a",
      publicKeyBase64Url: "A".repeat(43),
      roles: ["instrument-authentication"],
      status: "trusted",
      validFrom: "2026-01-01T00:00:00.000Z",
    };
    expect(parseAuthorityReviewerTrustStore(undefined)).toEqual([]);
    expect(parseAuthorityReviewerTrustStore("not-json")).toEqual([]);
    expect(parseAuthorityReviewerTrustStore(JSON.stringify([good, good]))).toEqual([]);
  });
});
