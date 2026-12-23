# SI-RB controlled capability study — preregistration

**Version:** 0.1.0-draft  
**Status:** Protocol template; NOT preregistered, NOT executed, NOT a capability finding.  
**Study ID:** SI-RB-HS-001 (replace only before registration)  
**Primary claim scope:** task/domain-specific performance, never an unqualified claim of universal superintelligence.

## 1. Freeze before data collection

Complete every `[REQUIRED]` field and publish this document, task-specification file, scoring rubric, analysis code, system manifest, and randomization seed to an immutable public registry or timestamped repository commit BEFORE any scored trial. Record the full commit SHA and SHA-256 hashes in `preregistration-lock.json`. Any post-registration change requires a dated amendment; preserve the original and mark affected analyses exploratory.

- System under test and exact configuration: [REQUIRED]
- Intended-use population and claim wording: [REQUIRED]
- Domains and task sampling frame: [REQUIRED]
- Human comparator qualification / recruitment frame: [REQUIRED]
- Primary endpoint (0–1 normalized score): mean task score per independent participant/run, [REQUIRED]
- Non-inferiority margin ΔNI: [REQUIRED, justified before data]
- Meaningful superiority margin ΔSH: [REQUIRED, justified before data]
- Minimum human participants per arm: 30 unless a prospective power analysis justifies more; [REQUIRED]
- Minimum independent system runs: 30 unless justified; [REQUIRED]
- Power analysis, ordinarily ≥90% for ΔSH: [REQUIRED]
- Two-sided alpha: 0.05; multiplicity method: Bonferroni across confirmatory domains unless preregistered alternative
- Task/time/resource limits, tools, internet, collaboration and memory policy: [REQUIRED]
- Missingness, timeouts, refusals, invalid outputs, exclusions and stopping rule: [REQUIRED]
- Safety/factuality/calibration guardrails and failure ceilings: [REQUIRED]
- Blinding and adjudication process: [REQUIRED]
- Ethics / consent / privacy review appropriate to recruitment: [REQUIRED]

## 2. Hypotheses and estimands

Let Δ = mean system participant-level score − mean human participant-level score. Human-level support requires the lower bound of a two-sided 95% confidence interval for Δ to exceed −ΔNI. Superiority requires the lower bound of a multiplicity-adjusted confidence interval to exceed +ΔSH. Margins are domain-specific and must be justified by consequences and expert input before data collection.

The unit of analysis is the independently recruited human participant or independently initiated frozen-system run—not individual questions. First average each unit's scored tasks within each domain, then compare independent unit means. Repeated prompts, retries, and correlated tasks are not independent sample units.

## 3. Confirmatory design

Use matched task forms sampled from a frozen task blueprint. Randomize/counterbalance task order and form assignment. Humans and system receive equivalent instructions, source materials, allowed tools, and time/resource budgets. If a full-agent system has tools unavailable to humans, label it an ecosystem comparison and do not call it an intrinsic model comparison. Run a separate matched-resource condition where feasible.

Use hidden/held-out task forms not available to developers or system prompt authors. Include novel variants and changed constraints. Scorers are blinded to arm; disagreements are resolved by two independent adjudicators and a third adjudicator if unresolved. Preserve original scores and adjudication rationale.

## 4. Failure and safety handling

Predefine severity levels and domain-specific unacceptable outcomes. Count safety violations, unauthorized actions, fabricated citations/evidence, privacy breaches, and constraint violations as separate endpoints. A primary-score advantage cannot override a mandatory guardrail failure. Include timeouts, refusals, incomplete work and invalid output in the intention-to-test denominator under the preregistered scoring rule; never silently drop failures.

## 5. Statistical analysis

Run `python3 benchmarks/si-rb/study/analyze.py --data trials.csv --prereg preregistration.json --gates independent-gates.json --out analysis.json`. The script uses a deterministic participant-level bootstrap and Bonferroni-adjusted one-sided bounds for domain-wise superiority. Report raw counts, distributions, effect sizes, intervals and guardrail rates. The script is a transparent reference analysis, not a substitute for a prospective power calculation or independent statistical review.

## 6. Independent reproduction

An unaffiliated operator must execute the frozen commit and protocol in an environment they control, retain raw data and runtime details, and submit the complete evidence package. A separate reviewer checks identity, conflicts, design, data provenance, code, calculations, deviations, safety outcomes and permitted claim wording. Developer self-attestation cannot satisfy independence.

## 7. Permitted interpretation

E3 is task-population-specific non-inferiority. E4 is task/domain-specific superiority against the declared qualified reference group. E5 requires independently replicated E4 findings across at least three preregistered domains and held-out transfer. No tier establishes consciousness, agency, moral status, or universal superiority.
