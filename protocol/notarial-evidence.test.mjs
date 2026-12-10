// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  createNotarialEvidenceManifest,
  validateNotarialEvidenceManifest,
  verifyNotarialEvidenceInstrument,
} from './notarial-evidence.mjs';

describe('notarial evidence manifest (offline integrity only)', () => {
  it('creates a non-identifying manifest for a Michigan jurat', () => {
    const bytes = Buffer.from('signed investigator findings affidavit with attached jurat');
    const manifest = createNotarialEvidenceManifest(bytes, '2026-12-10');
    expect(manifest).toMatchObject({
      jurisdiction: 'US-MI',
      act_type: 'jurat',
      act_date: '2026-12-10',
    });
    expect(manifest.notarized_instrument_sha256).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(JSON.stringify(manifest)).not.toMatch(/notary_name|commission_number|signer_name|statement_text/);
    expect(validateNotarialEvidenceManifest(manifest)).toEqual(manifest);
  });

  it('verifies exact bytes and detects any modified instrument', () => {
    const bytes = Buffer.from('final notarized affidavit');
    const manifest = createNotarialEvidenceManifest(bytes, '2026-12-10');
    expect(verifyNotarialEvidenceInstrument(manifest, bytes)).toEqual({ valid: true });
    expect(verifyNotarialEvidenceInstrument(manifest, Buffer.from('altered affidavit'))).toEqual({
      valid: false,
      reason: 'notarial_instrument_digest_mismatch',
    });
  });

  it('requires a jurat, rather than a mere acknowledgment', () => {
    const manifest = createNotarialEvidenceManifest(Buffer.from('affidavit'), '2026-12-10');
    expect(() => validateNotarialEvidenceManifest({
      ...manifest,
      act_type: 'acknowledgment',
    })).toThrow('notarial_manifest_requires_jurat');
  });

  it('rejects extra identity-bearing fields', () => {
    const manifest = createNotarialEvidenceManifest(Buffer.from('affidavit'), '2026-12-10');
    expect(() => validateNotarialEvidenceManifest({
      ...manifest,
      notary_name: 'Not disclosed',
    })).toThrow('notarial_manifest_unexpected_field:notary_name');
  });

  it('rejects impossible dates and other jurisdictions', () => {
    const manifest = createNotarialEvidenceManifest(Buffer.from('affidavit'), '2026-12-10');
    expect(() => validateNotarialEvidenceManifest({
      ...manifest,
      act_date: '2026-02-31',
    })).toThrow('notarial_manifest_act_date_invalid');
    expect(() => validateNotarialEvidenceManifest({
      ...manifest,
      jurisdiction: 'US-OH',
    })).toThrow('notarial_manifest_jurisdiction_unsupported');
  });
});
