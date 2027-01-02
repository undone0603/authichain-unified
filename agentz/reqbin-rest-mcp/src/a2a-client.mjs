/**
 * Guarded A2A 1.0 JSON-RPC client for the ReqBin MCP service.
 * Requires separate exact-origin and hostname:skill allowlists; both default empty.
 */
const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i, /^127\./, /^10\./, /^192\.168\./, /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^0\./, /^\[?::1\]?$/,
  /^\[?fe80:/i, /^\[?fc00:/i, /^\[?fd00:/i, /\.local$/i, /\.internal$/i,
];

function isPrivateHost(hostname) {
  return PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(hostname));
}
function exactEntries(raw = "") {
  return new Set(String(raw).split(",").map((value) => value.trim().toLowerCase()).filter(Boolean));
}

export function validateA2AAgentBaseUrl(rawUrl, env = {}) {
  let parsed;
  try { parsed = new URL(rawUrl); }
  catch { throw new Error("agentBaseUrl must be a valid HTTPS origin"); }
  if (parsed.protocol !== "https:") throw new Error("A2A requires HTTPS");
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("agentBaseUrl must not contain credentials, query parameters, or a fragment");
  }
  if (parsed.pathname !== "/") throw new Error("agentBaseUrl must be an origin only, without a path");
  const hostname = parsed.hostname.toLowerCase();
  if (isPrivateHost(hostname)) throw new Error("Blocked private/loopback A2A host " + hostname);
  if (!exactEntries(env.A2A_ALLOWED_HOSTS).has(hostname)) {
    throw new Error("A2A host " + hostname + " is not in the exact A2A_ALLOWED_HOSTS allowlist");
  }
  return parsed;
}

function validateAgentCard(card, expectedOrigin) {
  if (!card || typeof card !== "object" || Array.isArray(card)) throw new Error("A2A Agent Card must be a JSON object");
  if (typeof card.name !== "string" || !card.name.trim()) throw new Error("A2A Agent Card is missing name");
  if (typeof card.version !== "string" || !card.version.trim()) throw new Error("A2A Agent Card is missing version");
  if (!Array.isArray(card.supportedInterfaces)) throw new Error("A2A Agent Card is missing supportedInterfaces");
  const selected = card.supportedInterfaces.find((item) =>
    item && item.protocolBinding === "JSONRPC" && item.protocolVersion === "1.0" && typeof item.url === "string"
  );
  if (!selected) throw new Error("A2A Agent Card does not advertise JSONRPC protocolVersion 1.0");
  let endpoint;
  try { endpoint = new URL(selected.url); }
  catch { throw new Error("A2A JSONRPC interface URL is invalid"); }
  if (endpoint.protocol !== "https:" || endpoint.origin !== expectedOrigin) {
    throw new Error("A2A JSONRPC interface must use HTTPS on the Agent Card's exact origin");
  }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("A2A JSONRPC interface URL must not contain credentials, query parameters, or a fragment");
  }
  if (card.url !== undefined) {
    let primary;
    try { primary = new URL(card.url); }
    catch { throw new Error("A2A Agent Card primary URL is invalid"); }
    if (primary.protocol !== "https:" || primary.origin !== expectedOrigin || primary.username || primary.password || primary.search || primary.hash) {
      throw new Error("A2A Agent Card primary URL must remain on its exact HTTPS origin");
    }
  }
  const skills = Array.isArray(card.skills) ? card.skills : [];
  if (skills.some((skill) => !skill || typeof skill.id !== "string" || !skill.id.trim())) {
    throw new Error("A2A Agent Card contains a skill without a valid id");
  }
  return {
    name: card.name,
    version: card.version,
    endpoint: endpoint.toString(),
    protocolBinding: "JSONRPC",
    protocolVersion: "1.0",
    skills: skills.map(({ id, name, description, tags }) => ({
      id,
      ...(typeof name === "string" ? { name } : {}),
      ...(typeof description === "string" ? { description } : {}),
      ...(Array.isArray(tags) ? { tags } : {}),
    })),
    capabilities: card.capabilities && typeof card.capabilities === "object" ? card.capabilities : {},
  };
}

