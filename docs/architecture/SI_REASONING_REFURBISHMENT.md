# SI reasoning refurbishment — evidence and execution gates

## Purpose

Refurbish the AgentZ reasoning path as a planning capability under the shared AuthiChain SI kernel. The language model is an untrusted proposal generator. It is not an authority, evidence issuer, evidence appraiser, or execution broker.

This is an additive SI reasoning and broker-integration slice. Legacy runner and Governor entry points route through the broker in source. The authority tables have been applied to the existing QRON-v2 Supabase project, and three low-risk read-only workflows are explicitly classified. Production dispatch remains fail-closed until trust roots, service credentials, AgentZ key possession, appraisal authority, and owner-issued action envelopes are configured.

## Operational definition of evidence-aware SI

An evidence-aware SI system must satisfy all of these observable properties:

1. **Evidence provenance:** every material claim references immutable or content-addressed evidence with source, acquisition method, timestamp, digest, evidence class, and an explicit producer.
2. **Evidence appraisal:** trusted code retrieves artifacts and recomputes hashes; an independent appraiser checks signatures, issuer trust, freshness, source independence, contradictions, and claim support. Metadata shape alone is not appraisal.
3. **Uncertainty-preserving reasoning:** plans expose assumptions, unknowns, dependencies, competing explanations, falsifiable acceptance criteria, and the evidence required to resolve each uncertainty.
4. **Authority separation:** the planner cannot issue identity, delegation, approval, appraisal, or execution permission. A separate policy engine verifies owner authority and exact action scope.
5. **Mediated effects:** every consequential operation is dispatched through one broker with exact request binding, single-use replay protection, and an independently stored receipt.
6. **Outcome reconciliation:** a returned tool result is not automatically an external success. The system reads back the resulting state and records settlement, fulfillment, independent reproduction, and external acceptance as separate evidence classes.
7. **Correction and learning:** new evidence can supersede a claim or change a plan, but cannot rewrite prior evidence or turn an agent assertion into independent acceptance.

The model output is a proposal. READY_FOR_AUTHICHAIN_APPRAISAL is a structural planning state, not verification or authorization. Only the independent appraisal service can accept evidence; only the broker can authorize an effect.

## Bounded autonomy contract

Autonomy means the system continues useful work without asking the owner to approve every routine step, while staying inside a durable, revocable mandate.

- **Autonomous when explicitly delegated:** inspect, reconcile, draft, collect evidence, measure, and retry idempotent work. Initial SI registry classifications are limited to three low-risk read-only workflows: `launch_observe`, `launch_bottleneck`, and `launch_score_prospects`.
- **Requires independent appraisal and scoped authority:** internal mutations, external execution, and any high/critical-risk action.
- **Requires explicit owner approval plus matching capability:** outbound messages, public posts, purchases, payments, refunds, transfers, contracts, production deployments, migrations, credential rotation, destructive changes, and protocol/identity changes.
- **Never autonomous by default:** spending, paid infrastructure/model usage, remote model fallback, or actions that fabricate buyer intent, settlement, fulfillment, or external acceptance.

A production-grade unattended loop additionally needs an owner-signed standing mandate, exact allowed action/resource scopes, a durable action quota and budget counter, short-lived derived task envelopes, revocation checks, lease/recovery semantics, and independent reconciliation. The current PR still requires a signed cycle envelope and separate child-step envelopes; standing-mandate issuance and renewal are not implemented. Thus the present code is a brokered authorization path under construction, not yet a self-sustaining autonomous operator.

## Architecture and separation of duties

1. **AgentZ / SIReasoner**: converts an objective and untrusted context into a schema-validated plan; identifies assumptions, unknowns, exact candidate operations/targets/modes, dependencies, claims, and evidence requirements.
2. **Evidence inventory**: supplies source records with source locator, timestamp, SHA-256, and an explicit evidence class. Structural validation is not proof of source authenticity or content truth.
3. **AuthiChain appraisal**: independently evaluates issuer/source trust, artifact integrity, freshness, evidence class, contradictions, independence, and whether each claim is actually supported. The reasoner cannot produce this appraisal.
4. **AVA**: evaluates identity, delegation, approvals, and validation through authoritative verifiers. It cannot grant itself authority.
5. **SI ExecutionBroker**: re-evaluates authorization at dispatch, checks the exact operation/target/mode against the owner-issued envelope, enforces replay controls, and writes a receipt. The model never receives tool handles.
6. **Audit/evidence ledger**: records the plan digest, decision, action result, evidence references, and later independent appraisal as separate records.

## Implemented in this branch

