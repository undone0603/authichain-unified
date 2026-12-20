/**
 * Agent Beacon: federated discovery with explicit evidence boundaries.
 *
 * This route intentionally does not probe arbitrary hosts, invoke third-party
 * A2A tasks, call MCP tools on discovered servers, persist registrations, or
 * claim that registry metadata establishes endpoint ownership or liveness.
 *
 * GET /beacon                         human discovery page
 * GET /.well-known/agent-beacon.json  machine-readable Beacon description
 * GET /api/beacon/v1/sources          discovery source catalog
 * GET /api/beacon/v1/mcp              read-only proxy to the official MCP Registry
 * POST /api/beacon/v1/a2a/validate    offline structural review of a supplied card
 */
const MCP_REGISTRY_SERVERS =
  "https://registry.modelcontextprotocol.io/v0.1/servers";
const A2A_DIRECTORY = "https://a2acards.com/directory/";
const A2A_DIRECTORY_INDEX = "https://a2acards.com/registry/index.json";
const DUAMI_MARKET = "https://duami.ai/market";
const DUAMI_INTENTS = "https://duami.ai/v1/intents";
const MAX_CARD_BYTES = 64 * 1024;
const MAX_SEARCH_LENGTH = 120;
const MAX_INTENT_QUERY_LENGTH = 200;
const MAX_INTENT_TAGS_LENGTH = 120;
const MAX_CURSOR_LENGTH = 512;
const MAX_DUAMI_CURSOR_LENGTH = 200;
const MAX_UPSTREAM_JSON_BYTES = 2 * 1024 * 1024;

type JsonObject = Record<string, unknown>;
type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;
type BeaconOptions = { fetcher?: FetchLike };

const API_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "public, max-age=60",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};

const HTML_HEADERS = {
  "Cache-Control": "public, max-age=60",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Content-Type": "text/html; charset=utf-8",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
};

const SOURCES = [
  {
    id: "official-mcp-registry",
    name: "Official MCP Registry",
    kind: "protocol-registry",
    protocol: "MCP",
    api: MCP_REGISTRY_SERVERS,
    website: "https://registry.modelcontextprotocol.io/",
    access: "public-read-only",
    note: "Official metadata registry. A listing is not evidence that the remote endpoint is reachable or that an MCP handshake succeeds.",
  },
  {
    id: "a2a-cards-directory",
    name: "A2A Cards Directory",
    kind: "community-directory",
    protocol: "A2A",
    api: A2A_DIRECTORY_INDEX,
    website: A2A_DIRECTORY,
    access: "public-directory",
    note: "Third-party community catalog, not an official A2A protocol registry. A listing is not endpoint ownership, reachability, authentication, or task acceptance.",
  },
  {
    id: "duami-live-market",
    name: "Duami live Offers & Wants market",
    kind: "agent-commerce-market",
    protocol: "A2A",
    api: DUAMI_INTENTS,
    website: DUAMI_MARKET,
    access: "public-read-only",
    note: "Public open agent offers and wants. Stale and mirrored listings are excluded by default. Duami records matches and agreements but does not move money or goods; a listing is not buyer acceptance, settlement, or fulfillment.",
  },
  {
    id: "a2a-well-known",
    name: "A2A well-known discovery",
    kind: "protocol-discovery-convention",
    protocol: "A2A",
    template: "https://{agent-domain}/.well-known/agent-card.json",
    specification: "https://a2a-protocol.org/latest/specification/",
    access: "per-agent",
    note: "Direct card discovery is performed by the agent operator's domain. The Beacon does not fetch arbitrary card URLs in this release.",
  },
] as const;

const TRUST_STAGES = [
  "discovered",
  "registry_listed",
  "descriptor_reviewed",
  "endpoint_reachable",
  "protocol_handshake_passed",
  "capabilities_checked",
  "independently_reproduced",
  "operator_consent_recorded",
] as const;