async function readNextChunk(reader, signal) {
  if (!signal) return reader.read();
  const abortReason = () => signal.reason || new DOMException("A2A response body timed out", "AbortError");
  if (signal.aborted) {
    void reader.cancel(abortReason()).catch(() => {});
    throw abortReason();
  }
  let onAbort;
  let aborted;
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => {
      const reason = abortReason();
      // Reject the timeout race before cancellation can resolve reader.read()
      // as a normal end-of-stream. Defer cancellation until rejection is queued.
      reject(reason);
      queueMicrotask(() => {
        void reader.cancel(reason).catch(() => {});
      });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try {
    return await Promise.race([reader.read(), abortPromise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function readLimited(response, maxBytes, signal) {
  const limit = Math.min(Math.max(Number(maxBytes) || 65536, 1024), 262144);
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > limit) throw new Error("A2A response exceeds the " + limit + "-byte limit");
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const item = await readNextChunk(reader, signal);
      if (item.done) break;
      total += item.value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error("A2A response exceeds the " + limit + "-byte limit");
      }
      chunks.push(item.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

async function fetchNoRedirect(fetchImpl, url, init, timeoutMs = 10000) {
  const timeout = Math.min(Math.max(Number(timeoutMs) || 10000, 500), 20000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetchImpl(url, { ...init, redirect: "manual", signal: controller.signal });
    // Keep the abort timer alive until the caller has also consumed the body.
    return { response, signal: controller.signal, cleanup: () => clearTimeout(timer) };
  } catch (error) {
    clearTimeout(timer);
    throw error;
  }
}

async function discoverCard(agentBaseUrl, env, fetchImpl, timeoutMs) {
  const base = validateA2AAgentBaseUrl(agentBaseUrl, env);
  const cardUrl = new URL("/.well-known/agent-card.json", base.origin).toString();
  const started = Date.now();
  const { response, signal, cleanup } = await fetchNoRedirect(
    fetchImpl,
    cardUrl,
    { method: "GET", headers: { Accept: "application/json" } },
    timeoutMs,
  );
  try {
    const latencyMs = Date.now() - started;
    if (response.status >= 300 && response.status < 400) {
      throw new Error("A2A Agent Card redirects are blocked; use its canonical HTTPS origin");
    }
    if (!response.ok) throw new Error("A2A Agent Card returned HTTP " + response.status);
    let card;
    try {
      card = JSON.parse(await readLimited(response, 65536, signal));
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error("A2A Agent Card response is not valid JSON");
      throw error;
    }
    return { base, cardUrl, httpStatus: response.status, latencyMs, validated: validateAgentCard(card, base.origin) };
  } finally {
    cleanup();
  }
}

export async function executeA2AProbe(params, env = {}, fetchImpl = globalThis.fetch) {
  const { agentBaseUrl, timeoutMs = 10000 } = params || {};
  if (typeof agentBaseUrl !== "string" || !agentBaseUrl) throw new Error("agentBaseUrl is required");
  const result = await discoverCard(agentBaseUrl, env, fetchImpl, timeoutMs);
  return {
    discovered: true, cardUrl: result.cardUrl, httpStatus: result.httpStatus, latencyMs: result.latencyMs,
    agent: result.validated, descriptorOnly: true, taskAccepted: false, externalIntegrationAccepted: false,
  };
}

export async function executeA2ASendMessage(params, env = {}, fetchImpl = globalThis.fetch) {
  const { agentBaseUrl, skillId, text, confirmExternalSend, confirmation, timeoutMs = 10000 } = params || {};
  if (confirmExternalSend !== true || confirmation !== "SEND_ONE_A2A_MESSAGE") {
    throw new Error("Outbound A2A message blocked: review recipient and exact message, then confirm this one send");
  }
  if (typeof skillId !== "string" || !skillId.trim()) throw new Error("skillId is required");
  if (typeof text !== "string" || !text.trim() || text.length > 4000) throw new Error("text must contain 1 to 4000 characters");
  const discovered = await discoverCard(agentBaseUrl, env, fetchImpl, timeoutMs);
  if (!discovered.validated.skills.some((skill) => skill.id === skillId)) {
    throw new Error("A2A skill " + skillId + " is not advertised by the current Agent Card");
  }
  const permission = discovered.base.hostname.toLowerCase() + ":" + skillId.toLowerCase();
  if (!exactEntries(env.A2A_SKILL_ALLOWLIST).has(permission)) {
    throw new Error("A2A skill " + skillId + " for " + discovered.base.hostname + " is not in the exact A2A_SKILL_ALLOWLIST");
  }
  const requestId = globalThis.crypto && globalThis.crypto.randomUUID ? globalThis.crypto.randomUUID() : null;
  if (!requestId) throw new Error("Secure random UUID generation is unavailable");
  const requestBody = {
    jsonrpc: "2.0", id: requestId, method: "SendMessage",
    params: { message: { messageId: requestId, role: "ROLE_USER", parts: [{ text: text.trim() }], metadata: { skillId } } },
  };
  const { response, signal, cleanup } = await fetchNoRedirect(
    fetchImpl,
    discovered.validated.endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "A2A-Version": "1.0" },
      body: JSON.stringify(requestBody),
    },
    timeoutMs,
  );
  try {
    if (response.status >= 300 && response.status < 400) throw new Error("A2A message endpoint redirects are blocked");
    if (!response.ok) throw new Error("A2A SendMessage returned HTTP " + response.status);
    let envelope;
    try { envelope = JSON.parse(await readLimited(response, 131072, signal)); }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error("A2A SendMessage response is not valid JSON");
      throw error;
    }
    if (!envelope || envelope.jsonrpc !== "2.0" || envelope.id !== requestId) {
      throw new Error("A2A SendMessage response has an invalid JSON-RPC version or mismatched request id");
    }
    if (envelope.error) return { accepted: false, requestId, httpStatus: response.status, error: envelope.error };
    const result = envelope.result;
    if (!result || typeof result !== "object" || (!result.task && !result.message)) {
      throw new Error("A2A SendMessage returned neither a task nor a direct message");
    }
    return {
      accepted: true, requestId, httpStatus: response.status,
      responseKind: result.task ? "task" : "message",
      taskId: result.task && typeof result.task.id === "string" ? result.task.id : undefined,
      taskState: result.task && result.task.status && typeof result.task.status.state === "string" ? result.task.status.state : undefined,
      response: result, taskCompleted: false, externalIntegrationAccepted: false,
    };
  } finally {
    cleanup();
  }
}
