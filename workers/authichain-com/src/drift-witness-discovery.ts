/**
 * Drift Witness in authichain-com's discovery documents: /openapi.json, the
 * A2A agent card and the x402 catalog (/api/x402/catalog, /.well-known/x402,
 * /.well-known/x402.json). Applied on top of the shared x402 documents so the
 * other workers that share src/lib/x402.ts are unchanged. Everything here
 * is implemented in drift-witness.ts and x402-routes.ts.
 */
import {
  DRIFT_WITNESS_DESCRIPTION,
  DRIFT_WITNESS_TAGS,
  driftWitnessOutputExample,
  WITNESS_EXAMPLE_URL,
  WITNESS_MAX_LABEL_LENGTH,
  WITNESS_MAX_URL_LENGTH,
  WITNESS_RECEIPT_PREFIX,
  WITNESS_UNKNOWNS,
} from "./drift-witness";
import { PROBLEM_BASE, PROBLEM_CODES, PROBLEM_JSON } from "./agent-readiness";

type Json = Record<string, unknown>;

const PAID_PATHS = ["/api/x402", "/api/v1/agent-verify"];
const PROBLEM_REF = { $ref: "#/components/schemas/Problem" };
const EXAMPLE_HASH =
  "25ddf2c883e0d1958ea971d279a7e4f0fd446724ee3db7db19dadabd4a62e484";

const WITNESS_400 = [
  "url_invalid",
  "url_not_https",
  "url_port_not_allowed",
  "url_host_not_allowed",
  "url_host_unresolvable",
  "sha256_invalid",
  "label_invalid",
  "witness_input_conflict",
];

