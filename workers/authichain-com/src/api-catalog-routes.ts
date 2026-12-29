/**
 * Machine-readable API discovery documents for authichain.com:
 *
 *   GET /.well-known/api-catalog    RFC 9727 linkset (application/linkset+json)
 *   GET /apis.yml                   APIs.json (YAML)
 *   GET /apis.json                  APIs.json (JSON, same document)
 *   GET /.well-known/apis.json      APIs.json (JSON, same document)
 *   GET /.well-known/api-onboarding API Onboarding Descriptor (aod 0.1)
 *   GET /problems[/<code>]          RFC 9457 problem type catalog
 *
 * Every URL listed here is served today (checked 2026-12-22). The paid API
 * bases are the paid endpoints themselves, because a GET there answers the
 * x402 402 challenge while the bare hosts answer HTML.
 */
import { PROBLEM_BASE, PROBLEM_CODES } from "./agent-readiness";

const ORIGIN = "https://authichain.com";
const SIGNAL = "https://signal.authichain.com";
const MODIFIED = "2026-12-22";
const CONTACT_EMAIL = "zachary@authichain.com";

export const API_CATALOG_PATH = "/.well-known/api-catalog";
export const API_ONBOARDING_PATH = "/.well-known/api-onboarding";
const APIS_JSON_PATHS = new Set(["/apis.json", "/.well-known/apis.json"]);
const APIS_YML_PATH = "/apis.yml"; const WELL_KNOWN_APIS_YML_PATH = "/.well-known/apis.yml";
const PROBLEMS_PATH = "/problems";

const HOSTS = new Set(["authichain.com", "www.authichain.com"]);

type Json = Record<string, unknown>;

export function apisJsonDocument(): Json {
  return {
    aid: "authichain-com",
    name: "AuthiChain",
    description:
      "AuthiChain is a software-only verification and cryptographic provenance service. Agents pay per call with x402 (USDC on Base, no account, no API key) to check a seal against the AuthiChain registry and get a machine-readable baseline with explicit unknowns and a settlement receipt. AuthiChain Signal sells a ranked Base launchpad tape the same way. Both publish OpenAPI 3.1, an MCP server, an A2A agent card and llms.txt. A valid signature is evidence, not real-world truth.",
    image: `${ORIGIN}/og-image.png`,
    url: `${ORIGIN}/apis.yml`,
    created: MODIFIED,
    modified: MODIFIED,
    specificationVersion: "0.23",
    method: "declared",
    publisher: "AuthiChain",
    source: `${ORIGIN}/apis.yml`,
    tags: [
      "Verification",
      "Provenance",
      "Authenticity",
      "x402",
      "Agentic Commerce",
      "MCP",
      "A2A",
      "Digital Product Passport",
    ],
    apis: [
      {
        aid: "authichain-com:agent-verify",
        name: "AuthiChain Agent Verify API",
        description:
          'POST /api/v1/agent-verify with a seal UUID, or with {"url":"https://..."} or {"sha256":"<64 hex>"} (verify tier) for a signed Drift Witness observation receipt (firstSeenAt, observationCount, changedSinceLastObservation; free receipt lookup at /api/v1/agent-verify/receipt/{id}). Paid per call with x402: ping $0.01, verify $0.05 (default), evidence $0.10, USDC on Base (eip155:8453). Unpaid calls answer HTTP 402 with the price. 3 free verify calls per client IP per UTC day. Idempotency-Key, dry_run=true, RFC 9457 errors and RateLimit headers.',
        humanURL: `${ORIGIN}/x402`,
        baseURL: `${ORIGIN}/api/v1/agent-verify`,
        tags: ["Verification", "x402", "Provenance"],
        properties: [
          { type: "OpenAPI", url: `${ORIGIN}/openapi.json` },
          { type: "Documentation", url: `${ORIGIN}/x402` },
          { type: "Examples", url: `${ORIGIN}/docs/examples` },
          { type: "Authentication", url: `${ORIGIN}/x402` },
          { type: "Plans", url: `${ORIGIN}/pricing` },
          { type: "RateLimits", url: `${ORIGIN}/api/x402/health` },
          { type: "StatusPage", url: `${ORIGIN}/api/x402/health` },
          { type: "ErrorCatalog", url: `${ORIGIN}${PROBLEMS_PATH}` },
          { type: "Idempotency", url: `${ORIGIN}/openapi.json` },
          { type: "x402", url: `${ORIGIN}/.well-known/x402` },
          { type: "MCPServer", url: `${ORIGIN}/mcp` },
          { type: "MCPServerCard", url: `${ORIGIN}/mcp/server-card` },
          {
            type: "A2AAgentCard",
            url: `${ORIGIN}/.well-known/agent-card.json`,
          },
          { type: "LLMsTxt", url: `${ORIGIN}/llms.txt` },
          { type: "APIOnboarding", url: `${ORIGIN}${API_ONBOARDING_PATH}` },
        ],
      },
      {
        aid: "authichain-com:signal",
        name: "AuthiChain Signal API",
        description:
          "Ranked Base launchpad tape, recent rejections, LP and bytecode, sold per call with x402 (USDC on Base): GET /api/x402/discovery $0.01, /api/x402/pass $0.10, /api/x402/token-verdict $0.05, /api/x402/signal $0.01-$0.10. Unpaid calls answer HTTP 402. GET /offer is free.",
        humanURL: `${SIGNAL}/`,
        baseURL: `${SIGNAL}/api/x402/discovery`,
        tags: ["x402", "Market Signals", "Base"],
        properties: [
          { type: "OpenAPI", url: `${SIGNAL}/openapi.json` },
          { type: "Documentation", url: `${SIGNAL}/llms.txt` },
          { type: "x402", url: `${SIGNAL}/.well-known/x402` },
          { type: "LLMsTxt", url: `${SIGNAL}/llms.txt` },
        ],
      },
    ],
    common: [
      { type: "Documentation", url: `${ORIGIN}/docs` },
      { type: "Authentication", url: `${ORIGIN}/x402` },
      { type: "Plans", url: `${ORIGIN}/pricing` },
      { type: "RateLimits", url: `${ORIGIN}/api/x402/health` },
      { type: "StatusPage", url: `${ORIGIN}/api/x402/health` },
      { type: "ErrorCatalog", url: `${ORIGIN}${PROBLEMS_PATH}` },
      { type: "Examples", url: `${ORIGIN}/docs/examples` },
      { type: "TermsOfService", url: `${ORIGIN}/terms` },
      { type: "PrivacyPolicy", url: `${ORIGIN}/privacy` },
      { type: "Support", url: `${ORIGIN}/contact` },
      { type: "WellKnown/APICatalog", url: `${ORIGIN}${API_CATALOG_PATH}` },
      { type: "APIOnboarding", url: `${ORIGIN}${API_ONBOARDING_PATH}` },
      { type: "AICatalog", url: `${ORIGIN}/.well-known/ai-catalog.json` },
      { type: "MCPServer", url: `${ORIGIN}/mcp` },
      { type: "A2AAgentCard", url: `${ORIGIN}/.well-known/agent-card.json` },
      { type: "LLMsTxt", url: `${ORIGIN}/llms.txt` },
    ],
    maintainers: [
      {
        FN: "Zachary Kietzman (DBA AuthiChain)",
        email: CONTACT_EMAIL,
        url: ORIGIN,
      },
    ],
  };
}

