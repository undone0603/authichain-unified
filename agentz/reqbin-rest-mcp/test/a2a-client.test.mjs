import test from "node:test";
import assert from "node:assert/strict";
import { validateA2AAgentBaseUrl, executeA2AProbe, executeA2ASendMessage } from "../src/a2a-client.mjs";
import { handleMcpRequest, TOOLS } from "../src/mcp-handler.mjs";
import { executeMcpProbe, validateMcpProbeTargetUrl } from "../src/rest-client.mjs";

const CARD = {
  name: "Partner Agent",
  version: "1.0.0",
  url: "https://partner.example/api/a2a",
  supportedInterfaces: [{ url: "https://partner.example/api/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
  skills: [{ id: "services-inquiry", name: "Services Inquiry" }, { id: "project-intake", name: "Project Intake" }],
  capabilities: { streaming: false, pushNotifications: false },
};
const HOST_ENV = { A2A_ALLOWED_HOSTS: "partner.example" };
const SEND_ENV = { ...HOST_ENV, A2A_SKILL_ALLOWLIST: "partner.example:services-inquiry" };
const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });

test("A2A base URL requires HTTPS and an exact, non-private host allowlist", () => {
  assert.equal(validateA2AAgentBaseUrl("https://partner.example", HOST_ENV).origin, "https://partner.example");
  assert.throws(() => validateA2AAgentBaseUrl("http://partner.example", HOST_ENV), /requires HTTPS/);
  assert.throws(() => validateA2AAgentBaseUrl("https://sub.partner.example", HOST_ENV), /exact A2A_ALLOWED_HOSTS/);
  assert.throws(() => validateA2AAgentBaseUrl("https://partner.example/path", HOST_ENV), /origin only/);
  assert.throws(() => validateA2AAgentBaseUrl("https://127.0.0.1", { A2A_ALLOWED_HOSTS: "127.0.0.1" }), /private\/loopback/);
  assert.throws(() => validateA2AAgentBaseUrl("https://partner.example", {}), /exact A2A_ALLOWED_HOSTS/);
});

test("A2A probe validates same-origin JSONRPC 1.0 card without posting a task", async () => {
  const calls = [];
  const result = await executeA2AProbe({ agentBaseUrl: "https://partner.example" }, HOST_ENV, async (url, init) => {
    calls.push({ url: String(url), init });
    return jsonResponse(CARD);
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].url, "https://partner.example/.well-known/agent-card.json");
  assert.equal(result.agent.endpoint, "https://partner.example/api/a2a");
  assert.deepEqual(result.agent.skills.map((skill) => skill.id), ["services-inquiry", "project-intake"]);
  assert.equal(result.descriptorOnly, true);
  assert.equal(result.taskAccepted, false);
});

test("A2A probe rejects redirects and cross-origin interface URLs", async () => {
  const env = { A2A_ALLOWED_HOSTS: "partner.example,other.example" };
  await assert.rejects(executeA2AProbe({ agentBaseUrl: "https://partner.example" }, env, async () =>
    new Response(null, { status: 302, headers: { Location: "https://other.example/card" } })), /redirects are blocked/);
  const crossOrigin = { ...CARD, supportedInterfaces: [{ url: "https://other.example/api/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" }] };
  await assert.rejects(executeA2AProbe({ agentBaseUrl: "https://partner.example" }, env, async () => jsonResponse(crossOrigin)), /exact origin/);
});

test("A2A send refuses without explicit confirmation and does no network I/O", async () => {
  let calls = 0;
  await assert.rejects(executeA2ASendMessage({ agentBaseUrl: "https://partner.example", skillId: "services-inquiry", text: "Hello" }, SEND_ENV, async () => {
    calls += 1;
    return jsonResponse(CARD);
  }), /Outbound A2A message blocked/);
  assert.equal(calls, 0);
});

