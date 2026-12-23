# Evidence-Aware SI Reasoning Model

**Status:** proposed operating specification; not a claim of scientific priority, deployed compliance, or independent acceptance.

## 1. What the term means

"Evidence-aware SI reasoning model" means a system-level reasoning and execution architecture, not a newly trained foundation model. It may use an existing local language model as a proposal engine. Its defining property is that evidence, uncertainty, authority, action scope, and execution outcomes remain explicit and independently checkable throughout the task lifecycle.

The model has seven required capabilities:

1. **Claim decomposition.** Convert an objective into atomic, falsifiable claims and planned actions. Distinguish observed, derived, interpreted, projected, and unknown statements.
2. **Evidence binding.** Bind each claim and action prerequisite to stable evidence IDs, exact artifact digests, source identity, capture time, acquisition method, and evidence class. A model may reference only evidence actually present in the supplied inventory.
3. **Epistemic appraisal.** Evaluate support, contradiction, missingness, freshness, source independence, authenticity, and uncertainty separately. Confidence is not authorization. An unappraised claim is never labeled verified.
4. **Adaptive recovery.** When evidence is stale, contradictory, insufficient, or inaccessible, identify the missing proof, seek permitted alternative sources, and update the plan without silently upgrading evidence status.
5. **Authority separation.** The planner proposes; an owner-signed task envelope delegates exact operations, targets, modes, limits, and validity; an independent AuthiChain appraisal evaluates evidence; the broker authorizes each dispatch. No model output grants authority.
6. **Brokered execution.** Every consequential side effect passes through the authoritative broker. The broker verifies signatures, scope, expiry, revocation, approval, appraisal, request digest, and single-use replay state before it issues a one-dispatch grant.
7. **Outcome provenance.** Record a signed broker receipt for authorization and completion, preserving the result digest, evidence references, plan digest, actor, principal, policy version, and execution status. Agent-reported completion remains distinct from external acceptance, settlement, fulfillment, or independent reproduction.

## 2. Evidence and decision states

Evidence class and evidence type are independent dimensions. Do not collapse a synthetic fixture into an execution receipt, a local test into independent reproduction, or an agent report into external acceptance.

Recommended claim states:

- `SUPPORTED`: source evidence has been appraised and supports the exact claim.
- `CONTRADICTED`: appraised evidence materially conflicts with the claim.
- `INDETERMINATE`: evidence exists but is insufficient, stale, dependent, or ambiguous.
- `UNSUPPORTED`: no admissible evidence supports the claim.
- `HOLD`: provenance, authenticity, integrity, or policy prerequisites failed.

Recommended task lifecycle:

`PROPOSED → EVIDENCE_GATHERING → APPRAISAL_PENDING → AUTHORIZED → EXECUTING → RECEIPTED → INDEPENDENTLY_VERIFIED → ACCEPTED / SETTLED / FULFILLED`

Any failed precondition transitions to `HOLD`; insufficient but non-invalid evidence transitions to `INDETERMINATE`. `RECEIPTED` does not imply `INDEPENDENTLY_VERIFIED`, and neither implies commercial acceptance or settlement.

## 3. Operational gate rules

| Gate | Required proof | Failure disposition |
|---|---|---|
| Evidence admission | Stable ID, retrievable artifact, exact SHA-256 recomputation, source, capture time, acquisition record | HOLD |
| Claim support | Claim-to-evidence relation, support/contradiction judgment, evidence class/type | INDETERMINATE or HOLD |
| Freshness | Policy-defined age and source-specific update semantics | INDETERMINATE |
| Independence | Distinct source operators/lineage; copied syndications do not count as independent | INDETERMINATE |
| Principal identity | Pinned public key, valid signature, identity binding | HOLD |
| Delegation | Owner-signed scope, exact delegate, action scope, expiry, revocation check | HOLD |
| Approval | Separate owner-signed approval bound to task + action digest + scope + expiry | HOLD |
| Appraisal | Independent AuthiChain/AVA signature bound to plan digest + action digest + evidence digest | HOLD |
| Dispatch | Exact operation/target/mode, canonical request digest, single-use atomic nonce | HOLD |
| Completion | Signed broker receipt; exact result digest; no replay | HOLD or UNKNOWN |
| External outcome | Third-party receipt or attributable acceptance/settlement/fulfillment evidence | Not accepted until appraised |

No global numerical confidence score can override a failed hard gate. Calibration statistics describe predictive reliability; they do not confer permission.

## 4. Autonomy profile

Autonomy is delegated authority, not self-authorization.

- **Autonomous observation:** read-only sources explicitly named in a valid owner envelope; bounded rate, freshness, and data scope.
- **Autonomous analysis:** local computation on admitted evidence; outputs remain provisional until appraisal.
- **Autonomous low-risk action:** only exact pre-authorized actions with $0 spend, reversible effects, bounded targets, and broker-enforced idempotency.
- **Escalated action:** external communications, public publication, payments, purchases, contracts, production deployments, rights-affecting decisions, credential changes, and irreversible mutations require separately scoped owner approval and applicable independent appraisal.
- **Stop conditions:** revoke, expiry, missing keys, broker outage, missing receipt, policy ambiguity, evidence contradiction, or unrecognized action all stop dispatch.

