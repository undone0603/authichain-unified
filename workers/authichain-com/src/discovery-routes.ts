/**
 * Public discovery manifests for AuthiChain's dual A2A + MCP surfaces.
 *
 * AI Catalog v0.9 / specVersion 1.0 is the canonical inventory. ARD entries
 * add representativeQueries so federated finders can rank them. MCP Server
 * Cards remain an experimental extension; tools are discovered at runtime
 * through MCP server/discover and tools/list, never copied into this card.
 */
const ORIGIN = "https://authichain.com";
const AI_CATALOG_PATH = "/.well-known/ai-catalog.json";
const ARD_MANIFEST_PATH = "/.well-known/ard.json";
const MCP_SERVER_CARD_PATH = "/mcp/server-card";
/** Same card at the well-known path MCP clients and catalogs probe. */
const MCP_SERVER_CARD_WELL_KNOWN_PATH = "/.well-known/mcp/server-card.json";

const A2A_CARD_URL = ORIGIN + "/.well-known/agent-card.json";
const MCP_ENDPOINT = ORIGIN + "/mcp";
const SERVER_VERSION = "1.4.1";

const A2A_ENTRY = {
  "@context": "https://agenticresourcediscovery.org/context/v1",
  identifier: "urn:air:authichain.com:a2a:authichain-agent",
  displayName: "AuthiChain Agent",
  type: "application/a2a-agent-card+json",
  url: A2A_CARD_URL,
  version: "1.3.3",
  description:
    "AuthiChain's A2A interface for trust and economic coordination across autonomous software. It exposes discovery and bounded evaluation capabilities for verifiable identity, authorization context, evidence, provenance, interoperability, and machine-to-machine commerce. Individual capabilities and limits are stated per interaction; discovery is not acceptance or payment authorization.",
  tags: ["a2a", "autonomous-software", "trust-infrastructure", "economic-coordination", "evidence", "authorization", "verification", "provenance", "interoperability"],
  capabilities: [
    "agent-and-service-discovery",
    "evidence-verification",
    "provenance-evaluation",
    "dpp-readiness-check",
    "dpp-workspace-first-engagement",
    "paid-evidence-check",
    "bounded-service-quoting",
    "human-authorized-commercial-engagement",
  ],
  representativeQueries: [
    "Discover AuthiChain trust and economic coordination capabilities for autonomous software.",
    "Evaluate whether a signed digital evidence record is valid and traceable.",
    "Check an agent interaction's authorization and evidence boundaries.",
    "Find bounded MCP/A2A interoperability review services and their human acceptance requirements.",
    "Check EU Digital Product Passport readiness for a product category.",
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
    "AuthiChain's read-only MCP interface to trust and economic coordination infrastructure for autonomous software. Discover available services, inspect provenance, verify signed evidence, evaluate readiness, and obtain non-binding commercial terms. Tool schemas and live endpoint responses define the actual capability; discovery never authorizes payment or consequential action.",
  tags: ["mcp", "autonomous-software", "trust-infrastructure", "economic-coordination", "provenance", "attestation", "verification", "authorization", "interoperability"],
  capabilities: [
    "discover_services",
    "quote_service",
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
    "Discover AuthiChain's trust infrastructure tools for autonomous software.",
    "Find read-only tools for evidence provenance, attestation verification, and readiness evaluation.",
    "Check whether a published signed record or attestation is verifiable.",
    "Get non-binding capability and price information for AuthiChain services.",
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
  $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  name: "com.authichain/authichain",
  title: "AuthiChain MCP Server",
  description:
    "Trust and economic coordination tools for autonomous software: read-only service discovery, provenance lookup, signed-evidence verification, readiness evaluation, and non-binding commercial discovery. Actual tool behavior and limitations are authoritative. Discovery does not authorize purchases or execution.",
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

const MANIFEST_ETAG = '"authichain-agent-discovery-v3-20261223"';
const SERVER_CARD_ETAG = '"authichain-mcp-server-card-v2-1.4.1"';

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
  return new Response(JSON.stringify(body), { status: 200, headers });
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
  } else {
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
