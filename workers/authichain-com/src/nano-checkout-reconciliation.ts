/**
 * Nano.to checkout-status reconciliation with independent Nano chain proof.
 *
 * The provider check URL identifies a candidate payment block. This module
 * requires that provider status match the fixed AuthiChain order and then
 * independently verifies the confirmed Nano send block before writing a
 * settlement receipt. It does not receive the Nano block, send funds, or
 * release an entitlement.
 */
import type { D1Like } from "./email-optin.ts";
import {
  readNanoBlockInfo,
  verifyConfirmedNanoSend,
  type NanoSendProof,
} from "./nano-settlement.ts";

type NanoStatement = {
  run(): Promise<unknown>;
  first?<T = Record<string, unknown>>(): Promise<T | null>;
};

type CheckoutOrder = {
  request_id: string;
  offer_id: string;
  amount_usd_cents: number;
  provider_checkout_id: string | null;
  check_url: string | null;
  receive_address: string | null;
  state: string;
};

type CheckoutSettlement = {
  request_id: string;
  checkout_id: string;
  block_hash: string;
  sender_account: string;
  receive_address: string;
  amount_raw: string;
  proof_json: string;
  verified_at: string;
};

export type NanoCheckoutReconciliationEnv = {
  DB?: D1Like;
  NANO_RPC_API_KEY?: string;
  X402_FREE_IP_SALT?: string;
};

export type NanoCheckoutReconciliationOptions = {
  fetchImpl?: typeof fetch;
  now?: Date;
};

const STATUS_PATH = "/api/nano/reconcile";
const MAX_BODY_BYTES = 1_024;

const RECONCILE_RATE_LIMIT = 10;
const RATE_WINDOW_SECONDS = 3_600;

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function chargeReconcileRateLimit(
  db: D1Like,
  salt: string,
  ip: string,
  now: Date
): Promise<boolean> {
  const ipHash = await sha256Hex("nano-reconcile:" + salt + ":" + ip);
  const epoch = Math.floor(now.getTime() / 1000);
  await run(
    db,
    "INSERT INTO nano_checkout_rate (ip_hash, window_start, hits) VALUES (?1, ?2, 1) " +
      "ON CONFLICT(ip_hash) DO UPDATE SET " +
      "hits = CASE WHEN nano_checkout_rate.window_start <= (?2 - ?3) THEN 1 ELSE nano_checkout_rate.hits + 1 END, " +
      "window_start = CASE WHEN nano_checkout_rate.window_start <= (?2 - ?3) THEN ?2 ELSE nano_checkout_rate.window_start END",
    ipHash,
    epoch,
    RATE_WINDOW_SECONDS
  );
  const row = await first<{ hits: number }>(
    db,
    "SELECT hits FROM nano_checkout_rate WHERE ip_hash = ?1",
    ipHash
  );
  return Boolean(row && Number(row.hits) <= RECONCILE_RATE_LIMIT);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "CDN-Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname;
}

function allowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return (
    origin === null ||
    origin === "https://authichain.com" ||
    origin === "https://www.authichain.com"
  );
}

function validRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

function safeCheckUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname === "rpc.nano.to" &&
      !url.port &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith("/check/") &&
      url.pathname.length > "/check/".length
    );
  } catch {
    return false;
  }
}

async function first<T>(db: D1Like, sql: string, ...values: unknown[]): Promise<T | null> {
  const statement = db.prepare(sql).bind(...values) as NanoStatement;
  if (typeof statement.first !== "function") throw new Error("d1_first_unavailable");
  return statement.first<T>();
}

async function run(db: D1Like, sql: string, ...values: unknown[]): Promise<void> {
  await db.prepare(sql).bind(...values).run();
}