- `agentz/core/si_reasoner.py`: strict schema parsing, unique step IDs, dependency graph cycle checks, evidence inventory structure checks, rejection of invented evidence references, per-step evidence-type/minimum-source/freshness checks, independent-source HOLD/INDETERMINATE handling, explicit assumptions/unknowns, and a plan digest that includes the exact metadata of all referenced evidence records.
- `agentz/schemas/si-reasoning-plan.v1.schema.json`: additional-properties-deny schema. There are no fields for model-granted authorization or model-declared verification.
- `SIExecutionAdapter`: recomputes the evidence-bound plan digest before dispatch; requires an evidence-ready plan, exact step/operation/target/mode/risk, exact evidence references, owner envelope, canonical request digest, and replay guard. Dependency steps require a read-back verifier against the hash-chained receipt table. High/critical or write/execute/payment steps require a separate appraisal signature bound to plan digest, request digest, and evidence references. Missing verifier means HOLD.
- Shared kernel hardening: multi-link delegation is denied unless redelegation is explicitly authorized; consequential write/execute/payment actions require one exact permitted action whose request digest matches both the owner-permitted action and the single-use replay guard. The SI adapter canonicalizes the request payload, computes its digest, and passes that canonical payload to the trusted action handler.
- `ArchitectAgent.generate_si_plan()`: exposes the SI plan path using the existing AgentZ model wrapper, but in strict local-only mode.
- `LimitProofLLM(local_only=True)`: permits only LM Studio/Ollama loopback endpoints. It excludes Groq, Gemini, Cerebras, OpenRouter, DeepSeek, OpenAI, and Anthropic. A missing local model or timeout returns HOLD; it does not fall back to a paid provider or a deterministic execution plan.
- Tests cover invented evidence IDs, malformed provenance, missing claims, evidence counts/freshness/independence, evidence-class substitution, evidence-bound plan digests, dependency cycles, model failure, plan mutation/digest mismatch, exact-envelope mismatch, dependency receipt verification, consequential-action appraisal, request-digest mismatch, canonical payload binding, redelegation denial, Governor plan-to-workflow mapping, and local-only provider selection/host restrictions.

## Legacy execution containment

- `agentz/core/runner.py::execute` is now the common choke point. Live dispatch requires a validated evidence-ready SI plan, an exact step ID, a reviewed action class, a signed owner envelope, a separate appraisal when required, and the production broker runtime. It routes through `SIExecutionAdapter`; missing inputs return HOLD before context fetchers, handler imports, or handler execution.
- `LaunchGovernor` uses SIReasoner as its sole action planner; specialist findings are context, not independent action sources, and the legacy LLM plan no longer creates executable candidates. Dry-run can generate a local-only plan. Live cycles require a precomputed plan, exact plan/evidence binding, a signed cycle envelope, and separately signed child-step envelopes. The full live cycle is brokered; child steps use `SIExecutionAdapter` and dependency receipts are read back from the hash-chained receipt table.
- `ArchitectAgent.execute_plan` and `ArchitectAgent.run_cycle` inherit these protections through the runner and Governor respectively.
- `agentz/scripts/run_all_workflows.py` no longer imports handler files and calls `module.run(ctx)` directly; it enumerates the canonical workflow registry and calls `runner.execute()`.
- `agentz.workflows.runner` no longer imports or invokes handlers directly; registered dry-runs and live requests are routed through `agentz.core.runner.execute()`, and unregistered handlers are refused in every mode.
- `ExecutionContext.step(action=...)` and `ExecutionContext.gated_step(...)` reject live side effects unless the internal broker capability is present. Internal runner and Governor cores also refuse direct live calls without that capability.
- Every workflow defaults to `si_action_class="unclassified"`. Only `launch_observe`, `launch_bottleneck`, and `launch_score_prospects` are currently classified `read_only` after handler inspection. All other 85 workflows remain unclassified and cannot execute live. The existing deny-only root-owned containment policy remains an additional veto.
- Brokered handler dispatch is single-attempt: hidden handler retries are disabled because a single-use authorization cannot silently authorize a second side effect. The production Supabase audit sink writes a sealed dispatch-intent receipt before invoking the handler and a separate outcome receipt afterward; inability to persist the intent prevents dispatch. Brokered handlers do not emit unbrokered completion/failure notifications. A returned `blocked` or `failed` result is recorded as a failed broker receipt, not a successful execution.
- Regression tests assert runner pre-dispatch HOLD without authority, direct Governor HOLD without a signed plan/envelope, internal core token enforcement, unclassified workflow HOLD, bulk-runner routing, direct context-action denial, and Governor action derivation only from evidence-ready SI plan steps.

## Gate semantics

