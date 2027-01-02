import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { executeMcpReadOnlyEvidence } from "../src/mcp-readonly-evidence.mjs";
import { dispatchToolCall, handleMcpRequest } from "../src/mcp-handler.mjs";

const env = {
  MCP_ISOLATED_READ_ONLY: "true",
  MCP_PROBE_ALLOWED_HOSTS: "yariinfotech.com",
  MCP_PROBE_TARGET_URL: "https://yariinfotech.com/mcp",
  A2A_ALLOWED_HOSTS: "",
  A2A_SKILL_ALLOWLIST: "",
};
const jsonResponse = (data, headers = {}) => new Response(JSON.stringify(data), {
  status: 200,
  headers: { "Content-Type": "application/json", ...headers },
});
const hash = (value) => createHash("sha256").update(value).digest("hex");

test("isolated evidence captures raw initialize/list exchange and SHA-256 hashes", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const rpc = JSON.parse(init.body);
    if (rpc.method === "initialize") {
      return jsonResponse({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Yari", version: "1" } } }, { "Mcp-Session-Id": "read-only-session" });
    }
    if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (rpc.method === "tools/list") {
      assert.equal(init.headers["Mcp-Session-Id"], "read-only-session");
      return jsonResponse({ jsonrpc: "2.0", id: rpc.id, result: { tools: [{ name: "get_services" }, { name: "get_case_studies" }] } });
    }
    throw new Error("unexpected MCP method " + rpc.method);
  };
  const evidence = await executeMcpReadOnlyEvidence(env, fetchImpl);
  assert.equal(evidence.outcome, "OBSERVED");
  assert.deepEqual(evidence.toolNames, ["get_services", "get_case_studies"]);
  assert.equal(evidence.toolCalls, 0);
  assert.equal(evidence.externalTaskSent, false);
  assert.equal(evidence.independentAcceptance, false);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((call) => JSON.parse(call.init.body).method), ["initialize", "notifications/initialized", "tools/list"]);
  for (const step of evidence.steps) {
    assert.match(step.request.sha256, /^[a-f0-9]{64}$/);
    assert.match(step.response.sha256, /^[a-f0-9]{64}$/);
    assert.equal(step.request.sha256, hash(step.request.body));
    assert.equal(step.response.sha256, hash(step.response.body));
  }
  assert.ok(evidence.steps[0].request.body.includes('"initialize"'));
  assert.ok(evidence.steps[2].response.body.includes("get_services"));
});

test("isolated evidence requires a fixed target inside the exact MCP allowlist", async () => {
  let called = false;
  await assert.rejects(executeMcpReadOnlyEvidence({
    ...env,
    MCP_PROBE_TARGET_URL: "https://attacker.example/mcp",
  }, async () => { called = true; return jsonResponse({}); }), /exact MCP_PROBE_ALLOWED_HOSTS/);
  await assert.rejects(executeMcpReadOnlyEvidence({ ...env, MCP_PROBE_ALLOWED_HOSTS: "" }, async () => {
    called = true;
    return jsonResponse({});
  }), /exact MCP_PROBE_ALLOWED_HOSTS/);
  assert.equal(called, false);
});

test("isolated evidence reports redirects as BLOCKED and does not follow them", async () => {
  const calls = [];
  const evidence = await executeMcpReadOnlyEvidence(env, async (url, init) => {
    calls.push({ url, init });
    return new Response("redirect", { status: 302, headers: { Location: "https://attacker.example/mcp" } });
  });
  assert.equal(evidence.outcome, "BLOCKED");
  assert.equal(evidence.reason, "MCP initialize did not return a successful JSON-RPC result");
  assert.equal(evidence.steps[0].response.status, 302);
  assert.equal(evidence.toolCalls, 0);
  assert.equal(evidence.externalTaskSent, false);
  assert.equal(evidence.independentAcceptance, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.redirect, "manual");
});

test("isolated MCP surface lists only mcp_probe and blocks every tool except read-only discovery", async () => {
  const listResponse = await handleMcpRequest(new Request("https://preview.example/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }),
  }), env);
  const list = await listResponse.json();
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ["mcp_probe"]);
  assert.equal(list.result.tools[0].annotations.readOnlyHint, true);
  await assert.rejects(dispatchToolCall("a2a_send_message", {}, env), /only permits read-only MCP discovery/);
  await assert.rejects(dispatchToolCall("mcp_probe", { url: env.MCP_PROBE_TARGET_URL, mode: "tools/call" }, env), /blocks MCP tools\/call/);
});
