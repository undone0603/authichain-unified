import { describe, expect, it } from "vitest";
import { isMcpHandshake, MCP_HANDSHAKE_METHODS } from "./handshake";

describe("isMcpHandshake", () => {
  it("accepts only the fixed protocol methods", () => {
    for (const method of MCP_HANDSHAKE_METHODS) {
      expect(isMcpHandshake(method)).toBe(true);
    }
    expect(MCP_HANDSHAKE_METHODS).toEqual([
      "initialize",
      "notifications/initialized",
    ]);
  });

  it("rejects tool calls, list, and anything not on the list", () => {
    for (const method of [
      "tools/call",
      "tools/list",
      "initialize ",
      "INITIALIZE",
      "notifications/initialized/extra",
      "",
      null,
      undefined,
      1,
      { method: "initialize" },
    ]) {
      expect(isMcpHandshake(method)).toBe(false);
    }
  });
});