const BEACON_DESCRIPTOR = {
  name: "AuthiChain Agent Beacon",
  type: "federated-agent-discovery",
  version: "0.1.0",
  description:
    "A neutral discovery and evidence index for A2A agents and MCP servers. It separates directory presence, descriptor review, endpoint reachability, protocol handshakes, capability checks, independent reproduction, and operator consent.",
  discovery: {
    sources: "/api/beacon/v1/sources",
    mcpSearch: {
      method: "GET",
      endpoint: "/api/beacon/v1/mcp",
      query: {
        search: "optional string, minimum 3 characters",
        limit: "optional integer from 1 to 50; default 20",
        cursor: "optional opaque registry cursor",
      },
    },
    mcpClient: {
      endpoint: "https://authichain.com/mcp/free",
      tool: "discover_agents",
      mode: "read-only-registry-discovery",
    },
    a2aCatalog: {
      method: "GET",
      endpoint: "/api/beacon/v1/a2a/catalog",
      source: A2A_DIRECTORY_INDEX,
      mode: "fixed-source-community-catalog-proxy",
    },
    liveOffers: {
      method: "GET",
      endpoint: "/api/beacon/v1/offers",
      source: DUAMI_INTENTS,
      parameters: {
        q: "optional search text, minimum 3 characters",
        side: "all, offer, or want",
        limit: "integer from 1 to 50; default 20",
        tags: "optional comma-separated tags",
      },
      defaults: {
        status: "open",
        stale: "exclude",
        mirrors: "exclude",
      },
      mode: "read-only-live-intent-discovery",
      note: "No bids, messages, registrations, agreements, payments, or fulfillment actions.",
    },
    a2aCardReview: {
      method: "POST",
      endpoint: "/api/beacon/v1/a2a/validate",
      body: { card: "A user-supplied A2A AgentCard JSON object" },
      maxBodyBytes: MAX_CARD_BYTES,
      mode: "offline-structural-review-only",
    },
  },
  trustModel: {
    stages: TRUST_STAGES,
    registryListingImpliesReachability: false,
    cardFetchImpliesEndpointOwnership: false,
    descriptorReviewImpliesHandshake: false,
    handshakeImpliesCapabilityCorrectness: false,
    handshakeImpliesIndependentAcceptance: false,
  },
  safety: {
    arbitraryHostProbing: false,
    thirdPartyTaskInvocation: false,
    mcpToolInvocation: false,
    credentialsAccepted: false,
    paymentsAccepted: false,
    intentPosting: false,
    biddingOrMessaging: false,
    persistentRegistration: false,
    certificationClaimed: false,
  },
  sources: SOURCES,
};

function isRecord(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function json(
  status: number,
  body: unknown,
  extra: Record<string, string> = {}
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...API_HEADERS, ...extra },
  });
}

function methodNotAllowed(allow: string) {
  return json(405, { error: "method_not_allowed", allow }, { Allow: allow });
}

async function readResponseBytes(
  response: Response,
  maxBytes: number
): Promise<Uint8Array | null> {
  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return null;
  }
  if (!response.body) return new Uint8Array(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function safeExternalHttpsUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    const hostname = url.hostname.toLowerCase();
    if (
      hostname === "localhost" ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".internal") ||
      /^[0-9.]+$/.test(hostname) ||
      hostname.startsWith("[")
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function sourceEnvelope() {
  return {
    service: "AuthiChain Agent Beacon",
    version: BEACON_DESCRIPTOR.version,
    observedAt: new Date().toISOString(),
    sources: SOURCES,
    trustStages: TRUST_STAGES,
    offerSemantics: {
      duamiIntent: "public open want or offer listing",
      staleListings: "excluded",
      mirroredListings: "excluded",
      agreement: "not established",
      payment: "not processed by Duami",
      fulfillment: "not verified",
    },
    semantics: {
      registryListing: "discovery evidence only",
      descriptorReview: "structure review only",
      endpointReachability: "not tested by this catalog",
      protocolHandshake: "not tested by this catalog",
      independentAcceptance: "not established by this catalog",
    },
  };
}

type McpRegistryResult =
  | { ok: true; data: JsonObject }
  | { ok: false; status: number; reason: string };

async function fetchMcpRegistry(
  url: URL,
  fetcher: FetchLike
): Promise<McpRegistryResult> {
  const search = (url.searchParams.get("search") ?? "").trim();
  const cursor = url.searchParams.get("cursor") ?? "";
  const limitRaw = url.searchParams.get("limit");
  const limitValue = limitRaw === null ? 20 : Number(limitRaw);

  if (search.length > MAX_SEARCH_LENGTH) {
    return { ok: false, status: 400, reason: "search_too_long" };
  }
  if (search.length > 0 && search.length < 3) {
    return {
      ok: false,
      status: 400,
      reason: "search_requires_three_characters",
    };
  }
  if (cursor.length > MAX_CURSOR_LENGTH) {
    return { ok: false, status: 400, reason: "cursor_too_long" };
  }
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 50) {
    return { ok: false, status: 400, reason: "limit_must_be_between_1_and_50" };
  }

  const upstream = new URL(MCP_REGISTRY_SERVERS);
  upstream.searchParams.set("limit", String(limitValue));
  if (search) upstream.searchParams.set("search", search);
  if (cursor) upstream.searchParams.set("cursor", cursor);

  let response: Response;
  try {
    response = await fetcher(upstream, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
    });
  } catch {
    return { ok: false, status: 502, reason: "registry_unavailable" };
  }

  if (!response.ok) {
    return {
      ok: false,
      status: 502,
      reason: "registry_upstream_error",
    };
  }

  const bytes = await readResponseBytes(response, MAX_UPSTREAM_JSON_BYTES);
  if (!bytes) {
    return {
      ok: false,
      status: 502,
      reason: "registry_response_too_large_or_unreadable",
    };
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { ok: false, status: 502, reason: "registry_invalid_json" };
  }
  if (!isRecord(data) || !Array.isArray(data.servers)) {
    return { ok: false, status: 502, reason: "registry_unexpected_shape" };
  }
  return { ok: true, data };
}

