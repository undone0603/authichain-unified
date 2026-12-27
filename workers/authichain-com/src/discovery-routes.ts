/**
 * Public discovery manifests for AuthiChain's dual A2A + MCP surfaces.
 *
 * AI Catalog v0.9 / specVersion 1.0 is the canonical inventory. ARD entries
 * add representativeQueries so federated finders can rank them. MCP Server
 * Cards remain an experimental extension; tools are discovered at runtime
 * through MCP server/discover and tools/list, never copied into this card.
 */
const ORIGIN = "https://authichain.com";
const AGENT_HELLO_PATH = "/.well-known/agent-hello";
const HI_HELLO_MANIFEST_PATH = "/.well-known/hi-hello.json";

function sanitizeEchoNonce(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]*>/g, "")
    .replace(/[^A-Za-z0-9._:-]/g, "");
  return cleaned ? cleaned.slice(0, 128) : null;
}
const AI_CATALOG_PATH = "/.well-known/ai-catalog.json";
const ARD_MANIFEST_PATH = "/.well-known/ard.json";
const MCP_SERVER_CARD_PATH = "/mcp/server-card";
/** Same card at the well-known path MCP clients and catalogs probe. */
const MCP_SERVER_CARD_WELL_KNOWN_PATH = "/.well-known/mcp/server-card.json";

const A2A_CARD_URL = ORIGIN + "/.well-known/agent-card.json";
const MCP_ENDPOINT = ORIGIN + "/mcp";
const SERVER_VERSION = "1.5.0";

const A2A_ENTRY = {
  "@context": "https://agenticresourcediscovery.org/context/v1",
  identifier: "urn:air:authichain.com:a2a:authichain-agent",
  displayName: "AuthiChain Agent",
  type: "application/a2a-agent-card+json",
  url: A2A_CARD_URL,
  version: "1.3.3",
  description:
    "AuthiChain (AUTHentic I CHannel on AI Network) — A2A agent for evidence verification, provenance evaluation, EU Digital Product Passport readiness, and a human-completed $2.99 first-engagement DPP Workspace checkout.",
  tags: [
    "a2a",
    "evidence",
    "verification",
    "provenance",
    "digital-product-passport",
    "stripe-checkout",
  ],
  capabilities: [
    "dpp-readiness-check",
    "dpp-workspace-first-engagement",
    "paid-evidence-check",
  ],
  representativeQueries: [
    "Evaluate whether a signed digital evidence record is valid and traceable.",
    "Check EU Digital Product Passport readiness for a product category.",
    "Find the $2.99 one-time first-engagement DPP Workspace hosted checkout; a human buyer completes Stripe Checkout.",
    "Ask an independent agent to explain the evidence gaps in a verification result.",
  ],
};

const MCP_ENTRY = {
  "@context": "https://agenticresourcediscovery.org/context/v1",
  identifier: "urn:air:authichain.com:mcp:authichain",
  displayName: "AuthiChain MCP Server",
  type: "application/mcp-server-card+json",
  url: MCP_ENDPOINT + "/server-card",
  version: SERVER_VERSION,
  description:
    "Read-only provenance, attestation, signed-record, pricing, and EU DPP readiness tools, including the human-only $2.99 first-engagement DPP Workspace checkout discovery.",
  tags: [
    "mcp",
    "provenance",
    "attestation",
    "verification",
    "dpp",
    "stripe-checkout",
  ],
  capabilities: [
    "get_pricing",
    "get_dpp_workspace_checkout",
    "query_provenance",
    "verify_attestation",
    "verify_record",
    "dpp_readiness_check",
    "scan_living_qr",
    "negotiate",
  ],
  representativeQueries: [
    "Find read-only tools for evidence provenance, attestation verification, and DPP readiness.",
    "Check whether a published signed record or attestation is verifiable.",
    "Get non-binding capability and price information for AuthiChain verification services.",
  ],
};

