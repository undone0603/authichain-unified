// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(HERE, 'bin/authichain-reference.mjs');
const PASSPHRASE = 'test-only verifier key passphrase with sufficient length';
const VAULT_PASSPHRASE = 'test-only dossier vault passphrase with sufficient length';
const SALT = '7'.repeat(64);

function run(args, env, expected = 0) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: HERE,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 30_000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return result;
}

test('complete local lifecycle: keygen, vault, jurat manifest, issue, verify and revoke', () => {
  const workspace = mkdtempSync(join(tmpdir(), 'authichain-reference-kit-'));
  const privateDir = join(workspace, 'private');
  const releaseDir = join(workspace, 'release');
  mkdirSync(privateDir);
  mkdirSync(releaseDir);

  const privateKey = join(privateDir, 'verifier.pem');
  const candidateKey = join(privateDir, 'candidate-key.json');
  const rawDossier = join(privateDir, 'case-dossier.zip');
  const sealedDossier = join(privateDir, 'case-dossier.acv');
  const affidavit = join(privateDir, 'investigator-affidavit.pdf');
  const manifest = join(privateDir, 'notarial-manifest.json');
  const decision = join(privateDir, 'decision.json');
  const receipt = join(releaseDir, 'receipt.jws');
  const status = join(releaseDir, 'status.jws');
  const statusRevoked = join(releaseDir, 'status-revoked.jws');
  const openedDossier = join(privateDir, 'opened-dossier.zip');

  const env = {
    AUTHICHAIN_VERIFIER_KEY_PASSPHRASE: PASSPHRASE,
    AUTHICHAIN_EVIDENCE_VAULT_PASSPHRASE: VAULT_PASSPHRASE,
    AUTHICHAIN_REFERENCE_EVIDENCE_SALT_HEX: SALT,
  };

  try {
    writeFileSync(rawDossier, Buffer.from('synthetic confidential case dossier bytes'));
    writeFileSync(affidavit, Buffer.from('synthetic investigator findings affidavit with Michigan jurat'));
    const decisionFixture = JSON.parse(
      readFileSync(join(HERE, 'examples/reference-decision.synthetic.json'), 'utf8')
    );
    decisionFixture.completed_at = new Date().toISOString();
    decisionFixture.notarization.act_date = new Date().toISOString().slice(0, 10);
    writeFileSync(decision, JSON.stringify(decisionFixture));

    run([
      'keygen',
      '--issuer-id', 'https://verifier.example.test',
      '--private-key-out', privateKey,
      '--candidate-key-out', candidateKey,
      '--passphrase-env', 'AUTHICHAIN_VERIFIER_KEY_PASSPHRASE',
    ], env);
    const keyCandidate = JSON.parse(readFileSync(candidateKey, 'utf8'));
    assert.equal(keyCandidate.status, 'untrusted');
    assert.equal(keyCandidate.independent, false);
    assert.equal(keyCandidate.key_id.startsWith('sha256:'), true);

    run([
      'vault', 'seal',
      '--input', rawDossier,
      '--out', sealedDossier,
      '--passphrase-env', 'AUTHICHAIN_EVIDENCE_VAULT_PASSPHRASE',
    ], env);
    assert.equal(readFileSync(sealedDossier).subarray(0, 4).toString('utf8'), 'ACV1');

    run([
      'vault', 'open',
      '--input', sealedDossier,
      '--out', openedDossier,
      '--passphrase-env', 'AUTHICHAIN_EVIDENCE_VAULT_PASSPHRASE',
    ], env);
    assert.deepEqual(readFileSync(openedDossier), readFileSync(rawDossier));

    run([
      'manifest',
      '--affidavit', affidavit,
      '--act-date', decisionFixture.notarization.act_date,
      '--out', manifest,
    ], env);
    const notarial = JSON.parse(readFileSync(manifest, 'utf8'));
    assert.equal(notarial.act_type, 'jurat');

    run([
      'issue',
      '--decision', decision,
      '--evidence-packet', sealedDossier,
      '--vault-passphrase-env', 'AUTHICHAIN_EVIDENCE_VAULT_PASSPHRASE',
      '--affidavit', affidavit,
      '--manifest', manifest,
      '--private-key', privateKey,
      '--key-passphrase-env', 'AUTHICHAIN_VERIFIER_KEY_PASSPHRASE',
      '--salt-env', 'AUTHICHAIN_REFERENCE_EVIDENCE_SALT_HEX',
      '--issuer-id', 'https://verifier.example.test',
      '--receipt-out', receipt,
      '--status-out', status,
    ], env);

    const registry = {
      schema: 'https://authichain.com/schemas/reference-trusted-keys/v1',
      version: '1.0',
      // Synthetic test only: real recipients must perform an out-of-band
      // independence and key-control review before setting these trust flags.
      keys: [{
        issuer_id: keyCandidate.issuer_id,
        key_id: keyCandidate.key_id,
        public_key_pem: keyCandidate.public_key_pem,
        status: 'trusted',
        independent: true,
        permitted_purposes: ['human-reference-validation'],
      }],
    };
    const registryPath = join(privateDir, 'trusted-keys.synthetic.json');
    writeFileSync(registryPath, JSON.stringify(registry));

    const verification = run([
      'verify',
      '--receipt', receipt,
      '--status', status,
      '--trusted-keys', registryPath,
    ], env);
    const report = JSON.parse(verification.stdout);
    assert.equal(report.valid, true);
    assert.equal(report.validated_count, 3);
    assert.equal(report.reference_basis, 'mixed');

    run([
      'status',
      '--receipt', receipt,
      '--state', 'revoked',
      '--reason-code', 'withdrawal',
      '--private-key', privateKey,
      '--key-passphrase-env', 'AUTHICHAIN_VERIFIER_KEY_PASSPHRASE',
      '--out', statusRevoked,
    ], env);
    const afterRevocation = run([
      'verify',
      '--receipt', receipt,
      '--status', statusRevoked,
      '--trusted-keys', registryPath,
    ], env, 1);
    assert.equal(JSON.parse(afterRevocation.stdout).decision, 'revoked');

    const reactivation = run([
      'status',
      '--receipt', receipt,
      '--state', 'active',
      '--private-key', privateKey,
      '--key-passphrase-env', 'AUTHICHAIN_VERIFIER_KEY_PASSPHRASE',
      '--out', join(releaseDir, 'status-reactivated.jws'),
    ], env, 2);
    assert.match(reactivation.stderr, /reactivation_requires_new_receipt/);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