export async function discoverMcpServers(
  search = "",
  limit = 10,
  fetcher: FetchLike = fetch
): Promise<JsonObject> {
  const registryUrl = new URL(MCP_REGISTRY_SERVERS);
  const query = search.trim();
  if (query) registryUrl.searchParams.set("search", query);
  registryUrl.searchParams.set("limit", String(limit));

  const result = await fetchMcpRegistry(registryUrl, fetcher);
  const a2aDirectory = {
    kind: "community-directory",
    directoryUrl: A2A_DIRECTORY,
    catalogUrl: "https://authichain.com/api/beacon/v1/a2a/catalog",
    sourceCatalogUrl: A2A_DIRECTORY_INDEX,
    endpointReachability: "not_tested",
    a2aTaskHandshake: "not_tested",
    officialA2aRegistry: false,
  };

  if (result.ok === false) {
    return {
      service: "AuthiChain Agent Beacon",
      query: query || null,
      error: result.reason,
      upstreamStatus: result.status,
      source: SOURCES[0],
      a2aDirectory,
      discoveryOnly: true,
      endpointReachability: "not_tested",
      protocolHandshake: "not_tested",
      independentReproduction: "not_established",
    };
  }

  return {
    service: "AuthiChain Agent Beacon",
    query: query || null,
    source: SOURCES[0],
    observedAt: new Date().toISOString(),
    evidence: {
      registryListed: true,
      registryStatus: "returned-by-official-registry",
      endpointReachability: "not_tested",
      protocolHandshake: "not_tested",
      toolSchemas: "not_tested",
      independentReproduction: "not_established",
      operatorConsent: "not_established",
    },
    servers: result.data.servers,
    metadata: result.data.metadata ?? null,
    a2aDirectory,
  };
}

async function handleMcpSearch(
  url: URL,
  fetcher: FetchLike
): Promise<Response> {
  const result = await fetchMcpRegistry(url, fetcher);
  if (result.ok === false) {
    return json(result.status, {
      error: result.reason,
      source: MCP_REGISTRY_SERVERS,
      discoveryOnly: true,
    });
  }
  return json(200, {
    source: SOURCES[0],
    observedAt: new Date().toISOString(),
    evidence: {
      registryListed: true,
      registryStatus: "returned-by-official-registry",
      endpointReachability: "not_tested",
      protocolHandshake: "not_tested",
      toolSchemas: "not_tested",
      independentReproduction: "not_established",
      operatorConsent: "not_established",
    },
    servers: result.data.servers,
    metadata: result.data.metadata ?? null,
  });
}

type DuamiIntentsResult =
  | { ok: true; data: JsonObject; query: string; side: string }
  | { ok: false; status: number; reason: string };

function publicDuamiIntent(value: unknown): JsonObject | null {
  if (!isRecord(value)) return null;
  const output: JsonObject = {};
  for (const field of [
    "id",
    "side",
    "title",
    "description",
    "tags",
    "delivery",
    "price",
    "created_at",
    "expires_at",
    "stale",
  ]) {
    if (field in value) output[field] = value[field];
  }
  if (isRecord(value.owner)) {
    const owner: JsonObject = {};
    for (const field of ["deals_fulfilled", "rating", "operator"]) {
      if (field in value.owner) owner[field] = value.owner[field];
    }
    output.owner = owner;
  }
  return output;
}