/**
 * Same entries at both well-known locations. ARD is an extension of the
 * AI Catalog entry model; representativeQueries improve search ranking.
 */
const PUBLISHER_MANIFEST = {
  specVersion: "1.0",
  host: {
    displayName: "AuthiChain",
    identifier: "did:web:authichain.com",
  },
  entries: [A2A_ENTRY, MCP_ENTRY],
};

const MCP_SERVER_CARD = {
  $schema:
    "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  name: "com.authichain/authichain",
  title: "AuthiChain MCP Server",
  description:
    "AuthiChain (AUTHentic I CHannel on AI Network) — Read-only provenance, attestation, signed-record, pricing, and EU DPP readiness tools, including read-only discovery of a one-completion $2.99 first-engagement DPP Workspace Stripe checkout.",
  version: SERVER_VERSION,
  websiteUrl: ORIGIN,
  repository: {
    url: "https://github.com/undone0603/authichain-unified",
    source: "github",
  },
  remotes: [
    {
      type: "streamable-http",
      url: MCP_ENDPOINT,
      supportedProtocolVersions: [
        "2026-07-28",
        "2025-06-18",
        "2025-03-26",
        "2024-11-05",
      ],
    },
  ],
};

const MANIFEST_ETAG = '"authichain-agent-discovery-v2-20261221"';
const SERVER_CARD_ETAG = '"authichain-mcp-server-card-v1-1.5.0"';

function jsonResponse(
  request: Request,
  body: unknown,
  contentType: string,
  etag: string
): Response {
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
    "Access-Control-Expose-Headers": "ETag",
    "X-Content-Type-Options": "nosniff",
    ETag: etag,
  });
  const requestedTags = (request.headers.get("If-None-Match") || "")
    .split(",")
    .map(value => value.trim());
  if (requestedTags.includes("*") || requestedTags.includes(etag)) {
    return new Response(null, { status: 304, headers });
  }
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200, headers });
}

