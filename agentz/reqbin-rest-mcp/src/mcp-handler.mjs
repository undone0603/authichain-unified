import { executeA2AProbe, executeA2ASendMessage } from "./a2a-client.mjs";
import {
  executeHttpRequest,
  executeMcpProbe,
  executeBatchHealthCheck,
} from "./rest-client.mjs";

export const SERVER_INFO = {
  name: "reqbin-rest",
  version: "1.1.0",
};

export const TOOLS = [
  {
    name: "http_request",
    description:
      "Execute a REST/HTTP request (GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS) with headers, query params, JSON/raw body, and timeout controls. Blocks private/loopback IPs unless allowlisted.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        method: {
          type: "string",
          enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
          default: "GET",
        },
        url: { type: "string", description: "Target HTTPS URL" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        query: { type: "object", additionalProperties: { type: "string" } },
        body: { type: "string", description: "Raw request body string" },
        json: { description: "JSON payload (sets Content-Type: application/json)" },
        timeoutMs: { type: "number", default: 15000, minimum: 500, maximum: 30000 },
        followRedirects: { type: "boolean", default: true },
      },
      required: ["url"],
    },
  },
  {
    name: "mcp_probe",
    description:
      "Probe a remote MCP Streamable-HTTP/JSON-RPC 2.0 endpoint (GET discovery, initialize, tools/list, and optional tools/call). tools/call invokes a remote tool and may cause remote side effects.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "MCP endpoint URL (e.g. https://signal.authichain.com/mcp)" },
        mode: {
          type: "string",
          enum: ["full", "discovery", "initialize", "tools/list", "tools/call"],
          default: "full",
        },
        toolName: { type: "string", description: "Optional tool name for tools/call" },
        toolArgs: { type: "object", description: "Optional arguments for tools/call" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        timeoutMs: { type: "number", default: 15000 },
      },
      required: ["url"],
    },
  },
  {
    name: "a2a_probe",
    description:
      "Read and validate a public A2A Agent Card from an exact host in A2A_ALLOWED_HOSTS. Discovery only: requires HTTPS, rejects redirects and cross-origin interfaces, and does not send an A2A task.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        agentBaseUrl: { type: "string", description: "HTTPS origin only, e.g. https://yariinfotech.com" },
        timeoutMs: { type: "number", default: 10000 },
      },
      required: ["agentBaseUrl"],
      additionalProperties: false,
    },
  },
  {
    name: "a2a_send_message",
    description:
      "Send exactly one outbound A2A 1.0 JSON-RPC SendMessage to an exact allowlisted HTTPS origin. Fetches the Agent Card first, requires an advertised skill plus exact A2A_SKILL_ALLOWLIST permission, and requires explicit confirmation fields. This creates remote conversation/task state.",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    inputSchema: {
      type: "object",
      properties: {
        agentBaseUrl: { type: "string", description: "HTTPS origin only, e.g. https://yariinfotech.com" },
        skillId: { type: "string", description: "Exact skill id currently advertised by the Agent Card" },
        text: { type: "string", minLength: 1, maxLength: 4000, description: "The exact message to send; must be reviewed by the owner" },
        confirmExternalSend: { type: "boolean", const: true, description: "Must be true to authorize this one message" },
        confirmation: { type: "string", const: "SEND_ONE_A2A_MESSAGE", description: "Exact confirmation token after reviewing recipient and message" },
        timeoutMs: { type: "number", default: 10000 },
      },
      required: ["agentBaseUrl", "skillId", "text", "confirmExternalSend", "confirmation"],
      additionalProperties: false,
    },
  },
  {
    name: "batch_health_check",
    description:
      "Run parallel HTTP health checks across up to 10 endpoints and return status codes and latencies.",
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: "object",
      properties: {
        urls: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10 },
        method: { type: "string", enum: ["GET", "HEAD"], default: "GET" },
        timeoutMs: { type: "number", default: 10000 },
      },
      required: ["urls"],
    },
  },
];

function getExposedTools(env = {}) {
  if (env.MCP_ISOLATED_READ_ONLY !== "true") return TOOLS;
  const tool = TOOLS.find((item) => item.name === "mcp_probe");
  if (!tool) return [];
  return [{
    ...tool,
    annotations: { ...tool.annotations, readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        mode: {
          ...tool.inputSchema.properties.mode,
          enum: ["discovery", "initialize", "tools/list"],
          default: "tools/list",
        },
      },
    },
  }];
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

export function isAuthorized(request, env = {}) {
  const expected = env.REQBIN_BEARER_TOKEN;
  if (!expected) return true;
  const auth = request.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  return timingSafeEqual(auth.slice(7), expected);
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, MCP-Protocol-Version",
    },
  });
}

export async function dispatchToolCall(name, args, env = {}, fetchImpl = globalThis.fetch) {
  if (env.MCP_ISOLATED_READ_ONLY === "true") {
    if (name !== "mcp_probe") throw new Error("This isolated preview only permits read-only MCP discovery");
    if (typeof env.MCP_PROBE_TARGET_URL !== "string" || args.url !== env.MCP_PROBE_TARGET_URL) {
      throw new Error("This isolated preview is pinned to its configured MCP target URL");
    }
    const mode = args && args.mode ? args.mode : "full";
    if (!["discovery", "initialize", "tools/list"].includes(mode)) {
      throw new Error("This isolated preview blocks MCP tools/call and full probe mode");
    }
  }
  if (name === "http_request") {
    return executeHttpRequest(args, env, fetchImpl);
  }
  if (name === "mcp_probe") {
    return executeMcpProbe(args, env, fetchImpl);
  }
  if (name === "a2a_probe") {
    return executeA2AProbe(args, env, fetchImpl);
  }
  if (name === "a2a_send_message") {
    return executeA2ASendMessage(args, env, fetchImpl);
  }
  if (name === "batch_health_check") {
    return executeBatchHealthCheck(args, env, fetchImpl);
  }
  throw new Error(`Unknown tool: ${name}`);
}

export async function handleMcpRequest(request, env = {}, fetchImpl = globalThis.fetch) {
  if (request.method === "OPTIONS") {
    return jsonResponse({}, 204);
  }

  if (!isAuthorized(request, env)) {
    return jsonResponse({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized" } }, 401);
  }

  if (request.method === "GET") {
    return jsonResponse({
      protocol: "mcp",
      jsonrpc: "2.0",
      serverInfo: SERVER_INFO,
      tools: getExposedTools(env).map((t) => t.name),
    });
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  const { id = null, method, params = {} } = body || {};

  if (method === "notifications/initialized") {
    return new Response(null, { status: 202 });
  }

  if (method === "ping") {
    return jsonResponse({ jsonrpc: "2.0", id, result: {} });
  }

  if (method === "initialize") {
    return jsonResponse({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params.protocolVersion || "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      },
    });
  }

  if (method === "tools/list") {
    return jsonResponse({ jsonrpc: "2.0", id, result: { tools: getExposedTools(env) } });
  }

  if (method === "tools/call") {
    try {
      const data = await dispatchToolCall(params.name, params.arguments || {}, env, fetchImpl);
      return jsonResponse({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        },
      });
    } catch (err) {
      return jsonResponse({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
        },
      });
    }
  }

  return jsonResponse({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } }, 404);
}
