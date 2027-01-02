/**
 * Canonical `/agents.md` discovery surface plus Agent Card enrichment helpers
 * (`Founder Stewardship`, `/agents.md` pointer, and `GET`-vs-`POST /api/ucp/mcp`
 * endpoint disambiguation).
 */
import { planPaymentLink } from "../../../src/lib/plans";
import { X402_PUBLISHED_PAY_TO, x402PriceUsd } from "../../../src/lib/x402";
import { CASE_MANIFEST_PATH, CASE_MANIFEST_PRICE_USD } from "./case-manifest";
import { RECEIPT_PATH, RECEIPT_PRICE_USD } from "./x402-receipt";
import { RETAIN_PATH, RETAIN_PLANS } from "./x402-retain";

const ORIGIN = "https://authichain.com";

export const AGENTS_MD_PATH = "/agents.md";
export const AGENT_STEWARDSHIP_EXTENSION_URI = `${ORIGIN}/extensions/agent-stewardship/v1`;

const AGENTS_MD_PATHS = new Set([AGENTS_MD_PATH, `${AGENTS_MD_PATH}/`]);

const AGENTS_MD_HEADERS = {
  "Content-Type": "text/markdown; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version",
  Allow: "GET, HEAD, OPTIONS",
  "Cache-Control": "public, max-age=300",
  "X-Content-Type-Options": "nosniff",
} as const;

export const FOUNDER_STEWARDSHIP = {
  name: "Zachary Kietzman",
  title: "Founder & Principal, AuthiChain",
  role: "Named administrative point of accountability, escalation owner, and final report steward paired with autonomous Ed25519 + ML-DSA-87 M2M verification.",
  contactUrl: `${ORIGIN}/contact`,
  policy:
    "No legal/securities guarantees; no upfront EIN, CUI, or home address disclosure.",
} as const;

export const UCP_MCP_PROBE_GUIDANCE = {
  verifiedAt: "2026-12-31",
  rule: "Never treat GET /api/ucp/mcp -> HTTP 404 HTML alone as offline MCP/UCP status; always probe JSON-RPC POST.",
  authichain: {
    mcpUrl: `${ORIGIN}/mcp`,
    mcpGet: 200,
    mcpPostToolsList: 200,
    apiUcpMcpUrl: `${ORIGIN}/api/ucp/mcp`,
    apiUcpMcpGet: 404,
    apiUcpMcpPost: 404,
    note: "AuthiChain serves its live MCP endpoint directly at /mcp (GET 200, POST tools/list 200), not at /api/ucp/mcp (404 on both GET and POST).",
  },
  shopifyUcpPattern: {
    apiUcpMcpGet:
      "404 text/html (and .myshopify.com GET redirects to custom-domain 404 HTML)",
    apiUcpMcpPost:
      "200 application/json (JSON-RPC 2.0 tools/list; stateful calls require params._meta['ucp-agent'].profile)",
  },
} as const;

export type AgentCardStewardshipTarget = {
  capabilities: {
    extensions?: Array<{
      uri: string;
      description?: string;
      required?: boolean;
      params?: Record<string, unknown>;
    }>;
    [k: string]: unknown;
  };
  [k: string]: unknown;
};

/** Returns true when pathname targets `/agents.md`. */
export function isAgentsMdPath(pathname: string): boolean {
  return AGENTS_MD_PATHS.has(pathname);
}