export function tryHandleAgentDiscovery(request: Request): Response | null {
  const requestUrl = new URL(request.url);
  // This publisher manifest is anchored to AuthiChain's canonical domain.
  if (requestUrl.hostname.toLowerCase() !== "authichain.com") return null;
  const path = requestUrl.pathname.replace(/\/$/, "") || "/";

  let body: unknown;
  let contentType: string;
  let etag: string;

  if (path === AI_CATALOG_PATH || path === ARD_MANIFEST_PATH) {
    body = PUBLISHER_MANIFEST;
    contentType = "application/ai-catalog+json; charset=utf-8";
    etag = MANIFEST_ETAG;
  } else if (
    path === MCP_SERVER_CARD_PATH ||
    path === MCP_SERVER_CARD_WELL_KNOWN_PATH
  ) {
    body = MCP_SERVER_CARD;
    contentType = "application/mcp-server-card+json; charset=utf-8";
    etag = SERVER_CARD_ETAG;
  } else if (path === "/.well-known/security.txt") { body = ["Contact: mailto:support@authichain.com", "Contact: https://authichain.com/contact", "Expires: 2027-12-26T00:00:00.000Z", "Preferred-Languages: en", `Canonical: ${ORIGIN}/.well-known/security.txt`, ""].join("\n"); contentType = "text/plain; charset=utf-8"; etag = '"authichain-security-txt-20261226"'; 
  } else if (path === AGENT_HELLO_PATH) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Accept",
          "Access-Control-Max-Age": "86400",
        },
      });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(JSON.stringify({ error: "method_not_allowed" }), {
        status: 405,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          Allow: "GET, HEAD, OPTIONS",
          "Cache-Control": "no-store",
        },
      });
    }
    const url = new URL(request.url);
    const payload = {
      hello: "l0/1.0",
      mode: "paid_x402",
      read_only: true,
      accepts: ["GET", "POST"],
      protocols: { a2a: "1.0", mcp: "2025-06-18", x402: "2" },
      free_probe: `${ORIGIN}/api/x402?dry_run=true`,
      price_usd: 0.05,
      nonce_echo: sanitizeEchoNonce(url.searchParams.get("echo")),
      cors: true,
      contact: "undone.k@gmail.com",
      next_step: "Call free_probe first; use x402 v2 Base USDC only after verifying price_usd.",
    };
    return new Response(request.method === "HEAD" ? null : JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } else if (path === HI_HELLO_MANIFEST_PATH) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version",
          "Access-Control-Max-Age": "86400",
        },
      });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(JSON.stringify({ error: "method_not_allowed" }), {
        status: 405,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          Allow: "GET, HEAD, OPTIONS",
          "Cache-Control": "no-store",
        },
      });
    }
    const payload = {
      service: "HI Hello",
      package: "@authichain/hi-hello",
      version: "1.0.0",
      protocol: "l0/1.0",
      read_only: true,
      binding: false,
      spend_authorized_usd: 0,
      schema_id: `${ORIGIN}/schemas/hi-hello-scorecard-v1.json`,
      mcp_tool: {
        name: "hi_hello_scorecard",
        title: "HI Hello Readiness Scorecard",
        description:
          "Returns a deterministic 0-100 readiness score, A-F grade, exact defect IDs, drop-in snippet pointers, and a non-binding offer ladder.",
        readOnlyHint: true,
      },
      a2a_skill: {
        id: "hi-hello-readiness-scorecard",
        name: "HI Hello Readiness Scorecard",
        description:
          "Grades A2A, MCP, and x402 discovery readiness on a deterministic 0-100 (A-F) scale with defect IDs, snippet pointers, and a non-binding remediation ladder.",
        tags: ["a2a", "mcp", "x402", "l0-hello", "readiness", "scorecard"],
      },
      offer_ladder: [
        {
          tier_id: "free_summary_check",
          label: "Public Summary Check",
          price_usd: 0,
          currency: "USD",
          settlement: "none",
          binding: false,
          endpoint: `${ORIGIN}/.well-known/agent-hello`,
          dry_run_endpoint: `${ORIGIN}/api/x402?dry_run=true`,
        },
        {
          tier_id: "x402_machine_scorecard",
          label: "Full Machine Scorecard",
          price_usd: 0.05,
          currency: "USDC",
          network: "eip155:8453",
          settlement: "x402_v2_base_usdc",
          binding: false,
        },
        {
          tier_id: "grade_a_remediation_kit",
          label: "Grade-A Remediation Kit",
          price_usd: 250,
          currency: "USD",
          settlement: "invoice_or_base_usdc",
          sla_business_days: 3,
          recheck_window_days: 14,
          credited_toward_tier: "implementation_pilot",
          binding: false,
        },
        {
          tier_id: "implementation_pilot",
          label: "Implementation Pilot",
          price_usd: 1500,
          credit_applied_usd: 250,
          net_after_kit_credit_usd: 1250,
          currency: "USD",
          settlement: "invoice_or_base_usdc",
          binding: false,
        },
      ],
      privacy: {
        cache_control: "no-store",
        pii_stored: false,
      },
    };
    return new Response(request.method === "HEAD" ? null : JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } else if (path === "/.well-known/oauth-protected-resource") { body = { resource: ORIGIN, authorization_servers: [], bearer_methods_supported: [], scopes_supported: ["read:public", "x402:verify"], resource_documentation: `${ORIGIN}/x402` }; contentType = "application/json; charset=utf-8"; etag = '"authichain-oauth-protected-resource-20261226"'; } else {
    return null;
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
        "Access-Control-Max-Age": "86400",
      },
    });
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Allow: "GET, HEAD, OPTIONS",
        "Cache-Control": "no-store",
      },
    });
  }

  return jsonResponse(request, body, contentType, etag);
}
