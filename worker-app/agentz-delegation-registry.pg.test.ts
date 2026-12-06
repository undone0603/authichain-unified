/** Isolated PostgreSQL-engine tests for the AgentZ owner-delegation registry. */
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const MIGRATION =
  "supabase/migrations/20261206155217_owner_delegation_revocation_registry.sql";
const OWNER = "github:undone0603";
const KEY_ID = "161710136";
const FINGERPRINT =
  "SHA256:1lFH2QVYsQ0YbAVRHQJLz6DL1pdo6/RlGPaiGyCc8Lg";
const DELEGATE =
  "did:key:z6MkinQCrMW7nC1FLNVRUgoMX7ZdKR2b8go5xhZajZzSvjn9";
const SCOPE = "host-runtime-evidence-only";
const AUDIENCE = "agentz://execution-boundary/v1";
const DIGEST = "a".repeat(64);
const REVOCATION_DIGEST = "b".repeat(64);
const RUNTIME_DIGEST = "c".repeat(64);
const SIGNATURE =
  "-----BEGIN SSH SIGNATURE-----\n" +
  "A".repeat(100) +
  "\n-----END SSH SIGNATURE-----";

let db: PGlite;

function eventRow(
  eventType: "owner_delegation.issued" | "owner_delegation.revoked",
  overrides: Record<string, unknown> = {},
) {
  const issuedAt = new Date(Date.now() - 10_000).toISOString();
  const expiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
  const isIssue = eventType === "owner_delegation.issued";
  return {
    event_type: eventType,
    delegation_id: "delegation-pg-0001",
    owner_principal: OWNER,
    owner_key_id: KEY_ID,
    owner_key_fingerprint: FINGERPRINT,
    delegate_did: DELEGATE,
    workflow_id: "synthetic_pg_runtime_audit",
    handler: "synthetic_pg_evidence",
    effect_id: "collect_host_runtime_evidence",
    request_sha256: "d".repeat(64),
    host_id: "synthetic-pg-host",
    runtime_identity_sha256: RUNTIME_DIGEST,
    scope: SCOPE,
    audience: AUDIENCE,
    mandate_sha256: DIGEST,
    event_sha256: isIssue ? DIGEST : REVOCATION_DIGEST,
    signature_namespace: isIssue
      ? "authichain-owner-delegation-v1"
      : "authichain-owner-revocation-v1",
    signed_payload: isIssue
      ? '{"fixture":"owner-signed-issuance"}'
      : '{"fixture":"owner-signed-revocation"}',
    signature_ssh: SIGNATURE,
    issued_at: issuedAt,
    expires_at: expiresAt,
    effective_at: isIssue ? issuedAt : new Date().toISOString(),
    reason_code: isIssue ? null : "OWNER_REVOKED",
    ...overrides,
  };
}

async function insert(row: Record<string, unknown>) {
  return db.query<{ event_id: string }>(
    "INSERT INTO public.agentz_owner_delegation_status_events " +
    "(event_type,delegation_id,owner_principal,owner_key_id," +
    "owner_key_fingerprint,delegate_did,workflow_id,handler,effect_id,request_sha256," +
    "host_id,runtime_identity_sha256,scope,audience,mandate_sha256,event_sha256," +
    "signature_namespace,signed_payload,signature_ssh,issued_at,expires_at,effective_at,reason_code) " +
    "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) " +
    "RETURNING event_id",
    [
      row.event_type, row.delegation_id, row.owner_principal, row.owner_key_id,
      row.owner_key_fingerprint, row.delegate_did, row.workflow_id, row.handler,
      row.effect_id, row.request_sha256, row.host_id, row.runtime_identity_sha256,
      row.scope, row.audience, row.mandate_sha256, row.event_sha256,
      row.signature_namespace, row.signed_payload, row.signature_ssh,
      row.issued_at, row.expires_at, row.effective_at, row.reason_code,
    ],
  );
}

async function claim(
  delegationId: string,
  mandateDigest: string,
  requestDigest = "d".repeat(64),
): Promise<string> {
  const result = await db.query<{ result: string }>(
    "SELECT public.claim_agentz_delegation_effect($1,$2,$3) AS result",
    [delegationId, mandateDigest, requestDigest],
  );
  return result.rows[0].result;
}

