/**
 * Case Manifest in authichain-com's discovery documents: /openapi.json, the
 * A2A agent card, the x402 catalog (/api/x402/catalog, /.well-known/x402,
 * /.well-known/x402.json) and the listing pack (/api/x402/listing). Applied
 * on top of the shared documents, like drift-witness-discovery.ts, so the
 * other workers that share src/lib/x402.ts are unchanged.
 */
import {
  CASE_LIMITS,
  CASE_MANIFEST_AMOUNT_ATOMIC,
  CASE_MANIFEST_DESCRIPTION,
  CASE_MANIFEST_LIMITATIONS,
  CASE_MANIFEST_PATH,
  CASE_MANIFEST_PRICE_USD,
  CASE_MANIFEST_TAGS,
  caseManifestBodySchema,
  caseManifestInputExample,
  caseManifestOutputExample,
} from "./case-manifest";
import { PROBLEM_BASE, PROBLEM_CODES, PROBLEM_JSON } from "./agent-readiness";

type Json = Record<string, unknown>;

const ORIGIN = "https://authichain.com";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PROBLEM_REF = { $ref: "#/components/schemas/Problem" };

function problem(description: string, codes: string[]): Json {
  const examples: Json = {};
  for (const c of codes) {
    const p = PROBLEM_CODES[c];
    if (!p) continue;
    examples[c] = {
      summary: p.title,
      value: {
        type: PROBLEM_BASE + c,
        title: p.title,
        status: p.status,
        detail: p.detail,
        error: c,
        settled: false,
      },
    };
  }
  return {
    description,
    content: { [PROBLEM_JSON]: { schema: PROBLEM_REF, examples } },
  };
}

/** The x402 accept block for Case Manifest, from the catalog's own rail facts. */
export function caseManifestAccept(rail: {
  network?: unknown;
  payTo?: unknown;
  asset?: unknown;
}): Json | null {
  const payTo = typeof rail.payTo === "string" ? rail.payTo : "";
  if (!payTo) return null;
  return {
    scheme: "exact",
    network: typeof rail.network === "string" ? rail.network : "eip155:8453",
    payTo,
    asset: typeof rail.asset === "string" ? rail.asset : USDC_BASE,
    amount: CASE_MANIFEST_AMOUNT_ATOMIC,
    extra: { name: "USD Coin", version: "2" },
  };
}

// ----------------------------------------------------------------- catalog

type CatalogLike = {
  endpoints: Array<Record<string, unknown> & { method: string; path: string }>;
  network?: unknown;
  payTo?: unknown;
  asset?: unknown;
};

export function caseManifestCatalogEntry(rail: {
  network?: unknown;
  payTo?: unknown;
  asset?: unknown;
}): Json {
  const url = `${ORIGIN}${CASE_MANIFEST_PATH}`;
  const accept = caseManifestAccept(rail);
  return {
    method: "POST",
    path: CASE_MANIFEST_PATH,
    paid: true,
    description: CASE_MANIFEST_DESCRIPTION,
    priceUsd: CASE_MANIFEST_PRICE_USD,
    priceAtomic: CASE_MANIFEST_AMOUNT_ATOMIC,
    unpaidStatus: 402,
    answersPaidCalls: true,
    url,
    resource: url,
    ...(accept ? { accepts: [accept] } : {}),
    tags: [...CASE_MANIFEST_TAGS],
    limits: { ...CASE_LIMITS },
    bodyExample: caseManifestInputExample(),
    dryRun:
      "?dry_run=true is free: validates the body and returns the output shape. Nothing is analysed, signed, stored or settled.",
    limitations: CASE_MANIFEST_LIMITATIONS.scope,
  };
}

export function applyCaseManifestCatalog<T extends CatalogLike>(catalog: T): T {
  const endpoints = catalog.endpoints.filter(
    e => !(e.method === "POST" && e.path === CASE_MANIFEST_PATH)
  );
  endpoints.push(caseManifestCatalogEntry(catalog) as T["endpoints"][number]);
  return { ...catalog, endpoints };
}

