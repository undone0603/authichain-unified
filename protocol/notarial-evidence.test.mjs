// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNotarialEvidenceManifest,
  validateNotarialEvidenceManifest,
  verifyNotarialEvidenceInstrument,
} from './notarial-evidence.mjs';

test('creates a minimal non-identifying manifest for a Michigan jurat', () => {
  const instrument = Buffer.from('signed investigator affidavit + jurat');
  const manifest = createNotarialEvidenceManifest(instrument, '2026-12-10');
  assert.deepEqual(
    { jurisdiction: manifest.jurisdiction, act_type: manifest.act_type, act_date: manifest.act_date },
    { jurisdiction: 'US-MI', act_type: 'jurat', act_date: '2026-12-10' }
  );
  assert.match(manifest.notarized_instrument_sha256, /^sha256:[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(manifest), /notary_name|commission_number|signer_name|statement_text/);
  assert.deepEqual(validateNotarialEvidenceManifest(manifest), manifest);
});

test('verifies exact bytes and detects a modified instrument', () => {
  const instrument = Buffer.from('final notarized affidavit');
  const manifest = createNotarialEvidenceManifest(instrument, '2026-12-10');
  assert.deepEqual(verifyNotarialEvidenceInstrument(manifest, instrument), { valid: true });
  assert.deepEqual(
    verifyNotarialEvidenceInstrument(manifest, Buffer.from('altered affidavit')),
    { valid: false, reason: 'notarial_instrument_digest_mismatch' }
  );
});

test('requires a jurat rather than an acknowledgment', () => {
  const manifest = createNotarialEvidenceManifest(Buffer.from('affidavit'), '2026-12-10');
  assert.throws(
    () => validateNotarialEvidenceManifest({ ...manifest, act_type: 'acknowledgment' }),
    /notarial_manifest_requires_jurat/
  );
});

test('rejects extra identity-bearing fields', () => {
  const manifest = createNotarialEvidenceManifest(Buffer.from('affidavit'), '2026-12-10');
  assert.throws(
    () => validateNotarialEvidenceManifest({ ...manifest, notary_name: 'Not disclosed' }),
    /notarial_manifest_unexpected_field:notary_name/
  );
});

test('rejects impossible dates and non-Michigan jurisdictions', () => {
  const manifest = createNotarialEvidenceManifest(Buffer.from('affidavit'), '2026-12-10');
  assert.throws(
    () => validateNotarialEvidenceManifest({ ...manifest, act_date: '2026-02-31' }),
    /notarial_manifest_act_date_invalid/
  );
  assert.throws(
    () => validateNotarialEvidenceManifest({ ...manifest, jurisdiction: 'US-OH' }),
    /notarial_manifest_jurisdiction_unsupported/
  );
});