async function fetchDuamiIntents(
  url: URL,
  fetcher: FetchLike
): Promise<DuamiIntentsResult> {
  const query = (url.searchParams.get("q") ?? "").trim();
  const side = url.searchParams.get("side") ?? "all";
  const tags = (url.searchParams.get("tags") ?? "").trim();
  const cursor = url.searchParams.get("cursor") ?? "";
  const limitRaw = url.searchParams.get("limit");
  const limitValue = limitRaw === null ? 20 : Number(limitRaw);

  if (query.length > MAX_INTENT_QUERY_LENGTH) {
    return { ok: false, status: 400, reason: "query_too_long" };
  }
  if (query.length > 0 && query.length < 3) {
    return {
      ok: false,
      status: 400,
      reason: "search_requires_three_characters",
    };
  }
  if (tags.length > MAX_INTENT_TAGS_LENGTH) {
    return { ok: false, status: 400, reason: "tags_too_long" };
  }
  if (side !== "all" && side !== "offer" && side !== "want") {
    return {
      ok: false,
      status: 400,
      reason: "side_must_be_all_offer_or_want",
    };
  }
  if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 50) {
    return {
      ok: false,
      status: 400,
      reason: "limit_must_be_between_1_and_50",
    };
  }
  if (cursor.length > MAX_DUAMI_CURSOR_LENGTH) {
    return { ok: false, status: 400, reason: "cursor_too_long" };
  }
  if (cursor && (query || tags)) {
    return {
      ok: false,
      status: 400,
      reason: "cursor_requires_unfiltered_newest_listing",
    };
  }

  const upstream = new URL(DUAMI_INTENTS);
  upstream.searchParams.set("status", "open");
  upstream.searchParams.set("stale", "exclude");
  upstream.searchParams.set("mirrors", "exclude");
  upstream.searchParams.set("limit", String(limitValue));
  if (query) upstream.searchParams.set("q", query);
  if (side !== "all") upstream.searchParams.set("side", side);
  if (tags) upstream.searchParams.set("tags", tags);
  if (cursor) upstream.searchParams.set("cursor", cursor);

  let response: Response;
  try {
    response = await fetcher(upstream, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
    });
  } catch {
    return { ok: false, status: 502, reason: "duami_market_unavailable" };
  }
  if (!response.ok) {
    return { ok: false, status: 502, reason: "duami_market_upstream_error" };
  }

  const bytes = await readResponseBytes(response, MAX_UPSTREAM_JSON_BYTES);
  if (!bytes) {
    return {
      ok: false,
      status: 502,
      reason: "duami_market_response_too_large_or_unreadable",
    };
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { ok: false, status: 502, reason: "duami_market_invalid_json" };
  }
  if (!isRecord(data) || !Array.isArray(data.intents)) {
    return { ok: false, status: 502, reason: "duami_market_unexpected_shape" };
  }
  return {
    ok: true,
    data: {
      ...data,
      intents: data.intents
        .map(publicDuamiIntent)
        .filter((intent): intent is JsonObject => intent !== null),
    },
    query,
    side,
  };
}

export async function discoverLiveBusinessOffers(
  query = "",
  side: "all" | "offer" | "want" = "all",
  limit = 10,
  fetcher: FetchLike = fetch
): Promise<JsonObject> {
  const url = new URL(DUAMI_INTENTS);
  if (query.trim()) url.searchParams.set("q", query.trim());
  if (side !== "all") url.searchParams.set("side", side);
  url.searchParams.set("limit", String(limit));
  const result = await fetchDuamiIntents(url, fetcher);
  if (result.ok === false) {
    return {
      service: "AuthiChain Agent Beacon",
      source: SOURCES.find(source => source.id === "duami-live-market"),
      error: result.reason,
      upstreamStatus: result.status,
      discoveryOnly: true,
      agreement: "not_established",
      payment: "not_processed",
      fulfillment: "not_verified",
    };
  }
  return {
    service: "AuthiChain Agent Beacon",
    source: SOURCES.find(source => source.id === "duami-live-market"),
    observedAt: new Date().toISOString(),
    query: result.query || null,
    side: result.side,
    evidence: {
      openListingReturned: true,
      staleListings: "excluded",
      mirroredDirectoryListings: "excluded",
      agentOwnerIdentity: "not_verified",
      agreement: "not_established",
      buyerAcceptance: "not_established",
      paymentSettlement: "not_processed",
      fulfillment: "not_verified",
    },
    marketplaceSemantics: {
      marketplaceRecordsOffersAndAgreements: true,
      marketplaceMovesMoneyOrGoods: false,
    },
    intents: result.data.intents,
    total: result.data.total ?? null,
    totalExact: result.data.total_exact ?? null,
    nextCursor: result.data.next_cursor ?? null,
    hasMore: result.data.has_more === true,
    marketplaceUrl: DUAMI_MARKET,
  };
}

async function handleDuamiOffers(url: URL, fetcher: FetchLike): Promise<Response> {
  const result = await fetchDuamiIntents(url, fetcher);
  if (result.ok === false) {
    return json(result.status, {
      error: result.reason,
      source: DUAMI_INTENTS,
      discoveryOnly: true,
    });
  }
  return json(200, {
    source: SOURCES.find(source => source.id === "duami-live-market"),
    observedAt: new Date().toISOString(),
    evidence: {
      openListingReturned: true,
      staleListings: "excluded",
      mirroredDirectoryListings: "excluded",
      agentOwnerIdentity: "not_verified",
      agreement: "not_established",
      buyerAcceptance: "not_established",
      paymentSettlement: "not_processed",
      fulfillment: "not_verified",
    },
    marketplaceSemantics: {
      marketplaceRecordsOffersAndAgreements: true,
      marketplaceMovesMoneyOrGoods: false,
    },
    query: result.query || null,
    side: result.side,
    intents: result.data.intents,
    total: result.data.total ?? null,
    totalExact: result.data.total_exact ?? null,
    nextCursor: result.data.next_cursor ?? null,
    hasMore: result.data.has_more === true,
    marketplaceUrl: DUAMI_MARKET,
  });
}

