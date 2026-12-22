# SI reasoning refurbishment — evidence and execution gates

## Purpose

Refurbish the AgentZ reasoning path as a planning capability under the shared AuthiChain SI kernel. The language model is an untrusted proposal generator. It is not an authority, evidence issuer, evidence appraiser, or execution broker.

This is an additive first slice. It does not claim that all legacy AgentZ workflows or the Launch Governor have been migrated to the shared kernel.

## Architecture and separation of duties

1. **AgentZ / SIReasoner**: converts an objective and untrusted context into a schema-validated plan; identifies assumptions, unknowns, exact candidate operations/targets/modes, dependencies, claims, and evidence requirements.
2. **Evidence inventory**: supplies source records with source locator, timestamp, SHA-256, and an explicit evidence class. Structural validation is not proof of source authenticity or content truth.
3. **AuthiChain appraisal**: independently evaluates issuer/source trust, artifact integrity, freshness, evidence class, contradictions, independence, and whether each claim is actually supported. The reasoner cannot produce this appraisal.
4. **AVA**: evaluates identity, delegation, approvals, and validation through authoritative verifiers. It cannot grant itself authority.
5. **SI ExecutionBroker**: re-evaluates authorization at dispatch, checks the exact operation/target/mode against the owner-issued envelope, enforces replay controls, and writes a receipt. The model never receives tool handles.
6. **Audit/evidence ledger**: records the plan digest, decision, action result, evidence references, and later independent appraisal as separate records.

## Implemented in this branch

- `agentz/core/si_reasoner.py`: strict schema parsing, unique step IDs, dependency graph cycle checks, evidence inventory structure checks, rejection of invented evidence references, per-step evidence-type/minimum-source/freshness checks, independent-source HOLD/INDETERMINATE handling, explicit assumptions/unknowns, and a non-authorizing plan digest.
- `agentz/schemas/si-reasoning-plan.v1.schema.json`: additional-properties-deny schema. There are no fields for model-granted authorization or model-declared verification.
- `SIExecutionAdapter`: recomputes the plan digest before dispatch; only dispatches an exact plan step when the supplied SI task envelope permits the exact operation, target, and mode; delegates execution to the shared broker. Dependency steps require an injected authoritative receipt verifier. High/critical or write/execute steps additionally require an injected independent AuthiChain appraisal verifier. Missing verifier means HOLD.
- Shared kernel hardening: multi-link delegation is denied unless redelegation is explicitly authorized; consequential write/execute/payment actions require one exact permitted action whose request digest matches both the owner-permitted action and the single-use replay guard. The SI adapter canonicalizes the request payload, computes its digest, and passes that canonical payload to the trusted action handler.
- `ArchitectAgent.generate_si_plan()`: exposes the SI plan path using the existing AgentZ model wrapper, but in strict local-only mode.
- `LimitProofLLM(local_only=True)`: permits only LM Studio/Ollama loopback endpoints. It excludes Groq, Gemini, Cerebras, OpenRouter, DeepSeek, OpenAI, and Anthropic. A missing local model or timeout returns HOLD; it does not fall back to a paid provider or a deterministic execution plan.
- Tests cover invented evidence IDs, malformed provenance, missing claims, evidence counts/freshness/independence, dependency cycles, model failure, plan mutation/digest mismatch, exact-envelope mismatch, dependency receipt verification, consequential-action appraisal, request-digest mismatch, canonical payload binding, redelegation denial, and local-only provider selection/host restrictions.

## Legacy execution containment

- `agentz/core/runner.py::execute` returns `blocked` for every non-dry-run invocation before credential checks, context fetchers, handler imports, or handler execution. This is the common choke point for the direct workflow API, Architect plan dispatch, and Governor child-workflow dispatch.
- `LaunchGovernor.run_cycle` independently returns a `GovernorCycle` with an explicit SI broker HOLD for non-dry-run direct calls. This closes the direct API/CLI/registered-handler route that does not enter `runner.execute` first.
- `ArchitectAgent.execute_plan` and `ArchitectAgent.run_cycle` inherit these protections through the runner and Governor respectively.
- `agentz/scripts/run_all_workflows.py` no longer imports handler files and calls `module.run(ctx)` directly; it enumerates the canonical workflow registry and calls `runner.execute()`.
- `agentz.workflows.runner` no longer imports or invokes handlers directly; registered dry-runs and live requests are routed through `agentz.core.runner.execute()`, and unregistered handlers are refused in every mode.
- `ExecutionContext.step(action=...)` and `ExecutionContext.gated_step(...)` reject non-dry-run direct side effects while the broker runtime is absent, providing defense-in-depth for handlers invoked outside the supported runners.
- These barriers intentionally disable legacy live execution rather than pretend a risk firewall or interactive prompt is equivalent to SI authorization. Re-enable only after a trusted runtime injects authoritative identity/delegation/approval/appraisal verifiers, durable replay storage, owner-issued envelopes, and an audit receipt sink, then route the actual handler callback through `ExecutionBroker`.
- `agentz/tests/test_si_legacy_dispatch.py` asserts the runner blocks before context fetcher/handler invocation, direct Governor execution returns HOLD without observing or mutating the cycle, and the bulk runner no longer directly invokes handlers. The legacy workflow CLI and direct `ExecutionContext` side-effect helpers are also covered by the existing legacy-runner policy tests.