function problemExamples(codes: string[]): Json {
  const out: Json = {};
  for (const c of codes) {
    const p = PROBLEM_CODES[c];
    if (!p) continue;
    out[c] = {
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
  return out;
}

function problem(description: string, codes: string[]): Json {
  return {
    description,
    content: {
      [PROBLEM_JSON]: { schema: PROBLEM_REF, examples: problemExamples(codes) },
    },
  };
}

/** Merge extra example codes into an existing problem response. */
function withCodes(
  existing: unknown,
  description: string,
  codes: string[]
): Json {
  const r = (existing ?? {}) as Json;
  const content = ((r.content as Json) ?? {})[PROBLEM_JSON] as Json | undefined;
  const examples = { ...((content?.examples as Json) ?? {}) };
  delete (content ?? {}).example;
  return {
    description: r.description
      ? `${String(r.description)} ${description}`
      : description,
    content: {
      [PROBLEM_JSON]: {
        ...(content ?? {}),
        schema: PROBLEM_REF,
        examples: { ...examples, ...problemExamples(codes) },
      },
    },
  };
}

export function driftWitnessSchemas(): Json {
  return {
    WitnessUrlRequest: {
      type: "object",
      required: ["url"],
      properties: {
        url: {
          type: "string",
          format: "uri",
          pattern: "^https://",
          maxLength: WITNESS_MAX_URL_LENGTH,
          description:
            "Public https URL on port 443. Fetched server-side (max 5 MB, 3 redirects, 10 s) and sha256-hashed. Private, loopback, link-local and reserved hosts are refused before payment.",
        },
        label: { type: "string", maxLength: WITNESS_MAX_LABEL_LENGTH },
      },
      additionalProperties: true,
    },
    WitnessHashRequest: {
      type: "object",
      required: ["sha256"],
      properties: {
        sha256: { type: "string", pattern: "^[0-9a-fA-F]{64}$" },
        label: { type: "string", maxLength: WITNESS_MAX_LABEL_LENGTH },
      },
      additionalProperties: true,
    },
    DriftObservation: {
      type: "object",
      description:
        "Signed Drift Witness observation. Keyed by the normalized URL (or by the hash); counts are across every caller. Read-only toward the target: the only side effects are one stored observation and the settled USDC payment.",
      required: [
        "type",
        "subject",
        "sha256",
        "observedAt",
        "firstSeenAt",
        "lastSeenAt",
        "observationCount",
        "changedSinceLastObservation",
        "previousSha256",
        "settlement",
        "unknowns",
      ],
      properties: {
        type: { type: "string" },
        version: { type: "string" },
        receiptId: { type: "string" },
        subject: { type: "object", additionalProperties: true },
        sha256: { type: "string" },
        observedAt: { type: "string", format: "date-time" },
        firstSeenAt: { type: ["string", "null"], format: "date-time" },
        lastSeenAt: { type: ["string", "null"], format: "date-time" },
        previousObservedAt: { type: ["string", "null"], format: "date-time" },
        observationCount: { type: ["integer", "null"] },
        changedSinceLastObservation: {
          type: ["boolean", "null"],
          description: "null on first sight.",
        },
        previousSha256: { type: ["string", "null"] },
        lastChangedAt: { type: "string", format: "date-time" },
        contentFirstSeenAt: {
          type: "string",
          format: "date-time",
          description:
            "When this exact sha256 was first seen for this subject.",
        },
        fetch: { type: ["object", "null"], additionalProperties: true },
        settlement: { type: "object", additionalProperties: true },
        unknowns: {
          type: "array",
          items: { type: "string", enum: [...WITNESS_UNKNOWNS] },
        },
        receipt: {
          type: ["object", "null"],
          properties: {
            id: { type: "string" },
            url: { type: ["string", "null"] },
            typ: { type: "string" },
            kid: { type: "string" },
            jwksUrl: { type: "string" },
            jws: { type: "string" },
          },
          additionalProperties: true,
        },
        verified: { type: "boolean", const: false },
        warnings: { type: "array", items: { type: "string" } },
      },
      additionalProperties: true,
    },
  };
}

function patchPaidPost(op: Json): Json {
  const body = ((op.requestBody as Json) ?? {}) as Json;
  const content = ((body.content as Json) ?? {})["application/json"] as Json;
  const examples = (content?.examples as Json) ?? {};
  const responses = { ...((op.responses as Json) ?? {}) };
  const ok = responses["200"] as Json | undefined;
  if (ok) {
    const okJson = ((ok.content as Json) ?? {})["application/json"] as Json;
    const schema = (okJson?.schema as Json) ?? {};
    const oneOf = Array.isArray(schema.oneOf)
      ? (schema.oneOf as Json[])
      : [schema];
    responses["200"] = {
      ...ok,
      description:
        `${String(ok.description ?? "")} A url or sha256 body answers a DriftObservation with a signed receipt.`.trim(),
      content: {
        "application/json": {
          ...okJson,
          schema: {
            oneOf: [
              { $ref: "#/components/schemas/DriftObservation" },
              ...oneOf,
            ],
          },
          examples: {
            witness: {
              summary:
                "Drift Witness: first observation of https://example.com/",
              value: driftWitnessOutputExample(),
            },
            ...((okJson?.examples as Json) ?? {}),
          },
        },
      },
    };
  }
  responses["400"] = withCodes(
    responses["400"],
    "Drift Witness: a url that is not public https on port 443, a bad sha256 or label, or both url and sha256.",
    WITNESS_400
  );
  responses["413"] = problem(
    "Drift Witness: the URL's body is over 5 MB. Refused before settlement.",
    ["witness_body_too_large"]
  );
  responses["502"] = problem(
    "Drift Witness: the URL could not be fetched or redirected more than 3 times. Refused before settlement.",
    ["witness_fetch_failed", "witness_too_many_redirects"]
  );
  responses["504"] = problem(
    "Drift Witness: the URL did not answer within 10 s. Refused before settlement.",
    ["witness_fetch_timeout"]
  );
  responses["503"] = withCodes(
    responses["503"],
    "Drift Witness: observation store, DNS check or receipt signing unavailable.",
    [
      "witness_store_unavailable",
      "witness_dns_unavailable",
      "receipt_signing_not_configured",
    ]
  );
  return {
    ...op,
    summary: "Drift Witness observation receipt, or seal verification",
    description:
      `${DRIFT_WITNESS_DESCRIPTION} ${String(op.description ?? "")}`.trim(),
    requestBody: {
      ...body,
      content: {
        "application/json": {
          ...content,
          schema: {
            oneOf: [
              { $ref: "#/components/schemas/WitnessUrlRequest" },
              { $ref: "#/components/schemas/WitnessHashRequest" },
              { $ref: "#/components/schemas/VerifyRequest" },
            ],
          },
          examples: {
            witnessUrl: {
              summary: "Witness a URL (fetched and hashed server-side)",
              value: { url: WITNESS_EXAMPLE_URL },
            },
            witnessHash: {
              summary: "Witness a sha256 you computed",
              value: { sha256: EXAMPLE_HASH, label: "example.com homepage" },
            },
            ...examples,
          },
        },
      },
    },
    responses,
  };
}

function receiptLookupPath(): Json {
  return {
    get: {
      operationId: "agentVerifyWitnessReceipt",
      summary: "Fetch a Drift Witness receipt (free)",
      description:
        "Free and public. Returns the stored JWS and its observation so any third party can verify it later against https://authichain.com/.well-known/jwks.json (EdDSA, kid in the protected header).",
      tags: ["Verify"],
      security: [{}],
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string", pattern: "^dw_[0-9a-f]{32}$" },
          example: "dw_00000000000000000000000000000000",
        },
      ],
      responses: {
        "200": {
          description: "The stored receipt.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  typ: { type: "string" },
                  kid: { type: ["string", "null"] },
                  jwksUrl: { type: "string" },
                  jws: { type: "string" },
                  observation: {
                    $ref: "#/components/schemas/DriftObservation",
                  },
                  verify: { type: "string" },
                },
              },
            },
          },
        },
        "404": problem("No receipt with that id.", ["receipt_not_found"]),
        "503": problem("Observation store unavailable.", [
          "witness_store_unavailable",
        ]),
      },
    },
  };
}

