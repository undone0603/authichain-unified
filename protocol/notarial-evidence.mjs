// SPDX-License-Identifier: Apache-2.0
// Offline integrity helper for a notarized investigator findings affidavit.
// This hashes exact bytes only. It does not validate the notary, commission,
// appearance, oath, impartiality, or truth of the underlying findings.

import { createHash } from 'node:crypto';

export const NOTARIAL_EVIDENCE_SCHEMA =
  'https://authichain.com/schemas/notarial-evidence-manifest/v1';
export const NOTARIAL_EVIDENCE_VERSION = '1.0';

const SHA256_RE = /^sha256:[a-f0-9]{64}$/;

function assertNonEmptyBytes(value) {
  if (!(value instanceof Uint8Array) || value.byteLength === 0) {
    throw new TypeError('notarial_instrument_must_be_nonempty_bytes');
  }
}

function isActDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function exactKeys(value, required) {
  const allowed = new Set(required);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error('notarial_manifest_unexpected_field:' + key);
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw new Error('notarial_manifest_missing_field:' + key);
    }
  }
}

export function sha256NotarialInstrument(notarizedInstrument) {
  assertNonEmptyBytes(notarizedInstrument);
  return 'sha256:' + createHash('sha256').update(notarizedInstrument).digest('hex');
}

/**
 * Create a minimal manifest for the exact final notarized findings affidavit.
 * Keep the original affidavit and all notary identity/commission evidence in
 * the verifier's confidential records; do not add those details to the manifest.
 */
export function createNotarialEvidenceManifest(notarizedInstrument, actDate) {
  if (!isActDate(actDate)) throw new Error('notarial_manifest_act_date_invalid');
  return {
    schema: NOTARIAL_EVIDENCE_SCHEMA,
    version: NOTARIAL_EVIDENCE_VERSION,
    jurisdiction: 'US-MI',
    act_type: 'jurat',
    act_date: actDate,
    notarized_instrument_sha256: sha256NotarialInstrument(notarizedInstrument),
  };
}

export function validateNotarialEvidenceManifest(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('notarial_manifest_must_be_object');
  }
  exactKeys(input, [
    'schema',
    'version',
    'jurisdiction',
    'act_type',
    'act_date',
    'notarized_instrument_sha256',
  ]);
  if (input.schema !== NOTARIAL_EVIDENCE_SCHEMA) {
    throw new Error('notarial_manifest_schema_unsupported');
  }
  if (input.version !== NOTARIAL_EVIDENCE_VERSION) {
    throw new Error('notarial_manifest_version_unsupported');
  }
  if (input.jurisdiction !== 'US-MI') {
    throw new Error('notarial_manifest_jurisdiction_unsupported');
  }
  if (input.act_type !== 'jurat') {
    throw new Error('notarial_manifest_requires_jurat');
  }
  if (!isActDate(input.act_date)) {
    throw new Error('notarial_manifest_act_date_invalid');
  }
  if (typeof input.notarized_instrument_sha256 !== 'string' ||
      !SHA256_RE.test(input.notarized_instrument_sha256)) {
    throw new Error('notarial_manifest_instrument_digest_invalid');
  }
  return input;
}

/**
 * A positive result proves only that these exact bytes match the manifest.
 * A separate human/official check must validate the notarial certificate,
 * notary commission, act date, proper jurat execution, and conflicts.
 */
export function verifyNotarialEvidenceInstrument(manifestInput, notarizedInstrument) {
  let manifest;
  try {
    manifest = validateNotarialEvidenceManifest(manifestInput);
  } catch (error) {
    return { valid: false, reason: error instanceof Error ? error.message : 'manifest_invalid' };
  }
  try {
    const actual = sha256NotarialInstrument(notarizedInstrument);
    return actual === manifest.notarized_instrument_sha256
      ? { valid: true }
      : { valid: false, reason: 'notarial_instrument_digest_mismatch' };
  } catch (error) {
    return { valid: false, reason: error instanceof Error ? error.message : 'instrument_invalid' };
  }
}