/** RFC 9727 linkset. One context per API plus the publisher root. */
export function apiCatalogLinkset(): Json {
  return {
    linkset: [
      {
        anchor: `${ORIGIN}/`,
        "service-doc": [
          {
            href: `${ORIGIN}/docs`,
            type: "text/html",
            title: "AuthiChain documentation",
          },
          { href: `${ORIGIN}/llms.txt`, type: "text/plain", title: "llms.txt" },
        ],
        describedby: [
          {
            href: `${ORIGIN}/apis.json`,
            type: "application/json",
            title: "APIs.json",
          },
          {
            href: `${ORIGIN}/apis.yml`,
            type: "application/yaml",
            title: "APIs.json (YAML)",
          },
          {
            href: `${ORIGIN}${API_ONBOARDING_PATH}`,
            type: "application/json",
            title: "API Onboarding Descriptor",
          },
          {
            href: `${ORIGIN}/.well-known/agent-card.json`,
            type: "application/json",
            title: "A2A agent card",
          },
          {
            href: `${ORIGIN}/.well-known/ai-catalog.json`,
            type: "application/ai-catalog+json",
            title: "AI Catalog",
          },
        ],
      },
      {
        anchor: `${ORIGIN}/api/v1/agent-verify`,
        "service-desc": [
          {
            href: `${ORIGIN}/openapi.json`,
            type: "application/json",
            title: "OpenAPI 3.1 (AuthiChain x402)",
          },
        ],
        "service-doc": [
          {
            href: `${ORIGIN}/x402`,
            type: "text/html",
            title: "x402 verify documentation",
          },
        ],
        "service-meta": [
          {
            href: `${ORIGIN}/.well-known/x402`,
            type: "application/json",
            title: "x402 catalog",
          },
          {
            href: `${ORIGIN}${PROBLEMS_PATH}`,
            type: "application/json",
            title: "Problem types (RFC 9457)",
          },
        ],
        status: [
          {
            href: `${ORIGIN}/api/x402/health`,
            type: "application/json",
            title: "Rail health",
          },
        ],
      },
      {
        anchor: `${ORIGIN}/mcp`,
        "service-desc": [
          {
            href: `${ORIGIN}/mcp/server-card`,
            type: "application/mcp-server-card+json",
            title: "MCP server card",
          },
        ],
        "service-doc": [
          {
            href: `${ORIGIN}/.well-known/mcp.json`,
            type: "application/json",
            title: "MCP manifest",
          },
        ],
      },
      {
        anchor: `${SIGNAL}/api/x402/discovery`,
        "service-desc": [
          {
            href: `${SIGNAL}/openapi.json`,
            type: "application/json",
            title: "OpenAPI 3.1 (AuthiChain Signal)",
          },
        ],
        "service-doc": [
          {
            href: `${SIGNAL}/llms.txt`,
            type: "text/plain",
            title: "Signal llms.txt",
          },
        ],
        "service-meta": [
          {
            href: `${SIGNAL}/.well-known/x402`,
            type: "application/json",
            title: "Signal x402 catalog",
          },
        ],
      },
    ],
  };
}

