/**
 * High-throughput, post-quantum Merkle-batched receipt aggregator.
 *
 * Hashes individual receipt payloads into domain-separated SHA-256 leaves
 * (RFC 6962 style: 0x00 prefix for leaves, 0x01 for internal nodes) to prevent
 * second-preimage attacks, builds a binary Merkle tree for each batch window
 * (default: 1 second / up to 1,000 receipts), and signs ONLY the Merkle root
 * with NIST FIPS 204 ML-DSA-87 by reusing `./mldsa87.ts`.
 *
 * Guardrails:
 * - Zero duplicated crypto: reuses `signReceiptWithMlDsa87` and
 *   `enforceMlDsa87Envelope` from `./mldsa87.ts`.
 * - Respects `revokedKeyIds`, `knownKeyIds`, and `expectedPublicKey`.
 * - Pure JS/TS, Cloudflare Workers compatible ($0 spend, no WASM compile cost).
 */
import { sha256 } from "@noble/hashes/sha2.js";
import {
  enforceMlDsa87Envelope,
  signReceiptWithMlDsa87,
  type MlDsa87EnforcementResult,
  type MlDsa87Env,
  type MlDsa87SignatureEnvelope,
  type MlDsa87VerifyOptions,
} from "./mldsa87";

export const MERKLE_BATCH_VERSION = "authichain-merkle-batch/v1" as const;
export const MERKLE_HASH_ALG = "SHA-256" as const;
export const MERKLE_LEAF_DOMAIN = 0x00;
export const MERKLE_NODE_DOMAIN = 0x01;
export const DEFAULT_BATCH_WINDOW_MS = 1_000;
export const DEFAULT_MAX_BATCH_SIZE = 1_000;

const textEncoder = new TextEncoder();

export type MerkleSibling = {
  position: "left" | "right";
  hash: string; // lowercase hex (32 bytes = 64 chars)
};

export type MerkleInclusionProof = {
  version: typeof MERKLE_BATCH_VERSION;
  hash_alg: typeof MERKLE_HASH_ALG;
  leaf_index: number;
  tree_size: number;
  leaf_hash: string;
  siblings: MerkleSibling[];
};

export type SignedMerkleBatchHeader = {
  version: typeof MERKLE_BATCH_VERSION;
  hash_alg: typeof MERKLE_HASH_ALG;
  batch_id: string;
  window_start_ms: number;
  window_end_ms: number;
  leaf_count: number;
  merkle_root: string;
};

export type SignedMerkleBatch = {
  header: SignedMerkleBatchHeader;
  signature: MlDsa87SignatureEnvelope;
};

export type BatchedReceiptItem = {
  leaf_index: number;
  leaf_hash: string;
  proof: MerkleInclusionProof;
};

export type FlushedMerkleBatch = {
  batch: SignedMerkleBatch;
  items: BatchedReceiptItem[];
  build_and_sign_ms: number;
};

export type MerkleVerifyFailureReason =
  | "proof_malformed"
  | "leaf_hash_mismatch"
  | "merkle_root_mismatch"
  | "batch_malformed"
  | "pq_missing"
  | "pq_malformed"
  | "pq_unknown_kid"
  | "pq_revoked_kid"
  | "pq_invalid";