- `HOLD`: invalid plan/schema, invalid provenance structure, invented evidence reference, or missing authority needed for a requested dispatch.
- `INDETERMINATE`: insufficient source count, stale evidence, unsupported claims, or independent-source requirements awaiting appraisal. This is not a pass.
- `READY_FOR_AUTHICHAIN_APPRAISAL`: references are present and structurally valid; this only queues claims for independent appraisal. It is not VERIFIED and is not permission to execute.
- `VERIFIED`: deliberately not emitted by SIReasoner. Only the authoritative AuthiChain appraisal service may issue it under its own verifier and policy.
- Execution authorization is a separate decision from evidence appraisal. A plan never creates permitted actions, approvals, delegation, or spend authority.

## Known gaps / production HOLDs

1. The shared SI kernel in PR #2942 remains draft. The additive authority migrations have been applied to the existing Supabase project `QRON-v2` as versions `20261223002258` and `20261223002659`. Both tables have RLS enabled; SQL read-back verified that `service_role` has only SELECT/INSERT, `authichain_app`/`anon`/`authenticated` have no grants, and UPDATE/DELETE/TRUNCATE are blocked by enabled triggers. The PostgreSQL owner role retains administrative control.
2. The production runtime now verifies a pinned owner signature, published AgentZ key possession, owner-signed delegation scope, append-only revocation state, scoped owner approval, and an independently pinned appraisal signature. Its required keys and service-role DB binding are not configured in the current AgentZ Worker, so no live authorization is possible.
3. AuthiChain's independent appraisal service and authoritative evidence store are not connected by this PR. The evidence inventory validator checks field shape, evidence class/type, timestamp format, and digest syntax; it does not fetch artifacts, recompute their hashes, validate signatures, or prove truth.
4. Legacy live dispatch submits owner-issued envelopes to `ExecutionBroker` in source. It remains HOLD until runtime configuration, appraiser authority, root-owned containment policy, and reviewed workflow classifications are available. Dry-run remains available. Additional direct handler entry points still require inventory and independent review before system-wide conformance.
5. The current Governor protocol still requires a precomputed evidence-ready plan plus owner-signed cycle and child-step envelopes. It does not yet support a reusable, owner-signed standing mandate that lets AgentZ autonomously mint narrowly scoped, short-lived child tasks under durable per-day action limits. Therefore recurring unattended operation is not yet enabled; the current design is per-action/per-cycle authorization, not full delegated autonomy.
5. No local model availability or successful model inference is claimed. The planner is an orchestration layer over an existing local LLM, not a newly trained foundation model. The model backlog remains blocked until a local model is installed and its health/dry-run are independently observed.
7. No tests or CI are claimed as passing until they execute on the exact PR head.

## Reproduction

From the repository root:

```bash
python -m pytest -q agentz/tests/test_si_reasoner.py agentz/tests/test_si_kernel.py agentz/tests/test_llm_local_url.py agentz/tests/test_si_cli.py
```

The Governor's old LLMPlan is no longer an action source; only SIReasoner plan steps that map to reviewed registry contracts become candidates. The `/si/plan` API route exposes the same local-only non-authorizing planner. Use the new planner path through `python -m agentz.cli si-plan "objective" --context-file context.json --evidence-file evidence.json`, or call `ArchitectAgent.generate_si_plan(objective, context=..., evidence=...)` directly. It makes no tool calls and does not execute the resulting plan. Exit codes are 0 for READY_FOR_AUTHICHAIN_APPRAISAL, 3 for INDETERMINATE, and 2 for HOLD.

For an authorized step, construct `SIExecutionAdapter` with the shared `ExecutionBroker` and actor identity, then call `execute_step` with the owner-issued task envelope. Production deployment must inject authoritative verifiers and durable stores first.

## Acceptance before release

- Exact-head tests pass and CI evidence is recorded.
- A local-only model health check and representative SI dry-run produce a schema-valid plan without remote provider calls.
- Prompt-injection, malformed JSON, hallucinated evidence IDs, malformed hashes/timestamps, unsupported claims, plan mutation, expired/revoked delegation, unauthorized redelegation, wrong audience/actor, wrong target/mode, over-budget, replay, missing/mismatched request digest, missing approval, dependency-receipt forgery, missing independent appraisal, and broker bypass tests all deny or HOLD.
- Evidence artifacts are fetched and hashed by trusted code; AuthiChain independently appraises them.
- Production broker adapters and migration are implemented in source; production use remains HOLD until migration, trust-root provisioning, and exact-head verification.
- Legacy workflow paths are broker-wrapped in source; unclassified workflows remain explicitly disabled.
- No self-certification, fabricated external acceptance, settlement, delivery, or runtime success.

No production enablement, deployment, paid model use, external outreach, or change to protected release gates is authorized by this implementation.

## Authoritative runtime wiring

The source branch now includes a production runtime composition in `agentz/core/si_runtime.py`:

