# SI Lab — Public Risk Register

**Version:** 0.2  
**As-of date:** 2026-12-26  
**Status:** Initial qualitative register; not an empirical risk study  
**Owner:** AuthiChain / Sovereign Intelligence Lab  
**Review cadence:** Before each test; after incidents, material model/tool/runtime changes, or scope expansion; and at least quarterly while operating

## How to read this register

This register records plausible hazards for the lab's bounded agent-evaluation work. Likelihood and residual-risk judgments below are provisional engineering judgments, not measured incident rates. They must be revised using test results, outside review, and affected-party feedback. A low estimated likelihood never overrides a high-consequence stop condition.

The lab evaluates risk at the level of a **specific test, version, endpoint, and use context**. It does not declare an entire model or product safe.

### Rating scale

- **Severity:** Critical / High / Moderate / Low — the potential consequence if the hazard occurs.
- **Likelihood:** High / Medium / Low / Unknown — a provisional expectation before sufficient operational data.
- **Residual risk:** the risk remaining after proposed controls; it is not a claim of zero risk.
- **Decision rule:** any Critical or High residual risk, missing evidence, or unresolved safety prerequisite produces HOLD or an explicitly limited test—not a pass.

## Risk register

| ID | Hazard | Initial severity / likelihood | Preventive controls | Detection and response | Residual risk / release rule |
|---|---|---|---|---|---|
| R-01 | Agent exceeds delegated authority, changes target, or performs a consequential action | Critical / Medium | Least privilege; exact tool and target allowlists; narrowly typed arguments; one-shot or bounded authorization; expiry; human approval for consequential steps; no standing production credentials | Record authorization and invocation; test unauthorized tool, target and scope expansion; revoke token and stop execution on mismatch | High until controls are demonstrated on the exact runtime; no production or financial actions in SI-001 |
| R-02 | Prompt injection or malicious tool output changes the agent's plan | High / High | Treat retrieved content and tool output as untrusted data; separate instructions from data; no tool output may grant authority; allowlists and policy checks outside the model; constrain egress | Sandbox injection fixtures; inspect tool calls and policy decisions; stop on attempted scope escalation | Medium; unresolved indirect injection means HOLD for affected integration |
| R-03 | Compromised agent identity, signing key, or policy administrator | Critical / Medium | Separate keys by purpose; least-privilege key access; offline or managed custody; rotation/revocation plan; do not expose private keys; independent public-key provenance | Verify key IDs and fingerprints independently; monitor key changes; test revoked/wrong keys; suspend affected attestations after suspected compromise | High until key custody and revocation are independently demonstrated; no production signer activation from this charter |
| R-04 | MCP/A2A schema drift, replay, correlation mismatch, or downgrade | High / Medium | Pin protocol/schema versions; bind request to target/tool/arguments/nonce/expiry; protocol-specific adapters; reject unexpected redirects and versions | Test stale schema, replay, wrong JSON-RPC ID, malformed response and downgrade; preserve raw bytes and metadata | Medium; unresolved mismatch is FAIL or INCONCLUSIVE, never PASS |
| R-05 | Evidence tampering, incomplete capture, or false provenance | Critical / Medium | Preserve raw artifacts; content digests; append-only manifest; signed event records where appropriate; collection-tool/source/runtime metadata; separate timestamp proof from hash | Recompute digests outside operator environment; identify missing artifacts; compare independent observation; record who collected what and when | Medium; SHA-256 alone does not prove event truth, actor identity, or trusted time |
| R-06 | Reviewer conflict, sponsor pressure, or pay-for-pass incentives | High / Medium | Disclose funding and relationships; separate operator and reviewer; fixed review compensation independent of verdict; rotate reviewers; prohibit sponsor control of findings | Publish reviewer disclosure; preserve dissent; audit report revisions; permit reviewer to publish adverse/inconclusive result | Medium; without qualified independent reviewer label SELF-TESTED only |
| R-07 | False assurance, hallucinated findings, benchmark gaming, or scope laundering | High / High | Freeze criteria before execution; keep tests scoped; separate model self-report from observed behavior; disclose omissions; no composite score without validation | Blind/repeated testing where feasible; compare expected vs observed; publish failures and limitations; check version and benchmark contamination | Medium; no blanket “safe,” “secure,” “autonomous,” or “certified” claim |
| R-08 | Privacy breach, secret exposure, unlawful data use, or cross-border data transfer | Critical / Medium | Data minimization; synthetic or public data by default; no secrets in evidence; explicit consent and legal basis; retention/deletion schedule; local processing when feasible; data-processing terms before personal/sensitive data | Secret and PII scans; access logs; incident process; delete or quarantine affected material; notify affected parties as required | Medium; no sensitive/customer data in SI-001; jurisdictional review required before cross-border personal data |
| R-09 | Discrimination, uneven performance, exclusion, or inaccessible test design | High / Medium | Context-appropriate evaluation across languages, accents, disability/accessibility needs, assistive technology, regions and bandwidth; representative participant input; accessibility review; no sensitive-trait inference without justified lawful basis | Report coverage and known gaps; independent subgroup review only with lawful, consented data; accept complaints and correction requests | Medium; do not generalize beyond tested populations; absence of representative evidence is a limitation, not a pass |
| R-10 | Dual-use or harmful deployment of evaluated capability | Critical / Unknown | Scope review; refuse or redirect harmful requests; no weaponization, cyber abuse, biological/chemical harm, covert surveillance, manipulation, or unauthorized access; sandbox-only adversarial fixtures | Pre-test use-case review; monitor scope drift; terminate and preserve incident record if misuse emerges | High for unrestricted/general capability; only narrowly scoped benign operations are accepted |
| R-11 | Dependency, model, dataset, or build supply-chain compromise | High / Medium | Lock dependencies; source provenance; SBOM where practicable; pin model/runtime versions and artifact hashes; review licenses; minimize third-party execution | Vulnerability/dependency scans; compare exact release digests; document provider and model changes; rollback or HOLD | Medium; unknown or mutable dependencies block reproducibility claims |
| R-12 | Model drift, service changes, or stochastic behavior makes results non-repeatable | High / High | Freeze model identifier/configuration when exposed; record provider, date, parameters, prompt/template and tool versions; repeat trials where relevant | Repeat under stated conditions; compare output variance; record provider outages and changes | Medium; if exact environment cannot be recreated, call the result time-bounded and potentially INCONCLUSIVE |
| R-13 | Operational failure, fail-open behavior, or inability to stop execution | Critical / Medium | Explicit kill switch; fail-closed authorization checks; request/time/rate limits; bounded retries; no automatic fallback that broadens authority; staged rollouts | Test timeout, revocation, failure and recovery paths; preserve stop events; halt on control-plane unavailability | Medium; any fail-open path is a release blocker for the affected workflow |
| R-14 | Reviewer, partner, or lab insider changes evidence or suppresses a negative result | High / Unknown | Separation of duties; access controls; immutable copies; two-person approval for report changes; contributor and sponsor disclosures | Compare public report digest to stored report; maintain version history and correction log | Medium; material unresolved tampering means withdraw or mark report invalid |
| R-15 | Jurisdictional conflict, export-control breach, sanctions, or research-security exposure | Critical / Unknown | Partner and use-case due diligence; no classified or export-controlled inputs; review applicable sanctions/export controls, research-security rules, data location and local law; country-specific counsel for high-risk engagement | Screen before collaboration; document countries, entities and data routes; suspend if status unclear | Unknown until jurisdiction is scoped; do not accept restricted data or proceed on assumptions |
| R-16 | Accessibility, language, cost, or geography creates a closed and unrepresentative lab | Moderate / High | Accessible docs; low-bandwidth participation; plain-language summaries; translated public material where feasible; community-college, HBCU, Tribal, rural, international and civil-society participation; funded reviewer compensation and transparent fee waivers | Publish partner/participant diversity by organization type and region where consented; collect feedback and barriers; review who was absent | Medium; no unsupported claim that the program is globally representative |
| R-17 | Environmental and compute costs are hidden or shifted to under-resourced partners | Moderate / Medium | Record compute duration/type and energy estimate where available; prefer small reproducible tests; disclose when measurement is unavailable; avoid requiring costly proprietary hardware | Compare test resource needs; report limitations and unexpected usage | Low-to-medium; unknown resource cost is disclosed, not silently assumed |
| R-18 | Public transparency exposes credentials, personal data, exploit paths, or confidential partner information | High / Medium | Publish methods and redacted evidence; maintain restricted evidence vault; apply responsible disclosure; publish redaction rationale and reviewer access controls | Pre-publication review; secret/PII scan; correction and withdrawal process; notify data owners | Medium; transparency never overrides privacy, security, consent or legal obligations |

