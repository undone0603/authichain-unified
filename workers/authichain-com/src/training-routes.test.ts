import { describe, expect, it } from "vitest";
import { assertNoBannedCopy } from "./docs-pages";
import {
  TRAINING_LABS,
  TRAINING_TRACKS,
  tryHandleTrainingRoutes,
} from "./training-routes";

describe("Authentic Economy Training Platform routes", () => {
  it("redirects /academy to /training with 301", async () => {
    const res = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/academy")
    );
    expect(res?.status).toBe(301);
    expect(res?.headers.get("location")).toBe(
      "https://authichain.com/training"
    );
  });

  it("serves /training HTML hub with security headers and zero banned copy", async () => {
    const res = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/training")
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get("content-type")).toMatch(/text\/html/);
    expect(res?.headers.get("x-frame-options")).toBe("DENY");
    expect(res?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res?.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'"
    );
    const html = await res!.text();
    expect(html).toContain("Authentic Economy Training Platform");
    expect(html).toContain(
      "Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain)"
    );
    expect(assertNoBannedCopy(html)).toEqual([]);
  });

  it("serves all 10 track HTML pages and 404 on unknown slug", async () => {
    expect(TRAINING_TRACKS.length).toBe(10);
    for (const track of TRAINING_TRACKS) {
      const res = await tryHandleTrainingRoutes(
        new Request(`https://authichain.com/training/tracks/${track.slug}`)
      );
      expect(res?.status).toBe(200);
      const html = await res!.text();
      expect(assertNoBannedCopy(html)).toEqual([]);
    }
    const missing = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/training/tracks/nonexistent-track")
    );
    expect(missing?.status).toBe(404);
  });

  it("serves /training/labs with all 15 practical scenarios", async () => {
    expect(TRAINING_LABS.length).toBe(15);
    const res = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/training/labs")
    );
    expect(res?.status).toBe(200);
    const html = await res!.text();
    expect(html).toContain("LAB-15");
    expect(assertNoBannedCopy(html)).toEqual([]);
  });

  it("serves /api/training/catalog and /api/training/tracks/:slug with CORS", async () => {
    const res = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/api/training/catalog")
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get("access-control-allow-origin")).toBe("*");
    const json = (await res!.json()) as {
      tracks: unknown[];
      labs: unknown[];
      independent_verification: boolean;
      quantum_safe: boolean;
      live_checkout_enabled: boolean;
    };
    expect(json.tracks.length).toBe(10);
    expect(json.labs.length).toBe(15);
    expect(json.independent_verification).toBe(false);
    expect(json.quantum_safe).toBe(false);
    expect(json.live_checkout_enabled).toBe(false);

    const single = await tryHandleTrainingRoutes(
      new Request(
        "https://authichain.com/api/training/tracks/autonomous-commerce"
      )
    );
    expect(single?.status).toBe(200);

    const missing = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/api/training/tracks/unknown")
    );
    expect(missing?.status).toBe(404);
  });

  it("verifies knowledge checks and SHA-256 digests statelessly and fails closed", async () => {
    const okKc = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/api/training/verify-exercise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "knowledge_check",
          question_id: "resolution_vs_verification",
          answer: "no",
        }),
      })
    );
    expect(okKc?.status).toBe(200);
    const okKcJson = (await okKc!.json()) as {
      verified: boolean;
      status: string;
    };
    expect(okKcJson.verified).toBe(true);
    expect(okKcJson.status).toBe("PASS");

    const badKc = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/api/training/verify-exercise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "knowledge_check",
          question_id: "resolution_vs_verification",
          answer: "yes",
        }),
      })
    );
    const badKcJson = (await badKc!.json()) as {
      verified: boolean;
      status: string;
    };
    expect(badKcJson.verified).toBe(false);
    expect(badKcJson.status).toBe("FAIL");

    // Known SHA-256("hello")
    const helloHash =
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
    const okSha = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/api/training/verify-exercise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "sha256_verify",
          payload: "hello",
          expected_sha256: helloHash,
        }),
      })
    );
    const okShaJson = (await okSha!.json()) as { verified: boolean };
    expect(okShaJson.verified).toBe(true);

    const tamperSha = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/api/training/verify-exercise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "sha256_verify",
          payload: "hello!",
          expected_sha256: helloHash,
        }),
      })
    );
    const tamperJson = (await tamperSha!.json()) as { verified: boolean };
    expect(tamperJson.verified).toBe(false);

    const wrongMethod = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/api/training/verify-exercise", {
        method: "GET",
      })
    );
    expect(wrongMethod?.status).toBe(405);

    const oversized = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/api/training/verify-exercise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "sha256_verify",
          payload: "a".repeat(9000),
          expected_sha256: helloHash,
        }),
      })
    );
    expect(oversized?.status).toBe(413);

    const badJson = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/api/training/verify-exercise", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad",
      })
    );
    expect(badJson?.status).toBe(400);
  });

  it("returns null for unrelated routes", async () => {
    const res = await tryHandleTrainingRoutes(
      new Request("https://authichain.com/trust")
    );
    expect(res).toBeNull();
  });
});
describe("ML-DSA-87 quantum_safe gate on /api/training/catalog", () => { const VALID_ENV = { RECEIPT_MLDSA87_SIGNING_KEY: "00".repeat(32), RECEIPT_MLDSA87_KID: "mldsa87-test-kid" }; const CATALOG_URL = "https://authichain.com" + "/api/training/catalog"; it("returns quantum_safe true only for valid non-revoked key", async () => { const ok = await tryHandleTrainingRoutes(new Request(CATALOG_URL), VALID_ENV); expect(((await ok!.json()) as { quantum_safe: boolean }).quantum_safe).toBe(true); const revoked = await tryHandleTrainingRoutes(new Request(CATALOG_URL), VALID_ENV, ["mldsa87-test-kid"]); expect(((await revoked!.json()) as { quantum_safe: boolean }).quantum_safe).toBe(false); const invalid = await tryHandleTrainingRoutes(new Request(CATALOG_URL), { RECEIPT_MLDSA87_SIGNING_KEY: "bad", RECEIPT_MLDSA87_KID: "mldsa87-test-kid" }); expect(((await invalid!.json()) as { quantum_safe: boolean }).quantum_safe).toBe(false); }); });
