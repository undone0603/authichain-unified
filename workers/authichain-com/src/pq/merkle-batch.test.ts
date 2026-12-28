import { describe, expect, it, vi } from "vitest";
import { resolveRevokedKeyIds } from "../discovery-routes";
import { MLDSA87_SEED_LEN, mlDsa87KeypairFromSeed } from "./mldsa87";
import {
  MERKLE_BATCH_VERSION,
  MerkleBatchAggregator,
  buildMerkleTree,
  generateMerkleProof,
  hashMerkleLeaf,
  hashMerkleNode,
  measureProofBytes,
  verifyBatchedReceiptProof,
} from "./merkle-batch";
import {
  InMemoryVoucherQuotaLedger,
  VOUCHER_NETWORK,
  VOUCHER_VERSION,
  issueSessionVoucher,
  verifyAndConsumeVoucherQuota,
} from "./session-quota";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function makeSeed(fill: number): Uint8Array {
  return new Uint8Array(MLDSA87_SEED_LEN).fill(fill);
}

describe("Merkle-batched ML-DSA-87 receipt engine", () => {
  const seedA = makeSeed(0x33);
  const seedB = makeSeed(0x44);
  const kpA = mlDsa87KeypairFromSeed(seedA);
  const kpB = mlDsa87KeypairFromSeed(seedB);
  const envA = {
    RECEIPT_MLDSA87_SIGNING_KEY: toHex(seedA),
    RECEIPT_MLDSA87_KID: "mldsa87-batch-test-1",
  };

  it("domain-separates leaf and internal node hashes to block second-preimage attacks", () => {
    const left = hashMerkleLeaf("receipt-a");
    const right = hashMerkleLeaf("receipt-b");
    const internalDigest = hashMerkleNode(left, right);

    const concat = new Uint8Array(left.length + right.length);
    concat.set(left, 0);
    concat.set(right, left.length);
    const leafOfConcat = hashMerkleLeaf(concat);

    expect(toHex(internalDigest)).not.toBe(toHex(leafOfConcat));
  });

  it("verifies valid inclusion proofs across single, odd, even, and 67-leaf 1-second batches", () => {
    for (const count of [1, 2, 3, 5, 8, 67]) {
      const agg = new MerkleBatchAggregator(envA, { windowMs: 1_000, maxBatchSize: 1_000 });
      const payloads: string[] = [];
      for (let i = 0; i < count; i++) {
        const p = JSON.stringify({ id: `r-${count}-${i}`, ts: 1700000000000 + i });
        payloads.push(p);
        agg.add(p, 1700000000000);
      }
      expect(agg.shouldFlush(1700000000500)).toBe(false);
      expect(agg.shouldFlush(1700000001000)).toBe(true);

      const flushed = agg.flush(1700000001000);
      expect(flushed).not.toBeNull();
      expect(flushed!.items.length).toBe(count);
      expect(flushed!.batch.header.leaf_count).toBe(count);
      expect(flushed!.batch.header.version).toBe(MERKLE_BATCH_VERSION);

      for (let i = 0; i < count; i++) {
        const item = flushed!.items[i]!;
        expect(item.proof.siblings.length).toBeLessThanOrEqual(Math.ceil(Math.log2(Math.max(2, count))));
        expect(measureProofBytes(item.proof)).toBeGreaterThan(0);

        const res = verifyBatchedReceiptProof(payloads[i]!, item.proof, flushed!.batch, {
          expectedPublicKey: kpA.publicKey,
          knownKeyIds: [envA.RECEIPT_MLDSA87_KID],
        });
        expect(res).toEqual({
          ok: true,
          merkle_root: flushed!.batch.header.merkle_root,
          leaf_hash: item.leaf_hash,
        });
      }
    }
  });

  it("rejects tampered leaves, wrong root, wrong index, and malformed proofs", () => {
    const agg = new MerkleBatchAggregator(envA);
    const payloads = ["r-0", "r-1", "r-2", "r-3", "r-4"];
    for (const p of payloads) agg.add(p, 1000);
    const flushed = agg.flush(2000)!;
    const target = flushed.items[2]!;

    expect(
      verifyBatchedReceiptProof("r-2-tampered", target.proof, flushed.batch, {
        expectedPublicKey: kpA.publicKey,
        knownKeyIds: [envA.RECEIPT_MLDSA87_KID],
      })
    ).toEqual({ ok: false, reason: "leaf_hash_mismatch" });

    const wrongRootBatch = {
      ...flushed.batch,
      header: {
        ...flushed.batch.header,
        merkle_root: "0".repeat(64),
      },
    };
    expect(
      verifyBatchedReceiptProof(payloads[2]!, target.proof, wrongRootBatch, {
        expectedPublicKey: kpA.publicKey,
        knownKeyIds: [envA.RECEIPT_MLDSA87_KID],
      })
    ).toEqual({ ok: false, reason: "merkle_root_mismatch" });

    const wrongKeyRes = verifyBatchedReceiptProof(payloads[2]!, target.proof, flushed.batch, {
      expectedPublicKey: kpB.publicKey,
      knownKeyIds: [envA.RECEIPT_MLDSA87_KID],
    });
    expect(wrongKeyRes).toEqual({ ok: false, reason: "pq_invalid" });

    const tamperedProof = {
      ...target.proof,
      siblings: target.proof.siblings.map((s, idx) =>
        idx === 0 ? { ...s, hash: "f".repeat(64) } : s
      ),
    };
    expect(
      verifyBatchedReceiptProof(payloads[2]!, tamperedProof, flushed.batch, {
        expectedPublicKey: kpA.publicKey,
        knownKeyIds: [envA.RECEIPT_MLDSA87_KID],
      })
    ).toEqual({ ok: false, reason: "merkle_root_mismatch" });

    expect(() => generateMerkleProof(buildMerkleTree([hashMerkleLeaf("only")]), 1)).toThrow(
      RangeError
    );
  });

  it("enforces revokedKeyIds wired through resolveRevokedKeyIds on signing and verification", () => {
    const revoked = resolveRevokedKeyIds({
      REVOKED_KEY_IDS: `other-kid, ${envA.RECEIPT_MLDSA87_KID}`,
    });

    const revokedAgg = new MerkleBatchAggregator(envA, { revokedKeyIds: revoked });
    revokedAgg.add("r-revoked", 1000);
    expect(revokedAgg.flush(2000)).toBeNull();

    const activeAgg = new MerkleBatchAggregator(envA);
    activeAgg.add("r-valid-before-revocation", 1000);
    const flushed = activeAgg.flush(2000)!;

    expect(
      verifyBatchedReceiptProof("r-valid-before-revocation", flushed.items[0]!.proof, flushed.batch, {
        expectedPublicKey: kpA.publicKey,
        knownKeyIds: [envA.RECEIPT_MLDSA87_KID],
        revokedKeyIds: revoked,
      })
    ).toEqual({ ok: false, reason: "pq_revoked_kid" });

    expect(
      verifyBatchedReceiptProof("r-valid-before-revocation", flushed.items[0]!.proof, flushed.batch, {
        expectedPublicKey: kpA.publicKey,
        knownKeyIds: ["different-kid"],
      })
    ).toEqual({ ok: false, reason: "pq_unknown_kid" });
  });
});

