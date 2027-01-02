#!/usr/bin/env node
/**
 * One-shot, manually authorized A2A discovery client.
 * No redirects, credentials, wallet, x402, or automatic retries.
 * Raw response stays on the ephemeral runner; only metadata and hashes enter logs.
 */
import https from "node:https";
import dns from "node:dns/promises";
import net from "node:net";
import crypto from "node:crypto";
import fs from "node:fs";

const MAX_CARD_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const TIMEOUT_MS = 20_000;
const cardUrlText = process.env.A2A_AGENT_CARD_URL || "";
const confirmed = process.env.A2A_SEND_CONFIRMATION === "true";
const publishSummary = process.env.A2A_PUBLISH_RESPONSE_SUMMARY === "true";
const runId = process.env.GITHUB_RUN_ID || "manual";
const requestText = `Find organizations or agent operators with an active, specific need for independent MCP or A2A interoperability verification. Prioritize teams deploying MCP servers, A2A agents, agent marketplaces, or cross-client integrations. Return only prospects with a public Agent Card or documented agent endpoint, the concrete integration problem, the likely product/workflow owner or procurement route, and evidence supporting the opportunity. Exclude generic directories, vendors merely selling services to us, and speculative leads without an identifiable operational need. AuthiChain offers a fixed $250 evaluation of one representative workflow: discovery, invocation, observable authorization behavior, failure handling, and an evidence-linked findings report. Do not purchase services, sign, transfer funds, or represent that AuthiChain has accepted any work. Ask prospects whether they would consider a written $250 scope with electronic payment before work begins.`;