export type MerkleVerifyResult =
  | { ok: true; merkle_root: string; leaf_hash: string }
  | { ok: false; reason: MerkleVerifyFailureReason };

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function fromHex(hex: string): Uint8Array | null {
  if (typeof hex !== "string" || hex.length !== 64 || !/^[0-9a-f]{64}$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toPayloadBytes(payload: Uint8Array | string): Uint8Array {
  return typeof payload === "string" ? textEncoder.encode(payload) : payload;
}

/**
 * Domain-separated leaf hash: SHA-256(0x00 || payload).
 * Cannot collide with any internal node hash (which uses 0x01 prefix).
 */
export function hashMerkleLeaf(payload: Uint8Array | string): Uint8Array {
  const bytes = toPayloadBytes(payload);
  const input = new Uint8Array(1 + bytes.length);
  input[0] = MERKLE_LEAF_DOMAIN;
  input.set(bytes, 1);
  return sha256(input);
}

/**
 * Domain-separated internal node hash: SHA-256(0x01 || left || right).
 * Cannot collide with any leaf hash (which uses 0x00 prefix).
 */
export function hashMerkleNode(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length !== 32 || right.length !== 32) {
    throw new Error("Merkle internal node inputs must be 32-byte SHA-256 digests");
  }
  const input = new Uint8Array(65);
  input[0] = MERKLE_NODE_DOMAIN;
  input.set(left, 1);
  input.set(right, 33);
  return sha256(input);
}

/**
 * Deterministic canonical JSON payload signed by ML-DSA-87 for a batch root.
 */
export function canonicalBatchHeaderPayload(header: SignedMerkleBatchHeader): string {
  return JSON.stringify({
    version: header.version,
    hash_alg: header.hash_alg,
    batch_id: header.batch_id,
    window_start_ms: header.window_start_ms,
    window_end_ms: header.window_end_ms,
    leaf_count: header.leaf_count,
    merkle_root: header.merkle_root,
  });
}

export type MerkleTree = {
  leafCount: number;
  root: Uint8Array;
  rootHex: string;
  levels: Uint8Array[][];
};

/**
 * Build a binary SHA-256 Merkle tree from pre-hashed leaf digests.
 * When a level has an odd number of nodes, the final node is promoted to the
 * next level without self-duplication (avoiding CVE-2012-2459-style malleability).
 */
export function buildMerkleTree(leaves: Uint8Array[]): MerkleTree {
  if (leaves.length === 0) {
    throw new Error("Cannot build Merkle tree from empty leaf list");
  }
  const levels: Uint8Array[][] = [leaves];
  let current = leaves;
  while (current.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < current.length; i += 2) {
      if (i + 1 < current.length) {
        next.push(hashMerkleNode(current[i]!, current[i + 1]!));
      } else {
        // Promote odd trailing node directly to prevent duplicate-leaf malleability.
        next.push(current[i]!);
      }
    }
    levels.push(next);
    current = next;
  }
  const root = current[0]!;
  return {
    leafCount: leaves.length,
    root,
    rootHex: toHex(root),
    levels,
  };
}

/**
 * Generate a compact O(log N) inclusion proof for leafIndex in tree.
 */
export function generateMerkleProof(
  tree: MerkleTree,
  leafIndex: number
): MerkleInclusionProof {
  if (
    !Number.isInteger(leafIndex) ||
    leafIndex < 0 ||
    leafIndex >= tree.leafCount
  ) {
    throw new RangeError(
      `leafIndex ${leafIndex} out of bounds for tree_size ${tree.leafCount}`
    );
  }
  const siblings: MerkleSibling[] = [];
  let idx = leafIndex;
  for (let level = 0; level < tree.levels.length - 1; level++) {
    const nodes = tree.levels[level]!;
    const isRight = (idx & 1) === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    if (siblingIdx < nodes.length) {
      siblings.push({
        position: isRight ? "left" : "right",
        hash: toHex(nodes[siblingIdx]!),
      });
    }
    idx = idx >> 1;
  }
  return {
    version: MERKLE_BATCH_VERSION,
    hash_alg: MERKLE_HASH_ALG,
    leaf_index: leafIndex,
    tree_size: tree.leafCount,
    leaf_hash: toHex(tree.levels[0]![leafIndex]!),
    siblings,
  };
}

/**
 * Compute serialized JSON byte length of an inclusion proof.
 */
export function measureProofBytes(proof: MerkleInclusionProof): number {
  return textEncoder.encode(JSON.stringify(proof)).length;
}

