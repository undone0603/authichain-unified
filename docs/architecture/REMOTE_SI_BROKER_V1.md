# Remote SI Authority Broker v1 — implementation contract

Status: source implementation in progress; deployment, provisioning, AgentZ integration, and independent acceptance remain HOLD. Source code is not evidence of production operation.

## Objective

Make an independently deployed AuthiChain broker the only authority that can authorize a live AgentZ side effect. AgentZ must never receive Supabase `service_role`, a database password, owner trust roots, or appraiser trust roots. The broker must fail closed if any authority lookup, replay operation, signature verification, or receipt write is unavailable.

## Trust and credential boundary

- AgentZ holds only its own signing identity, owner-signed bounded task envelopes, the broker URL, and the broker verification public key.
- The broker alone holds the pinned owner public key, independent appraiser public key, its response-signing private key, and a dedicated database login.
- The broker database login is not `service_role`, `postgres`, or any role with `BYPASSRLS`. It receives only the exact table/function privileges required by the broker.
- The broker must not use the Supabase REST Data API with a project-wide secret key. Use a dedicated Postgres role over Cloudflare Hyperdrive.
- AgentZ's Worker-to-container binding allowlist must continue to omit service-role keys, database credentials, owner public keys, and appraiser public keys. A public `SUPABASE_URL` is not a privileged credential.
- The existing in-process SI runtime remains reference/test-only. It must not be enabled as a production fallback.

## Request protocol

Every request is canonical JSON and includes:
- protocol version and request ID;
- exact task envelope, including owner signature and delegation chain;
- AgentZ identity and detached signature over the domain-separated request;
- exact operation, target, mode, and canonical action/request digest;
- requested evidence references and, where required, independent appraisal.

The broker verifies:
1. request size, content type, schema, canonicalization, timestamp and expiry;
2. AgentZ signature against the pinned AgentZ key and expected audience;
3. owner signature against the pinned owner key and the exact envelope;
4. delegation continuity, scope, expiry and live revocation status;
5. independent appraisal for write, execute, payment, or other configured consequential classes;
6. exact operation/target/mode and request digest against the signed permitted action;
7. zero-spend and explicit human-approval rules, where applicable;
8. one-time replay guard consumption in the database, atomically and before returning authorization.

No wildcard scope, implicit approval, planner-generated authority, or agent self-appraisal is permitted.

## Response protocol

The broker returns a short-lived Ed25519-signed decision bound to:
- request ID, task ID, delegation JTI and nonce digest;
- exact operation, target, mode and action digest;
- decision ID, policy version, evaluated-at and expiry;
- single-use dispatch ID.

AgentZ verifies the broker signature and every binding before dispatch. A response for a different action, expired request, mismatched digest, or already-consumed dispatch ID is rejected. The decision is not a reusable bearer token.

## Dispatch boundary

- The canonical runner must request remote authorization immediately before dispatch.
- A single shared dispatch adapter validates the signed broker decision and invokes the selected handler.
- Direct FastAPI side-effect routes, CLI entry points, scheduled jobs, Governor children, subprocess adapters, and provider-specific mutation clients must not call side effects outside that adapter.
- Until a route is migrated and tested, it remains fail-closed with HTTP 503 / HOLD and performs no side effect.
- No production route may fall back to the in-process Python broker, a local-only allow flag, or a Supabase client.

## Database model and least privilege

The broker requires a dedicated Postgres login mapped to a non-login privilege role. The role must be limited to:
- read-only access to delegation revocations;
- insert-only atomic nonce/replay consumption;
- insert-only append-only SI broker receipts;
- narrowly scoped reads needed to verify broker-owned records.

The migration must revoke existing project-wide `service_role` table grants on SI authority state and must not grant AgentZ or `authichain_app` access. The migration must not grant `BYPASSRLS`, table ownership, schema ownership, DDL, UPDATE, DELETE, or TRUNCATE. A dedicated SI receipt table must have immutable update/delete/truncate protection and a deterministic integrity chain.

Database role creation/password configuration is split: migration creates the least-privilege role and grants; a separate owner-controlled secret provisioning step supplies a strong login password to Hyperdrive. Never put that password in Git, AgentZ bindings, PR text, or build logs.

## Source implementation added

A separate Worker package now exists at `workers/si-authority-broker/`:

