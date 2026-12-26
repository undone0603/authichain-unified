#!/usr/bin/env node
// Print a fresh Ed25519 private JWK for SIGNAL_RECEIPT_PRIVATE_JWK (the
// track-record receipt signing key) on stdout, and its public half on stderr.
//
//   node scripts/receipt-key.mjs > receipt-key.jwk
//   npx wrangler secret put SIGNAL_RECEIPT_PRIVATE_JWK < receipt-key.jwk
//   (then delete receipt-key.jwk; the Worker serves the public key at /.well-known/jwks.json)
import { createHash, generateKeyPairSync } from 'node:crypto';

const { privateKey } = generateKeyPairSync('ed25519');
const jwk = privateKey.export({ format: 'jwk' });
const thumb = createHash('sha256').update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x })).digest('base64url');
const priv = { kty: 'OKP', crv: 'Ed25519', x: jwk.x, d: jwk.d, kid: thumb };
process.stdout.write(`${JSON.stringify(priv)}\n`);
process.stderr.write(`public key (kid ${thumb}): ${JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: jwk.x, kid: thumb })}\n`);