function isValidHeader(header: unknown): header is SignedMerkleBatchHeader {
  if (!header || typeof header !== "object" || Array.isArray(header)) {
    return false;
  }
  const h = header as Partial<SignedMerkleBatchHeader>;
  return (
    h.version === MERKLE_BATCH_VERSION &&
    h.hash_alg === MERKLE_HASH_ALG &&
    typeof h.batch_id === "string" &&
    h.batch_id.length > 0 &&
    typeof h.window_start_ms === "number" &&
    Number.isFinite(h.window_start_ms) &&
    typeof h.window_end_ms === "number" &&
    Number.isFinite(h.window_end_ms) &&
    h.window_end_ms >= h.window_start_ms &&
    typeof h.leaf_count === "number" &&
    Number.isInteger(h.leaf_count) &&
    h.leaf_count >= 1 &&
    fromHex(h.merkle_root ?? "") !== null
  );
}

/**
 * Compute the Merkle root implied by a leaf payload and inclusion proof.
 * Returns null if the proof is malformed or leaf digest does not match.
 */
export function verifyMerkleInclusion(
  payload: Uint8Array | string,
  proof: MerkleInclusionProof,
  expectedRootHex: string
): { ok: true; leaf_hash: string; merkle_root: string } | { ok: false; reason: "proof_malformed" | "leaf_hash_mismatch" | "merkle_root_mismatch" } {
  if (
    !proof ||
    proof.version !== MERKLE_BATCH_VERSION ||
    proof.hash_alg !== MERKLE_HASH_ALG ||
    !Number.isInteger(proof.tree_size) ||
    proof.tree_size < 1 ||
    !Number.isInteger(proof.leaf_index) ||
    proof.leaf_index < 0 ||
    proof.leaf_index >= proof.tree_size ||
    !Array.isArray(proof.siblings) ||
    fromHex(expectedRootHex) === null
  ) {
    return { ok: false, reason: "proof_malformed" };
  }

  const computedLeaf = hashMerkleLeaf(payload);
  const computedLeafHex = toHex(computedLeaf);
  if (computedLeafHex !== proof.leaf_hash) {
    return { ok: false, reason: "leaf_hash_mismatch" };
  }

  // Verify exact expected sibling count & positions for the odd-promotion tree shape.
  let current = computedLeaf;
  let idx = proof.leaf_index;
  let levelSize = proof.tree_size;
  let sibCursor = 0;

  while (levelSize > 1) {
    const isRight = (idx & 1) === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1;
    if (siblingIdx < levelSize) {
      const sib = proof.siblings[sibCursor++];
      if (!sib) return { ok: false, reason: "proof_malformed" };
      const expectedPos = isRight ? "left" : "right";
      if (sib.position !== expectedPos) {
        return { ok: false, reason: "proof_malformed" };
      }
      const sibBytes = fromHex(sib.hash);
      if (!sibBytes) return { ok: false, reason: "proof_malformed" };
      current = isRight
        ? hashMerkleNode(sibBytes, current)
        : hashMerkleNode(current, sibBytes);
    }
    idx = idx >> 1;
    levelSize = (levelSize + 1) >> 1;
  }

  if (sibCursor !== proof.siblings.length) {
    return { ok: false, reason: "proof_malformed" };
  }

  const rootHex = toHex(current);
  if (rootHex !== expectedRootHex) {
    return { ok: false, reason: "merkle_root_mismatch" };
  }
  return { ok: true, leaf_hash: computedLeafHex, merkle_root: rootHex };
}

/**
 * Standalone verifier checking:
 *   leaf payload -> SHA-256 Merkle inclusion proof -> root -> ML-DSA-87 signature
 *
 * Delegates signature verification directly to `enforceMlDsa87Envelope` so
 * `revokedKeyIds`, `knownKeyIds`, and `expectedPublicKey` behave identically
 * to single-receipt verification.
 */
