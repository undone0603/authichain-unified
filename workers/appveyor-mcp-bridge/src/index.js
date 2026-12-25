const SERVER_INFO = { name: "authichain-appveyor-bridge", version: "0.1.0" };
const PROTOCOL_VERSION = "2025-03-26";
const ENCRYPT_URL = "https://ci.appveyor.com/api/account/encrypt";
const MAX_RESPONSE_BYTES = 16_384;

function jsonRpc(id, result) {
  return Response.json({ jsonrpc: "2.0", id, result }, {
    headers: { "Cache-Control": "no-store" },
  });
}

function toolText(text, isError = false) {
  return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
}

function unauthorized() {
  return Response.json({ error: "unauthorized" }, {
    status: 401,
    headers: { "WWW-Authenticate": "Bearer", "Cache-Control": "no-store" },
  });
}

function equalSecret(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function readBoundedText(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error("response_too_large");
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function callEncryptProbe(env) {
  if (!env.APPVEYOR_API_TOKEN) {
    return toolText("ENCRYPTION_PROBE=BLOCKED APPVEYOR_TOKEN_CONFIGURED=false", true);
  }

  const marker = `AUTHICHAIN_PROBE_${crypto.randomUUID()}`;
  let response;
  try {
    response = await fetch(ENCRYPT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.APPVEYOR_API_TOKEN}`,
        "Content-Type": "application/json",
        Accept: "text/plain",
      },
      body: JSON.stringify({ plainValue: marker }),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
  } catch {
    return toolText("ENCRYPTION_PROBE=FAIL NETWORK_OR_TLS_ERROR", true);
  }

  if (response.status !== 200) {
    await response.body?.cancel();
    return toolText(`ENCRYPTION_PROBE=FAIL HTTP_STATUS=${response.status}`, true);
  }

  let body;
  try {
    body = await readBoundedText(response, MAX_RESPONSE_BYTES);
  } catch {
    return toolText("ENCRYPTION_PROBE=FAIL EMPTY_OR_OVERSIZED_RESPONSE", true);
  }
  if (!body) return toolText("ENCRYPTION_PROBE=FAIL EMPTY_RESPONSE", true);

  const digest = await sha256Hex(body);
  return toolText(
    `ENCRYPTION_PROBE=PASS HTTP_STATUS=200 RESPONSE_PRESENT=true RESPONSE_BYTES=${new TextEncoder().encode(body).byteLength} RESPONSE_SHA256=${digest}`,
  );
}

async function handleTool(name, env) {
  if (name === "appveyor_token_status") {
    return toolText(`APPVEYOR_TOKEN_CONFIGURED=${Boolean(env.APPVEYOR_API_TOKEN)}`);
  }
  if (name === "appveyor_encrypt_probe") return callEncryptProbe(env);
  return toolText("Unknown tool", true);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return Response.json({ ok: true, service: SERVER_INFO.name }, {
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    if (!equalSecret(
      request.headers.get("Authorization")?.replace(/^Bearer\s+/i, ""),
      env.MCP_BEARER_TOKEN,
    )) return unauthorized();

    let message;
    try {
      message = await request.json();
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }
    if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return Response.json({ jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32600, message: "Invalid Request" } }, { status: 400 });
    }

    if (message.method.startsWith("notifications/")) {
      return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
    }

    if (message.method === "initialize") {
      return jsonRpc(message.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
    }
    if (message.method === "ping") return jsonRpc(message.id, {});
    if (message.method === "tools/list") {
      return jsonRpc(message.id, {
        tools: [
          {
            name: "appveyor_token_status",
            description: "Report only whether the AppVeyor API token is configured. Never returns the token.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
          },
          {
            name: "appveyor_encrypt_probe",
            description: "Call AppVeyor's account encrypt endpoint with a random non-sensitive marker. Returns HTTP status, response length and SHA-256 only; never returns the encrypted value or credentials.",
            inputSchema: { type: "object", properties: {}, additionalProperties: false },
          },
        ],
      });
    }
    if (message.method === "tools/call") {
      const name = message.params?.name;
      if (!["appveyor_token_status", "appveyor_encrypt_probe"].includes(name)) {
        return jsonRpc(message.id, toolText("Unknown tool", true));
      }
      const result = await handleTool(name, env);
      return jsonRpc(message.id, result);
    }
    return Response.json({
      jsonrpc: "2.0",
      id: message.id ?? null,
      error: { code: -32601, message: "Method not found" },
    }, { status: 404 });
  },
};
