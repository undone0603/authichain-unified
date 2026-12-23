import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { captureMcp, captureA2A, sha256Hex } from "./protocol-capture.mjs";
import { verifyEvidence } from "./verify-evidence.mjs";

async function fixtureServer(handler) {
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => handler(req, res, Buffer.concat(chunks)));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { server, origin: "http://127.0.0.1:" + address.port,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())) };
}
function sendJson(res, value, status = 200) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, { "content-type": "application/json", "content-length": body.length });
  res.end(body);
}

test("MCP capture preserves raw exchanges and fingerprints exact tool schemas", async () => {
  const tool = { name: "read_only_probe", description: "Fixture tool", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, annotations: { readOnlyHint: true, destructiveHint: false } };
  const app = await fixtureServer((req, res, body) => {
    const request = JSON.parse(body.toString("utf8"));
    if (req.headers["mcp-protocol-version"] !== "2026-07-28") return sendJson(res, { error: "version" }, 400);
    if (req.headers["mcp-method"] !== request.method) return sendJson(res, { error: "method header" }, 400);
    if (request.method === "server/discover") return sendJson(res, { jsonrpc: "2.0", id: request.id, result: { resultType: "complete", supportedVersions: ["2026-07-28"], capabilities: { tools: { listChanged: false } }, _meta: { "io.modelcontextprotocol/serverInfo": { name: "fixture", version: "1.0.0" } } } });
    if (request.method === "tools/list") return sendJson(res, { jsonrpc: "2.0", id: request.id, result: { resultType: "complete", tools: [tool] } });
    return sendJson(res, { jsonrpc: "2.0", id: request.id, error: { code: -32601, message: "not found" } }, 404);
  });
  const out = await mkdtemp(join(tmpdir(), "si-rb-mcp-"));
  try {
    const result = await captureMcp({ url: app.origin + "/mcp", outDir: out });
    assert.equal(result.protocolVersion, "2026-07-28");
    assert.equal(result.toolCount, 1);
    assert.equal(result.tools[0].inputSchemaSha256, sha256Hex(tool.inputSchema));
    assert.equal(result.rawExchanges.length, 2);
    const requestBytes = await readFile(resolve(out, "exchanges/002-mcp-tools-list/request.bin"));
    assert.equal(JSON.parse(requestBytes.toString()).method, "tools/list");
    const verification = await verifyEvidence(out);
    assert.equal(verification.outcome, "INTEGRITY_VALID_REVIEW_REQUIRED");
  } finally { await rm(out, { recursive: true, force: true }); await app.close(); }
});

test("A2A capture performs Agent Card discovery and one completed SendMessage", async () => {
  let origin = "";
  const app = await fixtureServer((req, res, body) => {
    if (req.method === "GET" && req.url === "/.well-known/agent-card.json") {
      return sendJson(res, { name: "Fixture A2A", version: "1.0.0", supportedInterfaces: [{ url: origin + "/api/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" }], skills: [{ id: "echo" }] });
    }
    if (req.method === "POST" && req.url === "/api/a2a") {
      assert.equal(req.headers["a2a-version"], "1.0");
      const request = JSON.parse(body.toString("utf8"));
      assert.equal(request.method, "SendMessage");
      assert.equal(request.params.message.parts[0].text.includes("no payment"), true);
      return sendJson(res, { jsonrpc: "2.0", id: request.id, result: { task: { id: "task-fixture-1", contextId: "ctx-1", status: { state: "TASK_STATE_COMPLETED", timestamp: "2026-12-23T00:00:00.000Z" }, history: [{}, {}], artifacts: [{ parts: [{ text: "ack" }] }] } } });
    }
    return sendJson(res, { error: "not found" }, 404);
  });
  origin = app.origin;
  const out = await mkdtemp(join(tmpdir(), "si-rb-a2a-"));
  try {
    const result = await captureA2A({ url: origin + "/api/a2a", cardUrl: origin + "/.well-known/agent-card.json", outDir: out });
    assert.equal(result.protocolVersion, "1.0");
    assert.equal(result.task.state, "TASK_STATE_COMPLETED");
    assert.equal(result.rawExchanges.length, 2);
    const raw = await readFile(resolve(out, "exchanges/002-a2a-send-message/request.bin"), "utf8");
    assert.equal(JSON.parse(raw).method, "SendMessage");
    const verification = await verifyEvidence(out);
    assert.equal(verification.checkedArtifacts, 6);
  } finally { await rm(out, { recursive: true, force: true }); await app.close(); }
});
