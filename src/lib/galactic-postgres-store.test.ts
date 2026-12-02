// @vitest-environment node
import { it, expect, vi } from "vitest";
import { bindGalacticPostgres } from "./galactic-postgres-store";
it("binds only server configured shared store, fails closed on RPC outage", async () => {
  const f = vi.fn<typeof fetch>();
  expect(() => bindGalacticPostgres({}, f)).toThrow();
  expect(() =>
    bindGalacticPostgres(
      {
        SUPABASE_URL: "http://fixture.invalid",
        SUPABASE_SERVICE_ROLE_KEY: "synthetic",
      },
      f
    )
  ).toThrow();
  const store = bindGalacticPostgres(
    {
      SUPABASE_URL: "https://fixture.invalid",
      SUPABASE_SERVICE_ROLE_KEY: "synthetic",
    },
    f
  );
  f.mockResolvedValueOnce(new Response("true"));
  expect(await store.claim("key", "binding", "10000")).toBe(true);
  expect(String(f.mock.calls[0][0])).toBe(
    "https://fixture.invalid/rest/v1/rpc/x402_atomic_recovery"
  );
  expect(JSON.parse(String(f.mock.calls[0][1]?.body))).toMatchObject({
    p_op: "claim",
    p_key: "key",
    p_binding: "binding",
    p_body: { amountAtomic: "10000" },
  });
  f.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
  await expect(store.claim("key", "binding", "10000")).rejects.toThrow(
    "atomic store unavailable"
  );
});
