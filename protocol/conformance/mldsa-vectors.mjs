#!/usr/bin/env node
/**
 * Cross-runtime FIPS 204 ML-DSA known-answer checks.
 *
 * Requires Node >=24.8 and OpenSSL >=3.5 for the ML-DSA context option.
 * This is test-only; it does not alter the production AuthiChain verifier.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPublicKey, verify } from 'node:crypto';

const vectorPath = process.argv[2];
if (!vectorPath) {
  throw new Error('usage: node mldsa-vectors.mjs <wycheproof-vector-file>');
}

const nodeVersion = process.versions.node.split('.').map(Number);
const opensslVersion = (process.versions.openssl ?? '0.0.0').split('.').map(Number);
const nodeSupportsContext = nodeVersion[0] > 24
  || (nodeVersion[0] === 24 && nodeVersion[1] >= 8);
const opensslSupportsMlDsa = opensslVersion[0] > 3
  || (opensslVersion[0] === 3 && opensslVersion[1] >= 5);
if (!nodeSupportsContext || !opensslSupportsMlDsa) {
  console.log(
    `SKIP Node ML-DSA vectors: Node >=24.8 and OpenSSL >=3.5 required; found Node ${process.versions.node}, OpenSSL ${process.versions.openssl}`,
  );
  process.exit(0);
}

const OIDS = {
  'ML-DSA-44': '0609608648016503040311',
  'ML-DSA-65': '0609608648016503040312',
  'ML-DSA-87': '0609608648016503040313',
};

function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  for (let remaining = length; remaining > 0; remaining >>>= 8) {
    bytes.unshift(remaining & 0xff);
  }
  return Buffer.concat([Buffer.from([0x80 | bytes.length]), Buffer.from(bytes)]);
}

function der(tag, body) {
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}

function mlDsaPublicKey(algorithm, rawPublicKey) {
  const oid = OIDS[algorithm];
  if (!oid) throw new Error(`unsupported vector algorithm: ${algorithm}`);
  const algorithmIdentifier = der(0x30, Buffer.from(oid, 'hex'));
  const subjectPublicKey = der(0x03, Buffer.concat([Buffer.from([0]), rawPublicKey]));
  return createPublicKey({
    key: der(0x30, Buffer.concat([algorithmIdentifier, subjectPublicKey])),
    format: 'der',
    type: 'spki',
  });
}

const corpus = JSON.parse(readFileSync(vectorPath, 'utf8'));
let checked = 0;
for (const vector of corpus.vectors) {
  const publicKey = mlDsaPublicKey(vector.algorithm, Buffer.from(vector.publicKeyHex, 'hex'));
  const message = Buffer.from(vector.messageHex, 'hex');
  const signature = Buffer.from(vector.signatureHex, 'hex');
  const context = Buffer.from(vector.contextHex, 'hex');
  let actualValid = false;
  try {
    actualValid = verify(null, message, { key: publicKey, context }, signature);
  } catch {
    // Malformed signatures and invalid context lengths are expected negatives.
    actualValid = false;
  }
  assert.equal(
    actualValid,
    vector.expected === 'valid',
    `${vector.algorithm} tcId=${vector.tcId}: ${vector.comment}`,
  );
  checked += 1;
}
console.log(`${checked}/${checked} C2SP/Wycheproof ML-DSA vectors passed in Node ${process.versions.node} / OpenSSL ${process.versions.openssl}`);
