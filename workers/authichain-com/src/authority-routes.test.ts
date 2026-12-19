import { afterEach, describe, expect, it, vi } from "vitest";
import { tryHandleAuthorityRoute } from "./authority-routes";

function req(path: string, init?: RequestInit) {
  return new Request("https://authichain.com" + path, init);
}

describe("read-only authority evaluator route", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reports HOLD-only operation when reviewer trust is not configured", async () => {
    const response = await tryHandleAuthorityRoute(req("/api/authority/health"), {});
    expect(response?.status).toBe(200);
    const body = await response!.json();
    expect(body).toMatchObject({
      service: "authichain-authority-claim-evaluator",
      status: "evaluation_only",
      reviewerTrustStoreConfigured: false,
      persistence: "none",
      outboundFetches: false,
      writesOrActivation: false,
      missingTrustStoreDisposition: "HOLD",
    });
  });

  it("evaluates a supplied claim without persisting or granting authority", async () => {
    const response = await tryHandleAuthorityRoute(req("/api/authority/evaluate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        schemaVersion: "1.0.0",
        claimId: "urn:test:authority",
        principalId: "principal:agency",
        holderId: "holder:contractor",
        submittedBy: "operator:one",
      }),
    }), {});
    expect(response?.status).toBe(200);
    const body = await response!.json();
    expect(body.status).toBe("CLAIMED");
    expect(body.effects).toEqual({
      persisted: false,
      externalFetches: false,
      authorityGranted: false,
      activationCreated: false,
    });
  });

  it("returns DOCUMENTED rather than ACTIVE without signed review and activation", async () => {
    const response = await tryHandleAuthorityRoute(req("/api/authority/evaluate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        schemaVersion: "1.0.0",
        claimId: "urn:test:authority",
        principalId: "principal:agency",
        holderId: "holder:contractor",
        submittedBy: "operator:one",
        establishingInstrument: {
          uri: "https://agency.example/law",
          sha256: "sha256:" + "a".repeat(64),
        },
        holderAuthorizationInstrument: {
          uri: "https://agency.example/delegation",
          sha256: "sha256:" + "b".repeat(64),
        },
        jurisdiction: "US-MI",
        scope: { actions: ["records:read"], subjects: ["vehicle"], purposes: ["case-support"] },
        effectiveAt: "2026-01-01T00:00:00.000Z",
        evidenceDigest: "sha256:" + "c".repeat(64),
      }),
    }), {});
    expect(response?.status).toBe(200);
    const body = await response!.json();
    expect(body.status).toBe("DOCUMENTED");
    expect(body.status).not.toBe("ACTIVE");
  });

  it("rejects invalid JSON, non-object bodies, wrong content type, and oversized input", async () => {
    const badJson = await tryHandleAuthorityRoute(req("/api/authority/evaluate", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{",
    }), {});
    expect(badJson?.status).toBe(400);

    const array = await tryHandleAuthorityRoute(req("/api/authority/evaluate", {
      method: "POST", headers: { "content-type": "application/json" }, body: "[]",
    }), {});
    expect(array?.status).toBe(400);

    const media = await tryHandleAuthorityRoute(req("/api/authority/evaluate", {
      method: "POST", headers: { "content-type": "text/plain" }, body: "{}",
    }), {});
    expect(media?.status).toBe(415);

    const big = await tryHandleAuthorityRoute(req("/api/authority/evaluate", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pad: "x".repeat(33000) }),
    }), {});
    expect(big?.status).toBe(413);
  });

  it("does not write or outbound-fetch and only handles its own routes", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const unknown = await tryHandleAuthorityRoute(req("/api/authority/unknown"), {});
    const response = await tryHandleAuthorityRoute(req("/api/authority/evaluate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        schemaVersion: "1.0.0", claimId: "urn:test:authority",
        principalId: "principal:agency", holderId: "holder:contractor",
        submittedBy: "operator:one",
      }),
    }), {});
    expect(unknown).toBeNull();
    expect(response?.status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects non-POST evaluation and unsupported health methods", async () => {
    const evalGet = await tryHandleAuthorityRoute(req("/api/authority/evaluate"), {});
    const healthPost = await tryHandleAuthorityRoute(req("/api/authority/health", { method: "POST" }), {});
    expect(evalGet?.status).toBe(405);
    expect(healthPost?.status).toBe(405);
  });
});
