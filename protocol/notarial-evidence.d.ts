// SPDX-License-Identifier: Apache-2.0
export declare const NOTARIAL_EVIDENCE_SCHEMA: "https://authichain.com/schemas/notarial-evidence-manifest/v1";
export declare const NOTARIAL_EVIDENCE_VERSION: "1.0";

export interface NotarialEvidenceManifestV1 {
  schema: typeof NOTARIAL_EVIDENCE_SCHEMA;
  version: typeof NOTARIAL_EVIDENCE_VERSION;
  jurisdiction: "US-MI";
  act_type: "jurat";
  act_date: string;
  notarized_instrument_sha256: `sha256:${string}`;
}

export declare function sha256NotarialInstrument(
  notarizedInstrument: Uint8Array
): `sha256:${string}`;

export declare function createNotarialEvidenceManifest(
  notarizedInstrument: Uint8Array,
  actDate: string
): NotarialEvidenceManifestV1;

export declare function validateNotarialEvidenceManifest(
  input: unknown
): NotarialEvidenceManifestV1;

export declare function verifyNotarialEvidenceInstrument(
  manifestInput: unknown,
  notarizedInstrument: Uint8Array
): { valid: boolean; reason?: string };
