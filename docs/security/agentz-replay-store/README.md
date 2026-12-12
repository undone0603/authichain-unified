# AgentZ replay store — implementation complete; production deployment HOLD

## Trust boundaries

1. AgentZ runtime holds only an HTTPS broker URL and a revocable runtime bearer credential. It has no SQL credentials, database URL, revocation-admin credential, or owner private key.
2. The separate replay broker pins the owner's Ed25519 public key and verifies the signed delegation, exact operation, source SHA, request ID, expiry, and signed revocation snapshot. It does not execute AgentZ actions.
3. A dedicated Postgres database is separate from AgentZ's operational Supabase database. The broker DB login can execute only `consume_delegation_once`; it cannot read or mutate tables directly.
4. A distinct owner-control-plane credential publishes signed revocation snapshots. Its DB login can execute only `publish_revocations`; the signing private key remains owner-controlled and isolated.

Never reuse AgentZ's broad Supabase service-role key or put DB credentials in the AgentZ container. A separate DB is not a separate trust boundary if AgentZ can obtain broker/admin DB credentials.

## Request protocol

- AgentZ sends its signed delegation and signed revocation snapshot to `POST /v1/claims`; the request ID is bound in the signed payload.
- Delegation binds `delegation_id`, exact operation scope (`api:<operation>` or workflow ID), immutable source SHA, request ID, issued-at, and expiry (maximum one hour).
- Broker verifies Ed25519 using its pinned owner public key; rejects scope/source/request mismatch, expiry, malformed input, and revoked IDs.
- Broker hashes the canonical signed revocation payload and calls `agentz_authz.consume_delegation_once(...)` with the exact sequence and snapshot hash.
- SQL takes a shared lock on the singleton revocation-state row and atomically inserts the unique claim. The owner publisher takes an exclusive lock, so concurrent claim/revocation ordering is linearizable. Unique constraints reject replay across workers/regions.
- Only after a successful durable claim may the API handler proceed. Broker/database errors and ambiguous responses fail closed. The AgentZ client makes one request only: no retries and no local-file fallback.

The store guarantees one-time admission, not exactly-once completion of arbitrary side effects. A crash after claim but before action completion leaves the grant consumed. A timeout after commit is treated as indeterminate; the grant remains consumed and must not be retried.

## Storage and operations

- Runtime DB role can execute only the claim function. It has no direct table, DDL, or role privileges.
- Revocations are additive; a delegation is never un-revoked. Sequence advances exactly one per owner-admin transaction.
- Claims are append-only for the grant lifetime plus incident-response retention. Archive only through an auditable owner process; runtime cannot prune claims.
- Require TLS, private service connectivity where available, revocable broker credentials, quotas, audit logs, backups, and tested restore. Broker/database outage is HOLD, never local fallback.
- Runtime and admin broker tokens are separate. Owner can revoke the runtime token without changing AgentZ.

## Implementation and validation status

- Runtime adapter: `agentz/core/owner_delegation.py`; missing broker configuration, HTTP errors, transport failures, malformed receipts, and ambiguous timeouts deny the live action.
- Broker: `agentz/replay_broker/`; separate non-root service packaging: `services/agentz-replay-broker/`.
- SQL contract: `schema.sql`; applied and exercised against a disposable, loopback-only PostgreSQL 16 test container. This is test evidence only, not a production database or provisioned external service.
- Real Postgres tests cover 12-way duplicate claims (exactly one succeeds), claim-versus-revocation locking, runtime/admin role separation, database outage, and timeout after commit. Broker tests cover signature validation, replay, credential separation, outage, and no-retry behavior.
- Production broker, production database, real owner public key, runtime/admin credentials, signed live documents, TLS/network policy, backup/restore, and independent acceptance remain unprovisioned / HOLD.

## Revocation linearization

A claim holding the shared state-row lock linearizes before a concurrent revocation publication; the owner publisher waits for that claim transaction to finish. Once the new revocation sequence commits, claims using an older sequence or hash fail. Revocation cannot retroactively cancel an action whose claim already committed; long-running actions need a separate cancellation/checkpoint mechanism if immediate interruption is required.
