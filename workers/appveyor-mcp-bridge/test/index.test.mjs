import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const token = "test-mcp-secret";
const env = { MCP_BEARER_TOKEN: token };
const rpc = (method, params = {}, id = 1) => new Request("https://bridge.example/mcp", { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });

test("health is public and reveals no configuration", async () => {
  const r = await worker.fetch(new Request("https://bridge.example/health"), {});
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, service: "authichain-appveyor-bridge" });
});
test("MCP requires its independent bearer secret", async () => {
  const r = await worker.fetch(new Request("https://bridge.example/mcp", { method: "POST", body: "{}" }), env);
  assert.equal(r.status, 401);
});
test("valid Bearer scheme is accepted and raw or malformed schemes are rejected", async () => {
  const good = await worker.fetch(rpc("tools/list"), env);
  assert.equal(good.status, 200);
  const bad = new Request("https://bridge.example/mcp", { method: "POST", headers: { Authorization: token, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal((await worker.fetch(bad, env)).status, 401);
});
test("tools/list exposes exactly two read-only tools", async () => {
  const r = await worker.fetch(rpc("tools/list"), env);
  const names = (await r.json()).result.tools.map((x) => x.name);
  assert.deepEqual(names, ["appveyor_project_status", "appveyor_build_log"]);
});
test("project status uses fixed anonymous GET and returns whitelisted metadata", async (t) => {
  const original = globalThis.fetch; let seen;
  globalThis.fetch = async (url, options) => { seen = { url, options }; return Response.json({ build: { buildId: 55341782, version: "1.0.155", branch: "main", commitId: "abc123", status: "success", jobs: [{ jobId: "vn2v8xjt2wqu2fxv", name: "Ubuntu", status: "success", secret: "nope" }] } }); };
  t.after(() => { globalThis.fetch = original; });
  const r = await worker.fetch(rpc("tools/call", { name: "appveyor_project_status" }), env);
  const body = await r.json();
  assert.equal(seen.url, "https://ci.appveyor.com/api/projects/undone0603/authichain-unified");
  assert.equal(seen.options.method, "GET");
  assert.equal(seen.options.headers.Authorization, undefined);
  assert.equal(body.result.isError, undefined);
  const data = JSON.parse(body.result.content[0].text);
  assert.equal(data.build.buildId, 55341782);
  assert.equal(data.build.jobs[0].jobId, "vn2v8xjt2wqu2fxv");
  assert.equal(JSON.stringify(data).includes("nope"), false);
});
test("build log uses fixed anonymous GET with validated jobId", async (t) => {
  const original = globalThis.fetch; let seen;
  globalThis.fetch = async (url, options) => { seen = { url, options }; return new Response("harmless build output", { status: 200 }); };
  t.after(() => { globalThis.fetch = original; });
  const r = await worker.fetch(rpc("tools/call", { name: "appveyor_build_log", arguments: { jobId: "vn2v8xjt2wqu2fxv" } }), env);
  const body = await r.json();
  assert.equal(seen.url, "https://ci.appveyor.com/api/buildjobs/vn2v8xjt2wqu2fxv/log");
  assert.equal(seen.options.method, "GET");
  assert.equal(seen.options.headers.Authorization, undefined);
  assert.match(body.result.content[0].text, /harmless build output/);
});
test("invalid job IDs are rejected before network access", async () => {
  const r = await worker.fetch(rpc("tools/call", { name: "appveyor_build_log", arguments: { jobId: "../account/encrypt" } }), env);
  const body = await r.json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /jobId must be/);
});
test("logs larger than 64 KiB are rejected", async (t) => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response("x".repeat(65_537), { status: 200 });
  t.after(() => { globalThis.fetch = original; });
  const r = await worker.fetch(rpc("tools/call", { name: "appveyor_build_log", arguments: { jobId: "abc123" } }), env);
  const body = await r.json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /64 KiB/);
});
test("upstream failures are reported without response body", async (t) => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response("private upstream detail", { status: 403 });
  t.after(() => { globalThis.fetch = original; });
  const r = await worker.fetch(rpc("tools/call", { name: "appveyor_project_status" }), env);
  const body = await r.json();
  assert.equal(body.result.isError, true);
  assert.doesNotMatch(JSON.stringify(body), /private upstream detail/);
});
test("unknown methods are rejected", async () => {
  const r = await worker.fetch(rpc("build/cancel"), env);
  assert.equal(r.status, 404);
});
