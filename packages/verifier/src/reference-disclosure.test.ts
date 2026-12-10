// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
} from "jose";
import {
  REFERENCE_DISCLOSURE_CLAIMS,
  REFERENCE_DISCLOSURE_RESPONSE_SCHEMA,
  signReferenceDisclosureResponse,
  validateReferenceDisclosureChallenge,
  validateReferenceDisclosureResponse,
  verifyReferenceDisclosureResponse,
  type ReferenceDisclosureChallengeV1,
  type ReferenceDisclosureResponseV1,
} from "./reference-disclosure";
import type { TrustedReferenceVerifierKey } from "./reference-receipt";

const ISSUER_ID = "did:web:independent-verifier.example";
const RECEIPT_ID = "urn:uuid:123e4567-e89b-42d3-a456-426614174000";
const RECIPIENT_ID = "did:web:procurement-recipient.example";

function makeChallenge(now = Date.now()): ReferenceDisclosureChallengeV1 {
  return {
    version: "1.0",
    type: "AuthiChainReferenceDisclosureChallenge",
    receipt_id: RECEIPT_ID,
    recipient_id: RECIPIENT_ID,
    purpose: "procurement-reference-check",
    nonce: "A".repeat(43),
    requested_claims: [...REFERENCE_DISCLOSURE_CLAIMS],
    issued_at: new Date(now - 30_000).toISOString(),
    expires_at: new Date(now + 4 * 60_000).toISOString(),
  };
}

function makeResponse(
  keyId: string,
  challenge: ReferenceDisclosureChallengeV1,
  now = Date.now()
): ReferenceDisclosureResponseV1 {
  return {
    schema: REFERENCE_DISCLOSURE_RESPONSE_SCHEMA,
    version: "1.0",
    type: "AuthiChainReferenceDisclosureResponse",
    receipt_id: challenge.receipt_id,
    recipient_id: challenge.recipient_id,
    nonce: challenge.nonce,
    issuer: { id: ISSUER_ID, key_id: keyId },
    issued_at: new Date(now - 5_000).toISOString(),
    expires_at: new Date(now + 60_000).toISOString(),
    disclosures: {
      "receipt-status": "active",
      "verifier-independence": "confirmed",
      "validated-count": 3,
      "reference-basis": "mixed",
      "validation-method": "three-person-independent-review-v1",
      "evidence-commitment-match": true,
    },
    identity_disclosed: false,
  };
}

async function fixture() {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", {
    crv: "Ed25519",
    extractable: true,
  });
  const keyId = await calculateJwkThumbprint(await exportJWK(publicKey));
  const challenge = makeChallenge();
  const response = makeResponse(keyId, challenge);
  const trust: TrustedReferenceVerifierKey[] = [
    {
      issuer_id: ISSUER_ID,
      key_id: keyId,
      public_key: publicKey,
      status: "trusted",
      independent: true,
      permitted_purposes: ["reference-disclosure-response"],
    },
  ];
  const jws = await signReferenceDisclosureResponse(
    response,
    challenge,
    privateKey
  );
  return { privateKey, publicKey, keyId, challenge, response, trust, jws };
}

describe("confidential reference disclosure protocol", () => {
  it("validates a short-lived recipient-bound challenge", () => {
    const challenge = makeChallenge();
    expect(validateReferenceDisclosureChallenge(challenge)).toEqual(challenge);
  });

  it("verifies a signed response for the exact recipient, receipt, and nonce", async () => {
    const { jws, challenge, trust } = await fixture();
    const result = await verifyReferenceDisclosureResponse(
      jws,
      challenge,
      trust
    );
    expect(result.valid).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.response?.identity_disclosed).toBe(false);
    expect(result.response?.disclosures["validated-count"]).toBe(3);
  });

  it("rejects a response bound to a different recipient or challenge nonce", async () => {
    const { response, challenge } = await fixture();
    const wrongRecipient = {
      ...challenge,
      recipient_id: "did:web:someone-else.example",
    };
    expect(() =>
      validateReferenceDisclosureResponse(response, wrongRecipient)
    ).toThrow("response.challenge_binding_mismatch");
    const wrongNonce = { ...challenge, nonce: "B".repeat(43) };
    expect(() =>
      validateReferenceDisclosureResponse(response, wrongNonce)
    ).toThrow("response.challenge_binding_mismatch");
  });

  it("rejects any attempt to disclose an unrequested claim or identity field", async () => {
    const { response, challenge } = await fixture();
    const unrequested = {
      ...response,
      disclosures: {
        ...response.disclosures,
        "private-attestor-email": "person@example.invalid",
      },
    };
    expect(() =>
      validateReferenceDisclosureResponse(unrequested, challenge)
    ).toThrow("response.unrequested_disclosure:private-attestor-email");
    const withIdentity = {
      ...response,
      identity_disclosed: true,
    };
    expect(() =>
      validateReferenceDisclosureResponse(withIdentity, challenge)
    ).toThrow("response.identity_must_not_be_disclosed");
  });

  it("rejects a response with missing requested disclosures", async () => {
    const { response, challenge } = await fixture();
    const incomplete = {
      ...response,
      disclosures: { "receipt-status": "active" },
    };
    expect(() =>
      validateReferenceDisclosureResponse(incomplete, challenge)
    ).toThrow("response.requested_disclosure_missing_or_invalid:verifier-independence");
  });

  it("rejects an expired challenge", async () => {
    const { jws, challenge, trust } = await fixture();
    const expiredChallenge = {
      ...challenge,
      expires_at: new Date(Date.now() - 1).toISOString(),
    };
    const result = await verifyReferenceDisclosureResponse(
      jws,
      expiredChallenge,
      trust
    );
    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("challenge.lifetime_must_be_at_most_five_minutes");
  });

  it("rejects a verifier key not authorized for disclosure", async () => {
    const { jws, challenge, trust } = await fixture();
    const receiptOnly = trust.map(key => ({
      ...key,
      permitted_purposes: ["human-reference-validation"],
    }));
    const result = await verifyReferenceDisclosureResponse(
      jws,
      challenge,
      receiptOnly
    );
    expect(result.valid).toBe(false);
    expect(result.reasons).toContain("verifier_not_trusted_for_disclosure");
  });

  it("does not silently accept extra challenge properties", () => {
    const invalid = {
      ...makeChallenge(),
      attestor_names: ["Alice", "Bob", "Carol"],
    };
    expect(() => validateReferenceDisclosureChallenge(invalid)).toThrow(
      "challenge.unexpected_field:attestor_names"
    );
  });
});