## Gate semantics

- `HOLD`: invalid plan/schema, invalid provenance structure, invented evidence reference, or missing authority needed for a requested dispatch.
- `INDETERMINATE`: valid plan but claims lack evidence references. This is not a pass.
- `READY_FOR_AUTHICHAIN_APPRAISAL`: references are present and structurally valid; this only queues claims for independent appraisal. It is not VERIFIED and is not permission to execute.
- `VERIFIED`: deliberately not emitted by SIReasoner. Only the authoritative AuthiChain appraisal service may issue it under its own verifier and policy.
- Execution authorization is a separate decision from evidence appraisal. A plan never creates permitted actions, approvals, delegation, or spend authority.

## Known gaps / production HOLDs

1. The shared SI kernel in PR #2942 remains draft. Its in-memory replay store is test/local only; production requires a durable atomic replay store.
2. Production principal trust, delegation/revocation, and human-approval callbacks must be connected to authoritative AuthiChain/AVA verifiers. Test lambdas are not production authority.
3. AuthiChain's independent appraisal service and authoritative evidence store are not connected by this PR. The evidence inventory validator checks field shape, evidence class/type, timestamp format, and digest syntax; it does not fetch artifacts, recompute their hashes, validate signatures, or prove truth.
4. Legacy live dispatch is now fail-closed at both `agentz.core.runner.execute()` and direct `LaunchGovernor.run_cycle()` entry points. This prevents context fetchers, workflow handlers, and Governor cycles from executing through the old path while no authoritative SI broker runtime is configured. It is a containment barrier, not a completed broker migration: the legacy paths do not yet submit owner-issued envelopes to `ExecutionBroker`. Dry-run/observation remains available. Every additional direct side-effect entry point must still be inventoried and covered by tests before claiming system-wide conformance.
5. No local model availability or successful model inference is claimed. The reasoning-model backlog remains blocked until a local model is installed and its health/dry-run are independently observed.
6. No tests or CI are claimed as passing until they execute on the exact PR head.

## Reproduction

From the repository root:

```bash
python -m pytest -q agentz/tests/test_si_reasoner.py agentz/tests/test_si_kernel.py agentz/tests/test_llm_local_url.py agentz/tests/test_si_cli.py
```

Use the new planner path through `python -m agentz.cli si-plan "objective" --context-file context.json --evidence-file evidence.json`, or call `ArchitectAgent.generate_si_plan(objective, context=..., evidence=...)` directly. It makes no tool calls and does not execute the resulting plan. Exit codes are 0 for READY_FOR_AUTHICHAIN_APPRAISAL, 3 for INDETERMINATE, and 2 for HOLD.

For an authorized step, construct `SIExecutionAdapter` with the shared `ExecutionBroker` and actor identity, then call `execute_step` with the owner-issued task envelope. Production deployment must inject authoritative verifiers and durable stores first.

## Acceptance before release

- Exact-head tests pass and CI evidence is recorded.
- A local-only model health check and representative SI dry-run produce a schema-valid plan without remote provider calls.
- Prompt-injection, malformed JSON, hallucinated evidence IDs, malformed hashes/timestamps, unsupported claims, plan mutation, expired/revoked delegation, unauthorized redelegation, wrong audience/actor, wrong target/mode, over-budget, replay, missing/mismatched request digest, missing approval, dependency-receipt forgery, missing independent appraisal, and broker bypass tests all deny or HOLD.
- Evidence artifacts are fetched and hashed by trusted code; AuthiChain independently appraises them.
- Production broker integrations use durable replay protection and authoritative identity/delegation/approval verifiers.
- Legacy workflow paths are either migrated to the broker or remain explicitly non-SI / disabled for the relevant consequence classes.
- No self-certification, fabricated external acceptance, settlement, delivery, or runtime success.

No production enablement, deployment, paid model use, external outreach, or change to protected release gates is authorized by this implementation.
