# Production pre-migration gate

**Status:** read-only gate implementation on a feature branch. It has not been merged or run against production. It contains no migration command.

## What the workflow checks

Run the manual GitHub Actions workflow named **Read-only pre-migration production gate** from protected main, with the independently verified 20-character production Supabase project reference.

1. **Database and REST target:** The supplied project reference must match the protected environment project reference. The database URL must identify that same project (direct Postgres or Supabase transaction pooler). The Supabase REST URL must identify the same project and its /rest/v1/ route must return HTTP 200 or 401, not 404. The existing PostgreSQL identity probe runs with default_transaction_read_only enabled and checks the pinned database system identifier/name and function privileges; it does not write to the database. The same job runs a tracked-repository source scan for known auth-disable/admin-bypass flags and service-role-to-anon fallback expressions. It includes every runtime/config root (including worker-app, worker, api, agentz, mcp, nested apps, packages, and future deployable roots) and excludes only documentation, test/fixture/example scaffolding, and generated build output. A match or scan error blocks the gate; matched source lines are not printed. Server-side health and dashboard probes require the service-role key explicitly and fail closed when it is absent; they do not fall back to a public anon key.
2. **Production environment protections:** GitHub's environment response must show protected-branch deployment policy and at least one required reviewer. Main itself must be protected. The documented environment GET response includes reviewer and branch-policy data; it does not document the administrator-bypass setting. Therefore, unless the response explicitly returns can_admins_bypass=false, the workflow requires three protected production-supabase environment secrets:
   - AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_DISABLED = true
   - AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_EVIDENCE_SHA256 = SHA-256 of the retained administrator-settings evidence
   - AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_VERIFIED_AT = UTC timestamp of that evidence, no more than 30 days old

   The evidence must be captured by an administrator after confirming that environment-protection bypass by administrators is disabled. Store the screenshot/export securely and preserve the hash; the gate checks the attestation fields and timestamp but cannot independently inspect a GitHub UI screenshot.
3. **Worker releases:** The latest main-branch run of Deploy authichain-com and Deploy authichain-app must both be completed successfully, and both release SHAs must exactly equal the current protected main SHA. A failed or in-progress latest release run, or a successful but stale release SHA, blocks the gate—even if an older Worker version is still serving traffic.
4. **Server credential and anonymous denial:** The internal runtime database-attestation route must return HTTP 401 or 403 without a credential, then HTTP 200 with RUNTIME_ATTESTATION_KEY. The authenticated response must match the deployed authichain-app commit SHA and show both the actual Postgres application connection and the Stripe webhook Supabase service-role connection as verified against the same independently pinned database identity.

## Required protected environment values

The database job reads these secrets from the protected **production-supabase** environment, without printing their values:
- AUTHICHAIN_PRODUCTION_SUPABASE_DB_URL
- AUTHICHAIN_PRODUCTION_SUPABASE_PROJECT_REF
- RUNTIME_EXPECTED_DB_SYSTEM_IDENTIFIER
- RUNTIME_EXPECTED_DATABASE_NAME
- NEXT_PUBLIC_SUPABASE_URL
- NEXT_PUBLIC_SUPABASE_ANON_KEY
- AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_DISABLED
- AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_EVIDENCE_SHA256
- AUTHICHAIN_PRODUCTION_SUPABASE_ADMIN_BYPASS_VERIFIED_AT

The dispatch input supabase_project_ref is a separate expected value, not copied from the DB URL or secret.

The runtime job reads these secrets only from the protected **production-cloudflare** environment:
- RUNTIME_ATTESTATION_URL
- RUNTIME_ATTESTATION_KEY

The two workflow jobs remain separate because GitHub makes secrets available only from the environment attached to each job; the design does not copy the bearer key into production-supabase.

The regular Worker release preflight invokes the shared environment-policy helper before entering the protected environment and therefore does not receive environment-only attestation secrets. It continues to enforce the protected-branch and required-reviewer rules. This dedicated migration gate passes an explicit attestation object and fails closed when GitHub omits the administrator-bypass field; the ordinary release preflight does not substitute for this migration gate.

## Expected present blocker

If Deploy authichain-app #13 remains the latest main-branch run and its production-supabase preflight is still failing with HTTP 404, this gate should fail at the release-state or REST-target check. Do not accept the previously deployed authichain-app version as evidence that the latest release passed.

## Run and interpret

1. Merge the gate implementation through normal review and protected CI.
2. In GitHub Actions, choose Read-only pre-migration production gate, target protected main, and supply the independently verified production Supabase project ref.
3. Approve the production-supabase job only after confirming its required reviewers and administrator-bypass evidence. The separate production-cloudflare job uses that environment’s existing protection and only reads its runtime attestation key.
4. Preserve the workflow run URL, exact main SHA, status, and redacted evidence summary.
5. Only the exact terminal result PRE_MIGRATION_GATES_PASSED means the four gates passed. Any missing secret, missing API field without a current attestation, non-successful release, 404, anonymous response other than 401 or 403, or server attestation other than matching 200 leaves the release on HOLD.

This workflow does not apply SQL, create tables, run DDL, deploy either Worker, create payment sessions, submit payments, or send email. A separate change with its own authorization and reviewed migration plan is required to run any migration.
