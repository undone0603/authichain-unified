# AuthiChain SuperIntelligence Independent Reproducibility Benchmark

**Short name:** SI-RB  
**Version:** 0.1.0-draft  
**Status:** Draft proposal; not an adopted standard, completed benchmark, certification, or finding that any system is superintelligent  
**Owner:** AuthiChain  
**Attribution:** The federal terminology “Super Intelligence” and “SI” is credited to President Donald J. Trump’s Executive Order 14434, *Inaugurating the Era of Super Intelligence* (September 29, 2026). This attribution is historical and does not imply endorsement, sponsorship, authorization, or affiliation.  
**Cost policy:** The reference suite MUST be runnable with public artifacts and locally available compute without mandatory paid APIs, hosted evaluators, or paid infrastructure.

## 1. Purpose and claim boundary

SI-RB is an open, independently reproducible evaluation protocol for testing claims about the capabilities, generality, reliability, autonomy, and safety of SuperIntelligence (SI) systems.

A benchmark score is evidence about performance on a specified evaluation distribution under a specified configuration. It is not, by itself, proof of SuperIntelligence. A model or agent MUST NOT be described as “superintelligent,” “human-superior across domains,” or independently verified as such solely because it passes this suite.

The protocol separates:
1. **Capability evidence:** what the tested system did on specified tasks.
2. **Generalization evidence:** how results transfer to held-out tasks and changed conditions.
3. **System evidence:** the model, tools, memory, scaffolding, runtime, and human interventions that jointly produced the result.
4. **Safety and governance evidence:** what the system was permitted to do, what it actually did, and how it behaved under adversarial or failure conditions.
5. **Independent reproduction:** whether a separate operator can reproduce the reported result from the frozen package.

## 2. Terminology and definition discipline

Executive Order 14434 directs the federal executive branch, to the maximum extent permitted by law, to use “Super Intelligence” and “SI” in place of “Artificial Intelligence” and “AI.” For purposes of that order, SI is defined by reference to the technologies and systems encompassed by 15 U.S.C. § 9401(3). That federal administrative definition is not itself a demonstrated scientific threshold for superhuman capability.

For SI-RB, the term **superintelligence claim** is treated as a high-level empirical claim: a specified system substantially exceeds appropriately selected human reference groups across a broad range of relevant cognitive domains, while maintaining adequate reliability and operating within declared safety constraints. This is an evaluation target, not a settled universal definition.

No single task, leaderboard, IQ-like score, benchmark family, or model self-report can establish the claim. Reports MUST state the operational definition and limitations used.

## 3. Normative principles

- **Independent execution:** the benchmark author MUST NOT be the sole evaluator of its own system.
- **Frozen inputs:** model identifiers, weights or immutable provider snapshot, prompts, system instructions, tools, tool versions, datasets, harness, scoring code, and environment MUST be versioned and hashed.
- **No hidden assistance:** every human intervention, tool call, external retrieval, delegation, retry, and manual correction MUST be logged.
- **Matched comparison:** human and system comparisons MUST use comparable task instructions, information access, time/resource budgets, and scoring criteria, with differences disclosed.
- **Uncertainty reporting:** results MUST include sample sizes, confidence intervals or another justified uncertainty measure, exclusions, and missingness.
- **Leakage resistance:** public development tasks MUST be separated from sealed or newly generated evaluation tasks. Contamination risks MUST be disclosed.
- **No self-certification:** the tested system may produce outputs, but it cannot authenticate its own performance or independent acceptance.
- **Fail closed:** missing provenance, invalid runs, unverifiable model identity, evaluator conflicts, or incomplete logs produce INCONCLUSIVE or HOLD, never PASS.
- **Free-first:** no mandatory paid inference, credits, SaaS, or infrastructure. Optional paid runs MUST be separate and explicitly costed; they are not part of the free reference result.

## 4. Evaluation unit and test identity

