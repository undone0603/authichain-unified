// SPDX-License-Identifier: Apache-2.0
export declare const REFERENCE_DECISION_SCHEMA: string;
export declare const REFERENCE_RECEIPT_SCHEMA: string;
export declare const REFERENCE_STATUS_SCHEMA: string;
export declare const REFERENCE_RECEIPT_TYP: string;
export declare const REFERENCE_STATUS_TYP: string;
export declare const REFERENCE_VALIDATION_CHECKS: readonly string[];
export declare const REFERENCE_RECEIPT_LIMITATIONS: readonly string[];
export declare const MAX_RECEIPT_LIFETIME_MS: number;
export declare const MAX_STATUS_LIFETIME_MS: number;
export declare const VAULT_MAGIC: Uint8Array;

export type ReferenceBasis = "client" | "professional" | "observer" | "mixed";
export type ReceiptStatus = "active" | "revoked" | "unknown";

export interface InvestigatorReferenceDecisionV1 {
  schema: typeof REFERENCE_DECISION_SCHEMA;
  version: "1.0";
  case_ref: string;
  completed_at: string;
  attestations: Array<{
    identity_resolved: true;
    distinct_person_confirmed: true;
    separate_independent_submission_confirmed: true;
    first_hand_knowledge_confirmed: true;
    relationship_basis_confirmed: true;
    consent_confirmed: true;
    supporting_evidence_reviewed: true;
    relationship_basis: Exclude<ReferenceBasis, "mixed">;
  }>;
  source_independence: Record<string, true>;
  verifier_independence: {
    independent_of_beneficiary: true;
    independent_of_authichain_operator: true;
    conflict_review: "clear";
  };
  notarization: {
    investigator_and_notary_are_distinct: true;
    notary_identity_and_commission_verified: true;
    notary_conflict_review_clear: true;
    jurat_complete: true;
    act_date: string;
  };
}

export interface NotarialEvidenceManifestV1 {
  schema: string;
  version: "1.0";
  jurisdiction: "US-MI";
  act_type: "jurat";
  act_date: string;
  notarized_instrument_sha256: `sha256:${string}`;
}

export interface ReferenceValidationReceiptV1 {
  schema: typeof REFERENCE_RECEIPT_SCHEMA;
  version: "1.0";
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
    checks: readonly string[];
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
  limitations: readonly string[];
}

export declare function canonicalJson(value: unknown): string;
export declare function sha256Hex(bytes: Uint8Array): string;
export declare function validateInvestigatorDecision(input: unknown): InvestigatorReferenceDecisionV1;
export declare function validateReferenceReceiptPayload(input: unknown): ReferenceValidationReceiptV1;
export declare function createEvidenceCommitment(
  encryptedEvidencePacket: Uint8Array,
  notarizedManifest: NotarialEvidenceManifestV1,
  secretSalt: Uint8Array,
  vaultPassphrase: string
): ReferenceValidationReceiptV1["evidence_commitment"];
export declare function buildReferenceReceipt(
  decision: unknown,
  issuerId: string,
  keyId: string,
  options: {
    now?: number;
    expiresDays?: number;
    evidencePacket: Uint8Array;
    secretSalt: Uint8Array;
    vaultPassphrase: string;
    notarizedManifest: NotarialEvidenceManifestV1;
    notarizedInstrument: Uint8Array;
  }
): ReferenceValidationReceiptV1;
export declare function signJws(
  payload: unknown,
  privateKeyPem: string,
  passphrase: string,
  keyId: string,
  typ?: string
): string;
export declare function verifyJwsSignature(
  jws: string,
  publicKeyPem: string,
  expectedType: string
): { parts: string[]; header: Record<string, unknown>; payload: unknown; signingInput: string; publicKey: unknown };
export declare function publicKeyId(publicKeyPem: string): string;
export declare function buildStatusPayload(
  receipt: ReferenceValidationReceiptV1,
  status: ReceiptStatus,
  now?: number,
  reasonCode?: string
): Record<string, unknown>;
export declare function verifyReferenceReceiptBundle(
  receiptJws: string,
  statusJws: string,
  trustedRegistry: unknown,
  options?: { now?: number }
): {
  valid: boolean;
  decision: "verified" | "revoked" | "expired" | "indeterminate";
  reasons: string[];
  receipt?: ReferenceValidationReceiptV1;
  status?: Record<string, unknown>;
  verifier_independence?: string;
};
export declare function createVerifierKeyPair(passphrase: string): {
  public_key_pem: string;
  encrypted_private_key_pem: string;
  key_id: string;
};
