/**
 * Fail-closed NIST FIPS 204 ML-DSA-87 runtime signing and verification module
 * for Cloudflare Workers (`authichain-com`).
 *
 * Uses `@noble/post-quantum` (pure JS/TS, Workers-compatible, zero WASM compile
 * overhead) and `@noble/hashes` SHA-384.
 *
 * Guardrails:
 * - Never generates or commits live keys.
 * - Never returns `quantum_safe: true` unless a valid ML-DSA-87 key and `kid`
 *   are loaded, optional `RECEIPT_MLDSA87_PUBLIC_KEY` matches the derived
 *   public key, AND an in-memory sign + verify round-trip passes.
 * - Existing Ed25519 signing and `/.well-known/jwks.json` remain untouched in
 *   PR 1; route wiring happens in PR 2.
 */
import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { sha384 } from "@noble/hashes/sha2.js";

export const MLDSA87_ALG = "ML-DSA-87" as const;
export const MLDSA87_DIGEST_ALG = "SHA-384" as const;
export const MLDSA87_DOMAIN = "authichain-mldsa87-receipt/v1\n";

export const MLDSA87_SEED_LEN = 32;
export const MLDSA87_PK_LEN = 2592;
export const MLDSA87_SK_LEN = 4896;
export const MLDSA87_SIG_LEN = 4627;

export type MlDsa87Env = {
  RECEIPT_MLDSA87_SIGNING_KEY?: string;
  RECEIPT_MLDSA87_KID?: string;
  RECEIPT_MLDSA87_PUBLIC_KEY?: string;
  RECEIPT_REQUIRE_PQ?: string;
};

export type MlDsa87Keypair = {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
};

export type MlDsa87Signer = {
  kid: string;
  alg: typeof MLDSA87_ALG;
  publicKey: Uint8Array;
  sign(message: Uint8Array): Uint8Array;
  verify(message: Uint8Array, signature: Uint8Array): boolean;
};

export type MlDsa87SignatureEnvelope = {
  alg: typeof MLDSA87_ALG;
  kid: string;
  digest_alg: typeof MLDSA87_DIGEST_ALG;
  domain: string;
  payload_sha384: string;
  public_key: string;
  signature: string;
};

export type MlDsa87Readiness = {
  quantum_safe: boolean;
  configured: boolean;
  alg: typeof MLDSA87_ALG;
  kid?: string;
  reason?: string;
};

function toBase64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function fromBase64url(value: string): Uint8Array | null {
  const trimmed = value.trim();
  if (!trimmed || !/^[A-Za-z0-9_-]+$/.test(trimmed)) return null;
  try {
    const padded = trimmed
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(trimmed.length / 4) * 4, "=");
    return Uint8Array.from(atob(padded), ch => ch.charCodeAt(0));
  } catch {
    return null;
  }
}

