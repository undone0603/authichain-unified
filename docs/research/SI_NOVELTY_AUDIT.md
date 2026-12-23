# Evidence-aware SI reasoning: novelty and comparative audit

**Audit date:** 2026-12-22  
**Question:** Can AuthiChain claim to be the world's first evidence-aware SI reasoning model, or prove that it is better?

## Finding

**Do not claim "world's first."** The broad claim is not supportable. Multiple 2026 research systems overlap directly with evidence-aware agent planning, formal authorization, provenance-aware runtime enforcement, or proposal-to-verified-effect reconciliation. Several are stronger than the current AuthiChain implementation in individual technical dimensions.

This is a targeted literature comparison, not an exhaustive search of every publication, patent, or private system. It is sufficient to reject an unqualified first claim. It is not sufficient to establish a universal ranking.

## Prior systems and relative strengths

| Prior system | What it contributes | Where it is stronger than current AuthiChain | Qualification |
|---|---|---|---|
| **FAVA — Formal Authorization for Verified Agents with Evidence-Backed Permission Graphs** ([arXiv:2607.27267](https://arxiv.org/abs/2607.27267)) | LLM-guided permission IR, deterministic lowering to evidence-backed permission graphs, SMT/Z3 authorization, runtime gateway, and counterexamples. | Formal policy reasoning: FAVA uses a solver to reason about permission-graph constraints. Its abstract reports a 90.5% Decision Compliance Rate over its aggregate evaluation set. AuthiChain currently uses deterministic envelope and policy predicates; it has no formal solver proof. These results are not directly comparable without a shared benchmark. | Guarantees depend on the permission graph, translation, gateway-visible action, and backend capability conformance. |
| **AGATE — Provenance-Based Runtime Defense Against Compositional Attacks on LLM Agents** ([arXiv:2609.30830](https://arxiv.org/abs/2609.30830)) | Source registration, source-to-sink provenance checks, exact-parameter consumable grants, effect ledger, replayable execution graph, and adapters for multiple agent harnesses. | Runtime provenance and compositional attack coverage: AGATE instruments data flow and execution across three agent harnesses. Its abstract reports 153 exercised attack-chain records and replay agreement across 63 sanitized scenarios on two platforms. AuthiChain has not yet demonstrated complete source-to-sink coverage or independent production integration. | Its paper also reports a parameter-rewriting bypass and denial events in six of eleven benign file-processing scenarios. Those limitations do not erase its prior-art relevance. |
| **Praxa — From Proposal to Verified Effect** ([arXiv:2610.00015](https://arxiv.org/abs/2610.00015)) | Deterministic admission, brokered execution, external read-back, reconciliation, and reviewed promotion from proposal to verified effect. | End-to-end effect verification: Praxa makes external read-back and reconciliation explicit. Its author-run repository audit reports 1,027 unit tests and 89 Workerd tests, but no independent reproduction; its 12-task pilot reports equal 17/36 strict-trial outcomes for baseline and reliability arms, so it does not establish superiority. AuthiChain's current branch has not yet made external read-back and reconciliation mandatory for every action completion. | A stronger lifecycle design is not the same as a demonstrated superior benchmark result; comparisons must use common tasks and threat models. |

| **PACE — Provenance-Aware Capability Enforcement** ([arXiv:2610.01349](https://arxiv.org/abs/2610.01349)) | Mediates each tool call before execution; checks path confinement, capabilities, concrete effects, and authority compiled from the authenticated request. | Per-call provenance-aware capability/effect checks are more explicitly benchmarked than AuthiChain's still-incomplete runtime mediation. Its abstract reports the lowest attack success in 62 of 79 eligible attack columns and ties in 14. | Results are paper-reported and depend on the evaluated configuration, adapters, and benchmarks; they are not a direct head-to-head comparison with AuthiChain. |
| **ToolFence — Fine-Grained Authorization for Secure Tool-Using LLM Agents** ([arXiv:2609.37196](https://arxiv.org/abs/2609.37196)) | Compiles typed task-scoped capabilities and uses a deterministic monitor to validate tool effects and concrete argument provenance, including within-tool argument manipulation. | Fine-grained parameter-source and effect enforcement; the paper reports near-zero attack success on its AgentDojo/Qwen3-max setup with a 3.80-point clean-utility drop. | Evaluation results are specific to its benchmarks and configuration; do not compare the headline metric directly to other papers' datasets. |
| **AuthGraph — Aligning Provenance with Authorization** ([arXiv:2605.26497](https://arxiv.org/abs/2605.26497)) | Builds separate authorization and execution-provenance graphs, then aligns them to detect tool and parameter-source deviations. | Explicitly addresses whether concrete tool arguments came from authorized sources; reports attack-success reductions on AgentDojo and AgentDyn. | Its claimed novelty is itself evidence that parameter-level provenance/authorization alignment is established prior art. |
| **EBTE — Explanation-Bound Tool Execution** ([arXiv:2607.25364](https://arxiv.org/abs/2607.25364)) | Converts rationale-derived claims into typed action claims and checks them against server-held intent, policy, payload, risk, provenance, and freshness facts. | Close prior art for rejecting free-form model rationales and requiring server-verified, typed claims before tool execution. | Its authored conformance results validate the supplied profile, not general production security or rationale faithfulness. |
| **Sauron — Evidence-First Agentic Verification** ([arXiv:2610.17724](https://arxiv.org/abs/2610.17724)) | Separates an investigator from an evidence verifier and verdict finalizer; checks claims against original sources, state, and execution trace. | Direct prior art for evidence-grounded verdicts, independent source checking, and state/trace reconciliation. | The reported benchmark results are specific to its verifier tasks; not a complete delegated-authorization broker. |
| **Agent-as-a-Verifier** ([Microsoft Research, NeurIPS 2026 workshop](https://www.microsoft.com/en-us/research/publication/agent-as-a-verifier-from-scores-to-evidence-for-general-verification/)) | Produces certificates through role-separated agents, claim-obligation graphs, independently compiled acceptance contracts, and checkable obligations. | Close prior art for certificate-producing evidence reasoning and verifier separation. | Verification research is not by itself proof of a production tool-execution authority boundary. |
| **OWASP Agentic Evidence** ([OWASP project](https://owasp.org/projects/agentic-evidence)) | Develops evidence taxonomy, provenance/integrity, execution reconstruction, security investigation, and reproducible agent-security research. | Overlaps directly with AuthiChain's proposed evidence taxonomy, provenance, reconstruction, and independently reviewable outcomes. | An open research/engineering initiative, not a complete authorization runtime or benchmark winner. |
| **NIST agent identity design tenets** ([NIST](https://www.nist.gov/blogs/cybersecurity-insights/design-tenets-agent-identity-management-systems)) | Describes distinct agent identities, linked delegation and attenuation, short-lived revocable authorization, and auditable evidence. | Establishes a public reference direction for identity, delegation, runtime authorization, and accountability. | Design tenets and NCCoE work are not a certification or a complete technical implementation. |
| **An Evidence Model for Agentic Processes** ([arXiv:2609.08481](https://arxiv.org/abs/2609.08481)) | Separates evidence claims such as integrity, temporal existence, provenance, approval, capture completeness, relevance, and policy assessment. | Close conceptual prior art for typed evidence claims and explicit limits on what hashes, signatures, and anchors prove. | Conceptual model; it does not validate a deployed implementation or automate compliance. |

## What AuthiChain can defensibly claim

The current branch is a proposed evidence-aware SI architecture with partial reference implementation. It is not a new trained foundation model and is not yet a production-compliant autonomous system.

Potential differentiators to test—not novelty claims to assert—are:

1. **Distinct evidence states:** synthetic fixture, repository source state, merged source state, CI result, deployed observation, historical execution, independent reproduction, external acceptance, settlement, and fulfillment are kept separate.
2. **Uncertainty-preserving gates:** `HOLD`, `INDETERMINATE`, and `READY_FOR_AUTHICHAIN_APPRAISAL` are distinct; the reasoner cannot emit `VERIFIED` or create authority.
3. **Separate appraisal and authorization:** evidence appraisal is not the same as permission to act; the owner-signed envelope and broker independently enforce exact action scope.
4. **Buyer-facing assurance:** evidence requirements can be connected to scoped actions and later delivery, acceptance, settlement, and fulfillment records.

These may form a useful combination. They do not establish that the individual ideas or their combination are new.

## Comparative experiment required for a "better than" claim

Before claiming superiority:

- Freeze one threat model, action taxonomy, evidence schema, and benchmark task set.
- Compare identical scenarios against FAVA-like SMT authorization, AGATE-like source-to-sink provenance and consumable grants, and Praxa-like read-back/reconciliation.
- Include prompt injection, forged approvals, stale/revoked delegation, parameter rewriting, data-flow exfiltration, replay, multi-step action composition, backend bypass, and crashes between action and receipt.
- Measure false allows, false denials, evidence-grounding precision/recall, provenance coverage, replay/receipt reconstruction, task success, latency, local compute cost, and recovery behavior.
- Require pinned revisions, raw artifacts, independent reproduction, and separate reporting of synthetic fixtures versus live external effects.

## Current conclusion

AuthiChain should be described as **an evidence-aware SI architecture under implementation**, with a candidate differentiator in its separation of evidence appraisal, authorization, execution, settlement, fulfillment, independent reproduction, and external acceptance.

It cannot currently claim to be the world's first or better than FAVA, AGATE, or Praxa. The correct next step is a reproducible comparative benchmark after production runtime activation and independent acceptance.
