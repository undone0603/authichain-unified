// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
} from "jose";
import {
  AUTHICHAIN_REFERENCE_RECEIPT_SCHEMA,
  REFERENCE_RECEIPT_LIMITATIONS,
  REFERENCE_VALIDATION_CHECKS,
  createReferenceEvidenceCommitment,
  signReferenceReceipt,
  validateReferenceReceiptPayload,
  verifyReferenceReceipt,
  type ReferenceValidationReceiptV1,
  type TrustedReferenceVerifierKey,
} from "./reference-receipt";

const ISSUER_ID = "did:web:independent-verifier.example";
const RECEIPT_ID = "urn:uuid:123e4567-e89b-42d3-a456-426614174000";

function makePayload(
  keyId: string,
  now = Date.now()
): ReferenceValidationReceiptV1 {
  return {
    schema: AUTHICHAIN_REFERENCE_RECEIPT_SCHEMA,
    version: "1.0",
    type: "AuthiChainReferenceValidationReceipt",
    receipt_id: RECEIPT_ID,
    issuer: { id: ISSUER_ID, key_id: keyId },
    issued_at: new Date(now - 60_000).toISOString(),
    expires_at: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
    time_assurance: "issuer-signed-time-only",
    claim: {
      type: "three-independent-human-attestations",
      required_count: 3,
      validated_count: 3,
      reference_basis: "mixed",
      distinctness: "three-distinct-natural-persons-confirmed",
      checks: REFERENCE_VALIDATION_CHECKS,
    },
    evidence_commitment: {
      algorithm: "SHA-256",
      scheme: "sha256-secret-salt-v1",
      digest: ("sha256:" + "a".repeat(64)) as `sha256:${string}`,
      salt_bytes: 32,
    },
    confidential_verifier: {
      verifier_id: ISSUER_ID,
      access_mode: "authenticated-recipient-request",
      public_disclosure: "aggregate-only",
      disclosure_policy: "minimum-necessary",
      identity_release_policy: "per-attestor-consent-or-compelled-process",
    },
    limitations: REFERENCE_RECEIPT_LIMITATIONS,
  };
}

async function fixture() {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", {
    crv: "Ed25519",
    extractable: true,
  });
  const publicJwk = await exportJWK(publicKey);
  const keyId = await calculateJwkThumbprint(publicJwk);
  const payload = makePayload(keyId);
  const trust: TrustedReferenceVerifierKey[] = [
    {
      issuer_id: ISSUER_ID,
      key_id: keyId,
      public_key: publicKey,
      status: "trusted",
      independent: true,
      permitted_purposes: ["human-reference-validation"],
    },
  ];
  const jws = await signReferenceReceipt(payload, privateKey);
  return { privateKey, publicKey, keyId, payload, trust, jws };
}

