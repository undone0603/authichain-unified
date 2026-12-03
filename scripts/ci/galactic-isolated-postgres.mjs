import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
const url = new URL(process.env.DPP_TEST_DATABASE_URL ?? "");
assert.equal(process.env.CIRCLECI, "true");
assert.equal(process.env.DPP_ISOLATED_POSTGRES, "true");
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname));
assert.equal(url.port, "5432");
assert.equal(url.pathname, "/dpp_ci");
assert.equal(url.username, "dpp_ci");
assert.equal(process.env.SUPABASE_SERVICE_ROLE_KEY, undefined);
const open = async () => {
  const c = new pg.Client({
    connectionString: url.href,
    connectionTimeoutMillis: 5000,
  });
  await c.connect();
  return c;
};
const key =
  "8453:0x" + "1".repeat(40) + ":0x" + "2".repeat(40) + ":0x" + "3".repeat(64);
const tx = "0x" + "4".repeat(64);
const sql = "SELECT public.x402_atomic_recovery($1,$2,$3,$4,$5) AS r";
const call = async (
  op,
  b = "binding",
  challenge = null,
  body = null,
  k = key
) => {
  const c = await open();
  try {
    await c.query("SET ROLE service_role");
    return (await c.query(sql, [op, k, b, challenge, body])).rows[0].r;
  } finally {
    await c.end();
  }
};
const c = await open();
try {
  assert.equal(
    (await c.query("SELECT to_regclass('public.x402_atomic_claims') AS t"))
      .rows[0].t,
    null
  );
  await c.query(
    await readFile(
      new URL(
        "../../supabase/migrations/20261202145500_x402_atomic_recovery.sql",
        import.meta.url
      ),
      "utf8"
    )
  );
  await c.query(
    "CREATE TABLE IF NOT EXISTS public.automation_logs (workflow_name text,payload text,created_at timestamp DEFAULT (now() AT TIME ZONE 'UTC'))"
  );
  const reservation = {
    amountAtomic: "10000",
    capAtomic: "40000",
    verifyAtomic: "50000",
  };
  await assert.rejects(
    call("claim", "binding", null, reservation),
    /policy unavailable/
  );
  await c.query(
    "INSERT INTO public.x402_atomic_policy(cap_atomic,verify_atomic) VALUES (40000,50000)"
  );
  await assert.rejects(
    call("claim", "binding", null, { ...reservation, capAtomic: "99999999" }),
    /policy unavailable/
  );
  const claims = await Promise.all(
    Array.from({ length: 24 }, () =>
      call("claim", "binding", null, reservation)
    )
  );
  assert.equal(claims.filter(Boolean).length, 1);
  const challenge = await call("issue");
  const attempts = await Promise.allSettled(
    Array.from({ length: 24 }, () =>
      call("finish", "binding", challenge, { txHash: tx })
    )
  );
  assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
  assert.deepEqual(await call("read"), { txHash: tx });
  assert.equal(await call("read", "wrong"), null);
  assert.equal(await call("claim", "other-product", null, reservation), false);
  await c.query(
    "INSERT INTO public.automation_logs(workflow_name,payload) VALUES ($1,$2)",
    ["x402_spend_ping", key.split(":")[2]]
  );
  const parallel = await Promise.all(
    Array.from({ length: 24 }, (_, i) =>
      call(
        "claim",
        "other-product",
        null,
        reservation,
        key.slice(0, -64) + (100 + i).toString(16).padStart(64, "0")
      )
    )
  );
  assert.equal(parallel.filter(Boolean).length, 2);
  assert.equal(
    await call(
      "claim",
      "third-product",
      null,
      reservation,
      key.slice(0, -64) + "f".repeat(64)
    ),
    false
  );
  await c.query(
    "UPDATE public.x402_atomic_claims SET completed_at=now()-interval '25 hours' WHERE k=$1",
    [key]
  );
  await c.query(
    "UPDATE public.automation_logs SET created_at=now()-interval '25 hours'"
  );
  await c.query(
    "UPDATE public.x402_atomic_claims SET created_at=now()-interval '25 hours' WHERE completed_at IS NULL"
  );
  const after = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      call(
        "claim",
        "third-product",
        null,
        reservation,
        key.slice(0, -64) + (200 + i).toString(16).padStart(64, "0")
      )
    )
  );
  assert.equal(
    after.filter(Boolean).length,
    2,
    "unresolved reservations must remain counted"
  );
  console.log("CROSS_PRODUCT_ROLLING_CAP_AND_AMBIGUOUS_RESERVATION_PASS");
  const rpcOnlyTables = [
    "public.x402_atomic_policy",
    "public.x402_atomic_claims",
    "public.x402_recovery_challenges",
  ];
  for (const role of ["anon", "authenticated", "service_role"]) {
    const acl = (
      await c.query(
        "SELECT has_function_privilege($1,'public.x402_atomic_recovery(text,text,text,uuid,jsonb)','EXECUTE') AS f",
        [role]
      )
    ).rows[0];
    assert.equal(acl.f, role === "service_role");
    const direct = await c.query(
      `SELECT table_name, privilege
       FROM unnest($2::text[]) AS tables(table_name)
       CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']::text[]) AS privileges(privilege)
       WHERE has_table_privilege($1, table_name, privilege)
       ORDER BY table_name, privilege`,
      [role, rpcOnlyTables]
    );
    assert.deepEqual(
      direct.rows,
      [],
      `${role} must not have direct privileges on SECURITY DEFINER RPC-only recovery tables`
    );
  }
  console.log("GALACTIC_POSTGRES_24_CLAIMS_24_RECOVERIES_RPC_ONLY_ACL_PASS");
} finally {
  await c.end();
}
