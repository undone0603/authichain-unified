import { describe, expect, it } from "vitest";
import { tryHandleAgentDiscovery } from "./discovery-routes";

describe("PR #3031 trust routes on authichain-com", () => {
  it("serves /.well-known/alion-agent.json on GET/HEAD/OPTIONS", async () => {
    const getRes = tryHandleAgentDiscovery(
      new Request("https://authichain.com/.well-known/alion-agent.json")
    );
    expect(getRes).not.toBeNull();
    expect(getRes?.status).toBe(200);
    expect(getRes?.headers.get("content-type")).toMatch(/application\/json/);
    expect(getRes?.headers.get("access-control-allow-origin")).toBe("*");
    expect(getRes?.headers.get("cache-control")).toBe(
      "public, max-age=300, stale-while-revalidate=600"
    );
    const json = (await getRes!.json()) as { schema: string; issuer: string };
    expect(json.schema).toBe("alion-agent-linkage/v1");
    expect(json.issuer).toBe("https://authichain.com");

    const headRes = tryHandleAgentDiscovery(
      new Request("https://authichain.com/.well-known/alion-agent.json", {
        method: "HEAD",
      })
    );
    expect(headRes?.status).toBe(200);
    expect(await headRes!.text()).toBe("");

    const optRes = tryHandleAgentDiscovery(
      new Request("https://authichain.com/.well-known/alion-agent.json", {
        method: "OPTIONS",
      })
    );
    expect(optRes?.status).toBe(204);
    expect(optRes?.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("serves /.well-known/revocation-list.json on GET/HEAD/OPTIONS", async () => {
    const getRes = tryHandleAgentDiscovery(
      new Request("https://authichain.com/.well-known/revocation-list.json")
    );
    expect(getRes).not.toBeNull();
    expect(getRes?.status).toBe(200);
    expect(getRes?.headers.get("content-type")).toMatch(/application\/json/);
    expect(getRes?.headers.get("access-control-allow-origin")).toBe("*");
    expect(getRes?.headers.get("cache-control")).toBe(
      "public, max-age=300, stale-while-revalidate=600"
    );
    const json = (await getRes!.json()) as {
      issuer: string;
      retired_key_ids: unknown[];
    };
    expect(json.issuer).toBe("https://authichain.com");
    expect(Array.isArray(json.retired_key_ids)).toBe(true);

    const headRes = tryHandleAgentDiscovery(
      new Request("https://authichain.com/.well-known/revocation-list.json", {
        method: "HEAD",
      })
    );
    expect(headRes?.status).toBe(200);
    expect(await headRes!.text()).toBe("");

    const optRes = tryHandleAgentDiscovery(
      new Request("https://authichain.com/.well-known/revocation-list.json", {
        method: "OPTIONS",
      })
    );
    expect(optRes?.status).toBe(204);
    expect(optRes?.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("serves /trust and /trust.html on GET/HEAD/OPTIONS", async () => {
    for (const path of ["/trust", "/trust.html"]) {
      const getRes = tryHandleAgentDiscovery(
        new Request(`https://authichain.com${path}`)
      );
      expect(getRes).not.toBeNull();
      expect(getRes?.status).toBe(200);
      expect(getRes?.headers.get("content-type")).toMatch(/text\/html/);
      expect(getRes?.headers.get("cache-control")).toBe("public, max-age=300");
      expect(getRes?.headers.get("x-content-type-options")).toBe("nosniff");
      const html = await getRes!.text();
      expect(html).toContain("AuthiChain Trust &amp; Verification Posture");
      expect(html).toContain("quantum_safe: false");

      const headRes = tryHandleAgentDiscovery(
        new Request(`https://authichain.com${path}`, { method: "HEAD" })
      );
      expect(headRes?.status).toBe(200);
      expect(await headRes!.text()).toBe("");

      const optRes = tryHandleAgentDiscovery(
        new Request(`https://authichain.com${path}`, { method: "OPTIONS" })
      );
      expect(optRes?.status).toBe(204);
    }
  });
});
describe("dynamic quantum_safe gate on /trust", () => { const VALID_ENV = { RECEIPT_MLDSA87_SIGNING_KEY: "00".repeat(32), RECEIPT_MLDSA87_KID: "mldsa87-test-kid" }; const trustReq = () => new Request(`https://${"authichain.com"}/trust`); it("reports quantum_safe: true only for a valid non-revoked ML-DSA-87 key", async () => { const validRes = tryHandleAgentDiscovery(trustReq(), VALID_ENV, []); expect(validRes?.status).toBe(200); expect(await validRes!.text()).toContain("quantum_safe: true"); const revokedRes = tryHandleAgentDiscovery(trustReq(), VALID_ENV, ["mldsa87-test-kid"]); expect(revokedRes?.status).toBe(200); expect(await revokedRes!.text()).toContain("quantum_safe: false"); const invalidRes = tryHandleAgentDiscovery(trustReq(), { RECEIPT_MLDSA87_SIGNING_KEY: "bad", RECEIPT_MLDSA87_KID: "mldsa87-test-kid" }, []); expect(invalidRes?.status).toBe(200); expect(await invalidRes!.text()).toContain("quantum_safe: false"); }); });
