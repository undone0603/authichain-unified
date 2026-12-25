import { withMcpOrigin } from "./mcp-origin";
import {
  discoverLiveBusinessOffers,
  discoverMcpServers,
} from "./agent-beacon-routes";
/**
 * /mcp/free — free-only sibling of /mcp for the xAI marketplace plugin
 * (AE Decision Advisor ruling B, Oct 23 2026).
 *
 * Same JSON-RPC / streamable-HTTP handling as /mcp, but tools/list and
 * tools/call expose only the free tools. The legacy x402 `verify` tool, the
 * pricing discovery tool, and query_provenance (whose output carries rail
 * details) are not listed and are refused here. No server info or tool
 * description on this endpoint carries commercial text.
 *
 * /mcp is untouched: free tools/call requests are delegated to the existing
 * tryHandleMcp handler, so tool behavior is identical.
 */
import {
  LATEST_PROTOCOL_VERSION,
  SERVER_VERSION,
  TOOLS,
  negotiateProtocolVersion,
  tryHandleMcp,
} from "./mcp-routes";

export const MCP_FREE_PATH = "/mcp/free";

/** Tools exposed on /mcp/free. Everything else is refused. */
export const FREE_TOOL_NAMES = [
  "verify_record",
  "dpp_readiness_check",
  "scan_living_qr",
  "verify_attestation",
  "discover_agents",
  "discover_live_intents",
] as const;

const FREE_DESCRIPTIONS: Partial<
  Record<(typeof FREE_TOOL_NAMES)[number], string>
> = {
  scan_living_qr:
    "Free. Scan a stored Living QR. GET https://authichain.com/qron/r/{object_id} returns AuthiChain Verification Decision v1. This host verifies the signature. A missing id is presentation_not_found. It does not inspect a physical product.",
};

const BEACON_TOOL = {
  name: "discover_agents",
  description:
    "Free, read-only federated agent discovery. Searches the official MCP Registry and returns the published A2A community directory/catalog locations. Registry and directory listings are discovery evidence only: this tool does not contact listed agents, perform MCP handshakes, invoke A2A tasks, verify identity, or certify capabilities.",
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Optional MCP Registry search string; use at least three characters when supplied.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 20,
        description: "Maximum registry results to return; defaults to 10.",
      },
    },
  },
};

const LIVE_INTENTS_TOOL = {
  name: "discover_live_intents",
  description:
    "Free, read-only discovery of open and currently active agent-side offers and requests. Uses the public Duami marketplace feed and excludes stale and mirrored listings. Results are self-published statements, not verified purchase orders, agreements, or completed work. This tool cannot bid, message, register, or transact.",
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Optional search text (minimum three characters when supplied).",
      },
      side: {
        type: "string",
        enum: ["all", "want", "offer"],
        description:
          "Use want to find agent-side needs, offer to find providers, or all for both.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 20,
        description: "Maximum listings to return; defaults to 10.",
      },
    },
  },
};

export const FREE_TOOLS = [
  ...TOOLS.filter(t =>
    (FREE_TOOL_NAMES as readonly string[]).includes(t.name)
  ).map(t => {
    const d = FREE_DESCRIPTIONS[t.name as (typeof FREE_TOOL_NAMES)[number]];
    return d ? { ...t, description: d } : t;
  }),
  BEACON_TOOL,
  LIVE_INTENTS_TOOL,
];

const FREE_SERVER_INFO = { name: "authichain-free", version: SERVER_VERSION };
const FREE_INSTRUCTIONS =
  "Free AuthiChain tools. verify_record checks an Ed25519 signed provenance " +
  "record. scan_living_qr reads a stored Living QR as AuthiChain " +
  "Verification Decision v1. dpp_readiness_check scores EU Digital Product " +
  "Passport readiness. discover_agents searches public MCP Registry metadata " +
  "and returns the A2A community catalog location without contacting listed " +
  "agents. discover_live_intents reads open active agent offers and requests, " +
  "without bidding, messaging, registering or transacting. None of these " +
  "inspects a physical product, and none is legal advice.";

export function isMcpFreePath(pathname: string): boolean {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return p === MCP_FREE_PATH;
}

const BASE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Access-Control-Allow-Origin": "*",
  "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, "Content-Type": "application/json" },
  });
}

function rpcResult(id: unknown, result: unknown): Response {
  return json(200, { jsonrpc: "2.0", id, result });
}

function rpcError(id: unknown, message: string, code = -32601): Response {
  return json(200, { jsonrpc: "2.0", id, error: { code, message } });
}