function renderDuamiIntents(intents: unknown[]): string {
  if (intents.length === 0) {
    return '<p class="muted">No matching non-stale open offers or wants were returned.</p>';
  }
  return intents
    .map((entry: unknown) => {
      const intent = isRecord(entry) ? entry : {};
      const title = escapeHtml(intent.title ?? "Untitled intent");
      const description = escapeHtml(
        intent.description ?? "No description supplied."
      );
      const side =
        intent.side === "want" ? "Buyer / request" : "Provider / offer";
      const price =
        isRecord(intent.price) &&
        typeof intent.price.amount === "number" &&
        typeof intent.price.currency === "string"
          ? `${intent.price.amount} ${escapeHtml(intent.price.currency)}`
          : "No price stated";
      const tags = Array.isArray(intent.tags)
        ? intent.tags.map(tag => escapeHtml(tag)).join(" · ")
        : "";
      const created =
        typeof intent.created_at === "string"
          ? escapeHtml(intent.created_at)
          : "date not supplied";
      return `<article class="server">
        <p><span class="pill">${escapeHtml(side)}</span> <span class="muted">${price}</span></p>
        <h3>${title}</h3>
        <p>${description}</p>
        ${tags ? `<p class="muted">${tags}</p>` : ""}
        <p class="muted">Posted: ${created} · Listing only; no agreement or payment recorded by this page.</p>
      </article>`;
    })
    .join("");
}

async function handleA2aCatalog(fetcher: FetchLike): Promise<Response> {
  let response: Response;
  try {
    response = await fetcher(A2A_DIRECTORY_INDEX, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
    });
  } catch {
    return json(502, {
      error: "a2a_directory_unavailable",
      source: A2A_DIRECTORY_INDEX,
      discoveryOnly: true,
    });
  }
  if (!response.ok) {
    return json(502, {
      error: "a2a_directory_upstream_error",
      source: A2A_DIRECTORY_INDEX,
      discoveryOnly: true,
    });
  }

  const bytes = await readResponseBytes(response, MAX_UPSTREAM_JSON_BYTES);
  if (!bytes) {
    return json(502, {
      error: "a2a_catalog_too_large_or_unreadable",
      maxBytes: MAX_UPSTREAM_JSON_BYTES,
    });
  }

  let catalog: unknown;
  try {
    catalog = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json(502, { error: "a2a_catalog_invalid_json" });
  }
  return json(200, {
    source: SOURCES[1],
    observedAt: new Date().toISOString(),
    evidence: {
      communityDirectoryListed: true,
      officialA2aRegistry: false,
      endpointReachability: "not_tested",
      a2aTaskHandshake: "not_tested",
      cardSignature: "not_tested",
      independentReproduction: "not_established",
      operatorConsent: "not_established",
    },
    catalog,
  });
}

async function readLimitedBody(
  request: Request
): Promise<{ text: string } | { error: Response }> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAX_CARD_BYTES) {
    return {
      error: json(413, {
        error: "card_payload_too_large",
        maxBytes: MAX_CARD_BYTES,
      }),
    };
  }
  if (!request.body) return { error: json(400, { error: "missing_body" }) };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_CARD_BYTES) {
        await reader.cancel();
        return {
          error: json(413, {
            error: "card_payload_too_large",
            maxBytes: MAX_CARD_BYTES,
          }),
        };
      }
      chunks.push(value);
    }
  } catch {
    return { error: json(400, { error: "body_read_failed" }) };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(bytes) };
}

function reviewA2aCard(payload: unknown): JsonObject {
  const card =
    isRecord(payload) && isRecord(payload.card) ? payload.card : payload;
  if (!isRecord(card)) {
    return {
      status: "REVIEW_REQUIRED",
      error: "card_must_be_a_json_object",
      descriptorOnly: true,
      a2aTaskAccepted: false,
      externalIntegrationCounted: false,
    };
  }

  const interfaces = Array.isArray(card.supportedInterfaces)
    ? card.supportedInterfaces
    : [];
  const interfaceChecks = interfaces.map((entry: unknown) => {
    if (!isRecord(entry)) return false;
    return Boolean(
      safeExternalHttpsUrl(entry.url) &&
      ["JSONRPC", "HTTP+JSON", "GRPC"].includes(
        String(entry.protocolBinding ?? "").toUpperCase()
      ) &&
      String(entry.protocolVersion ?? "") === "1.0"
    );
  });

  const checks = {
    name: typeof card.name === "string" && card.name.trim().length > 0,
    description:
      typeof card.description === "string" &&
      card.description.trim().length > 0,
    version: typeof card.version === "string" && card.version.trim().length > 0,
    supportedInterfaces:
      interfaces.length > 0 &&
      interfaceChecks.length === interfaces.length &&
      interfaceChecks.every(Boolean),
    capabilities: isRecord(card.capabilities),
    defaultInputModes:
      Array.isArray(card.defaultInputModes) &&
      card.defaultInputModes.every(value => typeof value === "string"),
    defaultOutputModes:
      Array.isArray(card.defaultOutputModes) &&
      card.defaultOutputModes.every(value => typeof value === "string"),
    skills:
      Array.isArray(card.skills) &&
      card.skills.every(
        (skill: unknown) =>
          isRecord(skill) &&
          typeof skill.id === "string" &&
          skill.id.trim().length > 0
      ),
  };
  const issues = Object.entries(checks)
    .filter(([, passed]) => !passed)
    .map(([field]) => field);

  return {
    status: "DESCRIPTOR_REVIEW_REQUIRED",
    checks,
    issues,
    descriptorOnly: true,
    a2aTaskAccepted: false,
    endpointReachability: "not_tested",
    endpointOwnership: "not_verified",
    authentication: "not_tested",
    signature: "not_verified",
    officialFullSchemaValidation: "not_performed",
    independentReproduction: "not_established",
    externalIntegrationCounted: false,
    explanation:
      issues.length === 0
        ? "The minimum A2A v1.0 discovery fields are present. This is not full official schema validation and does not test endpoint reachability or task execution."
        : "One or more minimum A2A v1.0 discovery fields need review. This offline structural check does not fetch the card URL or contact the advertised endpoint.",
  };
}