test("A2A send requires an advertised skill and separate exact host:skill permission", async () => {
  const payload = {
    agentBaseUrl: "https://partner.example", skillId: "services-inquiry", text: "Read-only capability question",
    confirmExternalSend: true, confirmation: "SEND_ONE_A2A_MESSAGE",
  };
  let posts = 0;
  await assert.rejects(executeA2ASendMessage(payload, { ...HOST_ENV, A2A_SKILL_ALLOWLIST: "" }, async (_url, init) => {
    if (init.method === "POST") posts += 1;
    return jsonResponse(CARD);
  }), /not in the exact A2A_SKILL_ALLOWLIST/);
  assert.equal(posts, 0);
  await assert.rejects(executeA2ASendMessage({ ...payload, skillId: "not-advertised" }, SEND_ENV, async () => jsonResponse(CARD)), /not advertised/);
});

test("A2A send uses A2A 1.0 SendMessage and validates the correlated message response", async () => {
  const calls = [];
  const result = await executeA2ASendMessage({
    agentBaseUrl: "https://partner.example", skillId: "services-inquiry",
    text: "Please describe your published integration services. No intake or purchase request is being made.",
    confirmExternalSend: true, confirmation: "SEND_ONE_A2A_MESSAGE",
  }, SEND_ENV, async (url, init) => {
    calls.push({ url: String(url), init });
    if (init.method === "GET") return jsonResponse(CARD);
    const rpc = JSON.parse(init.body);
    assert.equal(rpc.method, "SendMessage");
    assert.equal(rpc.params.message.role, "ROLE_USER");
    assert.equal(rpc.params.message.metadata.skillId, "services-inquiry");
    assert.equal(init.headers["A2A-Version"], "1.0");
    return jsonResponse({ jsonrpc: "2.0", id: rpc.id, result: { message: { messageId: "response-1", role: "ROLE_AGENT", parts: [{ text: "We offer integration services." }] } } });
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[1].init.method, "POST");
  assert.equal(result.accepted, true);
  assert.equal(result.responseKind, "message");
  assert.equal(result.taskCompleted, false);
  assert.equal(result.externalIntegrationAccepted, false);
});

test("A2A send rejects a mismatched JSON-RPC response id", async () => {
  const payload = {
    agentBaseUrl: "https://partner.example", skillId: "services-inquiry", text: "Hello",
    confirmExternalSend: true, confirmation: "SEND_ONE_A2A_MESSAGE",
  };
  await assert.rejects(executeA2ASendMessage(payload, SEND_ENV, async (_url, init) => {
    if (init.method === "GET") return jsonResponse(CARD);
    return jsonResponse({ jsonrpc: "2.0", id: "wrong-id", result: { message: {} } });
  }), /mismatched request id/);
});

test("MCP tools expose A2A discovery as read-only and sending as separately confirmed", async () => {
  const probe = TOOLS.find((tool) => tool.name === "a2a_probe");
  const send = TOOLS.find((tool) => tool.name === "a2a_send_message");
  assert.equal(probe.annotations.readOnlyHint, true);
  assert.equal(send.annotations.readOnlyHint, false);
  assert.ok(send.inputSchema.required.includes("confirmation"));
  const response = await handleMcpRequest(new Request("https://example.com/mcp", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }));
  const body = await response.json();
  const names = body.result.tools.map((tool) => tool.name);
  assert.ok(names.includes("a2a_probe"));
  assert.ok(names.includes("a2a_send_message"));
});


