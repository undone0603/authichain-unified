// SPDX-License-Identifier: Apache-2.0
// Offline investigator decision, aggregate receipt, and status verification.
// This software checks the structure and signatures of a verifier's decision.
// It does not perform identity checks, interviews, notarial acts, or fact-finding.

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  createDecipheriv,
  generateKeyPairSync,
  scryptSync,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';

export const REFERENCE_DECISION_SCHEMA =
  'https://authichain.com/schemas/investigator-reference-decision/v1';
export const REFERENCE_RECEIPT_SCHEMA =
  'https://authichain.com/schemas/reference-validation-receipt/v1';
export const REFERENCE_STATUS_SCHEMA =
  'https://authichain.com/schemas/reference-receipt-status/v1';
export const REFERENCE_RECEIPT_TYP = 'AC-REFERENCE-VALIDATION+JWS';
export const REFERENCE_STATUS_TYP = 'AC-REFERENCE-STATUS+JWS';
export const REFERENCE_VALIDATION_CHECKS = Object.freeze([
  'identity-resolved',
  'distinct-person-confirmed',
  'separate-independent-submissions-confirmed',
  'investigator-findings-affidavit-notarized',
  'first-hand-knowledge-confirmed',
  'relationship-basis-confirmed',
  'consent-confirmed',
  'supporting-evidence-reviewed',
]);
export const REFERENCE_RECEIPT_LIMITATIONS = Object.freeze([
  'does-not-prove-underlying-claim-truth',
  'does-not-certify-performance',
  'does-not-establish-procurement-eligibility',
]);
export const MAX_RECEIPT_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000;
export const MAX_STATUS_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const VAULT_MAGIC = Buffer.from('ACV1');

const DECISION_ATTESTATION_KEYS = [
  'identity_resolved',
  'distinct_person_confirmed',
  'separate_independent_submission_confirmed',
  'first_hand_knowledge_confirmed',
  'relationship_basis_confirmed',
  'consent_confirmed',
  'supporting_evidence_reviewed',
  'relationship_basis',
];
const RELATIONSHIP_BASES = ['client', 'professional', 'observer'];

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
     Object.getPrototypeOf(value) === null);
}

function exactKeys(value, expected, label) {
  if (!isPlainRecord(value)) throw new Error(label + '.must_be_object');
  const allowed = new Set(expected);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(label + '.unexpected_field:' + key);
  }
  for (const key of expected) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw new Error(label + '.missing_field:' + key);
    }
  }
}

function validIdentifier(value) {
  return typeof value === 'string' && value.trim().length > 0 &&
    /^(https:\/\/|did:|urn:)[^\s]+$/.test(value);
}

function validIsoUtc(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) ||
      Number.isNaN(Date.parse(value))) return false;
  return validDate(value.slice(0, 10));
}
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function assertTrue(value, path) {
  if (value !== true) throw new Error(path + '.must_be_true');
}

export function canonicalJson(value, seen = new WeakSet()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonical_json.non_finite_number');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new Error('canonical_json.circular_reference');
    seen.add(value);
    const result = '[' + value.map(item => canonicalJson(item, seen)).join(',') + ']';
    seen.delete(value);
    return result;
  }
  if (isPlainRecord(value)) {
    if (seen.has(value)) throw new Error('canonical_json.circular_reference');
    seen.add(value);
    const fields = Object.keys(value).sort().map(key => {
      if (value[key] === undefined) throw new Error('canonical_json.undefined_value');
      return JSON.stringify(key) + ':' + canonicalJson(value[key], seen);
    });
    seen.delete(value);
    return '{' + fields.join(',') + '}';
  }
  throw new Error('canonical_json.unsupported_value');
}

export function sha256Hex(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('sha256.input_must_be_bytes');
  return createHash('sha256').update(bytes).digest('hex');
}

