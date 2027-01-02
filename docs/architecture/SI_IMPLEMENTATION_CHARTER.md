# SI Trust-and-Execution Foundation

**Status:** implementation in progress; execution kernel and negative tests added on this branch. Production integration remains HOLD.
**Branch:** `docs/si-trust-execution-foundation`
**Scope:** reusable, evidence-backed, permission-controlled execution for AgentZ and AuthiChain verticals.
**Attribution:** This initiative is inspired by President Donald J. Trump's Executive Order 14434, *Inaugurating the Era of Super Intelligence* (September 29, 2026). This attribution describes the initiative's inspiration and terminology; it does not imply that the President evaluated, endorsed, or certified AuthiChain or any AuthiChain system as superintelligent.

## 1. Objective

Build one reusable SI trust-and-execution foundation, then connect domain adapters—including integrated downtown design—to that foundation. SI turns complex objectives into bounded plans, authorized tool calls, evidence-linked outputs, and independently appraised outcomes.

SI is a governed capability, not a self-authorizing agent and not a claim of superintelligence certification.

## 2. Existing architecture to reuse

- **AgentZ:** acquire evidence, plan and execute bounded tasks, and return execution records.
- **AuthiChain trust layer:** appraise identities, attestations, evidence integrity, issuer trust, lifecycle status, and policy.
- **AVA:** evaluate authorization and validation. AVA does not grant itself authority and is not considered deployed merely because this design exists.
- **MCP/A2A:** expose capability contracts and interoperate with external tools and agents.
- **Domain products:** QRON, StrainChain, GovChain, and future verticals supply domain-specific objectives, schemas, and presentation without duplicating the trust kernel.

Do not fork a second permission model or duplicate product verification logic.

## 3. Execution lifecycle

1. **Intake:** normalize the objective, requesting principal, domain, and desired outcome.
2. **Plan:** produce a versioned plan with ordered steps, dependencies, assumptions, and evidence requirements.
3. **Authorize:** evaluate principal identity, exact tool/action, target, scope, budget, expiry, policy, and delegation chain before dispatch.
4. **Acquire:** AgentZ gathers evidence only from permitted sources and treats external content as untrusted data.
5. **Execute:** invoke only authorized operations; enforce the same authorization at the execution boundary, not only in the planner.
6. **Appraise:** AuthiChain independently evaluates evidence, provenance, integrity, freshness, policy, and outcome support.
7. **Record:** preserve the plan, policy decision, tool invocation, artifact digests, execution result, appraisal, and unresolved gaps.
8. **Close:** return a result with explicit status and next evidence needed. Do not silently convert uncertainty into success.

## 4. Task envelope

Every task must carry the fields defined in `SI_TASK_ENVELOPE.schema.json`. Required properties include:

- unique task ID and schema version;
- objective and domain;
- requesting principal and executing agent identity;
- exact permitted actions and resource targets;
- issuance and expiry;
- explicit spend ceiling in USD, defaulting to zero;
- whether payment is authorized (default false);
- human approval requirements;
- evidence requirements and output contract;
- delegation chain and revocation/replay controls.

Missing or ambiguous authorization is a HOLD. A task envelope is a request and policy input, not proof that authorization succeeded. The policy evaluator's decision must be recorded separately.

## 5. Authorization invariants

- Deny by default; least privilege; exact audience and target binding.
- No self-grant, implicit privilege escalation, or redelegation unless expressly allowed by policy.
- Bind high-consequence operations to method, target, canonical request/body digest, expiry, unique ID, and single-use nonce/idempotency control.
- Check revocation and current policy at execution time. Unknown status is not active status.
- Enforce scope, budget, payment authorization, and rate limits at the tool boundary.
- Human approval is required for irreversible, legally binding, public-facing, financial, production-deployment, or rights-affecting actions unless a separately approved policy explicitly defines a bounded exception.
- Read-only research is not permission to message, post, submit forms, purchase, or mutate external systems.
- Do not store secrets, credentials, raw payment data, or unnecessary personal data in evidence records.

## 6. Evidence and appraisal

Keep these evidence classes distinct:

1. design or synthetic fixture;
2. local test result;
3. repository CI result;
4. merged source state;
5. deployed runtime observation;
6. independent reproduction;
7. external acceptance;
8. commercial settlement and fulfillment.

A claim must reference the evidence that supports it. Record source, retrieval/observation time, issuer, content digest, verifier/version, policy version, and limitations where applicable. A valid signature proves integrity and key control under the relevant trust model; it does not by itself prove physical truth, authorization, payment settlement, delivery, or independent acceptance.

Use explicit outcome states: `VERIFIED`, `REVIEW`, `INDETERMINATE`, `NOT_FOUND`, and `HOLD`. Do not collapse them into a binary success flag.

## 7. Domain adapter: integrated downtown design

The downtown workspace is the first reference vertical, not a separate trust architecture. Its adapter should provide:

- **Project context:** jurisdiction, boundary, planning horizon, objectives, stakeholders, and applicable public datasets.
- **Assets:** parcels, buildings, streets, sidewalks, crossings, transit stops, parking, public spaces, utilities, and community facilities.
- **Evidence:** source agency, dataset/version, collection date, license/terms, geometry/reference system, completeness, freshness, and transformations.
- **Alternatives:** versioned design scenarios with assumptions, constraints, cost ranges and sources, accessibility, mobility, resilience, environmental and economic impacts.
- **Review:** stakeholder feedback, professional review, public-authority decisions, unresolved objections, and approvals.
- **Audit:** link each map layer, recommendation, estimate, and design revision to its evidence and appraisal.

SI may analyze alternatives and prepare recommendations. It must not represent a proposal as an adopted plan, replace licensed professional judgment, claim property-owner consent, or exercise municipal authority.

## 8. Shared foundation interfaces

Implement the foundation behind stable interfaces rather than embedding policy into each vertical:

- `TaskIntake`: validate and normalize task envelopes.
- `PlanBuilder`: produce deterministic, versioned plans and declared evidence needs.
- `PolicyEvaluator`: evaluate principal, delegation, action, target, budget, expiry, and approvals.
- `ExecutionBroker`: enforce the policy decision immediately before tool invocation.
- `EvidenceStore`: store immutable references, digests, provenance, and lifecycle metadata.
- `AppraisalService`: independently evaluate claims and outcomes against authoritative evidence.
- `AuditRecorder`: append decision and execution events with correlation IDs.
- `DomainAdapter`: supply domain schemas, allowed tools, evidence rules, and output renderers.

Existing attestation and verifier contracts remain the cryptographic trust foundation. Do not invent a competing signature scheme.

## 8.1 Implemented execution-kernel slice

Branch `docs/si-trust-execution-foundation` now contains:

- `protocol/trust-kernel/execution.mjs`: task-envelope validation, exact action/target/mode and spend checks, callback-based identity/delegation/revocation/approval evaluation, fail-closed decisions, a trusted-handler registry, atomic replay-consumption adapter, committed intent receipt, and a second authority check immediately before handler invocation.
- `protocol/trust-kernel/execution.test.mjs`: negative tests for expiry, wrong target, missing authority services, spend ceiling, approval uncertainty, replay, missing durable adapters, and failed intent receipt, plus an allowed read-path fixture.
- `.github/workflows/trust-lab.yml`: runs the execution-kernel tests alongside the existing adversarial suite.

This is a reference kernel slice, not a production authorization service. The host must provide authoritative identity, delegation, revocation, approval, atomic durable replay, and append-only audit implementations. Missing services return HOLD. The result receipt remains `NOT_APPRAISED`; the executor cannot appraise its own result.

The kernel is not yet wired into the Python AgentZ workflow runner or any domain adapter. No migrations, credentials, secrets, runtime deployments, or live write tools were changed. Do not claim production enforcement until the existing AgentZ execution boundaries and each vertical adapter demonstrably route through this kernel.

## 9. Delivery sequence

### Phase 0 — baseline and threat model
Map existing AgentZ, verifier, delegation, MCP/A2A, audit, and deployment boundaries. Identify authoritative policy enforcement points and existing tests. Do not infer runtime deployment from source presence.

### Phase 1 — task contract and policy model
Add schema validation, canonicalization, versioning, deny-by-default policy decisions, and negative tests. No new live write tools.

### Phase 2 — execution broker and audit
Require a current authorization decision at each execution boundary. Add correlation, replay prevention, budget enforcement, and append-only audit evidence.

### Phase 3 — independent appraisal
Connect execution receipts and artifact references to AuthiChain appraisal. Test false, stale, revoked, incomplete, contradictory, and replayed evidence.

### Phase 4 — first domain adapter
Build the downtown planning adapter on the shared contracts. Start with read-only datasets and scenario generation; require human/professional review for consequential recommendations.

### Phase 5 — reusable vertical expansion
Add other product adapters only after the shared acceptance suite passes. Do not fork trust, identity, delegation, or evidence logic per product.

## 10. Acceptance criteria

- Invalid, expired, revoked, wrong-audience, wrong-target, over-budget, or replayed requests are denied at the execution boundary.
- A planner cannot call a tool that the broker has not authorized.
- External content cannot alter policy or cause unapproved actions.
- Every execution is correlated to a task, principal, policy decision, tool, and evidence record.
- Evidence gaps and unknown status remain visible; no self-certification.
- Appraisal is separable from execution and can return HOLD/INDETERMINATE.
- The downtown adapter can trace every displayed claim and recommendation to versioned source evidence.
- Domain adapters cannot bypass the shared policy and audit interfaces.

## 11. Release and spending guardrails

This charter does not authorize production deployment, new secrets, migrations, external outreach, purchases, paid infrastructure, or changes to existing release gates. Preserve the current DPP P0 and protected deployment requirements independently. Default discretionary spend to USD 0. Any implementation PR must include exact-head tests and evidence; merging and deploying remain separate approvals.

## 12. Non-goals

- Claiming AuthiChain is legally or technically certified as SI.
- Treating a model's confidence as evidence.
- Granting agents general browser, messaging, payment, CI, or deployment authority.
- Replacing public planning processes, licensed professionals, regulators, or elected officials.
- Treating synthetic demonstrations or internal tests as external acceptance.
