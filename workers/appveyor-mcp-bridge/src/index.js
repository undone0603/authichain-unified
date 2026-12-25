const SERVER_INFO = { name: "authichain-appveyor-bridge", version: "0.2.0" };
const PROTOCOL_VERSION = "2025-03-26";
const PROJECT_URL = "https://ci.appveyor.com/api/projects/undone0603/authichain-unified";
const LOG_URL = "https://ci.appveyor.com/api/buildjobs/";
const MAX_RESPONSE_BYTES = 65_536;
const TIMEOUT_MS = 15_000;

function jsonRpc(id, result) {
  return Response.json({ jsonrpc: "2.0", id, result }, { headers: { "Cache-Control": "no-store" } });
}
function toolText(value, isError = false) {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], ...(isError ? { isError: true } : {}) };
}
function unauthorized() {
  return Response.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer", "Cache-Control": "no-store" } });
}
function equalSecret(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
async function readBounded(response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = []; let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error("response_too_large"); }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}
async function upstream(url, accept) {
  const response = await fetch(url, { method: "GET", headers: { Accept: accept }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
  if (!response.ok) { await response.body?.cancel(); throw new Error("upstream_http_" + response.status); }
  return readBounded(response);
}
function cleanProject(data) {
  const build = data?.build || data?.lastBuild || data?.project?.lastBuild || null;
  if (!build || typeof build !== "object") return { project: "undone0603/authichain-unified", build: null };
  const jobs = Array.isArray(build.jobs) ? build.jobs.map((job) => ({
    jobId: typeof job.jobId === "string" ? job.jobId : null,
    name: typeof job.name === "string" ? job.name : null,
    status: typeof job.status === "string" ? job.status : null,
  })) : [];
  return {
    project: "undone0603/authichain-unified",
    build: {
      buildId: build.buildId ?? build.buildNumber ?? null,
      version: build.version ?? null,
      branch: build.branch ?? null,
      commitId: build.commitId ?? null,
      status: build.status ?? null,
      started: build.started ?? null,
      finished: build.finished ?? null,
      jobs,
    },
  };
}
async function projectStatus() {
  try {
    const raw = await upstream(PROJECT_URL, "application/json");
    let data;
    try { data = JSON.parse(raw); } catch { return toolText("AppVeyor returned invalid JSON", true); }
    return toolText(cleanProject(data));
  } catch (error) { return toolText("AppVeyor project read failed: " + String(error?.message || "upstream_error"), true); }
}
async function buildLog(args) {
  const jobId = args?.jobId;
  if (typeof jobId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(jobId)) return toolText("jobId must be 1-64 alphanumeric, underscore or hyphen characters", true);
  try {
    const log = await upstream(LOG_URL + encodeURIComponent(jobId) + "/log", "text/plain");
    return toolText({ jobId, truncated: false, log });
  } catch (error) {
    if (String(error?.message).includes("response_too_large")) return toolText({ jobId, error: "log exceeds 64 KiB limit" }, true);
    return toolText("AppVeyor build log read failed: " + String(error?.message || "upstream_error"), true);
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return Response.json({ ok: true, service: SERVER_INFO.name }, { headers: { "Cache-Control": "no-store" } });
    if (url.pathname !== "/mcp") return new Response("Not found", { status: 404 });
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const authorization = request.headers.get("Authorization") || "";
    const bearer = /^Bearer[ \t]+([A-Za-z0-9._~+/-]+=*)$/i.exec(authorization);
    if (!bearer || !equalSecret(bearer[1], env.MCP_BEARER_TOKEN)) return unauthorized();
    let message;
    try { message = await request.json(); } catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 }); }
    if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") return Response.json({ jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32600, message: "Invalid Request" } }, { status: 400 });
    if (message.method.startsWith("notifications/")) return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
    if (message.method === "initialize") return jsonRpc(message.id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO });
    if (message.method === "ping") return jsonRpc(message.id, {});
    if (message.method === "tools/list") return jsonRpc(message.id, { tools: [
      { name: "appveyor_project_status", description: "Read the public AppVeyor project and latest build status. No AppVeyor API token is used.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
      { name: "appveyor_build_log", description: "Read a public AppVeyor job log by its jobId. Read-only; output is capped at 64 KiB.", inputSchema: { type: "object", properties: { jobId: { type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9_-]+$" } }, required: ["jobId"], additionalProperties: false } },
    ] });
    if (message.method === "tools/call") {
      const name = message.params?.name;
      if (name === "appveyor_project_status") return jsonRpc(message.id, await projectStatus());
      if (name === "appveyor_build_log") return jsonRpc(message.id, await buildLog(message.params?.arguments));
      return jsonRpc(message.id, toolText("Unknown tool", true));
    }
    return Response.json({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32601, message: "Method not found" } }, { status: 404 });
  },
};
