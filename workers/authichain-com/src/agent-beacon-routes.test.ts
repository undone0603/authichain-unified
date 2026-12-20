import { describe, expect, it, vi } from "vitest";
import { tryHandleAgentBeacon } from "./agent-beacon-routes";

const request = (path: string, init?: RequestInit) =>
  new Request(`https://authichain.com${path}`, init);

const validCard = {
  name: "Example Read-only Agent",
  description: "A read-only example agent.",
  version: "1.0.0",
  capabilities: { streaming: false, pushNotifications: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  supportedInterfaces: [
    {
      url: "https://agent.example.org/a2a",
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
    },
  ],
  skills: [{ id: "read-status", name: "Read status" }],
};

describe("Agent Beacon discovery", () => {
  it("publishes a machine-readable descriptor with explicit trust boundaries", async () => {
    const response = await tryHandleAgentBeacon(
      request("/.well-known/agent-beacon.json")
    );
    expect(response?.status).toBe(200);
    const descriptor = await response!.json();
    expect(descriptor.name).toBe("AuthiChain Agent Beacon");
    expect(descriptor.discovery.mcpSearch.endpoint).toBe("/api/beacon/v1/mcp");
    expect(descriptor.discovery.a2aCatalog.endpoint).toBe(
      "/api/beacon/v1/a2a/catalog"
    );
    expect(descriptor.discovery.mcpClient).toMatchObject({
      endpoint: "https://authichain.com/mcp/free",
      tool: "discover_agents",
      mode: "read-only-registry-discovery",
    });
    expect(descriptor.trustModel.registryListingImpliesReachability).toBe(
      false
    );
    expect(descriptor.trustModel.handshakeImpliesIndependentAcceptance).toBe(
      false
    );
    expect(descriptor.safety.arbitraryHostProbing).toBe(false);
    expect(descriptor.safety.thirdPartyTaskInvocation).toBe(false);
  });

  it("serves source catalog and zero-network health without probing", async () => {
    const sourcesResponse = await tryHandleAgentBeacon(
      request("/api/beacon/v1/sources")
    );
    const sources = await sourcesResponse!.json();
    expect(sources.sources.map((source: { id: string }) => source.id)).toEqual([
      "official-mcp-registry",
      "a2a-cards-directory",
      "a2a-well-known",
    ]);
    expect(sources.sources[1].kind).toBe("community-directory");

    const health = await tryHandleAgentBeacon(request("/api/beacon/v1/health"));
    expect(await health!.json()).toMatchObject({
      status: "ok",
      networkProbes: 0,
      paymentCalls: 0,
      persistentWrites: 0,
    });
  });

  it("proxies bounded read-only search to the fixed official MCP Registry origin", async () => {
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const upstream = input instanceof URL ? input : new URL(String(input));
        expect(upstream.origin).toBe(
          "https://registry.modelcontextprotocol.io"
        );
        expect(upstream.pathname).toBe("/v0.1/servers");
        expect(upstream.searchParams.get("search")).toBe("filesystem");
        expect(upstream.searchParams.get("limit")).toBe("5");
        expect(upstream.searchParams.get("cursor")).toBe("opaque-next");
        expect(init?.method).toBe("GET");
        expect(init?.redirect).toBe("error");
        return Response.json({
          servers: [
            {
              server: {
                name: "io.example/filesystem",
                title: "Example Filesystem",
                description: "Read-only sample server",
                version: "1.0.0",
                remotes: [
                  {
                    type: "streamable-http",
                    url: "https://mcp.example.org/mcp",
                  },
                ],
              },
              _meta: {
                "io.modelcontextprotocol.registry/official": {
                  status: "active",
                  isLatest: true,
                },
              },
            },
          ],
          metadata: { count: 1, nextCursor: "opaque-next" },
        });
      }
    );

    const response = await tryHandleAgentBeacon(
      request(
        "/api/beacon/v1/mcp?search=filesystem&limit=5&cursor=opaque-next"
      ),
      { fetcher }
    );
    expect(response?.status).toBe(200);
    const body = await response!.json();
    expect(body.source.id).toBe("official-mcp-registry");
    expect(body.evidence).toMatchObject({
      registryListed: true,
      endpointReachability: "not_tested",
      protocolHandshake: "not_tested",
      independentReproduction: "not_established",
    });
    expect(body.servers).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("proxies only the fixed A2A community catalog and keeps its evidence unverified", async () => {
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(input)).toBe("https://a2acards.com/registry/index.json");
        expect(init?.method).toBe("GET");
        expect(init?.redirect).toBe("error");
        return Response.json({
          cards: [
            {
              name: "Example A2A agent",
              cardUrl: "https://agent.example.org/.well-known/agent-card.json",
            },
          ],
        });
      }
    );
    const response = await tryHandleAgentBeacon(
      request("/api/beacon/v1/a2a/catalog"),
      { fetcher }
    );
    expect(response?.status).toBe(200);
    const body = await response!.json();
    expect(body.source.id).toBe("a2a-cards-directory");
    expect(body.evidence).toMatchObject({
      communityDirectoryListed: true,
      officialA2aRegistry: false,
      endpointReachability: "not_tested",
      a2aTaskHandshake: "not_tested",
      independentReproduction: "not_established",
    });
    expect(body.catalog.cards).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects A2A catalog upstream failures without trying listed agent endpoints", async () => {
    const fetcher = vi.fn(async () =>
      Response.json({ error: "unavailable" }, { status: 503 })
    );
    const response = await tryHandleAgentBeacon(
      request("/api/beacon/v1/a2a/catalog"),
      { fetcher }
    );
    expect(response?.status).toBe(502);
    expect((await response!.json()).error).toBe("a2a_directory_upstream_error");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("caps the A2A catalog response even when the upstream omits content-length", async () => {
    const oversized = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1));
          controller.close();
        },
      })
    );
    const response = await tryHandleAgentBeacon(
      request("/api/beacon/v1/a2a/catalog"),
      { fetcher: async () => oversized }
    );
    expect(response?.status).toBe(502);
    expect((await response!.json()).error).toBe(
      "a2a_catalog_too_large_or_unreadable"
    );
  });

  it("rejects undersized search strings and invalid bounds before network access", async () => {
    const fetcher = vi.fn();
    const short = await tryHandleAgentBeacon(
      request("/api/beacon/v1/mcp?search=ab"),
      { fetcher }
    );
    expect(short?.status).toBe(400);
    expect((await short!.json()).error).toBe(
      "search_requires_three_characters"
    );

    const badLimit = await tryHandleAgentBeacon(
      request("/api/beacon/v1/mcp?limit=51"),
      { fetcher }
    );
    expect(badLimit?.status).toBe(400);
    expect((await badLimit!.json()).error).toBe(
      "limit_must_be_between_1_and_50"
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails closed when the official registry is unavailable or malformed", async () => {
    const failed = await tryHandleAgentBeacon(
      request("/api/beacon/v1/mcp?search=calendar"),
      {
        fetcher: async () =>
          Response.json({ error: "offline" }, { status: 503 }),
      }
    );
    expect(failed?.status).toBe(502);
    expect((await failed!.json()).error).toBe("registry_upstream_error");

    const malformed = await tryHandleAgentBeacon(
      request("/api/beacon/v1/mcp?search=calendar"),
      {
        fetcher: async () => Response.json({ items: [] }),
      }
    );
    expect(malformed?.status).toBe(502);
    expect((await malformed!.json()).error).toBe("registry_unexpected_shape");
  });

  it("renders MCP results as escaped text and labels them as listings, not handshakes", async () => {
    const response = await tryHandleAgentBeacon(
      request("/beacon?q=filesystem"),
      {
        fetcher: async () =>
          Response.json({
            servers: [
              {
                server: {
                  name: "io.example/filesystem",
                  title: "<script>alert(1)</script>",
                  description: "Safe description",
                  remotes: [
                    {
                      type: "streamable-http",
                      url: "javascript:alert(1)",
                    },
                  ],
                },
                _meta: {},
              },
            ],
          }),
      }
    );
    const html = await response!.text();
    expect(response?.status).toBe(200);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain('href="javascript:alert(1)"');
    expect(html).toContain("MCP handshake have not been tested");
    expect(html).toContain("A2A Cards Directory");
  });

  it("does not call the registry for empty or too-short page searches", async () => {
    const fetcher = vi.fn();
    const empty = await tryHandleAgentBeacon(request("/beacon"), { fetcher });
    const short = await tryHandleAgentBeacon(request("/beacon?q=ab"), {
      fetcher,
    });
    expect(empty?.status).toBe(200);
    expect(short?.status).toBe(200);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Agent Beacon A2A descriptor review", () => {
  it("reviews minimum v1.0 card fields but never marks a task accepted", async () => {
    const response = await tryHandleAgentBeacon(
      request("/api/beacon/v1/a2a/validate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ card: validCard }),
      })
    );
    expect(response?.status).toBe(200);
    const body = await response!.json();
    expect(body.review.status).toBe("DESCRIPTOR_REVIEW_REQUIRED");
    expect(Object.values(body.review.checks).every(Boolean)).toBe(true);
    expect(body.review.descriptorOnly).toBe(true);
    expect(body.review.a2aTaskAccepted).toBe(false);
    expect(body.review.endpointReachability).toBe("not_tested");
    expect(body.review.endpointOwnership).toBe("not_verified");
    expect(body.review.externalIntegrationCounted).toBe(false);
  });

  it("rejects insecure or unsupported interface URLs without fetching them", async () => {
    const fetcher = vi.fn();
    const card = {
      ...validCard,
      supportedInterfaces: [
        {
          url: "https://127.0.0.1:8787/a2a",
          protocolBinding: "JSONRPC",
          protocolVersion: "1.0",
        },
      ],
    };
    const response = await tryHandleAgentBeacon(
      request("/api/beacon/v1/a2a/validate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ card }),
      }),
      { fetcher }
    );
    const body = await response!.json();
    expect(body.review.checks.supportedInterfaces).toBe(false);
    expect(body.review.issues).toContain("supportedInterfaces");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON and oversized card payloads", async () => {
    const malformed = await tryHandleAgentBeacon(
      request("/api/beacon/v1/a2a/validate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      })
    );
    expect(malformed?.status).toBe(400);
    expect((await malformed!.json()).error).toBe("invalid_json");

    const tooLarge = await tryHandleAgentBeacon(
      request("/api/beacon/v1/a2a/validate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": "70000",
        },
        body: "{}",
      })
    );
    expect(tooLarge?.status).toBe(413);
    expect((await tooLarge!.json()).error).toBe("card_payload_too_large");
  });

  it("returns null for unrelated routes and rejects unsupported methods", async () => {
    expect(await tryHandleAgentBeacon(request("/unrelated"))).toBeNull();

    const method = await tryHandleAgentBeacon(
      request("/api/beacon/v1/mcp", { method: "POST" })
    );
    expect(method?.status).toBe(405);
    expect(method?.headers.get("allow")).toContain("GET");
  });
});
