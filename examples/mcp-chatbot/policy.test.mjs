import test from "node:test";
import assert from "node:assert/strict";
import { formatConversation, selectAllowedTools } from "./policy.mjs";

const tools = [
  { name: "lookup", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
  { name: "charge", annotations: { readOnlyHint: false }, inputSchema: { type: "object", properties: {} } },
];

test("only explicitly allowlisted read-only MCP tools are selected", () => {
  assert.deepEqual(selectAllowedTools(tools, ["lookup"]).map((tool) => tool.name), ["lookup"]);
});

test("missing configured tools fail closed", () => {
  assert.throws(() => selectAllowedTools(tools, ["not-present"]), /configured_mcp_tools_missing/);
});

test("write or unannotated tools are rejected even if allowlisted", () => {
  assert.throws(() => selectAllowedTools(tools, ["charge"]), /not_declared_read_only/);
  assert.throws(
    () => selectAllowedTools([{ name: "unknown", inputSchema: { type: "object" } }], ["unknown"]),
    /not_declared_read_only/,
  );
});

test("an empty allowlist is rejected", () => {
  assert.throws(() => selectAllowedTools(tools, []), /explicit_mcp_tool_allowlist_required/);
});

test("conversation prompt keeps only user and assistant text", () => {
  assert.equal(
    formatConversation([
      { role: "user", content: "Hello" },
      { role: "tool", content: "ignored" },
      { role: "assistant", content: "Hi" },
    ]),
    "USER: Hello\n\nASSISTANT: Hi",
  );
});

test("empty conversations are rejected", () => {
  assert.throws(() => formatConversation([]), /conversation_message_required/);
});
