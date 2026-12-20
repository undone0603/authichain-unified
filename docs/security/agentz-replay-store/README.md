# AgentZ atomic owner authorization

## Boundary

The replay broker and `public.founder_exit_actions` MUST use the same Postgres database. A separate replay database cannot atomically authorize an action in the operational ledger and is not supported by this design.

The broker verifies the owner's Ed25519-signed delegation and revocation snapshot, checks source binding and request scope, then calls `agentz_authz.authorize_action_once`. The database function inserts the unique delegation claim first, then creates/transitions the matching ledger action from `queued / awaiting_approval` to `authorized / permitted` in one transaction. Its initially-deferred foreign key guarantees the claim cannot commit without its action; the INSERT trigger requires that exact action claim in the same transaction, so even a forged queued AgentZ row cannot be inserted directly. A duplicate, stale revocation snapshot, revoked grant, constraint failure, or failed transition rolls back both the claim and action state. The migration refuses to carry forward legacy claims that lack an action binding; those records require explicit archive/reconciliation first.

The database serializes claims against revocation publication with a shared lock on the revocation-state row; the owner publisher takes an exclusive lock. The function records the delegation and snapshot hashes in the action's evidence references and an append-only history event. It does not claim execution or independent verification.

## Service-role boundary

`service_role` may retain the existing ledger DML required by non-AgentZ webhook workflows, but the database trigger rejects any AgentZ action inserted directly as authorized, any AgentZ transition to `authorized` without a claim for that exact action created in the same transaction, and any change to the AgentZ action's identity/source/delegation bindings. The trigger also enforces the action transition graph and requires every AgentZ state change to append exactly one matching history entry. `service_role` additionally loses DELETE, TRUNCATE, and TRIGGER privileges on the ledger plus CREATE on `public`; the migration fails if effective destructive/trigger-creation privileges remain. This change adds no independent-verifier receipt writer; AgentZ success remains blocked until a separately authorized verifier path can attach a valid receipt. `service_role` has no access to the `agentz_authz` tables and no EXECUTE permission on the authorization or revocation functions; it must not be a member of any replay role.

The broker runtime role is a dedicated `NOINHERIT`-isolated login with EXECUTE only on `authorize_action_once`; the function also checks `session_user` is exactly `authichain_replay_runtime`. The admin role can execute only `publish_revocations`, which checks `session_user` is exactly `authichain_replay_admin`. Even a superuser connection cannot accidentally use either function under the wrong login identity. Neither role may inherit from or be a member of the owner role. The owner role is `NOLOGIN`, has no role memberships, and owns the SECURITY DEFINER functions and authorization tables.

## Important trust boundary

The broker process is the cryptographic verification boundary for the owner's Ed25519 delegation and revocation envelopes. The database function independently enforces expiry, revocation sequence/hash, one-shot use, action binding, and atomic state transition, but it does not implement Ed25519 verification inside PostgreSQL. Therefore the broker runtime DB credential must remain confined to the broker process; it must never be placed in AgentZ or exposed to `service_role`. A compromised broker credential could call the narrow function with forged normalized claims, so independent credential custody and rotation remain required.

## Request-content and lifecycle capability binding

An owner-signed delegation now includes request_sha256 in addition to its workflow, source, request ID and validity interval. For HTTP operations, the digest commits the uppercase method, exact route path, query string, and SHA-256 of the exact raw request-body bytes. For direct CLI/core workflow calls, it commits the canonical JSON encoding of the parameter mapping. Changing an API payload, endpoint, method, or query therefore invalidates the owner grant even when the request ID and operation name are unchanged.

At claim time, the runtime creates a fresh 256-bit random transition capability and sends only its SHA-256 binding in the same atomic request that consumes the owner grant. The broker returns that capability only after the claim/action transaction commits. PostgreSQL stores the capability digest alongside the exact action ID; it never stores the bearer value. The transition endpoint no longer accepts the shared runtime bearer as authority to mutate arbitrary action IDs. It requires the per-action capability, and the SECURITY DEFINER transition function checks that its digest matches the claim for the action being changed. A capability for action A cannot transition action B.

After a handler returns, AgentZ records awaiting_external_result; it does not self-certify succeeded. Handler failure, API error, exception, or interruption is recorded as a failure/reconciliation outcome, with uncertain API side effects sent to reconciliation_required. The only path to succeeded remains a separately accepted independent-verifier receipt.

The owner must compute and sign the exact request digest before issuing a delegation. Capability values are transient runtime material; only their hashes belong in the ledger. No request grant, capability, or lifecycle event is produced by this documentation.

## Rollout gates

- Apply `supabase/migrations/20261212190000_agentz_atomic_action_authorization.sql` only after review and only to the same database as `founder_exit_actions`. Before enabling runtime claims, bootstrap the current complete owner-signed revocation snapshot once with `expected_sequence=0` (snapshot sequence may be zero or higher; sequence zero is valid only with an empty revoked-ID set); the database permits this only while the store is pristine. Thereafter every update must advance exactly one sequence. If the owner snapshot is incremental rather than complete, replay the signed history in order instead of using the bootstrap jump.
- Provision the dedicated runtime/admin DB credentials out-of-band; do not reuse the Supabase service-role key.
- Point broker `DATABASE_URL` and `ADMIN_DATABASE_URL` at that same database, using the runtime-only and admin-only credentials respectively.
- Run the real Postgres concurrency, revocation-race, role-separation, and service-role adversarial tests against a disposable database.
- Do not enable live AgentZ execution until the owner key, revocation publisher, source binding, runtime identity, and independent acceptance gates are separately satisfied.

This patch does not apply the migration, configure credentials, deploy the broker, or authorize production execution.
