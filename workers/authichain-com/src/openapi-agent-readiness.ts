/**
 * Adds the agent-readiness contract to the /openapi.json the x402 routes
 * serve: one RFC 9457 Problem schema referenced by every 4xx/5xx except
 * 402 (which keeps the x402 PaymentRequired shape), the Idempotency-Key and
 * dry_run parameters on the paid POSTs, RateLimit headers, x402 payment
 * header security schemes, and request/response examples on every
 * operation. Everything declared here is implemented in x402-routes.ts and
 * agent-readiness.ts; nothing here describes a feature that does not exist.
 */
import {
  IDEMPOTENCY_TTL_SECONDS,
  PROBLEM_BASE,
  PROBLEM_CODES,
  PROBLEM_JSON,
  RATE_LIMIT_POLICY_NAME,
} from "./agent-readiness";

type Json = Record<string, unknown>;

const PROBLEM_REF = { $ref: "#/components/schemas/Problem" };
const PAYMENT_REQUIRED_REF = { $ref: "#/components/schemas/PaymentRequired" };
const EXAMPLE_SEAL = "11111111-2222-4333-8444-555555555555";
const EXAMPLE_PAY_TO = "0x5db511706FB6317cd23A7655F67450c5AC6e6AA2";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const PAID_PATHS = ["/api/x402", "/api/v1/agent-verify"];

function problemExample(code: string, extra: Json = {}): Json {
  const p = PROBLEM_CODES[code];
  return {
    type: PROBLEM_BASE + code,
    title: p.title,
    status: p.status,
    detail: p.detail,
    error: code,
    ...extra,
  };
}

function problemResponse(description: string, codes: string[]): Json {
  const examples: Json = {};
  for (const c of codes) {
    if (!PROBLEM_CODES[c]) continue;
    examples[c] = {
      summary: PROBLEM_CODES[c].title,
      value: problemExample(
        c,
        c === "internal_error" ? {} : { settled: false }
      ),
    };
  }
  return {
    description,
    content: {
      [PROBLEM_JSON]: {
        schema: PROBLEM_REF,
        ...(Object.keys(examples).length ? { examples } : {}),
      },
    },
  };
}