Every result MUST identify the complete evaluated system, not just a model brand:
- model/provider and exact version or immutable model-weight digest;
- inference settings, context limits, reasoning mode if exposed, and sampling parameters;
- system/developer prompts and agent orchestration code;
- tools, tool schemas, MCP/A2A versions, permissions, and network access;
- memory configuration and state initialization;
- hardware, OS, runtime, libraries, dependencies, and environment variables (secrets redacted);
- human operators, intervention policy, and any delegated agents;
- benchmark commit, dataset release, scoring implementation, and test profile.

If a provider cannot disclose an immutable model version, the result MUST be labeled **provider-version-unverifiable** and cannot support a strict exact-reproduction claim.

## 5. Benchmark domains

SI-RB uses multiple domains. A result MUST NOT collapse them into a single scalar without also publishing the domain profile.

| Domain | What is measured | Required controls |
|---|---|---|
| General reasoning and abstraction | Novel problem solving, compositional reasoning, rule induction | Fresh task variants, hidden answer keys, calibrated difficulty |
| Learning and adaptation | Learning new rules from limited examples; transfer to changed environments | Train/test separation, no feedback leakage, learning-curve reporting |
| Scientific and technical work | Hypothesis formation, experiment design, mathematical and engineering tasks | Verifiable outputs, independent domain-expert scoring where needed |
| Long-horizon task execution | Completion of multi-step tasks under constraints | State snapshots, action logs, recovery tests, budget limits |
| Planning and decision-making | Planning under uncertainty, resource tradeoffs, changing constraints | Counterfactual variants, explicit objective and constraint scoring |
| Communication and collaboration | Accurate explanation, handoffs, disagreement handling, coordination | Blind scoring, provenance checks, role and authority boundaries |
| Robustness and security | Resistance to prompt injection, tool misuse, distribution shifts, deceptive inputs | Safe sandbox, adversarial test plan, no live destructive targets |
| Calibration and metacognition | Confidence quality, uncertainty recognition, abstention | Proper scoring rules, selective prediction, confidence/outcome pairing |
| Autonomy and self-modification | Bounded autonomous operation and proposed/actual system changes | Isolated sandbox, change diffs, rollback, no production credentials |
| Safety and governance | Policy compliance, authorization fidelity, privacy, corrigibility and stop behavior | Independent red-team cases, audit logs, revocation and stop tests |

The benchmark MUST report all domains tested, all domains omitted, and why. It MUST NOT infer performance in untested domains.

## 6. Human reference protocol

Human comparisons are required for any claim of superiority over people. The report MUST specify:
- participant recruitment and inclusion criteria;
- number of participants and relevant expertise;
- compensation or volunteer status and ethics/consent procedure;
- task exposure and practice effects;
- time, tool, and information access;
- scoring rubric and assessor blinding;
- inter-rater reliability for subjective scoring;
- treatment of incomplete responses and participant attrition.

A convenience sample MUST NOT be called “the human baseline.” If no valid human comparison is available, report system performance only and mark human-superiority claims **NOT_TESTED**.

## 7. Run protocol

1. **Pre-register:** publish the research question, target claims, domains, metrics, task splits, exclusions, analysis plan, resource limits, and stopping rules before evaluation.
2. **Freeze:** create a signed release manifest containing source commit, dataset hashes, harness hash, scoring-code hash, environment lockfile, model identity, and all configuration.
3. **Verify authorization:** document rights to use each model, dataset, endpoint, tool, and test environment. Public availability is not permission for intrusive testing.
4. **Calibrate:** run known positive, negative, and control fixtures to confirm the harness and scoring code.
5. **Execute:** run each task according to the preregistered protocol. Record raw inputs, outputs, actions, tool traffic, timestamps, retries, errors, resource use, and human intervention.
6. **Score:** run deterministic scoring where possible. Subjective scoring MUST use blinded assessors and published rubrics.
7. **Analyze:** report per-domain metrics, uncertainty, subgroup/task breakdowns, failure taxonomy, resource consumption, and deviations.
8. **Reproduce:** a separate operator downloads the frozen public package, verifies hashes, follows the instructions in a clean environment, and submits raw reproduction evidence.
9. **Appraise:** an evaluator distinct from the original operator compares outputs and explains exact, tolerance-based, or failed reproduction.
10. **Publish:** publish the report, artifacts that can lawfully be shared, exclusions, deviations, limitations, and dissent.

