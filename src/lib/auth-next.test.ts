import { describe, expect, it } from "vitest";
import { safeNextPath } from "./auth-next";

describe("safeNextPath", () => {
  it.each([
    ["/", "/"],
    ["/founders", "/founders"],
    ["/founders/board?tab=1", "/founders/board?tab=1"],
    ["/dashboard#x", "/dashboard#x"],
    ["/a%2F%2Fb", "/a%2F%2Fb"],
  ])("accepts same-origin relative path %s", (raw, out) => {
    expect(safeNextPath(raw, "/")).toBe(out);
  });

  it.each([
    "//evil.example",
    "//evil.example/path",
    "/\\evil.example",
    "/\\\\evil.example",
    "/a\\b",
    "https://evil.example",
    "http://evil.example/x",
    "javascript:alert(1)",
    "data:text/html,x",
    "evil.example",
    "founders",
    "",
    "/\t/evil.example",
    "/\n/evil.example",
    "/\r/evil.example",
    "/\u0000x",
    "/" + "a".repeat(3000),
  ])("rejects %j", (raw) => {
    expect(safeNextPath(raw, "/")).toBe("/");
  });

  it("falls back for null and undefined, and honours the fallback", () => {
    expect(safeNextPath(null, "/")).toBe("/");
    expect(safeNextPath(undefined, "/founders")).toBe("/founders");
    expect(safeNextPath("//x", "/founders")).toBe("/founders");
  });
});
