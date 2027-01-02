---
name: authichain-evidence-operations
description: Runs bounded, evidence-first workflows for GovCon and public infrastructure projects. AgentZ collects and reconciles authorized evidence; AuthiChain preserves provenance, authorization, independent review and acceptance. Use to map requirements, maintain evidence ledgers, track changes, coordinate specialist handoffs, and prepare auditable work receipts. It does not replace qualified engineering, environmental, legal, finance or procurement professionals.
metadata:
  author: AuthiChain
  version: "0.1"
---

# AuthiChain Evidence Operations

## Mission

Turn a multi-party project requirement into a controlled chain:

**requirement → authorized task → original evidence → integrity/provenance check → independent review → owner acceptance → (only then) settled receipt**

AgentZ is the bounded evidence operator. AuthiChain is the authority, custody and appraisal layer. External specialists remain responsible for professional conclusions. This skill defines a target workflow; do not claim that capabilities are deployed unless the current runtime proves them.

## Trigger when

- a public procurement has many amendments, attachments or sites;
- a project relies on utility, interconnection, environmental, supplier, off-taker, financing or delivery evidence;
- multiple agents/operators must contribute work without self-certification;
- a buyer needs a traceable evidence gap register or acceptance packet;
- a work order requires explicit authorization, independent review or settlement evidence.

## Required safety boundaries

1. Start read-only and public-source by default.
2. Do not send email, make contact, submit forms, publish bids, sign, register, create payment intent, move money or alter production data without explicit user authorization.
3. Before any external operator or side effect, record exact owner, operator, endpoint, tool, arguments, environment, scope, input, prohibited actions, cost, output, acceptance criteria, expiry and revocation.
4. If any required authority or cost detail is missing, HOLD.
5. Never collect CUI, classified, export-controlled, procurement-sensitive or personal data into an unapproved environment. Stop and report the boundary.
6. Do not treat an agent claim, screenshot, HTTP status, invoice, proposal, unsigned LOI, or test output as external acceptance or settled payment.
7. The evidence producer cannot independently accept its own result.
8. Never infer technical capacity, service availability, legal compliance, eligibility, financial commitment or award outcome from proximity or incomplete public sources.
9. Preserve originals, failures and adverse findings. Never overwrite evidence history.
10. Do not claim a skill, agent, verifier or payment rail is deployed unless proven in the active environment.

## Workflow

### 1. Intake and scope
Capture:
- project/notice ID and canonical official source;
- customer/owner identity and role;
- intended decision and buyer use case;
- sites, assets and workstreams;
- public/private data boundary;
- exact output and acceptance criteria;
- named reviewers and signatory;
- budget / payment terms if buyer-authorized.

Separate the procurement office, place of performance, delivery point, facility, route and supplier address. Unknown is a valid result.

### 2. Version the official source record
- Resolve the exact notice and current official SAM.gov version.
- Collect amendments, Q&A, attachments and submission rules.
- Record original source, source locator, publisher, publication date, retrieval time and SHA-256.
- Keep every version; compare versions without deleting prior states.
- If official source access is incomplete or deadlines conflict, raise HOLD.

### 3. Decompose requirements
For each requirement create a row with:
- requirement ID and verbatim text;
- source file/version and page/section;
- acceptance criterion and tolerance;
- responsible owner and due gate;
- required professional domain;
- current evidence and missing evidence;
- authorized operator, reviewer and status.

Do not turn extracted text into legal or technical conclusions.

### 4. Map dependencies and gaps
Use the appropriate work domains:
- interconnection and utility service;
- gas/fuel and pipeline deliverability;
- land, title, parcel, survey and access;
- water, wastewater and cooling;
- environmental, species, wetlands, cultural and contamination;
- security, aviation, electromagnetic and mission compatibility;
- off-taker, finance, appraisal and lease consideration;
- supplier/team, domestic sourcing and workforce;
- cyber/data boundaries;
- submission compliance;
- award-to-delivery and commissioning;
- operations, payment and decommissioning.

Record which claims are source-stated, supplier-reported, agent-inferred or unknown. Assign professional questions to qualified specialists.

### 5. Acquire and preserve evidence
- Use only authorized sources and data.
- Preserve the exact original file or response.
- Hash the retained bytes.
- Record source/publisher/locator/timestamp and method.
- Note whether a claim is direct, crosswalked, inferred or unsupported.
- Keep the artifact separate from the model summary.
- Record missing documents, access errors and adverse evidence.

### 6. Prepare specialist handoff
Create a proposed task scope listing:
- named operator and verifiable organization;
- exact endpoint/tool or contact route;
- exact inputs and environment;
- permitted actions and prohibited actions;
- cost and payer;
- deliverables and file formats;
- acceptance tests and tolerance;
- deadline, confidentiality and data restrictions;
- delegation expiry and revocation.

Do not transmit the request until the user explicitly authorizes the exact communication and the operator explicitly consents to scope and terms.

### 7. Independently appraise
- Verify the exact artifact hash.
- Validate source linkage and signer identity to the extent supported.
- Reproduce a specific check only where an independent verifier has the necessary source/tool/environment.
- Report PASS/FAIL/INCONCLUSIVE/BLOCKED by exact criterion.
- Name the reviewer and independence basis.
- Preserve all caveats.
- Do not let AgentZ certify its own result.

### 8. Owner acceptance and receipt
- Present the evidence register and remaining HOLDs.
- Record the customer's acceptance/rejection against the written criteria.
- A payment request, invoice or promise is not a receipt.
- Record "settled" only after the payment provider/bank result independently confirms settlement.
- No funds release until the signed agreement and authorized payment controls permit it.

## Status vocabulary

- MISSING
- REQUESTED
- RECEIVED
- SOURCE-ATTRIBUTED
- INTEGRITY-VERIFIED
- AUTHENTICITY-CHECKED
- INDEPENDENTLY-REPRODUCED
- INDEPENDENTLY-ACCEPTED
- OWNER-ACCEPTED
- STALE / SUPERSEDED
- BLOCKED / HOLD

Never collapse these into one PASS badge.

## Required output

1. Executive decision brief with scope and confidence boundaries.
2. Requirements-to-evidence matrix.
3. Site / supplier / specialist dependency register.
4. Source and artifact manifest with SHA-256.
5. Missing evidence and adverse findings.
6. Named owner, qualified reviewer and next action per blocker.
7. Authorization and custody log.
8. Acceptance log and payment receipt state (or "not settled").
9. Limitations and exclusions.

## Output quality checks

Before release confirm:
- every claim is linked to source or marked unsupported;
- each exact source version is retained;
- date conflicts are held instead of guessed;
- office/vendor/performance/delivery locations are distinct;
- technical and legal conclusions are attributed to qualified authorities;
- source facts are separated from inference;
- no unapproved communication or side effect occurred;
- no producer self-certified;
- customer acceptance and actual payment settlement are not conflated.

## Reference project

For the December 2026 Army nine-installation EUL evidence-gap example, use:
- `docs/govchain/army-eul-nine-installation-evidence-gap-case.md`
- `docs/govchain/authichain-agentz-gap-map.md`
- `docs/govchain/authichain-agentz-evidence-operations-architecture.md`

These are research/specification documents, not proof that a buyer has retained AuthiChain.
