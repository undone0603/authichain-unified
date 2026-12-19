// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import {
  REFERENCE_DECISION_SCHEMA,
  REFERENCE_VALIDATION_CHECKS,
  buildReferenceReceipt,
  buildStatusPayload,
  createEvidenceCommitment,
  createVerifierKeyPair,
  signJws,
  verifyReferenceReceiptBundle,
  validateInvestigatorDecision,
  validateReferenceReceiptPayload,
} from './reference-validation.mjs';
import { createNotarialEvidenceManifest } from './notarial-evidence.mjs';

const ISSUER = 'https://verifier.example.test';
const PASSPHRASE = 'correct horse battery staple for local verifier';
const VAULT_PASSPHRASE = 'confidential evidence packet test vault passphrase';

function makeDecision() {
  const completedAt = new Date().toISOString();
  const attestation = relationship_basis => ({
    identity_resolved: true,
    distinct_person_confirmed: true,
    separate_independent_submission_confirmed: true,
    first_hand_knowledge_confirmed: true,
    relationship_basis_confirmed: true,
    consent_confirmed: true,
    supporting_evidence_reviewed: true,
    relationship_basis,
  });
  return {
    schema: REFERENCE_DECISION_SCHEMA,
    version: '1.0',
    case_ref: 'urn:uuid:123e4567-e89b-42d3-a456-426614174000',
    completed_at: completedAt,
    attestations: [
      attestation('client'),
      attestation('professional'),
      attestation('observer'),
    ],
    source_independence: {
      separate_interviews_completed: true,
      cross_attestor_contact_assessed: true,
      shared_drafting_and_coaching_assessed: true,
      coercion_and_pressure_assessed: true,
      common_incentives_and_dependencies_assessed: true,
      common_evidence_sources_assessed: true,
      no_material_dependency_found: true,
    },
    verifier_independence: {
      independent_of_beneficiary: true,
      independent_of_authichain_operator: true,
      conflict_review: 'clear',
    },
    notarization: {
      investigator_and_notary_are_distinct: true,
      notary_identity_and_commission_verified: true,
      notary_conflict_review_clear: true,
      jurat_complete: true,
      act_date: '2026-12-10',
    },
  };
}

function notarizedInstrument() {
  return Buffer.from('synthetic investigator affidavit with jurat');
}

function manifest() {
  return createNotarialEvidenceManifest(notarizedInstrument(), '2026-12-10');
}

function encryptedPacket() {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(VAULT_PASSPHRASE, salt, 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 128 * 1024 * 1024,
  });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('ACV1'));
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from('synthetic encrypted investigator dossier')),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  key.fill(0);
  return Buffer.concat([Buffer.from('ACV1'), salt, iv, tag, ciphertext]);
}

async function fixture() {
  const keys = createVerifierKeyPair(PASSPHRASE);
  const salt = Buffer.alloc(32, 7);
  const packet = encryptedPacket();
  const affidavit = notarizedInstrument();
  const affidavitManifest = manifest();
  const decision = makeDecision();
  const receipt = buildReferenceReceipt(decision, ISSUER, keys.key_id, {
    evidencePacket: packet,
    secretSalt: salt,
    vaultPassphrase: VAULT_PASSPHRASE,
    notarizedManifest: affidavitManifest,
    notarizedInstrument: affidavit,
  });
  const receiptJws = signJws(
    receipt,
    keys.encrypted_private_key_pem,
    PASSPHRASE,
    keys.key_id
  );
  const status = buildStatusPayload(receipt, 'active');
  const statusJws = signJws(
    status,
    keys.encrypted_private_key_pem,
    PASSPHRASE,
    keys.key_id,
    'AC-REFERENCE-STATUS+JWS'
  );
  const registry = {
    schema: 'https://authichain.com/schemas/reference-trusted-keys/v1',
    version: '1.0',
    keys: [{
      issuer_id: ISSUER,
      key_id: keys.key_id,
      public_key_pem: keys.public_key_pem,
      status: 'trusted',
      independent: true,
      permitted_purposes: ['human-reference-validation'],
    }],
  };
  return { keys, decision, receipt, receiptJws, status, statusJws, registry };
}

test('decision accepts exactly three fully checked, separate attestations', () => {
  const decision = makeDecision();
  assert.equal(validateInvestigatorDecision(decision), decision);
});

test('decision rejects a non-distinct, incomplete, or coordinated attestation', () => {
  const fewer = makeDecision();
  fewer.attestations.pop();
  assert.throws(() => validateInvestigatorDecision(fewer), /exactly_three/);

  const coordinated = makeDecision();
  coordinated.source_independence.no_material_dependency_found = false;
  assert.throws(() => validateInvestigatorDecision(coordinated), /must_be_true/);

  const conflicted = makeDecision();
  conflicted.verifier_independence.conflict_review = 'managed';
  assert.throws(() => validateInvestigatorDecision(conflicted), /verifier_conflict_not_clear/);
});

test('decision rejects extra fields so names and identity data cannot enter the public receipt path', () => {
  const withName = makeDecision();
  withName.attestations[0].name = 'Synthetic Person';
  assert.throws(() => validateInvestigatorDecision(withName), /unexpected_field:name/);
});

test('receipt carries all required independence, notarization, and evidence checks', async () => {
  const f = await fixture();
  assert.equal(f.receipt.claim.validated_count, 3);
  assert.equal(f.receipt.claim.reference_basis, 'mixed');
  assert.deepEqual(f.receipt.claim.checks, [...REFERENCE_VALIDATION_CHECKS]);
  assert.equal(JSON.stringify(f.receipt).includes('Synthetic Person'), false);
});

