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
    expect(body.entries).toHaveLength(2);
    expect(body.entries.map(entry => entry.type)).toEqual([
      "application/a2a-agent-card+json",
      "application/mcp-server-card+json",
    ]);
    expect(body.entries[0]["@context"]).toBe(
      "https://agenticresourcediscovery.org/context/v1"
    );
    expect(body.entries[1]["@context"]).toBe(
      "https://agenticresourcediscovery.org/context/v1"
    );
    expect(body.entries[0].url).toBe(ORIGIN + "/.well-known/agent-card.json");
    expect(body.entries[1].url).toBe(ORIGIN + "/mcp/server-card");
    expect(body.entries[0].capabilities).toContain(
      "dpp-workspace-first-engagement"
    );
    expect(body.entries[1].capabilities).toContain(
      "get_dpp_workspace_checkout"
    );
  });

  it("publishes a conformant ARD manifest with 2–5 representative queries per entry", async () => {
    const response = await get("/.well-known/ard.json");
    const body = (await response.json()) as {
      entries: Array<{ identifier: string; representativeQueries: string[] }>;
    };
    expect(body.entries).toHaveLength(2);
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
    expect(body.description).toContain("trust and economic coordination");
    expect(body.description).toContain("does not authorize purchases");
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
  it("serves /.well-known/hey-hello.json with read-only metadata_only compliance manifest", async () => { const response = await get("/.well-known/hey-hello.json"); expect(response.status).toBe(200); expect(response.headers.get("content-type")).toContain("application/json"); const body = (await response.json()) as Record<string, any>; expect(body.protocol).toBe("hey-hello/1.0"); expect(body.extends).toBe("l0/1.0"); expect(body.service).toBe("authichain-hey-hello"); expect(body.read_only).toBe(true); expect(body.binding).toBe(false); expect(body.spend_authorized_usd).toBe(0); expect(body.content_policy).toBe("metadata_only"); expect(body.age_gate).toEqual({ mode: "zkp_token|issuer_attestation", stores_pii: false }); expect(body.consent_receipts).toEqual({ alg: "ML-DSA-87", kid: "mldsa87-prod-1", jwks_url: ORIGIN + "/.well-known/jwks.json", receipt_endpoint: ORIGIN + "/api/x402/receipt" }); expect(body.takedown_endpoint).toBeNull(); expect(body.takedown_note).toContain("Placeholder"); expect(body.processor_note).toContain("acceptable-use policy"); });
  
  it("leaves unrelated paths to the existing worker router", () => {
    expect(
      tryHandleAgentDiscovery(
        new Request(ORIGIN + "/.well-known/agent-card.json")
      )
    ).toBeNull();
    expect(tryHandleAgentDiscovery(new Request(ORIGIN + "/mcp"))).toBeNull();
  });
});
