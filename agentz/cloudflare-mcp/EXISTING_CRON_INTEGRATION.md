# Authenticated AgentZ probe scheduler

The isolated MCP Worker is designed to reuse an existing dispatcher only after
its exact source/build and dedicated D1 have been independently verified. Do
not change the existing `authichain-automation` schedule or replace its
deployed bundle from this document.

## Required configuration (not provisioned by this PR)

- `AGENTZ_MCP_TOKEN`: MCP client bearer secret.
- `AGENTZ_DISPATCH_TOKEN`: separate internal cron-dispatch bearer secret.
- `AGENTZ_AGENT_PRIVATE_KEY_ED25519_PKCS8_B64`: AgentZ's own Ed25519 PKCS#8
  signing key; never the owner, broker, or appraiser key.
- `AGENTZ_AGENT_SUBJECT` and `AGENTZ_AGENT_AUDIENCE`: exact attested identity.
- `SI_BROKER_URL`, `SI_BROKER_SERVICE_TOKEN`, and
  `SI_BROKER_PUBLIC_KEY_ED25519_B64`: narrow broker connection and receipt
  verification trust root.
- A dedicated D1 with migrations 0001–0004 applied after review.

The AgentZ Worker must not receive owner signing keys, broker signing keys,
appraiser keys, Supabase service-role credentials, or unrelated secrets.

## Scheduling protocol

1. The authenticated MCP caller supplies an owner-signed one-use task grant,
   a separately owner-signed standing delegation, and the owner-signed AgentZ
   attestation.
2. The enqueue path decodes claims only for early mismatch rejection; it does
   not treat decoding as signature verification or authorization.
3. The scheduler creates a fresh AgentZ-signed request JWS and asks the remote
   SI broker to authorize the exact `github.read_public_probe` /
   `github:undone0603/authichain-unified` / `read` action.
4. No GitHub request occurs unless the broker grant signature and exact action
   binding verify.
5. The scheduler records success only after verifying the broker-signed
   completion receipt. Missing or mismatched receipts are HOLD/unknown.
6. The task-grant JTI is single-use. After authorization, that grant is never
   retried; a new attempt requires a new owner-signed task grant.

Legacy queue rows without signed grant material are excluded from dispatch.
The only registered handler remains the fixed public GitHub GET probe.

## Acceptance before any deployment

1. Exact-head CI passes the Python client, broker JWS, broker replay, scheduler
   and worker-runtime tests.
2. An independent reviewer inspects key boundaries, replay consumption,
   task/delegation binding, D1 migration and scheduler fail-closed behavior.
3. The owner confirms key custody and authorizes provisioning separately.
4. A dedicated least-privilege D1 and broker deployment are reviewed and
   independently read back.
5. A controlled test verifies broker denial prevents outbound GitHub traffic
   and receipt loss never produces a success record.
6. Existing cron behavior is preserved and the dispatcher is independently
   verified before any schedule is enabled.

This PR changes source and tests only. It does not provision secrets, apply D1
migrations, enable schedules, connect the live gateway, or authorize deployment.
