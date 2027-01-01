import { describe, expect, it } from "vitest";
import {
  apisJsonDocument,
  toYaml,
  tryHandleApiCatalog,
} from "./api-catalog-routes";
import { tryHandleAgentDiscovery } from "./discovery-routes";

const get = (path: string, init?: RequestInit) =>
  tryHandleApiCatalog(new Request(`https://authichain.com${path}`, init));

describe("api catalog routes", () => {
  it("serves an RFC 9727 linkset with a Link rel=api-catalog", async () => {
    const res = get("/.well-known/api-catalog")!;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(
      /^application\/linkset\+json/
    );
    expect(res.headers.get("link")).toBe(
      '<https://authichain.com/.well-known/api-catalog>; rel="api-catalog"'
    );
    const body = (await res.json()) as { linkset: Array<Record<string, any>> };
    const hrefs = JSON.stringify(body.linkset);
    expect(hrefs).toContain("https://authichain.com/openapi.json");
    expect(hrefs).toContain("https://signal.authichain.com/openapi.json");
    expect(hrefs).toContain("https://authichain.com/llms.txt");
    expect(hrefs).toContain("https://authichain.com/api/x402/health");
    expect(body.linkset.every(l => typeof l.anchor === "string")).toBe(true);
  });

  it("HEAD on the catalog has the Link header and no body", async () => {
    const res = get("/.well-known/api-catalog", { method: "HEAD" })!;
    expect(res.status).toBe(200);
    expect(res.headers.get("link")).toContain('rel="api-catalog"');
    expect(await res.text()).toBe("");
  });

  it("serves the same APIs.json at /apis.json and /.well-known/apis.json", async () => {
    const a = await get("/apis.json")!.json();
    const b = await get("/.well-known/apis.json")!.json();
    expect(a).toEqual(b);
    const doc = a as ReturnType<typeof apisJsonDocument>;
    const apis = doc.apis as Array<Record<string, any>>;
    expect(apis.length).toBe(2);
    expect(apis.map(x => x.baseURL)).toEqual([
      "https://authichain.com/api/v1/agent-verify",
      "https://signal.authichain.com/api/x402/discovery",
    ]);
    expect(JSON.stringify(apis[0].properties)).toContain('"type":"OpenAPI"');
    expect(JSON.stringify(doc.maintainers)).toContain("zachary@authichain.com");
  });

  it("serves /apis.yml as YAML of the same document", async () => {
    const res = get("/apis.yml")!;
    expect(res.headers.get("content-type")).toMatch(/^application\/yaml/);
    const text = await res.text();
    expect(text).toContain('aid: "authichain-com"');
    expect(text).toContain(
      'baseURL: "https://authichain.com/api/v1/agent-verify"'
    );
    expect(text).toContain('- type: "OpenAPI"');
  });

  it("emits valid nested YAML", () => {
    expect(toYaml({ a: [{ b: "x", c: [1, true] }], d: {} })).toBe(
      'a:\n  - b: "x"\n    c:\n      - 1\n      - true\nd: {}\n'
    );
  });

  it("serves an API Onboarding Descriptor with an aod key", async () => {
    const body = (await get("/.well-known/api-onboarding")!.json()) as Record<
      string,
      any
    >;
    expect(body.aod).toBe("0.1");
    expect(body.account.required).toBe(false);
    expect(body.registration.mechanisms[0]).toMatchObject({
      type: "open",
      auth: "none",
    });
  });

  it("serves the problem type catalog and each type", async () => {
    const list = (await get("/problems")!.json()) as {
      problems: Array<{ error: string }>;
    };
    expect(list.problems.map(p => p.error)).toContain("idempotency_key_reused");
    const one = (await get("/problems/seal_id_not_uuid")!.json()) as Record<
      string,
      unknown
    >;
    expect(one).toMatchObject({ status: 400, error: "seal_id_not_uuid" });
    expect(get("/problems/nope")!.status).toBe(404);
  });

  it("ignores other hosts and other paths", () => {
    expect(
      tryHandleApiCatalog(
        new Request("https://authichain.govchain.us/apis.yml")
      )
    ).toBeNull();
    expect(get("/apis.yaml")).toBeNull();
    expect(get("/.well-known/api-catalogue")).toBeNull();
  });

  it("POST is 405", () => {
    expect(get("/apis.json", { method: "POST" })!.status).toBe(405);
  }); it("aliases /.well-known/apis.yml to /apis.yml", async () => { const a = get("/apis.yml")!; const b = get("/.well-known/apis.yml")!; expect(b.status).toBe(200); expect(b.headers.get("content-type")).toBe(a.headers.get("content-type")); expect(await b.text()).toBe(await a.text()); });

  it("serves the MCP server card at the well-known path too", async () => {
    const res = tryHandleAgentDiscovery(
      new Request("https://authichain.com/.well-known/mcp/server-card.json")
    );
    expect(res!.status).toBe(200);
    expect(res!.headers.get("content-type")).toMatch(/mcp-server-card\+json/);
  });
});