- Owner authorization is an Ed25519 signature over the complete canonical task envelope (excluding only the signature object). The owner public key, key ID, issuer, and principal subject are pinned through explicit `SI_OWNER_*` configuration. The private signing key stays with the owner; `sign_task_envelope()` signs locally.
- Agent identity is bound to the published AgentZ DID and local key-possession check. The runtime refuses if the private key at `AGENTZ_KEY_DIR/agentz.ed25519.pem` does not prove the published `did:key`.
- Delegation scope and expiry are checked by the kernel. Revocation is checked against the append-only `public.si_delegation_revocations` table. `record_delegation_revocation()` accepts only a valid owner-signed revocation event.
- Human approval is carried inside the owner-signed envelope; the approval reference and scope must match the exact action.
- Consequential actions require a separate Ed25519 appraisal signature under domain `authichain-si-appraisal/1`, bound to task ID, operation, target, mode, request digest, timestamp, and non-empty evidence references. The appraiser key must be cryptographically distinct from both owner and AgentZ keys. Missing appraiser identity/key or invalid appraisal is a HOLD.
- `public.si_task_nonces` provides atomic cross-process replay consumption through a unique Postgres primary key. The existing `public.agent_action_receipts` hash-chain trigger is the authoritative receipt sink.
- `runner.execute()` wraps live handler invocation in `ExecutionBroker`; the internal core refuses direct live calls without the broker capability. `ExecutionContext.step/gated_step` accept live actions only when the broker capability is present.
- `LaunchGovernor.run_cycle()` wraps its complete live cycle in the broker and requires a separate signed envelope for each child workflow. Its internal core also refuses direct live calls. Architect and API routes pass the envelope(s) through; CLI/bulk callers without envelopes remain HOLD.
- Every workflow defaults to `si_action_class="unclassified"`. The local planner receives only reviewed action contracts; live execution requires a matching workflow classification (`read_only`, `mutation`, `external`, or `payment`) and an exact permitted action in the signed envelope. Payment-class workflows require an explicit positive estimated cost and `payment_authorized=true`.
- Plan and task envelopes carry the exact reasoning plan digest and evidence references. The evidence inventory digest is part of the plan digest, preventing evidence metadata substitution after planning. Evidence types for reference verification, historical execution, independent reproduction, external acceptance, payment settlement, and fulfillment have non-interchangeable evidence classes.

### Required configuration and remaining deployment gates

The runtime is wired in source but is not active in production. The current Cloudflare Worker settings read for `authichain-agentz` expose only `AGENT_SECRET`, `AGENTZ`, and `SUPABASE_URL`; they do not expose the Supabase service-role key, owner trust-root bindings, appraisal trust-root bindings, or `AGENTZ_KEY_DIR`. The AgentZ container image contains the public identity roster but does not include the private AgentZ key. Therefore the production runtime factory must currently fail closed.

The migrations `supabase/migrations/20261222143000_si_authority_runtime.sql` and `supabase/migrations/20261223002659_si_authority_acl_hardening.sql` are applied to `QRON-v2`. SQL read-back verified the table grants and no-mutate/no-truncate triggers. The existing hash-chained `agent_action_receipts` table is reused. No owner keys, service-role secrets, or appraiser credentials were added.

The runtime will not authorize consequential actions until all of the following are true:
1. The migration is applied to the correct AuthiChain Supabase project and the service-role-only ACLs are independently verified.
2. The owner public key, issuer, key ID, and subject are pinned in protected Worker/container configuration, and a real owner-signed task envelope is supplied.
3. AgentZ's private key is mounted read-only at the configured `AGENTZ_KEY_DIR` and possession matches the published DID.
4. A separate AuthiChain appraisal service/key is provisioned and independently controlled; it must not reuse the owner or AgentZ key.
5. Each workflow that may run live is reviewed and assigned an explicit `si_action_class`; the existing deny-only root-owned containment policy must also admit it.
6. Exact-head tests pass and an independent reviewer verifies the database replay and receipt behavior.

No key values were added to the repository, no secrets were configured, and no deployment or live workflow was run. The dedicated Cloudflare `authichain-si` D1 database was inspected read-only and is not currently the authority store used by this runtime; the runtime uses the existing Supabase receipt chain plus the new Supabase authority tables.


## Novelty and prior art

Do not claim "world's first" or overall superiority. The targeted literature audit in [SI_NOVELTY_AUDIT.md](../research/SI_NOVELTY_AUDIT.md) identifies FAVA (formal evidence-backed authorization/SMT), AGATE (provenance-aware runtime enforcement across multiple harnesses), Praxa (evidence-bound execution with external read-back/reconciliation), and Agents-TAI (lifecycle evidence fusion) as close prior art. AuthiChain's proposed differentiator is the explicit separation of evidence classes and lifecycle states, but this needs a controlled comparative benchmark and independent reproduction.
