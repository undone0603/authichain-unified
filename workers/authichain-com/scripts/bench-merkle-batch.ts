/**
 * Reproducible benchmark: naive per-call ML-DSA-87 signing vs 1-second
 * Merkle-batched root signing for 4,000+ receipts.
 *
 * Usage:
 *   cd workers/authichain-com
 *   npx tsx scripts/bench-merkle-batch.ts
 *
 * Uses a deterministic test seed only ($0 spend, zero real private keys).
 */
import { webcrypto } from "node:crypto";
if (!(globalThis as { crypto?: unknown }).crypto) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
}

import {
  MLDSA87_SEED_LEN,
  mlDsa87KeypairFromSeed,
  signMlDsa87,
} from "../src/pq/mldsa87";
import {
  MerkleBatchAggregator,
  measureProofBytes,
  verifyBatchedReceiptProof,
} from "../src/pq/merkle-batch";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1
  );
  return sorted[Math.max(0, idx)]!;
}

function makeReceiptPayload(batchIdx: number, itemIdx: number): string {
  return JSON.stringify({
    v: "receipt/0.1",
    batch: batchIdx,
    seq: itemIdx,
    payTo: "0x1111111111111111111111111111111111111111",
    tx: `0x${(batchIdx * 1000 + itemIdx).toString(16).padStart(64, "0")}`,
    verdict: "settled",
    amountAtomic: "10000",
  });
}

const BATCH_COUNT = 60; // 60 x 1-second windows = 1 minute
const RECEIPTS_PER_BATCH = 67; // 60 * 67 = 4,020 receipts/min (> 4,000/min target)
const TOTAL_RECEIPTS = BATCH_COUNT * RECEIPTS_PER_BATCH;
const NAIVE_SAMPLE_SIZE = 50;

const seed = new Uint8Array(MLDSA87_SEED_LEN).fill(0x77);
const kp = mlDsa87KeypairFromSeed(seed);
const env = {
  RECEIPT_MLDSA87_SIGNING_KEY: toHex(seed),
  RECEIPT_MLDSA87_KID: "mldsa87-bench-1",
};
const encoder = new TextEncoder();

// 1) Naive per-call ML-DSA-87 signing (pre-derived keypair, best-case baseline).
const naiveTimesMs: number[] = [];
const naiveStart = performance.now();
for (let i = 0; i < NAIVE_SAMPLE_SIZE; i++) {
  const payloadBytes = encoder.encode(makeReceiptPayload(0, i));
  const t0 = performance.now();
  signMlDsa87(kp.secretKey, payloadBytes);
  naiveTimesMs.push(performance.now() - t0);
}
const naiveElapsedMs = performance.now() - naiveStart;
naiveTimesMs.sort((a, b) => a - b);

const naiveReceiptsPerSec = (NAIVE_SAMPLE_SIZE / naiveElapsedMs) * 1_000;
const naiveReceiptsPerMin = naiveReceiptsPerSec * 60;
const naiveP99Ms = percentile(naiveTimesMs, 99);
const naiveMeanMs =
  naiveTimesMs.reduce((a, b) => a + b, 0) / naiveTimesMs.length;

// 2) 1-second Merkle-batched root signing (all 4,020 receipts hashed, batched, signed, proofs generated).
const batchTimesMs: number[] = [];
let totalProofBytes = 0;
let maxProofBytes = 0;
let lastSiblings = 0;
let sampleVerifyPayload = "";
let sampleVerifyBatch: ReturnType<MerkleBatchAggregator["flush"]> = null;

const agg = new MerkleBatchAggregator(env, {
  windowMs: 1_000,
  maxBatchSize: 1_000,
  batchIdPrefix: "bench",
});

const batchStart = performance.now();
for (let b = 0; b < BATCH_COUNT; b++) {
  const baseTs = 1_767_000_000_000 + b * 1_000;
  for (let i = 0; i < RECEIPTS_PER_BATCH; i++) {
    const payload = makeReceiptPayload(b, i);
    agg.add(payload, baseTs + i);
    if (b === 0 && i === 0) sampleVerifyPayload = payload;
  }
  const flushed = agg.flush(baseTs + 1_000);
  if (!flushed) throw new Error("Batch flush failed unexpectedly");
  batchTimesMs.push(flushed.build_and_sign_ms);

  for (const item of flushed.items) {
    const sz = measureProofBytes(item.proof);
    totalProofBytes += sz;
    if (sz > maxProofBytes) maxProofBytes = sz;
    lastSiblings = item.proof.siblings.length;
  }
  if (b === 0) sampleVerifyBatch = flushed;
}
const batchTotalMs = performance.now() - batchStart;
batchTimesMs.sort((a, b) => a - b);

const batchedReceiptsPerSec = (TOTAL_RECEIPTS / batchTotalMs) * 1_000;
const batchedReceiptsPerMin = batchedReceiptsPerSec * 60;
const batchedMeanMs =
  batchTimesMs.reduce((a, b) => a + b, 0) / batchTimesMs.length;
const batchedP99Ms = percentile(batchTimesMs, 99);
const avgProofBytes = totalProofBytes / TOTAL_RECEIPTS;

// 3) Proof verification check timing (leaf -> root -> ML-DSA-87 signature)
const verifyStart = performance.now();
for (let i = 0; i < 10; i++) {
  const res = verifyBatchedReceiptProof(
    sampleVerifyPayload,
    sampleVerifyBatch!.items[0]!.proof,
    sampleVerifyBatch!.batch,
    {
      expectedPublicKey: kp.publicKey,
      knownKeyIds: [env.RECEIPT_MLDSA87_KID],
    }
  );
  if (!res.ok) throw new Error(`Proof verify failed: ${res.reason}`);
}
const verifyAvgMs = (performance.now() - verifyStart) / 10;

const result = {
  runtime: {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
  },
  workload: {
    batches: BATCH_COUNT,
    receipts_per_batch: RECEIPTS_PER_BATCH,
    total_receipts: TOTAL_RECEIPTS,
    naive_sample_size: NAIVE_SAMPLE_SIZE,
  },
  naive_per_call_mldsa87: {
    mean_ms_per_receipt: Number(naiveMeanMs.toFixed(2)),
    p99_ms_per_receipt: Number(naiveP99Ms.toFixed(2)),
    receipts_per_sec: Number(naiveReceiptsPerSec.toFixed(2)),
    receipts_per_min: Number(naiveReceiptsPerMin.toFixed(0)),
  },
  merkle_batched_1s_mldsa87: {
    total_wall_ms_for_all_receipts: Number(batchTotalMs.toFixed(2)),
    mean_batch_build_and_sign_ms: Number(batchedMeanMs.toFixed(2)),
    p99_batch_build_and_sign_ms: Number(batchedP99Ms.toFixed(2)),
    receipts_per_sec: Number(batchedReceiptsPerSec.toFixed(2)),
    receipts_per_min: Number(batchedReceiptsPerMin.toFixed(0)),
    speedup_vs_naive: Number(
      (batchedReceiptsPerSec / naiveReceiptsPerSec).toFixed(2)
    ),
    avg_proof_bytes_json: Number(avgProofBytes.toFixed(1)),
    max_proof_bytes_json: maxProofBytes,
    tree_depth_siblings: lastSiblings,
    compact_binary_sibling_bytes: lastSiblings * 32,
    avg_full_verify_ms: Number(verifyAvgMs.toFixed(2)),
  },
};

console.log(JSON.stringify(result, null, 2));