test("A2A body timeout rejects a complete-looking JSON chunk from an uncooperative stream", async () => {
  let cancelCalled = false;
  let fetchReturnedHeaders = false;
  const started = Date.now();
  await assert.rejects(executeA2AProbe(
    { agentBaseUrl: "https://partner.example", timeoutMs: 500 },
    HOST_ENV,
    async () => {
      const response = new Response(new ReadableStream({
        start(controller) {
          // The bytes form valid JSON, but the stream deliberately never closes.
          // A normal reader.cancel() can resolve the pending read as { done: true }.
          controller.enqueue(new TextEncoder().encode(JSON.stringify(CARD)));
        },
        cancel() {
          cancelCalled = true;
        },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
      fetchReturnedHeaders = true;
      return response;
    },
  ), /aborted|AbortError/i);
  assert.equal(fetchReturnedHeaders, true, "the test must reach body consumption after headers");
  assert.equal(cancelCalled, true, "the stalled body reader must be cancelled on timeout");
  assert.ok(Date.now() - started < 2000, "body timeout should be bounded");
});

test("A2A Agent Card body size is bounded before JSON parsing", async () => {
  await assert.rejects(executeA2AProbe(
    { agentBaseUrl: "https://partner.example" },
    HOST_ENV,
    async () => new Response("{}", {
      status: 200,
      headers: { "Content-Type": "application/json", "Content-Length": "65537" },
    }),
  ), /65536-byte limit/);
});

test("MCP probe uses a separate exact hostname allowlist when configured", () => {
  const env = { MCP_PROBE_ALLOWED_HOSTS: "yariinfotech.com" };
  assert.equal(validateMcpProbeTargetUrl("https://yariinfotech.com/mcp", env).hostname, "yariinfotech.com");
  assert.throws(() => validateMcpProbeTargetUrl("https://evil.example/mcp", env), /exact MCP_PROBE_ALLOWED_HOSTS/);
  assert.throws(() => validateMcpProbeTargetUrl("https://yariinfotech.com:8443/mcp", env), /default HTTPS port/);
  assert.throws(() => validateMcpProbeTargetUrl("https://user@yariinfotech.com/mcp", env), /credentials/);
  assert.throws(() => validateMcpProbeTargetUrl("https://yariinfotech.com/mcp", { MCP_PROBE_ALLOWED_HOSTS: "" }), /exact MCP_PROBE_ALLOWED_HOSTS/);
});

test("MCP probe refuses redirects instead of following a remote endpoint", async () => {
  const calls = [];
  const result = await executeMcpProbe(
    { url: "https://yariinfotech.com/mcp", mode: "tools/list" },
    { MCP_PROBE_ALLOWED_HOSTS: "yariinfotech.com" },
    async (url, init) => {
      calls.push({ url: String(url), init });
      return new Response("redirect", { status: 302, headers: { Location: "https://elsewhere.example/mcp" } });
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.redirect, "manual");
  assert.equal(result.toolsList.status, 302);
});

test("A2A SendMessage body timeout rejects a complete-looking JSON chunk from an uncooperative stream", async () => {
  const payload = {
    agentBaseUrl: "https://partner.example", skillId: "services-inquiry", text: "Hello",
    confirmExternalSend: true, confirmation: "SEND_ONE_A2A_MESSAGE", timeoutMs: 500,
  };
  let posted = false;
  let cancelCalled = false;
  const started = Date.now();
  await assert.rejects(executeA2ASendMessage(payload, SEND_ENV, async (_url, init) => {
    if (init.method === "GET") return jsonResponse(CARD);
    posted = true;
    const request = JSON.parse(init.body);
    const envelope = {
      jsonrpc: "2.0",
      id: request.id,
      result: { message: { messageId: "response-1", role: "ROLE_AGENT", parts: [{ text: "OK" }] } },
    };
    return new Response(new ReadableStream({
      start(controller) {
        // Complete-looking response bytes, but deliberately no stream close.
        controller.enqueue(new TextEncoder().encode(JSON.stringify(envelope)));
      },
      cancel() {
        cancelCalled = true;
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }), /aborted|AbortError/i);
  assert.equal(posted, true, "the test must reach SendMessage response body consumption");
  assert.equal(cancelCalled, true, "the stalled SendMessage body reader must be cancelled on timeout");
  assert.ok(Date.now() - started < 2000, "SendMessage body timeout should be bounded");
});