function fromHex(value: string): Uint8Array | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(trimmed)) {
    return null;
  }
  const out = new Uint8Array(trimmed.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function decodeSeedOrSecret(raw: string): Uint8Array | null {
  if (!raw || raw !== raw.trim()) return null;
  if (/^[0-9a-fA-F]+$/.test(raw)) {
    const bytes = fromHex(raw);
    if (
      bytes &&
      (bytes.length === MLDSA87_SEED_LEN || bytes.length === MLDSA87_SK_LEN)
    ) {
      return bytes;
    }
    return null;
  }
  const bytes = fromBase64url(raw);
  if (
    bytes &&
    (bytes.length === MLDSA87_SEED_LEN || bytes.length === MLDSA87_SK_LEN)
  ) {
    return bytes;
  }
  return null;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function mlDsa87KeypairFromSeed(seed: Uint8Array): MlDsa87Keypair {
  if (seed.length !== MLDSA87_SEED_LEN) {
    throw new Error(
      `ML-DSA-87 seed must be ${MLDSA87_SEED_LEN} bytes (got ${seed.length})`
    );
  }
  const kp = ml_dsa87.keygen(seed);
  if (
    kp.publicKey.length !== MLDSA87_PK_LEN ||
    kp.secretKey.length !== MLDSA87_SK_LEN
  ) {
    throw new Error(
      "ML-DSA-87 keygen returned unexpected FIPS 204 key lengths"
    );
  }
  return { publicKey: kp.publicKey, secretKey: kp.secretKey };
}

export function signMlDsa87(
  secretKey: Uint8Array,
  message: Uint8Array
): Uint8Array {
  if (secretKey.length !== MLDSA87_SK_LEN) {
    throw new Error(
      `ML-DSA-87 secretKey must be ${MLDSA87_SK_LEN} bytes (got ${secretKey.length})`
    );
  }
  const sig = ml_dsa87.sign(message, secretKey);
  if (sig.length !== MLDSA87_SIG_LEN) {
    throw new Error(
      `ML-DSA-87 signature must be ${MLDSA87_SIG_LEN} bytes (got ${sig.length})`
    );
  }
  return sig;
}

export function verifyMlDsa87(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array
): boolean {
  if (
    publicKey.length !== MLDSA87_PK_LEN ||
    signature.length !== MLDSA87_SIG_LEN
  ) {
    return false;
  }
  try {
    return ml_dsa87.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}

function domainTaggedDigest(payload: Uint8Array | string): {
  digest: Uint8Array;
  signingInput: Uint8Array;
} {
  const encoder = new TextEncoder();
  const payloadBytes =
    typeof payload === "string" ? encoder.encode(payload) : payload;
  const domainBytes = encoder.encode(MLDSA87_DOMAIN);
  const tagged = new Uint8Array(domainBytes.length + payloadBytes.length);
  tagged.set(domainBytes, 0);
  tagged.set(payloadBytes, domainBytes.length);
  const digest = sha384(tagged);
  return { digest, signingInput: digest };
}

export function loadMlDsa87Signer(
  env: MlDsa87Env | undefined
): MlDsa87Signer | null {
  const rawKey = env?.RECEIPT_MLDSA87_SIGNING_KEY;
  const rawKid = env?.RECEIPT_MLDSA87_KID;
  if (!rawKey || !rawKid) return null;
  if (rawKid !== rawKid.trim()) return null;

  const decoded = decodeSeedOrSecret(rawKey);
  if (!decoded) return null;

  let publicKey: Uint8Array;
  let secretKey: Uint8Array;
  try {
    if (decoded.length === MLDSA87_SEED_LEN) {
      const kp = mlDsa87KeypairFromSeed(decoded);
      publicKey = kp.publicKey;
      secretKey = kp.secretKey;
    } else {
      const rawPub = env?.RECEIPT_MLDSA87_PUBLIC_KEY;
      if (!rawPub || rawPub !== rawPub.trim()) return null;
      const pubBytes = fromHex(rawPub) ?? fromBase64url(rawPub);
      if (!pubBytes || pubBytes.length !== MLDSA87_PK_LEN) return null;
      publicKey = pubBytes;
      secretKey = decoded;
    }
  } catch {
    return null;
  }

  const rawPub = env?.RECEIPT_MLDSA87_PUBLIC_KEY;
  if (decoded.length === MLDSA87_SEED_LEN && rawPub !== undefined) {
    const pubBytes = fromHex(rawPub) ?? fromBase64url(rawPub);
    if (!pubBytes || !bytesEqual(pubBytes, publicKey)) return null;
  }

  const kid = rawKid;
  return {
    kid,
    alg: MLDSA87_ALG,
    publicKey,
    sign: (message: Uint8Array) => signMlDsa87(secretKey, message),
    verify: (message: Uint8Array, signature: Uint8Array) =>
      verifyMlDsa87(publicKey, message, signature),
  };
}

/**
 * Parse RECEIPT_REQUIRE_PQ fail-closed:
 * - undefined, "", "false", "0", "no", "off" (case-insensitive) -> false
 * - "true", "1", "yes", "on", or any other non-empty value -> true
 */
export function isReceiptPqRequired(env: MlDsa87Env | undefined): boolean {
  const raw = env?.RECEIPT_REQUIRE_PQ;
  if (raw === undefined) return false;
  const normalized = raw.trim().toLowerCase();
  if (
    normalized === "" ||
    normalized === "false" ||
    normalized === "0" ||
    normalized === "no" ||
    normalized === "off"
  ) {
    return false;
  }
  return true;
}

export function signReceiptWithMlDsa87(
  env: MlDsa87Env | undefined,
  payload: Uint8Array | string,
  revokedKeyIds: readonly string[] = []
): MlDsa87SignatureEnvelope | null {
  const signer = loadMlDsa87Signer(env);
  if (!signer || revokedKeyIds.includes(signer.kid)) return null;
  try {
    const { digest, signingInput } = domainTaggedDigest(payload);
    const sig = signer.sign(signingInput);
    if (!signer.verify(signingInput, sig)) return null;
    return {
      alg: MLDSA87_ALG,
      kid: signer.kid,
      digest_alg: MLDSA87_DIGEST_ALG,
      domain: MLDSA87_DOMAIN.trim(),
      payload_sha384: toBase64url(digest),
      public_key: toBase64url(signer.publicKey),
      signature: toBase64url(sig),
    };
  } catch {
    return null;
  }
}

export type MlDsa87VerifyOptions = {
  /** Public key resolved from a trusted JWKS/pin, never taken from the envelope. */
  expectedPublicKey: Uint8Array;
  /** The kid must be present in the same trusted key registry as expectedPublicKey. */
  knownKeyIds: readonly string[];
  revokedKeyIds?: readonly string[];
};

export type MlDsa87EnforcementResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | "pq_missing"
        | "pq_malformed"
        | "pq_unknown_kid"
        | "pq_revoked_kid"
        | "pq_invalid";
    };

export function enforceMlDsa87Envelope(
  payload: Uint8Array | string,
  envelope: unknown,
  opts: MlDsa87VerifyOptions
): MlDsa87EnforcementResult {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return { ok: false, reason: "pq_missing" };
  }
  const env = envelope as Partial<MlDsa87SignatureEnvelope>;
  if (
    env.alg !== MLDSA87_ALG ||
    env.digest_alg !== MLDSA87_DIGEST_ALG ||
    env.domain !== MLDSA87_DOMAIN.trim() ||
    typeof env.kid !== "string" ||
    !env.kid ||
    env.kid !== env.kid.trim() ||
    typeof env.public_key !== "string" ||
    typeof env.signature !== "string" ||
    typeof env.payload_sha384 !== "string"
  ) {
    return { ok: false, reason: "pq_malformed" };
  }
  if (opts.revokedKeyIds?.includes(env.kid)) {
    return { ok: false, reason: "pq_revoked_kid" };
  }
  // Both the key ID and public key must come from a trusted key registry.
  // An envelope's own public_key is untrusted and cannot establish identity.
  if (!opts.knownKeyIds.includes(env.kid)) {
    return { ok: false, reason: "pq_unknown_kid" };
  }
  const pubBytes = fromBase64url(env.public_key);
  const sigBytes = fromBase64url(env.signature);
  const envDigest = fromBase64url(env.payload_sha384);
  if (
    !pubBytes ||
    !sigBytes ||
    !envDigest ||
    pubBytes.length !== MLDSA87_PK_LEN ||
    sigBytes.length !== MLDSA87_SIG_LEN
  ) {
    return { ok: false, reason: "pq_malformed" };
  }
  if (!bytesEqual(pubBytes, opts.expectedPublicKey)) {
    return { ok: false, reason: "pq_invalid" };
  }
  const { digest, signingInput } = domainTaggedDigest(payload);
  if (!bytesEqual(digest, envDigest))
    return { ok: false, reason: "pq_invalid" };
  return verifyMlDsa87(pubBytes, signingInput, sigBytes)
    ? { ok: true }
    : { ok: false, reason: "pq_invalid" };
}

export function verifyReceiptWithMlDsa87(
  payload: Uint8Array | string,
  envelope: MlDsa87SignatureEnvelope,
  expectedPublicKey: Uint8Array,
  opts: Omit<MlDsa87VerifyOptions, "expectedPublicKey">
): boolean {
  return enforceMlDsa87Envelope(payload, envelope, {
    ...opts,
    expectedPublicKey,
  }).ok;
}

function evaluateMlDsa87Readiness(
  env: MlDsa87Env | undefined,
  revokedKeyIds: readonly string[] = []
): { readiness: MlDsa87Readiness; signer: MlDsa87Signer | null } {
  const signer = loadMlDsa87Signer(env);
  if (!signer) {
    return {
      readiness: {
        quantum_safe: false,
        configured: false,
        alg: MLDSA87_ALG,
        reason:
          "RECEIPT_MLDSA87_SIGNING_KEY or RECEIPT_MLDSA87_KID missing or invalid",
      },
      signer: null,
    };
  }
  if (revokedKeyIds.includes(signer.kid)) {
    return {
      readiness: {
        quantum_safe: false,
        configured: true,
        alg: MLDSA87_ALG,
        kid: signer.kid,
        reason: "ML-DSA-87 kid is revoked",
      },
      signer: null,
    };
  }
  const probe = domainTaggedDigest(`readiness:${signer.kid}`).signingInput;
  try {
    const sig = signer.sign(probe);
    if (!signer.verify(probe, sig)) {
      return {
        readiness: {
          quantum_safe: false,
          configured: true,
          alg: MLDSA87_ALG,
          kid: signer.kid,
          reason: "ML-DSA-87 self-verification failed",
        },
        signer: null,
      };
    }
    return {
      readiness: {
        quantum_safe: true,
        configured: true,
        alg: MLDSA87_ALG,
        kid: signer.kid,
      },
      signer,
    };
  } catch {
    return {
      readiness: {
        quantum_safe: false,
        configured: true,
        alg: MLDSA87_ALG,
        kid: signer.kid,
        reason: "ML-DSA-87 self-sign threw",
      },
      signer: null,
    };
  }
}

export function getMlDsa87Readiness(
  env: MlDsa87Env | undefined,
  revokedKeyIds: readonly string[] = []
): MlDsa87Readiness {
  return evaluateMlDsa87Readiness(env, revokedKeyIds).readiness;
}

export type MlDsa87Jwk = {
  kty: "AKP";
  alg: typeof MLDSA87_ALG;
  kid: string;
  use: "sig";
  status: "active";
  pub: string;
};

export function buildMlDsa87Jwk(
  env: MlDsa87Env | undefined,
  revokedKeyIds: readonly string[] = []
): MlDsa87Jwk | null {
  const { readiness, signer } = evaluateMlDsa87Readiness(env, revokedKeyIds);
  if (!readiness.quantum_safe || !signer) return null;
  return {
    kty: "AKP",
    alg: MLDSA87_ALG,
    kid: signer.kid,
    use: "sig",
    status: "active",
    pub: toBase64url(signer.publicKey),
  };
}