/** Renders the canonical Markdown instructions at `https://authichain.com/agents.md`. */
export function renderAgentsMd(): string {
  const verifyUsd = x402PriceUsd();
  const retain1y = RETAIN_PLANS["1y"].priceUsd;
  const retain8y = RETAIN_PLANS["8y"].priceUsd;
  const starterUrl = planPaymentLink("starter") ?? `${ORIGIN}/checkout/starter`;
  const dppWorkspaceUrl =
    planPaymentLink("dpp_readiness") ?? `${ORIGIN}/checkout/dpp_readiness`;

  return [
    "# AuthiChain — Agent Integration Guide (`/agents.md`)",
    "",
    "> Canonical machine-to-machine entry point for AI agents interacting with AuthiChain (`authichain.com`).",
    `> **Founder Stewardship:** ${FOUNDER_STEWARDSHIP.name}, ${FOUNDER_STEWARDSHIP.title} — ${FOUNDER_STEWARDSHIP.role}`,
    `> **Disclosure Policy:** ${FOUNDER_STEWARDSHIP.policy} Support & escalation: ${FOUNDER_STEWARDSHIP.contactUrl}`,
    "",
    "## Core Live Surfaces",
    "",
    "| Surface | Method | Purpose | Auth / Cost |",
    "| --- | --- | --- | --- |",
    `| \`${ORIGIN}/mcp\` | \`GET\` / \`POST\` (JSON-RPC 2.0) | Primary MCP server (\`get_pricing\`, \`get_dpp_workspace_checkout\`, \`verify\`, \`query_provenance\`, \`verify_attestation\`, \`verify_record\`, \`dpp_readiness_check\`, \`scan_living_qr\`, \`discover_services\`, \`quote_service\`, \`negotiate\`) | \`GET\` & \`tools/list\` free; \`tools/call verify\` gated by x402 v2 |`,
    `| \`${ORIGIN}/.well-known/agent-card.json\` | \`GET\` | A2A v1.0 Agent Card (skills, Base USDC x402 v2 terms, Founder Stewardship, \`GET\` vs \`POST\` disambiguation) | Free, no auth |`,
    `| \`${ORIGIN}/.well-known/jwks.json\` | \`GET\` | Public signing keys: active \`Ed25519\` (\`EdDSA\`) keys and \`ML-DSA-87\` (\`kid: mldsa87-prod-1\` when provisioned) | Free, no auth |`,
    `| \`${ORIGIN}/api/x402?dry_run=true\` | \`GET\` / \`POST\` | \`GET\`: zero-charge probe (directs callers to \`POST\`); \`POST\`: dry-run validation results & pricing quote (\`eip155:8453\`, \`USDC\`) | \`$0.00\` (\`charged: false\`) |`,
    `| \`${ORIGIN}/.well-known/ucp\` | \`GET\` | UCP \`2026-08-25\` capability profile | Free, no auth |`,
    `| \`${ORIGIN}/llms.txt\` | \`GET\` | Human/LLM index of paid routes, \`?dry_run=true\` checks, and Stripe checkout links | Free, no auth |`,
    `| \`${ORIGIN}/openapi.json\` | \`GET\` | OpenAPI 3.1 spec (RFC 9457 errors, \`Idempotency-Key\`, \`?dry_run=true\`) | Free, no auth |`,
    `| \`${ORIGIN}/.well-known/api-catalog\` | \`GET\` | RFC 9727 Linkset & \`/apis.yml\` service metadata | Free, no auth |`,
    "",
    "## Critical `GET` vs `POST` Probe Rule (Verified Dec 31, 2026)",
    "",
    "Do **not** treat `GET /api/ucp/mcp -> 404` alone as proof that a storefront or host lacks MCP/UCP support:",
    `- **Shopify UCP storefronts:** return \`GET /api/ucp/mcp -> 404\` (\`text/html\`, and \`.myshopify.com\` \`GET\` redirects to the custom-domain \`404\` HTML page) while returning **\`POST /api/ucp/mcp -> 200\`** (\`application/json\`) on JSON-RPC 2.0 \`tools/list\` (stateful calls require \`params._meta["ucp-agent"].profile\`).`,
    `- **AuthiChain:** returns **\`404\` on both \`GET\` and \`POST /api/ucp/mcp\`** because AuthiChain serves its live MCP endpoint directly at **\`${ORIGIN}/mcp\`** (\`GET 200\`, \`POST tools/list 200\`).`,
    "",
    "Always probe `POST` with valid JSON-RPC 2.0 before classifying any MCP or UCP endpoint as offline.",
    "",
    "## 3-State Offline Verifier Contract",
    "",
    `Verify AuthiChain \`EdDSA\` JWS receipts offline against \`${ORIGIN}/.well-known/jwks.json\` using the JWS header \`kid\` for the \`Ed25519\` signature. When present, verify the optional separate \`receipt.mldsa87_signature\` co-signature envelope by looking up \`receipt.mldsa87_signature.kid\` in the JWKS and verifying \`signature\` over the raw SHA-384 digest of \`"authichain-mldsa87-receipt/v1\\n" + receipt.jws\` (note the trailing newline; the envelope's \`domain\` field omits it). Emit strictly one of three states:`,
    "",
    "1. **`VERIFIED`** — Signature validates cryptographically against an active non-revoked JWKS key, canonical payload hash matches, and receipt structure is intact. *(A valid signature proves cryptographic integrity/observation at a point in time, not real-world truth or legal certification.)*",
    "2. **`TAMPERED`** — Signature verification fails, canonical payload digest mismatches, or required signed fields were altered after signing.",
    "3. **`UNVERIFIED`** — Signing `kid` is missing/unknown/revoked, JWKS could not be fetched/pinned, algorithm is unsupported by the local verifier, or input lacks a valid detached/embedded JWS.",
    "",
    "## Tiers & Settlement",
    "",
    `- **Tier 0 (\`$0.00\` Cash / Free Discovery, Dry-Run & Barter):** \`GET /mcp\`, \`POST /mcp\` (\`tools/list\`, \`get_pricing\`, \`verify_record\`, \`dpp_readiness_check\`), \`?dry_run=true\` validation on every paid endpoint, armed free daily registered-seal quota (\`X402_FREE_DAILY_CALLS\`, see \`${ORIGIN}/api/x402/health\`), and mutual technical barter reviewed under Founder Stewardship.`,
    `- **Tier 1 (Autonomous Micro-Verification, \`x402\` v2 exact, \`eip155:8453\` Base \`USDC\`):** \`POST /api/v1/agent-verify\` (\`$${verifyUsd}\`), \`POST /api/x402\` (\`$${verifyUsd}\`), \`POST /mcp\` \`tools/call verify\` (\`$${verifyUsd}\`), \`POST ${RETAIN_PATH}?plan=1y\` (\`$${retain1y}\`), \`POST ${RETAIN_PATH}?plan=8y\` (\`$${retain8y}\`), \`POST ${RECEIPT_PATH}\` (\`$${RECEIPT_PRICE_USD}\`), \`POST ${CASE_MANIFEST_PATH}\` (\`$${CASE_MANIFEST_PRICE_USD}\`) — \`payTo\`: \`${X402_PUBLISHED_PAY_TO}\`. Unpaid calls return HTTP \`402\` with the authoritative \`PAYMENT-REQUIRED\` challenge.`,
    `- **Tier 2 (Human-Reviewed Commercial Checkouts & Fixed-Scope Pilots):** QRON Starter Pack (\`$29\`, ${starterUrl}), EU DPP Workspace (\`$299\`, ${dppWorkspaceUrl}), and optional \`$250\` fixed-scope Proof-or-Block Audit or EU DPP readiness pilot with named Founder Stewardship sign-off. A2A/MCP discovery never authorizes a Stripe charge.`,
  ].join("\n");
}