/** Adds Drift Witness to the enriched /openapi.json. */
export function applyDriftWitnessOpenApi(doc: Json): Json {
  const paths = { ...((doc.paths as Json) ?? {}) };
  for (const p of PAID_PATHS) {
    const item = paths[p] as Json | undefined;
    if (item?.post) {
      paths[p] = { ...item, post: patchPaidPost(item.post as Json) };
    }
  }
  paths[`${WITNESS_RECEIPT_PREFIX}{id}`] = receiptLookupPath();
  const components = { ...((doc.components as Json) ?? {}) };
  components.schemas = {
    ...((components.schemas as Json) ?? {}),
    ...driftWitnessSchemas(),
  };
  const info = { ...((doc.info as Json) ?? {}) };
  info.description =
    `Drift Witness: POST /api/v1/agent-verify with {"url":"${WITNESS_EXAMPLE_URL}"} or {"sha256":"<64 hex>"} returns a signed observation receipt (firstSeenAt, lastSeenAt, observationCount, changedSinceLastObservation, previousSha256); dry_run=true validates it free (a url is checked, never fetched; the fetch happens on the paid call); GET ${WITNESS_RECEIPT_PREFIX}{id} is free. ${String(info.description ?? "")}`.trim();
  return { ...doc, info, paths, components };
}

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

/** Adds Drift Witness to the A2A agent card (description + skill). */
export function applyDriftWitnessAgentCard<T extends AgentCardLike>(
  card: T
): T {
  const skills = card.skills.filter(s => s.id !== "drift-witness");
  const witness = {
    id: "drift-witness",
    name: "Drift Witness: did this change since I last checked? ($0.05)",
    description: DRIFT_WITNESS_DESCRIPTION,
    tags: ["drift", "change-detection", "monitoring", "evidence", "x402"],
    examples: [
      `POST https://authichain.com/api/v1/agent-verify {"url":"${WITNESS_EXAMPLE_URL}"} with an X-PAYMENT header`,
      `POST https://authichain.com/api/v1/agent-verify?dry_run=true {"url":"${WITNESS_EXAMPLE_URL}"} (free validation only: SSRF and DNS checks, the URL is not fetched, nothing recorded)`,
      `POST https://authichain.com/api/v1/agent-verify {"sha256":"${EXAMPLE_HASH}"} with an X-PAYMENT header`,
      "GET https://authichain.com/api/v1/agent-verify/receipt/{id} (free; verify the JWS at https://authichain.com/.well-known/jwks.json)",
    ],
  };
  const paidIndex = skills.findIndex(s => s.id === "paid-evidence-check");
  const out = [...skills];
  out.splice(paidIndex >= 0 ? paidIndex : out.length, 0, witness);
  return {
    ...card,
    description: `${DRIFT_WITNESS_DESCRIPTION} ${card.description}`,
    skills: out,
  };
}

type CatalogEndpointLike = {
  method: string;
  path: string;
  paid: boolean;
  description: string;
  answersPaidCalls?: boolean;
  tags?: string[];
  [k: string]: unknown;
};

/**
 * Adds Drift Witness to the x402 catalog served at /api/x402/catalog,
 * /.well-known/x402 and /.well-known/x402.json. The POST /api/x402 and
 * /api/v1/agent-verify entries carry the same description and tags as the
 * verify-tier 402 listing, plus the body modes; the free receipt lookup is
 * listed. Price, payTo and accepts are untouched.
 */
export function applyDriftWitnessCatalog<
  T extends { endpoints: CatalogEndpointLike[] },
>(catalog: T): T {
  const endpoints = catalog.endpoints.map(e => {
    if (e.method !== "POST" || !PAID_PATHS.includes(e.path)) return e;
    const sealNote =
      e.answersPaidCalls === false
        ? " The sealId mode is not answering yet: a paid sealId call is refused with 503 registry_not_bound before settlement, so no payment is taken. url and sha256 observations are answered."
        : "";
    return {
      ...e,
      description: `${DRIFT_WITNESS_DESCRIPTION}${sealNote}`,
      tags: [...DRIFT_WITNESS_TAGS],
      bodyModes: {
        url: { example: { url: WITNESS_EXAMPLE_URL } },
        sha256: { example: { sha256: EXAMPLE_HASH } },
        sealId: { example: { sealId: "<seal uuid>" } },
      },
      dryRun:
        "?dry_run=true is free: url mode is validation only (SSRF and DNS checks, never fetched); sha256 mode previews the observation. Nothing is recorded, signed or settled.",
    };
  });
  const receiptPath = `${WITNESS_RECEIPT_PREFIX}{id}`;
  if (!endpoints.some(e => e.path === receiptPath)) {
    endpoints.push({
      method: "GET",
      path: receiptPath,
      paid: false,
      description:
        "Drift Witness receipt lookup (free). Verify the JWS against https://authichain.com/.well-known/jwks.json.",
      priceUsd: null,
      priceAtomic: null,
    });
  }
  return { ...catalog, endpoints };
}
