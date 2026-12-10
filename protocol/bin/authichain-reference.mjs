#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Local/offline runtime for independent human-reference receipt issuance.
// It never uploads files or sends mail. Sensitive inputs stay on the operator's machine.

import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  scryptSync,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto';
import { readFileSync as readFs, writeFileSync } from 'node:fs';
import {
  createNotarialEvidenceManifest,
  validateNotarialEvidenceManifest,
  verifyNotarialEvidenceInstrument,
} from '../notarial-evidence.mjs';
import {
  VAULT_MAGIC,
  buildReferenceReceipt,
  buildStatusPayload,
  createVerifierKeyPair,
  publicKeyId,
  signJws,
  validateReferenceReceiptPayload,
  verifyJwsSignature,
  verifyReferenceReceiptBundle,
} from '../reference-validation.mjs';

const HELP = `AuthiChain Independent Reference Verification Kit (offline runtime)

Commands:
  keygen --issuer-id <URL|DID|URN> --private-key-out <file> --candidate-key-out <file> --passphrase-env <NAME>
  manifest --affidavit <file> --act-date YYYY-MM-DD --out <manifest.json>
  vault seal --input <file> --out <file.acv> --passphrase-env <NAME>
  vault open --input <file.acv> --out <file> --passphrase-env <NAME>
  issue --decision <decision.json> --evidence-packet <file.acv> --vault-passphrase-env <NAME>
        --affidavit <file> --manifest <manifest.json> --private-key <file>
        --key-passphrase-env <NAME> --salt-env <NAME> --issuer-id <URL|DID|URN>
        --receipt-out <receipt.jws> --status-out <status.jws>
  status --receipt <receipt.jws> --state active|revoked|unknown --private-key <file>
         --key-passphrase-env <NAME> --out <status.jws> [--reason-code <code>]
  verify --receipt <receipt.jws> --status <status.jws> --trusted-keys <trusted-keys.json>

Key and salt values are read from environment variables; they are never accepted as command-line values.
All commands are local. No service, account, telemetry, or network access is used.
`;

function parseArgs(args) {
  const values = {};
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) throw new Error('unexpected_argument:' + token);
    const key = token.slice(2);
    if (!key || Object.prototype.hasOwnProperty.call(values, key)) {
      throw new Error('duplicate_or_empty_option:' + key);
    }
    if (i + 1 >= args.length || args[i + 1].startsWith('--')) {
      throw new Error('missing_value_for_option:' + key);
    }
    values[key] = args[++i];
  }
  return values;
}

function required(options, key) {
  const value = options[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error('required_option_missing:--' + key);
  return value;
}

function secretFromEnv(name, minLength = 1) {
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) throw new Error('invalid_environment_variable_name');
  const value = process.env[name];
  if (typeof value !== 'string' || value.length < minLength) {
    throw new Error('required_secret_environment_variable_missing_or_too_short:' + name);
  }
  return value;
}

function readJson(path) {
  try {
    return JSON.parse(readFs(path, 'utf8'));
  } catch (error) {
    throw new Error('json_read_failed:' + path + ':' + error.message);
  }
}

function writeExclusive(path, data, mode = 0o600) {
  try {
    writeFileSync(path, data, { flag: 'wx', mode });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('refusing_to_overwrite_existing_file:' + path);
    throw error;
  }
}

function writeJsonExclusive(path, value, mode = 0o600) {
  writeExclusive(path, JSON.stringify(value, null, 2) + '\n', mode);
}

function deriveKey(privatePem, passphrase) {
  const privateKey = createPrivateKey({ key: privatePem, format: 'pem', passphrase });
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('private_key_must_be_ed25519');
  const publicKeyPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
  return { privateKey, publicKeyPem, keyId: publicKeyId(publicKeyPem) };
}

function getScryptKey(passphrase, salt) {
  if (typeof passphrase !== 'string' || passphrase.length < 16) {
    throw new Error('vault_passphrase_requires_16_characters');
  }
  return scryptSync(passphrase, salt, 32, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 128 * 1024 * 1024,
  });
}

function isVaultPacket(bytes) {
  return Buffer.isBuffer(bytes) && bytes.length > 48 &&
    bytes.subarray(0, 4).equals(VAULT_MAGIC);
}

function sealBytes(plaintext, passphrase) {
  if (!Buffer.isBuffer(plaintext) || plaintext.length === 0) throw new Error('vault_input_must_be_nonempty');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = getScryptKey(passphrase, salt);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(VAULT_MAGIC);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([VAULT_MAGIC, salt, iv, tag, ciphertext]);
}