describe("AgentZ owner-delegation PostgreSQL registry", () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(
      "DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;" +
      "DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;" +
      "DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;" +
      "DO $$ BEGIN CREATE ROLE authichain_app NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;" +
      "CREATE SCHEMA IF NOT EXISTS private;"
    );
    // Model an older project with permissive Data API defaults; the migration
    // must explicitly revoke unsafe privileges on its protected tables.
    await db.exec(
      "ALTER DEFAULT PRIVILEGES IN SCHEMA public " +
      "GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLES " +
      "TO anon, authenticated, authichain_app, service_role;"
    );
    await db.exec(readFileSync(MIGRATION, "utf8"));
  });

  afterAll(async () => {
    if (db) await db.close();
  });

  it("installs RLS, narrow table privileges and a service-only atomic claim RPC", async () => {
    const result = await db.query<{
      event_rls: boolean;
      claims_rls: boolean;
      service_event_select: boolean;
      service_event_insert: boolean;
      service_event_update: boolean;
      service_event_delete: boolean;
      service_event_truncate: boolean;
      service_claims_insert: boolean;
      service_rpc_execute: boolean;
      anon_rpc_execute: boolean;
    }>(
      "SELECT " +
      " (SELECT relrowsecurity FROM pg_class WHERE oid='public.agentz_owner_delegation_status_events'::regclass) AS event_rls," +
      " (SELECT relrowsecurity FROM pg_class WHERE oid='public.agentz_owner_delegation_effect_claims'::regclass) AS claims_rls," +
      " has_table_privilege('service_role','public.agentz_owner_delegation_status_events','SELECT') AS service_event_select," +
      " has_table_privilege('service_role','public.agentz_owner_delegation_status_events','INSERT') AS service_event_insert," +
      " has_table_privilege('service_role','public.agentz_owner_delegation_status_events','UPDATE') AS service_event_update," +
      " has_table_privilege('service_role','public.agentz_owner_delegation_status_events','DELETE') AS service_event_delete," +
      " has_table_privilege('service_role','public.agentz_owner_delegation_status_events','TRUNCATE') AS service_event_truncate," +
      " has_table_privilege('service_role','public.agentz_owner_delegation_effect_claims','INSERT') AS service_claims_insert," +
      " has_function_privilege('service_role','public.claim_agentz_delegation_effect(text,text,text)','EXECUTE') AS service_rpc_execute," +
      " has_function_privilege('anon','public.claim_agentz_delegation_effect(text,text,text)','EXECUTE') AS anon_rpc_execute",
    );
    expect(result.rows[0]).toMatchObject({
      event_rls: true,
      claims_rls: true,
      service_event_select: true,
      service_event_insert: true,
      service_event_update: false,
      service_event_delete: false,
      service_event_truncate: false,
      service_claims_insert: false,
      service_rpc_execute: true,
      anon_rpc_execute: false,
    });
  });

  it("returns unknown for an absent delegation and enforces one-use claims", async () => {
    expect(await claim("missing-delegation-0001", DIGEST)).toBe("unknown");
    const issue = eventRow("owner_delegation.issued");
    await insert(issue);
    const status = await db.query<{ status: string; mandate_sha256: string }>(
      "SELECT status,mandate_sha256 FROM public.agentz_owner_delegation_current_status WHERE delegation_id=$1",
      [issue.delegation_id],
    );
    expect(status.rows[0]).toEqual({ status: "active", mandate_sha256: DIGEST });
    expect(await claim(String(issue.delegation_id), "f".repeat(64))).toBe("unknown");
    expect(await claim(String(issue.delegation_id), DIGEST, "e".repeat(64))).toBe("unknown");
    expect(await claim(String(issue.delegation_id), DIGEST)).toBe("claimed");
    expect(await claim(String(issue.delegation_id), DIGEST)).toBe("replay");
  });

  it("rejects a revocation that does not match the exact issued host/runtime grant", async () => {
    const issue = eventRow("owner_delegation.issued", {
      delegation_id: "delegation-pg-mismatch",
      event_sha256: "e".repeat(64),
      mandate_sha256: "e".repeat(64),
    });
    await insert(issue);
    const revoke = eventRow("owner_delegation.revoked", {
      delegation_id: "delegation-pg-mismatch",
      mandate_sha256: "e".repeat(64),
      event_sha256: "f".repeat(64),
      host_id: "different-host",
      issued_at: issue.issued_at,
      expires_at: issue.expires_at,
    });
    await expect(insert(revoke)).rejects.toThrow(
      /revocation does not bind the exact issued delegation/,
    );
  });

  it("serializes revocation against the final claim and makes subsequent claims deny", async () => {
    const issue = eventRow("owner_delegation.issued", {
      delegation_id: "delegation-pg-revoked",
      event_sha256: "1".repeat(64),
      mandate_sha256: "1".repeat(64),
    });
    await insert(issue);
    const revoke = eventRow("owner_delegation.revoked", {
      delegation_id: issue.delegation_id,
      mandate_sha256: issue.mandate_sha256,
      event_sha256: "2".repeat(64),
      issued_at: issue.issued_at,
      expires_at: issue.expires_at,
    });
    await insert(revoke);
    expect(await claim(String(issue.delegation_id), String(issue.mandate_sha256))).toBe("revoked");
    const status = await db.query<{ status: string }>(
      "SELECT status FROM public.agentz_owner_delegation_current_status WHERE delegation_id=$1",
      [issue.delegation_id],
    );
    expect(status.rows[0].status).toBe("revoked");
  });

  it("returns expired for an issued mandate after its expiry", async () => {
    const now = Date.now();
    const issuedAt = new Date(now - 120_000).toISOString();
    const expiresAt = new Date(now - 1_000).toISOString();
    const issue = eventRow("owner_delegation.issued", {
      delegation_id: "delegation-pg-expired",
      event_sha256: "3".repeat(64),
      mandate_sha256: "3".repeat(64),
      issued_at: issuedAt,
      expires_at: expiresAt,
      effective_at: issuedAt,
    });
    await insert(issue);
    expect(await claim(String(issue.delegation_id), String(issue.mandate_sha256))).toBe("expired");
    const status = await db.query<{ status: string }>(
      "SELECT status FROM public.agentz_owner_delegation_current_status WHERE delegation_id=$1",
      [issue.delegation_id],
    );
    expect(status.rows[0].status).toBe("expired");
  });

  it("prevents update, delete and truncate even when attempted by the test owner", async () => {
    const issue = eventRow("owner_delegation.issued", {
      delegation_id: "delegation-pg-immutable",
      event_sha256: "4".repeat(64),
      mandate_sha256: "4".repeat(64),
    });
    await insert(issue);
    await expect(db.exec(
      "UPDATE public.agentz_owner_delegation_status_events SET reason_code='tamper' " +
      "WHERE delegation_id='delegation-pg-immutable'",
    )).rejects.toThrow(/append-only/);
    await expect(db.exec(
      "DELETE FROM public.agentz_owner_delegation_status_events " +
      "WHERE delegation_id='delegation-pg-immutable'",
    )).rejects.toThrow(/append-only/);
    await expect(db.exec(
      "TRUNCATE public.agentz_owner_delegation_effect_claims",
    )).rejects.toThrow(/append-only/);
  });
});
