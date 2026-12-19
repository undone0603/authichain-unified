import { describe, expect, it } from "vitest";
import {
  isMcpHandshake,
  mcpAccessError,
  MCP_HANDSHAKE_METHODS,
} from "./handshake";

describe("mcpAccessError", () => {
  it("rejects a missing key before any method is considered", () => {
    expect(mcpAccessError(null, null)).toBe("X-API-Key required");
    expect(mcpAccessError("", "user-1")).toBe("X-API-Key required");
  });

  it("rejects a key that did not resolve to a user", () => {
    expect(mcpAccessError("qron_present", null)).toBe(
      "Invalid or inactive API Key",
    );
  });

  it("allows a resolved user and does not take a method", () => {
    expect(mcpAccessError("qron_present", "user-1")).toBeNull();
  });
});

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
