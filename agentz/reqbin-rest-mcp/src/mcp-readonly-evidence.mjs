import { validateMcpProbeTargetUrl } from "./rest-client.mjs";

const encoder = new TextEncoder();

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readBounded(response, maxBytes = 262144) {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error("MCP response exceeds the " + maxBytes + "-byte evidence limit");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("MCP response exceeds the " + maxBytes + "-byte evidence limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function parseRpcBody(rawBody, contentType) {
  if (!rawBody) return null;
  if (contentType.includes("text/event-stream")) {
    const dataLines = rawBody.split(/\r?\n/).filter((line) => line.startsWith("data:"));
    for (const line of dataLines) {
      const value = line.slice(5).trim();
      try { return JSON.parse(value); } catch {}
    }
    return null;
  }
  try { return JSON.parse(rawBody); } catch { return null; }
}

async function capturePost(url, payload, extraHeaders = {}, fetchImpl = globalThis.fetch, timeoutMs = 10000) {
  const requestBody = JSON.stringify(payload);
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...extraHeaders,
  };
  const controller = new AbortController();
  const timeout = Math.min(Math.max(Number(timeoutMs) || 10000, 500), 20000);
  const timer = setTimeout(() => controller.abort(), timeout);
  const requestedAt = new Date().toISOString();
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: requestBody,
      redirect: "manual",
      signal: controller.signal,
    });
    const rawResponseBody = await readBounded(response);
    const receivedAt = new Date().toISOString();
    const safeResponseHeaders = {};
    for (const name of ["content-type", "mcp-session-id", "mcp-protocol-version"]) {
      const value = response.headers.get(name);
      if (value !== null) safeResponseHeaders[name] = value;
    }
    return {
      requestedAt,
      receivedAt,
      request: {
        method: "POST",
        url,
        headers,
        body: requestBody,
        bodyBytes: encoder.encode(requestBody).byteLength,
        sha256: await sha256(requestBody),
      },
      response: {
        status: response.status,
        ok: response.ok,
        headers: safeResponseHeaders,
        body: rawResponseBody,
        bodyBytes: encoder.encode(rawResponseBody).byteLength,
        sha256: await sha256(rawResponseBody),
      },
      parsed: parseRpcBody(rawResponseBody, response.headers.get("content-type") || ""),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function executeMcpReadOnlyEvidence(env = {}, fetchImpl = globalThis.fetch) {
  if (env.MCP_ISOLATED_READ_ONLY !== "true") throw new Error("Isolated read-only evidence mode is not enabled");
  if (typeof env.MCP_PROBE_TARGET_URL !== "string" || !env.MCP_PROBE_TARGET_URL.trim()) {
    throw new Error("MCP_PROBE_TARGET_URL is not configured");
  }
  const target = validateMcpProbeTargetUrl(env.MCP_PROBE_TARGET_URL, env).toString();
  const timeoutMs = 10000;
  const steps = [];
  const initialize = await capturePost(target, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "authichain-reqbin-isolated-evidence", version: "1.1.0" },
    },
  }, {}, fetchImpl, timeoutMs);
  steps.push({ name: "initialize", ...initialize });
  const initRpc = initialize.parsed;
  if (!initialize.response.ok || initialize.response.status >= 300 || !initRpc || initRpc.error || !initRpc.result) {
    return { target, outcome: "BLOCKED", reason: "MCP initialize did not return a successful JSON-RPC result", toolCalls: 0, externalTaskSent: false, independentAcceptance: false, steps };
  }

  const sessionId = initialize.response.headers["mcp-session-id"];
  const negotiatedVersion = typeof initRpc.result.protocolVersion === "string"
    ? initRpc.result.protocolVersion
    : "2025-06-18";
  const headers = { "MCP-Protocol-Version": negotiatedVersion };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;

  const notification = await capturePost(target, {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  }, headers, fetchImpl, timeoutMs);
  steps.push({ name: "notifications/initialized", ...notification });
  if (notification.response.status >= 300 || notification.response.status < 200) {
    return { target, outcome: "BLOCKED", reason: "MCP initialization notification was rejected", toolCalls: 0, steps };
  }

  const toolList = await capturePost(target, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  }, headers, fetchImpl, timeoutMs);
  steps.push({ name: "tools/list", ...toolList });
  const listRpc = toolList.parsed;
  const toolNames = Array.isArray(listRpc?.result?.tools)
    ? listRpc.result.tools.map((tool) => tool && typeof tool.name === "string" ? tool.name : null).filter(Boolean)
    : [];
  const success = toolList.response.ok && toolList.response.status < 300 && Boolean(listRpc?.result);
  return {
    target,
    outcome: success ? "OBSERVED" : "INCONCLUSIVE",
    negotiatedProtocolVersion: negotiatedVersion,
    sessionEstablished: Boolean(sessionId),
    toolNames,
    toolCalls: 0,
    externalTaskSent: false,
    independentAcceptance: false,
    steps,
  };
}
