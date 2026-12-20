# Pre-migration release gate

**Purpose:** prove the four production prerequisites before any *new* database migration is run.

**Status:** read-only gate script added on \`ops/pre-migration-gate-qron-book-route\`. It has not been run against production from this branch. It never applies SQL, runs a migration, changes GitHub settings or secrets, deploys a Worker, or modifies DNS.

## Run

Execute from the full, clean repository checkout on the protected self-hosted release runner, with the following values injected by the secure environment. Do not print them, put them in command arguments, commit them, or paste them into chat.

| Input | Purpose |
| --- | --- |
| \`AUTHICHAIN_PRODUCTION_SUPABASE_DB_URL\` | Correct production Postgres direct or project-scoped pooler URL used by the existing DB preflight |
| \`AUTHICHAIN_PRODUCTION_SUPABASE_PROJECT_REF\` | Protected production Supabase project ref |
| \`EXPECTED_SUPABASE_REF\` | Independent project ref supplied by the release dispatch/configuration; must exactly match the protected ref |
| \`RUNTIME_EXPECTED_DB_SYSTEM_IDENTIFIER\` | Out-of-band PostgreSQL cluster identifier |
| \`RUNTIME_EXPECTED_DATABASE_NAME\` | Independently pinned PostgreSQL database name |
| \`RUNTIME_ATTESTATION_URL\` | \`https://authichain.com/api/internal/runtime-db-attestation\` |
| \`RUNTIME_ATTESTATION_KEY\` | Dedicated operator Bearer token for the protected runtime probe |
| \`GH_TOKEN\` | Read-only GitHub token authorized to read production environment policy and workflow runs |
| \`REPOSITORY\` | \`undone0603/authichain-unified\` |
| \`EXPECTED_SHA\` | Exact 40-character current \`main\` SHA |

Run: \`node scripts/ci/pre-migration-gate.mjs\`

A successful run prints \`PRE_MIGRATION_GATE=PASS\` and a sanitized evidence summary. Any missing, mismatched, stale, or ambiguous check exits non-zero with \`PRE_MIGRATION_GATE=HOLD\`. The script does not expose any secret values.

## What it verifies

1. **Correct database identity and role boundary.** The configured DB URL must be either the direct database host for the pinned project or that project's Supabase pooler with the project-scoped username. The existing \`verify-runtime-attestation-production.sh\` is then run with TLS required and PostgreSQL read-only mode. It verifies the baseline runtime-attestation migration is already present, the expected cluster ID and database name match, \`service_role\` can execute the identity RPC, and \`anon\` / \`authenticated\` cannot.
2. **Administrator-bypass restriction.** The GitHub \`production-supabase\` environment must deploy only from protected branches, have at least one required reviewer, and report \`can_admins_bypass=false\`. A conservative source scan also fails on known high-confidence auth-disable/bypass control identifiers in production source and workflow files. That scan is a tripwire, not a formal proof of every authorization path. The gate also separately checks the two active shared-admin credential handlers: the `ADMIN_DASHBOARD_KEY` helper must enforce its minimum length, fail closed when unset, and use constant-time comparison; the API gateway's `X-Admin-Key` must be checked against a separately configured `ADMIN_SECRET` with constant-time comparison. Those are authenticated admin credentials, not bypass switches.
3. **Successful exact-SHA releases.** The latest manual \`main\` release run for both \`deploy-authichain-com.yml\` and \`deploy-authichain-app.yml\` must be completed successfully at \`EXPECTED_SHA\`. An earlier green run, an in-progress deployment, a failed run, or a run from another commit does not pass.
4. **Positive server-auth / negative anonymous proof.** The live probe first calls \`/api/internal/runtime-db-attestation\` without credentials and requires HTTP 401. It then sends the dedicated Bearer credential and requires HTTP 200, \`verified=true\`, the exact deployed SHA, and matching fingerprints from the app's actual \`DATABASE_URL\` connection and the webhook's Supabase service-role client.

The existing runtime endpoint checks the live app's actual \`DATABASE_URL\`, \`NEXT_PUBLIC_SUPABASE_URL\`, and \`SUPABASE_SERVICE_ROLE_KEY\`; the \`AUTHICHAIN_PRODUCTION_SUPABASE_DB_URL\` runner secret is separately used by the read-only production DB preflight. The two URL paths must not be assumed to be interchangeable.

## Ordering and HOLD policy

Run this script only after the relevant Worker releases are complete and before the migration workflow is authorized. A pass is evidence that the stated preconditions were observed at that time; it is not authorization to run a migration. Preserve \`HOLD\` if any one condition fails. In particular, an HTTP 404 during the protected \`production-supabase\` preflight is not a reason to skip the check, substitute a guessed project URL, or migrate anyway.

The existing \`20261116153000_runtime_database_identity_attestation\` migration is a baseline prerequisite checked by this read-only gate. This script does not apply it or any subsequent migration.