function fail(message) {
  console.error(message);
  process.exit(1);
}
function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function isPublicIp(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const p = address.split(".").map(Number);
    const [a,b,c] = p;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2))) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    if (a === 192 && b === 88 && c === 99) return false;
    if (a === 192 && b === 0 && c === 2) return false;
    if (a === 255) return false;
    return true;
  }
  if (family === 6) {
    const v = address.toLowerCase();
    // Permit globally routable 2000::/3 only; reject documentation and special-use ranges.
    if (!/^[23][0-9a-f]{3}:/.test(v)) return false;
    if (v.startsWith("2001:db8:") || v.startsWith("2001:10:") || v.startsWith("2001:2:") || v.startsWith("2002:") || v.startsWith("3fff:")) return false;
    return true;
  }
  return false;
}
async function resolvePublic(hostname) {
  if (net.isIP(hostname)) {
    if (!isPublicIp(hostname)) fail("Refusing non-public IP literal.");
    return [{ address: hostname, family: net.isIP(hostname) }];
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!records.length || records.some(r => !isPublicIp(r.address))) {
    fail("Refusing hostname with a non-public or unresolved address.");
  }
  return records;
}
function requestHttps(url, method, body, maxBytes) {
  return new Promise(async (resolve, reject) => {
    let records;
    try { records = await resolvePublic(url.hostname); } catch (e) { reject(e); return; }
    const lookup = (_hostname, options, callback) => {
      const selected = records.filter(r => !options.family || r.family === options.family);
      if (!selected.length) return callback(new Error("No pinned public DNS address for requested family"));
      if (options.all) return callback(null, selected);
      return callback(null, selected[0].address, selected[0].family);
    };
    const req = https.request(url, {
      method,
      headers: {
        "Accept": "application/json",
        ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
        ...(method === "POST" ? { "A2A-Version": "1.0" } : {})
      },
      lookup,
      servername: url.hostname,
      timeout: TIMEOUT_MS,
      maxHeaderSize: 16 * 1024
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        reject(new Error("Redirect refused; verify the Agent Card endpoint manually."));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on("data", chunk => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy(new Error("Response exceeded the configured size limit."));
          return;
        }
        chunks.push(chunk);
      });
      res.on("end", () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks)
      }));
    });
    req.on("timeout", () => req.destroy(new Error("Request timed out.")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}
function parseHttpsUrl(value, label) {
  let url;
  try { url = new URL(value); } catch { fail(label + " is not a valid URL."); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    fail(label + " must be HTTPS and contain no credentials or fragment.");
  }
  return url;
}
if (!confirmed) fail("Explicit send confirmation is required. Re-run manually with confirmation enabled.");
if (!cardUrlText) fail("Supply the public Agent Card HTTPS URL.");
const cardUrl = parseHttpsUrl(cardUrlText, "Agent Card URL");
const cardResponse = await requestHttps(cardUrl, "GET", null, MAX_CARD_BYTES);
if (cardResponse.status !== 200) fail("Agent Card fetch returned HTTP " + cardResponse.status + ".");
let card;
try { card = JSON.parse(cardResponse.body.toString("utf8")); } catch { fail("Agent Card response was not valid JSON."); }
if (!card || typeof card !== "object" || !Array.isArray(card.supportedInterfaces)) {
  fail("Agent Card does not contain supportedInterfaces; refusing endpoint guessing.");
}
const candidates = card.supportedInterfaces.filter(x =>
  x && x.protocolBinding === "JSONRPC" &&
  typeof x.url === "string" &&
  (x.protocolVersion === "1.0" || x.protocolVersion === "1.0.0" || x.protocolVersion === "1")
);
if (candidates.length !== 1) fail("Expected exactly one advertised A2A 1.0 JSONRPC interface; found " + candidates.length + ".");
const endpoint = parseHttpsUrl(candidates[0].url, "Advertised A2A endpoint");
const rpc = {
  jsonrpc: "2.0",
  id: "authichain-discovery-" + runId,
  method: "message/send",
  params: {
    message: {
      messageId: crypto.randomUUID(),
      role: "user",
      parts: [{ kind: "text", text: requestText }]
    }
  }
};
const requestBody = JSON.stringify(rpc);
const response = await requestHttps(endpoint, "POST", requestBody, MAX_RESPONSE_BYTES);
const raw = response.body;
const responseHash = sha256(raw);
const cardHash = sha256(cardResponse.body);
const requestHash = sha256(requestBody);
const contentType = String(response.headers["content-type"] || "");
let parsedResponse = null;
try { parsedResponse = JSON.parse(raw.toString("utf8")); } catch {}
const rpcError = parsedResponse && !Array.isArray(parsedResponse) ? parsedResponse.error : null;
const task = parsedResponse?.result?.task || parsedResponse?.result;
const responseText = task?.artifacts?.flatMap(a => a.parts || []).map(p => p.text || "").filter(Boolean).join("\n") ||
  task?.history?.flatMap(m => m.parts || []).map(p => p.text || "").filter(Boolean).join("\n") ||
  task?.parts?.map(p => p.text || "").filter(Boolean).join("\n") || "";
const output = {
  timestamp: new Date().toISOString(),
  cardUrl: cardUrl.toString(),
  cardHttpStatus: cardResponse.status,
  cardSha256: cardHash,
  endpoint: endpoint.toString(),
  protocolBinding: candidates[0].protocolBinding,
  protocolVersion: candidates[0].protocolVersion,
  method: rpc.method,
  requestSha256: requestHash,
  httpStatus: response.status,
  contentType,
  responseSha256: responseHash,
  jsonRpcError: rpcError ? { code: rpcError.code, message: rpcError.message } : null,
  taskState: task?.status?.state || null,
  responseText
};
// The raw response stays on the ephemeral runner. Text is published only when explicitly opted in.
fs.writeFileSync("a2a-discovery-response.json", raw);
fs.writeFileSync("a2a-discovery-metadata.json", JSON.stringify({ ...output, responseText: undefined }, null, 2));
const summary = [
  "# A2A discovery run",
  "",
  "- Timestamp: " + output.timestamp,
  "- Agent Card: " + output.cardUrl,
  "- Agent Card SHA-256: " + cardHash,
  "- Advertised endpoint: " + endpoint.toString(),
  "- Protocol: JSONRPC " + candidates[0].protocolVersion,
  "- Request SHA-256: " + requestHash,
  "- HTTP status: " + response.status,
  "- Response SHA-256: " + responseHash,
  "- JSON-RPC error: " + (rpcError ? rpcError.code + " " + rpcError.message : "none reported"),
  "- Task state: " + (output.taskState || "not returned"),
  "",
  "The raw response is retained only on the ephemeral runner and was not published to this public repository's logs or artifacts.",
  "Discovery output is an unqualified lead, not buyer interest, scope approval, payment, or revenue.",
  ...(publishSummary ? ["", "## Remote agent response (published by explicit dispatch choice)", "", "```text", (responseText.slice(0, 8000) || "(No text content extracted.)").replace(/```/g, "` ` `"), "```"] : ["", "Response text was not published. Enable the optional publish-response input to display up to 8,000 characters in this public workflow summary."])
].join("\n");
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
console.log(summary);
