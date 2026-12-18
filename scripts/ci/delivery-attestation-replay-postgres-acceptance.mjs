/** Prove atomic, durable, service-role-only delivery attestation replay consumption. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import pg from "pg";

const migrationPath = "supabase/migrations/20261214230000_delivery_attestation_replay.sql";
const migration = readFileSync(migrationPath, "utf8");
const migrationSha256 = createHash("sha256").update(migration).digest("hex");
const config = {
  host: "127.0.0.1",
  port: 5432,
  user: "postgres",
  password: process.env.PG_TEST_PASSWORD,
  database: "postgres",
};
assert(config.password, "isolated PostgreSQL password required");
const admin = new pg.Client(config);
await admin.connect();

const functionName = "public.consume_delivery_attestation(text, text, text, text, text, text)";
const rpc = async (client, values) => (
  await client.query(
    "select public.consume_delivery_attestation($1,$2,$3,$4,$5,$6) as consumed",
    values,
  )
).rows[0].consumed;

try {
  await admin.query(`
    do $$
    begin
      if not exists (select 1 from pg_roles where rolname = 'service_role') then
        create role service_role nologin;
      end if;
      if not exists (select 1 from pg_roles where rolname = 'anon') then
        create role anon nologin;
      end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        create role authenticated nologin;
      end if;
    end
    $$;
  `);
  await admin.query(migration);

  const serviceCanExecute = (await admin.query(
    "select has_function_privilege('service_role', $1, 'EXECUTE') as allowed",
    [functionName],
  )).rows[0].allowed;
  assert.equal(serviceCanExecute, true);
  for (const role of ["anon", "authenticated"]) {
    const canExecute = (await admin.query(
      "select has_function_privilege($1, $2, 'EXECUTE') as allowed",
      [role, functionName],
    )).rows[0].allowed;
    assert.equal(canExecute, false, `${role} must not execute the replay RPC`);
  }

  const values = [
    "attest-concurrency-001",
    "delivery-concurrency-001",
    "recipient-001",
    "https://independent-evaluator.example",
    "evaluator-key-01",
    "a".repeat(64),
  ];
  const callers = await Promise.all([1, 2].map(async () => {
    const client = new pg.Client(config);
    await client.connect();
    try {
      await client.query("begin");
      await client.query("set local role service_role");
      const consumed = await rpc(client, values);
      await client.query("commit");
      return consumed;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      await client.end();
    }
  }));
  assert.deepEqual(callers.sort(), [false, true], "exactly one concurrent receipt consumption must win");

  await admin.query("begin");
  await admin.query("set local role service_role");
  const replay = await rpc(admin, values);
  await admin.query("rollback");
  assert.equal(replay, false, "same attestation and delivery must be rejected");

  const duplicateDelivery = [...values];
  duplicateDelivery[0] = "attest-different-id";
  await admin.query("begin");
  await admin.query("set local role service_role");
  const deliveryReplay = await rpc(admin, duplicateDelivery);
  await admin.query("rollback");
  assert.equal(deliveryReplay, false, "delivery ID reuse must be rejected");

  const duplicateAttestation = [...values];
  duplicateAttestation[1] = "delivery-different-id";
  await admin.query("begin");
  await admin.query("set local role service_role");
  const attestationReplay = await rpc(admin, duplicateAttestation);
  await admin.query("rollback");
  assert.equal(attestationReplay, false, "attestation ID reuse must be rejected");

  let directReadDenied = false;
  await admin.query("begin");
  try {
    await admin.query("set local role service_role");
    await admin.query("select * from public.delivery_attestation_consumptions");
  } catch (error) {
    directReadDenied = error.code === "42501";
  } finally {
    await admin.query("rollback");
  }
  assert.equal(directReadDenied, true, "service role must use the narrow RPC, not direct table access");

  const count = (await admin.query(
    "select count(*)::int as count from public.delivery_attestation_consumptions where attestation_id = $1",
    [values[0]],
  )).rows[0].count;
  assert.equal(count, 1, "one durable ledger row must exist after concurrent attempts");

  let mutationDenied = false;
  try {
    await admin.query(
      "update public.delivery_attestation_consumptions set receipt_sha256 = $1 where attestation_id = $2",
      ["b".repeat(64), values[0]],
    );
  } catch (error) {
    mutationDenied = /append-only/.test(error.message);
  }
  assert.equal(mutationDenied, true, "consumption ledger must be append-only");

  console.log(JSON.stringify({
    result: "PASS",
    migration_sha256: migrationSha256,
    concurrent_consumptions: callers,
    duplicate_attestation_rejected: !attestationReplay,
    duplicate_delivery_rejected: !deliveryReplay,
    service_role_rpc_only: true,
    anon_authenticated_denied: true,
    append_only: true,
    durable_rows: count,
    checked_at: new Date().toISOString(),
  }));
} finally {
  await admin.end();
}
