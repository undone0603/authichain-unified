/**
 * Prepaid x402 session quota verifier helper (hot-path, zero-RPC).
 *
 * Allows agents to settle once via x402 for a prepaid bucket of receipts and
 * consume quota on the hot path using an ML-DSA-87-signed voucher token without
 * issuing a synchronous on-chain facilitator RPC call per request.
 *
 * Guardrails:
 * - Zero duplicated crypto: reuses `signReceiptWithMlDsa87` and
 *   `enforceMlDsa87Envelope` from `./mldsa87.ts`.
 * - Respects `revokedKeyIds`, `knownKeyIds`, and `expectedPublicKey`.
 * - Fail-closed on expired, malformed, tampered, revoked, or exhausted vouchers.
 * - Zero network / RPC calls on the hot path.
 */
import {
  enforceMlDsa87Envelope,
  signReceiptWithMlDsa87,
  type MlDsa87Env,
  type MlDsa87SignatureEnvelope,
  type MlDsa87VerifyOptions,
} from "./mldsa87";

export const VOUCHER_VERSION = "x402-voucher/v1" as const;
export const VOUCHER_NETWORK = "eip155:8453" as const;

export type SessionVoucherPayload = {
  version: typeof VOUCHER_VERSION;
  voucher_id: string;
  subject: string;
  network: typeof VOUCHER_NETWORK;
  max_receipts: number;
  unit_price_atomic: string;
  issued_at_ms: number;
  expires_at_ms: number;
};

export type SignedSessionVoucher = {
  payload: SessionVoucherPayload;
  signature: MlDsa87SignatureEnvelope;
};

export interface VoucherQuotaLedger {
  /**
   * Atomically consume `cost` units from `voucherId` up to `maxReceipts`.
   * Returns `{ ok: true, consumed, remaining }` if sufficient quota remains,
   * otherwise `{ ok: false, consumed, remaining }`.
   */
  consume(
    voucherId: string,
    maxReceipts: number,
    cost: number
  ): { ok: boolean; consumed: number; remaining: number };
  getConsumed(voucherId: string): number;
}

export class InMemoryVoucherQuotaLedger implements VoucherQuotaLedger {
  private readonly usage = new Map<string, number>();

  consume(
    voucherId: string,
    maxReceipts: number,
    cost = 1
  ): { ok: boolean; consumed: number; remaining: number } {
    const current = this.usage.get(voucherId) ?? 0;
    if (cost <= 0 || current + cost > maxReceipts) {
      return {
        ok: false,
        consumed: current,
        remaining: Math.max(0, maxReceipts - current),
      };
    }
    const next = current + cost;
    this.usage.set(voucherId, next);
    return {
      ok: true,
      consumed: next,
      remaining: maxReceipts - next,
    };
  }

  getConsumed(voucherId: string): number {
    return this.usage.get(voucherId) ?? 0;
  }
}

export type VoucherVerifyFailureReason =
  | "voucher_malformed"
  | "voucher_expired"
  | "voucher_quota_exhausted"
  | "voucher_invalid_cost"
  | "pq_missing"
  | "pq_malformed"
  | "pq_unknown_kid"
  | "pq_revoked_kid"
  | "pq_invalid";

export type VoucherConsumeResult =
  | {
      ok: true;
      voucher_id: string;
      subject: string;
      consumed: number;
      remaining: number;
      settlement_mode: "prepaid_off_hot_path";
    }
  | {
      ok: false;
      reason: VoucherVerifyFailureReason;
      remaining?: number;
    };

export type VerifyVoucherOptions = MlDsa87VerifyOptions & {
  nowMs?: number;
  cost?: number;
  /**
   * Optional hot-path cache of already-verified voucher signatures keyed by
   * `voucher_id:signature`. Expiration and `revokedKeyIds` / `knownKeyIds` are
   * still checked on every single call.
   */
  verifiedSignatureCache?: Set<string>;
};

export function canonicalVoucherPayload(payload: SessionVoucherPayload): string {
  return JSON.stringify({
    version: payload.version,
    voucher_id: payload.voucher_id,
    subject: payload.subject,
    network: payload.network,
    max_receipts: payload.max_receipts,
    unit_price_atomic: payload.unit_price_atomic,
    issued_at_ms: payload.issued_at_ms,
    expires_at_ms: payload.expires_at_ms,
  });
}