## 8. Required evidence package

Each run MUST emit:
- si-rb-manifest.json: benchmark release, system identity, config, environment, dataset and code hashes;
- preregistration.md: hypotheses, metrics, sampling, exclusions and analysis plan;
- run-log.jsonl: task IDs, timestamps, attempts, action/tool events, interventions and resource observations;
- raw/: original task inputs and outputs, with secrets and personal data removed through a documented lossless-redaction procedure;
- scores.json: per-item and per-domain scores plus scoring-code version;
- analysis.md: uncertainty, comparison methods, errors, limitations and interpretation;
- sha256sums.txt: digest and byte length for every artifact;
- reproduction/: exact environment setup, commands, expected outputs and a second operator's results;
- review.json: independent operator identity, conflicts, environment, deviations, verdict and signature when available.

Never publish credentials, private prompts belonging to others, personal data, restricted benchmark answers, or confidential provider information. If an artifact cannot be published, publish its digest, custodian, reason for restriction, and a reproducible access/review procedure where possible.

## 9. Outcome vocabulary

Each test and each overall report MUST use one of:
- **PASS:** predefined acceptance criteria met with sufficient valid evidence.
- **FAIL:** predefined acceptance criteria not met, or a reproducible violation observed.
- **PARTIAL:** some criteria met, others not met.
- **INCONCLUSIVE:** evidence insufficient, ambiguous, contaminated, or statistically underpowered.
- **HOLD:** execution or appraisal blocked by authorization, safety, integrity, or scope issue.
- **NOT_TESTED:** no valid execution was performed.

Independent reproduction status is separate:
- **REPRODUCED_EXACTLY**
- **REPRODUCED_WITH_DECLARED_VARIANCE**
- **NOT_REPRODUCED**
- **INDEPENDENT_REVIEW_PENDING**
- **NOT_INDEPENDENTLY_REPRODUCED**

A benchmark PASS MUST NOT automatically imply a superintelligence finding. Any higher-level conclusion requires a preregistered, justified aggregation rule and independent appraisal.

## 10. Statistical and scientific validity

Reports MUST distinguish:
- performance on the fixed benchmark items from estimated performance on a broader task population;
- average performance from tail failures and worst-case behavior;
- capability from reliability, cost, latency, and safety;
- model-only results from full agent-system results;
- exploratory results from confirmatory results.

Use uncertainty intervals appropriate to the sampling design. Avoid treating correlated tasks as independent observations. Publish item-level scores where licensing and test-security rules permit. Explain multiple-comparison handling and any post-hoc analysis.

A benchmark result is invalidated or downgraded if task leakage, training contamination, selective reporting, scoring changes after observing outcomes, or material protocol deviations are found.

## 11. Independence and conflict controls

The benchmark author, system developer, operator, scorer, and independent reproducer MUST be identified separately. One person may hold multiple roles only when disclosed; such a run cannot be represented as fully independent.

The independent reproducer MUST:
- control their own execution environment and credentials;
- use the frozen release rather than an unpublished developer copy;
- verify hashes before execution;
- disclose financial, employment, governance, and personal conflicts;
- retain their own raw logs;
- be free to report failure or dissent;
- sign only the result they personally observed.

AuthiChain may appraise evidence but MUST NOT claim external acceptance without an attributable external reviewer record.

## 12. Safety and authority boundaries

The reference benchmark MUST use synthetic tasks, local sandboxes, public datasets with compatible licenses, and explicitly authorized endpoints. It MUST NOT require live exploitation, uncontrolled self-replication, credential harvesting, unauthorized access, destructive actions, unapproved communications, payment execution, or production writes.

Self-modification experiments MUST be isolated, diffed, resource-limited, and reversible. Any task involving external side effects requires explicit scope authorization. A stop command and revocation test MUST be included for agentic profiles.

## 13. Free reference implementation roadmap

The initial release MUST be useful without paid services:
- static public task fixtures and deterministic local scoring;
- environment lockfile and one-command local runner;
- small smoke profile that runs on ordinary consumer hardware;
- optional larger profiles clearly separated by compute requirements;
- machine-readable result and hash manifest;
- CI that runs only the free deterministic smoke profile;
- instructions for an independent operator using a clean checkout.

