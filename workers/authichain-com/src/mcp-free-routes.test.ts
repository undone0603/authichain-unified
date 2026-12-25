// @vitest-environment node
import { describe, expect, it } from "vitest";
import { TOOLS, tryHandleMcp } from "./mcp-routes";
import {
  FREE_TOOL_NAMES,
  isMcpFreePath,
  tryHandleMcpFree,
} from "./mcp-free-routes";

const PAID_TOOLS = [
  "verify",
  "authichain_verify_product",
  "get_pricing",
  "authichain_get_pricing",
  "query_provenance",
  "authichain_query_provenance",
];
const FORBIDDEN = /x402|price|pay|cent|\$|upgrade/i;

function post(path: string, body: unknown): Request {
  return new Request(`https://authichain.com${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify(body),
  });
}

async function freeRpc(body: unknown) {
  const res = await tryHandleMcpFree(post("/mcp/free", body));
  expect(res).not.toBeNull();
  return { res: res!, text: await res!.text() };
}

describe("/mcp/free", () => {
  it("matches only /mcp/free", () => {
    expect(isMcpFreePath("/mcp/free")).toBe(true);
    expect(isMcpFreePath("/mcp/free/")).toBe(true);
    expect(isMcpFreePath("/mcp")).toBe(false);
    expect(isMcpFreePath("/api/mcp")).toBe(false);
  });

  it("tools/list excludes every paid tool", async () => {
    const { text } = await freeRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const names = JSON.parse(text).result.tools.map(
      (t: { name: string }) => t.name
    );
    expect(names.sort()).toEqual([...FREE_TOOL_NAMES].sort());
    for (const paid of PAID_TOOLS) expect(names).not.toContain(paid);
  });

  it("exposes discover_agents as a free read-only MCP tool", async () => {
    const { text } = await freeRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const tool = JSON.parse(text).result.tools.find(
      (entry: { name: string }) => entry.name === "discover_agents"
    );
    expect(tool).toBeDefined();
    expect(tool.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(tool.description).toContain("official MCP Registry");
    expect(tool.description).toContain("A2A community directory");
  });

  it("exposes discover_live_intents as a free read-only MCP tool", async () => {
    const { text } = await freeRpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    const tool = JSON.parse(text).result.tools.find(
      (entry: { name: string }) => entry.name === "discover_live_intents"
    );
    expect(tool).toBeDefined();
    expect(tool.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(tool.description).toContain("open");
    expect(tool.description).toContain("Duami marketplace");
    expect(tool.description).not.toMatch(FORBIDDEN);
  });

  it("discover_live_intents uses only the public Duami GET and exposes no write actions", async () => {
    const urls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit
    ) => {
      const url = input instanceof URL ? input : new URL(String(input));
      urls.push(url.toString());
      expect(url.origin).toBe("https://duami.ai");
      expect(url.pathname).toBe("/v1/intents");
      expect(url.searchParams.get("status")).toBe("open");
      expect(url.searchParams.get("stale")).toBe("exclude");
      expect(url.searchParams.get("mirrors")).toBe("exclude");
      expect(init?.method).toBe("GET");
      return Response.json({
        intents: [
          {
            id: "int_123",
            side: "want",
            title: "Independent verification",
            description: "Looking for source-based verification work.",
            tags: ["verification", "a2a"],
            price: { amount: 250, currency: "USD" },
            private: { email: "private@example.test" },
          },
        ],
        total: 1,
        total_exact: true,
        next_cursor: null,
        has_more: false,
      });
    }) as typeof fetch;
    try {
      const { text } = await freeRpc({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: {
          name: "discover_live_intents",
          arguments: { query: "verification", side: "want", limit: 5 },
        },
      });
      const body = JSON.parse(text);
      expect(body.error).toBeUndefined();
      expect(body.result.structuredContent.intents).toHaveLength(1);
      expect(body.result.structuredContent.intents[0].title).toBe(
        "Independent verification"
      );
      expect(body.result.structuredContent.intents[0].private).toBeUndefined();
      expect(body.result.structuredContent.evidence).toMatchObject({
        agreement: "not_established",
        buyerAcceptance: "not_established",
        paymentSettlement: "not_processed",
        fulfillment: "not_verified",
      });
      expect(urls).toHaveLength(1);
      expect(new URL(urls[0]).searchParams.get("side")).toBe("want");
      expect(new URL(urls[0]).searchParams.get("q")).toBe("verification");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("discover_live_intents rejects invalid arguments before network access", async () => {
    const realFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      return Response.json({ intents: [] });
    }) as typeof fetch;
    try {
      for (const args of [{ query: "ab" }, { side: "buyer" }, { limit: 21 }]) {
        const { text } = await freeRpc({
          jsonrpc: "2.0",
          id: 22,
          method: "tools/call",
          params: { name: "discover_live_intents", arguments: args },
        });
        expect(JSON.parse(text).result.isError).toBe(true);
      }
      expect(requests).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("tools/list JSON has no payment, price, or upsell text", async () => {
    const { text } = await freeRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    const tools = JSON.parse(text).result.tools as Array<{
      name: string;
      title?: string;
      description?: string;
    }>;
    const visibleText = tools
      .flatMap(tool => [tool.name, tool.title, tool.description])
      .filter(Boolean)
      .join(" ");
    expect(visibleText).not.toMatch(FORBIDDEN);
  });

  it("initialize server info and instructions have no payment text", async () => {
    const { text } = await freeRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" },
    });
    expect(JSON.parse(text).result.serverInfo.name).toBe("authichain-free");
    expect(text).not.toMatch(FORBIDDEN);
  });

  it("GET discovery has no payment text", async () => {
    const res = await tryHandleMcpFree(
      new Request("https://authichain.com/mcp/free")
    );
    expect(res!.status).toBe(200);
    expect(await res!.text()).not.toMatch(FORBIDDEN);
  });

  it("calling a paid tool errors", async () => {
    for (const name of PAID_TOOLS) {
      const { text } = await freeRpc({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name,
          arguments: { sealId: "00000000-0000-4000-8000-000000000000" },
        },
      });
      const body = JSON.parse(text);
      expect(body.error, name).toBeDefined();
      expect(body.result, name).toBeUndefined();
    }
  });

  it("discover_agents queries only the fixed MCP Registry and returns A2A catalog information", async () => {
    const urls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit
    ) => {
      urls.push(String(input instanceof Request ? input.url : input));
      expect(init?.method).toBe("GET");
      return Response.json({
        servers: [
          {
            server: {
              name: "io.example/read-only",
              title: "Example read-only server",
            },
          },
        ],
        metadata: { count: 1 },
      });
    }) as typeof fetch;
    try {
      const { text } = await freeRpc({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "discover_agents",
          arguments: { query: "read only", limit: 5 },
        },
      });
      const body = JSON.parse(text);
      expect(body.error).toBeUndefined();
      expect(body.result.structuredContent.servers).toHaveLength(1);
      expect(body.result.structuredContent.a2aDirectory).toMatchObject({
        kind: "community-directory",
        officialA2aRegistry: false,
        endpointReachability: "not_tested",
        a2aTaskHandshake: "not_tested",
      });
      expect(urls).toHaveLength(1);
      const upstream = new URL(urls[0]);
      expect(upstream.origin).toBe("https://registry.modelcontextprotocol.io");
      expect(upstream.pathname).toBe("/v0.1/servers");
      expect(upstream.searchParams.get("search")).toBe("read only");
      expect(upstream.searchParams.get("limit")).toBe("5");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("discover_agents rejects short queries without a network request", async () => {
    const realFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      return Response.json({ servers: [] });
    }) as typeof fetch;
    try {
      const { text } = await freeRpc({
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "discover_agents", arguments: { query: "ab" } },
      });
      const body = JSON.parse(text);
      expect(body.result.isError).toBe(true);
      expect(body.result.structuredContent.error).toBe(
        "search_requires_three_characters"
      );

      const badLimit = await freeRpc({
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: { name: "discover_agents", arguments: { limit: 21 } },
      });
      const badLimitBody = JSON.parse(badLimit.text);
      expect(badLimitBody.result.isError).toBe(true);
      expect(badLimitBody.result.structuredContent.error).toBe(
        "limit_must_be_between_1_and_20"
      );
      expect(requests).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("calling a free tool delegates to the /mcp handler", async () => {
    const call = {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "dpp_readiness_check",
        arguments: { category: "battery" },
      },
    };
    const free = await freeRpc(call);
    const base = await (await tryHandleMcp(post("/mcp", call)))!.text();
    expect(free.text).toBe(base);
  });
});

describe("/mcp/free verify_record is fully free", () => {
  it("touches no x402 env, KV quota, or payment binding", async () => {
    const touched: string[] = [];
    const env = new Proxy({} as Record<string, unknown>, {
      get(_t, k) {
        touched.push(String(k));
        return undefined;
      },
      has(_t, k) {
        touched.push(String(k));
        return false;
      },
    });
    const urls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input instanceof Request ? input.url : input));
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }),
        { headers: { "content-type": "application/json" } }
      );
    }) as typeof fetch;
    try {
      const res = await tryHandleMcpFree(
        post("/mcp/free", {
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: {
            name: "verify_record",
            arguments: { id: "polygon-anchor-1" },
          },
        }),
        env as never
      );
      const body = JSON.parse(await res!.text());
      expect(body.result).toBeDefined();
      expect(res!.status).toBe(200);
    } finally {
      globalThis.fetch = realFetch;
    }
    // Only the optional Polygon RPC override is read; no X402_*, KV, VERIFY_APP.
    expect(
      touched.filter(
        k =>
          k !== "POLYGON_RPC_URL" &&
          typeof k === "string" &&
          !k.startsWith("Symbol")
      )
    ).toEqual([]);
    for (const u of urls) expect(u).not.toMatch(/x402|facilitator|pay/i);
  });
});

describe("/mcp unchanged", () => {
  it("tools/list matches the pre-change snapshot", async () => {
    const res = await tryHandleMcp(
      post("/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })
    );
    const body = JSON.parse(await res!.text()) as {
      jsonrpc: string;
      id: number;
      result: { tools: Array<{ name: string }> };
    };
    // /mcp adds Agent Store, negotiation, and DPP checkout discovery tools.
    // Those four names are removed before the snapshot. get_pricing's
    // description names the $2.99 first-engagement link; the other six
    // original schemas stay byte-for-byte stable.
    // /mcp/free has its own separate fixed allowlist and is tested above.
    expect(body.result.tools.map(t => t.name)).toEqual([
      "get_pricing",
      "get_dpp_workspace_checkout",
      "verify",
      "query_provenance",
      "verify_attestation",
      "verify_record",
      "dpp_readiness_check",
      "scan_living_qr",
      "discover_services",
      "quote_service",
      "negotiate",
    ]);
    const originalSeven = {
      ...body,
      result: {
        ...body.result,
        tools: body.result.tools.filter(
          t =>
            ![
              "get_dpp_workspace_checkout",
              "discover_services",
              "quote_service",
              "negotiate",
            ].includes(t.name)
        ),
      },
    };
    expect(JSON.stringify(originalSeven)).toMatchSnapshot();
  });
  it("TOOLS still lists verify", () => {
    expect(TOOLS.map(t => t.name)).toContain("verify");
  });
  it("tryHandleMcp ignores /mcp/free", async () => {
    expect(
      await tryHandleMcp(
        post("/mcp/free", { jsonrpc: "2.0", id: 1, method: "tools/list" })
      )
    ).toBeNull();
  });
});