export function validateInvestigatorDecision(input) {
  exactKeys(input, [
    'schema',
    'version',
    'case_ref',
    'completed_at',
    'attestations',
    'source_independence',
    'verifier_independence',
    'notarization',
  ], 'decision');

  if (input.schema !== REFERENCE_DECISION_SCHEMA) throw new Error('decision.schema_unsupported');
  if (input.version !== '1.0') throw new Error('decision.version_unsupported');
  if (typeof input.case_ref !== 'string' ||
      !/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.case_ref)) {
    throw new Error('decision.case_ref_invalid');
  }
  if (!validIsoUtc(input.completed_at)) throw new Error('decision.completed_at_invalid');
  if (!Array.isArray(input.attestations) || input.attestations.length !== 3) {
    throw new Error('decision.requires_exactly_three_attestations');
  }

  input.attestations.forEach((attestation, index) => {
    const label = 'decision.attestations[' + index + ']';
    exactKeys(attestation, DECISION_ATTESTATION_KEYS, label);
    for (const key of DECISION_ATTESTATION_KEYS.slice(0, 7)) {
      assertTrue(attestation[key], label + '.' + key);
    }
    if (!RELATIONSHIP_BASES.includes(attestation.relationship_basis)) {
      throw new Error(label + '.relationship_basis_invalid');
    }
  });

  exactKeys(input.source_independence, [
    'separate_interviews_completed',
    'cross_attestor_contact_assessed',
    'shared_drafting_and_coaching_assessed',
    'coercion_and_pressure_assessed',
    'common_incentives_and_dependencies_assessed',
    'common_evidence_sources_assessed',
    'no_material_dependency_found',
  ], 'decision.source_independence');
  for (const key of Object.keys(input.source_independence)) {
    assertTrue(input.source_independence[key], 'decision.source_independence.' + key);
  }

  exactKeys(input.verifier_independence, [
    'independent_of_beneficiary',
    'independent_of_authichain_operator',
    'conflict_review',
  ], 'decision.verifier_independence');
  assertTrue(input.verifier_independence.independent_of_beneficiary,
    'decision.verifier_independence.independent_of_beneficiary');
  assertTrue(input.verifier_independence.independent_of_authichain_operator,
    'decision.verifier_independence.independent_of_authichain_operator');
  if (input.verifier_independence.conflict_review !== 'clear') {
    throw new Error('decision.verifier_conflict_not_clear');
  }

  exactKeys(input.notarization, [
    'investigator_and_notary_are_distinct',
    'notary_identity_and_commission_verified',
    'notary_conflict_review_clear',
    'jurat_complete',
    'act_date',
  ], 'decision.notarization');
  for (const key of [
    'investigator_and_notary_are_distinct',
    'notary_identity_and_commission_verified',
    'notary_conflict_review_clear',
    'jurat_complete',
  ]) {
    assertTrue(input.notarization[key], 'decision.notarization.' + key);
  }
  if (!validDate(input.notarization.act_date)) {
    throw new Error('decision.notarization.act_date_invalid');
  }

  return input;
}

