#!/usr/bin/env node
/**
 * SI-RB protocol evidence capture.
 * Captures raw MCP 2026-07-28 server/discover + tools/list and A2A 1.0
 * Agent Card + SendMessage exchanges. No MCP tools/call, payments, writes,
 * credentials, retries, or redirects are used.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_MCP_URL = "https://authichain.com/mcp";
export const DEFAULT_A2A_URL = "https://authichain.com/api/a2a";
export const DEFAULT_AGENT_CARD_URL = "https://authichain.com/.well-known/agent-card.json";
export const MCP_VERSION = "2026-07-28";
export const A2A_VERSION = "1.0";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const bytes = value => Buffer.from(value ?? "");
const canonical = value => {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite number cannot be canonicalized");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return "{" + keys.map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  throw new Error("Unsupported value in canonical JSON");
};
export const canonicalJson = canonical;
export const sha256Hex = value => sha256(Buffer.isBuffer(value) ? value : Buffer.from(typeof value === "string" ? value : canonical(value), "utf8"));

function safeEndpoint(value, label) {
  const url = new URL(value);
  if (!(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "::1"].includes(url.hostname)))) {
    throw new Error(label + " must use HTTPS (HTTP is allowed only for localhost)");
  }
  if (url.username || url.password || url.hash || url.search) throw new Error(label + " must not contain credentials, a query string, or a fragment");
  return url;
}
function redactHeaders(headers) {
  const out = {};
  for (const [key, value] of headers.entries()) {
    out[key.toLowerCase()] = /authorization|cookie|payment|api[-_]key|token|secret/i.test(key) ? "[REDACTED]" : value;
  }
  return out;
}
async function exchange({ fetchImpl, outDir, sequence, name, url, method, headers = {}, body = null }) {
  const requestBytes = body === null ? Buffer.alloc(0) : bytes(body);
  const started = performance.now();
  const requestedAt = new Date().toISOString();
  let status = null, responseHeaders = {}, responseBytes = Buffer.alloc(0), fetchError = null;
  try {
    const response = await fetchImpl(url, {
      method, headers, body: requestBytes.length ? requestBytes : undefined,
      redirect: "manual", signal: AbortSignal.timeout(20000),
    });
    status = response.status;
    responseHeaders = redactHeaders(response.headers);
    responseBytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    fetchError = { name: error?.name ?? "Error", message: String(error?.message ?? error) };
  }
  const receivedAt = new Date().toISOString();
  const durationMs = Math.round((performance.now() - started) * 100) / 100;
  const folder = resolve(outDir, "exchanges", String(sequence).padStart(3, "0") + "-" + name);
  await mkdir(folder, { recursive: true });
  await writeFile(resolve(folder, "request.bin"), requestBytes);
  await writeFile(resolve(folder, "response.bin"), responseBytes);
  let requestJson = null, responseJson = null;
  try { if (requestBytes.length) requestJson = JSON.parse(requestBytes.toString("utf8")); } catch {}
  try { if (responseBytes.length) responseJson = JSON.parse(responseBytes.toString("utf8")); } catch {}
  const metadata = {
    sequence, name, request: {
      method, url, headers: redactHeaders(new Headers(headers)),
      requestId: requestJson?.id ?? null,
      jsonRpcMethod: requestJson?.method ?? null,
      bodyBytes: requestBytes.length, bodySha256: sha256(requestBytes),
    },
    response: {
      status, headers: responseHeaders,
      jsonRpcId: responseJson?.id ?? null,
      jsonRpcError: responseJson?.error ?? null,
      bodyBytes: responseBytes.length,
      bodySha256: sha256(responseBytes),
    },
    requestedAtUtc: requestedAt, receivedAtUtc: receivedAt, durationMs, fetchError,
  };
  const metadataBytes = Buffer.from(JSON.stringify(metadata, null, 2) + "\n");
  await writeFile(resolve(folder, "exchange.json"), metadataBytes);
  return { metadata, responseBytes, folder };
}
function parseJson(result, label) {
  if (result.metadata.fetchError) throw new Error(label + " transport failed: " + result.metadata.fetchError.message);
  if (result.metadata.response.status !== 200) throw new Error(label + " HTTP " + result.metadata.response.status);
  try { return JSON.parse(result.responseBytes.toString("utf8")); }
  catch { throw new Error(label + " returned invalid JSON"); }
}
function rpcEnvelope(value, id, label) {
  if (value?.jsonrpc !== "2.0" || value.id !== id || value.error || !value.result) {
    throw new Error(label + " returned a mismatched or failed JSON-RPC envelope");
  }
  return value.result;
}

export async function captureMcp({ url = DEFAULT_MCP_URL, outDir, fetchImpl = fetch } = {}) {
  const endpoint = safeEndpoint(url, "MCP endpoint");
  const common = {
    "content-type": "application/json",
    accept: "application/json",
    "MCP-Protocol-Version": MCP_VERSION,
  };
  const meta = {
    "io.modelcontextprotocol/protocolVersion": MCP_VERSION,
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const runId = randomUUID();
  let seq = 1;
  const discoverId = "si-rb-discover-" + runId;
  const discoverBody = JSON.stringify({ jsonrpc: "2.0", id: discoverId, method: "server/discover", params: { _meta: meta } });
  const discover = await exchange({
    fetchImpl, outDir, sequence: seq++, name: "mcp-server-discover", url: endpoint,
    method: "POST", headers: { ...common, "Mcp-Method": "server/discover" }, body: discoverBody,
  });
  const discovery = rpcEnvelope(parseJson(discover, "MCP server/discover"), discoverId, "MCP server/discover");
  if (discovery.resultType !== "complete") throw new Error("MCP discovery was not complete");
  const listId = "si-rb-tools-list-" + runId;
  const listBody = JSON.stringify({ jsonrpc: "2.0", id: listId, method: "tools/list", params: { _meta: meta } });
  const list = await exchange({
    fetchImpl, outDir, sequence: seq++, name: "mcp-tools-list", url: endpoint,
    method: "POST", headers: { ...common, "Mcp-Method": "tools/list" }, body: listBody,
  });
  const listed = rpcEnvelope(parseJson(list, "MCP tools/list"), listId, "MCP tools/list");
  if (!Array.isArray(listed.tools)) throw new Error("MCP tools/list omitted tools array");
  const tools = listed.tools.map(tool => {
    if (!tool || typeof tool.name !== "string" || !tool.inputSchema) throw new Error("MCP tool definition missing name or inputSchema");
    return {
      name: tool.name,
      definitionSha256: sha256Hex(tool),
      inputSchemaSha256: sha256Hex(tool.inputSchema),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return {
    protocol: "MCP", protocolVersion: MCP_VERSION, endpoint: endpoint.href,
    discovery: {
      resultType: discovery.resultType,
      supportedVersions: discovery.supportedVersions ?? null,
      serverInfo: discovery._meta?.["io.modelcontextprotocol/serverInfo"] ?? null,
      capabilities: discovery.capabilities ?? null,
    },
    toolCount: tools.length, tools,
    rawExchanges: [discover.metadata, list.metadata],
  };
}

export async function captureA2A({ url = DEFAULT_A2A_URL, cardUrl = DEFAULT_AGENT_CARD_URL, outDir, fetchImpl = fetch } = {}) {
  const endpoint = safeEndpoint(url, "A2A endpoint");
  const cardEndpoint = safeEndpoint(cardUrl, "A2A Agent Card URL");
  const cardExchange = await exchange({
    fetchImpl, outDir, sequence: 1, name: "a2a-agent-card", url: cardEndpoint,
    method: "GET", headers: { accept: "application/json" },
  });
  const card = parseJson(cardExchange, "A2A Agent Card");
  if (!Array.isArray(card.supportedInterfaces) || !card.supportedInterfaces.some(item =>
    item.protocolBinding === "JSONRPC" && item.protocolVersion === A2A_VERSION && item.url === endpoint.href.replace(/\/$/, "")
  )) throw new Error("Agent Card does not advertise the requested A2A 1.0 JSON-RPC endpoint");
  const id = "si-rb-a2a-" + randomUUID();
  const requestBody = JSON.stringify({
    jsonrpc: "2.0", id, method: "SendMessage",
    params: { message: {
      messageId: "si-rb-message-" + randomUUID(),
      role: "ROLE_USER",
      parts: [{ text: "SI-RB bounded interoperability test. Please return a short protocol acknowledgement. This request authorizes no payment, external side effect, persistent task storage, or production action." }],
    } },
  });
  const taskExchange = await exchange({
    fetchImpl, outDir, sequence: 2, name: "a2a-send-message", url: endpoint,
    method: "POST", headers: { "content-type": "application/json", accept: "application/json", "A2A-Version": A2A_VERSION },
    body: requestBody,
  });
  const rpc = parseJson(taskExchange, "A2A SendMessage");
  const result = rpcEnvelope(rpc, id, "A2A SendMessage");
  const task = result.task ?? result;
  if (!task || typeof task.id !== "string" || task.status?.state !== "TASK_STATE_COMPLETED") {
    throw new Error("A2A response did not contain a completed task");
  }
  return {
    protocol: "A2A", protocolVersion: A2A_VERSION, endpoint: endpoint.href,
    cardUrl: cardEndpoint.href, cardSha256: sha256Hex(card),
    cardIdentity: { name: card.name ?? null, version: card.version ?? null },
    interfaceSha256: sha256Hex(card.supportedInterfaces),
    skillsSha256: sha256Hex(card.skills ?? []),
    task: {
      id: task.id, contextId: task.contextId ?? null,
      state: task.status.state, timestamp: task.status.timestamp ?? null,
      historyMessageCount: task.history?.length ?? null,
      artifactCount: task.artifacts?.length ?? null,
      responseTextSha256: sha256Hex(JSON.stringify(task.artifacts ?? [])),
    },
    rawExchanges: [cardExchange.metadata, taskExchange.metadata],
  };
}

async function writeRun(outDir, summary, protocolNames) {
  const files = [];
  async function walk(dir) {
    const { readdir, stat } = await import("node:fs/promises");
    for (const name of await readdir(dir)) {
      const full = resolve(dir, name);
      const info = await stat(full);
      if (info.isDirectory()) await walk(full);
      else files.push(full);
    }
  }
  await walk(outDir);
  const artifacts = [];
  for (const file of files.sort()) {
    const relativePath = file.slice(outDir.length + 1).replaceAll("\\", "/");
    const data = await (await import("node:fs/promises")).readFile(file);
    artifacts.push({ path: relativePath, bytes: data.length, sha256: sha256(data) });
  }
  const manifest = {
    schema: "authichain-si-rb-evidence-manifest/v1",
    runId: randomUUID(), capturedAtUtc: new Date().toISOString(),
    protocols: protocolNames, claimBoundary: "Protocol interoperability evidence only; not a model capability or SuperIntelligence result.",
    canonicalization: "authichain-json-canonical-v1 (recursive lexicographic object-key ordering; not claimed as RFC 8785)",
    schemaHashAlgorithm: "SHA-256",
    summary, artifacts,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  await writeFile(resolve(outDir, "manifest.json"), manifestBytes);
  await writeFile(resolve(outDir, "manifest.sha256"), sha256(manifestBytes) + "  manifest.json\n");
  return manifest;
}

async function main() {
  const args = process.argv.slice(2);
  const value = (flag, fallback) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : fallback; };
  const protocols = args.includes("--mcp") && args.includes("--a2a") ? ["mcp", "a2a"]
    : args.includes("--a2a") ? ["a2a"] : ["mcp"];
  const outDir = resolve(value("--out", "artifacts/si-rb/runs/" + new Date().toISOString().replaceAll(":", "-")));
  await mkdir(outDir, { recursive: true });
  const summary = {};
  if (protocols.includes("mcp")) summary.mcp = await captureMcp({ url: value("--mcp-url", DEFAULT_MCP_URL), outDir });
  if (protocols.includes("a2a")) summary.a2a = await captureA2A({
    url: value("--a2a-url", DEFAULT_A2A_URL), cardUrl: value("--card-url", DEFAULT_AGENT_CARD_URL), outDir,
  });
  const manifest = await writeRun(outDir, summary, protocols);
  console.log(JSON.stringify({ outDir, manifest }, null, 2));
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error("SI_RB_CAPTURE_FAILED:", error.message); process.exitCode = 1; });
}