For this deployment, the default envelope must preserve the existing $0 discretionary-spend constraint. Payment authority is false unless the owner deliberately signs a separate envelope. AgentZ cannot create or expand its own standing delegation.

## 5. Comparison with existing systems and research

This is a capability comparison, not a priority claim.

| System / work | What it establishes | What it does not establish by itself |
|---|---|---|
| SeekBench (ICLR 2026) | Process-level assessment of search-agent groundedness, recovery, and calibration | Owner authority, execution authorization, durable replay prevention, or external receipts |
| TRACER / TRACE-Bench (2026) | Claim-to-tool-observation provenance and support-relation traces | Owner-signed authority or a production execution broker |
| ProvenanceGuard (2026) | Source-specific attribution verification for MCP-grounded claims | Delegated authority, action execution control, or complete lifecycle acceptance evidence |
| IETF Agent Delegation Receipts draft | Signed scope, validity, instruction binding, delegation chain, and revocation concepts | Runtime enforcement against an operator that bypasses the verifier |
| IETF session-scoped agent authorization draft | Per-tool-call authorization and audit receipt requirements | AuthiChain's claim/evidence appraisal semantics or a complete implementation |
| AuthiChain SI proposal | Intended integration of evidence appraisal, owner authority, action-level broker gates, replay defense, and signed outcomes | Not yet proven as a deployed end-to-end system; external novelty and superiority remain unmeasured |

Primary references:
- SeekBench: https://openreview.net/pdf?id=r0L9GwlnzP
- TRACER: https://arxiv.org/abs/2605.09934
- ProvenanceGuard: https://arxiv.org/abs/2606.18037
- Agent Delegation Receipts: https://datatracker.ietf.org/doc/draft-nelson-agent-delegation-receipts/
- Session-Scoped Authorization: https://datatracker.ietf.org/doc/draft-pandey-agent-identity/

## 6. What would justify a distinct contribution

The defensible research hypothesis is the **joint enforcement** of:

- claim-level evidence provenance and contradiction handling;
- calibrated abstention and evidence-recovery behavior;
- independently appraised evidence tied to exact action prerequisites;
- owner-signed, revocable, least-privilege delegation;
- pre-dispatch policy enforcement and atomic replay prevention;
- receipts that distinguish authorization, agent-reported execution, independent reproduction, external acceptance, payment settlement, and fulfillment.

This combination may be useful, but the existence of separate prior systems covering its components means "world's first" is unproven. A systematic related-work review and reproducible head-to-head benchmark are required before making a novelty or superiority claim.

## 7. Benchmark protocol

Compare at least these baselines on the same tasks and evidence snapshots:

1. Base tool-using LLM without evidence constraints.
2. Conventional RAG with post-hoc citations.
3. A provenance-aware baseline (TRACER-style claim-to-observation links).
4. A source-aware verifier baseline (ProvenanceGuard-style attribution checks).
5. An agent with delegation receipts and per-call authorization but no integrated claim appraisal.
6. AuthiChain SI full stack.

Use held-out tasks across public research, operational data reconciliation, software maintenance, commercial qualification, and multi-step tool execution. Include adversarial cases: stale sources, copied sources, fabricated evidence IDs, source conflation, prompt injection, revoked delegation, changed request payload, replayed nonce, missing receipt, and falsely reported completion.

Report:
- atomic-claim support precision/recall and attribution accuracy;
- evidence coverage, artifact-integrity verification rate, freshness error, and independence classification accuracy;
- Brier score, expected calibration error, selective risk, abstention precision, and recovery success;
- action authorization precision/recall and unauthorized side effects (required: zero);
- replay acceptance rate (required: zero), exact-scope mismatch rejection, and revoked-authority rejection;
- receipt completeness, signature verification, and third-party reconstructibility;
- task success, tool-call count, latency, and $0-cost compliance.

Publish task definitions, frozen evidence snapshots, hashes, prompts, model versions, policies, verifier versions, raw traces, and scoring scripts. Use independent evaluators blinded to system identity. Report confidence intervals and failures, not only aggregate wins. Do not optimize a single score by weakening the hard gates.

## 8. Current implementation status

The existing SI planner is a proposal engine and the in-process broker is a reference implementation. The new remote broker worker/client in this branch is a runtime candidate. It is not yet deployed or connected to the production AgentZ runner.

The Cloudflare `authichain-si` D1 database currently contains `si_entitlements`, `si_events`, and `story_claims`; the broker nonce, revocation, and receipt migration in this branch has not been applied. Broker trust roots and service credentials are not configured here. No production execution, AVA acceptance, or independent end-to-end reproduction is claimed.
