# SI reasoning refurbishment — evidence and execution gates

## Purpose

AgentZ's SI path is a local-only, evidence-aware planning and execution architecture. The model proposes a structured plan; it is not an authority, evidence issuer, independent appraiser, or execution broker.

This implementation is a bounded reference system, not a new trained foundation model. It is not production-active until the Supabase authority migration and trust-root configuration are completed.

## Operational model

1. **SIReasoner** converts an objective and evidence inventory into claims, assumptions, unknowns, steps, dependencies, evidence requirements, risk levels, and a canonical plan digest.
2. **Evidence inventory** carries evidence IDs, source locators, timestamps, SHA-256 digests, evidence types, and evidence classes. Repository source snapshots are explicitly distinct from merged code, CI, deployed observations, historical execution, independent reproduction, external acceptance, settlement, and fulfillment.
3. **AuthiChain appraisal** independently evaluates source/issuer trust, artifact bytes and hashes, signatures, freshness, contradictions, independence, and claim support. The reasoner cannot issue this appraisal.
4. **Owner authorization** is a signed task envelope that names the principal, executing AgentZ identity, exact permitted operation/target/mode, delegation scope, expiry, replay guard, spend limit, and approval scope.
5. **SI ExecutionBroker** rechecks identity, signature, delegation, revocation, exact action, budget, approval, appraisal, and replay at dispatch.
6. **Trusted handler** executes only after broker admission. The model never receives a callable or direct tool handle.
7. **Hash-chained receipt and independent outcome** are recorded separately. An agent-reported result is not independent reproduction, external acceptance, settlement, or fulfillment.

## Gate semantics

- `HOLD`: invalid plan, schema, provenance, signature, authority, delegation, scope, replay, or missing required verifier. No dispatch.
- `INDETERMINATE`: evidence is insufficient, stale, contradictory, or not independent enough. Gather evidence or request appraisal; no consequential dispatch.
- `READY_FOR_AUTHICHAIN_APPRAISAL`: plan and evidence references are structurally valid. This is not VERIFIED and does not itself grant permission.
- `VERIFIED`: emitted only by the authoritative AuthiChain appraisal service, never by SIReasoner.

Authorization and evidence appraisal are separate decisions. A valid plan does not create permitted actions, delegation, approval, or spend authority.

## Implemented in this branch

- `agentz/core/si_reasoner.py`: strict plan schema, unique step IDs, acyclic dependencies, explicit assumptions/unknowns, evidence inventory checks, invented-reference rejection, evidence type/source-count/freshness checks, plan digest, and non-authorizing gate states.
- `agentz/schemas/si-reasoning-plan.v1.schema.json`: additional-properties-deny plan schema with no model-granted authority or model-declared verification.
- `ArchitectAgent.generate_si_plan()`: uses the existing model wrapper in local-only mode. Automatic plan generation exposes only reviewed low-risk read-only workflow contracts.
- The autonomous `launch_observe` health probe calls `run_diagnostics(local_only=True)`; SI observation cannot invoke the default remote provider waterfall.
- `LimitProofLLM(local_only=True)`: LM Studio/Ollama loopback only; no remote provider fallback.
- `agentz/core/si_runtime.py`: production runtime composition with owner-signature verification, pinned owner-key fingerprint, AgentZ DID/key-possession check, delegation/revocation verification, owner approval, separate appraisal verification, atomic Supabase replay storage, and the existing hash-chained receipt sink.
- `SIExecutionAdapter`: validates plan digest, exact step/action scope, canonical request payload, replay guard, dependency receipts, and independent appraisal where required. An owner-signed `metadata.standing_plan_scope=true` can be reused only for plans consisting entirely of low-risk read steps and only for exact permitted operation/target/mode. It cannot authorize write, execute, payment, or high-risk steps.
- `ExecutionBroker`: replay keys include the exact action digest. A standing read envelope can be reused for distinct read requests; replaying the same action digest is denied.
- `LaunchGovernor`: generates a local SI plan when none is supplied, using hashed repository-source evidence; its outer cycle uses a narrowly scoped, zero-spend `orchestrate` action. Child workflows still pass through `runner.execute()` with their own SI envelopes.
- `SI_CYCLE_ENVELOPE_JSON` and `SI_TASK_ENVELOPES_JSON`: allow owner-signed standing read scopes to be loaded into the AgentZ container so routine low-risk cycles do not require a new founder signature each run. Invalid JSON fails closed.
- Workflow classifications: `launch_observe` and `launch_score_prospects` are low-risk read-only. `launch_protocol_gate`, `launch_production_gate`, and `launch_beta_gate` are read-only but retain high/critical risk and therefore require appraisal for live execution. The prospect scorer accepts supplied prospect records and no longer depends on the paid prospect-discovery workflow. Other workflows remain unclassified or in their existing higher-risk class.
- Protocol and production readiness handlers no longer inject synthetic passing inputs into their specialist assessments; they report the actual gate checks.
- Governor specialists now mark missing telemetry as `indeterminate`, not healthy; pilot/revenue gates and launch-score dimensions label unavailable business metrics instead of treating missing data as zero.

## Legacy execution boundaries

