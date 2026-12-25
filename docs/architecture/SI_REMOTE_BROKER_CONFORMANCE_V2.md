# SI remote broker conformance v2

Status: review candidate only. No production authority or deployment is enabled.

This version resolves the previous ambiguity between reusable standing delegation
and one-use scheduled task grants.

## Authority model

### Standing delegation (reusable, revocable)

The owner signs a distinct compact Ed25519 JWS with:

- `schema_version = "authichain-si-standing-delegation/1"`
- `iss = "authichain-owner"`, `aud = "authichain-si-broker"`
- unique `jti`, delegator and delegate subjects
- exact `scope` strings in `operation|target|mode` form
- `spend_limit_usd`, `nbf`, and `exp` (maximum 90 days)
- the broker checks revocation of this JTI on every dispatch

This token does not authorize an execution by itself and is never consumed as a
replay nonce.

### Task grant (one dispatch only)

For every scheduled task, the owner signs a new envelope:

- `schema_version = "2.0.0"`
- unique `task_id` and `replay_guard.jti`
- unique `replay_guard.nonce`, `replay_guard.single_use = true`
- `delegation_jti` naming the standing delegation
- requesting principal, executing AgentZ principal and audience
- exact `permitted_actions`, zero spend, no payment authorization, no human
  approval bypass, and a bounded expiry

The broker validates the owner signature and exact binding to the standing
delegation. It atomically consumes both the task-grant JTI and the AgentZ
request JTI. Replaying the same task grant with a fresh AgentZ request JWS is
denied. The delegation JTI remains reusable until expiry or owner revocation.

### AgentZ request and appraisal

AgentZ signs a fresh request JWS at dispatch time. It binds task ID, task-grant
JTI/nonce, delegation JTI, exact action, payload digest, plan digest, time window,
and a unique request JTI. The owner-signed AgentZ attestation binds the agent
subject, audience, public key and capability scope.

The bounded public GitHub probe uses the fixed plan digest
`sha256:c0b6595ddba1c6d6c2044749078e3917f1961e5d413e5389e98d3f428c5891e2`, is low-risk/read-only, and has no dependency or independent-evidence prerequisite; any expanded action requires a separately reviewed risk/appraisal contract. AgentZ cannot mint its own appraisal.

## Authenticated scheduling

The MCP enqueue tool requires broker HTTPS configuration, the AgentZ-only signing key, and three compact JWS values: owner task grant, standing delegation, and owner-signed AgentZ attestation. It decodes claims only
to reject obviously mismatched tasks and stores the signed bytes unchanged.
This preflight is not signature verification and does not authorize execution.

At execution, the scheduler:
1. creates a fresh AgentZ-signed request JWS using the AgentZ runtime key;
2. sends the signed task grant, standing delegation, attestation and request to
   the SI broker;
3. verifies the broker-signed exact-action grant before any GitHub request;
4. executes only the fixed allowlisted public GitHub GET probe;
5. submits completion and verifies the broker-signed receipt;
6. records success only after receipt verification.

Missing broker configuration, broker denial, invalid grant, missing receipt, or
receipt mismatch fails closed. Once a task grant has been authorized, the
scheduler does not retry that same one-use grant; a new task requires a new
owner-signed grant. Legacy queue rows without signed grants are excluded.

## Secrets and storage boundary

The AgentZ Worker may hold only its own Ed25519 signing key and a narrow SI
broker service token. The configured broker URL must be an HTTPS origin, and
broker calls reject redirects so the service token cannot be forwarded. It must not hold the owner signing key, broker signing
key, appraiser key, Supabase service-role key, or any credential that widens
the probe's read-only scope. The broker alone holds its signing key. Owner and
appraiser private keys remain outside both runtimes.

Required Worker configuration is documented in
`agentz/cloudflare-mcp/EXISTING_CRON_INTEGRATION.md` and
`agentz/cloudflare-mcp/wrangler.jsonc`; no values are provisioned by this PR.

## Tests and limits

- Worker tests generate ephemeral Ed25519 keys and verify the owner envelope,
  owner attestation and AgentZ request signatures end-to-end.
- Scheduler tests use an isolated in-memory D1 and a fake broker that verifies
  AgentZ request signatures, signs grants/receipts, and asserts the GitHub probe
  is not called before authorization.
- The shared JSON vector pins the cross-language canonical request/action
  digests and distinct task/delegation identities.
- These tests have been authored but are not reported as passing until CI runs.
- No production D1 migration, Worker secret, deployment, schedule, or live
  gateway change is authorized by this PR.

Production remains HOLD pending exact-head CI, independent security review,
owner-controlled key provisioning, dedicated least-privilege storage, broker
deployment, independent receipt/readback verification, and release approval.
