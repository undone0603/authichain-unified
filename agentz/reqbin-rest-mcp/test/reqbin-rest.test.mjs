import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { validateTargetUrl, executeHttpRequest, executeMcpProbe, executeBatchHealthCheck } from "../src/rest-client.mjs";
import { handleMcpRequest } from "../src/mcp-handler.mjs";
import {
  RemoteMcpClient,
  RemoteMcpError,
  executeAuthichainNegotiate,
  executeRemoteMcpCall,
  AUTHICHAIN_NEGOTIATE_TOOL,
} from "../src/remote-mcp-client.mjs";

test("validateTargetUrl blocks http:// and private/loopback IPs by default", () => {
  assert.throws(() => validateTargetUrl("http://example.com"), /Blocked protocol/);
  assert.throws(() => validateTargetUrl("https://127.0.0.1/mcp"), /Blocked private\/loopback/);
  assert.throws(() => validateTargetUrl("https://169.254.169.254/latest/meta-data"), /Blocked private\/loopback/);
  assert.throws(() => validateTargetUrl("https://localhost:3099/"), /Blocked private\/loopback/);
  assert.doesNotThrow(() => validateTargetUrl("https://signal.authichain.com/mcp"));
});

test("executeHttpRequest, mcp_probe, batch_health_check, and handleMcpRequest work end-to-end", async () => {
  const mockServer = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "secret=abc" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && req.url === "/mcp") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const rpc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { echoedMethod: rpc.method } }));
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const { port } = mockServer.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = { ALLOW_INSECURE_HTTP: "true", REQBIN_ALLOWLIST: "127.0.0.1", REQBIN_BEARER_TOKEN: "test-secret" };

  try {
    const httpRes = await executeHttpRequest({ method: "GET", url: `${baseUrl}/health` }, env);
    assert.equal(httpRes.status, 200);
    assert.deepEqual(httpRes.json, { ok: true });
    assert.equal(httpRes.headers["set-cookie"], "[REDACTED]");

    const probeRes = await executeMcpProbe({ url: `${baseUrl}/mcp`, mode: "initialize" }, env);
    assert.equal(probeRes.initialize.status, 200);
    assert.equal(probeRes.initialize.json.result.echoedMethod, "initialize");

    const batchRes = await executeBatchHealthCheck({ urls: [`${baseUrl}/health`, `${baseUrl}/missing`] }, env);
    assert.equal(batchRes.total, 2);
    assert.equal(batchRes.healthy, 1);

    const unauthRes = await handleMcpRequest(new Request("https://example.com/mcp", { method: "GET" }), env);
    assert.equal(unauthRes.status, 401);

    const authGet = await handleMcpRequest(
      new Request("https://example.com/mcp", {
        method: "GET",
        headers: { Authorization: "Bearer test-secret" },
      }),
      env,
    );
    assert.equal(authGet.status, 200);
    const meta = await authGet.json();
    assert.equal(meta.serverInfo.name, "reqbin-rest");

    const callRes = await handleMcpRequest(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { Authorization: "Bearer test-secret", "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "http_request", arguments: { method: "GET", url: `${baseUrl}/health` } },
        }),
      }),
      env,
    );
    assert.equal(callRes.status, 200);
    const callJson = await callRes.json();
    const inner = JSON.parse(callJson.result.content[0].text);
    assert.equal(inner.status, 200);
  } finally {
    mockServer.close();
  }
});


test("RemoteMcpClient performs a versioned Streamable HTTP handshake and read-only tool call", async () => {
  const calls = [];
  const fetchImpl = async (_url, init) => {
    const rpc = JSON.parse(init.body);
    calls.push({ rpc, headers: new Headers(init.headers) });
    if (rpc.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    let result;
    if (rpc.method === "initialize") {
      result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "peer", version: "1.0" } };
    } else if (rpc.method === "tools/list") {
      result = { tools: [{ name: "echo", annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: { type: "object" } }] };
    } else if (rpc.method === "tools/call") {
      result = { content: [{ type: "text", text: "ok" }] };
    } else {
      throw new Error("unexpected method " + rpc.method);
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Mcp-Session-Id": "session-1" },
    });
  };
  const client = new RemoteMcpClient("https://peer.example/mcp", {
    env: { REQBIN_ALLOWLIST: "peer.example" },
    fetchImpl,
  });
  const handshake = await client.initialize();
  assert.equal(handshake.serverInfo.name, "peer");
  const tools = await client.listTools();
  assert.equal(tools[0].name, "echo");
  const called = await client.callTool("echo", { text: "hello" });
  assert.equal(called.content[0].text, "ok");
  assert.equal(calls[2].headers.get("MCP-Protocol-Version"), "2025-06-18");
  assert.equal(calls[2].headers.get("Mcp-Session-Id"), "session-1");
  assert.equal(calls[3].headers.get("Mcp-Session-Id"), "session-1");
});