describe("privacy-preserving reference validation receipts", () => {
  it("verifies a signed three-attestation aggregate through an independently trusted verifier", async () => {
    const { jws, trust } = await fixture();
    const result = await verifyReferenceReceipt(jws, trust, {
      current_status: "active",
    });
    expect(result).toMatchObject({
      valid: true,
      decision: "verified",
      verifier_independence: "confirmed",
      lifecycle: "active",
      reasons: [],
    });
    expect(result.receipt?.claim.validated_count).toBe(3);
  });

  it("fails closed when current receipt status is missing or unknown", async () => {
    const { jws, trust } = await fixture();
    const result = await verifyReferenceReceipt(jws, trust);
    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("current_receipt_status_unavailable");
  });

  it("honors durable revocation", async () => {
    const { jws, trust } = await fixture();
    const result = await verifyReferenceReceipt(jws, trust, {
      current_status: "revoked",
    });
    expect(result).toMatchObject({
      valid: false,
      decision: "revoked",
      reasons: ["receipt_revoked"],
    });
  });

  it("rejects an otherwise valid signature from a verifier not independently trusted", async () => {
    const { jws, trust } = await fixture();
    const conflicted = trust.map(key => ({ ...key, independent: false }));
    const result = await verifyReferenceReceipt(jws, conflicted, {
      current_status: "active",
    });
    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("independent_verifier_not_confirmed");
  });

  it("rejects a verifier key that is not authorized for this purpose", async () => {
    const { jws, trust } = await fixture();
    const unrelated = trust.map(key => ({
      ...key,
      permitted_purposes: ["product-provenance"],
    }));
    const result = await verifyReferenceReceipt(jws, unrelated, {
      current_status: "active",
    });
    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("verifier_purpose_not_authorized");
  });

  it("detects signature tampering", async () => {
    const { jws, trust } = await fixture();
    const parts = jws.split(".");
    parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
    const tampered = parts.join(".");
    const result = await verifyReferenceReceipt(tampered, trust, {
      current_status: "active",
    });
    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("signature_invalid");
  });

  it("rejects a receipt that contains fewer than three validated attestations", async () => {
    const { payload } = await fixture();
    const invalid = {
      ...payload,
      claim: { ...payload.claim, validated_count: 2 },
    };
    expect(() => validateReferenceReceiptPayload(invalid)).toThrow(
      "receipt.requires_exactly_three_validated_attestations"
    );
  });

  it("rejects a public receipt with an unapproved field that could carry personal data", async () => {
    const { payload } = await fixture();
    const invalid = {
      ...payload,
      attestor_emails: ["person@example.invalid"],
    };
    expect(() => validateReferenceReceiptPayload(invalid)).toThrow(
      "receipt.unexpected_field:attestor_emails"
    );
  });

  it("requires the verifier to assess independent, non-coordinated submissions", async () => {
    const { payload } = await fixture();
    const invalid = {
      ...payload,
      claim: {
        ...payload.claim,
        checks: REFERENCE_VALIDATION_CHECKS.filter(
          check => check !== "separate-independent-submissions-confirmed"
        ),
      },
    };
    expect(() => validateReferenceReceiptPayload(invalid)).toThrow(
      "receipt.claim.checks.must_match_required_values"
    );
  });

  it("requires a separately notarized investigator findings affidavit", async () => {
    const { payload } = await fixture();
    const invalid = {
      ...payload,
      claim: {
        ...payload.claim,
        checks: REFERENCE_VALIDATION_CHECKS.filter(
          check => check !== "investigator-findings-affidavit-notarized"
        ),
      },
    };
    expect(() => validateReferenceReceiptPayload(invalid)).toThrow(
      "receipt.claim.checks.must_match_required_values"
    );
  });

  it("rejects incomplete verifier checks", async () => {
    const { payload } = await fixture();
    const invalid = {
      ...payload,
      claim: {
        ...payload.claim,
        checks: REFERENCE_VALIDATION_CHECKS.slice(0, 5),
      },
    };
    expect(() => validateReferenceReceiptPayload(invalid)).toThrow(
      "receipt.claim.checks.must_match_required_values"
    );
  });

  it("rejects an expired receipt even if its signature remains valid", async () => {
    const now = Date.now();
    const { privateKey, publicKey } = await generateKeyPair("EdDSA", {
      crv: "Ed25519",
      extractable: true,
    });
    const keyId = await calculateJwkThumbprint(await exportJWK(publicKey));
    const payload = makePayload(keyId, now - 10 * 24 * 60 * 60 * 1000);
    const jws = await signReferenceReceipt(payload, privateKey);
    const trust: TrustedReferenceVerifierKey[] = [
      {
        issuer_id: ISSUER_ID,
        key_id: keyId,
        public_key: publicKey,
        status: "trusted",
        independent: true,
        permitted_purposes: ["human-reference-validation"],
      },
    ];
    const result = await verifyReferenceReceipt(jws, trust, {
      current_status: "active",
      now,
    });
    expect(result).toMatchObject({
      valid: false,
      decision: "expired",
      reasons: ["receipt_expired"],
    });
  });

  it("commits to confidential evidence without publishing the evidence packet or salt", async () => {
    const packet = {
      internal_attestations: [
        { private_subject: "attestor-1", consent: true },
        { private_subject: "attestor-2", consent: true },
        { private_subject: "attestor-3", consent: true },
      ],
    };
    const salt = new Uint8Array(32).fill(7);
    const first = await createReferenceEvidenceCommitment(packet, salt);
    const same = await createReferenceEvidenceCommitment(packet, salt);
    const differentSalt = await createReferenceEvidenceCommitment(
      packet,
      new Uint8Array(32).fill(8)
    );
    expect(first).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(first).toBe(same);
    expect(first).not.toBe(differentSalt);
    expect(JSON.stringify(makePayload("test-kid"))).not.toContain("attestor-1");
  });

  it("requires a full 256-bit secret salt", async () => {
    await expect(
      createReferenceEvidenceCommitment({ claim: "private" }, new Uint8Array(16))
    ).rejects.toThrow("evidence_commitment.requires_32_byte_secret_salt");
  });
});
