import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const auth = { Authorization: "Bearer test-mcp-secret", "Content-Type": "application/json" };
const env = { MCP_BEARER_TOKEN: "test-mcp-secret", APPVEYOR_API_TOKEN: "test-appveyor-secret" };
const rpc = (method, params = {}, id = 1) => new Request("https://bridge.example/mcp", {
  method: "POST", headers: auth, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
});

test("health endpoint is public and does not reveal secret configuration", async () => {
  const response = await worker.fetch(new Request("https://bridge.example/health"), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: "authichain-appveyor-bridge" });
});

test("MCP endpoint rejects missing or incorrect bearer token", async () => {
  const request = new Request("https://bridge.example/mcp", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal((await worker.fetch(request, env)).status, 401);
});

test("raw token without Bearer scheme is rejected", async () => {
  const request = new Request("https://bridge.example/mcp", {
    method: "POST",
    headers: { Authorization: "test-mcp-secret", "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal((await worker.fetch(request, env)).status, 401);
});

test("initialize advertises a stateless tools server", async () => {
  const response = await worker.fetch(rpc("initialize"), env);
  const body = await response.json();
  assert.equal(body.result.serverInfo.name, "authichain-appveyor-bridge");
  assert.ok(body.result.capabilities.tools);
});

test("tools/list exposes only status and encryption probe tools", async () => {
  const response = await worker.fetch(rpc("tools/list"), env);
  const body = await response.json();
  assert.deepEqual(body.result.tools.map((tool) => tool.name), [
    "appveyor_token_status", "appveyor_encrypt_probe",
  ]);
});

test("token status reveals presence only", async () => {
  const response = await worker.fetch(rpc("tools/call", { name: "appveyor_token_status" }), env);
  const body = await response.json();
  assert.match(body.result.content[0].text, /APPVEYOR_TOKEN_CONFIGURED=true/);
  assert.doesNotMatch(JSON.stringify(body), /test-appveyor-secret/);
});

test("encryption probe sends bearer auth but never returns response body", async (t) => {
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return new Response("encrypted-test-value", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await worker.fetch(rpc("tools/call", { name: "appveyor_encrypt_probe" }), env);
  const body = await response.json();
  const output = body.result.content[0].text;
  assert.equal(captured.url, "https://ci.appveyor.com/api/account/encrypt");
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers.Authorization, "Bearer test-appveyor-secret");
  assert.match(captured.options.body, /AUTHICHAIN_PROBE_/);
  assert.match(output, /ENCRYPTION_PROBE=PASS HTTP_STATUS=200/);
  assert.match(output, /RESPONSE_SHA256=[a-f0-9]{64}/);
  assert.doesNotMatch(JSON.stringify(body), /encrypted-test-value|test-appveyor-secret|AUTHICHAIN_PROBE_/);
});

test("oversized upstream response is rejected without returning its body", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("x".repeat(16_385), { status: 200 });
  t.after(() => { globalThis.fetch = originalFetch; });
  const response = await worker.fetch(rpc("tools/call", { name: "appveyor_encrypt_probe" }), env);
  const body = await response.json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /OVERSIZED_RESPONSE/);
  assert.doesNotMatch(JSON.stringify(body), /x{100}/);
});

test("encryption probe fails closed when token is absent", async () => {
  const response = await worker.fetch(rpc("tools/call", { name: "appveyor_encrypt_probe" }), {
    MCP_BEARER_TOKEN: "test-mcp-secret",
  });
  const body = await response.json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /APPVEYOR_TOKEN_CONFIGURED=false/);
});

test("non-200 AppVeyor response is reported without response body", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("sensitive upstream detail", { status: 403 });
  t.after(() => { globalThis.fetch = originalFetch; });
  const response = await worker.fetch(rpc("tools/call", { name: "appveyor_encrypt_probe" }), env);
  const body = await response.json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /HTTP_STATUS=403/);
  assert.doesNotMatch(JSON.stringify(body), /sensitive upstream detail/);
});

test("unknown MCP method is rejected", async () => {
  const response = await worker.fetch(rpc("unknown/method"), env);
  assert.equal(response.status, 404);
});
