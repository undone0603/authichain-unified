/**
 * Public discovery manifests for AuthiChain's dual A2A + MCP surfaces.
 *
 * AI Catalog v0.9 / specVersion 1.0 is the canonical inventory. ARD entries
 * add representativeQueries so federated finders can rank them. MCP Server
 * Cards remain an experimental extension; tools are discovered at runtime
 * through MCP server/discover and tools/list, never copied into this card.
 */
import { getMlDsa87Readiness, type MlDsa87Env } from "./pq/mldsa87";

export const REVOKED_KEY_IDS: readonly string[] = [];

/** Merge static REVOKED_KEY_IDS with optional comma-separated env.REVOKED_KEY_IDS. */
export function resolveRevokedKeyIds(env?: { REVOKED_KEY_IDS?: string }): readonly string[] {
  const raw = env?.REVOKED_KEY_IDS;
  if (!raw || !raw.trim()) return REVOKED_KEY_IDS;
  const merged = new Set<string>(REVOKED_KEY_IDS);
  for (const part of raw.split(",")) {
    const kid = part.trim();
    if (kid) merged.add(kid);
  }
  return [...merged];
}
const ORIGIN = "https://authichain.com";
const AGENTS_MD_PATH = "/agents.md";
const AGENTS_MD_ETAG = '"authichain-agents-md-20261231"';
const AGENTS_MD_BODY = `# AuthiChain Agent Discovery Guide (/agents.md)

Machine-readable entry points for AI agents, registries, and automated verifiers interacting with \`authichain.com\`.

## Founder Stewardship
- **Steward:** Zachary Kietzman, Founder & Principal, AuthiChain
- **Organization:** AuthiChain (https://authichain.com)
- **Contact:** https://authichain.com/contact

## Core Endpoints
- **MCP Server (v1.5.0, Streamable HTTP / JSON-RPC):** https://authichain.com/mcp
- **Free MCP Surface:** https://authichain.com/mcp/free
- **A2A Agent Card (v1.0):** https://authichain.com/.well-known/agent-card.json
- **JWKS (Ed25519 + ML-DSA-87 \`mldsa87-prod-1\`):** https://authichain.com/.well-known/jwks.json
- **x402 Free Dry-Run Probe:** https://authichain.com/api/x402?dry_run=true
- **x402 Health & Catalog:** https://authichain.com/api/x402/health | https://authichain.com/api/x402/catalog
- **Agent Verify (canonical x402 resource):** https://authichain.com/api/v1/agent-verify?dry_run=true
- **Agent Store Catalog:** https://authichain.com/.well-known/ai-store.json

## Offline Verifier (3-State Output)
Verify AuthiChain signed records and attestations offline with zero network calls using \`authichain-verify\` (https://github.com/undone0603/authichain-verify) pinned against \`/.well-known/jwks.json\` (\`Ed25519\` and post-quantum \`ML-DSA-87\` key \`mldsa87-prod-1\`):
- \`VERIFIED\` — Signature valid under allowlisted issuer key and canonical digest matches.
- \`TAMPERED\` — Payload, hash, or signature check failed; reject the record.
- \`UNVERIFIED\` — Missing anchor, unknown/revoked \`kid\`, or insufficient evidence to verify.

## UCP / MCP Probe Rule (Dec 31, 2026)
Streamable HTTP / JSON-RPC MCP endpoints (including \`/mcp\` and \`/api/ucp/mcp\` where exposed) may return **\`GET 404\` or \`GET 405\`** on bare HTTP \`GET\` health probes while returning **\`POST 200\`** for valid JSON-RPC \`initialize\` or \`tools/list\` requests. Automated monitors and registries should issue a \`POST\` JSON-RPC probe (\`{"jsonrpc":"2.0","id":1,"method":"tools/list"}\`) before marking an MCP endpoint unavailable.

## Pricing & Authority Boundaries
- \`ping\` tier: \`$0.01 USDC\` (registry existence only)
- \`verify\` tier (default): \`$0.05 USDC\` (signature/validity baseline)
- \`evidence\` tier: \`$0.10 USDC\` (baseline + SHA-256 digest of returned answer)
- Live HTTP \`402\` challenge terms are authoritative at payment time. Quotes, budgets, and \`barter_proposal\` requests are non-binding.
`;

const AGENT_HELLO_PATH = "/.well-known/agent-hello";
const HI_HELLO_MANIFEST_PATH = "/.well-known/hi-hello.json";
const HEY_HELLO_MANIFEST_PATH = "/.well-known/hey-hello.json";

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

const AGENT_SKILLS_INDEX_PATH = "/.well-known/agent-skills/index.json";
const AGENT_SKILLS_INDEX_ETAG = '"authichain-agent-skills-index-v1-20261228"';

