/**
 * Record retention add-on (x402 v2), authichain-com.
 *
 * POST /api/retain?plan=1y  -> 402, one accepts entry, amount "10000" (0.01 USDC)
 * POST /api/retain?plan=8y  -> 402, one accepts entry, amount "47000" (0.047 USDC)
 *      Body: any JSON value (a receipt/record, or {"receipt_id": "..."}),
 *      at most 64 KiB. A paid call stores the exact bytes and answers a
 *      record id + sha256 + expires_at.
 * GET  /api/retain/{id}     -> free retrieval (export) until expires_at.
 * GET  /api/retain          -> free plan list. GET/HEAD ?plan=… -> the 402 quote.
 *
 * Storage: the existing X402_REPLAY_KV binding, key "retain:{id}", with
 * native KV expiry (expirationTtl) and {plan, sha256, paid_at, expires_at,
 * bytes} in KV metadata. No new Cloudflare resource, no migration.
 *
 * Every other authichain-com 402 advertises this add-on through a top-level
 * v2 `extensions["authichain-retention"]` entry, never a second accepts[]
 * entry (accepts[] are alternative ways to pay for the same resource).
 *
 * Prices, payTo, network and asset follow the shared x402 rail
 * (X402_PAY_TO, Base USDC). There is no 7-year plan.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  buildPaymentRequired,
  readPaymentProofHeader,
  parsePaymentHeader,
  x402AdvertisedFacilitator,
  x402PriceUsd,
  type X402BazaarExtension,
} from "../../../src/lib/x402";
import {
  resolvePaidSealVerify,
  scopedReplayStore,
  type PaidSettlementBlock,
  type ReplayStore,
  type SealLookupEnv,
} from "../../../src/lib/paid-seal-verify";
import {
  IDEMPOTENCY_HEADER,
  withIdempotency,
  type IdempotencyStore,
} from "./agent-readiness";

export const RETAIN_PATH = "/api/retain";
export const RETAIN_MAX_BYTES = 65536;
export const RETAIN_KEY_PREFIX = "retain:";
export const RETAIN_EXTENSION_KEY = "authichain-retention";

const ORIGIN = "https://authichain.com";
const DAY_SECONDS = 24 * 60 * 60;
const TERMS_TAIL =
  "exportable via GET; ends early only if the service shuts down.";

export type RetainPlanId = "1y" | "8y";

export type RetainPlan = {
  plan: RetainPlanId;
  amount: string;
  priceUsd: number;
  days: number;
  ledger: string;
  terms: string;
};

export const RETAIN_PLANS: Readonly<Record<RetainPlanId, RetainPlan>> = {
  "1y": {
    plan: "1y",
    amount: "10000",
    priceUsd: 0.01,
    days: 365,
    ledger: "x402_spend_retain_1y",
    terms: `Kept 365 days from payment; ${TERMS_TAIL}`,
  },
  "8y": {
    plan: "8y",
    amount: "47000",
    priceUsd: 0.047,
    days: 2922,
    ledger: "x402_spend_retain_8y",
    terms: `Kept 8 years from payment; ${TERMS_TAIL}`,
  },
};

export const RETAIN_PLAN_IDS = Object.keys(RETAIN_PLANS) as RetainPlanId[];

export const RETAIN_DESCRIPTION =
  "Record retention for agents: pay once to keep a receipt or record JSON (up to 64 KB) for 1 year or 8 years, with a record id and sha256; free export via GET until it expires.";

export const RETAIN_TAGS = [
  "retention",
  "evidence",
  "receipt",
  "storage",
] as const;

/** Top-level v2 `extensions` entry advertised on every authichain-com 402. */
export function retentionExtension(): Record<string, unknown> {
  return {
    [RETAIN_EXTENSION_KEY]: {
      info: {
        endpoint: `${ORIGIN}${RETAIN_PATH}`,
        plans: RETAIN_PLAN_IDS.map(id => ({
          plan: id,
          amount: RETAIN_PLANS[id].amount,
          max_bytes: RETAIN_MAX_BYTES,
        })),
      },
    },
  };
}

export function parseRetainPlan(value: string | null): RetainPlan | null {
  if (!value) return null;
  const id = value.trim().toLowerCase();
  return id === "1y" || id === "8y" ? RETAIN_PLANS[id] : null;
}

// ------------------------------------------------------------------ storage

export type RetainMetadata = {
  plan: RetainPlanId;
  sha256: string;
  bytes: number;
  paid_at: string;
  expires_at: string;
};

/** The KV surface this route uses (Cloudflare KVNamespace is a superset). */
export type RetainStore = {
  put(
    key: string,
    value: string,
    opts: { expirationTtl: number; metadata: RetainMetadata }
  ): Promise<void>;
  getWithMetadata(
    key: string,
    type: "text"
  ): Promise<{ value: string | null; metadata: unknown }>;
};

