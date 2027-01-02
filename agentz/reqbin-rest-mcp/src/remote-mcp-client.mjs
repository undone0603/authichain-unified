/**
 * Generic, read-only-by-default MCP Streamable HTTP client.
 *
 * Supports initialize, notifications/initialized, tools/list and tools/call.
 * Tool invocation requires the remote tool to advertise readOnlyHint=true and
 * destructiveHint=false. The caller must explicitly allowlist the HTTPS host
 * in REQBIN_ALLOWLIST. Redirects are never followed.
 */
import { validateTargetUrl, parseAllowlist } from "./rest-client.mjs";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const MAX_RESPONSE_BYTES = 1_048_576;
const DEFAULT_TIMEOUT_MS = 15_000;

export class RemoteMcpError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RemoteMcpError";
    this.code = code;
  }
}

function validateEndpoint(rawUrl, env = {}, allowedHosts = []) {
  let parsed;
  try {
    parsed = validateTargetUrl(rawUrl, env);
  } catch (error) {
    throw new RemoteMcpError("endpoint_blocked", error instanceof Error ? error.message : String(error));
  }
  if (parsed.protocol !== "https:") {
    throw new RemoteMcpError("endpoint_invalid", "Remote MCP endpoints must use HTTPS");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new RemoteMcpError("endpoint_invalid", "MCP endpoint must not contain credentials, query parameters, or a fragment");
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const allowlist = parseAllowlist(env);
  const trusted = new Set([...allowlist, ...allowedHosts.map(value => value.toLowerCase())]);
  if (!trusted.has(host)) {
    throw new RemoteMcpError("host_not_allowlisted", "Remote MCP host must be present in REQBIN_ALLOWLIST");
  }
  return parsed;
}

function parseSse(text, expectedId) {
  const messages = [];
  let data = [];
  for (const line of text.split(/\r?\n/)) {
    if (line === "") {
      if (data.length) {
        const raw = data.join("\n");
        try { messages.push(JSON.parse(raw)); } catch { /* ignore non-JSON SSE event */ }
      }
      data = [];
    } else if (line.startsWith("data:")) {
      data.push(line.slice(5).replace(/^ /, ""));
    }
  }
  if (data.length) {
    try { messages.push(JSON.parse(data.join("\n"))); } catch { /* ignore */ }
  }
  return messages.find(message => message && message.jsonrpc === "2.0" && message.id === expectedId) ?? messages.find(message => message && message.jsonrpc === "2.0") ?? null;
}

async function readRpcResponse(response, expectedId, method) {
  if (method === "notifications/initialized" && [200, 202, 204].includes(response.status)) {
    return null;
  }
  if (response.status < 200 || response.status >= 300) {
    throw new RemoteMcpError("http_error", `${method} returned HTTP ${response.status}`);
  }
  const raw = new Uint8Array(await response.arrayBuffer());
  if (raw.byteLength > MAX_RESPONSE_BYTES) {
    throw new RemoteMcpError("response_too_large", "MCP response exceeded the 1 MiB limit");
  }
  const text = new TextDecoder().decode(raw);
  const type = response.headers.get("content-type") || "";
  let message;
  if (type.includes("text/event-stream")) {
    message = parseSse(text, expectedId);
  } else {
    try { message = JSON.parse(text); } catch {
      throw new RemoteMcpError("response_invalid_json", "MCP response was neither JSON nor a valid JSON-RPC SSE event");
    }
  }
  if (!message || message.jsonrpc !== "2.0" || message.id !== expectedId) {
    throw new RemoteMcpError("rpc_response_mismatch", `${method} returned a mismatched JSON-RPC response id`);
  }
  if (message.error) {
    throw new RemoteMcpError("rpc_error", String(message.error.message || "Remote JSON-RPC error").slice(0, 500));
  }
  if (!Object.prototype.hasOwnProperty.call(message, "result")) {
    throw new RemoteMcpError("rpc_result_missing", `${method} response omitted result`);
  }
  return message.result;
}

export class RemoteMcpClient {
  constructor(endpoint, {
    env = {},
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    protocolVersion = MCP_PROTOCOL_VERSION,
    allowedHosts = [],
  } = {}) {
    this.url = validateEndpoint(endpoint, env, allowedHosts);
    this.fetchImpl = fetchImpl;
    this.timeoutMs = Math.min(Math.max(Number(timeoutMs) || DEFAULT_TIMEOUT_MS, 500), 30_000);
    this.protocolVersion = protocolVersion;
    this.sessionId = null;
    this.initialized = false;
    this.nextId = 1;
    this.tools = null;
  }

  async request(method, params = {}, { notification = false } = {}) {
    const id = notification ? undefined : this.nextId++;
    const payload = { jsonrpc: "2.0", method, params };
    if (!notification) payload.id = id;
    const headers = new Headers({
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    });
    if (this.initialized) headers.set("MCP-Protocol-Version", this.protocolVersion);
    if (this.sessionId) headers.set("Mcp-Session-Id", this.sessionId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(this.url.toString(), {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        throw new RemoteMcpError("redirect_blocked", "MCP endpoint returned a redirect; redirects are not followed");
      }
      const session = response.headers.get("mcp-session-id");
      if (session) this.sessionId = session;
      return await readRpcResponse(response, id, method);
    } catch (error) {
      if (error instanceof RemoteMcpError) throw error;
      throw new RemoteMcpError("transport_error", error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }

  async initialize(clientInfo = { name: "authichain-remote-mcp-client", version: "1.0.0" }) {
    const result = await this.request("initialize", {
      protocolVersion: this.protocolVersion,
      capabilities: {},
      clientInfo,
    });
    if (!result || typeof result.protocolVersion !== "string" || !result.protocolVersion || !result.serverInfo) {
      throw new RemoteMcpError("initialize_invalid", "Remote MCP initialize response omitted its negotiated protocol version or server identity");
    }
    this.protocolVersion = result.protocolVersion;
    this.initialized = true;
    await this.request("notifications/initialized", {}, { notification: true });
    return result;
  }

  async listTools() {
    if (!this.initialized) await this.initialize();
    const result = await this.request("tools/list", {});
    if (!result || !Array.isArray(result.tools)) {
      throw new RemoteMcpError("tools_list_invalid", "Remote tools/list response omitted tools array");
    }
    this.tools = result.tools;
    return result.tools;
  }

  async callTool(name, args = {}, { readOnlyOnly = true } = {}) {
    const tools = this.tools || await this.listTools();
    const tool = tools.find(candidate => candidate && candidate.name === name);
    if (!tool) throw new RemoteMcpError("tool_not_advertised", `Remote MCP tool "${name}" is not in tools/list`);
    if (readOnlyOnly && !(tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint === false)) {
      throw new RemoteMcpError("tool_not_read_only", `Remote MCP tool "${name}" is not explicitly annotated read-only and non-destructive`);
    }
    const result = await this.request("tools/call", { name, arguments: args });
    if (!result || result.isError === true) {
      throw new RemoteMcpError("tool_call_failed", `Remote MCP tool "${name}" returned isError`);
    }
    return result;
  }
}

export const AUTHICHAIN_MCP_URL = "https://authichain.com/mcp";
export const AUTHICHAIN_NEGOTIABLE_SERVICES = [
  "get_pricing",
  "verify",
  "query_provenance",
  "verify_attestation",
  "verify_record",
  "dpp_readiness_check",
  "scan_living_qr",
];

export const AUTHICHAIN_NEGOTIATE_TOOL = {
  name: "authichain_negotiate",
  description:
    "Call AuthiChain's live MCP negotiate tool for a free, non-binding quote only. " +
    "Does not accept terms, authorize payment, settle, execute a paid tool, or create a commitment.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      service: { type: "string", enum: AUTHICHAIN_NEGOTIABLE_SERVICES },
      max_budget_usd: { type: "number", minimum: 0, maximum: 1000000 },
    },
    required: ["service"],
  },
};

function quoteBody(result) {
  if (result.structuredContent && typeof result.structuredContent === "object") return result.structuredContent;
  const item = (result.content || []).find(entry => entry?.type === "text" && typeof entry.text === "string");
  if (item) {
    try { return JSON.parse(item.text); } catch { /* rejected below */ }
  }
  throw new RemoteMcpError("quote_unreadable", "AuthiChain negotiate returned no structured quote");
}

export async function executeAuthichainNegotiate(args, {
  env = {},
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args) ||
      Object.keys(args).some(key => !["service", "max_budget_usd"].includes(key)) ||
      !AUTHICHAIN_NEGOTIABLE_SERVICES.includes(args.service) ||
      (args.max_budget_usd !== undefined &&
        (typeof args.max_budget_usd !== "number" || !Number.isFinite(args.max_budget_usd) || args.max_budget_usd < 0 || args.max_budget_usd > 1_000_000))) {
    throw new RemoteMcpError("invalid_arguments", "Provide a supported AuthiChain service and optional non-negative USD budget ceiling");
  }

  const client = new RemoteMcpClient(AUTHICHAIN_MCP_URL, {
    env,
    fetchImpl,
    timeoutMs,
    allowedHosts: ["authichain.com"],
  });
  const handshake = await client.initialize();
  const tools = await client.listTools();
  const negotiate = tools.find(tool => tool.name === "negotiate");
  if (!negotiate || negotiate.annotations?.readOnlyHint !== true || negotiate.annotations?.destructiveHint !== false) {
    throw new RemoteMcpError("negotiate_not_safe", "Live AuthiChain negotiate tool is missing or is not annotated read-only and non-destructive");
  }
  const quoteResult = await client.callTool("negotiate", {
    service: args.service,
    mode: "quote_only",
    currency: "USD",
    ...(args.max_budget_usd !== undefined ? { max_budget_usd: args.max_budget_usd } : {}),
  });
  const quote = quoteBody(quoteResult);
  if (quote.binding !== false || quote.accepted !== false ||
      quote.payment_authorized !== false || quote.settled !== false ||
      quote.side_effects !== false) {
    throw new RemoteMcpError("quote_safety_invariant_failed", "AuthiChain negotiate response did not preserve all non-binding/no-payment invariants");
  }
  return {
    ok: true,
    endpoint: AUTHICHAIN_MCP_URL,
    server: handshake.serverInfo,
    protocolVersion: handshake.protocolVersion,
    tool: "negotiate",
    quote,
    commercial_acceptance: "NOT_ASSERTED",
    payment_authorized: false,
    settled: false,
    side_effects: false,
  };
}


export const REMOTE_MCP_TOOL = {
  name: "remote_mcp_call",
  description:
    "Use a generic remote MCP Streamable HTTP endpoint on an explicitly allowlisted HTTPS host. " +
    "Supports initialize, tools/list and one advertised read-only tools/call. " +
    "Requires the host in REQBIN_ALLOWLIST; redirects and non-read-only tools are refused.",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      endpoint: { type: "string", description: "Remote MCP Streamable HTTP endpoint URL." },
      mode: { type: "string", enum: ["initialize", "tools/list", "tools/call", "full"], default: "full" },
      toolName: { type: "string" },
      toolArgs: { type: "object", default: {} },
      timeoutMs: { type: "number", minimum: 500, maximum: 30000, default: DEFAULT_TIMEOUT_MS },
    },
    required: ["endpoint"],
  },
};