// ----------------------------------------------------------------- listing

export function applyCaseManifestListing<
  T extends { wallet?: unknown; asset?: unknown },
>(listing: T): T & { additionalPaidRoutes: Json[] } {
  const accept = caseManifestAccept({
    network: "eip155:8453",
    payTo: listing.wallet,
    asset: listing.asset,
  });
  return {
    ...listing,
    additionalPaidRoutes: [
      {
        name: "AuthiChain Case Manifest",
        method: "POST",
        route: `${ORIGIN}${CASE_MANIFEST_PATH}`,
        priceUsd: CASE_MANIFEST_PRICE_USD,
        priceAtomic: CASE_MANIFEST_AMOUNT_ATOMIC,
        network: "base",
        description: CASE_MANIFEST_DESCRIPTION,
        ...(accept ? { accepts: [accept] } : {}),
      },
    ],
  };
}

// --------------------------------------------------------------- agent card

type AgentCardLike = {
  description: string;
  skills: Array<{
    id: string;
    name: string;
    description: string;
    tags: string[];
    examples?: string[];
  }>;
};

export function applyCaseManifestAgentCard<T extends AgentCardLike>(
  card: T
): T {
  const skills = card.skills.filter(s => s.id !== "case-manifest");
  const body = JSON.stringify({
    files: [{ name: "invoice.pdf", sha256: "<64 hex>" }],
    claims: [{ text: "ordered in March", file_refs: ["invoice.pdf"] }],
  });
  skills.push({
    id: "case-manifest",
    name: "Case Manifest: signed evidence manifest, chronology and exception register ($0.50)",
    description: CASE_MANIFEST_DESCRIPTION,
    tags: ["evidence", "manifest", "chronology", "exceptions", "x402"],
    examples: [
      `POST ${ORIGIN}${CASE_MANIFEST_PATH} ${body} with an X-PAYMENT header`,
      `POST ${ORIGIN}${CASE_MANIFEST_PATH}?dry_run=true ${body} (free validation and output shape; nothing analysed, signed or charged)`,
      `Verify the JWS at ${ORIGIN}/.well-known/jwks.json`,
    ],
  });
  return { ...card, skills };
}

// ----------------------------------------------------------------- openapi

export function caseManifestSchemas(): Json {
  return {
    CaseManifestRequest: caseManifestBodySchema(),
    CaseManifest: {
      type: "object",
      description:
        "Signed Case Manifest. Deterministic: the same input gives the same manifest.sha256 and analysis_sha256. Nothing is stored.",
      required: [
        "type",
        "version",
        "manifest",
        "chronology",
        "exceptions",
        "claims",
        "summary",
        "analysis_sha256",
        "limitations",
        "settlement",
      ],
      properties: {
        type: { type: "string" },
        version: { type: "string" },
        case_id: { type: ["string", "null"] },
        manifest: {
          type: "object",
          properties: {
            canonicalization: { type: "string" },
            file_count: { type: "integer" },
            duplicate_entries_collapsed: { type: "integer" },
            files: { type: "array", items: { type: "object" } },
            sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
          },
        },
        chronology: { type: "array", items: { type: "object" } },
        exceptions: {
          type: "object",
          properties: {
            conflicts: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  type: {
                    type: "string",
                    enum: [
                      "SAME_NAME_DIFFERENT_HASH",
                      "SAME_HASH_DIFFERENT_NAMES",
                      "EVENT_PREDATES_FILE",
                      "CLAIM_CITES_MISSING_FILE",
                    ],
                  },
                },
                additionalProperties: true,
              },
            },
            gaps: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  type: {
                    type: "string",
                    enum: [
                      "CLAIM_UNSUPPORTED",
                      "EVENT_UNSUPPORTED",
                      "FILE_UNREFERENCED",
                    ],
                  },
                },
                additionalProperties: true,
              },
            },
          },
        },
        claims: {
          type: "array",
          items: {
            type: "object",
            properties: {
              claim_index: { type: "integer" },
              status: {
                type: "string",
                enum: ["SUPPORTED", "UNSUPPORTED", "INCONCLUSIVE"],
              },
            },
            additionalProperties: true,
          },
        },
        summary: { type: "object", additionalProperties: true },
        analysis_sha256: { type: "string" },
        limitations: { type: "object", additionalProperties: true },
        settlement: { type: "object", additionalProperties: true },
        receiptId: { type: "string" },
        issuedAt: { type: "string", format: "date-time" },
        receipt: {
          type: ["object", "null"],
          properties: {
            id: { type: "string" },
            typ: { type: "string" },
            kid: { type: "string" },
            jwksUrl: { type: "string" },
            jws: { type: "string" },
          },
        },
        trust_screen: { type: "object", additionalProperties: true },
        verified: { type: "boolean", const: false },
        warnings: { type: "array", items: { type: "string" } },
      },
      additionalProperties: true,
    },
  };
}