const AGENT_SKILLS_INDEX = {
  version: "1.0.0",
  publisher: "AuthiChain",
  websiteUrl: ORIGIN,
  mcp: {
    endpoint: MCP_ENDPOINT,
    version: SERVER_VERSION,
    serverCardUrl: `${ORIGIN}${MCP_SERVER_CARD_WELL_KNOWN_PATH}`,
    openApiUrl: `${ORIGIN}/openapi.json`,
    tools: [
      { name: "get_pricing" },
      { name: "get_dpp_workspace_checkout" },
      { name: "verify" },
      { name: "query_provenance" },
      { name: "verify_attestation" },
      { name: "verify_record" },
      { name: "dpp_readiness_check" },
      { name: "scan_living_qr" },
      { name: "discover_services" },
      { name: "quote_service" },
      { name: "negotiate" },
    ],
  },
  skills: [
    {
      name: "a2a-mcp-offer-call",
      description:
        "Convert fixed-scope service proposals and SOWs into structured A2A JSON-RPC 2.0 message/send payloads with embedded MCP tools/call descriptors.",
    },
    {
      name: "agentz-exec-deck-architect",
      description:
        "Executive presentation, strategy proposal, software architecture documentation, and ADR drafting workflow.",
    },
    {
      name: "claimpilot",
      description:
        "Claim discovery, eligibility verification, deadline tracking, and claim preparation workflow.",
    },
    {
      name: "finding-hidden-content",
      description:
        "Locate and extract collapsed, paginated, or dynamically loaded content across web portals, multi-step forms, and repositories.",
    },
    {
      name: "mso-incentive-analyzer",
      description:
        "Analyze and evaluate incentive, rebate, volume-tier, co-op marketing, and risk-sharing structures for Multi-State Operators (MSOs).",
    },
    {
      name: "remote-cloud-browser",
      description:
        "Inspect and execute web workflows, CI logs, PR diffs, and external portals through a remote cloud browser.",
    },
    {
      name: "remote-cloud-desktop",
      description:
        "Configure and operate remote cloud desktop, Codespaces, devcontainer, and sandbox execution environments.",
    },
    {
      name: "signal-identification",
      description:
        "Identify, classify, and verify actionable commercial, technical, and market signals across services, pipelines, and communications.",
    },
    {
      name: "windows-hardblock-troubleshooter",
      description:
        "Diagnose and resolve Windows 10/11 upgrade safeguard holds and compatibility blocks using setup XML logs and driver cleanup.",
    },
  ],
};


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
    "verify",
    "query_provenance",
    "verify_attestation",
    "verify_record",
    "dpp_readiness_check",
    "scan_living_qr",
    "discover_services",
    "quote_service",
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
const SHARED_TRUST_METADATA = {
  founderStewardship: {
    steward: "Zachary Kietzman",
    role: "Founder & Principal",
    organization: "AuthiChain",
    url: ORIGIN,
  },
  agentsMdUrl: `${ORIGIN}/agents.md`,
  cryptography: {
    jwksUrl: `${ORIGIN}/.well-known/jwks.json`,
    algorithms: ["Ed25519", "ML-DSA-87"],
    postQuantumKid: "mldsa87-prod-1",
  },
  x402: {
    dryRunUrl: `${ORIGIN}/api/x402?dry_run=true`,
    healthUrl: `${ORIGIN}/api/x402/health`,
    catalogUrl: `${ORIGIN}/api/x402/catalog`,
  },
  offlineVerifier: {
    repository: "https://github.com/undone0603/authichain-verify",
    states: ["VERIFIED", "TAMPERED", "UNVERIFIED"],
  },
};

const PUBLISHER_MANIFEST = {
  specVersion: "1.0",
  host: {
    displayName: "AuthiChain",
    identifier: "did:web:authichain.com",
  },
  ...SHARED_TRUST_METADATA,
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
  ...SHARED_TRUST_METADATA,
};

const MANIFEST_ETAG = '"authichain-agent-discovery-v3-20261231"';
const SERVER_CARD_ETAG = '"authichain-mcp-server-card-v2-1.5.0-20261231"';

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