function isValidVoucherPayload(p: unknown): p is SessionVoucherPayload {
  if (!p || typeof p !== "object" || Array.isArray(p)) return false;
  const v = p as Partial<SessionVoucherPayload>;
  return (
    v.version === VOUCHER_VERSION &&
    v.network === VOUCHER_NETWORK &&
    typeof v.voucher_id === "string" &&
    v.voucher_id.trim().length > 0 &&
    v.voucher_id === v.voucher_id.trim() &&
    typeof v.subject === "string" &&
    v.subject.trim().length > 0 &&
    typeof v.max_receipts === "number" &&
    Number.isInteger(v.max_receipts) &&
    v.max_receipts > 0 &&
    typeof v.unit_price_atomic === "string" &&
    /^[0-9]+$/.test(v.unit_price_atomic) &&
    typeof v.issued_at_ms === "number" &&
    Number.isFinite(v.issued_at_ms) &&
    typeof v.expires_at_ms === "number" &&
    Number.isFinite(v.expires_at_ms) &&
    v.expires_at_ms > v.issued_at_ms
  );
}

/**
 * Issue a signed prepaid x402 session voucher using ML-DSA-87.
 * Returns null if the signer is unconfigured or its `kid` is revoked.
 */
export function issueSessionVoucher(
  env: MlDsa87Env | undefined,
  payload: SessionVoucherPayload,
  revokedKeyIds: readonly string[] = []
): SignedSessionVoucher | null {
  if (!isValidVoucherPayload(payload)) return null;
  const canonical = canonicalVoucherPayload(payload);
  const signature = signReceiptWithMlDsa87(env, canonical, revokedKeyIds);
  if (!signature) return null;
  return { payload, signature };
}

/**
 * Hot-path zero-RPC verifier and quota decrementer for a prepaid x402 voucher.
 *
 * Checks:
 *  1. Payload shape & expiry
 *  2. Revocation & known key IDs (always checked, never bypassed by cache)
 *  3. ML-DSA-87 signature (via `enforceMlDsa87Envelope`, optionally cached per voucher)
 *  4. Quota availability & atomic decrement in `ledger`
 */
export function verifyAndConsumeVoucherQuota(
  voucher: SignedSessionVoucher,
  ledger: VoucherQuotaLedger,
  opts: VerifyVoucherOptions = {}
): VoucherConsumeResult {
  if (!voucher || !isValidVoucherPayload(voucher.payload)) {
    return { ok: false, reason: "voucher_malformed" };
  }
  const cost = opts.cost ?? 1;
  if (!Number.isInteger(cost) || cost <= 0) {
    return { ok: false, reason: "voucher_invalid_cost" };
  }

  const nowMs = opts.nowMs ?? Date.now();
  if (nowMs >= voucher.payload.expires_at_ms) {
    return { ok: false, reason: "voucher_expired" };
  }

  const sig = voucher.signature;
  if (!sig || typeof sig !== "object" || Array.isArray(sig)) {
    return { ok: false, reason: "pq_missing" };
  }
  if (opts.revokedKeyIds?.includes(sig.kid)) {
    return { ok: false, reason: "pq_revoked_kid" };
  }
  if (opts.knownKeyIds && !opts.knownKeyIds.includes(sig.kid)) {
    return { ok: false, reason: "pq_unknown_kid" };
  }

  const canonical = canonicalVoucherPayload(voucher.payload);
  const cacheKey = `${voucher.payload.voucher_id}:${sig.kid}:${sig.payload_sha384}:${sig.signature}`;
  const isCached = opts.verifiedSignatureCache?.has(cacheKey) ?? false;

  if (!isCached) {
    const verification = enforceMlDsa87Envelope(canonical, sig, opts);
    if (!verification.ok) {
      return { ok: false, reason: verification.reason };
    }
    opts.verifiedSignatureCache?.add(cacheKey);
  }

  const charge = ledger.consume(
    voucher.payload.voucher_id,
    voucher.payload.max_receipts,
    cost
  );
  if (!charge.ok) {
    return {
      ok: false,
      reason: "voucher_quota_exhausted",
      remaining: charge.remaining,
    };
  }

  return {
    ok: true,
    voucher_id: voucher.payload.voucher_id,
    subject: voucher.payload.subject,
    consumed: charge.consumed,
    remaining: charge.remaining,
    settlement_mode: "prepaid_off_hot_path",
  };
}