function openBytes(packet, passphrase) {
  if (!isVaultPacket(packet)) throw new Error('vault_packet_header_invalid');
  const salt = packet.subarray(4, 20);
  const iv = packet.subarray(20, 32);
  const tag = packet.subarray(32, 48);
  const ciphertext = packet.subarray(48);
  const key = getScryptKey(passphrase, salt);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(VAULT_MAGIC);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('vault_authentication_failed_wrong_passphrase_or_modified_packet');
  }
}

function commandKeygen(options) {
  const issuerId = required(options, 'issuer-id');
  const passphrase = secretFromEnv(required(options, 'passphrase-env'), 16);
  const keys = createVerifierKeyPair(passphrase);
  const candidate = {
    schema: 'https://authichain.com/schemas/reference-trusted-key-candidate/v1',
    version: '1.0',
    issuer_id: issuerId,
    key_id: keys.key_id,
    public_key_pem: keys.public_key_pem,
    status: 'untrusted',
    independent: false,
    permitted_purposes: [],
    note: 'Candidate key only. A separate trust authority/recipient must authenticate key control and independently approve the verifier and purpose before changing trust fields.',
  };
  writeExclusive(required(options, 'private-key-out'), keys.encrypted_private_key_pem, 0o600);
  writeJsonExclusive(required(options, 'candidate-key-out'), candidate, 0o644);
  console.log(JSON.stringify({
    created: true,
    key_id: keys.key_id,
    private_key: 'written encrypted; keep offline and never commit',
    candidate_record: 'untrusted; requires independent review before use',
  }, null, 2));
}

function commandManifest(options) {
  const bytes = readFs(required(options, 'affidavit'));
  const manifest = createNotarialEvidenceManifest(bytes, required(options, 'act-date'));
  writeJsonExclusive(required(options, 'out'), manifest, 0o600);
  console.log(JSON.stringify({ created: true, instrument_digest: manifest.notarized_instrument_sha256 }, null, 2));
}

function commandVault(action, options) {
  const passphrase = secretFromEnv(required(options, 'passphrase-env'), 16);
  const input = readFs(required(options, 'input'));
  const output = required(options, 'out');
  if (action === 'seal') {
    if (isVaultPacket(input)) throw new Error('input_already_looks_like_vault_packet');
    const packet = sealBytes(input, passphrase);
    writeExclusive(output, packet, 0o600);
    console.log(JSON.stringify({ sealed: true, bytes: packet.length, algorithm: 'AES-256-GCM', key_derivation: 'scrypt' }, null, 2));
    return;
  }
  if (action === 'open') {
    const plaintext = openBytes(input, passphrase);
    writeExclusive(output, plaintext, 0o600);
    console.log(JSON.stringify({ opened: true, bytes: plaintext.length, output_permissions: '0600' }, null, 2));
    return;
  }
  throw new Error('vault_action_must_be_seal_or_open');
}

