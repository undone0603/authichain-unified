/**
 * Nano.to receive-only checkout intake for AuthiChain.
 *
 * This module creates hosted USD-priced Nano invoices and stores their
 * provider references. It does not create/send/receive Nano blocks, hold
 * wallet keys, mark orders paid, grant entitlements, or start paid work.
 *
 * Confirmation/fulfilment is deliberately a separate follow-up: Nano.to's
 * check/webhook contract must be exercised against an actual account, then
 * independently reconciled against confirmed Nano block data before a
 * payment can ever be treated as settled.
 */
import type { D1Like } from "./email-optin.ts";

export const NANO_HEALTH_PATH = "/api/nano/health";
export const NANO_CHECKOUT_PATH = "/api/nano/checkout";
const NANO_RPC_URL = "https://rpc.nano.to";
const MAX_BODY_BYTES = 2_048;
const RATE_LIMIT = 3;
const RATE_WINDOW_SECONDS = 3_600;

type NanoOffer = {
  title: string;
  amountUsd: string;
  amountUsdCents: number;
};

export const NANO_OFFERS: Readonly<Record<string, NanoOffer>> = Object.freeze({
  "mcp-a2a-pilot": {
    title: "AuthiChain MCP/A2A interoperability verification pilot",
    amountUsd: "250.00",
    amountUsdCents: 25_000,
  },
  "itad-one-case-pilot": {
    title: "AuthiChain one-case ITAD evidence review pilot",
    amountUsd: "250.00",
    amountUsdCents: 25_000,
  },
});

type NanoStatement = {
  run(): Promise<unknown>;
  first?<T = Record<string, unknown>>(): Promise<T | null>;
};
type NanoDb = D1Like;

export type NanoPaymentsEnv = {
  DB?: NanoDb;
  NANO_RPC_API_KEY?: string;
  NANO_RECEIVE_ADDRESS?: string;
  X402_FREE_IP_SALT?: string;
};

export type NanoPaymentsOptions = {
  fetchImpl?: typeof fetch;
  now?: Date;
};

type StoredOrder = {
  request_id: string;
  offer_id: string;
  title: string;
  amount_usd_cents: number;
  provider_checkout_id: string | null;
  browser_url: string | null;
  check_url: string | null;
  receive_address: string | null;
  state: "creating" | "pending_confirmation" | "reconcile_required";
};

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

function normalizePath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname;
}

function validRequestId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

function allowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return (
    origin === null ||
    origin === "https://authichain.com" ||
    origin === "https://www.authichain.com"
  );
}

