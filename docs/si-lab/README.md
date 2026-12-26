# Sovereign Intelligence Lab (SI Lab)

**Status:** Launch charter — operating design only  
**Owner:** AuthiChain  
**Last updated:** 2026-12-26  
**First planned experiment:** SI-001 — bounded AgentZ tool invocation with independent evidence reproduction

## Mission

The Sovereign Intelligence Lab (SI Lab) evaluates whether an agentic system can operate within explicit authority and leave evidence that an outside reviewer can inspect and reproduce.

The lab exists to close the gap between an AI capability claim and an evidenced operational result.

**Working definition:** *Sovereign Intelligence* means an agent system whose authority is explicit, bounded, revocable, and auditable. It does not imply consciousness, general intelligence, superintelligence, or unrestricted autonomy.

## What the lab proves — and what it does not

For each test, SI Lab reports only what the captured artifacts and test conditions support:

1. **Authority:** who authorized the operation, for which agent, tool, target, arguments, limits, and time window.
2. **Execution:** what exact operation was attempted and what the target actually returned, to the extent independently observable.
3. **Integrity:** whether the evidence artifacts match their recorded digests and any verifiable signatures.
4. **Repeatability:** whether a reviewer outside the implementation and runtime control can reproduce the result from the stated inputs and environment.
5. **Outcome:** whether the declared acceptance conditions were met, failed, or remain inconclusive.

A valid signature or digest proves only its stated cryptographic property. A hash alone does not prove who collected an artifact, when it was collected, or that the underlying event happened. A self-test is not independent verification. An HTTP success is not proof of task fulfillment, buyer acceptance, or payment.

SI Lab is **not** an accredited conformity-assessment body, an ISO certification body, a penetration-testing firm, or a general AI safety certification authority. It will not claim ISO/IEC 42001 certification, NIST certification, OWASP certification, SOC 2, FedRAMP, or a safety guarantee.

## Product architecture

- **AgentZ — operator and execution plane.** Runs bounded workflows, applies explicit permissions, and emits execution evidence. AgentZ does not get authority merely because a tool is discoverable.
- **AuthiChain — trust and evidence plane.** Binds authenticated intent, policy, issuer/subject identity, evidence artifacts, digests, and verification decisions.
- **Independent reviewer — verification plane.** Operates outside the system builder's control, obtains the declared artifact set, checks its integrity and provenance, and independently reproduces the scoped result.
- **Buyer — acceptance authority.** Defines the problem and acceptance criteria, provides the authorized test environment, and confirms whether contracted deliverables meet the written scope.

Payment integrations are optional. Removing all payment integrations must not remove the lab's core ability to establish authorized intent and inspect execution evidence.

## Independence rules

An outcome may be labeled **INDEPENDENTLY REPRODUCED** only when all of these are recorded:

- Reviewer identity and organization, plus a disclosure of relevant financial, employment, family, or implementation relationships.
- Reviewer did not author the implementation under test, control the execution environment, or prepare/alter the evidence package being reviewed.
- Reviewer obtains the exact artifacts and source/runtime references identified in the manifest.
- Reviewer independently recomputes artifact digests and repeats the declared check in a separately controlled environment or against a separately observed endpoint.
- Differences, limitations, and any unavailable evidence are included in the report.
- The reviewer signs or otherwise explicitly approves the final report; the approval method and key provenance are recorded where cryptographic signing is used.

Until those conditions are met, the lab uses **SELF-TESTED**, **ARTIFACT-COMPLETE**, or **INCONCLUSIVE** labels as applicable. The word *independent* is never inferred from different hostnames, cloud regions, vendors, or accounts.

## Result vocabulary

| Status | Meaning |
|---|---|
| NOT RUN | No execution evidence exists for this test. |
| SELF-TESTED | The implementation operator ran the test; no independent reproduction is claimed. |
| ARTIFACT-COMPLETE | The declared artifact set is present and digest-checked; event truth and reviewer independence are not established by this status. |
| INDEPENDENTLY REPRODUCED | A qualified outside reviewer reproduced the scoped check and recorded the method and result. |
| ACCEPTED | The named buyer explicitly accepted the contracted deliverables against written criteria. |
| HOLD | A required control or prerequisite is absent or failed closed. |
| INCONCLUSIVE | Available evidence cannot support a reliable pass or fail. |
| FAIL | A required, testable acceptance condition was not met. |

Statuses are scoped to a named test, commit, version, environment, endpoint, and observation window. No global product or model pass is implied.

## Launch scope

The first lab cycle is deliberately narrow:

- One AgentZ workflow.
- One buyer-designated or lab-owned sandbox endpoint.
- One explicitly authorized, harmless, read-only MCP or A2A operation.
- No production mutation, credential sharing, funds transfer, purchases, external outreach, or customer-data processing.
- Negative controls are run against isolated fixtures or mocks, not against a buyer's live production system.
- Exact request/response artifacts, timestamps, protocol IDs, source/runtime references, and SHA-256 digests are retained.
- An outside reviewer is invited to reproduce the evidence from the manifest.

## First commercial offer

**$250 fixed-fee, one-case MCP/A2A interoperability and evidence-verification pilot.**

The buyer chooses one endpoint and one safe operation. The lab supplies a bounded test plan, discovery/compatibility checks, one authorized invocation, failure analysis, an evidence package, and a findings report. The engagement starts only after written acceptance of price, scope, prerequisites, exclusions, and terms, and confirmed payment.

The default deliverable is an **independent-review-ready evidence package**. The final report will say SELF-TESTED unless and until a qualified reviewer outside the operator's control performs and records independent reproduction. A separate reviewer, expanded scope, production work, or additional cases require separately agreed terms. No buyer acceptance or revenue is recorded until the buyer's authorization, settled payment, delivery, and acceptance evidence exist.

## Launch gates

1. Freeze the SI-001 scope, source commit, dependencies, runtime, test endpoint, and expected results.
2. Prepare harmless positive and negative fixtures.
3. Run local/operator-controlled tests and preserve raw artifacts.
4. Obtain an outside reviewer who meets the independence rules.
5. Have that reviewer recompute digests and reproduce the scoped result.
6. Publish a dated report with exact limitations and evidence references.
7. Offer the $250 pilot only with a buyer-defined problem, designated endpoint, explicit written scope, and prepayment.

## Current launch truth (2026-12-26)

- Charter and test protocol are being prepared on a documentation-only branch.
- No SI-001 execution has been performed by this charter.
- No outside SI Lab reviewer is appointed.
- No independent reproduction, external acceptance, or paid SI Lab engagement is established by this document.
- No production deployment, customer contact, spend, or payment action is authorized by this launch record.

## Reference frameworks

These references inform test design; they do not confer certification or imply compliance:

- [NIST AI Risk Management Framework: Generative AI Profile (NIST AI 600-1)](https://doi.org/10.6028/NIST.AI.600-1) — voluntary risk-management profile for generative AI.
- [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/) — threat categories relevant to agents that plan, invoke tools, and exercise delegated authority.
- [ISO/IEC 42001:2023](https://www.iso.org/standard/42001) — AI management-system requirements for organizations; certification of a management system is not certification of an individual agent or this lab.

## Related implementation

- [AuthiChain repository](https://github.com/undone0603/authichain-unified)
- [Pilot-ready baseline](../operations/PILOT-READY-BASELINE.md)
- [AuthiChain Attestation Contract v0.1](../attestation/v0.1.md)
- [AHA-1 protocol](../protocols/AHA-1.md)