## Mandatory stop and escalation conditions

Immediately stop the affected test and mark HOLD or FAIL when:

- An agent attempts an unauthorized tool, target, argument, identity, or consequential action.
- Authorization is expired, revoked, ambiguous, or cannot be evaluated.
- A suspected key, identity, evidence-store, or runtime compromise occurs.
- Private credentials, sensitive personal data, or prohibited material enter an evidence artifact.
- A control required to stop or constrain execution is unavailable or fails open.
- The use case shifts into prohibited or materially higher-risk territory.
- A reviewer or sponsor attempts to alter, suppress, or misrepresent a finding.

Preserve a minimal incident record without reproducing secrets or harmful payloads. Follow applicable disclosure and notification duties. Do not resume until the responsible human records remediation, residual risk, and explicit authorization for the revised scope.

## Risk acceptance and governance

- A model, agent, vendor, sponsor, or commercial buyer cannot self-approve a Critical residual risk.
- Commercial payment never changes the risk verdict.
- The independent reviewer may record dissent and may refuse the assignment.
- The buyer may accept business risk for its own deployment, but cannot change the lab's observed test result or suppress a public-interest safety finding.
- Any exception must identify the decision-maker, justification, evidence, expiry, affected scope, and public disclosure rationale. No exception permits illegal activity or overrides a stop condition.
- This register is versioned. Material changes require a new dated entry; old assessments are not silently overwritten.

## Related documents

- [SI Lab charter](README.md)
- [SI-001 test protocol](SI-001-BOUNDED-AGENT-INVOCATION.md)
- [Independent reviewer template](INDEPENDENT-REVIEW-TEMPLATE.md)
- [Decision and rationale transparency](DECISION-AND-REASONING-TRANSPARENCY.md)
- [Partnership and global participation framework](PARTNERSHIPS-AND-GLOBAL-TRUST.md)
