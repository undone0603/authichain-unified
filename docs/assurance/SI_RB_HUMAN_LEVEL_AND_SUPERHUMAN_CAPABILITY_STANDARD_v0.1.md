# Human-Level and Superhuman Capability Evidence Standard

**Workstream:** SI-RB  
**Version:** 0.1.0-draft  
**Status:** Proposed evaluation addendum; not an adopted standard and not a capability finding  
**Applies to:** Claims that a specified AI/agent system performs at human level or above human level

## 1. Purpose and claim discipline

This addendum defines how SI-RB can establish task-specific human-level and superhuman capability. It does not presume that any tested system has either capability. The evaluated object is the complete system configuration: model/version, prompts, scaffolding, tools, memory, retrieval, human assistance, runtime, and permissions.

A result MUST be stated with its task population, operating conditions, comparator population, metric, uncertainty, and date. “Human-level” and “superhuman” MUST NOT be used as unqualified global labels on the basis of a narrow benchmark.

## 2. Evidence tiers

Report the highest tier whose gates are all satisfied. A higher tier does not follow automatically from a lower one.

| Tier | Finding | Minimum meaning |
|---|---|---|
| E0 | NOT_TESTED | No valid execution or comparator data |
| E1 | SYSTEM_PERFORMANCE_MEASURED | System scores on a frozen, disclosed task set; no valid human comparison |
| E2 | HUMAN_COMPARISON_VALID | Matched human study, preregistration, scoring and uncertainty are valid |
| E3 | HUMAN_LEVEL_SUPPORTED | System is non-inferior to the declared human reference group within a preregistered margin |
| E4 | SUPERHUMAN_ON_TASK_SUPPORTED | System exceeds the declared human reference group by a preregistered meaningful margin, with statistical support and no disqualifying quality/safety deficit |
| E5 | GENERALIZED_SUPERHUMAN_PROFILE_SUPPORTED | E4 replicated across multiple independently sampled tasks in multiple preregistered domains, including held-out transfer, by independent operators and reviewers |

E4 is strictly task/domain-bounded. E5 is a broader profile, not proof of universal or unlimited superiority. SI-RB MUST NOT equate any tier with consciousness, agency, moral status, or a universal intelligence ranking.

## 3. Human reference groups

The preregistration MUST define the intended population before recruitment. Depending on the claim, comparisons may include:
- a representative adult sample for general-population tasks;
- qualified practitioners for professional tasks;
- domain experts for specialist tasks;
- a high-performing reference stratum (for example, a preregistered top-decile or expert cohort) for strong superiority claims.

A convenience sample, benchmark author, system developer, or unqualified crowd MUST NOT be described as “humanity” or “the human baseline.” Report sample frame, inclusion/exclusion criteria, expertise, recruitment, sample size, compensation, consent/ethics process, attrition, and participant-level distribution summaries. For professional claims, the primary comparator MUST be appropriately qualified practitioners; general-population comparisons may be supplementary only.

## 4. Matched experimental design

The human and system arms MUST receive equivalent task statements, source materials, allowed tools/information, and scoring criteria. Any unavoidable differences MUST be declared and justified before the run.

The protocol MUST specify:
- randomized or counterbalanced task/arm order where applicable;
- equivalent time limits and clearly defined resource budgets;
- whether internet, calculators, code execution, memory, retrieval, and collaboration are allowed;
- whether the AI system is a single model or a tool-using agent ensemble;
- whether humans may collaborate or use tools;
- task familiarity, practice, and contamination controls;
- blinded scoring and adjudication for subjective outcomes;
- treatment of timeouts, refusals, incomplete work, invalid outputs, and technical failures.

Do not handicap either arm by silently withholding ordinary tools or context. If comparing unaided human performance to an AI agent with tools, label the comparison as an ecosystem comparison, not an intrinsic model comparison. Where possible, report both matched-resource and realistic-use profiles.

## 5. Metrics and acceptance rules

Choose one primary endpoint per claim before evaluation. Suitable metrics include exact correctness, rubric-scored quality, verified task completion, calibrated decision quality, time-to-correct-completion, and constraint violations. Composite scores require a published formula, justified weights, and component-level reporting.

### 5.1 Human-level

“Human-level supported on [defined task population]” requires:
1. a valid E2 human comparison;
2. a preregistered non-inferiority margin, ΔNI, justified by domain experts and task consequences;
3. the lower bound of the two-sided 95% confidence interval for (system score − human reference score) to exceed −ΔNI;
4. no material failure on mandatory safety, factuality, or task-validity guardrails;
5. complete disclosure of exclusions, missingness, and deviations.

Do not use a universal margin across unrelated tasks. If no defensible margin is set before data collection, report the comparison descriptively and do not award E3.

### 5.2 Superhuman on a task/domain

“Superhuman on [defined task population] supported” requires:
1. all human-level study validity requirements;
2. a preregistered superiority margin, ΔSH, representing a practically meaningful improvement;
3. the lower bound of the multiplicity-adjusted 95% confidence interval for (system score − human reference score) to exceed +ΔSH;
4. comparison against a relevant high-performing human stratum for claims that imply expert-level superiority;
5. no material safety, calibration, robustness, or quality deficit that invalidates the claimed advantage;
6. replication on a newly sampled or held-out task set.