export function validateReferenceReceiptPayload(input) {
  exactKeys(input, [
    'schema', 'version', 'type', 'receipt_id', 'issuer', 'issued_at',
    'expires_at', 'time_assurance', 'claim', 'evidence_commitment',
    'confidential_verifier', 'limitations',
  ], 'receipt');
  if (input.schema !== REFERENCE_RECEIPT_SCHEMA) throw new Error('receipt.schema_unsupported');
  if (input.version !== '1.0' || input.type !== 'AuthiChainReferenceValidationReceipt') {
    throw new Error('receipt.version_or_type_invalid');
  }
  if (typeof input.receipt_id !== 'string' ||
      !/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.receipt_id)) {
    throw new Error('receipt.receipt_id_invalid');
  }
  exactKeys(input.issuer, ['id', 'key_id'], 'receipt.issuer');
  if (!validIdentifier(input.issuer.id) || typeof input.issuer.key_id !== 'string' ||
      !input.issuer.key_id.trim()) throw new Error('receipt.issuer_invalid');
  if (!validIsoUtc(input.issued_at) || !validIsoUtc(input.expires_at)) {
    throw new Error('receipt.timestamps_invalid');
  }
  if (Date.parse(input.expires_at) <= Date.parse(input.issued_at) ||
      Date.parse(input.expires_at) - Date.parse(input.issued_at) > MAX_RECEIPT_LIFETIME_MS) {
    throw new Error('receipt.lifetime_invalid');
  }
  if (input.time_assurance !== 'issuer-signed-time-only') {
    throw new Error('receipt.time_assurance_invalid');
  }

  exactKeys(input.claim, [
    'type', 'required_count', 'validated_count', 'reference_basis', 'distinctness', 'checks',
  ], 'receipt.claim');
  if (input.claim.type !== 'three-independent-human-attestations' ||
      input.claim.required_count !== 3 || input.claim.validated_count !== 3) {
    throw new Error('receipt.requires_three_validated_attestations');
  }
  if (!['client', 'professional', 'observer', 'mixed'].includes(input.claim.reference_basis)) {
    throw new Error('receipt.reference_basis_invalid');
  }
  if (input.claim.distinctness !== 'three-distinct-natural-persons-confirmed') {
    throw new Error('receipt.distinctness_not_confirmed');
  }
  if (!Array.isArray(input.claim.checks) ||
      input.claim.checks.length !== REFERENCE_VALIDATION_CHECKS.length ||
      new Set(input.claim.checks).size !== REFERENCE_VALIDATION_CHECKS.length ||
      REFERENCE_VALIDATION_CHECKS.some(check => !input.claim.checks.includes(check))) {
    throw new Error('receipt.checks_incomplete_or_invalid');
  }

  exactKeys(input.evidence_commitment, ['algorithm', 'scheme', 'digest', 'salt_bytes'],
    'receipt.evidence_commitment');
  if (input.evidence_commitment.algorithm !== 'SHA-256' ||
      input.evidence_commitment.scheme !== 'sha256-secret-salt-v1' ||
      typeof input.evidence_commitment.digest !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(input.evidence_commitment.digest) ||
      input.evidence_commitment.salt_bytes !== 32) {
    throw new Error('receipt.evidence_commitment_invalid');
  }

  exactKeys(input.confidential_verifier, [
    'verifier_id', 'access_mode', 'public_disclosure', 'disclosure_policy', 'identity_release_policy',
  ], 'receipt.confidential_verifier');
  if (input.confidential_verifier.verifier_id !== input.issuer.id ||
      input.confidential_verifier.access_mode !== 'authenticated-recipient-request' ||
      input.confidential_verifier.public_disclosure !== 'aggregate-only' ||
      input.confidential_verifier.disclosure_policy !== 'minimum-necessary' ||
      input.confidential_verifier.identity_release_policy !== 'per-attestor-consent-or-compelled-process') {
    throw new Error('receipt.confidential_verifier_policy_invalid');
  }
  if (!Array.isArray(input.limitations) ||
      input.limitations.length !== REFERENCE_RECEIPT_LIMITATIONS.length ||
      REFERENCE_RECEIPT_LIMITATIONS.some(item => !input.limitations.includes(item)) ||
      new Set(input.limitations).size !== REFERENCE_RECEIPT_LIMITATIONS.length) {
    throw new Error('receipt.limitations_invalid');
  }
  return input;
}

