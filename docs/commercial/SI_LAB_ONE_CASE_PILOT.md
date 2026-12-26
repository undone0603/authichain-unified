# SI Lab — One-Case Agent Authority and Evidence Pilot

**Commercial status:** Offer specification; not a signed order  
**Price:** US$250 fixed fee  
**Billing:** Prepaid; work begins only after written scope acceptance and settled payment  
**Delivery status:** Not yet contracted or performed

## The problem

An agent demonstration can show that a model responded or that a tool returned success. That does not, by itself, show:

- which principal authorized the operation;
- which exact tool, endpoint, and arguments were permitted;
- whether the operation stayed inside that boundary;
- what exact request and response were observed;
- whether the artifacts remain intact;
- whether another reviewer can reproduce the result.

SI Lab converts one agent workflow into a bounded, evidence-backed test.

## The offer

For **US$250**, SI Lab evaluates one buyer-designated MCP or A2A endpoint and one harmless, read-only operation.

### Included

1. **Scope and authority record** — one written test plan identifying the buyer's endpoint, test environment, authorized operation, allowed arguments, exclusions, and expected result.
2. **Protocol discovery** — capture and inspect one MCP tools/list response or A2A Agent Card, plus relevant schema/version information.
3. **One bounded invocation** — one authorized read-only call using the declared MCP or A2A client path.
4. **Compatibility and failure analysis** — document discovery, schema, transport, correlation/JSON-RPC ID, response, and relevant failure behavior.
5. **Evidence bundle** — available raw request/response bytes, redacted transport metadata, timestamps, source/runtime references, artifact sizes, SHA-256 digests, and a machine-readable digest manifest.
6. **Findings report** — scoped PASS, FAIL, HOLD, or INCONCLUSIVE findings, unresolved risks, reproduction instructions, and explicit limitations.

The evidence bundle is prepared so that a reviewer outside the implementation and runtime control can inspect and reproduce the declared test. The default lab report is labeled **SELF-TESTED** until independent reproduction has actually been performed and recorded.

### Independence option

The buyer may appoint an independent reviewer or request a separately scoped reviewer engagement. The reviewer's identity, relationships, method, environment, reproduced artifacts, and signed or explicit approval are recorded. No report is labeled **INDEPENDENTLY REPRODUCED** merely because a second tool, provider, hostname, or cloud region was used.

Independent reviewer fees, additional test cases, and any expanded review are not included in the US$250 base pilot unless expressly included in a separately accepted written scope.

## Buyer prerequisites

The buyer provides:

- one named technical owner authorized to approve the test;
- one sandbox or otherwise explicitly authorized endpoint;
- one permitted MCP tool or A2A method and a harmless test case;
- non-production credentials, if required, provisioned without disclosing secrets to the lab;
- written permission for the exact invocation and evidence retention/publication boundaries;
- written acceptance of price, deliverables, exclusions, and terms.

No test begins until the scope is agreed and payment is settled.

## Exclusions

The base pilot does not include:

- production writes, purchases, transfers, financial transactions, or external communications;
- penetration testing, exploit development, vulnerability certification, or broad security audits;
- model training, fine-tuning, benchmark rankings, or claims about consciousness/general intelligence;
- deployment changes, code modifications to the buyer's production system, or credential custody;
- processing of personal, sensitive, regulated, or confidential customer data;
- ISO/IEC 42001 certification, NIST certification, OWASP certification, SOC 2, FedRAMP, legal opinions, or a guarantee of safe operation;
- buyer acceptance, payment settlement, or proof of business outcomes.

A payment success or protocol response does not prove delivery or buyer acceptance.

## Completion and acceptance

The pilot is complete when the agreed test is performed to the extent permitted by the prerequisites and the evidence bundle plus findings report are delivered. Missing prerequisites or unavailable external services are reported as HOLD or INCONCLUSIVE; they are not converted into a pass.

The buyer's acceptance must be explicit and tied to the written deliverables. SI Lab records the engagement as revenue only after all of the following exist:

1. attributable buyer identity and written authorization;
2. written acceptance of the exact price, scope, deliverables, exclusions, and terms;
3. settled payment reconciled to the buyer;
4. delivery evidence;
5. explicit buyer acceptance or the contractually agreed acceptance evidence.

An outreach message, quote, verbal interest, test response, or unpaid invoice is not revenue.

## Qualification rule

Before proposing work, establish that the buyer has a concrete agent-interoperability, authorization, auditability, or evidence-reproduction problem worth solving. Then confirm that the contact can approve the $250 evaluation or can introduce the budget owner. Do not send repeated follow-ups into silence.

## Buyer-facing positioning

**Don't just show that your agent can call a tool. Show what it was authorized to do, what it actually returned, and whether another reviewer can verify the evidence.**

SI Lab is a proof-first evaluation service for teams building or deploying MCP and A2A agent workflows. One endpoint. One safe operation. One inspectable evidence package.

## Status

This file defines the offer only. No buyer has accepted this scope, no payment is recorded, no test has been delivered, and no independent reviewer is currently appointed.


## Safety and public-interest commitments

- Every pilot is scoped to a sandbox or otherwise explicitly authorized endpoint and one harmless, read-only operation.
- Authorization, target, tool, arguments, expiry, operation count, and human stop conditions are frozen before execution. Agent-generated text cannot grant itself new authority.
- Remote tool responses and retrieved content are treated as untrusted data. The pilot does not follow unapproved redirects or execute instructions/code returned by a tool.
- No production mutations, purchases, transfers, outbound communications, regulated records, sensitive personal data, or customer secrets are accepted in this base scope.
- The buyer and Lab agree on data location, retention, redaction, and publication before any evidence is captured. Cross-border data transfer is out of scope for the base pilot.
- Risk controls, limitations, failed negative tests, unavailable evidence, and unresolved issues are included in the report. A material stop condition yields HOLD or FAIL, not an adjusted pass.
- Reports distinguish actual request/response artifacts from human interpretation and any model-generated explanation. Raw private chain-of-thought, hidden system prompts, credentials, or personal data are not requested as proof.
- The Lab welcomes qualified reviewers and research partners across U.S. and international universities, community colleges, HBCUs, Tribal institutions, independent research labs, civil-society groups, and open-source communities. Participation, endorsements, and affiliations are never implied without documented agreement and permission.

## Framework and affiliation statement

This pilot may map relevant controls to public references such as NIST's risk-management publications, NIST agent-standardization materials, NSF open-source ecosystem priorities, OECD/GPAI principles, UNESCO's Recommendation on the Ethics of AI, and ISO/IEC 42001. Such mapping is an internal method reference only. It is not NIST or NSF approval, a grant, a consortium membership, ISO certification, accreditation, or endorsement by any institution. The current NIST SI RMF 2.0 draft uses “SI” to mean “super intelligence”; AuthiChain's use of “Sovereign Intelligence” is a separate project name.

## Transparency and explanation

The findings report records the test question, responsible decision owner, predeclared criteria, evidence and provenance, assumptions, alternatives, concise rationale, risk impact, conflicts, dissent, and limitations. Operational traces and artifacts take precedence over a model's narrative about what it did. Any model explanation is labeled non-authoritative; the Lab does not promise access to private hidden chain-of-thought or treat it as a verified explanation of internal cognition.

The Lab aims to publish non-confidential methods and results, including negative and inconclusive results. Any redaction must have a stated privacy, safety, legal, or contractual reason. A sponsor cannot require the Lab to convert a failure into a pass or suppress a material safety finding.