export async function executeRemoteMcpCall(args, {
  env = {},
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args) ||
      Object.keys(args).some(key => !["endpoint", "mode", "toolName", "toolArgs", "timeoutMs"].includes(key)) ||
      typeof args.endpoint !== "string" ||
      !["initialize", "tools/list", "tools/call", "full", undefined].includes(args.mode) ||
      (args.toolName !== undefined && typeof args.toolName !== "string") ||
      (args.toolArgs !== undefined && (!args.toolArgs || typeof args.toolArgs !== "object" || Array.isArray(args.toolArgs)))) {
    throw new RemoteMcpError("invalid_arguments", "Provide an endpoint, supported mode, and optional tool name/arguments");
  }
  const mode = args.mode || "full";
  const client = new RemoteMcpClient(args.endpoint, {
    env,
    fetchImpl,
    timeoutMs: args.timeoutMs,
  });
  const output = { endpoint: client.url.toString(), mode };
  if (mode === "initialize" || mode === "tools/list" || mode === "tools/call" || mode === "full") {
    output.initialize = await client.initialize();
  }
  if (mode === "tools/list" || mode === "tools/call" || mode === "full") {
    output.tools = await client.listTools();
  }
  if (mode === "tools/call" || (mode === "full" && args.toolName)) {
    if (!args.toolName) throw new RemoteMcpError("tool_name_required", "toolName is required for tools/call");
    output.toolResult = await client.callTool(args.toolName, args.toolArgs || {}, { readOnlyOnly: true });
  }
  output.invocation_boundary = "READ_ONLY_TOOLS_ONLY";
  output.commercial_acceptance = "NOT_ASSERTED";
  return output;
}