function authenticateEvidenceVaultPacket(encryptedEvidencePacket, passphrase) {
  if (!(encryptedEvidencePacket instanceof Uint8Array) || encryptedEvidencePacket.length <= 48 ||
      !Buffer.from(encryptedEvidencePacket).subarray(0, 4).equals(VAULT_MAGIC)) {
    throw new Error('evidence_packet.must_be_acv_vault_bytes');
  }
  if (typeof passphrase !== 'string' || passphrase.length < 16) {
    throw new Error('evidence_vault_passphrase_requires_16_characters');
  }
  const packet = Buffer.from(encryptedEvidencePacket);
  const salt = packet.subarray(4, 20);
  const iv = packet.subarray(20, 32);
  const tag = packet.subarray(32, 48);
  const ciphertext = packet.subarray(48);
  const key = scryptSync(passphrase, salt, 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 128 * 1024 * 1024,
  });
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(VAULT_MAGIC);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    plaintext.fill(0);
    return true;
  } catch {
    throw new Error('evidence_packet_authentication_failed');
  } finally {
    key.fill(0);
  }
}

export function createEvidenceCommitment(
  encryptedEvidencePacket,
  notarizedManifest,
  secretSalt,
  vaultPassphrase
) {
  authenticateEvidenceVaultPacket(encryptedEvidencePacket, vaultPassphrase);
  if (!(secretSalt instanceof Uint8Array) || secretSalt.length !== 32) {
    throw new Error('evidence_commitment.requires_32_byte_secret_salt');
  }
  const manifest = validateNotarialManifestShape(notarizedManifest);
  const packetDigest = 'sha256:' + sha256Hex(encryptedEvidencePacket);
  const commitmentInput = canonicalJson({
    encrypted_packet_digest: packetDigest,
    notarial_manifest: manifest,
  });
  const digest = createHash('sha256')
    .update(Buffer.from(secretSalt))
    .update(Buffer.from(commitmentInput, 'utf8'))
    .digest('hex');
  return {
    algorithm: 'SHA-256',
    scheme: 'sha256-secret-salt-v1',
    digest: 'sha256:' + digest,
    salt_bytes: 32,
  };
}

function validateNotarialManifestShape(input) {
  exactKeys(input, [
    'schema', 'version', 'jurisdiction', 'act_type', 'act_date',
    'notarized_instrument_sha256',
  ], 'notarial_manifest');
  if (input.schema !== 'https://authichain.com/schemas/notarial-evidence-manifest/v1' ||
      input.version !== '1.0' || input.jurisdiction !== 'US-MI' ||
      input.act_type !== 'jurat' || !validDate(input.act_date) ||
      typeof input.notarized_instrument_sha256 !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(input.notarized_instrument_sha256)) {
    throw new Error('notarial_manifest.invalid');
  }
  return input;
}

