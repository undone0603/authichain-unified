/**
 * Record retention add-on in authichain-com's discovery documents:
 * /api/x402/catalog (+ /.well-known/x402[.json]) and /openapi.json.
 * Applied on top of the shared documents like case-manifest-discovery.ts.
 */
import {
  RETAIN_DESCRIPTION,
  RETAIN_EXTENSION_KEY,
  RETAIN_MAX_BYTES,
  RETAIN_PATH,
  RETAIN_PLAN_IDS,
  RETAIN_PLANS,
  RETAIN_TAGS,
  retentionExtension,
} from "./x402-retain";

type Json = Record<string, unknown>;

const ORIGIN = "https://authichain.com";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

type CatalogLike = {
  endpoints: Array<Record<string, unknown> & { method: string; path: string }>;
  network?: unknown;
  payTo?: unknown;
  asset?: unknown;
};

function accept(rail: CatalogLike, amount: string): Json | null {
  const payTo = typeof rail.payTo === "string" ? rail.payTo : "";
  if (!payTo) return null;
  return {
    scheme: "exact",
    network: typeof rail.network === "string" ? rail.network : "eip155:8453",
    payTo,
    asset: typeof rail.asset === "string" ? rail.asset : USDC_BASE,
    amount,
    extra: { name: "USD Coin", version: "2" },
  };
}

export function applyRetentionCatalog<T extends CatalogLike>(catalog: T): T {
  const endpoints = catalog.endpoints.filter(
    e => e.path !== RETAIN_PATH && !e.path.startsWith(`${RETAIN_PATH}/`)
  );
  for (const id of RETAIN_PLAN_IDS) {
    const plan = RETAIN_PLANS[id];
    const url = `${ORIGIN}${RETAIN_PATH}?plan=${id}`;
    const a = accept(catalog, plan.amount);
    endpoints.push({
      method: "POST",
      path: RETAIN_PATH,
      query: { plan: id },
      paid: true,
      description: `${RETAIN_DESCRIPTION} Plan ${id}.`,
      priceUsd: plan.priceUsd,
      priceAtomic: plan.amount,
      unpaidStatus: 402,
      answersPaidCalls: true,
      url,
      resource: url,
      ...(a ? { accepts: [a] } : {}),
      tags: [...RETAIN_TAGS],
      limits: { max_bytes: RETAIN_MAX_BYTES, retention_days: plan.days },
      terms: plan.terms,
      dryRun:
        "?dry_run=true is free: validates the body size/JSON and returns its sha256. Nothing is stored or settled.",
    } as T["endpoints"][number]);
  }
  endpoints.push({
    method: "GET",
    path: `${RETAIN_PATH}/{id}`,
    paid: false,
    description:
      "Free export of a retained record (exact bytes, sha256, plan, paid_at, expires_at) until it expires.",
    url: `${ORIGIN}${RETAIN_PATH}/{id}`,
  } as T["endpoints"][number]);
  return {
    ...catalog,
    endpoints,
    extensions: {
      ...(((catalog as Json).extensions as Json | undefined) ?? {}),
      ...retentionExtension(),
    },
  };
}

function retainPostPath(): Json {
  return {
    post: {
      operationId: "retainRecord",
      summary: "Retain a receipt/record JSON for 1 year or 8 years (x402)",
      description: `${RETAIN_DESCRIPTION} Unpaid: HTTP 402 with one accepts entry for the plan (1y: 10000 atomic USDC, 8y: 47000). Terms: 1y "${RETAIN_PLANS["1y"].terms}" 8y "${RETAIN_PLANS["8y"].terms}"`,
      tags: ["x402"],
      "x-payment-info": {
        protocols: ["x402"],
        price: {
          mode: "per-plan",
          currency: "USD",
          plans: RETAIN_PLAN_IDS.map(id => ({
            plan: id,
            amount: String(RETAIN_PLANS[id].priceUsd),
            amountAtomic: RETAIN_PLANS[id].amount,
          })),
        },
      },
      security: [{ x402Payment: [] }, { x402PaymentSignature: [] }, {}],
      parameters: [
        {
          name: "plan",
          in: "query",
          required: true,
          schema: { type: "string", enum: [...RETAIN_PLAN_IDS] },
          description: "1y ($0.01, 365 days) or 8y ($0.047, 2922 days).",
        },
        {
          name: "dry_run",
          in: "query",
          required: false,
          schema: { type: "boolean" },
          description: "Free validation; nothing stored or settled.",
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              description: `Any JSON value up to ${RETAIN_MAX_BYTES} bytes, stored byte-for-byte.`,
            },
            example: { receipt_id: "rcpt_example", sha256: "0".repeat(64) },
          },
        },
      },
      responses: {
        "200": {
          description:
            "Stored. Returns id, sha256, bytes, paid_at, expires_at, terms, retrieval_url and the settlement block.",
        },
        "400": {
          description:
            "Invalid plan, invalid JSON, or empty paid body (not charged).",
        },
        "402": { description: "Payment required (x402 v2)." },
        "413": {
          description: `Record larger than ${RETAIN_MAX_BYTES} bytes (not charged).`,
        },
      },
    },
    get: {
      operationId: "retainPlans",
      summary: "List retention plans (free); with ?plan= returns the 402 quote",
      tags: ["x402"],
      responses: {
        "200": {
          description: "Plan list.",
          content: {
            "application/json": {
              example: {
                endpoint: `${ORIGIN}${RETAIN_PATH}`,
                max_bytes: RETAIN_MAX_BYTES,
                plans: RETAIN_PLAN_IDS.map(id => ({
                  plan: id,
                  amount: RETAIN_PLANS[id].amount,
                  days: RETAIN_PLANS[id].days,
                  terms: RETAIN_PLANS[id].terms,
                })),
              },
            },
          },
        },
        "402": { description: "Quote for ?plan=1y|8y." },
      },
    },
  };
}

function retainGetPath(): Json {
  return {
    get: {
      operationId: "getRetainedRecord",
      summary: "Export a retained record (free)",
      tags: ["x402"],
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      responses: {
        "200": {
          description:
            "The stored record with id, plan, sha256, bytes, paid_at, expires_at and terms.",
          content: {
            "application/json": {
              example: {
                id: "00000000-0000-4000-8000-000000000000",
                plan: "1y",
                sha256: "0".repeat(64),
                sha256_matches: true,
                bytes: 64,
                paid_at: "2026-12-25T00:00:00.000Z",
                expires_at: "2027-12-25T00:00:00.000Z",
                terms: RETAIN_PLANS["1y"].terms,
                record: { receipt_id: "rcpt_example" },
              },
            },
          },
        },
        "404": { description: "Unknown or expired record." },
      },
    },
  };
}

export function applyRetentionOpenApi(doc: Json): Json {
  const paths = { ...((doc.paths as Json) ?? {}) };
  paths[RETAIN_PATH] = retainPostPath();
  paths[`${RETAIN_PATH}/{id}`] = retainGetPath();
  return {
    ...doc,
    paths,
    [`x-${RETAIN_EXTENSION_KEY}`]: retentionExtension()[
      RETAIN_EXTENSION_KEY
    ] as Json,
  };
}
