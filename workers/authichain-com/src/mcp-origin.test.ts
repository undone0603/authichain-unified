import { describe, expect, it } from "vitest";
import { tryHandleMcp } from "./mcp-routes";
import { tryHandleMcpFree } from "./mcp-free-routes";
describe.each([
  { path: "/mcp", handler: tryHandleMcp },
  { path: "/api/mcp", handler: tryHandleMcp },
  { path: "/mcp/free", handler: tryHandleMcpFree },
])("MCP Origin $path", ({ path, handler }) => {
  it.each(["https://example.invalid", "null", "http://authichain.com", "https://authichain.com.evil.invalid", "https://authichain.com:8443"])("rejects %s", async origin => {
    for (const method of ["GET", "POST", "OPTIONS", "HEAD"]) {
      const res = await handler(new Request("https://authichain.com" + path, { method, headers: { Origin: origin }, body: method === "POST" ? "bad json" : undefined }));
      expect(res?.status).toBe(403);
      expect(res?.headers.get("Access-Control-Allow-Origin")).toBeNull();
    }
  });
  it.each([undefined, "https://authichain.com", "https://authichain.govchain.us"])("allows %s", async origin => {
    const res = await handler(new Request("https://authichain.com" + path, { method: "POST", headers: origin ? { Origin: origin } : {}, body: JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"}) }));
    expect(res?.status).toBe(200);
    expect(res?.headers.get("Access-Control-Allow-Origin")).toBe(origin ?? null);
  });
});
