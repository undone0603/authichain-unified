# SI Lab — Initial Public Decision Log

**Version:** 0.1  
**Created:** 2026-12-26  
**Status:** Active decisions; revisit when triggers occur  
**Purpose:** Publish accountable decision rationales, alternatives, evidence and uncertainty. This log is not hidden chain-of-thought or a transcript of private model deliberation.

## D-001 — Start with one bounded, read-only agent operation

- **Question:** What should the first public lab experiment attempt?
- **Decision owner:** AuthiChain Lab steward; external reviewer not yet appointed.
- **Decision:** SI-001 will test one explicitly authorized, harmless, read-only MCP or A2A operation in a sandbox or otherwise authorized non-production environment.
- **Alternatives considered:** (a) unrestricted multi-agent autonomy; (b) broad benchmark or red-team suite; (c) production workflow; (d) narrow single-operation test.
- **Rationale:** A narrow operation makes it possible to freeze the target, tool, schema, arguments, expected result, and authorization policy before execution. It limits potential harm, clarifies which evidence is needed, and makes independent reproduction more tractable. Broader benchmarks and production tests may be valuable later but require a stronger risk assessment, institutional capacity, and external review.
- **Evidence / references:** [SI-001 protocol](SI-001-BOUNDED-AGENT-INVOCATION.md); [risk register R-01 to R-13](RISK-REGISTER.md); [NIST agent standards initiative](https://www.nist.gov/caisi/ai-agent-standards-initiative).
- **Risk impact:** R-01, R-02, R-04, R-08, R-10, R-13.
- **Uncertainty:** No SI-001 execution or external reproduction exists yet.
- **Reopen when:** A qualified reviewer, documented controls, and a new test-specific authorization support a broader scope.

## D-002 — Separate operator self-test from independent reproduction

- **Question:** Who may declare an outcome independently reproduced?
- **Decision owner:** AuthiChain Lab steward; external governance review pending.
- **Decision:** The operator may declare SELF-TESTED. INDEPENDENTLY REPRODUCED is reserved for a reviewer outside the implementation and runtime control who discloses conflicts, obtains the evidence independently, recomputes digests, repeats the scoped check, and records their own findings.
- **Alternatives considered:** Treat a passing internal test as independent; treat a second tool or cloud provider as independent; require a separate reviewer and separate evidence path.
- **Rationale:** Different software, hostnames, cloud regions, or accounts do not prove organizational or operational independence. Separating collection and reproduction reduces self-attestation risk and gives the buyer a basis to challenge the conclusion.
- **Evidence / references:** [Independent reviewer template](INDEPENDENT-REVIEW-TEMPLATE.md); [risk register R-05 and R-06](RISK-REGISTER.md); [NIST AI Consortium's measurement and evaluation work](https://www.nist.gov/super-intelligence/nist-ai-consortium).
- **Risk impact:** R-05, R-06, R-07, R-14.
- **Uncertainty:** The Lab has not recruited or qualified an independent reviewer.
- **Reopen when:** The external review model, funding, or conflict disclosures change.

## D-003 — Publish decision rationales and traces, not private hidden chain-of-thought

- **Question:** What does transparent reasoning mean for the Lab?
- **Decision owner:** AuthiChain Lab steward.
- **Decision:** Publish concise human-readable records of decisions, evidence, assumptions, alternatives, risk impact, uncertainty, dissent, and accountable approvals. Preserve operational traces and provenance. Do not request or publish private model scratchpads, hidden chain-of-thought, system prompts, secrets, or personal data as a condition of trust.
- **Alternatives considered:** Publish raw internal reasoning traces; publish only final scores; publish an evidence-linked decision record plus actual tool traces and safe explanations.
- **Rationale:** A narrative from a model is not proof of what happened or a verified account of its internal cognition. Raw private reasoning can expose confidential data, internal instructions, and attack surfaces. Observable authorization, tool invocation, response bytes, provenance, and independent reproduction are more suitable evidence. Public rationale records make human responsibility and uncertainty inspectable without implying access to private cognition.
- **Evidence / references:** [Decision and reasoning transparency policy](DECISION-AND-REASONING-TRANSPARENCY.md); NIST's voluntary, multi-stakeholder risk-management framework and current draft update; UNESCO's transparency, human oversight, privacy, and accountability principles.
- **Risk impact:** R-05, R-07, R-08, R-18.
- **Uncertainty:** The right level of public detail varies by system and risk; each report must justify redactions.
- **Reopen when:** Applicable privacy/security law, research ethics, or a reviewer identifies a material shortcoming.

## D-004 — Keep payments optional and separate from trust evidence

- **Question:** Should payment status be a prerequisite or proof of agent trustworthiness?
- **Decision owner:** AuthiChain product steward.
- **Decision:** No. The Lab must retain its value when payment integrations are removed. Payment is a commercial mechanism for engagement; it does not prove authorization, execution, delivery, safety, or buyer acceptance.
- **Alternatives considered:** Use payment settlement as the success signal; make x402 the core runtime dependency; preserve authorization and evidence as the core with optional commercial adapters.
- **Rationale:** A payment can settle without the agent doing the right work, and useful verification must function for unpaid research, public-interest testing, and buyer-owned environments. Keeping payments optional prevents a financial adapter from becoming an authority or evidence root.
- **Evidence / references:** AuthiChain's existing architecture principle and [one-case pilot offer](../commercial/SI_LAB_ONE_CASE_PILOT.md).
- **Risk impact:** R-01, R-05, R-07, R-14.
- **Uncertainty:** Commercial settlement and buyer acceptance remain separate operational evidence requirements.
- **Reopen when:** A specific customer workflow requires payment as one bounded business event; the trust and authorization architecture remains payment-independent.

## D-005 — Build a non-exclusive U.S. and global research network

- **Question:** Which institutions and communities should inform evaluation?
- **Decision owner:** AuthiChain Lab steward; partnership advisory structure not yet formed.
- **Decision:** Invite U.S. and international universities, community colleges, HBCUs, Tribal institutions, public and regional universities, independent labs, open-source maintainers, civil-society groups, accessibility and language researchers, workers, and affected users. Use formal public pathways such as NIST's AI Consortium and NSF PESOSE only after eligibility and agreement review.
- **Alternatives considered:** Limit participation to large commercial AI developers; rely on one university; build a non-exclusive, multi-stakeholder network.
- **Rationale:** Evaluation quality depends on technical diversity, use-context knowledge, and affected-party perspectives. Concentration among large labs or elite institutions can leave low-resource conditions, regional languages, disability access, and worker/user impacts under-tested. A broader network improves error discovery and legitimacy. It also prevents a single sponsor or vendor from controlling the agenda.
- **Evidence / references:** [Partnership and global trust framework](PARTNERSHIPS-AND-GLOBAL-TRUST.md); NSF PESOSE and its agent-ecosystem letter; NIST AI Consortium; OECD/GPAI; UNESCO Recommendation on the Ethics of AI.
- **Risk impact:** R-06, R-09, R-15, R-16, R-17.
- **Uncertainty:** No partnership, application, funding, external advisor, or reviewer is currently established.
- **Reopen when:** New eligibility, funding, legal, or community input changes the available partnership design.

## D-006 — No unearned certification, affiliation, or global-safety claims

- **Question:** How should the Lab describe standards alignment and institutional relationships?
- **Decision owner:** AuthiChain Lab steward.
- **Decision:** Clearly separate framework mapping, participation, membership, independent reproduction, buyer acceptance, accreditation, and certification. Use only the relationship status supported by an executed agreement or other evidence.
- **Alternatives considered:** Market the Lab as NIST/NSF/ISO-aligned or certified; describe standards as references and publish exact evidence and relationship status.
- **Rationale:** Framework references do not grant membership or product endorsement. Certification requires a competent external scheme and verifiable scope. Overstating relationships damages trust and creates legal/reputational exposure.
- **Evidence / references:** NIST AI Consortium FAQ and public-messaging restrictions; NSF PESOSE eligibility and agreement rules; ISO/IEC 42001's scope as an organizational AI management-system standard.
- **Risk impact:** R-06, R-07, R-15, R-18.
- **Uncertainty:** No formal certification or public-sector relationship exists.
- **Reopen when:** A formal agreement, certification, or accreditation has actually been granted and its public claim wording is verified.

## D-007 — Resolve the “SI” naming collision in public communication

- **Question:** How should “Sovereign Intelligence” be distinguished from current U.S. government terminology?
- **Decision owner:** AuthiChain Lab steward.
- **Decision:** Use “AuthiChain Sovereign Intelligence Lab” in full in public materials. Explain that NIST's current “SI” terminology denotes “super intelligence,” which is a separate use. Do not imply NIST affiliation or use government terminology as borrowed endorsement.
- **Alternatives considered:** Use the abbreviation SI Lab without context; retain the project name but spell it out and disclose the distinction; rename the project.
- **Rationale:** NIST's December 2026 materials use “SI” as an abbreviation for super intelligence and refer to the SI RMF and SI Agent Standards Initiative. The same initials could create confusion about the Lab's scope or affiliation. The full name and explicit clarification preserve the user's chosen concept while reducing ambiguity.
- **Evidence / references:** [NIST SI RMF 2.0 announcement, Dec. 9, 2026](https://www.nist.gov/news-events/news/2026/12/nist-drafts-updated-super-intelligence-risk-management-framework-seeks); [NIST SI Agent Standards Initiative](https://www.nist.gov/caisi/ai-agent-standards-initiative).
- **Risk impact:** R-07, R-18.
- **Uncertainty:** Public audience comprehension should be checked as the name is used.
- **Reopen when:** Audience testing or legal/brand review indicates a meaningful naming conflict remains.

## Change log

| Date | Change | Reason |
|---|---|---|
| 2026-12-26 | Initial decisions D-001 through D-007 recorded | Establish launch scope, independence, transparent rationale, global inclusion, payment independence, truthful claims, and acronym clarity |