export function buildReferenceReceipt(decisionInput, issuerId, keyId, options = {}) {
  const decision = validateInvestigatorDecision(decisionInput);
  if (!validIdentifier(issuerId)) throw new Error('issuer_id.invalid');
  if (typeof keyId !== 'string' || !keyId.trim()) throw new Error('key_id.required');

  const evidencePacket = options.evidencePacket;
  const secretSalt = options.secretSalt;
  const notarizedManifest = validateNotarialManifestShape(options.notarizedManifest);
  const notarizedInstrument = options.notarizedInstrument;
  if (!(notarizedInstrument instanceof Uint8Array) || notarizedInstrument.length === 0) {
    throw new Error('notarized_instrument.must_be_nonempty_bytes');
  }
  if ('sha256:' + sha256Hex(notarizedInstrument) !== notarizedManifest.notarized_instrument_sha256) {
    throw new Error('notarized_instrument_digest_mismatch');
  }
  if (notarizedManifest.act_date !== decision.notarization.act_date) {
    throw new Error('notarial_act_date_does_not_match_decision');
  }
  const commitment = createEvidenceCommitment(
    evidencePacket,
    notarizedManifest,
    secretSalt,
    options.vaultPassphrase
  );
  const expiresDays = options.expiresDays ?? 90;
  const issuedAtMs = options.now ?? Date.now();
  if (Date.parse(decision.completed_at) > issuedAtMs + 5 * 60 * 1000) {
    throw new Error('decision.completed_at_is_in_future');
  }
  if (Date.parse(decision.completed_at) < Date.parse(decision.notarization.act_date + 'T00:00:00.000Z')) {
    throw new Error('decision_completed_before_notarial_act');
  }
  if (!Number.isInteger(expiresDays) || expiresDays < 1 || expiresDays > 180) {
    throw new Error('receipt.expires_days_out_of_range');
  }
  const relationshipBases = new Set(decision.attestations.map(item => item.relationship_basis));
  const referenceBasis = relationshipBases.size === 1 ? [...relationshipBases][0] : 'mixed';
  const receipt = {
    schema: REFERENCE_RECEIPT_SCHEMA,
    version: '1.0',
    type: 'AuthiChainReferenceValidationReceipt',
    receipt_id: 'urn:uuid:' + randomUUID(),
    issuer: { id: issuerId, key_id: keyId },
    issued_at: new Date(issuedAtMs).toISOString(),
    expires_at: new Date(issuedAtMs + expiresDays * 24 * 60 * 60 * 1000).toISOString(),
    time_assurance: 'issuer-signed-time-only',
    claim: {
      type: 'three-independent-human-attestations',
      required_count: 3,
      validated_count: 3,
      reference_basis: referenceBasis,
      distinctness: 'three-distinct-natural-persons-confirmed',
      checks: [...REFERENCE_VALIDATION_CHECKS],
    },
    evidence_commitment: commitment,
    confidential_verifier: {
      verifier_id: issuerId,
      access_mode: 'authenticated-recipient-request',
      public_disclosure: 'aggregate-only',
      disclosure_policy: 'minimum-necessary',
      identity_release_policy: 'per-attestor-consent-or-compelled-process',
    },
    limitations: [...REFERENCE_RECEIPT_LIMITATIONS],
  };
  return validateReferenceReceiptPayload(receipt);
}

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

function parseCompactJws(jws, expectedType) {
  if (typeof jws !== 'string') throw new Error('jws.must_be_string');
  const parts = jws.split('.');
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) throw new Error('jws.compact_format_invalid');
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    throw new Error('jws.json_invalid');
  }
  exactKeys(header, ['alg', 'kid', 'typ'], 'jws.header');
  if (header.alg !== 'EdDSA' || header.typ !== expectedType || typeof header.kid !== 'string') {
    throw new Error('jws.protected_header_not_allowed');
  }
  return { parts, header, payload, signingInput: parts[0] + '.' + parts[1] };
}

export function signJws(payload, privateKeyPem, passphrase, keyId, typ = REFERENCE_RECEIPT_TYP) {
  if (typeof keyId !== 'string' || !keyId.trim()) throw new Error('key_id.required');
  const privateKey = createPrivateKey({ key: privateKeyPem, format: 'pem', passphrase });
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('signing_key.must_be_ed25519');
  const protectedHeader = { alg: 'EdDSA', kid: keyId, typ };
  const protectedPart = b64url(canonicalJson(protectedHeader));
  const payloadPart = b64url(canonicalJson(payload));
  const signingInput = protectedPart + '.' + payloadPart;
  const signature = cryptoSign(null, Buffer.from(signingInput), privateKey);
  return signingInput + '.' + signature.toString('base64url');
}

export function verifyJwsSignature(jws, publicKeyPem, expectedType) {
  const parsed = parseCompactJws(jws, expectedType);
  const publicKey = createPublicKey(publicKeyPem);
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('verification_key.must_be_ed25519');
  const valid = cryptoVerify(
    null,
    Buffer.from(parsed.signingInput),
    publicKey,
    Buffer.from(parsed.parts[2], 'base64url')
  );
  if (!valid) throw new Error('jws.signature_invalid');
  return { ...parsed, publicKey };
}

