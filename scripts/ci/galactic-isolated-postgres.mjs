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
const call = async (op, b = "binding", challenge = null, body = null) => {
  const c = await open();
  try {
    await c.query("SET ROLE service_role");
    return (await c.query(sql, [op, key, b, challenge, body])).rows[0].r;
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
  const claims = await Promise.all(
    Array.from({ length: 24 }, () => call("claim"))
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
  for (const role of ["anon", "authenticated", "service_role"]) {
    const acl = (
      await c.query(
        "SELECT has_function_privilege($1,'public.x402_atomic_recovery(text,text,text,uuid,jsonb)','EXECUTE') AS f,has_table_privilege($1,'public.x402_atomic_claims','SELECT') AS t",
        [role]
      )
    ).rows[0];
    assert.equal(acl.f, role === "service_role");
    assert.equal(acl.t, false);
  }
  console.log("GALACTIC_POSTGRES_24_CLAIMS_24_RECOVERIES_ACL_PASS");
} finally {
  await c.end();
}
