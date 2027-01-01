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

  it("persists valid D1 audit bundles, enforces idempotency, and fails closed", async () => {
    const store = new Map<string, Record<string, unknown>>();
    const mockDb = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        return {
          bind(...args: unknown[]) {
            bound = args;
            return this;
          },
          async run() {
            if (sql.startsWith("INSERT INTO giftproof_audit_bundles")) {
              const bundle_id = String(bound[0]);
              if (!store.has(bundle_id)) {
                store.set(bundle_id, {
                  bundle_id,
                  surface: bound[1],
                  chain_head_hash: bound[2],
                  event_count: bound[3],
                  valid: 1,
                  payload_sha256: bound[4],
                  payload_json: bound[5],
                  created_at: bound[6],
                });
              }
            }
            return { success: true };
          },
          async first() {
            if (sql.includes("WHERE bundle_id = ?1")) {
              return store.get(String(bound[0])) ?? null;
            }
            return null;
          },
          async all() {
            return {
              results: Array.from(store.values()).map(r => ({
                bundle_id: r.bundle_id,
                surface: r.surface,
                chain_head_hash: r.chain_head_hash,
                event_count: r.event_count,
                valid: r.valid,
                payload_sha256: r.payload_sha256,
                created_at: r.created_at,
              })),
            };
          },
        };
      },
    } as unknown as D1Database;

    const prev = "0".repeat(64);
    const core = {
      sequence: 1,
      event_type: "work_accepted",
      actor_role: "buyer",
      actor_id: "buyer-d1",
      amount_minor: null,
      evidence: { work_ref: "d1-job-1" },
      occurred_at: "2026-12-28T03:00:00Z",
      previous_hash: prev,
    };
    const validHash = eventHash(core);
    const validBody = { events: [{ ...core, event_hash: validHash }] };

    // Missing env.DB fails closed with 503
    const noDb = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/audit-bundles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validBody),
      })
    );
    expect(noDb?.status).toBe(503);

    // Valid POST persists -> 201
    const createRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/audit-bundles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validBody),
      }),
      { DB: mockDb }
    );
    expect(createRes?.status).toBe(201);
    const created = (await createRes!.json()) as {
      persisted: boolean;
      storage: string;
      bundle_id: string;
      chain_head_hash: string;
      payload_sha256: string;
      idempotent_replay: boolean;
    };
    expect(created.persisted).toBe(true);
    expect(created.storage).toBe("cloudflare_d1");
    expect(created.idempotent_replay).toBe(false);
    expect(created.chain_head_hash).toBe(validHash);

    // Duplicate POST is idempotent -> 200
    const replayRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/audit-bundles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validBody),
      }),
      { DB: mockDb }
    );
    expect(replayRes?.status).toBe(200);
    expect(((await replayRes!.json()) as { idempotent_replay: boolean }).idempotent_replay).toBe(true);

    // GET by id returns persisted events & matching payload_sha256
    const getRes = await tryHandleGiftProofRoutes(
      new Request(
        `https://authichain.com/api/giftproof/audit-bundles/${created.bundle_id}`
      ),
      { DB: mockDb }
    );
    expect(getRes?.status).toBe(200);
    const fetched = (await getRes!.json()) as {
      bundle_id: string;
      payload_sha256: string;
      events: unknown[];
    };
    expect(fetched.bundle_id).toBe(created.bundle_id);
    expect(fetched.payload_sha256).toBe(created.payload_sha256);
    expect(fetched.events.length).toBe(1);

    // GET collection lists metadata
    const listRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/audit-bundles"),
      { DB: mockDb }
    );
    expect(listRes?.status).toBe(200);
    expect(((await listRes!.json()) as { count: number }).count).toBe(1);

    // Tampered chain returns 422 and writes zero rows
    const badRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/audit-bundles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          events: [{ ...core, actor_id: "tamper", event_hash: validHash }],
        }),
      }),
      { DB: mockDb }
    );
    expect(badRes?.status).toBe(422);
    expect(store.size).toBe(1);

    // Forbidden credential field returns 400 and writes zero rows
    const credRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/audit-bundles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...validBody,
          card_number: "4111111111111111",
        }),
      }),
      { DB: mockDb }
    );
    expect(credRes?.status).toBe(400);
    expect(store.size).toBe(1);

    // Oversized body returns 413
    const bigRes = await tryHandleGiftProofRoutes(
      new Request("https://authichain.com/api/giftproof/audit-bundles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pad: "x".repeat(17000) }),
      }),
      { DB: mockDb }
    );
    expect(bigRes?.status).toBe(413);
  });
});