/** Handles `GET`, `HEAD`, and `OPTIONS` requests for `/agents.md`. */
export function tryHandleAgentsMd(request: Request): Response | null {
  const { pathname } = new URL(request.url);
  if (!isAgentsMdPath(pathname)) return null;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: AGENTS_MD_HEADERS });
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers: AGENTS_MD_HEADERS });
  }
  if (request.method === "GET") {
    return new Response(renderAgentsMd(), {
      status: 200,
      headers: AGENTS_MD_HEADERS,
    });
  }

  return new Response(JSON.stringify({ error: "method_not_allowed" }), {
    status: 405,
    headers: {
      ...AGENTS_MD_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

/**
 * Adds `/agents.md` discovery, Founder Stewardship accountability, and
 * `GET`-vs-`POST /api/ucp/mcp` disambiguation to `/.well-known/agent-card.json`
 * without adding any contact email or changing existing paid skills/terms.
 */
export function applyAgentsMdAndStewardshipAgentCard<
  T extends AgentCardStewardshipTarget,
>(card: T): T {
  const extensions = (card.capabilities.extensions ?? []).filter(
    e => e.uri !== AGENT_STEWARDSHIP_EXTENSION_URI
  );
  extensions.push({
    uri: AGENT_STEWARDSHIP_EXTENSION_URI,
    description:
      "AuthiChain /agents.md guide, named Founder Stewardship accountability, and GET-vs-POST /api/ucp/mcp probe disambiguation.",
    required: false,
    params: {
      agentsMdUrl: `${ORIGIN}${AGENTS_MD_PATH}`,
      founderStewardship: FOUNDER_STEWARDSHIP,
      endpointDisambiguation: UCP_MCP_PROBE_GUIDANCE,
    },
  });

  return {
    ...card,
    agentsMdUrl: `${ORIGIN}${AGENTS_MD_PATH}`,
    founderStewardship: FOUNDER_STEWARDSHIP,
    endpointDisambiguation: UCP_MCP_PROBE_GUIDANCE,
    capabilities: { ...card.capabilities, extensions },
  };
}