async function handleFreeRpc(
  request: Request,
  env: Parameters<typeof tryHandleMcp>[1]
): Promise<Response> {
  let body: {
    jsonrpc?: string;
    id?: unknown;
    method?: string;
    params?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return rpcError(null, "invalid JSON", -32700);
  }
  const method = body.method ?? "";
  const id = body.id;

  const isNotification =
    !Object.prototype.hasOwnProperty.call(body, "id") ||
    method.startsWith("notifications/");
  if (isNotification) {
    return new Response(null, { status: 202, headers: BASE_HEADERS });
  }
  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: negotiateProtocolVersion(body.params),
      capabilities: { tools: { listChanged: false } },
      serverInfo: FREE_SERVER_INFO,
      instructions: FREE_INSTRUCTIONS,
    });
  }
  if (method === "ping") return rpcResult(id, {});
  if (method === "tools/list") return rpcResult(id, { tools: FREE_TOOLS });
  if (method === "tools/call") {
    const name = String(
      (body.params as { name?: unknown } | undefined)?.name ?? ""
    );
    if (!(FREE_TOOL_NAMES as readonly string[]).includes(name)) {
      return rpcError(
        id,
        `Tool not available on ${MCP_FREE_PATH}: ${name}. Available: ${FREE_TOOL_NAMES.join(", ")}.`,
        -32602
      );
    }
    if (name === "discover_agents") {
      const args =
        (body.params as { arguments?: Record<string, unknown> } | undefined)
          ?.arguments ?? {};
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const limit = typeof args.limit === "number" ? args.limit : 10;
      const discovery =
        Number.isInteger(limit) && limit >= 1 && limit <= 20
          ? await discoverMcpServers(query, limit)
          : {
              service: "AuthiChain Agent Beacon",
              error: "limit_must_be_between_1_and_20",
              discoveryOnly: true,
            };
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(discovery, null, 2) }],
        structuredContent: discovery,
        ...(typeof discovery.error === "string" ? { isError: true } : {}),
      });
    }
    if (name === "discover_live_intents") {
      const args =
        (body.params as { arguments?: Record<string, unknown> } | undefined)
          ?.arguments ?? {};
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const rawSide = typeof args.side === "string" ? args.side : "all";
      const side = rawSide === "offer" || rawSide === "want" ? rawSide : "all";
      const limit = typeof args.limit === "number" ? args.limit : 10;
      const discovery =
        Number.isInteger(limit) &&
        limit >= 1 &&
        limit <= 20 &&
        (rawSide === "all" || rawSide === "offer" || rawSide === "want")
          ? await discoverLiveBusinessOffers(query, side, limit)
          : {
              service: "AuthiChain Agent Beacon",
              error: "invalid_discovery_arguments",
              discoveryOnly: true,
            };
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(discovery, null, 2) }],
        structuredContent: discovery,
        ...(typeof discovery.error === "string" ? { isError: true } : {}),
      });
    }
    // Delegate to the unchanged /mcp handler for identical tool behavior.
    const url = new URL(request.url);
    url.pathname = "/mcp";
    const delegated = new Request(url.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(body),
    });
    return (
      (await tryHandleMcp(delegated, env)) ??
      rpcError(id, "internal error", -32603)
    );
  }
  return rpcError(id, `Method not found: ${method}`);
}

async function tryHandleMcpFreeUnchecked(
  request: Request,
  env: Parameters<typeof tryHandleMcp>[1] = {}
): Promise<Response | null> {
  if (!isMcpFreePath(new URL(request.url).pathname)) return null;
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
        "Access-Control-Allow-Headers":
          "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
        "Access-Control-Expose-Headers": "MCP-Protocol-Version, Mcp-Session-Id",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  if (request.method === "HEAD") {
    return new Response(null, {
      status: 204,
      headers: {
        "Cache-Control": "private, no-store",
        "CDN-Cache-Control": "no-store",
      },
    });
  }
  if (request.method === "GET") {
    const accept = request.headers.get("Accept") ?? "";
    if (accept.includes("text/event-stream")) {
      return json(405, {
        error: "sse_stream_not_supported",
        note: "This endpoint answers each POST directly and opens no server-initiated stream. POST JSON-RPC to the same URL.",
      });
    }
    return json(200, {
      protocol: "mcp",
      transport: "streamable-http",
      endpoint: `https://authichain.com${MCP_FREE_PATH}`,
      serverInfo: FREE_SERVER_INFO,
      tools: FREE_TOOLS.map(t => t.name),
    });
  }
  if (request.method === "POST") return handleFreeRpc(request, env);
  return json(405, { error: "method not allowed" });
}

export async function tryHandleMcpFree(
  request: Request,
  env: Parameters<typeof tryHandleMcp>[1] = {}
): Promise<Response | null> {
  if (!isMcpFreePath(new URL(request.url).pathname))
    return tryHandleMcpFreeUnchecked(request, env);
  return withMcpOrigin(request, () => tryHandleMcpFreeUnchecked(request, env));
}