export function parseNanoCheckoutStatus(
  payload: unknown,
  order: CheckoutOrder
):
  | { ok: true; blockHash: string; amountRaw: string }
  | { ok: false; reason: string } {
  if (!isRecord(payload)) return { ok: false, reason: "provider_status_not_object" };
  if (payload.id !== order.provider_checkout_id) {
    return { ok: false, reason: "checkout_id_mismatch" };
  }

  const state = String(payload.status || payload.state || "").toLowerCase();
  if (payload.expired === true || state === "expired") {
    return { ok: false, reason: "checkout_expired" };
  }
  if (state === "detected" || state === "pending") {
    return { ok: false, reason: "block_not_confirmed" };
  }

  // The official @nano/wallet monitor considers a check result confirmed when
  // it contains a block and is not in the intermediate "detected" state.
  // The SDK's successful response example uses a block hash string and a
  // top-level amount_raw, not necessarily a nested block object.
  let blockHash: unknown = payload.block;
  if (isRecord(payload.block)) blockHash = payload.block.hash;
  if (
    typeof blockHash !== "string" ||
    !/^[0-9a-f]{64}$/i.test(blockHash)
  ) {
    return { ok: false, reason: "provider_block_hash_missing" };
  }

  const amountRaw =
    typeof payload.amount_raw === "string"
      ? payload.amount_raw
      : isRecord(payload.block) && typeof payload.block.amount_raw === "string"
        ? payload.block.amount_raw
        : null;
  if (!amountRaw || !/^[1-9][0-9]*$/.test(amountRaw)) {
    return { ok: false, reason: "provider_raw_amount_missing" };
  }

  // The original checkout creation response and the stored order are the
  // authority for merchant address and fiat quote. Check-response copies are
  // optional; when supplied, any mismatch is rejected.
  if (payload.address !== undefined && payload.address !== order.receive_address) {
    return { ok: false, reason: "provider_destination_mismatch" };
  }
  if (payload.currency !== undefined && payload.currency !== "USD") {
    return { ok: false, reason: "provider_currency_mismatch" };
  }
  const expectedFiatAmount = (order.amount_usd_cents / 100).toFixed(2);
  if (
    payload.fiat_amount !== undefined &&
    payload.fiat_amount !== expectedFiatAmount
  ) {
    return { ok: false, reason: "provider_fiat_amount_mismatch" };
  }
  if (
    isRecord(payload.metadata) &&
    ((payload.metadata.request_id !== undefined &&
      payload.metadata.request_id !== order.request_id) ||
      (payload.metadata.offer_id !== undefined &&
        payload.metadata.offer_id !== order.offer_id) ||
      (payload.metadata.merchant !== undefined &&
        payload.metadata.merchant !== "AuthiChain"))
  ) {
    return { ok: false, reason: "provider_metadata_mismatch" };
  }

  return { ok: true, blockHash, amountRaw };
}

async function fetchCheckoutStatus(
  url: string,
  apiKey: string,
  fetchImpl: typeof fetch
): Promise<unknown> {
  if (!safeCheckUrl(url)) throw new Error("checkout_check_url_invalid");
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + apiKey,
    },
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error("checkout_check_http_error");
  const parsed = (await response.json()) as unknown;
  if (isRecord(parsed) && parsed.error !== undefined && !parsed.block) {
    throw new Error("checkout_check_error");
  }
  return parsed;
}

function existingSettlementResponse(settlement: CheckoutSettlement): Response {
  return json({
    ok: true,
    state: "settled",
    idempotentReplay: true,
    requestId: settlement.request_id,
    checkoutId: settlement.checkout_id,
    blockHash: settlement.block_hash,
    amountRaw: settlement.amount_raw,
    receiveAddress: settlement.receive_address,
    verifiedAt: settlement.verified_at,
    fulfillment: "disabled",
    notice:
      "Incoming Nano send is independently confirmed. The account may still need a separate receive block before funds become spendable; no wallet signing was performed.",
  });
}

/**
 * POST /api/nano/reconcile with requestId.
 * Repeats are safe. D1 uniqueness on request, checkout and block hash prevents
 * double-crediting the same send. No fulfillment is performed here.
 */
