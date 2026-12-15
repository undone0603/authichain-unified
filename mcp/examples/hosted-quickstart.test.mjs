import test from "node:test";
import assert from "node:assert/strict";
import { parseJsonRpcResponse } from "./hosted-quickstart.mjs";

test("parses a JSON MCP response", () => {
  const message = { jsonrpc: "2.0", id: 7, result: { tools: [] } };
  assert.deepEqual(parseJsonRpcResponse(JSON.stringify(message), "application/json"), message);
});

test("parses a JSON-RPC message inside an SSE event", () => {
  const message = { jsonrpc: "2.0", id: 8, result: { tools: [{ name: "verify_record" }] } };
  const body = `event: message\ndata: ${JSON.stringify(message)}\n\n`;
  assert.deepEqual(parseJsonRpcResponse(body, "text/event-stream"), message);
});

test("joins multi-line SSE data fields before parsing", () => {
  const message = { jsonrpc: "2.0", id: 9, result: { ok: true } };
  const serialized = JSON.stringify(message);
  const split = Math.floor(serialized.length / 2);
  const body = `data: ${serialized.slice(0, split)}\ndata: ${serialized.slice(split)}\n\n`;
  assert.deepEqual(parseJsonRpcResponse(body, "text/event-stream; charset=utf-8"), message);
});

test("returns null for an empty notification response", () => {
  assert.equal(parseJsonRpcResponse("", "text/event-stream"), null);
});

test("rejects an SSE stream without a JSON-RPC message", () => {
  assert.throws(
    () => parseJsonRpcResponse(": keep-alive\n\nevent: ping\ndata: [DONE]\n\n", "text/event-stream"),
    /did not contain a JSON-RPC message/
  );
});