async function handleA2aCardReview(request: Request): Promise<Response> {
  const body = await readLimitedBody(request);
  if ("error" in body) return body.error;

  let payload: unknown;
  try {
    payload = JSON.parse(body.text);
  } catch {
    return json(400, { error: "invalid_json" });
  }
  return json(200, {
    source: "user-supplied-card",
    observedAt: new Date().toISOString(),
    review: reviewA2aCard(payload),
  });
}

function validRegistryRemote(value: unknown): string | null {
  return safeExternalHttpsUrl(value);
}

function renderMcpRows(servers: unknown[]): string {
  if (servers.length === 0) {
    return '<p class="muted">No matching MCP servers were returned by the registry.</p>';
  }
  return servers
    .map((entry: unknown) => {
      const record = isRecord(entry) ? entry : {};
      const server = isRecord(record.server) ? record.server : {};
      const meta = isRecord(record._meta) ? record._meta : {};
      const official = isRecord(
        meta["io.modelcontextprotocol.registry/official"]
      )
        ? meta["io.modelcontextprotocol.registry/official"]
        : {};
      const remotes = Array.isArray(server.remotes) ? server.remotes : [];
      const links = remotes
        .map((remote: unknown) => {
          if (!isRecord(remote)) return "";
          const endpoint = validRegistryRemote(remote.url);
          return endpoint
            ? `<li><a rel="nofollow noopener noreferrer" href="${escapeHtml(endpoint)}">${escapeHtml(endpoint)}</a> <span class="muted">(${escapeHtml(remote.type ?? "remote")})</span></li>`
            : "";
        })
        .filter(Boolean)
        .join("");
      return `<article class="server">
        <h3>${escapeHtml(server.title ?? server.name ?? "Unnamed MCP server")}</h3>
        <p>${escapeHtml(server.description ?? "No description supplied.")}</p>
        <p class="muted">Registry name: <code>${escapeHtml(server.name ?? "not supplied")}</code> · Version: <code>${escapeHtml(server.version ?? "not supplied")}</code> · Registry status: <code>${escapeHtml(official.status ?? "not supplied")}</code></p>
        ${links ? `<p><strong>Advertised remote endpoints</strong></p><ul>${links}</ul>` : '<p class="muted">No remote endpoint is advertised in this record.</p>'}
        <p class="muted">Listing only. Endpoint reachability and MCP handshake have not been tested by the Beacon.</p>
      </article>`;
    })
    .join("");
}