test("RemoteMcpClient rejects unallowlisted hosts, mismatched ids, and unsafe tools", async () => {
  assert.throws(
    () => new RemoteMcpClient("https://unlisted.example/mcp", { env: {} }),
    (error) => error instanceof RemoteMcpError && error.code === "host_not_allowlisted",
  );
  const badIdFetch = async (_url, init) => {
    const rpc = JSON.parse(init.body);
    return new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: rpc.id + 1,
      result: { protocolVersion: "2025-06-18", serverInfo: { name: "bad", version: "1" } },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const badId = new RemoteMcpClient("https://peer.example/mcp", {
    env: { REQBIN_ALLOWLIST: "peer.example" },
    fetchImpl: badIdFetch,
  });
  await assert.rejects(badId.initialize(), (error) => error.code === "rpc_response_mismatch");

  const unsafeFetch = async (_url, init) => {
    const rpc = JSON.parse(init.body);
    if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
    const result = rpc.method === "initialize"
      ? { protocolVersion: "2025-06-18", serverInfo: { name: "peer", version: "1" } }
      : rpc.method === "tools/list"
        ? { tools: [{ name: "write", annotations: { readOnlyHint: false, destructiveHint: true } }] }
        : { content: [] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const unsafe = new RemoteMcpClient("https://peer.example/mcp", {
    env: { REQBIN_ALLOWLIST: "peer.example" },
    fetchImpl: unsafeFetch,
  });
  await unsafe.initialize();
  await assert.rejects(unsafe.callTool("write"), (error) => error.code === "tool_not_read_only");
});

test("authichain_negotiate is an advertised callable action with a quote-only boundary", async () => {
  assert.equal(AUTHICHAIN_NEGOTIATE_TOOL.name, "authichain_negotiate");
  const fetchImpl = async (_url, init) => {
    const rpc = JSON.parse(init.body);
    if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
    let result;
    if (rpc.method === "initialize") {
      result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "authichain-mcp-server", version: "test" } };
    } else if (rpc.method === "tools/list") {
      result = { tools: [{
        name: "negotiate",
        annotations: { readOnlyHint: true, destructiveHint: false },
        inputSchema: { type: "object", properties: { service: { type: "string" } } },
      }] };
    } else if (rpc.method === "tools/call") {
      assert.equal(rpc.params.name, "negotiate");
      assert.equal(rpc.params.arguments.mode, "quote_only");
      assert.equal(rpc.params.arguments.currency, "USD");
      result = { structuredContent: {
        service: "verify_record",
        mode: "quote_only",
        price_usd: 0,
        binding: false,
        accepted: false,
        payment_authorized: false,
        settled: false,
        side_effects: false,
      } };
    } else {
      throw new Error("unexpected method " + rpc.method);
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const result = await executeAuthichainNegotiate({ service: "verify_record", max_budget_usd: 0 }, { fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.quote.price_usd, 0);
  assert.equal(result.payment_authorized, false);
  assert.equal(result.commercial_acceptance, "NOT_ASSERTED");
  await assert.rejects(
    executeAuthichainNegotiate({ service: "verify_record", execute: true }, { fetchImpl }),
    (error) => error.code === "invalid_arguments",
  );
});


test("remote_mcp_call is a callable generic tool and keeps invocation read-only", async () => {
  const methods = [];
  const fetchImpl = async (_url, init) => {
    const rpc = JSON.parse(init.body);
    methods.push(rpc.method);
    if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
    const result = rpc.method === "initialize"
      ? { protocolVersion: "2025-06-18", serverInfo: { name: "generic-peer", version: "1" } }
      : { tools: [{ name: "read_status", annotations: { readOnlyHint: true, destructiveHint: false } }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const result = await executeRemoteMcpCall({
    endpoint: "https://peer.example/mcp",
    mode: "full",
  }, {
    env: { REQBIN_ALLOWLIST: "peer.example" },
    fetchImpl,
  });
  assert.equal(result.invocation_boundary, "READ_ONLY_TOOLS_ONLY");
  assert.deepEqual(methods, ["initialize", "notifications/initialized", "tools/list"]);
  await assert.rejects(
    executeRemoteMcpCall({ endpoint: "https://unlisted.example/mcp" }, { env: {}, fetchImpl }),
    (error) => error.code === "host_not_allowlisted",
  );
  const listing = await handleMcpRequest(new Request("https://local.example/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/list", params: {} }),
  }));
  const tools = (await listing.json()).result.tools.map(tool => tool.name);
  assert.ok(tools.includes("remote_mcp_call"));
  assert.ok(tools.includes("authichain_negotiate"));
});