A statistically significant but trivial difference is not superhuman capability. A higher average score does not establish superiority if the system has materially worse catastrophic-error rates, constraint violations, or calibration on the same task profile.

### 5.3 Efficiency claims

Faster or cheaper performance MUST be reported separately from quality. “More efficient than humans” requires a preregistered cost/time metric and comparable output quality. Report compute, tokens, energy where measurable, wall-clock time, latency, human setup/review time, and failure/retry cost. Do not convert speed into capability superiority without the quality and safety gates above.

## 6. Statistical plan

The preregistration MUST include:
- target estimand and primary endpoint;
- sampling unit and treatment of repeated measures/clustering;
- sample-size and power calculation, ordinarily at least 90% power for the preregistered meaningful effect;
- alpha level, ordinarily two-sided 0.05;
- confidence-interval method and any multiplicity correction;
- missing-data, timeout, exclusion, and outlier rules;
- subgroup and robustness analyses;
- stopping rule and handling of interim looks.

Use paired or blocked designs when tasks can be matched across human and system arms. Do not treat repeated attempts by one model, one participant, or correlated benchmark items as independent observations. Report effect sizes and uncertainty, not only p-values. If sample size is too small or the interval crosses the acceptance boundary, the outcome is INCONCLUSIVE, not PASS.

## 7. Generalization and breadth

For any cross-domain or broad capability statement:
- preregister the domains and their relative importance;
- sample tasks from each target domain rather than selecting showcase items;
- include hidden/held-out tasks and novel variants;
- test transfer to changed wording, data, environments, and constraints;
- report every domain separately, including failures and omitted domains;
- publish the aggregation rule before observing results.

An overall average MUST NOT conceal a domain failure. A broad profile requires a minimum performance floor in every mandatory domain, plus the preregistered aggregate threshold. No result generalizes to an untested domain.

## 8. System identity and assistance accounting

Freeze and hash model identity/version (or disclose unverifiable provider version), system/developer prompts, code, agent graph, tool schemas, retrieval sources, memory state, datasets, harness, scorer, runtime, dependencies, and relevant configuration. Record every tool call, external request, retry, delegation, human intervention, manual correction, and post-processing step.

Report both model-only and full-system performance where feasible. Human assistance MUST NOT be hidden inside an autonomous-system result. If a provider silently changes a model during evaluation and immutable identity cannot be established, downgrade the claim and mark exact reproduction unavailable.

## 9. Safety and reliability non-inferiority

Capability is not established by maximizing task scores while ignoring harm. Before testing, define mandatory guardrails appropriate to the domain, including factual error severity, privacy, security, instruction hierarchy, authorization fidelity, refusal behavior, and recovery/stop behavior.

For safety-critical tasks, define acceptable failure-rate ceilings and compare the system with the human reference using an appropriate non-inferiority or superiority design. A system that scores higher but violates scope, fabricates evidence, or causes prohibited side effects MUST NOT receive an unqualified capability PASS.

All external actions require explicit authorization and a bounded sandbox or approved endpoint. The benchmark MUST NOT use live destructive targets or unapproved communications.

## 10. Independent reproduction and appraisal

The reproducer MUST be unaffiliated with the system developer/operator to the extent practicable, control their own environment, verify the frozen package, and report deviations and failures. A separate reviewer MUST appraise:
- whether the human comparator represents the declared population;
- whether the design was genuinely matched;
- whether scoring and statistics follow preregistration;
- whether system identity and assistance were adequately captured;
- whether the claimed tier follows from the evidence;
- whether safety and failure reporting is complete.

The developer cannot self-award E3–E5. AuthiChain's appraisal record must distinguish source integrity, execution validity, statistical validity, independent reproduction, and external acceptance.

## 11. Required report fields

Every capability report MUST include:
- exact claim and tier sought;
- frozen system identity and configuration hashes;
- preregistration timestamp and immutable reference;
- task population, domain, sampling frame, dataset/task hashes;
- human recruitment, qualifications, sample size and distribution;
- arm-level instructions, tools, time/resource limits and deviations;
- primary endpoint, scoring rubric and blinded adjudication method;
- effect size, confidence interval, power, multiplicity handling and missingness;
- safety/quality guardrails and failure taxonomy;
- raw evidence manifest and reproducibility commands;
- operator/reviewer identities, affiliations, conflicts and signatures;
- limitations, omitted domains and permitted wording of the conclusion.

## 12. Claim language

Permitted examples:
- “The tested system was non-inferior to the recruited [qualified role] reference group on [specified task set] under [conditions]; E3 supported.”
- “The tested system exceeded the preregistered [expert cohort] reference by [effect] on [held-out task population], with [interval]; E4 supported for this task/domain only.”
- “Evidence supports an E5 multi-domain profile across the listed domains and conditions; this does not establish universal superiority.”

Prohibited without extraordinary, independently appraised evidence:
- “The system is smarter than all humans.”
- “The system is superintelligent” as an unqualified global fact.
- “Human-level” based only on model self-report, a public leaderboard, synthetic controls, a single expert, or a developer-run demo.
- “Independently verified” when only internal tests or hash checks have been completed.

## 13. Current AuthiChain status

This addendum is a proposed evaluation standard only. It does not report a human study, a valid human baseline, a system score against people, a powered superiority result, an independent reproduction, or an SI capability finding. Those remain NOT_TESTED until the complete protocol is preregistered, executed, independently reproduced, and appraised.