function safeProviderUrl(value: unknown, pathPrefix: "/pay/" | "/check/"): string | null {
  if (typeof value !== "string" || value.length > 512) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "rpc.nano.to" ||
      url.port !== "" ||
      url.username !== "" ||
      url.password !== "" ||
      !url.pathname.startsWith(pathPrefix) ||
      url.pathname.length <= pathPrefix.length
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function first<T>(
  db: NanoDb,
  sql: string,
  ...values: unknown[]
): Promise<T | null> {
  const statement = db.prepare(sql).bind(...values) as NanoStatement;
  if (typeof statement.first !== "function") {
    throw new Error("d1_first_unavailable");
  }
  return statement.first<T>();
}

async function run(
  db: NanoDb,
  sql: string,
  ...values: unknown[]
): Promise<void> {
  await db.prepare(sql).bind(...values).run();
}

async function getOrder(db: NanoDb, requestId: string): Promise<StoredOrder | null> {
  return first<StoredOrder>(
    db,
    `SELECT request_id, offer_id, title, amount_usd_cents,
            provider_checkout_id, browser_url, check_url, receive_address, state
       FROM nano_checkout_orders
      WHERE request_id = ?1`,
    requestId
  );
}

function publicOrder(order: StoredOrder): Response {
  if (order.state === "pending_confirmation" && order.browser_url) {
    return json({
      ok: true,
      rail: "nano",
      provider: "nano.to",
      state: "pending_confirmation",
      requestId: order.request_id,
      offerId: order.offer_id,
      checkoutId: order.provider_checkout_id,
      paymentUrl: order.browser_url,
      amount: { currency: "USD", value: (order.amount_usd_cents / 100).toFixed(2) },
      notice:
        "Invoice created. A hosted checkout or redirect is not settlement proof; AuthiChain has not started work.",
    });
  }
  if (order.state === "reconcile_required") {
    return json(
      {
        ok: false,
        state: "reconcile_required",
        requestId: order.request_id,
        error: "checkout_creation_outcome_requires_manual_reconciliation",
      },
      409
    );
  }
  return json(
    {
      ok: false,
      state: "creating",
      requestId: order.request_id,
      error: "checkout_creation_in_progress",
    },
    409
  );
}

async function chargeRateLimit(
  db: NanoDb,
  salt: string,
  ip: string,
  now: Date
): Promise<boolean> {
  const ipHash = await sha256Hex(`${salt}:${ip}`);
  const epoch = Math.floor(now.getTime() / 1000);
  await run(
    db,
    `INSERT INTO nano_checkout_rate (ip_hash, window_start, hits)
     VALUES (?1, ?2, 1)
     ON CONFLICT(ip_hash) DO UPDATE SET
       hits = CASE
         WHEN nano_checkout_rate.window_start <= (?2 - ?3) THEN 1
         ELSE nano_checkout_rate.hits + 1
       END,
       window_start = CASE
         WHEN nano_checkout_rate.window_start <= (?2 - ?3) THEN ?2
         ELSE nano_checkout_rate.window_start
       END`,
    ipHash,
    epoch,
    RATE_WINDOW_SECONDS
  );
  const row = await first<{ hits: number }>(
    db,
    "SELECT hits FROM nano_checkout_rate WHERE ip_hash = ?1",
    ipHash
  );
  return Boolean(row && Number(row.hits) <= RATE_LIMIT);
}

/**
 * Returns null when the path is not owned by this adapter.
 * This is checkout creation only; no payment status can be set to "paid".
 */
export async function tryHandleNanoPayments(
  request: Request,
  env: NanoPaymentsEnv,
  options: NanoPaymentsOptions = {}
): Promise<Response | null> {
  const pathname = normalizePath(new URL(request.url).pathname);
  if (pathname !== NANO_HEALTH_PATH && pathname !== NANO_CHECKOUT_PATH) {
    return null;
  }

  const configured = Boolean(
    env.DB &&
      env.NANO_RPC_API_KEY?.trim() &&
      env.NANO_RECEIVE_ADDRESS?.trim() &&
      env.X402_FREE_IP_SALT?.trim()
  );

  if (pathname === NANO_HEALTH_PATH) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "method_not_allowed" }, 405);
    }
    return json({
      ok: true,
      provider: "nano.to",
      rail: "nano",
      configured,
      mode: "hosted_checkout_only",
      settlementVerification: configured
        ? "provider_contract_test_and_confirmed_block_proof_required"
        : "not_configured",
      fulfillment: "disabled",
    });
  }

  if (request.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }
  if (!allowedOrigin(request)) {
    return json({ error: "forbidden_origin" }, 403);
  }
  if (!configured || !env.DB || !env.NANO_RPC_API_KEY || !env.NANO_RECEIVE_ADDRESS || !env.X402_FREE_IP_SALT) {
    return json(
      {
        error: "nano_checkout_not_configured",
        requiredServerBindings: [
          "NANO_RPC_API_KEY",
          "NANO_RECEIVE_ADDRESS",
          "X402_FREE_IP_SALT",
          "DB",
        ],
      },
      503
    );
  }
  if (request.headers.get("content-type")?.toLowerCase().includes("application/json") !== true) {
    return json({ error: "application_json_required" }, 415);
  }
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return json({ error: "request_too_large" }, 413);
  }

  const ip = request.headers.get("cf-connecting-ip")?.trim();
  if (!ip || ip.length > 128) {
    return json({ error: "client_ip_unavailable" }, 503);
  }

  const now = options.now ?? new Date();
  try {
    const underLimit = await chargeRateLimit(env.DB, env.X402_FREE_IP_SALT, ip, now);
    if (!underLimit) {
      return json({ error: "rate_limited" }, 429);
    }
  } catch {
    return json({ error: "rate_limit_unavailable" }, 503);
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
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((key) => !["requestId", "offerId"].includes(key))
  ) {
    return json({ error: "invalid_request" }, 400);
  }
  const input = body as { requestId?: unknown; offerId?: unknown };
  if (!validRequestId(input.requestId) || typeof input.offerId !== "string") {
    return json({ error: "request_id_and_offer_id_required" }, 400);
  }
  const offer = NANO_OFFERS[input.offerId];
  if (!offer) {
    return json({ error: "unknown_offer" }, 400);
  }

  let existing: StoredOrder | null;
  try {
    existing = await getOrder(env.DB, input.requestId);
  } catch {
    return json({ error: "order_store_unavailable" }, 503);
  }
  if (existing) {
    if (existing.offer_id !== input.offerId) {
      return json({ error: "idempotency_key_conflict" }, 409);
    }
    return publicOrder(existing);
  }

  const timestamp = now.toISOString();
  try {
    await run(
      env.DB,
      `INSERT INTO nano_checkout_orders
         (request_id, offer_id, title, amount_usd_cents, receive_address, state, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 'creating', ?6, ?6)`,
      input.requestId,
      input.offerId,
      offer.title,
      offer.amountUsdCents,
      env.NANO_RECEIVE_ADDRESS,
      timestamp
    );
  } catch {
    // A concurrent request may have inserted the same idempotency key.
    try {
      const raced = await getOrder(env.DB, input.requestId);
      if (raced && raced.offer_id === input.offerId) return publicOrder(raced);
    } catch {
      /* fail closed below */
    }
    return json({ error: "order_store_unavailable" }, 503);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  let providerBody: Record<string, unknown>;
  try {
    const fetchImpl = options.fetchImpl ?? fetch;
    const response = await fetchImpl(NANO_RPC_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.NANO_RPC_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "checkout",
        payment_monitor: true,
        address: env.NANO_RECEIVE_ADDRESS,
        amount: offer.amountUsd,
        currency: "USD",
        title: offer.title,
        description:
          "AuthiChain hosted Nano payment. Work begins only after independent settlement verification and written scope approval.",
        metadata: {
          request_id: input.requestId,
          offer_id: input.offerId,
          merchant: "AuthiChain",
        },
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      await run(
        env.DB,
        "UPDATE nano_checkout_orders SET state = 'reconcile_required', updated_at = ?2 WHERE request_id = ?1",
        input.requestId,
        new Date().toISOString()
      );
      return json({ error: "nano_provider_rejected_checkout", state: "reconcile_required" }, 502);
    }
    const parsed = (await response.json()) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("invalid_provider_response");
    }
    providerBody = parsed as Record<string, unknown>;
  } catch {
    // A timeout may occur after the provider creates the invoice. Never retry
    // automatically: reconcile this idempotency key with the provider first.
    try {
      await run(
        env.DB,
        "UPDATE nano_checkout_orders SET state = 'reconcile_required', updated_at = ?2 WHERE request_id = ?1",
        input.requestId,
        new Date().toISOString()
      );
    } catch {
      /* the durable 'creating' row still blocks duplicate creation */
    }
    return json(
      {
        error: "nano_provider_outcome_unknown",
        state: "reconcile_required",
        requestId: input.requestId,
      },
      503
    );
  } finally {
    clearTimeout(timeout);
  }

  const checkoutId =
    typeof providerBody.id === "string" && providerBody.id.length <= 128
      ? providerBody.id
      : null;
  const browserUrl = safeProviderUrl(providerBody.browser, "/pay/");
  const checkUrl = safeProviderUrl(providerBody.check, "/check/");
  const returnedAddress =
    typeof providerBody.address === "string" ? providerBody.address : "";
  const currency = providerBody.currency;
  const fiatAmount = providerBody.fiat_amount;

  if (
    !checkoutId ||
    !browserUrl ||
    !checkUrl ||
    returnedAddress !== env.NANO_RECEIVE_ADDRESS ||
    currency !== "USD" ||
    typeof fiatAmount !== "string" ||
    fiatAmount !== offer.amountUsd
  ) {
    try {
      await run(
        env.DB,
        "UPDATE nano_checkout_orders SET state = 'reconcile_required', provider_checkout_id = ?2, check_url = ?3, updated_at = ?4 WHERE request_id = ?1",
        input.requestId,
        checkoutId,
        checkUrl,
        new Date().toISOString()
      );
    } catch {
      /* preserve the original creating record */
    }
    return json(
      {
        error: "nano_provider_response_requires_reconciliation",
        state: "reconcile_required",
        requestId: input.requestId,
      },
      502
    );
  }

  try {
    await run(
      env.DB,
      `UPDATE nano_checkout_orders
          SET provider_checkout_id = ?2,
              browser_url = ?3,
              check_url = ?4,
              state = 'pending_confirmation',
              updated_at = ?5
        WHERE request_id = ?1 AND state = 'creating'`,
      input.requestId,
      checkoutId,
      browserUrl,
      checkUrl,
      new Date().toISOString()
    );
    const saved = await getOrder(env.DB, input.requestId);
    if (!saved || saved.state !== "pending_confirmation") {
      throw new Error("order_persist_failed");
    }
    return publicOrder(saved);
  } catch {
    return json(
      {
        error: "checkout_created_but_order_persistence_requires_reconciliation",
        state: "reconcile_required",
        requestId: input.requestId,
      },
      503
    );
  }
}