export function publicKeyId(publicKeyPem) {
  const key = createPublicKey(publicKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('public_key.must_be_ed25519');
  return 'sha256:' + sha256Hex(key.export({ type: 'spki', format: 'der' }));
}

export function buildStatusPayload(receipt, status, now = Date.now(), reasonCode = 'administrative-review') {
  validateReferenceReceiptPayload(receipt);
  if (!['active', 'revoked', 'unknown'].includes(status)) throw new Error('status.invalid');
  if (!['initial-issue', 'withdrawal', 'verification-error', 'key-compromise',
        'administrative-review', 'unknown'].includes(reasonCode)) {
    throw new Error('status.reason_code_invalid');
  }
  return {
    schema: REFERENCE_STATUS_SCHEMA,
    version: '1.0',
    type: 'AuthiChainReferenceReceiptStatus',
    receipt_id: receipt.receipt_id,
    issuer: receipt.issuer,
    status,
    reason_code: reasonCode,
    checked_at: new Date(now).toISOString(),
    valid_until: new Date(now + MAX_STATUS_LIFETIME_MS).toISOString(),
  };
}

function validateStatusPayload(input) {
  exactKeys(input, [
    'schema', 'version', 'type', 'receipt_id', 'issuer', 'status',
    'reason_code', 'checked_at', 'valid_until',
  ], 'status');
  if (input.schema !== REFERENCE_STATUS_SCHEMA || input.version !== '1.0' ||
      input.type !== 'AuthiChainReferenceReceiptStatus') throw new Error('status.schema_invalid');
  if (!/^urn:uuid:[0-9a-f-]{36}$/i.test(input.receipt_id)) throw new Error('status.receipt_id_invalid');
  exactKeys(input.issuer, ['id', 'key_id'], 'status.issuer');
  if (!validIdentifier(input.issuer.id) || typeof input.issuer.key_id !== 'string' ||
      !input.issuer.key_id) throw new Error('status.issuer_invalid');
  if (!['active', 'revoked', 'unknown'].includes(input.status)) throw new Error('status.state_invalid');
  if (!['initial-issue', 'withdrawal', 'verification-error', 'key-compromise',
        'administrative-review', 'unknown'].includes(input.reason_code)) {
    throw new Error('status.reason_code_invalid');
  }
  if (!validIsoUtc(input.checked_at) || !validIsoUtc(input.valid_until) ||
      Date.parse(input.valid_until) <= Date.parse(input.checked_at) ||
      Date.parse(input.valid_until) - Date.parse(input.checked_at) > MAX_STATUS_LIFETIME_MS) {
    throw new Error('status.validity_window_invalid');
  }
  return input;
}

function validateTrustedRegistry(registry) {
  exactKeys(registry, ['schema', 'version', 'keys'], 'trusted_registry');
  if (registry.schema !== 'https://authichain.com/schemas/reference-trusted-keys/v1' ||
      registry.version !== '1.0' || !Array.isArray(registry.keys)) {
    throw new Error('trusted_registry.invalid');
  }
  return registry.keys;
}

export function verifyReferenceReceiptBundle(receiptJws, statusJws, trustedRegistry, options = {}) {
  const now = options.now ?? Date.now();
  let keys;
  try {
    keys = validateTrustedRegistry(trustedRegistry);
  } catch (error) {
    return { valid: false, decision: 'indeterminate', reasons: [error.message] };
  }

  let receiptParsed;
  try {
    receiptParsed = parseCompactJws(receiptJws, REFERENCE_RECEIPT_TYP);
  } catch (error) {
    return { valid: false, decision: 'indeterminate', reasons: [error.message] };
  }
  const matches = keys.filter(item => item && item.key_id === receiptParsed.header.kid);
  if (matches.length !== 1) {
    return { valid: false, decision: 'indeterminate',
      reasons: [matches.length ? 'trusted_key_ambiguous' : 'trusted_key_not_found'] };
  }
  const trusted = matches[0];
  try {
    exactKeys(trusted, [
      'issuer_id', 'key_id', 'public_key_pem', 'status', 'independent', 'permitted_purposes',
    ], 'trusted_key');
  } catch (error) {
    return { valid: false, decision: 'indeterminate', reasons: [error.message] };
  }
  if (trusted.status !== 'trusted' || trusted.independent !== true ||
      !Array.isArray(trusted.permitted_purposes) ||
      !trusted.permitted_purposes.includes('human-reference-validation')) {
    return { valid: false, decision: 'indeterminate', reasons: ['verifier_not_independently_trusted_for_purpose'] };
  }
  try {
    if (publicKeyId(trusted.public_key_pem) !== trusted.key_id) {
      return { valid: false, decision: 'indeterminate', reasons: ['trusted_key_fingerprint_mismatch'] };
    }
  } catch {
    return { valid: false, decision: 'indeterminate', reasons: ['trusted_public_key_invalid'] };
  }

  let receipt;
  try {
    const verified = verifyJwsSignature(receiptJws, trusted.public_key_pem, REFERENCE_RECEIPT_TYP);
    if (verified.header.kid !== trusted.key_id) throw new Error('receipt.key_id_mismatch');
    receipt = validateReferenceReceiptPayload(verified.payload);
  } catch (error) {
    return { valid: false, decision: 'indeterminate', reasons: [error.message] };
  }
  if (receipt.issuer.id !== trusted.issuer_id || receipt.issuer.key_id !== trusted.key_id) {
    return { valid: false, decision: 'indeterminate', reasons: ['receipt_issuer_not_trusted'] };
  }
  if (Date.parse(receipt.issued_at) > now + 5 * 60 * 1000) {
    return { valid: false, decision: 'indeterminate', reasons: ['receipt_issued_in_future'] };
  }
  if (Date.parse(receipt.expires_at) <= now) {
    return { valid: false, decision: 'expired', reasons: ['receipt_expired'], receipt };
  }

  let status;
  try {
    const verifiedStatus = verifyJwsSignature(statusJws, trusted.public_key_pem, REFERENCE_STATUS_TYP);
    if (verifiedStatus.header.kid !== trusted.key_id) throw new Error('status.key_id_mismatch');
    status = validateStatusPayload(verifiedStatus.payload);
  } catch (error) {
    return { valid: false, decision: 'indeterminate', reasons: [error.message], receipt };
  }
  if (status.issuer.id !== receipt.issuer.id || status.issuer.key_id !== receipt.issuer.key_id ||
      status.receipt_id !== receipt.receipt_id) {
    return { valid: false, decision: 'indeterminate', reasons: ['status_not_bound_to_receipt'], receipt };
  }
  if (Date.parse(status.checked_at) < Date.parse(receipt.issued_at) ||
      Date.parse(status.checked_at) > now + 60 * 1000 ||
      Date.parse(status.valid_until) <= now ||
      now - Date.parse(status.checked_at) > MAX_STATUS_LIFETIME_MS) {
    return { valid: false, decision: 'indeterminate', reasons: ['status_snapshot_stale_or_expired'], receipt };
  }
  if (status.status !== 'active') {
    return { valid: false, decision: status.status === 'revoked' ? 'revoked' : 'indeterminate',
      reasons: ['receipt_status_' + status.status], receipt, status };
  }
  return {
    valid: true,
    decision: 'verified',
    reasons: [],
    receipt,
    status,
    verifier_independence: 'confirmed-by-caller-supplied-trust-registry',
  };
}

export function createVerifierKeyPair(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 16) {
    throw new Error('key_passphrase_requires_16_characters');
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  const privateKeyPem = privateKey.export({
    type: 'pkcs8',
    format: 'pem',
    cipher: 'aes-256-cbc',
    passphrase,
  });
  return {
    public_key_pem: publicKeyPem,
    encrypted_private_key_pem: privateKeyPem,
    key_id: publicKeyId(publicKeyPem),
  };
}

