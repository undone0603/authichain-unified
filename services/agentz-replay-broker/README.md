# AgentZ replay broker service

Separate process and credential boundary, but **not a separate database**: `DATABASE_URL` must point to the same Postgres database that owns `public.founder_exit_actions`. This is required so one database transaction consumes the signed one-shot delegation claim and creates/transitions the corresponding action to `authorized / permitted` together.

AgentZ receives only the HTTPS broker URL and revocable runtime API token. It never receives `DATABASE_URL` or the owner private key. The broker pins the owner's Ed25519 public key and verifies the signed delegation, exact workflow scope, source SHA, request ID, expiry, and signed revocation snapshot before calling `agentz_authz.authorize_action_once`.

The runtime database login is a dedicated `authichain_replay_runtime` role. It is `NOINHERIT`, has no role memberships, no direct table/DDL/role privileges, and EXECUTE only on `authorize_action_once` and `transition_action`. The admin database login is a separate `authichain_replay_admin` role with EXECUTE only on `publish_revocations`. Each SECURITY DEFINER function verifies the actual `session_user` is its designated login, so even a superuser DSN used by mistake is rejected. The `authichain_replay_owner` role is `NOLOGIN`, has no memberships, and owns the narrow SECURITY DEFINER functions. Do not reuse the Supabase `service_role` key or grant it membership in any replay role.

The database trigger independently blocks non-runtime database sessions (including Supabase `service_role`) from changing the state or history of an AgentZ action. A separate `agentz_authz.transition_action` SECURITY DEFINER RPC accepts lifecycle transitions only when the actual `session_user` is `authichain_replay_runtime`; the RPC enforces expected-state compare-and-swap, the state-transition graph, revocation rechecks serialized with revocation publication, and a server-generated history actor. The broker exposes this operation at `POST /v1/actions/{action_id}/transition`, protected by the runtime API token. The trigger continues to block unauthorized AgentZ inserts, binding changes, skipped history appends, truncation/trigger paths, and success without an independent verification receipt. The service role may retain non-AgentZ ledger DML needed by existing webhook workflows.

## Required migration and variables

Apply `supabase/migrations/20261212190000_agentz_atomic_action_authorization.sql` and then `supabase/migrations/20261212210000_agentz_lifecycle_transition_writer.sql` only after review and only to the ledger's existing database. The migration fails closed if legacy replay claims cannot be reconciled to action rows; archive/reconcile those claims explicitly rather than silently carrying them forward. Provision runtime/admin credentials out-of-band after migration. Before enabling claims, publish the complete current owner-signed revocation snapshot once with `expected_sequence=0` into the pristine store; sequence zero is valid only for an empty revoked-ID set. Thereafter sequence increments must be exactly one. If the signed snapshot is incremental, replay every signed update in order instead of bootstrapping across a gap.

- Runtime variables: `AGENTZ_REPLAY_RUNTIME_TOKEN`, `AGENTZ_OWNER_PUBLIC_KEY`, `DATABASE_URL` (same ledger database; runtime-only DB login).
- Admin variables: `AGENTZ_REPLAY_ADMIN_TOKEN` and `ADMIN_DATABASE_URL` (separate admin API token and admin-only DB login).

The broker process remains the Ed25519 verification boundary. The database function enforces claim expiry, revocation sequence/hash, one-shot use, action binding, and atomic transition, but does not verify Ed25519 itself. Keep the runtime DB credential confined to the broker process.

This source change does not apply the migration, provision credentials, deploy the service, or authorize production execution.