- `POST /v1/authorize`: verifies AgentZ request signature, pinned owner signature and key fingerprint/DID, one-hop delegation continuity/scope/expiry, current revocation state, exact action binding, zero-spend policy, and independent appraisal plus explicit scoped approval for write/execute classes. It atomically consumes the nonce and appends a sealed decision receipt before returning a short-lived Ed25519-signed decision.
- `POST /v1/dispatch/consume`: verifies the broker decision signature and AgentZ redemption signature, rechecks revocation and exact durable receipt fields, then atomically consumes the dispatch ID once. A repeated dispatch ID is rejected.
- `POST /v1/delegations/revoke`: accepts only an owner-signed revocation event and appends it through the broker database role.
- The database adapter uses `pg` 8.16.3 over a future Hyperdrive binding. The Worker intentionally has no Hyperdrive ID or secrets configured; without the binding it returns HTTP 503.
- Migration `20261223003100_si_remote_broker_least_privilege.sql` defines the `NOLOGIN` broker role, insert-only nonce/receipt/dispatch ledgers, read/insert RLS policies, service-role revocation, and append-only triggers. It is source-only and has not been applied.
- Isolated Node tests cover signed read authorization, request/task tampering, expiry, revocation, concurrent replay, DB outage, write appraisal HOLD, global zero-spend, read-mode side-effect rejection, one-use dispatch redemption, and signed revocation. They have not yet been executed in this environment.
- Multi-hop delegation is deliberately rejected because the current envelope schema does not carry independently signed per-link grants. High/critical read-only risk classification is also not yet bound into the v1 request schema; those actions remain HOLD until an owner-bound risk class and appraisal requirement are added.

The Worker is not yet a production authority: no AgentZ remote client or common dispatch adapter has been integrated, and no route has been activated through it.

## Required negative and positive tests

- Missing broker URL/key, missing database, malformed envelope, unknown AgentZ key, invalid owner signature, invalid appraisal, expired task, revoked delegation, scope mismatch, request digest mismatch, replay, broker timeout, DB timeout, and receipt failure all deny before dispatch.
- Replaying the same signed request concurrently results in exactly one consumed nonce and no more than one dispatch authorization.
- AgentZ container env mapping rejects/omits the full-privilege AGENT_SECRET operator token, credentials-management token, all service-role keys, database URLs/passwords, owner/appraiser trust roots, and broker private signing keys. Only scoped READ/RUN API tokens may be forwarded; RUN is not execution authority and remains subject to the remote broker.
- Direct route invocation without a broker decision returns HOLD and proves the side-effect handler was not called.
- No local broker fallback exists in production code.
- Positive test uses a synthetic zero-spend read-only request and a disposable test database; it is not evidence of production acceptance.

## Rollout gates

1. Source Worker, broker protocol, database adapter, AgentZ remote client, canonical workflow-runner integration, and isolated test cases are present; execute them and independently review the result.
2. Preserve direct-route HOLDs; migrate each direct route only as a separately reviewed slice with its own signed dispatch test.
3. Least-privilege migration is present in source; review it and provision a dedicated login only after a no-cost path is verified. Do not apply it to production in this workstream.
4. Verify effective grants and negative privilege tests against an isolated test database.
5. Enumerate every execution entry point and prove no bypass remains.
6. Run a controlled zero-spend read-only test in an isolated environment.
7. Obtain independent appraisal and exact-artifact review.
8. Only then request separate authorization for production credential provisioning, migration, deployment, or activation.

## Current state

The AgentZ Worker env allowlist excludes Supabase service-role keys, owner/appraiser trust roots, database passwords, and broker private keys; its existing regression test covers the exclusions. The Python in-process reference runtime remains test-only and is not a production fallback.

The remote broker Worker, isolated Node tests, AgentZ remote client, canonical workflow-runner integration, and Python client tests are present on branch `feat/si-remote-authority-broker-v1`. The client verifies the broker-signed decision, redeems a one-use dispatch ID, verifies the short-lived acknowledgement, and invokes the workflow callback only afterward. The Worker is not deployed; its Wrangler configuration intentionally has no Hyperdrive binding, and broker secrets/dedicated login are not provisioned. The new least-privilege migration is not applied. Dependency-bearing plans remain HOLD until a remote independently verifiable receipt lookup exists.

The earlier base SI migrations `20261223002258_si_authority_runtime` and `20261223002659_si_authority_acl_hardening` were observed in the connected Supabase migration history, but their service-role access model is not the new broker-only model. The new migration must be separately reviewed and authorized before application.

All 19 original direct FastAPI side-effect routes enumerated by PR #2951 remain behind `require_remote_si_broker()` and return HTTP 503/HOLD before their handlers. The TinyFish-backed `/agentz/research` endpoint is also held because its zero-cost behavior is not established. The route-inventory regression test covers all 28 POST routes and expects these 20 holds. The remote client is wired only into the canonical workflow runner; this does not mediate any held direct API route. The existing route-guard test remains in place. Do not remove a route HOLD until that exact route has a remote client call, signed dispatch redemption, a shared mediated action adapter, and a test proving the handler is not reachable without a valid one-use broker acknowledgement.

No production configuration, credentials, database state, deployment, external service, or paid resource has been changed by this source implementation.
