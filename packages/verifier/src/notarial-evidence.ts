/**
 * Integrity companion for a notarized investigator findings affidavit.
 *
 * This module hashes the exact notarized instrument and checks that a later
 * copy has identical bytes. It does not authenticate the notary, validate a
 * commission, prove the notarial act was lawfully performed, or prove any
 * underlying statement true. Those are separate human/official-register
 * checks for the independent verifier.
 */
export const NOTARIAL_EVIDENCE_SCHEMA =
  "https://authichain.com/schemas/notarial-evidence-manifest/v1";
export const NOTARIAL_EVIDENCE_VERSION = "1.0" as const;

export interface NotarialEvidenceManifestV1 {
  schema: typeof NOTARIAL_EVIDENCE_SCHEMA;
  version: typeof NOTARIAL_EVIDENCE_VERSION;
  jurisdiction: "US-MI";
  act_type: "jurat";
  act_date: string;
  notarized_instrument_sha256: `sha256:${string}`;
}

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
  expected: readonly string[]
): void {
  const allowed = new Set(expected);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error("notarial_manifest.unexpected_field:" + key);
  }
  for (const key of expected) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw new Error("notarial_manifest.missing_field:" + key);
    }
  }
}

function validActDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function validateBytes(value: unknown): asserts value is Uint8Array {
  if (!(value instanceof Uint8Array) || value.byteLength === 0) {
    throw new Error("notarial_instrument.must_be_nonempty_bytes");
  }
}

export async function sha256NotarialInstrument(
  notarizedInstrument: Uint8Array
): Promise<`sha256:${string}`> {
  validateBytes(notarizedInstrument);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", notarizedInstrument);
  const hex = Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
  return "sha256:" + hex;
}

/**
 * Build a minimal, non-identifying manifest for the final notarized affidavit.
 * Do not put the notary's name, commission number, signer's name, or the
 * affidavit text in the public manifest. Keep the original instrument and
 * commission-check evidence in the verifier's confidential evidence vault.
 */
export async function createNotarialEvidenceManifest(
  notarizedInstrument: Uint8Array,
  actDate: string
): Promise<NotarialEvidenceManifestV1> {
  if (!validActDate(actDate)) throw new Error("notarial_manifest.act_date_invalid");
  return {
    schema: NOTARIAL_EVIDENCE_SCHEMA,
    version: NOTARIAL_EVIDENCE_VERSION,
    jurisdiction: "US-MI",
    act_type: "jurat",
    act_date: actDate,
    notarized_instrument_sha256: await sha256NotarialInstrument(notarizedInstrument),
  };
}

export function validateNotarialEvidenceManifest(
  input: unknown
): NotarialEvidenceManifestV1 {
  if (!isRecord(input)) throw new Error("notarial_manifest.must_be_object");
  exactKeys(input, [
    "schema",
    "version",
    "jurisdiction",
    "act_type",
    "act_date",
    "notarized_instrument_sha256",
  ]);
  if (input.schema !== NOTARIAL_EVIDENCE_SCHEMA) {
    throw new Error("notarial_manifest.schema_unsupported");
  }
  if (input.version !== NOTARIAL_EVIDENCE_VERSION) {
    throw new Error("notarial_manifest.version_unsupported");
  }
  if (input.jurisdiction !== "US-MI") {
    throw new Error("notarial_manifest.jurisdiction_unsupported");
  }
  if (input.act_type !== "jurat") {
    throw new Error("notarial_manifest.requires_jurat");
  }
  if (!validActDate(input.act_date)) {
    throw new Error("notarial_manifest.act_date_invalid");
  }
  if (
    typeof input.notarized_instrument_sha256 !== "string" ||
    !/^sha256:[a-f0-9]{64}$/.test(input.notarized_instrument_sha256)
  ) {
    throw new Error("notarial_manifest.instrument_digest_invalid");
  }
  return input as unknown as NotarialEvidenceManifestV1;
}

/**
 * Compare the supplied file bytes with the manifest. A successful result is
 * exact-byte integrity only, not proof of the notary's authority or act.
 */
export async function verifyNotarialEvidenceInstrument(
  manifestInput: unknown,
  notarizedInstrument: Uint8Array
): Promise<{ valid: boolean; reason?: string }> {
  let manifest: NotarialEvidenceManifestV1;
  try {
    manifest = validateNotarialEvidenceManifest(manifestInput);
  } catch (error) {
    return {
      valid: false,
      reason: error instanceof Error ? error.message : "notarial_manifest.invalid",
    };
  }
  try {
    const digest = await sha256NotarialInstrument(notarizedInstrument);
    return digest === manifest.notarized_instrument_sha256
      ? { valid: true }
      : { valid: false, reason: "notarial_instrument_digest_mismatch" };
  } catch (error) {
    return {
      valid: false,
      reason: error instanceof Error ? error.message : "notarial_instrument.invalid",
    };
  }
}
