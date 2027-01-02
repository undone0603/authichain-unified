import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MLDSA87_ALG,
  MLDSA87_DIGEST_ALG,
  MLDSA87_PK_LEN,
  MLDSA87_SEED_LEN,
  MLDSA87_SIG_LEN,
  MLDSA87_SK_LEN,
  buildMlDsa87Jwk,
  enforceMlDsa87Envelope,
  getMlDsa87Readiness,
  isReceiptPqRequired,
  loadMlDsa87Signer,
  mlDsa87KeypairFromSeed,
  signMlDsa87,
  signReceiptWithMlDsa87,
  verifyMlDsa87,
  verifyReceiptWithMlDsa87,
} from "./mldsa87";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function makeSeed(fill: number): Uint8Array {
  return new Uint8Array(MLDSA87_SEED_LEN).fill(fill);
}

describe("ML-DSA-87 (FIPS 204) runtime signer and verifier", () => {
  const seedA = makeSeed(0x11);
  const seedB = makeSeed(0x22);
  const kpA = mlDsa87KeypairFromSeed(seedA);
  const kpB = mlDsa87KeypairFromSeed(seedB);
  const testEnvA = {
    RECEIPT_MLDSA87_SIGNING_KEY: toHex(seedA),
    RECEIPT_MLDSA87_KID: "mldsa87-test-kid-1",
  };

  it("produces exact FIPS 204 key and signature sizes", () => {
    expect(kpA.publicKey.length).toBe(MLDSA87_PK_LEN);
    expect(kpA.secretKey.length).toBe(MLDSA87_SK_LEN);
    const msg = new TextEncoder().encode("authichain-fips204-size-check");
    const sig = signMlDsa87(kpA.secretKey, msg);
    expect(sig.length).toBe(MLDSA87_SIG_LEN);
    expect(verifyMlDsa87(kpA.publicKey, msg, sig)).toBe(true);
  });

  it("rejects wrong public key, tampered message, and bit-flipped signature", () => {
    const msg = new TextEncoder().encode("authentic receipt payload");
    const tamperedMsg = new TextEncoder().encode("authentic receipt payloae");
    const sig = signMlDsa87(kpA.secretKey, msg);

    expect(verifyMlDsa87(kpB.publicKey, msg, sig)).toBe(false);
    expect(verifyMlDsa87(kpA.publicKey, tamperedMsg, sig)).toBe(false);

    const flipped = sig.slice();
    flipped[0] = flipped[0]! ^ 0xff;
    expect(verifyMlDsa87(kpA.publicKey, msg, flipped)).toBe(false);
  });

  it("fails closed on malformed key/signature lengths without throwing", () => {
    const msg = new TextEncoder().encode("msg");
    expect(
      verifyMlDsa87(new Uint8Array(10), msg, new Uint8Array(MLDSA87_SIG_LEN))
    ).toBe(false);
    expect(verifyMlDsa87(kpA.publicKey, msg, new Uint8Array(10))).toBe(false);
    expect(() => mlDsa87KeypairFromSeed(new Uint8Array(16))).toThrow(
      "32 bytes"
    );
    expect(() => signMlDsa87(new Uint8Array(16), msg)).toThrow("4896 bytes");
  });

  it("fails closed when RECEIPT_MLDSA87_SIGNING_KEY or KID is missing or invalid", () => {
    expect(loadMlDsa87Signer(undefined)).toBeNull();
    expect(loadMlDsa87Signer({})).toBeNull();
    expect(
      loadMlDsa87Signer({ RECEIPT_MLDSA87_SIGNING_KEY: toHex(seedA) })
    ).toBeNull();
    expect(loadMlDsa87Signer({ RECEIPT_MLDSA87_KID: "kid-only" })).toBeNull();
    expect(
      loadMlDsa87Signer({
        RECEIPT_MLDSA87_SIGNING_KEY: toHex(seedA),
        RECEIPT_MLDSA87_KID: " padded-kid ",
      })
    ).toBeNull();
    expect(
      loadMlDsa87Signer({
        RECEIPT_MLDSA87_SIGNING_KEY: "not-valid-hex-or-length",
        RECEIPT_MLDSA87_KID: "bad-key-kid",
      })
    ).toBeNull();
    expect(
      loadMlDsa87Signer({
        RECEIPT_MLDSA87_SIGNING_KEY: toHex(seedA),
        RECEIPT_MLDSA87_KID: "mismatch-kid",
        RECEIPT_MLDSA87_PUBLIC_KEY: toHex(kpB.publicKey),
      })
    ).toBeNull();

    expect(getMlDsa87Readiness(undefined)).toMatchObject({
      quantum_safe: false,
      configured: false,
      alg: MLDSA87_ALG,
    });
    expect(signReceiptWithMlDsa87(undefined, "receipt-payload")).toBeNull();
  });

  it("signs, self-verifies, and enforces SHA-384 receipt envelopes", () => {
    const payload = JSON.stringify({
      receipt_id: "r-1",
      amount_micro_usdc: 50000,
    });
    const envWithPub = {
      ...testEnvA,
      RECEIPT_MLDSA87_PUBLIC_KEY: toHex(kpA.publicKey),
    };
    const envelope = signReceiptWithMlDsa87(envWithPub, payload);
    expect(envelope).not.toBeNull();
    expect(envelope!.alg).toBe(MLDSA87_ALG);
    expect(envelope!.digest_alg).toBe(MLDSA87_DIGEST_ALG);
    expect(envelope!.kid).toBe(testEnvA.RECEIPT_MLDSA87_KID);

    const trusted = { knownKeyIds: [testEnvA.RECEIPT_MLDSA87_KID] };
    expect(
      verifyReceiptWithMlDsa87(payload, envelope!, kpA.publicKey, trusted)
    ).toBe(true);
    expect(
      verifyReceiptWithMlDsa87(payload, envelope!, kpB.publicKey, trusted)
    ).toBe(false);
    expect(
      verifyReceiptWithMlDsa87(`${payload} `, envelope!, kpA.publicKey, trusted)
    ).toBe(false);
    expect(
      verifyReceiptWithMlDsa87(
        payload,
        { ...envelope!, digest_alg: "SHA-256" as typeof MLDSA87_DIGEST_ALG },
        kpA.publicKey,
        trusted
      )
    ).toBe(false);
  });

  it("reports quantum_safe: true only when a valid key and kid pass self-verification", () => {
    expect(getMlDsa87Readiness(testEnvA)).toEqual({
      quantum_safe: true,
      configured: true,
      alg: MLDSA87_ALG,
      kid: testEnvA.RECEIPT_MLDSA87_KID,
    });
  });

  it("supports raw 4896-byte secretKey only when paired with matching 2592-byte public key", () => {
    expect(
      loadMlDsa87Signer({
        RECEIPT_MLDSA87_SIGNING_KEY: toHex(kpA.secretKey),
        RECEIPT_MLDSA87_KID: "raw-sk-no-pub",
      })
    ).toBeNull();
    const signer = loadMlDsa87Signer({
      RECEIPT_MLDSA87_SIGNING_KEY: toHex(kpA.secretKey),
      RECEIPT_MLDSA87_PUBLIC_KEY: toHex(kpA.publicKey),
      RECEIPT_MLDSA87_KID: "raw-sk-with-pub",
    });
    expect(signer).not.toBeNull();
    const msg = new TextEncoder().encode("raw-sk-test");
    expect(signer!.verify(msg, signer!.sign(msg))).toBe(true);
  });

  it("parses RECEIPT_REQUIRE_PQ fail-closed", () => {
    expect(isReceiptPqRequired(undefined)).toBe(false);
    expect(isReceiptPqRequired({})).toBe(false);
    expect(isReceiptPqRequired({ RECEIPT_REQUIRE_PQ: "" })).toBe(false);
    expect(isReceiptPqRequired({ RECEIPT_REQUIRE_PQ: "false" })).toBe(false);
    expect(isReceiptPqRequired({ RECEIPT_REQUIRE_PQ: "0" })).toBe(false);
    expect(isReceiptPqRequired({ RECEIPT_REQUIRE_PQ: "true" })).toBe(true);
    expect(isReceiptPqRequired({ RECEIPT_REQUIRE_PQ: "1" })).toBe(true);
    expect(isReceiptPqRequired({ RECEIPT_REQUIRE_PQ: "TRUE" })).toBe(true);
    expect(isReceiptPqRequired({ RECEIPT_REQUIRE_PQ: "ture" })).toBe(true);
  });

  it("rejects revoked kids during signing and returns typed fail-closed errors on verification", () => {
    const payload = JSON.stringify({ receipt_id: "r-revoked" });
    expect(
      signReceiptWithMlDsa87(testEnvA, payload, [testEnvA.RECEIPT_MLDSA87_KID])
    ).toBeNull();
    const env = signReceiptWithMlDsa87(testEnvA, payload)!;
    const trusted = {
      expectedPublicKey: kpA.publicKey,
      knownKeyIds: [testEnvA.RECEIPT_MLDSA87_KID],
    };
    expect(enforceMlDsa87Envelope(payload, null, trusted)).toEqual({
      ok: false,
      reason: "pq_missing",
    });
    expect(
      enforceMlDsa87Envelope(payload, { ...env, alg: "EdDSA" }, trusted)
    ).toEqual({ ok: false, reason: "pq_malformed" });
    expect(
      enforceMlDsa87Envelope(payload, env, {
        ...trusted,
        revokedKeyIds: [testEnvA.RECEIPT_MLDSA87_KID],
      })
    ).toEqual({ ok: false, reason: "pq_revoked_kid" });
    expect(
      enforceMlDsa87Envelope(payload, env, {
        expectedPublicKey: kpA.publicKey,
        knownKeyIds: ["some-other-kid"],
      })
    ).toEqual({ ok: false, reason: "pq_unknown_kid" });
    expect(enforceMlDsa87Envelope(`${payload}!`, env, trusted)).toEqual({
      ok: false,
      reason: "pq_invalid",
    });
    expect(enforceMlDsa87Envelope(payload, env, trusted)).toEqual({ ok: true });

    // An attacker cannot reuse a trusted kid while substituting their own key.
    const spoofed = signReceiptWithMlDsa87(
      {
        RECEIPT_MLDSA87_SIGNING_KEY: toHex(seedB),
        RECEIPT_MLDSA87_KID: testEnvA.RECEIPT_MLDSA87_KID,
      },
      payload
    )!;
    expect(enforceMlDsa87Envelope(payload, spoofed, trusted)).toEqual({
      ok: false,
      reason: "pq_invalid",
    });
  });

  it("buildMlDsa87Jwk derives the keypair only once and suppresses revoked kids", () => {
    const jwk = buildMlDsa87Jwk(testEnvA, []);
    const expectedPub = Buffer.from(kpA.publicKey).toString("base64url");
    expect(jwk).toEqual({
      kty: "AKP",
      alg: MLDSA87_ALG,
      kid: testEnvA.RECEIPT_MLDSA87_KID,
      use: "sig",
      status: "active",
      pub: expectedPub,
    });
    expect(
      buildMlDsa87Jwk(testEnvA, [testEnvA.RECEIPT_MLDSA87_KID])
    ).toBeNull();
    expect(buildMlDsa87Jwk(undefined, [])).toBeNull();

    const source = readFileSync(
      join(import.meta.dirname, "mldsa87.ts"),
      "utf8"
    );
    const fnMatch = source.match(/export function buildMlDsa87Jwk\b[\s\S]*$/);
    expect(fnMatch).not.toBeNull();
    expect(fnMatch![0]).toContain(
      "evaluateMlDsa87Readiness(env, revokedKeyIds)"
    );
    expect(fnMatch![0]).not.toContain("loadMlDsa87Signer(");
  });
});
