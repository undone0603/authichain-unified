# SI remote broker conformance v1

Status: proposed integration contract; not a release authorization.

This contract aligns the AgentZ remote client with the current reference broker in
`workers/authichain-si-broker/src/index.ts`. It does not provision keys, create
delegations, deploy a broker, or enable execution.

## Canonical action binding

Both sides MUST compute the action digest over exactly this canonical object:

```json
{
  "task_id": "<task_id>",
  "operation": "<operation>",
  "target": "<target>",
  "mode": "<mode>",
  "request_digest": "<sha256 digest of request_payload>"
}
```

The broker currently validates this exact object. Do not add `grant_jti` or
`grant_nonce` to this digest unless the broker and all shared vectors are
versioned together.

## Agent request claims

The AgentZ-signed request MUST include all of these claims:

- `sub`, `aud`, `task_id`
- `grant_jti`: the owner envelope's `replay_guard.jti`
- `grant_nonce`: the owner's `replay_guard.nonce`, falling back to
  `idempotency_key` only when nonce is absent
- `operation`, `target`, `mode`
- `request_digest`, `action_digest`, `plan_digest`
- `dependency_step_ids`, `iat`, `exp`, `jti`

The broker compares `grant_jti` and `grant_nonce` to the signed owner
envelope. Missing or different values MUST be denied before nonce consumption.

## Delegation and replay

A standing delegation is an owner-signed authority envelope that bounds
permitted actions, audience, spend, and expiry. Each dispatch still has a
unique, single-use request JTI and consumes it atomically at the broker.
Do not conflate the standing delegation's lifetime with the one-use dispatch
nonce. Revocation of the delegation JTI MUST deny subsequent dispatches.

The current broker expects `replay_guard.single_use === true` on the task
envelope. Before using it for standing delegation, either:
1. define the envelope as a bounded task grant issued per scheduled task; or
2. version the broker schema to separate reusable delegation identity from
   per-dispatch nonce.

Do not silently reinterpret the current field.

## Appraisal

Appraisal remains a separate principal and key. AgentZ cannot mint or attest
its own appraisal. An appraisal binds task ID, action digest, plan digest,
evidence digest, dependency IDs, verdict, issue time, and expiry. Any missing,
invalid, stale, revoked, or mismatched appraisal yields HOLD/deny.

## Shared conformance requirements

The JSON vector at `tests/fixtures/si_remote_broker_conformance_v1.json` is the
language-neutral input vector. Python client tests and Worker tests MUST load
the same file and independently calculate the request digest and action
digest. Assert exact equality, then assert that changing each of task ID,
operation, target, mode, request payload, grant JTI, or grant nonce is denied
or changes the appropriate binding.

Required negative cases:
- missing/mismatched grant JTI or nonce;
- changed request payload with unchanged digest;
- changed action with unchanged digest;
- expired/revoked task grant, agent attestation, delegation, or request JTI;
- replayed request JTI;
- wrong audience or action scope;
- appraisal signed by AgentZ or by an untrusted appraiser;
- missing, stale, revoked, or evidence-mismatched appraisal;
- broker unavailable, receipt missing, or receipt mismatch.

A broker-signed completion receipt means the broker recorded the agent-reported
result. It is not independent proof that the action succeeded. Independent
readback remains a separate acceptance step.

## Rollout boundary

The existing bounded public-GitHub probe remains capability one. No other
handler may be registered until its exact operation/target/mode tuple is
explicitly allowlisted and covered by the shared vectors. Scheduling must enqueue
authenticated task envelopes only; it must not call privileged handlers directly.

This PR is contract and conformance-vector groundwork only. Production remains
HOLD pending broker deployment, owner-signed authority, independent appraiser
provisioning, least-privilege storage, deployed exact-head tests, and independent
receipt/readback verification.
