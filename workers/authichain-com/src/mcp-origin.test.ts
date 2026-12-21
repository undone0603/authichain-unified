import { describe, expect, it } from "vitest";
import { tryHandleMcp } from "./mcp-routes";
import { tryHandleMcpFree } from "./mcp-free-routes";
describe.each([
  { path: "/mcp", handler: tryHandleMcp },
  { path: "/api/mcp", handler: tryHandleMcp },
  { path: "/mcp/free", handler: tryHandleMcpFree },
])("MCP Origin $path", ({ path, handler }) => {
  it.each(["https://example.invalid", "null", "http://authichain.com", "https://authichain.com.evil.invalid", "https://authichain.com:8443"])("allows browser origin %s without treating it as authentication", async origin => {
    for (const method of ["GET", "POST", "OPTIONS", "HEAD"]) {
      const res = await handler(new Request("https://authichain.com" + path, { method, headers: { Origin: origin }, body: method === "POST" ? "bad json" : undefined }));
      expect(res?.status).not.toBe(403);
      expect(res?.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    }
  });
  it.each([undefined, "https://authichain.com", "https://authichain.govchain.us"])("allows %s", async origin => {
    const res = await handler(new Request("https://authichain.com" + path, { method: "POST", headers: origin ? { Origin: origin } : {}, body: JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"}) }));
    expect(res?.status).toBe(200);
    expect(res?.headers.get("Access-Control-Allow-Origin")).toBe(origin ?? null);
  });
});

const PAID_VERIFY_PROOF = Buffer.from(JSON.stringify({
  scheme: "exact",
  network: "base",
  payer: "0x1234567890abcdef1234567890abcdef12345678",
  amount: "50000",
  validBefore: String(Math.floor(Date.now() / 1000) + 600),
  signature: "0xdead",
})).toString("base64");

const VALID_SEAL_ID = "5bd8f022-eab5-4bd0-9cf7-6f08fbc0384a";

function verifyBody(args: Record<string, unknown>): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "verify", arguments: args },
  });
}

function paidVerifyRequest(
  path: string,
  origin: string,
  withProof: boolean,
  args: Record<string, unknown> = { sealId: VALID_SEAL_ID },
): Request {
  const headers = new Headers({ "content-type": "application/json", Origin: origin });
  if (withProof) headers.set("x-payment", PAID_VERIFY_PROOF);
  return new Request("https://authichain.com" + path, {
    method: "POST",
    headers,
    body: verifyBody(args),
  });
}

function replayStoreSpy() {
  const values = new Map<string, string>();
  const reads: string[] = [];
  const writes: string[] = [];
  return {
    reads,
    writes,
    get: async (key: string) => { reads.push(key); return values.get(key) ?? null; },
    put: async (key: string, value: string) => { writes.push(key); values.set(key, value); },
    delete: async (key: string) => { values.delete(key); },
  };
}

describe("MCP Origin × paid verification boundary", () => {
  it.each(["/mcp", "/api/mcp"])("trusted Origin without payment proof remains unpaid on %s", async path => {
    let verificationCalls = 0;
    const response = await tryHandleMcp(
      paidVerifyRequest(path, "https://authichain.com", false, {}),
      { X402_PAY_TO: "0xabc0000000000000000000000000000000000001" },
      { fetch: async () => { verificationCalls += 1; return new Response("unexpected"); } }
    );
    expect(response?.status).toBe(402);
    expect(response?.headers.get("PAYMENT-REQUIRED")).toBeTruthy();
    expect(verificationCalls).toBe(0);
  });

  it("keeps an external browser Origin unpaid when no payment proof is supplied", async () => {
    let verificationCalls = 0;
    const response = await tryHandleMcp(
      paidVerifyRequest("/mcp", "https://tester.example", false, {}),
      { X402_PAY_TO: "0xabc0000000000000000000000000000000000001" },
      { fetch: async () => { verificationCalls += 1; return new Response("unexpected"); } }
    );
    expect(response?.status).toBe(402);
    expect(response?.headers.get("Access-Control-Allow-Origin")).toBe("https://tester.example");
    expect(verificationCalls).toBe(0);
  });

  it("answers an external browser preflight without touching replay state", async () => {
    const replay = replayStoreSpy();
    const response = await tryHandleMcp(
      new Request("https://authichain.com/api/mcp", {
        method: "OPTIONS",
        headers: { Origin: "https://tester.example", "Access-Control-Request-Method": "POST" },
      }),
      { X402_REPLAY_KV: replay }
    );
    expect(response?.status).toBe(204);
    expect(response?.headers.get("Access-Control-Allow-Origin")).toBe("https://tester.example");
    expect(response?.headers.get("Access-Control-Allow-Headers")).toContain("MCP-Protocol-Version");
    expect(replay.reads).toEqual([]);
    expect(replay.writes).toEqual([]);
  });

  it("preserves trusted-Origin paid settlement response headers", async () => {
    const replay = replayStoreSpy();
    let verificationCalls = 0;
    const response = await tryHandleMcp(
      paidVerifyRequest("/mcp", "https://authichain.com", true),
      {
        X402_PAY_TO: "0xabc0000000000000000000000000000000000001",
        X402_REPLAY_KV: replay,
      },
      {
        fetch: async () => {
          verificationCalls += 1;
          return new Response(JSON.stringify({ verified: false, subject: "AC-1" }), {
            status: 200,
            headers: { "PAYMENT-RESPONSE": "settled" },
          });
        },
      }
    );
    expect(response?.status).toBe(200);
    expect(response?.headers.get("PAYMENT-RESPONSE")).toBe("settled");
    expect(response?.headers.get("Access-Control-Allow-Origin")).toBe("https://authichain.com");
    expect(verificationCalls).toBe(1);
    expect(replay.writes.length).toBeGreaterThan(0);
  });
});
