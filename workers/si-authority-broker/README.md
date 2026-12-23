# AuthiChain SI Authority Broker

This package is a separate Cloudflare Worker source implementation. It is **not deployed or provisioned**. The Wrangler file intentionally has no Hyperdrive binding; every endpoint returns HTTP 503 until the owner separately provisions an approved no-cost database path and the required trust configuration.

## Endpoints

- POST /v1/authorize — verifies the signed AgentZ request, owner-signed task, pinned DIDs/fingerprint, exact one-hop delegation, revocation state, exact action, reviewed read-only operation vocabulary, zero-spend policy, and (for write/execute) independent appraisal plus scoped approval. The broker atomically consumes the task nonce and writes a sealed decision receipt before signing a short-lived decision.
- POST /v1/dispatch/consume — verifies the broker decision and AgentZ redemption signature, rechecks revocation and the durable receipt binding, then consumes the dispatch ID exactly once. The caller must not execute a side effect without the signed acknowledgement.
- POST /v1/delegations/revoke — accepts only an owner-signed revocation event and appends it through the broker database role.

All endpoints are fail-closed on missing config, database failure, invalid signatures, replay, expiry, or receipt failure. The broker currently enforces a hard global **$0 spend / no payment** policy. An appraisal-free standing read is permitted only when the owner-signed envelope explicitly sets metadata.standing_plan_scope=true and metadata.risk_level=low. Other read/analyze requests require an independent appraisal bound to the exact action and plan digest; write/execute also require scoped human approval. Multi-hop delegation is held because the current task-envelope schema does not provide independently signed per-link grants.

## Local checks

From the repository root, after dependencies are available:

```sh
pnpm install --frozen-lockfile
pnpm --filter authichain-si-authority-broker build
pnpm --filter authichain-si-authority-broker test
python -m pytest -q agentz/tests/test_si_remote_broker.py
```

The Node test suite uses generated ephemeral Ed25519 keys and an in-memory authority-store fake. The AgentZ Python client tests use an isolated fake broker transport and ephemeral signing keys. It is isolated protocol logic only; it does not prove database grants, Cloudflare runtime behavior, production operation, independent appraisal, or external acceptance. The Postgres adapter still requires isolated database integration tests.

Cloudflare Hyperdrive requires node-postgres pg@8.16.3 or later; this workspace uses the existing locked pg@8.23.1. See the Cloudflare Hyperdrive node-postgres guide: https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-drivers-and-libraries/node-postgres/.

## Owner-controlled provisioning — NOT PERFORMED

1. Review migration supabase/migrations/20261223003100_si_remote_broker_least_privilege.sql. It has not been applied.
2. Verify the project supports a no-cost Hyperdrive/database route before provisioning anything. Do not incur any new charge or use a paid tier without explicit approval.
3. After separate migration authorization and application, create a login securely and grant it membership in the NOLOGIN role, e.g. CREATE ROLE si_broker_login LOGIN IN ROLE si_broker_runtime PASSWORD '<set-out-of-band>'; Never commit or paste the password.
4. Configure Hyperdrive to use si_broker_login, not service_role, postgres, or a project-wide API key. Bind it as HYPERDRIVE only after owner authorization.
5. Provision Worker secrets out-of-band: SI_OWNER_SUBJECT, SI_OWNER_ISSUER, SI_OWNER_KEY_ID, SI_OWNER_PUBLIC_KEY, SI_AGENT_SUBJECT, SI_AGENT_ISSUER, SI_AGENT_KEY_ID, SI_AGENT_PUBLIC_KEY, SI_APPRAISER_SUBJECT, SI_APPRAISER_KEY_ID, SI_APPRAISER_PUBLIC_KEY, SI_BROKER_KEY_ID, SI_BROKER_PUBLIC_KEY, SI_BROKER_PRIVATE_KEY, and SI_AUDIENCE=agentz.
6. Public Ed25519 keys are base64-encoded raw 32-byte keys. SI_BROKER_PRIVATE_KEY is base64-encoded PKCS#8 DER. Owner key must match the source-pinned fingerprint and did:key; appraiser and AgentZ keys must be cryptographically distinct.
7. Independently test effective grants, RLS, revocation races, nonce concurrency, receipt hash chaining, one-use dispatch redemption, and outage behavior on an isolated database before any deployment.

## AgentZ boundary

Never forward the full-privilege AGENT_SECRET operator token, AGENT_SECRET_CREDENTIALS, database login/password, owner/appraiser private keys or trust roots, or broker signing private key into AgentZ. Only scoped READ/RUN API tokens may be forwarded for API authentication; they do not grant execution authority. AgentZ receives only its own identity material, owner-signed bounded envelopes, broker URL, and broker public verification key.

The AgentZ remote client is present at `agentz/core/si_remote_broker.py` and is wired into the canonical workflow runner. It signs requests, verifies broker decisions, redeems one-use dispatch IDs, verifies acknowledgements, and invokes the handler only afterward. Multi-step dependency verification remains HOLD until a remote receipt lookup exists. The 19 original direct FastAPI side-effect routes plus the TinyFish-backed /agentz/research endpoint remain HTTP 503/HOLD (20 routes total). Do not remove a route's HOLD until that exact route is mediated and has a negative test proving no handler side effect occurs without a valid signed one-use dispatch acknowledgement.
