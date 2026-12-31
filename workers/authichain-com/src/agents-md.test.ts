import { describe, expect, it } from "vitest";
import {
  AGENT_STEWARDSHIP_EXTENSION_URI,
  FOUNDER_STEWARDSHIP,
  UCP_MCP_PROBE_GUIDANCE,
  applyAgentsMdAndStewardshipAgentCard,
  isAgentsMdPath,
  renderAgentsMd,
  tryHandleAgentsMd,
} from "./agents-md";

describe("/agents.md", () => {
  it("recognizes /agents.md paths and ignores unrelated paths", () => {
    expect(isAgentsMdPath("/agents.md")).toBe(true);
    expect(isAgentsMdPath("/agents.md/")).toBe(true);
    expect(isAgentsMdPath("/llms.txt")).toBe(false);
    expect(isAgentsMdPath("/.well-known/agent-card.json")).toBe(false);
  });

  it("renders Founder Stewardship, live surfaces, GET-vs-POST rule, and 3-state verifier contract without secrets or banned phrases", () => {
    const md = renderAgentsMd();
    expect(md).toContain("Zachary Kietzman");
    expect(md).toContain("Founder & Principal, AuthiChain");
    expect(md).toContain("https://authichain.com/mcp");
    expect(md).toContain("https://authichain.com/.well-known/agent-card.json");
    expect(md).toContain("https://authichain.com/.well-known/jwks.json");
    expect(md).toContain("GET /api/ucp/mcp -> 404");
    expect(md).toContain("POST /api/ucp/mcp -> 200");
    expect(md).toContain("VERIFIED");
    expect(md).toContain("TAMPERED");
    expect(md).toContain("UNVERIFIED");
    expect(md).toContain("?plan=8y");
    expect(md).toContain("0xC0D26735fd9e868eacc60400ef3171Fa4161177f");
    expect(md).not.toContain("@");
    expect(md).not.toMatch(/EU DPP Readiness Audit/i);
  });

  it("serves GET 200, HEAD 200, OPTIONS 204, and 405 for unsupported methods", async () => {
    const getRes = tryHandleAgentsMd(
      new Request("https://authichain.com/agents.md")
    );
    expect(getRes).not.toBeNull();
    expect(getRes!.status).toBe(200);
    expect(getRes!.headers.get("content-type")).toBe(
      "text/markdown; charset=utf-8"
    );
    expect(getRes!.headers.get("access-control-allow-origin")).toBe("*");
    expect(getRes!.headers.get("x-content-type-options")).toBe("nosniff");
    expect(getRes!.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await getRes!.text()).toContain(
      "## Critical `GET` vs `POST` Probe Rule"
    );

    const headRes = tryHandleAgentsMd(
      new Request("https://authichain.com/agents.md", { method: "HEAD" })
    );
    expect(headRes!.status).toBe(200);
    expect(await headRes!.text()).toBe("");

    const optRes = tryHandleAgentsMd(
      new Request("https://authichain.com/agents.md", { method: "OPTIONS" })
    );
    expect(optRes!.status).toBe(204);
    expect(optRes!.headers.get("access-control-allow-methods")).toContain(
      "GET"
    );

    const postRes = tryHandleAgentsMd(
      new Request("https://authichain.com/agents.md", { method: "POST" })
    );
    expect(postRes!.status).toBe(405);
    expect(postRes!.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
    expect(
      tryHandleAgentsMd(new Request("https://authichain.com/not-agents"))
    ).toBeNull();
  });

  it("enriches agent card with Founder Stewardship, /agents.md, and GET-vs-POST disambiguation while preserving existing extensions", () => {
    const enriched = applyAgentsMdAndStewardshipAgentCard({
      name: "AuthiChain",
      capabilities: {
        extensions: [{ uri: "https://example.org/existing", required: false }],
      },
    });
    expect(enriched.agentsMdUrl).toBe("https://authichain.com/agents.md");
    expect(enriched.founderStewardship).toEqual(FOUNDER_STEWARDSHIP);
    expect(enriched.endpointDisambiguation).toEqual(UCP_MCP_PROBE_GUIDANCE);
    expect(enriched.capabilities.extensions).toHaveLength(2);
    expect(enriched.capabilities.extensions?.[0]?.uri).toBe(
      "https://example.org/existing"
    );
    expect(enriched.capabilities.extensions?.[1]?.uri).toBe(
      AGENT_STEWARDSHIP_EXTENSION_URI
    );
    expect(JSON.stringify(enriched)).not.toContain("@");
  });
});