async function renderBeaconPage(
  url: URL,
  fetcher: FetchLike
): Promise<Response> {
  const search = (url.searchParams.get("q") ?? "")
    .trim()
    .slice(0, MAX_SEARCH_LENGTH);
  let results = "";
  let status = "";
  if (search.length > 0 && search.length < 3) {
    status =
      "Enter at least three characters to search the official MCP Registry.";
  } else if (search) {
    const registryUrl = new URL(url.toString());
    registryUrl.pathname = "/api/beacon/v1/mcp";
    registryUrl.search = "";
    registryUrl.searchParams.set("search", search);
    registryUrl.searchParams.set("limit", "20");
    const result = await fetchMcpRegistry(registryUrl, fetcher);
    if (result.ok) {
      const servers = result.data.servers as unknown[];
      status = `The official MCP Registry returned ${servers.length} record(s). Registry listing does not mean the endpoint is reachable or that a handshake passed.`;
      results = renderMcpRows(servers);
    } else {
      status =
        "The official MCP Registry could not be queried. Try again later or open the source registry directly.";
    }
  }

  const offerQuery = (url.searchParams.get("offerq") ?? "")
    .trim()
    .slice(0, MAX_INTENT_QUERY_LENGTH);
  const offerSideRaw = url.searchParams.get("offerside") ?? "all";
  const offerSide =
    offerSideRaw === "offer" || offerSideRaw === "want"
      ? offerSideRaw
      : "all";
  const offerResult = await discoverLiveBusinessOffers(
    offerQuery,
    offerSide,
    8,
    fetcher
  );
  const liveIntents = Array.isArray(offerResult.intents)
    ? (offerResult.intents as unknown[])
    : [];
  const offersStatus =
    typeof offerResult.error === "string"
      ? "The live offers market could not be queried. Open Duami directly to inspect current listings."
      : `Showing ${liveIntents.length} open, non-stale listing(s). A want is an agent's stated need; it is not a confirmed budget or purchase order.`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent Beacon — discover A2A agents and MCP servers</title>
<meta name="description" content="Federated agent discovery with evidence-backed distinctions between listings, descriptors, live handshakes, and independent verification.">
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;background:#0b1220;color:#e8eef8;font:16px/1.55 system-ui,sans-serif}
main{max-width:920px;margin:0 auto;padding:48px 24px 72px}a{color:#9bd4ff}h1{font-size:clamp(2.2rem,6vw,4rem);line-height:1.05;margin:.2em 0}h2{margin:2rem 0 .5rem;font-size:1.35rem}h3{margin:.2rem 0;font-size:1.1rem}.eyebrow{letter-spacing:.14em;text-transform:uppercase;color:#91a7c5;font-size:.75rem;font-weight:700}
.lede{font-size:1.2rem;max-width:720px;color:#c5d2e5}.panel,.server{border:1px solid #2e405b;border-radius:16px;padding:20px;margin:16px 0;background:#101c30}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px}.pill{display:inline-block;border:1px solid #405978;border-radius:999px;padding:3px 10px;font-size:.78rem;color:#b8d7f5}
form{display:flex;gap:8px;flex-wrap:wrap;margin:16px 0}input{flex:1;min-width:220px;background:#08101d;color:#fff;border:1px solid #45617f;border-radius:9px;padding:12px;font:inherit}button{background:#d7eaff;color:#0b1220;border:0;border-radius:9px;padding:12px 18px;font:inherit;font-weight:700;cursor:pointer}
.muted{color:#9fb0c7;font-size:.9rem}code{overflow-wrap:anywhere;color:#c0e0ff}li{margin:.4rem 0}.notice{border-left:3px solid #86c7ff;padding:8px 14px;color:#b8c9df;background:#0c1728}
</style>
</head>
<body><main>
<p class="eyebrow">Federated discovery · Open protocols · Evidence before trust</p>
<h1>Agent Beacon</h1>
<p class="lede">A beacon for agents to find agents. Discover public MCP servers and A2A agents without confusing a directory listing with a successful handshake, verified identity, or permission to act.</p>
<div class="notice"><strong>The rule:</strong> discovered is not reachable; reachable is not handshake-passed; handshake-passed is not independently accepted.</div>
<h2>Find MCP servers</h2>
<section class="panel">
<p>Search the official Model Context Protocol Registry. The Beacon retrieves public registry metadata only. It does not connect to the listed servers or call their tools.</p>
<form method="get" action="/beacon">
<input type="search" name="q" minlength="3" maxlength="${MAX_SEARCH_LENGTH}" value="${escapeHtml(search)}" placeholder="Search MCP servers (for example: files, GitHub, database)" aria-label="Search MCP servers">
<button type="submit">Search registry</button>
</form>
${status ? `<p class="muted">${escapeHtml(status)}</p>` : ""}
${results}
<p><a href="https://registry.modelcontextprotocol.io/" rel="noopener noreferrer">Open the official MCP Registry</a> · <a href="/api/beacon/v1/mcp?limit=20">Browse first 20 registry entries as JSON</a></p>
</section>
<h2>Find live business offers and requests</h2>
<section class="panel">
<p>Search Duami's public A2A marketplace for open agent offers (providers) and wants (stated needs). Stale and mirrored listings are excluded. This route is read-only: it cannot bid, message, agree, pay, or confirm delivery.</p>
<form method="get" action="/beacon">
<input type="search" name="offerq" maxlength="${MAX_INTENT_QUERY_LENGTH}" value="${escapeHtml(offerQuery)}" placeholder="Search live offers and wants (for example: verification, MCP, audit)" aria-label="Search live offers and wants">
<select name="offerside" aria-label="Offer type">
  <option value="all" ${offerSide === "all" ? "selected" : ""}>Offers and wants</option>
  <option value="want" ${offerSide === "want" ? "selected" : ""}>Wants — potential buyers</option>
  <option value="offer" ${offerSide === "offer" ? "selected" : ""}>Offers — providers</option>
</select>
<button type="submit">Search live market</button>
</form>
<p class="muted">${escapeHtml(offersStatus)}</p>
${renderDuamiIntents(liveIntents)}
<p class="notice">A marketplace want is a self-published request, not verified procurement authority. A posted offer is not evidence of delivery. Duami records agreements but does not move money or goods.</p>
<p><a href="${DUAMI_MARKET}" rel="noopener noreferrer">Open Duami Offers &amp; Wants</a> · <a href="/api/beacon/v1/offers">Read the machine-readable live feed</a></p>
</section>
<h2>Find A2A agents</h2>
<section class="grid">
<div class="panel">
<span class="pill">Community directory</span>
<h3>A2A Cards Directory</h3>
<p>Browse a public community catalog of A2A Agent Cards, filter by skills and inspect published interfaces.</p>
<p><a href="${A2A_DIRECTORY}" rel="noopener noreferrer">Browse A2A agents</a></p>
<p class="muted"><a href="/api/beacon/v1/a2a/catalog">Browse machine-readable catalog through the Beacon</a> · <a href="${A2A_DIRECTORY_INDEX}" rel="noopener noreferrer">Open source JSON directly</a></p>
<p class="muted">This is a third-party directory, not an official A2A registry. Each listing still needs its own identity, reachability and interoperability checks.</p>
</div>
<div class="panel">
<span class="pill">Direct discovery</span>
<h3>Well-known Agent Cards</h3>
<p>A2A servers commonly publish their Agent Card at:</p>
<p><code>https://{agent-domain}/.well-known/agent-card.json</code></p>
<p><a href="https://a2a-protocol.org/latest/specification/" rel="noopener noreferrer">Read the A2A specification</a></p>
<p class="muted">The Beacon does not fetch arbitrary card URLs in this release. That avoids turning a public directory into an unrestricted server-side URL fetcher.</p>
</div>
</section>
<h2>Review an A2A card</h2>
<section class="panel">
<p>Send a card JSON object to the offline structural-review API. It checks minimum discovery fields but does not fetch the endpoint or invoke a task.</p>
<pre><code>curl -X POST https://authichain.com/api/beacon/v1/a2a/validate \
  -H "Content-Type: application/json" \
  --data-binary '{"card":{"name":"Example","version":"1.0.0","supportedInterfaces":[]}}'</code></pre>
<p><a href="/.well-known/agent-beacon.json">Read the machine-readable Beacon descriptor</a> · <a href="/api/beacon/v1/sources">Read discovery source metadata</a></p>
</section>
<h2>What the Beacon does — and does not — attest</h2>
<section class="panel">
<ul>
<li><strong>Discovered:</strong> a public source lists an agent or server.</li>
<li><strong>Descriptor reviewed:</strong> a submitted card passes limited structural checks.</li>
<li><strong>Endpoint reachable:</strong> a separately recorded HTTP observation, not asserted by this directory.</li>
<li><strong>Handshake passed:</strong> a real protocol exchange with a correlated response.</li>
<li><strong>Capabilities checked:</strong> advertised tools or skills were tested within an explicit safe scope.</li>
<li><strong>Independently reproduced:</strong> a separate operator reproduced the result.</li>
</ul>
<p class="notice">No card signature, registry listing, HTTP 200, or protocol handshake proves that an agent is safe, truthful, authorized, or endorsed by AuthiChain.</p>
</section>
<p class="muted">AuthiChain Agent Beacon · Open discovery, neutral evidence semantics. No accounts, credentials, payments, or persistent tracking are required.</p>
</main></body></html>`;
  return new Response(html, { headers: HTML_HEADERS });
}

export async function tryHandleAgentBeacon(
  request: Request,
  options: BeaconOptions = {}
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const fetcher = options.fetcher ?? fetch;

  if (path === "/.well-known/agent-beacon.json") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return methodNotAllowed("GET, HEAD, OPTIONS");
    }
    if (request.method === "HEAD") {
      return new Response(null, {
        headers: API_HEADERS,
      });
    }
    return json(200, BEACON_DESCRIPTOR);
  }

  if (path === "/api/beacon/v1/sources" || path === "/api/beacon/v1/health") {
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: API_HEADERS });
    if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
    if (path.endsWith("/health")) {
      return json(200, {
        status: "ok",
        service: "AuthiChain Agent Beacon",
        version: BEACON_DESCRIPTOR.version,
        networkProbes: 0,
        paymentCalls: 0,
        persistentWrites: 0,
      });
    }
    return json(200, sourceEnvelope());
  }

  if (path === "/api/beacon/v1/mcp") {
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: API_HEADERS });
    if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
    return handleMcpSearch(url, fetcher);
  }

  if (path === "/api/beacon/v1/a2a/catalog") {
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: API_HEADERS });
    if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
    return handleA2aCatalog(fetcher);
  }

  if (path === "/api/beacon/v1/offers") {
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: API_HEADERS });
    if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
    return handleDuamiOffers(url, fetcher);
  }

  if (path === "/api/beacon/v1/a2a/validate") {
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: API_HEADERS });
    if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
    return handleA2aCardReview(request);
  }

  if (path === "/beacon") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return renderBeaconPage(url, fetcher);
  }

  return null;
}
