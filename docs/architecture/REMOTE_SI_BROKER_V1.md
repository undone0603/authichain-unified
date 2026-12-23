# Remote SI Authority Broker v1 — implementation contract

Status: design contract / implementation HOLD. This document does not claim that a remote broker is implemented, deployed, provisioned, or accepted.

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

## Required negative and positive tests

- Missing broker URL/key, missing database, malformed envelope, unknown AgentZ key, invalid owner signature, invalid appraisal, expired task, revoked delegation, scope mismatch, request digest mismatch, replay, broker timeout, DB timeout, and receipt failure all deny before dispatch.
- Replaying the same signed request concurrently results in exactly one consumed nonce and no more than one dispatch authorization.
- AgentZ container env mapping rejects/omits all service-role keys, database URLs/passwords, owner public keys, appraiser public keys, and broker private signing keys.
- Direct route invocation without a broker decision returns HOLD and proves the side-effect handler was not called.
- No local broker fallback exists in production code.
- Positive test uses a synthetic zero-spend read-only request and a disposable test database; it is not evidence of production acceptance.

## Rollout gates

1. Implement broker Worker and protocol unit tests.
2. Implement AgentZ remote client and signed dispatch adapter; preserve direct-route HOLDs.
3. Add the least-privilege migration and role-provisioning instructions; do not apply the migration to production in this workstream.
4. Verify effective grants and negative privilege tests against an isolated test database.
5. Enumerate every execution entry point and prove no bypass remains.
6. Run a controlled zero-spend read-only test in an isolated environment.
7. Obtain independent appraisal and exact-artifact review.
8. Only then request separate authorization for production credential provisioning, migration, deployment, or activation.

## Current state

The AgentZ Worker env allowlist already excludes `SUPABASE_SERVICE_ROLE_KEY`, owner public keys, and appraiser public keys, with a regression test. The Python in-process reference runtime still contains a service-role-backed test implementation, but its production factory is explicitly disabled unless the test-only flag is passed. The remote broker, dedicated database identity, remote dispatch adapter, and production integration are not yet established.

No production configuration, credentials, database state, deployment, or external service has been changed by this contract.