test('receipt builder requires an exact notarized instrument and the matching jurat date', async () => {
  const keys = createVerifierKeyPair(PASSPHRASE);
  const affidavit = notarizedInstrument();
  const packet = encryptedPacket();
  const decision = makeDecision();
  const goodManifest = manifest();
  assert.throws(() => buildReferenceReceipt(decision, ISSUER, keys.key_id, {
    evidencePacket: packet,
    secretSalt: Buffer.alloc(32, 7),
    vaultPassphrase: VAULT_PASSPHRASE,
    notarizedManifest: goodManifest,
    notarizedInstrument: Buffer.from('altered affidavit'),
  }), /notarized_instrument_digest_mismatch/);

  const wrongDate = { ...goodManifest, act_date: '2026-12-09' };
  assert.throws(() => buildReferenceReceipt(decision, ISSUER, keys.key_id, {
    evidencePacket: packet,
    secretSalt: Buffer.alloc(32, 7),
    vaultPassphrase: VAULT_PASSPHRASE,
    notarizedManifest: wrongDate,
    notarizedInstrument: affidavit,
  }), /notarial_act_date_does_not_match_decision/);
});

test('recipient verifies the signed receipt against an externally supplied trusted-key registry and fresh status', async () => {
  const f = await fixture();
  const result = verifyReferenceReceiptBundle(f.receiptJws, f.statusJws, f.registry);
  assert.equal(result.valid, true);
  assert.equal(result.decision, 'verified');
  assert.equal(result.receipt.claim.validated_count, 3);
  assert.equal(result.verifier_independence, 'confirmed-by-caller-supplied-trust-registry');
});

test('receipt signature tampering fails', async () => {
  const f = await fixture();
  const parts = f.receiptJws.split('.');
  parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
  const result = verifyReferenceReceiptBundle(parts.join('.'), f.statusJws, f.registry);
  assert.equal(result.valid, false);
  assert.match(result.reasons[0], /signature_invalid/);
});

test('untrusted or non-independent keys fail closed', async () => {
  const f = await fixture();
  const untrusted = structuredClone(f.registry);
  untrusted.keys[0].status = 'untrusted';
  assert.equal(verifyReferenceReceiptBundle(f.receiptJws, f.statusJws, untrusted).valid, false);

  const notIndependent = structuredClone(f.registry);
  notIndependent.keys[0].independent = false;
  assert.equal(verifyReferenceReceiptBundle(f.receiptJws, f.statusJws, notIndependent).valid, false);
});

test('trusted registry rejects a key id that does not fingerprint the supplied public key', async () => {
  const f = await fixture();
  const mismatch = structuredClone(f.registry);
  const differentKey = createVerifierKeyPair(PASSPHRASE);
  mismatch.keys[0].public_key_pem = differentKey.public_key_pem;
  const result = verifyReferenceReceiptBundle(f.receiptJws, f.statusJws, mismatch);
  assert.equal(result.valid, false);
  assert.match(result.reasons[0], /trusted_key_fingerprint_mismatch/);
});

test('a signed revoked status invalidates an otherwise valid receipt', async () => {
  const f = await fixture();
  const revokedPayload = buildStatusPayload(f.receipt, 'revoked', Date.now(), 'withdrawal');
  const revokedJws = signJws(
    revokedPayload,
    f.keys.encrypted_private_key_pem,
    PASSPHRASE,
    f.keys.key_id,
    'AC-REFERENCE-STATUS+JWS'
  );
  const result = verifyReferenceReceiptBundle(f.receiptJws, revokedJws, f.registry);
  assert.equal(result.valid, false);
  assert.equal(result.decision, 'revoked');
});

test('an expired status snapshot is indeterminate rather than active', async () => {
  const f = await fixture();
  const stale = buildStatusPayload(f.receipt, 'active', Date.now() - 26 * 60 * 60 * 1000);
  const staleJws = signJws(
    stale,
    f.keys.encrypted_private_key_pem,
    PASSPHRASE,
    f.keys.key_id,
    'AC-REFERENCE-STATUS+JWS'
  );
  const result = verifyReferenceReceiptBundle(f.receiptJws, staleJws, f.registry);
  assert.equal(result.valid, false);
  assert.equal(result.decision, 'indeterminate');
  assert.match(result.reasons[0], /stale_or_expired/);
});

test('a status snapshot predating receipt issuance is rejected', async () => {
  const f = await fixture();
  const beforeIssue = buildStatusPayload(
    f.receipt,
    'active',
    Date.parse(f.receipt.issued_at) - 60_000,
    'initial-issue'
  );
  const beforeIssueJws = signJws(
    beforeIssue,
    f.keys.encrypted_private_key_pem,
    PASSPHRASE,
    f.keys.key_id,
    'AC-REFERENCE-STATUS+JWS'
  );
  const result = verifyReferenceReceiptBundle(f.receiptJws, beforeIssueJws, f.registry);
  assert.equal(result.valid, false);
  assert.equal(result.decision, 'indeterminate');
  assert.match(result.reasons[0], /status_snapshot_stale_or_expired/);
});

test('impossible calendar dates in UTC timestamps are rejected', async () => {
  const f = await fixture();
  const malformed = { ...f.receipt, issued_at: '2026-02-31T12:00:00Z' };
  assert.throws(() => validateReferenceReceiptPayload(malformed), /timestamps_invalid/);
});

test('evidence commitment requires a secret 32-byte salt', () => {
  assert.throws(
    () => createEvidenceCommitment(encryptedPacket(), manifest(), Buffer.alloc(16), VAULT_PASSPHRASE),
    /requires_32_byte_secret_salt/
  );
});