export function verifyBatchedReceiptProof(
  payload: Uint8Array | string,
  proof: MerkleInclusionProof,
  batch: SignedMerkleBatch,
  opts: MlDsa87VerifyOptions = {}
): MerkleVerifyResult {
  if (!batch || !isValidHeader(batch.header)) {
    return { ok: false, reason: "batch_malformed" };
  }
  if (proof?.tree_size !== batch.header.leaf_count) {
    return { ok: false, reason: "proof_malformed" };
  }

  const inclusion = verifyMerkleInclusion(payload, proof, batch.header.merkle_root);
  if (!inclusion.ok) {
    return inclusion;
  }

  const canonicalHeader = canonicalBatchHeaderPayload(batch.header);
  const sigResult: MlDsa87EnforcementResult = enforceMlDsa87Envelope(
    canonicalHeader,
    batch.signature,
    opts
  );
  if (!sigResult.ok) {
    return { ok: false, reason: sigResult.reason };
  }

  return {
    ok: true,
    merkle_root: inclusion.merkle_root,
    leaf_hash: inclusion.leaf_hash,
  };
}

export type MerkleBatchAggregatorOptions = {
  windowMs?: number;
  maxBatchSize?: number;
  revokedKeyIds?: readonly string[];
  batchIdPrefix?: string;
};

/**
 * Accumulates receipt payloads for a window (default 1,000 ms / 1,000 receipts),
 * builds the Merkle tree, signs only the root via ML-DSA-87, and returns
 * compact O(log N) inclusion proofs for every receipt in the window.
 */
export class MerkleBatchAggregator {
  private readonly windowMs: number;
  private readonly maxBatchSize: number;
  private readonly revokedKeyIds: readonly string[];
  private readonly batchIdPrefix: string;
  private leaves: Uint8Array[] = [];
  private windowStartMs: number | null = null;
  private seq = 0;

  constructor(
    private readonly env: MlDsa87Env,
    opts: MerkleBatchAggregatorOptions = {}
  ) {
    this.windowMs = opts.windowMs ?? DEFAULT_BATCH_WINDOW_MS;
    this.maxBatchSize = opts.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE;
    this.revokedKeyIds = opts.revokedKeyIds ?? [];
    this.batchIdPrefix = opts.batchIdPrefix ?? "mbatch";
  }

  get pendingCount(): number {
    return this.leaves.length;
  }

  add(payload: Uint8Array | string, nowMs = Date.now()): number {
    if (this.windowStartMs === null) {
      this.windowStartMs = nowMs;
    }
    const idx = this.leaves.length;
    this.leaves.push(hashMerkleLeaf(payload));
    return idx;
  }

  shouldFlush(nowMs = Date.now()): boolean {
    if (this.leaves.length === 0) return false;
    if (this.leaves.length >= this.maxBatchSize) return true;
    return this.windowStartMs !== null && nowMs - this.windowStartMs >= this.windowMs;
  }

  flush(nowMs = Date.now()): FlushedMerkleBatch | null {
    if (this.leaves.length === 0) return null;
    const t0 = performance.now();

    const leaves = this.leaves;
    const windowStartMs = this.windowStartMs ?? nowMs;
    this.leaves = [];
    this.windowStartMs = null;

    const tree = buildMerkleTree(leaves);
    const batchId = `${this.batchIdPrefix}-${++this.seq}-${windowStartMs}`;
    const header: SignedMerkleBatchHeader = {
      version: MERKLE_BATCH_VERSION,
      hash_alg: MERKLE_HASH_ALG,
      batch_id: batchId,
      window_start_ms: windowStartMs,
      window_end_ms: Math.max(nowMs, windowStartMs),
      leaf_count: tree.leafCount,
      merkle_root: tree.rootHex,
    };

    const canonicalHeader = canonicalBatchHeaderPayload(header);
    const signature = signReceiptWithMlDsa87(
      this.env,
      canonicalHeader,
      this.revokedKeyIds
    );
    if (!signature) {
      return null;
    }

    const items: BatchedReceiptItem[] = new Array(tree.leafCount);
    for (let i = 0; i < tree.leafCount; i++) {
      items[i] = {
        leaf_index: i,
        leaf_hash: toHex(leaves[i]!),
        proof: generateMerkleProof(tree, i),
      };
    }

    return {
      batch: { header, signature },
      items,
      build_and_sign_ms: performance.now() - t0,
    };
  }
}