- `runner.execute()` is the common workflow choke point. Live execution requires a valid SI reasoning plan, an exact plan step, a reviewed `si_action_class`, a signed task envelope, and the production broker.
- `LaunchGovernor.run_cycle()` wraps the full internal cycle in the broker and separately brokers each child workflow.
- Architect plan and cycle paths inherit the runner/Governor boundary.
- `agentz.workflows.runner` and `agentz/scripts/run_all_workflows.py` route through the canonical runner; no direct handler import/dispatch is permitted.
- `ExecutionContext.step(action=...)` and `gated_step(...)` reject direct live side effects without the internal broker capability.
- Unclassified workflows remain HOLD. External communications, payments, production deployment, credential rotation, and irreversible actions are not part of the standing read-only profile.

## Banded autonomy

- **Level 0 — plan only:** generate and validate; no action.
- **Level 1 — standing read-only:** owner-signed, reusable low-risk read scopes; distinct action digests are durably replay-protected.
- **Level 2 — internal reversible mutation:** requires exact owner approval and independent appraisal; not in the default standing profile.
- **Level 3 — external communication/system change:** requires exact owner approval and independent appraisal; silence is not consent.
- **Level 4 — payment, settlement, production deployment, credential rotation, or irreversible action:** excluded from standing autonomy and requires separate explicit authorization.

The Governor's `orchestrate` mode is reserved for zero-spend internal coordination. It cannot send messages, spend money, deploy, or authorize a child action. Every child workflow must independently pass the SI broker.

## Production activation status

**The runtime is wired in source but not active in production—and the current Python broker is in-process, not an independent authority.** The AgentZ container must not receive a Supabase service-role key: that would let AgentZ write directly to replay, revocation, and receipt tables and bypass the in-process policy layer. The production runtime factory now refuses to build this in-process broker unless an explicit test-only flag is passed. The production design must move the service-role key and authoritative policy/replay/receipt writes into a separate AuthiChain-controlled broker service, with AgentZ using a remote broker client.

Read-only inspection of the connected AuthiChain Supabase project found the existing `agent_action_receipts` table, but not the required `si_task_nonces` and `si_delegation_revocations` tables. Migration `supabase/migrations/20261222143000_si_authority_runtime.sql` exists in source and has not been applied.

Read-only inspection of the deployed `authichain-agentz` Worker settings exposed `AGENT_SECRET` and `SUPABASE_URL`; it did not expose the Supabase service-role key, SI owner trust-root bindings, appraisal trust-root bindings, `AGENTZ_KEY_DIR`, or the signed standing envelope bundle. The runtime factory therefore cannot initialize in the deployed container and must fail closed.

The current reference runtime expects a service-role key in-process; this is a development/reference composition only and must not be provisioned as production authority. The code pins the previously verified owner Ed25519 fingerprint:
`SHA256:EtU+0KFzTQ9hL1Sty5tsVcNAFm3I58x5yPquQrlPjHg`.
The runtime accepts an owner public key only if a raw, SPKI, or OpenSSH Ed25519 encoding matches this pin and the configured owner DID/key ID. The owner private key remains local and DPAPI-protected.

Still required:
1. Implement a separate AuthiChain-controlled broker service and replace the in-process broker with a remote broker client. Keep the Supabase service-role key outside AgentZ.
2. Review and apply the SI authority migration from the broker service; independently verify service-role-only ACLs, unique replay behavior, and append-only revocation behavior.
3. Provision the owner public key, issuer, subject, and key ID in protected broker configuration; never upload the owner private key.
4. Provision the published AgentZ private key read-only at `AGENTZ_KEY_DIR` and verify possession against the published DID.
5. Provision a separate, independently controlled AuthiChain appraisal key/service. AVA is not currently established as a deployed independent appraiser.
6. Supply owner-signed cycle and child standing envelopes with the narrow zero-spend read-only scope. These are not currently configured.
7. Review and classify additional workflows one at a time. External, payment, and mutation workflows remain outside standing autonomy.
8. Migrate or disable direct API side-effect routes that are not part of the workflow runner; they remain a separate system-wide conformance gap.
9. Run exact-head tests, local model health checks, broker integration tests, and independent read-only execution acceptance.

## Evidence limitations

The reasoner validates evidence metadata and hashes supplied in its inventory; it does not independently fetch every artifact, recompute arbitrary external artifact hashes, validate all source signatures, or establish truth. Repository-source hashes generated by the Governor are genuine hashes of local files, but they prove only the exact repository source snapshot—not merge, deployment, execution, or acceptance.

The broker receipt is an execution/audit record. It is not independent reproduction, buyer acceptance, payment settlement, or fulfillment.

## Reproduction

From the repository root:

```bash
python -m pytest -q agentz/tests/test_si_reasoner.py agentz/tests/test_si_kernel.py agentz/tests/test_si_runtime.py agentz/tests/test_launch_governor.py agentz/tests/test_health_local_only.py agentz/tests/test_legacy_runner_policy.py agentz/tests/test_si_legacy_dispatch.py agentz/tests/test_llm_local_url.py
```

No exact-head test pass is claimed until CI or a local test run completes successfully. A local-only plan can be generated through `python -m agentz.cli si-plan`; it does not invoke tools.

## Novelty

The broad "world's first" claim is rejected. FAVA, AGATE, and Praxa predate or overlap with key elements of this design and are stronger in formal authorization, provenance runtime enforcement, and proposal-to-verified-effect reconciliation, respectively. See `docs/research/SI_NOVELTY_AUDIT.md`. AuthiChain's possible differentiator is the combined evidence/authority/settlement/fulfillment state separation; it requires comparative benchmarks and independent reproduction.
