import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalize, sha256Hex } from '../verifier.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKET = JSON.parse(
  readFileSync(join(HERE, 'jcs-manifest-vectors.json'), 'utf8'),
);

const DIGEST_RE = /^[a-z0-9]+:[0-9a-f]+$/;
const SUPPORTED_ALGS = new Map([['sha256', 64]]);
const ALLOWED_NO_DIGEST_REASONS = new Set(
  PACKET.digestValidation.carveOut.allowedReasons,
);

function validateDigest(value) {
  if (typeof value !== 'string' || !DIGEST_RE.test(value)) {
    return 'malformed_digest';
  }
  const [alg, hex] = value.split(':');
  const expectedLen = SUPPORTED_ALGS.get(alg);
  if (expectedLen === undefined) return 'unsupported_algorithm';
  if (hex.length !== expectedLen) return 'malformed_digest';
  return 'ok';
}

function validateManifestDigestField(manifest) {
  if (manifest.content_digest === null) {
    return ALLOWED_NO_DIGEST_REASONS.has(manifest.no_digest_reason)
      ? 'ok'
      : 'malformed_digest';
  }
  return validateDigest(manifest.content_digest);
}

describe('RFC 8785 (JCS) + SHA-256 manifest test vectors', () => {
  const byId = new Map();

  function evaluateVector(vector) {
    const parsed = JSON.parse(vector.rawJson);
    const canon = canonicalize(parsed);
    const bytes = Buffer.from(canon, 'utf8');
    const digest = `sha256:${sha256Hex(bytes)}`;
    return { canon, bytes, digest };
  }

  beforeAll(() => {
    for (const vector of PACKET.vectors) {
      const { bytes, digest } = evaluateVector(vector);
      byId.set(vector.id, { bytes, digest });
    }
  });

  for (const vector of PACKET.vectors) {
    it(`${vector.id}: ${vector.case}`, () => {
      const { canon, bytes, digest } = evaluateVector(vector);
      expect(canon).toBe(vector.canonicalUtf8);
      expect(bytes.length).toBe(vector.bytes);
      expect(digest).toBe(vector.digest);
    });
  }

  it('satisfies all semantic pair assertions', () => {
    for (const [a, b] of PACKET.semanticPairs.equal) {
      expect(byId.get(a).digest).toBe(byId.get(b).digest);
      expect(byId.get(a).bytes.equals(byId.get(b).bytes)).toBe(true);
    }
    for (const [a, b] of PACKET.semanticPairs.notEqual) {
      expect(byId.get(a).digest).not.toBe(byId.get(b).digest);
      expect(byId.get(a).bytes.equals(byId.get(b).bytes)).toBe(false);
    }
  });

  it('fixture-consistency: distinguishes valid digests, malformed_digest, and unsupported_algorithm', () => {
    for (const d of PACKET.digestValidation.valid) {
      expect(validateDigest(d)).toBe('ok');
    }
    for (const d of PACKET.digestValidation.malformed_digest) {
      expect(validateDigest(d)).toBe('malformed_digest');
    }
    for (const d of PACKET.digestValidation.unsupported_algorithm) {
      expect(validateDigest(d)).toBe('unsupported_algorithm');
    }
  });

  it('fixture-consistency: enforces the explicit no_digest_reason carve-out rule', () => {
    for (const m of PACKET.digestValidation.carveOut.valid) {
      expect(validateManifestDigestField(m)).toBe('ok');
    }
    for (const m of PACKET.digestValidation.carveOut.invalid) {
      expect(validateManifestDigestField(m)).toBe('malformed_digest');
    }
  });
});