function commandIssue(options) {
  const decision = readJson(required(options, 'decision'));
  const evidencePacket = readFs(required(options, 'evidence-packet'));
  if (!isVaultPacket(evidencePacket)) {
    throw new Error('evidence_packet_must_be_sealed_acv_vault_file');
  }
  const vaultPassphrase = secretFromEnv(required(options, 'vault-passphrase-env'), 16);
  const authenticatedPlaintext = openBytes(evidencePacket, vaultPassphrase);
  authenticatedPlaintext.fill(0);
  const affidavit = readFs(required(options, 'affidavit'));
  const manifest = validateNotarialEvidenceManifest(readJson(required(options, 'manifest')));
  const manifestResult = verifyNotarialEvidenceInstrument(manifest, affidavit);
  if (!manifestResult.valid) throw new Error('notarized_affidavit_integrity_check_failed:' + manifestResult.reason);
  if (manifest.act_date !== decision.notarization?.act_date) {
    throw new Error('notarial_act_date_does_not_match_investigator_decision');
  }

  const saltHex = secretFromEnv(required(options, 'salt-env'), 64);
  if (!/^[a-fA-F0-9]{64}$/.test(saltHex)) throw new Error('evidence_salt_must_be_32_bytes_hex');
  const salt = Buffer.from(saltHex, 'hex');

  const privatePem = readFs(required(options, 'private-key'), 'utf8');
  const passphrase = secretFromEnv(required(options, 'key-passphrase-env'), 16);
  const key = deriveKey(privatePem, passphrase);
  const issuerId = required(options, 'issuer-id');
  const receipt = buildReferenceReceipt(decision, issuerId, key.keyId, {
    expiresDays: options['expires-days'] ? Number(options['expires-days']) : 90,
    evidencePacket,
    secretSalt: salt,
    notarizedManifest: manifest,
    notarizedInstrument: affidavit,
  });
  salt.fill(0);
  const receiptJws = signJws(receipt, privatePem, passphrase, key.keyId);
  const statusPayload = buildStatusPayload(receipt, 'active', Date.now(), 'initial-issue');
  const statusJws = signJws(statusPayload, privatePem, passphrase, key.keyId, 'AC-REFERENCE-STATUS+JWS');

  writeExclusive(required(options, 'receipt-out'), receiptJws + '\n', 0o644);
  writeExclusive(required(options, 'status-out'), statusJws + '\n', 0o644);
  console.log(JSON.stringify({
    issued: true,
    receipt_id: receipt.receipt_id,
    issuer_id: issuerId,
    key_id: key.keyId,
    validated_count: 3,
    reference_basis: receipt.claim.reference_basis,
    expires_at: receipt.expires_at,
    status_snapshot_valid_until: statusPayload.valid_until,
    privacy: 'aggregate-only; no participant identity fields',
  }, null, 2));
}

function commandStatus(options) {
  if (options.state === 'active') throw new Error('reactivation_requires_new_receipt_and_full_review');
  const receiptJws = readFs(required(options, 'receipt'), 'utf8').trim();
  const privatePem = readFs(required(options, 'private-key'), 'utf8');
  const passphrase = secretFromEnv(required(options, 'key-passphrase-env'), 16);
  const key = deriveKey(privatePem, passphrase);
  const receipt = validateReferenceReceiptPayload(
    verifyJwsSignature(receiptJws, key.publicKeyPem, 'AC-REFERENCE-VALIDATION+JWS').payload
  );
  if (receipt.issuer?.key_id !== key.keyId) throw new Error('private_key_does_not_match_receipt_issuer');
  const status = buildStatusPayload(
    receipt,
    required(options, 'state'),
    Date.now(),
    options['reason-code'] || 'administrative-review'
  );
  const signed = signJws(status, privatePem, passphrase, key.keyId, 'AC-REFERENCE-STATUS+JWS');
  writeExclusive(required(options, 'out'), signed + '\n', 0o644);
  console.log(JSON.stringify({ created: true, receipt_id: receipt.receipt_id, status: status.status, valid_until: status.valid_until }, null, 2));
}

function commandVerify(options) {
  const receipt = readFs(required(options, 'receipt'), 'utf8').trim();
  const status = readFs(required(options, 'status'), 'utf8').trim();
  const trustedKeys = readJson(required(options, 'trusted-keys'));
  const result = verifyReferenceReceiptBundle(receipt, status, trustedKeys);
  console.log(JSON.stringify({
    valid: result.valid,
    decision: result.decision,
    reasons: result.reasons,
    verifier_independence: result.verifier_independence || 'not-confirmed',
    receipt_id: result.receipt?.receipt_id,
    issuer_id: result.receipt?.issuer.id,
    validated_count: result.receipt?.claim.validated_count,
    reference_basis: result.receipt?.claim.reference_basis,
    status: result.status?.status,
    status_checked_at: result.status?.checked_at,
    status_valid_until: result.status?.valid_until,
    note: 'Independence is only as trustworthy as the caller-supplied, independently curated trusted-key registry. Status is a signed snapshot, not a live network query.',
  }, null, 2));
  if (!result.valid) process.exitCode = 1;
}

async function main() {
  const [command, subcommand, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    console.log(HELP);
    return;
  }
  const options = parseArgs(command === 'vault' ? rest : [subcommand, ...rest].filter(Boolean));
  switch (command) {
    case 'keygen': return commandKeygen(options);
    case 'manifest': return commandManifest(options);
    case 'vault': return commandVault(subcommand, options);
    case 'issue': return commandIssue(options);
    case 'status': return commandStatus(options);
    case 'verify': return commandVerify(options);
    default: throw new Error('unknown_command:' + command);
  }
}

main().catch(error => {
  console.error('reference-runtime-error:', error instanceof Error ? error.message : 'unknown_error');
  process.exitCode = 2;
});
