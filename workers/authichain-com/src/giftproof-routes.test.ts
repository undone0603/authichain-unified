import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { assertNoBannedCopy } from "./docs-pages";
import { GIFTPROOF_TOOLS, tryHandleGiftProofRoutes } from "./giftproof-routes";

function eventHash(ev: Record<string, unknown>): string {
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(ev).sort()) sorted[k] = ev[k];
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

describe("GiftProof Worker routes", () => {
  it("serves /giftproof HTML page with security headers and zero banned copy", async () => {
    const res = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/giftproof")
    );
    expect(res?.status).toBe(200);
    expect(res?.headers.get("x-frame-options")).toBe("DENY");
    const html = await res!.text();
    expect(html).toContain("GiftProof");
    expect(html).toContain("15 Discoverable MCP / A2A Tools");
    expect(html.toLowerCase()).not.toContain("world's first");
    expect(assertNoBannedCopy(html)).toEqual([]);
  });

  it("exposes all 15 tools and honest rail statuses", async () => {
    expect(GIFTPROOF_TOOLS.length).toBe(15);
    const toolsRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/tools")
    );
    expect(toolsRes?.status).toBe(200);
    const toolsJson = (await toolsRes!.json()) as { count: number };
    expect(toolsJson.count).toBe(15);

    const railsRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/rails")
    );
    const railsJson = (await railsRes!.json()) as {
      live_checkout_enabled: boolean;
      public_campaigns_enabled: boolean;
    };
    expect(railsJson.live_checkout_enabled).toBe(false);
    expect(railsJson.public_campaigns_enabled).toBe(false);
  });

  it("verifies valid hash chain and rejects tampered event", async () => {
    const prev = "0".repeat(64);
    const core = {
      sequence: 1,
      event_type: "work_accepted",
      actor_role: "buyer",
      actor_id: "buyer-1",
      amount_minor: null,
      evidence: { work_ref: "job-1" },
      occurred_at: "2026-12-28T02:00:00Z",
      previous_hash: prev,
    };
    const validHash = eventHash(core);
    const okRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/verify-chain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events: [{ ...core, event_hash: validHash }] }),
      })
    );
    const okJson = (await okRes!.json()) as { valid: boolean; status: string };
    expect(okJson.valid).toBe(true);
    expect(okJson.status).toBe("PASS");

    const badRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/verify-chain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          events: [{ ...core, actor_id: "attacker", event_hash: validHash }],
        }),
      })
    );
    const badJson = (await badRes!.json()) as {
      valid: boolean;
      reasons: string[];
    };
    expect(badJson.valid).toBe(false);
    expect(badJson.reasons).toContain("event_hash_mismatch_at_1");

    const wrongMethod = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/verify-chain", {
        method: "GET",
      })
    );
    expect(wrongMethod?.status).toBe(405);
  });
});