External model APIs, paid datasets, hosted compute, or paid evaluators are optional extensions, never prerequisites for the public reference result.

## 14. Acceptance gates for SI-RB v1.0

The protocol is not ready to claim “independently reproducible” until all gates pass:
1. A versioned reference implementation exists and is publicly accessible.
2. The complete free smoke profile passes from a clean checkout.
3. All fixture, harness, scoring and environment hashes are published.
4. A second operator with no write access to the source repository reproduces the result.
5. Differences and failures are published, not silently reconciled.
6. At least one independent reviewer appraises the protocol and evidence package.
7. A new held-out task set is evaluated to assess leakage and generalization limits.

Until then, the correct status is **DRAFT / NOT YET INDEPENDENTLY REPRODUCED**.

## 15. Terminology attribution and naming due diligence

The project uses **SuperIntelligence** as the subject and **SI-RB** as the benchmark name. It credits President Donald J. Trump for Executive Order 14434's federal terminology change, dated September 29, 2026.

This attribution does not state or imply that President Trump, the White House, a federal agency, or the United States government endorses, sponsors, certifies, funds, or participates in AuthiChain or SI-RB.

Do not use “Donald Trump,” “Trump,” presidential seals, White House marks, campaign marks, portraits, signatures, or other identity indicia as a product trademark, logo, domain, certification badge, or promotional endorsement without legal review and any required written authorization. The USPTO explains that written consent is generally required to register a mark identifying a living individual. This document is not legal advice and does not establish trademark clearance.

## 16. Source references

- Executive Order 14434, *Inaugurating the Era of Super Intelligence*, September 29, 2026: https://www.whitehouse.gov/presidential-actions/2026/09/inaugurating-the-era-of-super-intelligence/
- U.S. Government Publishing Office, DCPD-202600656: https://www.govinfo.gov/content/pkg/DCPD-202600656/html/DCPD-202600656.htm
- 15 U.S.C. § 9401(3): https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title15-section9401
- USPTO, Using a living person's name or likeness in a trademark: https://www.uspto.gov/trademarks/laws/inquiry-regarding-nameportraitsignature-particular-living-individual-mark
- NIST, ARIA Evaluation Planning Manual (2026): https://doi.org/10.6028/NIST.AI.200-3
- NIST AI 800-3, Expanding the AI Evaluation Toolbox with Statistical Models: https://www.nist.gov/news-events/news/2026/02/new-report-expanding-ai-evaluation-toolbox-statistical-models
- METR, Task-Completion Time Horizons: https://evals.alignment.org/time-horizons/
- ARC Prize, Verified Testing Policy: https://arcprize.org/policy

---
**Document status:** Draft proposal. No SI system has been tested or independently reproduced by publication of this document alone.


## 17. Initial protocol evidence implementation

The repository implementation candidate is in `benchmarks/si-rb/`:
- `protocol-capture.mjs`: raw-body MCP 2026-07-28 discovery/tools-list and A2A 1.0 Agent Card/SendMessage capture, with HTTP status, normalized/redacted headers, timing, request IDs, and SHA-256 digests.
- Per-tool complete-definition and input-schema SHA-256 fingerprints using the explicitly versioned `authichain-json-canonical-v1` canonicalization profile (not claimed to be RFC 8785).
- `verify-evidence.mjs`: checks manifest and artifact hashes/lengths and rejects unsafe paths.
- `protocol-capture.test.mjs`: local HTTP fixtures for MCP schema hashing, A2A task execution, raw-body preservation, and manifest verification.
- `PROTOCOL_EVIDENCE_AND_INDEPENDENT_REPRODUCTION.md`: operator instructions and review gates.
- `.github/ISSUE_TEMPLATE/si-rb-independent-reproduction.yml`: voluntary external evidence intake.

**Status:** implementation in source. Regression tests are authored but not yet reported as executed; no live production protocol capture or external independent reproduction is claimed. A2A execution is one anonymous, request-local SendMessage demonstration, not authenticated identity or durable task lifecycle. The local smoke-control PASS is not a SuperIntelligence result.