/** API Onboarding Descriptor, same vocabulary as https://apis.io/.well-known/api-onboarding. */
export function apiOnboardingDescriptor(): Json {
  return {
    aod: "0.1",
    provider: { name: "AuthiChain", url: ORIGIN, portalUrl: `${ORIGIN}/x402` },
    maturity: "self-serve",
    account: {
      required: false,
      agentPolicy: "allowed",
      prerequisites: [
        "A wallet holding USDC on Base (eip155:8453) for paid calls. The 3 free verify calls per IP per UTC day need nothing.",
      ],
      plans: [
        {
          name: "Free",
          requiredFor:
            "3 verify calls per client IP per UTC day for a sealId UUID. No account, no key.",
          url: `${ORIGIN}/api/x402/health`,
        },
        {
          name: "Pay per call (x402)",
          requiredFor:
            "ping $0.01, verify $0.05, evidence $0.10 per call in USDC on Base. Per-payer daily spend cap applies.",
          url: `${ORIGIN}/pricing`,
        },
      ],
    },
    registration: {
      applicationNoun: "none",
      owner: "user",
      mechanisms: [
        {
          type: "open",
          description:
            "No signup, no API key, no OAuth. Call the API; an unpaid call answers HTTP 402 with the x402 price, and a call with a signed payment proof is answered and settled.",
          baseUrl: `${ORIGIN}/api/v1/agent-verify`,
          docsUrls: [`${ORIGIN}/x402`, `${ORIGIN}/openapi.json`],
          auth: "none",
        },
      ],
    },
    authentication: {
      methods: [
        { id: "none", type: "none", bootstrap: "" },
        {
          id: "x402",
          type: "x402",
          headers: ["X-PAYMENT", "PAYMENT-SIGNATURE"],
          bootstrap:
            "Read the 402 challenge (body accepts[] or PAYMENT-REQUIRED header), sign an EIP-3009 USDC authorization for that amount to that payTo, send it base64 in X-PAYMENT or PAYMENT-SIGNATURE and retry the same request. Each proof pays for one call.",
        },
      ],
    },
    credentials: [],
    scopes: {
      model: "none",
      notes: "There are no scopes; every paid call is priced on its own.",
    },
    flow: {
      args: [],
      steps: [
        {
          id: "probe",
          description:
            "Read the price. An empty POST answers HTTP 402 with x402Version and accepts[].",
          auth: "none",
          request: { method: "POST", url: `${ORIGIN}/api/v1/agent-verify` },
        },
        {
          id: "rehearse",
          description:
            "Validate a sealId and quote the price with no side effect.",
          auth: "none",
          request: {
            method: "POST",
            url: `${ORIGIN}/api/v1/agent-verify?dry_run=true`,
            body: { sealId: "11111111-2222-4333-8444-555555555555" },
          },
        },
      ],
      outputs: {},
    },
    economics: {
      freeTier:
        "3 verify calls per client IP per UTC day, announced with RateLimit-Policy and RateLimit headers. After that the call is paid (HTTP 402), never 429.",
      pricingUrl: `${ORIGIN}/pricing`,
      perCallPayment:
        "x402, no account needed: USDC on Base (eip155:8453). Send an Idempotency-Key so a retry returns the stored answer instead of paying twice.",
    },
    gaps: [
      "No refunds or reversal through the API: a settled payment is final. Use dry_run=true first.",
      "Human products (DPP Workspace, Starter Pack) are Stripe checkouts a person completes; they are not sold over x402.",
    ],
  };
}