export type RetainEnv = SealLookupEnv & {
  X402_PAY_TO?: string;
  X402_PRICE_USD?: string;
  X402_REPLAY_KV?: unknown;
};

export type RetainOptions = {
  /** Test seam; defaults to env.X402_REPLAY_KV. */
  store?: RetainStore | null;
  replayStore?: ReplayStore | null;
  idempotencyStore?: IdempotencyStore | null;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  newId?: () => string;
};

function retainStoreFrom(
  env: RetainEnv | undefined,
  opts?: RetainOptions
): RetainStore | null {
  if (opts && "store" in opts) return opts.store ?? null;
  const kv = env?.X402_REPLAY_KV as Partial<RetainStore> | undefined;
  return kv &&
    typeof kv.put === "function" &&
    typeof kv.getWithMetadata === "function"
    ? (kv as RetainStore)
    : null;
}

// ---------------------------------------------------------------- responses

const JSON_HEADERS = {
  "Cache-Control": "private, no-store",
  "CDN-Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
};

function json(
  status: number,
  body: unknown,
  headers?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isRetainPath(pathname: string): boolean {
  const p = normalizePath(pathname);
  return p === RETAIN_PATH || p.startsWith(`${RETAIN_PATH}/`);
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function plansSummary() {
  return RETAIN_PLAN_IDS.map(id => {
    const p = RETAIN_PLANS[id];
    return {
      plan: p.plan,
      amount: p.amount,
      priceUsd: p.priceUsd,
      days: p.days,
      max_bytes: RETAIN_MAX_BYTES,
      terms: p.terms,
      url: `${ORIGIN}${RETAIN_PATH}?plan=${p.plan}`,
    };
  });
}

export function retainDiscovery(): X402BazaarExtension {
  const example = { receipt_id: "rcpt_example", sha256: "0".repeat(64) };
  return {
    bazaar: {
      info: {
        input: {
          type: "http",
          method: "POST",
          bodyType: "json",
          body: example,
        },
        output: {
          type: "json",
          example: {
            retained: true,
            id: "00000000-0000-4000-8000-000000000000",
            plan: "1y",
            sha256: "0".repeat(64),
            bytes: 64,
            paid_at: "2026-12-25T00:00:00.000Z",
            expires_at: "2027-12-25T00:00:00.000Z",
            retrieval_url: `${ORIGIN}${RETAIN_PATH}/00000000-0000-4000-8000-000000000000`,
            terms: RETAIN_PLANS["1y"].terms,
          },
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input"],
        properties: {
          input: {
            type: "object",
            required: ["type", "method", "bodyType", "body"],
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", enum: ["POST"] },
              bodyType: { type: "string", enum: ["json"] },
              body: {
                description: `Any JSON value up to ${RETAIN_MAX_BYTES} bytes (a receipt/record, or {"receipt_id": "..."}). Stored byte-for-byte.`,
              },
            },
          },
          output: {
            type: "object",
            properties: {
              type: { type: "string", const: "json" },
              example: { type: "object", additionalProperties: true },
            },
          },
        },
      },
    },
  } as unknown as X402BazaarExtension;
}

function retainRequired(
  request: Request,
  env: RetainEnv | undefined,
  plan: RetainPlan
) {
  const payTo = (env?.X402_PAY_TO || process.env.X402_PAY_TO || "").trim();
  if (!payTo) return null;
  const url = new URL(request.url);
  url.searchParams.delete("dry_run");
  const resource = url.toString();
  return {
    payTo,
    resource,
    required: buildPaymentRequired({
      resource,
      priceUsd: plan.priceUsd,
      payTo,
      description: `${RETAIN_DESCRIPTION} Plan ${plan.plan}: ${plan.terms}`,
      discovery: retainDiscovery(),
      tags: RETAIN_TAGS,
      facilitator: x402AdvertisedFacilitator(),
      extraExtensions: retentionExtension(),
    }),
  };
}

const NOT_CONFIGURED = {
  error: "payments_not_configured",
  status: "not_configured",
  health: "/api/x402/health",
};

type BodyCheck =
  | { kind: "empty" }
  | { kind: "ok"; text: string; bytes: number; sha256: string }
  | { kind: "refuse"; status: number; body: Record<string, unknown> };

function checkBody(text: string): BodyCheck {
  if (!text.trim()) return { kind: "empty" };
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > RETAIN_MAX_BYTES) {
    return {
      kind: "refuse",
      status: 413,
      body: {
        error: "record_too_large",
        max_bytes: RETAIN_MAX_BYTES,
        bytes,
        settled: false,
      },
    };
  }
  try {
    JSON.parse(text);
  } catch {
    return {
      kind: "refuse",
      status: 400,
      body: {
        error: "invalid_json",
        detail:
          'Body must be a JSON value (a receipt/record, or {"receipt_id": "..."}).',
        settled: false,
      },
    };
  }
  return { kind: "ok", text, bytes, sha256: sha256Hex(text) };
}

function planRefusal(): Response {
  return json(400, {
    error: "invalid_plan",
    detail: "Use ?plan=1y or ?plan=8y.",
    plans: plansSummary(),
  });
}

function plansDocument(): Response {
  return json(200, {
    service: "AuthiChain record retention",
    endpoint: `${ORIGIN}${RETAIN_PATH}`,
    method: "POST",
    payment:
      "x402 v2; unpaid POST answers HTTP 402 with one accepts entry for the plan.",
    max_bytes: RETAIN_MAX_BYTES,
    plans: plansSummary(),
    retrieval: `GET ${ORIGIN}${RETAIN_PATH}/{id} (free until expires_at)`,
  });
}

async function readRecord(
  id: string,
  env: RetainEnv | undefined,
  opts: RetainOptions | undefined,
  method: string
): Promise<Response> {
  if (!UUID_RE.test(id)) {
    return json(400, { error: "invalid_record_id" });
  }
  const store = retainStoreFrom(env, opts);
  if (!store) return json(503, { error: "retention_store_unavailable" });
  const { value, metadata } = await store.getWithMetadata(
    RETAIN_KEY_PREFIX + id,
    "text"
  );
  if (value === null) {
    return json(404, { error: "record_not_found", id });
  }
  const meta = (metadata ?? {}) as Partial<RetainMetadata>;
  const plan = meta.plan ? RETAIN_PLANS[meta.plan] : undefined;
  const sha256 = sha256Hex(value);
  let record: unknown = value;
  try {
    record = JSON.parse(value);
  } catch {
    // Stored bytes were validated as JSON on write; keep the raw text if not.
  }
  if (method === "HEAD") {
    return new Response(null, { status: 200, headers: JSON_HEADERS });
  }
  return json(200, {
    id,
    plan: meta.plan ?? null,
    sha256,
    sha256_matches: meta.sha256 ? meta.sha256 === sha256 : null,
    bytes: new TextEncoder().encode(value).byteLength,
    paid_at: meta.paid_at ?? null,
    expires_at: meta.expires_at ?? null,
    terms: plan?.terms ?? null,
    record,
  });
}

function quote(
  request: Request,
  env: RetainEnv | undefined,
  plan: RetainPlan
): Response {
  const q = retainRequired(request, env, plan);
  if (!q) return json(503, NOT_CONFIGURED);
  return json(402, q.required.v2, q.required.headers);
}

async function paid(
  request: Request,
  env: RetainEnv | undefined,
  plan: RetainPlan,
  opts?: RetainOptions
): Promise<Response> {
  const q = retainRequired(request, env, plan);
  if (!q) return json(503, NOT_CONFIGURED);
  const bodyText = await request.text();
  const check = checkBody(bodyText);
  // Refuse a body that can never be stored before any payment is taken.
  if (check.kind === "refuse") return json(check.status, check.body);
  const proofHeader = readPaymentProofHeader(name => request.headers.get(name));
  const proof = parsePaymentHeader(proofHeader);
  if (!proof || !proofHeader) {
    return json(402, q.required.v2, q.required.headers);
  }
  if (check.kind === "empty") {
    return json(400, {
      error: "record_required",
      detail: `POST the record JSON (up to ${RETAIN_MAX_BYTES} bytes). Nothing was charged.`,
      settled: false,
    });
  }
  const store = retainStoreFrom(env, opts);
  const now = opts?.now ?? (() => new Date());
  const newId = opts?.newId ?? (() => randomUUID());
  const decision = await resolvePaidSealVerify({
    hasVerifyApp: false,
    proofHeader,
    bodyText,
    resource: q.resource,
    priceUsd: plan.priceUsd,
    tier: "verify",
    verifyPriceUsd: x402PriceUsd(env?.X402_PRICE_USD),
    payTo: q.payTo,
    description: RETAIN_DESCRIPTION,
    discovery: retainDiscovery(),
    tags: RETAIN_TAGS,
    facilitator: x402AdvertisedFacilitator(),
    extraExtensions: retentionExtension(),
    env,
    fetchImpl: opts?.fetchImpl,
    ledgerName: plan.ledger,
    replayStore:
      opts && "replayStore" in opts
        ? (opts.replayStore ?? null)
        : scopedReplayStore(
            env?.X402_REPLAY_KV as ReplayStore | undefined,
            "authichain-com"
          ),
    witness: {
      async prepare() {
        if (!store) {
          return {
            ok: false as const,
            status: 503,
            body: { error: "retention_store_unavailable", settled: false },
          };
        }
        return { ok: true as const };
      },
      async commit(settlement: PaidSettlementBlock) {
        const id = newId();
        const paidAt = now();
        const expiresAt = new Date(
          paidAt.getTime() + plan.days * DAY_SECONDS * 1000
        );
        const metadata: RetainMetadata = {
          plan: plan.plan,
          sha256: check.sha256,
          bytes: check.bytes,
          paid_at: paidAt.toISOString(),
          expires_at: expiresAt.toISOString(),
        };
        const base = {
          id,
          plan: plan.plan,
          sha256: check.sha256,
          bytes: check.bytes,
          paid_at: metadata.paid_at,
          expires_at: metadata.expires_at,
          terms: plan.terms,
          settlement,
        };
        try {
          await store!.put(RETAIN_KEY_PREFIX + id, check.text, {
            expirationTtl: plan.days * DAY_SECONDS,
            metadata,
          });
        } catch {
          return {
            retained: false,
            error: "retention_store_failed",
            detail:
              "Payment settled but the record could not be stored. Keep this response (settlement block) as evidence of payment.",
            ...base,
          };
        }
        return {
          retained: true,
          ...base,
          retrieval_url: `${ORIGIN}${RETAIN_PATH}/${id}`,
        };
      },
    },
  });
  if (decision.action === "answer") {
    return json(decision.status, decision.body, decision.headers);
  }
  return json(503, { error: "spend_ledger_unavailable", settled: false });
}

async function dryRun(
  request: Request,
  env: RetainEnv | undefined,
  plan: RetainPlan
): Promise<Response> {
  const q = retainRequired(request, env, plan);
  if (!q) return json(503, NOT_CONFIGURED);
  const check = checkBody(await request.text());
  if (check.kind === "refuse") return json(check.status, check.body);
  return json(200, {
    dryRun: true,
    charged: false,
    settled: false,
    stored: false,
    plan: plan.plan,
    priceUsd: plan.priceUsd,
    bytes: check.kind === "ok" ? check.bytes : 0,
    sha256: check.kind === "ok" ? check.sha256 : null,
    max_bytes: RETAIN_MAX_BYTES,
    terms: plan.terms,
    accepts: q.required.v2.accepts,
    next: "Send the same request without dry_run. Unpaid, it answers HTTP 402 with this price; retry with X-PAYMENT or PAYMENT-SIGNATURE to store the record.",
  });
}

/** Handles /api/retain and /api/retain/{id}; null for any other path. */
export async function tryHandleRetain(
  request: Request,
  env?: RetainEnv,
  opts?: RetainOptions
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isRetainPath(url.pathname)) return null;
  const path = normalizePath(url.pathname);
  const method = request.method.toUpperCase();

  if (path !== RETAIN_PATH) {
    const id = path.slice(RETAIN_PATH.length + 1).toLowerCase();
    if (method !== "GET" && method !== "HEAD") {
      return json(405, { error: "method not allowed" });
    }
    return readRecord(id, env, opts, method);
  }

  const rawPlan = url.searchParams.get("plan");
  if (method === "GET" || method === "HEAD") {
    if (!rawPlan) {
      return method === "HEAD"
        ? new Response(null, { status: 200, headers: JSON_HEADERS })
        : plansDocument();
    }
    const plan = parseRetainPlan(rawPlan);
    if (!plan) return planRefusal();
    const res = quote(request, env, plan);
    return method === "HEAD"
      ? new Response(null, { status: res.status, headers: res.headers })
      : res;
  }
  if (method !== "POST") return json(405, { error: "method not allowed" });
  const plan = parseRetainPlan(rawPlan);
  if (!plan) return planRefusal();
  const dry = url.searchParams.get("dry_run");
  if (dry === "true" || dry === "1") return dryRun(request, env, plan);
  const idempotencyKey = request.headers.get(IDEMPOTENCY_HEADER);
  if (idempotencyKey !== null) {
    const store =
      opts && "idempotencyStore" in opts
        ? (opts.idempotencyStore ?? null)
        : (scopedReplayStore(
            env?.X402_REPLAY_KV as ReplayStore | undefined,
            "authichain-com"
          ) as IdempotencyStore | null);
    return withIdempotency(
      request,
      idempotencyKey,
      store,
      readPaymentProofHeader(name => request.headers.get(name)),
      () => paid(request, env, plan, opts)
    );
  }
  return paid(request, env, plan, opts);
}
