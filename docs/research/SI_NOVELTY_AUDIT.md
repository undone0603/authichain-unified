# Evidence-aware SI reasoning: novelty audit

**Audit date:** 2026-12-22  
**Question:** Can AuthiChain claim to be the world's first evidence-aware SI reasoning model?

## Finding

No. The broad claim is not supportable. Multiple 2026 publications predate this implementation and overlap directly with its core ideas: model-generated structured intent, evidence/provenance-aware authorization, deterministic runtime mediation, revocable scoped grants, replay controls, and auditable execution. Several describe stronger mechanisms than the current AuthiChain branch in particular dimensions.

This is a targeted literature scan, not an exhaustive patent or publication search. It is sufficient to reject an unqualified "world's first" claim; it is not sufficient to establish a universal ranking.

## Closest prior systems

| System | Published contribution | Relative strength against current AuthiChain branch | Important qualification |
|---|---|---|---|
| FAVA — Formal Authorization for Verified Agents with Evidence-Backed Permission Graphs (arXiv:2607.27267, 2026-07-29) | LLM-guided Permission IR; deterministic lowering to evidence-backed permission graphs; SMT authorization; runtime gateway and counterexamples. | Stronger formal policy reasoning: it uses Z3/SMT over graph constraints, whereas this branch uses deterministic envelope/policy predicates and has no formal solver proof. | Its guarantee is limited to the graph, policy translation, gateway-visible candidate action, and capability-conformant backend. |
| AGATE — Provenance-Based Runtime Defense Against Compositional Attacks on LLM Agents (arXiv:2609.30830, 2026-09-25) | Exact-parameter consumable grants, expiry/use limits, source registration, source-to-sink provenance checks, effect ledger, replayable execution graph, and adapters for three production harnesses. | Stronger measured harness integration and compositional provenance defense: this branch has not yet deployed or independently tested its broker runtime and does not track all data source-to-sink flows. | The paper reports a parameter-rewriting bypass, six benign denials in eleven file scenarios, and limitations around uninstrumented surfaces and exactly-once effects. |
| Praxa — From Proposal to Verified Effect (arXiv:2610.00015, 2026-07-27) | Evidence-bound harness with deterministic admission, brokered execution, external read-back, reconciliation, and reviewed promotion. | Stronger end-to-end lifecycle framing: AuthiChain's current branch has not yet implemented external read-back and reconciliation as mandatory execution completion gates. | Its own report says its Terminal-Bench pilot did not show superiority and lacks independent reproduction for the repository audit. |
| Agents-TAI — Fusing Lifecycle Evidence into Trust Decisions (SSRN, 2026-09-24) | Framework for combining sandbox evidence, signed attestations, agent facts, and runtime monitoring into scoped trust decisions with explicit uncertainty. | Close prior art for lifecycle evidence fusion and uncertainty-preserving trust decisions. | It is a perspective/framework and illustrative instantiation, not a validated deployed authorization service. |
| PACE — Provenance-Aware Capability Enforcement for Tool-Using LLM Agents (arXiv:2610.01349, 2026-10-01) | Per-tool-call provenance-aware capability enforcement, path confinement, and effect verification immediately before execution. | Stronger last-mile capability/effect checking and a benchmarked tool-call enforcement layer; this branch does not yet enforce data-flow influence paths at every tool boundary. | Its evaluated configuration and certified execution contract are distinct; results are from its stated benchmark/harness setup, not a universal guarantee. |
| AuthGraph — Aligning Provenance with Authorization (arXiv:2605.26497, 2026-05-26) | Dual-graph comparison between actual reasoning/data provenance and an authorization graph derived from authenticated intent. | Stronger parameter-source/injection analysis: this branch binds request digests but does not yet construct and align dual provenance graphs for every parameter. | Reported attack-success results are benchmark-specific and should be independently reproduced before treating them as general production guarantees. |
| ToolFence — Fine-Grained Authorization for Secure Tool-Using LLM Agents (arXiv:2609.37196) | Task-scoped capabilities plus deterministic Guarded Colored Petri Net checks of tools, effects, workflow stage, and argument provenance. | Stronger formalized argument-level runtime authorization than the current envelope predicates. | The available paper description reports a hybrid model/rule approach; implementation coverage and benchmark scope need separate validation. |

## Standards and ecosystem context

This is also not an empty field outside academic papers:

- NIST's agent-identity design tenets emphasize distinct cryptographically verifiable agent identities, linked and attenuated delegation, short-lived revocable authorization, separation of policy from reasoning, continuous monitoring, and immutable evidence.
- OWASP Agentic Evidence is an engineering/research initiative for execution reconstruction, evidence provenance/integrity, security investigation, evidence taxonomies, and reproducible agent-security scenarios.

These initiatives are not drop-in competing SI models, but they show that several of AuthiChain's core requirements are already recognized community priorities. AuthiChain should map its schema and broker behavior to these efforts rather than claim ownership of the general concept.

## What AuthiChain can defensibly claim today

The current branch is a proposed evidence-aware SI architecture and partially implemented reference runtime, not a new trained reasoning model and not a production-compliant autonomous system.

Its potential differentiators to test—not novelty claims to assert—are:

1. Separate model proposal, evidence appraisal, authorization, execution, settlement, fulfillment, independent reproduction, and external acceptance states.
2. Explicit HOLD, INDETERMINATE, and READY_FOR_AUTHICHAIN_APPRAISAL reasoning outputs; the planner cannot emit VERIFIED or grant authority.
3. A buyer-facing evidence/assurance workflow that connects typed evidence requirements to scoped action contracts and auditable fulfillment.
4. A strict rule that internal execution receipts do not become independent acceptance or external truth.

These properties may be useful as a combined system, but their combination must be compared experimentally against FAVA, AGATE, Praxa, and related systems. They do not establish that the individual ideas are new.

## Required comparative experiment

Before making any superiority or novelty claim:

- Freeze one threat model, action taxonomy, evidence schema, and set of benchmark tasks.
- Compare identical scenarios against FAVA-like SMT policy authorization, AGATE/PACE-like provenance-aware runtime enforcement, AuthGraph-like dual-graph provenance/authorization alignment, ToolFence-like argument-level capability checks, and Praxa-like read-back/reconciliation.
- Include prompt injection, forged approvals, stale/revoked delegation, parameter rewriting, data-flow exfiltration, replay, multi-step action composition, backend bypass, crashes between claim/execute/receipt, and benign workflow utility.
- Measure false allows, false denials, evidence-grounding precision/recall, provenance coverage, replay/receipt reconstruction, task success, latency, token use, and recovery behavior.
- Require raw artifacts, pinned revisions, independent reproduction, and separate reporting of synthetic fixtures versus live external effects.

Until that comparison exists, describe AuthiChain as an evidence-aware SI design under implementation, not "the world's first" and not "better than" the prior systems.