function paymentRequiredExample(path: string, amountAtomic: string): Json {
  return {
    x402Version: 2,
    error: "X-PAYMENT or PAYMENT-SIGNATURE header is required",
    resource: {
      url: `https://authichain.com${path}`,
      description:
        "Paid evidence check for agents: signed record, machine-readable verification result, explicit unknowns, and a settlement receipt. A valid signature is not real-world truth.",
      mimeType: "application/json",
      serviceName: "AuthiChain",
    },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        amount: amountAtomic,
        asset: USDC_BASE,
        payTo: EXAMPLE_PAY_TO,
        maxTimeoutSeconds: 60,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
}

function verifyResultExample(): Json {
  return {
    registered: false,
    status: "not_registered",
    checks: {
      registry: "not_found",
      signature: "not_checked",
      revocation: "not_available",
    },
    details: { verdict: "unsigned", reasons: ["seal_not_found"] },
    verified: false,
    subject: EXAMPLE_SEAL,
    settlement: {
      payer: "0x0000000000000000000000000000000000000000",
      amountAtomic: "50000",
      txHash: "0x",
      trustless: true,
    },
    timestamp: "2026-01-01T00:00:00.000Z",
  };
}

function rateLimitHeaders(): Json {
  return {
    RateLimit: { $ref: "#/components/headers/RateLimit" },
    "RateLimit-Policy": { $ref: "#/components/headers/RateLimit-Policy" },
    "X-Free-Calls-Remaining": {
      $ref: "#/components/headers/X-Free-Calls-Remaining",
    },
  };
}

function components(freeDailyCalls: number, existing: Json | undefined): Json {
  const base = existing ?? {};
  return {
    ...base,
    securitySchemes: {
      ...((base.securitySchemes as Json) ?? {}),
      x402Payment: {
        type: "apiKey",
        in: "header",
        name: "X-PAYMENT",
        description:
          "x402 payment proof (v1 header name): a base64 signed EIP-3009 USDC authorization on Base (eip155:8453) for the amount the 402 challenge quotes. Not an API key: there is no account, no signup and no key to obtain. Each proof pays for one call and is refused if reused (409). Unpaid calls answer 402 with the price.",
      },
      x402PaymentSignature: {
        type: "apiKey",
        in: "header",
        name: "PAYMENT-SIGNATURE",
        description:
          "x402 v2 header name for the same per-call payment proof as X-PAYMENT. No account and no API key.",
      },
    },
    parameters: {
      ...((base.parameters as Json) ?? {}),
      IdempotencyKey: {
        name: "Idempotency-Key",
        in: "header",
        required: false,
        description: `Idempotency key (draft-ietf-httpapi-idempotency-key-header), 1-255 visible ASCII characters; a UUID is a good choice. A 2xx answer is kept for ${IDEMPOTENCY_TTL_SECONDS / 3600} hours. Retrying with the same key, path, body and payment proof returns the stored answer with Idempotent-Replayed: true and does not settle again. The same key with a different request is 422 idempotency_key_reused. Concurrent first attempts are not deduplicated (storage is eventually consistent); the payment replay guard still refuses a second settlement of one proof (409).`,
        schema: { type: "string", minLength: 1, maxLength: 255 },
        example: "3f0c9a52-6d1e-4c6b-9f3e-2b7f8a1d4e10",
      },
      DryRun: {
        name: "dry_run",
        in: "query",
        required: false,
        description:
          "true or 1: validate the body and quote the price without doing anything. Never reads the registry, never uses a free call, never settles; an attached payment proof is ignored and stays unspent.",
        schema: { type: "boolean", default: false },
        example: true,
      },
      Tier: {
        name: "tier",
        in: "query",
        required: false,
        description:
          "ping ($0.01, registry existence), verify ($0.05, default) or evidence ($0.10, baseline plus a digest of exactly what was returned).",
        schema: { type: "string", enum: ["ping", "verify", "evidence"] },
        example: "verify",
      },
    },
    headers: {
      ...((base.headers as Json) ?? {}),
      RateLimit: {
        description: `Remaining free verify calls for this client IP in the current UTC day (draft-ietf-httpapi-ratelimit-headers), e.g. "${RATE_LIMIT_POLICY_NAME}";r=2;t=3600. Sent when the answer knows the remaining count. When the free allowance is used up the call is paid (402), never 429.`,
        schema: { type: "string" },
        example: `"${RATE_LIMIT_POLICY_NAME}";r=2;t=3600`,
      },
      "RateLimit-Policy": {
        description: `The free verify allowance: ${freeDailyCalls || "N"} calls per client IP per UTC day on the verify tier, for a sealId UUID. Sent on paid-route answers while the allowance is armed.`,
        schema: { type: "string" },
        example: `"${RATE_LIMIT_POLICY_NAME}";q=${freeDailyCalls || 3};w=86400`,
      },
      "X-Free-Calls-Remaining": {
        description: "Free verify calls left today for this client IP.",
        schema: { type: "integer", minimum: 0 },
        example: 2,
      },
      "Idempotent-Replayed": {
        description:
          "true when this answer is the stored answer for a repeated Idempotency-Key; nothing was settled again.",
        schema: { type: "string", enum: ["true"] },
        example: "true",
      },
      "PAYMENT-REQUIRED": {
        description: "x402 v2: base64 of the PaymentRequired body.",
        schema: { type: "string" },
      },
      "PAYMENT-RESPONSE": {
        description: "x402 settlement receipt for a paid call (base64 JSON).",
        schema: { type: "string" },
      },
    },
    schemas: {
      ...((base.schemas as Json) ?? {}),
      Problem: {
        type: "object",
        description:
          "RFC 9457 problem details (application/problem+json). `error` is the stable machine code to branch on; `type` is https://authichain.com/problems/<error> for the codes listed at https://authichain.com/problems, else about:blank.",
        required: ["type", "title", "status"],
        properties: {
          type: { type: "string", format: "uri-reference" },
          title: { type: "string" },
          status: { type: "integer", minimum: 400, maximum: 599 },
          detail: { type: "string" },
          instance: { type: "string", format: "uri-reference" },
          error: {
            type: "string",
            description: "Stable error code.",
            examples: Object.keys(PROBLEM_CODES),
          },
          settled: {
            type: "boolean",
            description: "false: no payment was settled for this call.",
          },
          state: {
            type: "string",
            description:
              "The route's own status word when it had one (for example not_configured).",
          },
        },
        additionalProperties: true,
      },
      PaymentRequired: {
        type: "object",
        description:
          "x402 v2 payment challenge. Kept in the x402 wire shape (not problem+json) because x402 clients read it; the same value is base64 in the PAYMENT-REQUIRED header.",
        required: ["x402Version", "accepts"],
        properties: {
          x402Version: { type: "integer", const: 2 },
          error: { type: "string" },
          resource: { type: "object", additionalProperties: true },
          accepts: {
            type: "array",
            items: {
              type: "object",
              required: ["scheme", "network", "amount", "asset", "payTo"],
              properties: {
                scheme: { type: "string" },
                network: { type: "string" },
                amount: {
                  type: "string",
                  description: "Atomic USDC (6 decimals).",
                },
                asset: { type: "string" },
                payTo: { type: "string" },
                maxTimeoutSeconds: { type: "integer" },
              },
              additionalProperties: true,
            },
          },
          extensions: { type: "object", additionalProperties: true },
        },
        additionalProperties: true,
      },
      VerifyRequest: {
        type: "object",
        properties: {
          sealId: {
            type: "string",
            format: "uuid",
            description:
              "Required seal UUID. productId and serial are not registry keys.",
          },
        },
      },
      VerifyResult: {
        type: "object",
        description:
          "Registry baseline for the seal plus the settlement record. Read-only: a verify call changes no seal, record or registry entry; the only side effect is the USDC payment it settles.",
        properties: {
          registered: { type: "boolean" },
          status: { type: "string", enum: ["registered", "not_registered"] },
          checks: { type: "object", additionalProperties: true },
          details: { type: "object", additionalProperties: true },
          verified: { type: "boolean" },
          subject: { type: ["string", "null"] },
          settlement: {
            type: ["object", "null"],
            additionalProperties: true,
          },
          free: { type: "boolean" },
          freeCallsRemaining: { type: "integer" },
          timestamp: { type: "string", format: "date-time" },
        },
        additionalProperties: true,
      },
      DryRunResult: {
        type: "object",
        required: ["dryRun", "charged", "settled"],
        properties: {
          dryRun: { type: "boolean", const: true },
          charged: { type: "boolean", const: false },
          settled: { type: "boolean", const: false },
          registryRead: { type: "boolean", const: false },
          tier: { type: "string" },
          priceUsd: { type: "number" },
          sealId: { type: ["string", "null"] },
          sealIdValid: { type: "boolean" },
          paymentProofIgnored: { type: "boolean" },
          accepts: { type: "array", items: { type: "object" } },
          next: { type: "string" },
        },
        additionalProperties: true,
      },
    },
  };
}

function paidOperation(
  existing: Json,
  method: "get" | "post",
  path: string,
  bound: boolean
): Json {
  const isPost = method === "post";
  const ok: Json = {
    "200": {
      description: isPost
        ? "Verification result (paid, or one of the free daily calls), or with dry_run=true a DryRunResult quote."
        : "Verification result for a paid GET.",
      headers: {
        ...rateLimitHeaders(),
        "PAYMENT-RESPONSE": { $ref: "#/components/headers/PAYMENT-RESPONSE" },
        ...(isPost
          ? {
              "Idempotent-Replayed": {
                $ref: "#/components/headers/Idempotent-Replayed",
              },
            }
          : {}),
      },
      content: {
        "application/json": {
          schema: isPost
            ? {
                oneOf: [
                  { $ref: "#/components/schemas/VerifyResult" },
                  { $ref: "#/components/schemas/DryRunResult" },
                ],
              }
            : { $ref: "#/components/schemas/VerifyResult" },
          examples: {
            result: {
              summary: "A sealId that is not in the registry",
              value: verifyResultExample(),
            },
            ...(isPost
              ? {
                  dryRun: {
                    summary: "dry_run=true quote; nothing read or charged",
                    value: {
                      dryRun: true,
                      charged: false,
                      settled: false,
                      registryRead: false,
                      tier: "verify",
                      priceUsd: 0.05,
                      sealId: EXAMPLE_SEAL,
                      sealIdValid: true,
                      paymentProofIgnored: false,
                      accepts: paymentRequiredExample(path, "50000").accepts,
                    },
                  },
                }
              : {}),
          },
        },
      },
    },
  };
  const responses: Json = {
    ...(bound ? ok : {}),
    "400": problemResponse(
      "Refused before payment: a sealId that is not a UUID, the nil UUID, an unknown tier" +
        (isPost ? ", or an invalid Idempotency-Key" : "") +
        ". No payment is taken.",
      isPost
        ? [
            "seal_id_not_uuid",
            "seal_id_nil",
            "unknown_tier",
            "invalid_idempotency_key",
          ]
        : ["unknown_tier"]
    ),
    "402": {
      description:
        "Payment required (x402 v2). An empty body or JSON without sealId is 402 so the price can be read. Retry with X-PAYMENT or PAYMENT-SIGNATURE. Also 402 when a proof is invalid, not settled, or over the per-payer daily spend cap.",
      headers: {
        "PAYMENT-REQUIRED": { $ref: "#/components/headers/PAYMENT-REQUIRED" },
        ...rateLimitHeaders(),
      },
      content: {
        "application/json": {
          schema: PAYMENT_REQUIRED_REF,
          example: paymentRequiredExample(path, "50000"),
        },
      },
    },
    "409": problemResponse("The payment proof was already used.", [
      "payment_proof_already_used",
    ]),
    ...(isPost
      ? {
          "422": problemResponse(
            "The Idempotency-Key was already used with a different request.",
            ["idempotency_key_reused"]
          ),
        }
      : {}),
    "500": problemResponse(
      "Unexpected failure; retry with the same Idempotency-Key and proof.",
      ["internal_error"]
    ),
    "503": problemResponse(
      "Refused before settlement: payments not configured, registry not bound or unavailable, replay store or spend ledger unavailable. No payment is taken.",
      [
        "payments_not_configured",
        "registry_not_bound",
        "registry_unavailable",
        "replay_store_unavailable",
        "spend_ledger_unavailable",
      ]
    ),
  };
  const parameters: Json[] = [
    { $ref: "#/components/parameters/Tier" },
    ...(isPost
      ? [
          { $ref: "#/components/parameters/IdempotencyKey" },
          { $ref: "#/components/parameters/DryRun" },
        ]
      : []),
  ];
  const op: Json = {
    ...existing,
    description:
      (isPost
        ? "Read-only seal verification paid per call with x402. Nothing in the registry is created, changed or deleted; the only side effect is settling the USDC payment, which is not refundable through this API. Use dry_run=true to rehearse a call without any side effect, and Idempotency-Key so a retry never pays twice. "
        : "Unpaid GET answers 402 with the price so GET-first crawlers see the paywall; a GET carrying a payment proof is treated like the POST. ") +
      "Auth is the x402 payment header only: no API key, no account, no OAuth.",
    tags: ["Verify"],
    parameters,
    responses,
  };
  if (isPost) {
    op.requestBody = {
      required: false,
      content: {
        "application/json": {
          schema: { $ref: "#/components/schemas/VerifyRequest" },
          examples: {
            verify: {
              summary: "Verify one seal",
              value: { sealId: EXAMPLE_SEAL },
            },
            quote: {
              summary: "Empty body: answers 402 with the price",
              value: {},
            },
          },
        },
      },
    };
  }
  return op;
}

/** Point every JSON error response (except 402) at the shared Problem schema. */
function problemizeErrors(op: Json): Json {
  const responses = (op.responses as Json) ?? {};
  const out: Json = {};
  for (const [code, value] of Object.entries(responses)) {
    const n = Number(code);
    const r = (value ?? {}) as Json;
    if (n >= 400 && n !== 402) {
      const description = String(r.description ?? "Error");
      const match = /\b([a-z]+(?:_[a-z]+)+)\b/.exec(description);
      out[code] = {
        description,
        content: {
          [PROBLEM_JSON]: {
            schema: PROBLEM_REF,
            example: {
              type:
                match && PROBLEM_CODES[match[1]]
                  ? PROBLEM_BASE + match[1]
                  : "about:blank",
              title: match?.[1] ? match[1].replace(/_/g, " ") : description,
              status: n,
              error: match?.[1] ?? "error",
              settled: false,
            },
          },
        },
      };
    } else {
      out[code] = r;
    }
  }
  return { ...op, responses: out };
}

export function enrichOpenApiForAgents(
  doc: Json & { paths?: Json; components?: Json },
  opts: { freeDailyCalls: number }
): Json {
  const paths: Json = { ...(doc.paths ?? {}) };
  for (const p of PAID_PATHS) {
    const item = (paths[p] as Json) ?? {};
    const next: Json = { ...item };
    for (const m of ["get", "post"] as const) {
      const op = item[m] as Json | undefined;
      if (!op) continue;
      const bound = Boolean((op.responses as Json | undefined)?.["200"]);
      next[m] = paidOperation(op, m, p, bound);
    }
    paths[p] = next;
  }
  // Receipt route (x402-receipt.ts): errors become the shared Problem
  // schema (index.ts rewrites its runtime errors the same way).
  const receipt = paths["/api/x402/receipt"] as Json | undefined;
  if (receipt) {
    const next: Json = {};
    for (const [m, op] of Object.entries(receipt)) {
      const withErrors = problemizeErrors(op as Json);
      const responses = withErrors.responses as Json;
      const quote = responses["402"] as Json | undefined;
      if (quote) {
        responses["402"] = {
          ...quote,
          content: {
            "application/json": {
              schema: PAYMENT_REQUIRED_REF,
              example: paymentRequiredExample("/api/x402/receipt", "10000"),
            },
          },
        };
      }
      next[m] =
        m === "get"
          ? {
              ...withErrors,
              tags: ["Receipt"],
              security: [],
            }
          : {
              ...withErrors,
              tags: ["Receipt"],
            };
    }
    paths["/api/x402/receipt"] = next;
  }
  const battery = (paths["/battery-passport"] as Json | undefined)?.get as
    Json | undefined;
  if (battery) {
    paths["/battery-passport"] = {
      get: {
        ...battery, operationId: "getBatteryPassport",
        tags: ["Free"],
        security: [],
        responses: {
          "200": {
            description: "HTML gap map. Not an x402 payment endpoint.",
            content: {
              "text/html": {
                schema: { type: "string" },
                example: '<!DOCTYPE html><html lang="en">...</html>',
              },
            },
          }, "400": { description: "Invalid request parameters." }, "404": { description: "Battery passport page not found." },
        },
      },
    };
  }
  const qron = (paths["/qron/r/{object_id}"] as Json | undefined)?.get as
    Json | undefined;
  if (qron) {
    const params = ((qron.parameters as Json[]) ?? []).map(p =>
      p.name === "object_id" ? { ...p, example: "qron:url:1a2b3c4d" } : p
    );
    paths["/qron/r/{object_id}"] = {
      get: { ...qron, description: "Resolves a QRON object identifier and redirects to its target verification or destination URL. Free endpoint; not an x402 payment route.", tags: ["Free"], security: [], parameters: params },
    };
  }
  return {
    ...doc,
    paths,
    info: {
      ...((doc.info as Json) ?? {}),
      "x-agent-readiness": {
        errors:
          "RFC 9457 application/problem+json on every error except 402 (x402 wire shape).",
        idempotency: "Idempotency-Key header on paid POSTs.",
        dryRun: "dry_run=true on paid POSTs quotes without side effects.",
        rateLimits:
          "RateLimit / RateLimit-Policy for the free daily verify allowance.",
        auth: "x402 payment header per call; no API key, no account.",
        catalog: "https://authichain.com/.well-known/api-catalog",
      },
    },
    tags: [
      { name: "Verify", description: "Paid seal verification (x402)." },
      { name: "Receipt", description: "Paid x402 payment receipt." },
      { name: "Free", description: "Free, unauthenticated pages." },
    ],
    components: components(opts.freeDailyCalls, doc.components),
  };
}
