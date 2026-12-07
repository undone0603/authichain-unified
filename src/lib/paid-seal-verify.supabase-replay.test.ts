import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  sealLookupCredentials,
  supabaseReplayStore,
} from "./paid-seal-verify";

const migration = readFileSync(
  fileURLToPath(new URL("../../supabase/migrations/20261207000000_atomic_x402_replay_claims.sql", import.meta.url)),
  "utf8"
);

describe("Supabase Postgres atomic x402 replay backend", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
    await db.exec(migration);
  });

  afterAll(async () => {
    await db.close();
  });

  it("serializes 32 independent claims to exactly one winner", async () => {
    const attempts = await Promise.all(
      Array.from({ length: 32 }, (_, i) =>
        db.query(
          "SELECT public.claim_x402_replay($1::text[], $2::uuid, 'pending', 604800) AS claimed",
          [["x402:nonce:parallel"], `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`]
        )
      )
    );
    const winners = attempts.filter(result => result.rows[0]?.claimed === true);
    expect(winners).toHaveLength(1);
  });

  it("rolls back every key when any key in a multi-key claim conflicts", async () => {
    const token = "00000000-0000-4000-8000-000000000101";
    expect((await db.query(
      "SELECT public.claim_x402_replay($1::text[], $2::uuid, 'pending', 604800) AS claimed",
      [["x402:nonce:occupied"], token]
    )).rows[0]?.claimed).toBe(true);

    const rejected = await db.query(
      "SELECT public.claim_x402_replay($1::text[], $2::uuid, 'pending', 604800) AS claimed",
      [["x402:nonce:new", "x402:nonce:occupied"], "00000000-0000-4000-8000-000000000102"]
    );
    expect(rejected.rows[0]?.claimed).toBe(false);
    const partial = await db.query(
      "SELECT replay_key FROM public.x402_replay_claims WHERE replay_key = 'x402:nonce:new'"
    );
    expect(partial.rows).toHaveLength(0);
  });

  it("prevents a stale owner from releasing or finalizing a newer claim", async () => {
    const key = ["x402:nonce:owned"];
    const owner = "00000000-0000-4000-8000-000000000201";
    const other = "00000000-0000-4000-8000-000000000202";
    expect((await db.query(
      "SELECT public.claim_x402_replay($1::text[], $2::uuid, 'pending', 604800) AS claimed",
      [key, owner]
    )).rows[0]?.claimed).toBe(true);
    expect((await db.query(
      "SELECT public.release_x402_replay($1::text[], $2::uuid) AS released",
      [key, other]
    )).rows[0]?.released).toBe(false);
    expect((await db.query(
      "SELECT public.settle_x402_replay($1::text[], $2::uuid, 'settled', 604800, 'x402:tx:stale') AS settled",
      [key, other]
    )).rows[0]?.settled).toBe(false);
    const stillOwned = await db.query(
      "SELECT claim_token::text FROM public.x402_replay_claims WHERE replay_key = $1",
      [key[0]]
    );
    expect(stillOwned.rows[0]?.claim_token).toBe(owner);
  });

  it("atomically finalizes the claim and transaction hash under the same owner", async () => {
    const key = ["x402:nonce:finalize"];
    const token = "00000000-0000-4000-8000-000000000301";
    expect((await db.query(
      "SELECT public.claim_x402_replay($1::text[], $2::uuid, 'pending', 300) AS claimed",
      [key, token]
    )).rows[0]?.claimed).toBe(true);
    expect((await db.query(
      "SELECT public.settle_x402_replay($1::text[], $2::uuid, 'settled', 604800, 'x402:tx:finalize') AS settled",
      [key, token]
    )).rows[0]?.settled).toBe(true);
    const rows = await db.query(
      "SELECT replay_key, value FROM public.x402_replay_claims WHERE replay_key = ANY($1::text[]) ORDER BY replay_key",
      [["x402:nonce:finalize", "x402:tx:finalize"]]
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.every(row => row.value === "settled")).toBe(true);
  });

  it("exposes the RPC adapter only for service-role credentials and uses owner tokens", async () => {
    expect(supabaseReplayStore(sealLookupCredentials({
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_ANON_KEY: "anon",
    }))).toBeNull();

    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return Response.json(true);
    }) as typeof fetch;
    const store = supabaseReplayStore(sealLookupCredentials({
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service",
    }), fetchImpl)!;

    expect(await store.claim?.(
      ["site:authichain-com:x402:nonce:rpc"],
      "pending",
      "00000000-0000-4000-8000-000000000401",
      { expirationTtl: 604800 }
    )).toBe(true);
    expect(await store.settle?.(
      ["site:authichain-com:x402:nonce:rpc"],
      "00000000-0000-4000-8000-000000000401",
      "settled",
      "site:authichain-com:x402:tx:rpc",
      { expirationTtl: 604800 }
    )).toBe(true);
    expect(await store.release?.(
      ["site:authichain-com:x402:nonce:rpc"],
      "00000000-0000-4000-8000-000000000401"
    )).toBe(true);
    expect(requests.map(request => request.url)).toEqual([
      "https://example.supabase.co/rest/v1/rpc/claim_x402_replay",
      "https://example.supabase.co/rest/v1/rpc/settle_x402_replay",
      "https://example.supabase.co/rest/v1/rpc/release_x402_replay",
    ]);
    expect(requests[0]?.body.p_claim_token).toBe("00000000-0000-4000-8000-000000000401");
    expect(requests[1]?.body.p_tx_key).toBe("site:authichain-com:x402:tx:rpc");
  });
});