describe("Prepaid x402 session quota verifier (zero-RPC hot path)", () => {
  const seed = makeSeed(0x55);
  const kp = mlDsa87KeypairFromSeed(seed);
  const env = {
    RECEIPT_MLDSA87_SIGNING_KEY: toHex(seed),
    RECEIPT_MLDSA87_KID: "mldsa87-voucher-test-1",
  };
  const now = 1_767_000_000_000;

  const basePayload = {
    version: VOUCHER_VERSION,
    voucher_id: "v-prepaid-001",
    subject: "0x1111111111111111111111111111111111111111",
    network: VOUCHER_NETWORK,
    max_receipts: 3,
    unit_price_atomic: "10000",
    issued_at_ms: now - 1_000,
    expires_at_ms: now + 60_000,
  };

  it("decrements prepaid quota to exhaustion without any fetch/RPC call", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("Hot-path voucher verification must never invoke fetch/RPC");
    });

    try {
      const voucher = issueSessionVoucher(env, basePayload)!;
      expect(voucher).not.toBeNull();

      const ledger = new InMemoryVoucherQuotaLedger();
      const cache = new Set<string>();

      const r1 = verifyAndConsumeVoucherQuota(voucher, ledger, {
        nowMs: now,
        expectedPublicKey: kp.publicKey,
        knownKeyIds: [env.RECEIPT_MLDSA87_KID],
        verifiedSignatureCache: cache,
      });
      expect(r1).toEqual({
        ok: true,
        voucher_id: basePayload.voucher_id,
        subject: basePayload.subject,
        consumed: 1,
        remaining: 2,
        settlement_mode: "prepaid_off_hot_path",
      });

      const r2 = verifyAndConsumeVoucherQuota(voucher, ledger, {
        nowMs: now + 10,
        expectedPublicKey: kp.publicKey,
        knownKeyIds: [env.RECEIPT_MLDSA87_KID],
        verifiedSignatureCache: cache,
      });
      expect(r2).toMatchObject({ ok: true, consumed: 2, remaining: 1 });

      const r3 = verifyAndConsumeVoucherQuota(voucher, ledger, {
        nowMs: now + 20,
        expectedPublicKey: kp.publicKey,
        knownKeyIds: [env.RECEIPT_MLDSA87_KID],
        verifiedSignatureCache: cache,
      });
      expect(r3).toMatchObject({ ok: true, consumed: 3, remaining: 0 });

      const r4 = verifyAndConsumeVoucherQuota(voucher, ledger, {
        nowMs: now + 30,
        expectedPublicKey: kp.publicKey,
        knownKeyIds: [env.RECEIPT_MLDSA87_KID],
        verifiedSignatureCache: cache,
      });
      expect(r4).toEqual({
        ok: false,
        reason: "voucher_quota_exhausted",
        remaining: 0,
      });

      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("rejects tampered payload, expired voucher, and revoked kid (even when cached)", () => {
    const voucher = issueSessionVoucher(env, basePayload)!;
    const ledger = new InMemoryVoucherQuotaLedger();
    const cache = new Set<string>();

    expect(
      verifyAndConsumeVoucherQuota(
        {
          ...voucher,
          payload: { ...voucher.payload, max_receipts: 9999 },
        },
        ledger,
        {
          nowMs: now,
          expectedPublicKey: kp.publicKey,
          knownKeyIds: [env.RECEIPT_MLDSA87_KID],
        }
      )
    ).toEqual({ ok: false, reason: "pq_invalid" });

    expect(
      verifyAndConsumeVoucherQuota(voucher, ledger, {
        nowMs: basePayload.expires_at_ms + 1,
        expectedPublicKey: kp.publicKey,
        knownKeyIds: [env.RECEIPT_MLDSA87_KID],
      })
    ).toEqual({ ok: false, reason: "voucher_expired" });

    expect(
      verifyAndConsumeVoucherQuota(voucher, ledger, {
        nowMs: now,
        expectedPublicKey: kp.publicKey,
        knownKeyIds: [env.RECEIPT_MLDSA87_KID],
        verifiedSignatureCache: cache,
      }).ok
    ).toBe(true);

    // Even after the signature is cached, a revoked kid must fail closed.
    expect(
      verifyAndConsumeVoucherQuota(voucher, ledger, {
        nowMs: now + 1,
        expectedPublicKey: kp.publicKey,
        knownKeyIds: [env.RECEIPT_MLDSA87_KID],
        revokedKeyIds: [env.RECEIPT_MLDSA87_KID],
        verifiedSignatureCache: cache,
      })
    ).toEqual({ ok: false, reason: "pq_revoked_kid" });

    expect(issueSessionVoucher(env, basePayload, [env.RECEIPT_MLDSA87_KID])).toBeNull();
  });
});