export function problemCatalog(): Json {
  return {
    spec: "RFC 9457",
    mediaType: "application/problem+json",
    note: "The `error` member is the stable code to branch on. 402 keeps the x402 PaymentRequired shape and is not listed here.",
    problems: Object.entries(PROBLEM_CODES).map(([code, p]) => ({
      type: PROBLEM_BASE + code,
      error: code,
      status: p.status,
      title: p.title,
      detail: p.detail,
    })),
  };
}

// --------------------------------------------------------------- YAML

function yamlScalar(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(String(v));
}

/** Minimal YAML emitter for plain JSON data (strings are double-quoted). */
export function toYaml(value: unknown, indent = 0): string {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return `${pad}[]\n`;
    return value
      .map(item => {
        if (item && typeof item === "object") {
          const inner = toYaml(item, indent + 2);
          return `${pad}- ${inner.slice(indent + 2)}`;
        }
        return `${pad}- ${yamlScalar(item)}\n`;
      })
      .join("");
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Json);
    if (!entries.length) return `${pad}{}\n`;
    return entries
      .map(([k, v]) => {
        const key = /^[A-Za-z_][A-Za-z0-9_\-/]*$/.test(k)
          ? k
          : JSON.stringify(k);
        if (v && typeof v === "object") {
          const empty = Array.isArray(v)
            ? v.length === 0
            : Object.keys(v).length === 0;
          if (empty) return `${pad}${key}: ${Array.isArray(v) ? "[]" : "{}"}\n`;
          return `${pad}${key}:\n${toYaml(v, indent + 2)}`;
        }
        return `${pad}${key}: ${yamlScalar(v)}\n`;
      })
      .join("");
  }
  return `${pad}${yamlScalar(value)}\n`;
}

// --------------------------------------------------------------- routes

function respond(
  request: Request,
  body: string,
  contentType: string,
  extra?: Record<string, string>
): Response {
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=300",
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    ...extra,
  });
  return new Response(request.method === "HEAD" ? null : body, {
    status: 200,
    headers,
  });
}

export function tryHandleApiCatalog(request: Request): Response | null {
  const url = new URL(request.url);
  if (!HOSTS.has(url.hostname.toLowerCase())) return null;
  const path =
    url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  const isCatalog = path === API_CATALOG_PATH;
  const isOnboarding = path === API_ONBOARDING_PATH;
  const isApisJson = APIS_JSON_PATHS.has(path);
  const isApisYml = path === APIS_YML_PATH || path === WELL_KNOWN_APIS_YML_PATH;
  const isProblems =
    path === PROBLEMS_PATH || path.startsWith(PROBLEMS_PATH + "/");
  if (!isCatalog && !isOnboarding && !isApisJson && !isApisYml && !isProblems) {
    return null;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(
      JSON.stringify({
        type: PROBLEM_BASE + "method_not_allowed",
        title: "Method not allowed",
        status: 405,
        error: "method_not_allowed",
      }),
      {
        status: 405,
        headers: {
          "Content-Type": "application/problem+json",
          Allow: "GET, HEAD",
          "Cache-Control": "no-store",
        },
      }
    );
  }
  if (isCatalog) {
    // RFC 9727 section 2: HEAD/GET answer with a Link rel="api-catalog".
    return respond(
      request,
      JSON.stringify(apiCatalogLinkset()),
      'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
      { Link: `<${ORIGIN}${API_CATALOG_PATH}>; rel="api-catalog"` }
    );
  }
  if (isOnboarding) {
    return respond(
      request,
      JSON.stringify(apiOnboardingDescriptor()),
      "application/json; charset=utf-8"
    );
  }
  if (isApisJson) {
    return respond(
      request,
      JSON.stringify(apisJsonDocument()),
      "application/json; charset=utf-8"
    );
  }
  if (isApisYml) {
    return respond(
      request,
      toYaml(apisJsonDocument()),
      "application/yaml; charset=utf-8"
    );
  }
  // /problems and /problems/<code>
  const code = path.slice(PROBLEMS_PATH.length + 1);
  if (!code) {
    return respond(
      request,
      JSON.stringify(problemCatalog()),
      "application/json; charset=utf-8"
    );
  }
  const p = PROBLEM_CODES[code];
  if (!p) {
    return new Response(
      JSON.stringify({
        type: "about:blank",
        title: "Not Found",
        status: 404,
        detail: `No problem type named ${code}. See ${ORIGIN}${PROBLEMS_PATH}.`,
      }),
      {
        status: 404,
        headers: {
          "Content-Type": "application/problem+json",
          "Cache-Control": "public, max-age=300",
        },
      }
    );
  }
  return respond(
    request,
    JSON.stringify({ type: PROBLEM_BASE + code, error: code, ...p }),
    "application/json; charset=utf-8"
  );
}