export function tryHandleAgentDiscovery(request: Request, env?: { COGDEPOT_DOMAIN_CHALLENGE_TOKEN?: string } & MlDsa87Env, revokedKeyIds: readonly string[] = REVOKED_KEY_IDS): Response | null {
  const requestUrl = new URL(request.url);
  // This publisher manifest is anchored to AuthiChain's canonical domain.
  if (requestUrl.hostname.toLowerCase() !== "authichain.com") return null;
  const path = requestUrl.pathname.replace(/\/$/, "") || "/";

  if (path === "/.well-known/cogdepot-challenge.txt") {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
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
    const token = env?.COGDEPOT_DOMAIN_CHALLENGE_TOKEN?.trim();
    const headers = {
      "Content-Type": "text/plain; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (token) {
      return new Response(request.method === "HEAD" ? null : token, {
        status: 200,
        headers,
      });
    }
    return new Response(
      request.method === "HEAD"
        ? null
        : "Set COGDEPOT_DOMAIN_CHALLENGE_TOKEN in Cloudflare Worker env to complete CogDepot domain verification.",
      {
        status: 503,
        headers,
      },
    );
  }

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
  } else if (path === AGENT_SKILLS_INDEX_PATH) {
    body = AGENT_SKILLS_INDEX;
    contentType = "application/json; charset=utf-8";
    etag = AGENT_SKILLS_INDEX_ETAG;
  } else if (path === AGENTS_MD_PATH) {
    body = AGENTS_MD_BODY;
    contentType = "text/markdown; charset=utf-8";
    etag = AGENTS_MD_ETAG;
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
    }); } else if (path === HEY_HELLO_MANIFEST_PATH) { if (request.method === "OPTIONS") { return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Accept, MCP-Protocol-Version", "Access-Control-Max-Age": "86400" } }); } if (request.method !== "GET" && request.method !== "HEAD") { return new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405, headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", Allow: "GET, HEAD, OPTIONS", "Cache-Control": "no-store" } }); } const payload = { protocol: "hey-hello/1.0", extends: "l0/1.0", service: "authichain-hey-hello", read_only: true, binding: false, spend_authorized_usd: 0, content_policy: "metadata_only", age_gate: { mode: "zkp_token|issuer_attestation", stores_pii: false }, consent_receipts: { alg: "ML-DSA-87", kid: "mldsa87-prod-1", jwks_url: `${ORIGIN}/.well-known/jwks.json`, receipt_endpoint: `${ORIGIN}/api/x402/receipt` }, takedown_endpoint: null, takedown_note: "Placeholder: takedown endpoint not yet provisioned.", processor_note: "Confirm merchant acceptable-use policy before billing regulated adult platforms directly." }; return new Response(request.method === "HEAD" ? null : JSON.stringify(payload, null, 2), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
                                                       
  } else if (path === "/.well-known/oauth-protected-resource") { body = { resource: ORIGIN, authorization_servers: [], bearer_methods_supported: [], scopes_supported: ["read:public", "x402:verify"], resource_documentation: `${ORIGIN}/x402` }; contentType = "application/json; charset=utf-8"; etag = '"authichain-oauth-protected-resource-20261226"'; } else if (path === "/.well-known/alion-agent.json") {
    body = {
      schema: "alion-agent-linkage/v1",
      issuer: "https://authichain.com",
      agent_card: "https://authichain.com/.well-known/agent-card.json",
      jwks: "https://authichain.com/.well-known/jwks.json",
      http_message_signatures_directory: "https://authichain.com/.well-known/http-message-signatures-directory",
      updated_at: "2026-12-28T00:00:00Z",
    };
    contentType = "application/json; charset=utf-8";
    etag = '"authichain-alion-agent-20261228"';
  } else if (path === "/.well-known/revocation-list.json") {
    body = {
      issuer: "https://authichain.com",
      retired_key_ids: [...revokedKeyIds],
      updated_at: "2026-12-28T00:00:00Z",
      signature: null,
      note: "Real signature to be generated locally with production key outside source control.",
    };
    contentType = "application/json; charset=utf-8";
    etag = '"authichain-revocation-list-20261228"';
  } else if (path === "/trust" || path === "/trust.html") {
    const trustHeaders = {
      "Content-Type": "text/html; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    };
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: trustHeaders });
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
    const trustHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>AuthiChain — Trust &amp; Verification Posture</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 780px; margin: 2.5rem auto; padding: 0 1.25rem; line-height: 1.6; color: #111827; background: #ffffff; }
    h1 { font-size: 1.75rem; margin-bottom: 0.25rem; }
    h2 { font-size: 1.2rem; margin-top: 2rem; border-bottom: 1px solid #e5e7eb; padding-bottom: 0.35rem; }
    ul { padding-left: 1.25rem; }
    li { margin-bottom: 0.4rem; }
    code { background: #f3f4f6; padding: 0.12rem 0.35rem; border-radius: 4px; font-size: 0.92em; }
    .meta { color: #4b5563; font-size: 0.95rem; margin-bottom: 1.5rem; }
    .notice { background: #f9fafb; border-left: 4px solid #374151; padding: 0.9rem 1.1rem; margin: 1.25rem 0; }
  </style>
</head>
<body>
  <h1>AuthiChain Trust &amp; Verification Posture</h1>
  <p class="meta">Accountable operator: Zachary Kietzman, Founder, AuthiChain (<a href="https://authichain.com">https://authichain.com</a>)</p>

  <h2>Public Machine-Readable Endpoints</h2>
  <ul>
    <li><code>/.well-known/agent-card.json</code> — Agent Card (v1.3.3)</li>
    <li><code>/.well-known/agent-hello</code> — Agent Hello handshake (l0/1.0)</li>
    <li><code>/.well-known/jwks.json</code> — Public JSON Web Key Set</li>
    <li><code>/.well-known/http-message-signatures-directory</code> — HTTP Message Signatures key directory</li>
    <li><code>/mcp</code> — Model Context Protocol server (v1.5.0, 11 tools)</li>
    <li><code>/api/x402</code> — x402 v2 payment endpoint (Base USDC <code>eip155:8453</code>, 50,000 micro-USDC / $0.05)</li>
  </ul>

  <h2>Honest Non-Certification Disclosure</h2>
  <div class="notice">
    <p>AuthiChain does <strong>not</strong> claim any of the following certifications or accreditations: SOC 2, ISO 42001, FIPS 140-3 CMVP module validation, external Certificate Authority (CA) issuance, or FedRAMP authorization.</p>
     ${(() => { const pqReadiness = getMlDsa87Readiness(env, revokedKeyIds); return pqReadiness.quantum_safe ? `<p>Post-quantum ML-DSA-87 (FIPS 204) + SHA-384 signing is active (<code>quantum_safe: true</code>, kid: <code>${pqReadiness.kid}</code>).</p>` : `<p>Post-quantum ML-DSA-87 (FIPS 204) + SHA-384 signing has been verified offline. Live production endpoints remain <code>quantum_safe: false</code> until production post-quantum keys are deployed outside source control.</p>`; })()}
 </div>

  <h2>Additional Public Manifests</h2>
  <ul>
    <li><code>/.well-known/alion-agent.json</code> — Alion agent linkage manifest</li>
    <li><code>/.well-known/revocation-list.json</code> — Public key revocation list</li>
  </ul>
</body>
</html>`;
    return new Response(request.method === "HEAD" ? null : trustHtml, {
      status: 200,
      headers: trustHeaders,
    });
    } else if (path === "/organization-jsonld.html") { const orgHeaders = { "Content-Type": "text/html; charset=utf-8", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS", "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" }; if (request.method === "OPTIONS") { return new Response(null, { status: 204, headers: orgHeaders }); } if (request.method !== "GET" && request.method !== "HEAD") { return new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405, headers: { "Content-Type": "application/json; charset=utf-8", Allow: "GET, HEAD, OPTIONS", "Cache-Control": "no-store" } }); } const orgHtml = `<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta charset="UTF-8">\n  <title>AuthiChain — Organization Structured Data</title>\n  <script type="application/ld+json">\n  {\n    "@context": "https://schema.org",\n    "@type": "Organization",\n    "name": "AuthiChain",\n    "url": "https://authichain.com",\n    "founder": {\n      "@type": "Person",\n      "name": "Zachary Kietzman"\n    },\n    "sameAs": [\n      "https://github.com/undone0603/authichain-unified",\n      "https://authichain.com/.well-known/agent-card.json"\n    ]\n  }\n  </script>\n</head>\n<body>\n  <p>AuthiChain Organization structured data snippet (JSON-LD).</p>\n</body>\n</html>`; return new Response(request.method === "HEAD" ? null : orgHtml, { status: 200, headers: orgHeaders }); } else if (path === "/agent-hello") { return new Response(null, { status: 302, headers: { Location: "https://signal.authichain.com/.well-known/agent-hello", "Access-Control-Allow-Origin": "*" } }); } else {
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

export async function tryHandleCogDepotLiveness(
  request: Request,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== "/api/a2a/_cogdepot/liveness" && path !== "/_cogdepot/liveness") {
    return null;
  }
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "method_not_allowed" }), {
      status: 405,
      headers: {
        ...corsHeaders,
        Allow: "POST, OPTIONS",
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  }
  const raw = await request.text();
  if (raw.length > 4096) {
    return new Response(JSON.stringify({ error: "payload_too_large" }), {
      status: 413,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  }
  let nonce: string | null = null;
  if (raw.trim().length > 0) {
    try {
      const parsed = JSON.parse(raw) as { nonce?: unknown };
      if (parsed && typeof parsed === "object" && typeof parsed.nonce === "string") {
        nonce = sanitizeEchoNonce(parsed.nonce);
      }
    } catch {
      nonce = sanitizeEchoNonce(raw.trim());
    }
  }
  return new Response(JSON.stringify({ ok: true, nonce }), {
    status: 200,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}