function caseManifestPath(): Json {
  return {
    post: {
      operationId: "caseManifest",
      summary:
        "Case Manifest: signed manifest, chronology and exception register ($0.50)",
      description: CASE_MANIFEST_DESCRIPTION,
      tags: ["Evidence"],
      "x-payment-info": {
        protocols: ["x402"],
        price: {
          mode: "fixed",
          currency: "USD",
          amount: String(CASE_MANIFEST_PRICE_USD),
        },
      },
      security: [{ x402Payment: [] }, { x402PaymentSignature: [] }, {}],
      parameters: [
        {
          name: "dry_run",
          in: "query",
          required: false,
          schema: { type: "boolean" },
          description:
            "Free: validate the body and return the output shape. Nothing analysed, signed, stored or charged.",
        },
        {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          schema: { type: "string", maxLength: 255 },
          description:
            "Retry-safe key: the same key and body within 24 h replays the first 2xx answer (Idempotent-Replayed: true).",
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/CaseManifestRequest" },
            example: caseManifestInputExample(),
          },
        },
      },
      responses: {
        "200": {
          description:
            "Paid: the signed Case Manifest. With ?dry_run=true: validation and output shape only (free).",
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/CaseManifest" },
              example: caseManifestOutputExample(),
            },
          },
        },
        "400": problem("Invalid input. Refused before settlement.", [
          "case_input_invalid",
        ]),
        "402": {
          description:
            "Payment required (x402 v2): 0.50 USDC (500000 atomic) on Base. Every unpaid call, whatever its body, gets this.",
        },
        "413": problem(
          "Over 256 KB, 200 files, 500 events or 200 claims. Refused before settlement.",
          ["case_body_too_large", "case_limits_exceeded"]
        ),
        "503": problem(
          "Signing or the spend ledger is unavailable; fails closed before settlement.",
          ["receipt_signing_not_configured"]
        ),
      },
    },
  };
}

export function applyCaseManifestOpenApi(doc: Json): Json {
  const paths = { ...((doc.paths as Json) ?? {}) };
  paths[CASE_MANIFEST_PATH] = caseManifestPath();
  const components = { ...((doc.components as Json) ?? {}) };
  components.schemas = {
    ...((components.schemas as Json) ?? {}),
    ...caseManifestSchemas(),
  };
  const info = { ...((doc.info as Json) ?? {}) };
  info.description =
    `Case Manifest: POST ${CASE_MANIFEST_PATH} ($0.50 USDC on Base) returns a signed deterministic manifest, chronology, exception register and per-claim status from caller-supplied hashes and metadata; dry_run=true validates it free. ${String(info.description ?? "")}`.trim();
  return { ...doc, info, paths, components };
}