export async function tryHandleNanoCheckoutReconciliation(
  request: Request,
  env: NanoCheckoutReconciliationEnv,
  options: NanoCheckoutReconciliationOptions = {}
): Promise<Response | null> {
  if (normalizePath(new URL(request.url).pathname) !== STATUS_PATH) return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!allowedOrigin(request)) return json({ error: "forbidden_origin" }, 403);
  if (
    !env.DB ||
    !env.NANO_RPC_API_KEY?.trim() ||
    !env.X402_FREE_IP_SALT?.trim()
  ) {
    return json({ error: "nano_reconciliation_not_configured" }, 503);
  }
  const ip = request.headers.get("cf-connecting-ip")?.trim();
  if (!ip || ip.length > 128) {
    return json({ error: "client_ip_unavailable" }, 503);
  }
  const now = options.now ?? new Date();
  try {
    const allowed = await chargeReconcileRateLimit(
      env.DB,
      env.X402_FREE_IP_SALT,
      ip,
      now
    );
    if (!allowed) return json({ error: "rate_limited" }, 429);
  } catch {
    return json({ error: "rate_limit_unavailable" }, 503);
  }
  if (request.headers.get("content-type")?.toLowerCase().includes("application/json") !== true) {
    return json({ error: "application_json_required" }, 415);
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
      return json({ error: "request_too_large" }, 413);
    }
    body = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (
    !isRecord(body) ||
    Object.keys(body).some((key) => key !== "requestId") ||
    !validRequestId(body.requestId)
  ) {
    return json({ error: "request_id_required" }, 400);
  }

  let order: CheckoutOrder | null;
  let previous: CheckoutSettlement | null;
  try {
    order = await first<CheckoutOrder>(
      env.DB,
      "SELECT request_id, offer_id, amount_usd_cents, provider_checkout_id, check_url, receive_address, state " +
        "FROM nano_checkout_orders WHERE request_id = ?1",
      body.requestId
    );
    previous = await first<CheckoutSettlement>(
      env.DB,
      "SELECT request_id, checkout_id, block_hash, sender_account, receive_address, amount_raw, proof_json, verified_at " +
        "FROM nano_settlements WHERE request_id = ?1",
      body.requestId
    );
  } catch {
    return json({ error: "settlement_store_unavailable" }, 503);
  }
  if (previous) {
    if (
      !order ||
      previous.checkout_id !== order.provider_checkout_id ||
      previous.receive_address !== order.receive_address
    ) {
      return json(
        {
          ok: false,
          state: "reconcile_required",
          reason: "stored_settlement_order_mismatch",
          requestId: body.requestId,
          fulfillment: "disabled",
        },
        409
      );
    }
    return existingSettlementResponse(previous);
  }
  if (
    !order ||
    order.state !== "pending_confirmation" ||
    !order.provider_checkout_id ||
    !order.check_url ||
    !order.receive_address
  ) {
    return json({ error: "checkout_not_reconcilable" }, 409);
  }

  let providerStatus: unknown;
  try {
    providerStatus = await fetchCheckoutStatus(
      order.check_url,
      env.NANO_RPC_API_KEY,
      options.fetchImpl ?? fetch
    );
  } catch {
    return json({ error: "checkout_status_unavailable_or_invalid" }, 503);
  }

  const candidate = parseNanoCheckoutStatus(providerStatus, order);
  if (!candidate.ok) {
    const pendingReasons = new Set([
      "checkout_not_complete",
      "block_not_confirmed",
    ]);
    return json(
      {
        ok: false,
        state: pendingReasons.has(candidate.reason)
          ? "pending_confirmation"
          : "reconcile_required",
        reason: candidate.reason,
        requestId: order.request_id,
        fulfillment: "disabled",
      },
      pendingReasons.has(candidate.reason) ? 202 : 409
    );
  }

  let proof: NanoSendProof;
  try {
    const info = await readNanoBlockInfo(candidate.blockHash, {
      fetchImpl: options.fetchImpl ?? fetch,
      apiKey: env.NANO_RPC_API_KEY,
    });
    proof = verifyConfirmedNanoSend({
      blockHash: candidate.blockHash,
      expectedReceiveAddress: order.receive_address,
      expectedAmountRaw: candidate.amountRaw,
      blockInfo: info,
    });
  } catch {
    return json(
      {
        ok: false,
        state: "pending_confirmation",
        reason: "nano_chain_proof_unavailable",
        requestId: order.request_id,
        fulfillment: "disabled",
      },
      202
    );
  }

  if (!proof.verified) {
    const pending = proof.reason === "block_not_confirmed";
    return json(
      {
        ok: false,
        state: pending ? "pending_confirmation" : "reconcile_required",
        reason: proof.reason,
        requestId: order.request_id,
        fulfillment: "disabled",
      },
      pending ? 202 : 409
    );
  }

  const verifiedAt = now.toISOString();
  const proofJson = JSON.stringify({
    version: "nano-confirmed-send-proof/v1",
    provider: "nano.to",
    checkoutId: order.provider_checkout_id,
    requestId: order.request_id,
    offerId: order.offer_id,
    amountUsdCents: order.amount_usd_cents,
    ...proof,
    verifiedAt,
  });

  try {
    await run(
      env.DB,
      "INSERT INTO nano_settlements " +
        "(request_id, checkout_id, block_hash, sender_account, receive_address, amount_raw, proof_json, verified_at) " +
        "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT DO NOTHING",
      order.request_id,
      order.provider_checkout_id,
      proof.blockHash,
      proof.sender,
      proof.receiver,
      proof.amountRaw,
      proofJson,
      verifiedAt
    );

    const saved = await first<CheckoutSettlement>(
      env.DB,
      "SELECT request_id, checkout_id, block_hash, sender_account, receive_address, amount_raw, proof_json, verified_at " +
        "FROM nano_settlements WHERE request_id = ?1",
      order.request_id
    );
    if (!saved) throw new Error("settlement_insert_missing");
    if (
      saved.checkout_id !== order.provider_checkout_id ||
      saved.block_hash !== proof.blockHash ||
      saved.amount_raw !== proof.amountRaw
    ) {
      return json(
        {
          ok: false,
          state: "reconcile_required",
          reason: "settlement_uniqueness_conflict",
          requestId: order.request_id,
          fulfillment: "disabled",
        },
        409
      );
    }
    return existingSettlementResponse(saved);
  } catch {
    return json(
      {
        ok: false,
        state: "reconcile_required",
        reason: "settlement_persistence_failed",
        requestId: order.request_id,
        fulfillment: "disabled",
      },
      503
    );
  }
}
