import { describe, expect, it } from "vitest";
import { tryHandleAgentDiscovery } from "./discovery-routes";

const ORIGIN = "https://authichain.com";

async function get(path: string, init?: RequestInit) {
  const response = tryHandleAgentDiscovery(new Request(ORIGIN + path, init));
  expect(response).not.toBeNull();
  return response!;
}

describe("public agent discovery routes", () => {
  it("publishes one AI Catalog inventory with separate A2A and MCP entries", async () => {
    const response = await get("/.well-known/ai-catalog.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(
      "application/ai-catalog+json"
    );
    expect(response.headers.get("cache-control")).toContain("public");
    const body = (await response.json()) as {
      specVersion: string;
      host: { identifier: string };
      entries: Array<{
        type: string;
        url: string;
        identifier: string;
        capabilities: string[];
      }>;
    };
    expect(body.specVersion).toBe("1.0");
    expect(body.host.identifier).toBe("did:web:authichain.com");
    expect(body.entries).toHaveLength(3);
    expect(body.entries.map(entry => entry.type)).toEqual([
      "application/a2a-agent-card+json",
      "application/mcp-server-card+json",
      "application/json",
    ]);
    expect(body.entries[0]["@context"]).toBe(
      "https://agenticresourcediscovery.org/context/v1"
    );
    expect(body.entries[1]["@context"]).toBe(
      "https://agenticresourcediscovery.org/context/v1"
    );
    expect(body.entries[0].url).toBe(ORIGIN + "/.well-known/agent-card.json");
    expect(body.entries[1].url).toBe(ORIGIN + "/mcp/server-card");
    expect(body.entries[2].url).toBe(
      ORIGIN + "/.well-known/cogdepot-liveness.json"
    );
    expect(body.entries[2].identifier).toBe(
      "urn:air:authichain.com:liveness:cogdepot"
    );
    expect(body.entries[0].capabilities).toContain(
      "dpp-workspace-first-engagement"
    );
    expect(body.entries[1].capabilities).toContain(
      "get_dpp_workspace_checkout"
    );
  });

  it("serves the cogDepot liveness finder", async () => {
    const response = await get("/.well-known/cogdepot-liveness.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = (await response.json()) as {
      identifier: string;
      binding: string;
      probe: { method: string; url: string };
      representativeQueries: string[];
    };
    expect(body.identifier).toBe("urn:air:authichain.com:liveness:cogdepot");
    expect(body.binding).toBe("https://cogdepot.com/bindings/liveness-v1");
    expect(body.probe.method).toBe("POST");
    expect(body.probe.url).toBe(
      "https://authichain.com/api/a2a/_cogdepot/liveness"
    );
    expect(body.representativeQueries.length).toBeGreaterThanOrEqual(2);
    expect(body.representativeQueries.length).toBeLessThanOrEqual(5);
  });

  it("publishes a conformant ARD manifest with 2–5 representative queries per entry", async () => {
    const response = await get("/.well-known/ard.json");
    const body = (await response.json()) as {
      entries: Array<{ identifier: string; representativeQueries: string[] }>;
    };
    expect(body.entries).toHaveLength(3);
    for (const entry of body.entries) {
      expect(entry.identifier).toMatch(/^urn:air:authichain\.com:/);
      expect(entry.representativeQueries.length).toBeGreaterThanOrEqual(2);
      expect(entry.representativeQueries.length).toBeLessThanOrEqual(5);
    }
  });

  it("serves an experimental MCP Server Card without copying tool schemas", async () => {
    const response = await get("/mcp/server-card", {
      headers: { Accept: "application/mcp-server-card+json" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(
      "application/mcp-server-card+json"
    );
    const body = (await response.json()) as {
      $schema: string;
      name: string;
      version: string;
      remotes: Array<{
        type: string;
        url: string;
        supportedProtocolVersions: string[];
      }>;
      tools?: unknown[];
    };
    expect(body.$schema).toBe(
      "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json"
    );
    expect(body.name).toBe("com.authichain/authichain");
    expect(body.version).toBe("1.5.0");
    expect(body.remotes[0].type).toBe("streamable-http");
    expect(body.remotes[0].url).toBe(ORIGIN + "/mcp");
    expect(body.remotes[0].supportedProtocolVersions).toContain("2026-07-28");
    expect(body.description).toContain("$2.99");
    expect(body.tools).toBeUndefined();
  });

  it("supports HEAD and ETag revalidation", async () => {
    const head = await get("/mcp/server-card", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const etag = head.headers.get("etag");
    expect(etag).toBeTruthy();
    const unchanged = await get("/mcp/server-card", {
      headers: { "If-None-Match": etag! },
    });
    expect(unchanged.status).toBe(304);
  });

  it("supports browser CORS preflight", async () => {
    const response = await get("/.well-known/ard.json", { method: "OPTIONS" });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("refuses writes to public discovery documents", async () => {
    const response = await get("/.well-known/ard.json", {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toContain("GET");
  });

  it("leaves unrelated paths to the existing worker router", () => {
    expect(
      tryHandleAgentDiscovery(
        new Request(ORIGIN + "/.well-known/agent-card.json")
      )
    ).toBeNull();
    expect(tryHandleAgentDiscovery(new Request(ORIGIN + "/mcp"))).toBeNull();
  });
});
