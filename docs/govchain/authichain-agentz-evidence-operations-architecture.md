# AuthiChain + AgentZ: Evidence Operations Architecture

**Status:** Proposed product architecture; documentation only.  
**Product category:** Trusted Evidence Operations for GovCon and public infrastructure.  
**Current implementation status:** Not deployed as an end-to-end workflow. This specification does not claim that AgentZ can currently perform every step or that AVA is deployed.

## 1. Product promise

Make every material project claim answerable:

- Who said it?
- Which exact source or artifact supports it?
- Which version was reviewed?
- Who was authorized to collect or create it?
- Who independently checked it?
- What exact criterion was accepted?
- What remains missing, adverse, stale or disputed?
- Which action is permitted next?
- Was the agreed work accepted and payment settled?

This is the trust layer for work performed by a network of people, contractors, specialists and AI agents. It connects a requirement to evidence, a task to authority, and an acceptance to a real receipt.

## 2. Components

### GovChain — opportunity and procurement context
Keep GovChain focused on official notice discovery and procurement context. It may ingest or link out to SAM.gov and other intelligence providers, but it does not need to replicate GovTribe's broad opportunity, award, vendor, contact, capture, pipeline or proposal data products.

### AgentZ — bounded evidence operator
AgentZ executes scoped work: retrieval, extraction, reconciliation, monitoring, comparison, record assembly, and customer-authorized requests. It must declare its execution environment, tools, source set, inputs, output, and any costs before acting.

### AuthiChain — appraisal, authority and custody
AuthiChain records who authorized the task, the exact scope, evidence provenance, integrity, review history and independent acceptance. It preserves adverse results and HOLD states. It does not treat AgentZ's report as independent proof of its own correctness.

### External specialists — professional conclusions
Qualified external operators perform engineering, utility/interconnection, environmental, legal, real-estate, water, aviation, financial, cybersecurity, construction and inspection work. They own professional judgments and sign their work products. AuthiChain preserves the identity, scope, artifact and review record.

### Buyer / owner — acceptance authority
The buyer names the acceptance criteria, authorizes the task, and appoints the reviewer or acceptor. No agent may infer or grant buyer authority.

## 3. Evidence data model

The fields below are logical design, not an approved database migration.

### Requirement
- requirement_id
- parent_notice_id / project_id / site_id
- exact_text
- source_artifact_id
- source_locator (page, section, paragraph, table, attachment)
- applicable_version
- mandatory_or_descriptive
- responsible_owner
- due_gate
- acceptance_criteria
- professional_domain
- status

### Evidence artifact
- evidence_id
- requirement_id(s)
- artifact_name / media_type / size
- immutable_storage_reference
- sha256
- source_url or provider record ID
- publisher / author / asserting party
- created_at / published_at / retrieved_at / valid_from / expires_at
- exact retrieval or creation method
- environment, tool and version (where generated)
- operator identity / credential fingerprint
- source authenticity and signature check
- limitations / adverse observations
- supersedes_evidence_id
- handling classification / permitted audience
- custody history

### Work order
- work_order_id
- customer/owner identity
- operator identity and organizational role
- task description and purpose
- exact permitted inputs and source domains
- exact permitted tools/endpoints/arguments
- environment / region / tenant / project boundary
- prohibited data classes
- allowed and prohibited actions
- spend ceiling and zero-cost assertion (if relevant)
- output artifact requirements
- acceptance tests and tolerance
- due date and cancellation conditions
- delegation expiry and revocation method
- compensation and settlement terms
- owner authorization artifact/signature

### Review / acceptance
- review_id
- evidence_id and exact hash
- criterion_id
- reviewer identity and organizational independence
- reviewer authority / scope
- method and reproduction inputs
- result (PASS / FAIL / INCONCLUSIVE / BLOCKED)
- reason and limitations
- timestamp and signature
- customer acceptance, where different from technical review

## 4. Status model

Do not collapse evidence acquisition, verification and customer acceptance into one green check.

Suggested states:

1. **MISSING** — expected evidence absent.
2. **REQUESTED** — request prepared or authorized.
3. **RECEIVED** — artifact received; truth not established.
4. **SOURCE-ATTRIBUTED** — publisher, URL/record and location identified.
5. **INTEGRITY-VERIFIED** — exact bytes retained and digest independently recomputed.
6. **AUTHENTICITY-CHECKED** — available signature, issuer or source validation checked; scope stated.
7. **INDEPENDENTLY-REPRODUCED** — an independent reviewer/test recreated the specified result.
8. **INDEPENDENTLY-ACCEPTED** — authorized independent reviewer accepted the exact criterion and artifact.
9. **OWNER-ACCEPTED** — customer/owner explicitly accepted the contracted deliverable.
10. **SUPERSEDED / STALE** — later version or expiry requires review.
11. **BLOCKED / HOLD** — missing authority, evidence, source access, reviewer or acceptance condition.

A hash proves the retained bytes have not changed relative to the digest; it does not prove the source is truthful, the author is qualified, or the claim is correct.

## 5. AgentZ execution lifecycle

### Gate A — authority before action
- Identify the owner and exact delegating authority.
- Write down the endpoint, tool, arguments, inputs, environment, data boundary, allowed side effects, cost and output.
- Receive attributable authorization.
- Confirm the operator accepts those terms.
- Record expiry and revocation path.
- If any element is missing, HOLD.

### Gate B — evidence acquisition
- Use approved sources only.
- Preserve the original file or response without rewriting.
- Record source locator, publication and retrieval times.
- Compute SHA-256 for retained artifacts.
- Keep source facts separate from summaries, analyst inferences and model output.
- Preserve failures, blocked access and adverse evidence.

### Gate C — claim mapping
- Decompose the requirement into testable criteria.
- Link each criterion to exact passages/artifacts.
- Identify contradictions, missing artifacts and stale versions.
- Assign a responsible specialist or owner for every unresolved question.
- Never upgrade "nearby", "planned", "proposed", "reported", "pending", "conditional", "submitted" or "announced" to "confirmed" without matching evidence.

### Gate D — specialist handoff
- Prepare a bounded work order for a qualified operator.
- Do not contact or send the request without customer authorization.
- Obtain explicit operator consent to the exact scope and price.
- Preserve the operator's delivered artifact and signature.
- Record the professional boundary and reliance limitations.

### Gate E — independent appraisal
- Separate producer from reviewer.
- Recompute hashes and validate source linkage.
- Reproduce technical checks only when the verifier has the required tools, data and authority.
- Review exact criterion, method, tolerance, adverse findings and limitations.
- The operator/agent that created the artifact may not self-accept it.
- If independence is not established, label the outcome "operator-reported" rather than "independently verified".

### Gate F — release and settlement
- Assemble the buyer packet with scope, source manifest, status and limitations.
- Obtain owner acceptance against the signed criteria.
- Record real payment processor/bank settlement receipts only after verified settlement.
- Do not mark a job paid because an invoice was created, viewed or promised.
- Do not trigger a payment or transfer without explicit authorization and validated payment controls.

## 6. Agent catalog (proposed)

| Agent / service | Purpose | Allowed activity | Acceptance boundary |
|---|---|---|---|
| Notice Watcher | Find source changes and amendments | Read official public records, compare versions | Human confirms materiality and current controlling version |
| Requirement Mapper | Decompose solicitation requirements | Extract cited passages and build traceable matrix | Proposal/compliance owner accepts interpretation |
| Site Evidence Mapper | Reconcile parcel/site facts | Map utility, environmental, land and access claims to sources | Qualified specialist validates site/professional claims |
| Utility Evidence Coordinator | Organize utility and interconnection evidence | Compile published queues, provider names, studies and authorized responses | Utility/transmission provider and engineer own capacity/interconnection finding |
| Environment Evidence Coordinator | Track NEPA/ECP/ESA/CWA and survey dependencies | Inventory records, permits, reports and missing studies | Responsible agency and qualified environmental professional own determinations |
| Supplier Diligence Agent | Record vendor identity and substantiated capabilities | Public-record research and consented evidence intake | Independent due diligence reviewer accepts each claim |
| Offtake/Finance Evidence Registrar | Organize LOIs, PPAs, finance and valuation versions | Status and source control only | Authorized counterparties, lenders, appraisers and counsel own commitments/opinions |
| Proposal Evidence Gate | Check cited requirements against deliverable artifacts | Checklist, page/version/format validation | Human signatory approves and submits |
| Delivery / Commissioning Recorder | Preserve work orders, test and commissioning evidence | Collect signed reports, telemetry exports and test logs | Qualified witness/engineer and owner accept criterion |
| Payment / Settlement Reconciler | Tie accepted work to real receipts | Read authorized transaction receipts and reconcile invoice/scope | Authorized payer and payment provider confirm settlement |

No agent in this catalog is asserted to be deployed today. Build and evidence them individually.

## 7. Trust and security controls

- Default to public-source, read-only mode.
- No autonomous external communications, bids, submissions, signatures, registrations, contracts, or payments.
- No CUI, classified, export-controlled or procurement-sensitive materials unless a separately authorized and appropriately accredited environment is proven.
- Do not claim FedRAMP, CMMC or other authorization based solely on product design.
- Keep user-provided files, public sources, third-party provider records and model-generated outputs in separate provenance classes.
- Maintain least-privilege access, explicit consent, scope expiry and revocation.
- Require two-person review for high-impact action and acceptance.
- No self-granting of owner authority, no self-certification.
- Preserve exact originals, error logs, hashes, timestamps, dependencies and adverse results.
- Redact personal contact details from buyer-facing exports unless necessary and authorized.
- Public views must use explicit field allowlists; never expose raw payloads, contact PII, internal reasoning or restricted evidence by default.

## 8. MVP product acceptance tests

The first useful release should pass these tests:

1. **Provenance:** Every claim has an exact source URL/record and source locator, or is explicitly unsupported.
2. **Integrity:** Every retained artifact has a digest independently recomputed from the same bytes.
3. **Versioning:** An amendment creates a new version and does not erase the previous observation.
4. **Conflict:** Two source versions with conflicting deadlines produce HOLD, not silent selection.
5. **Separation:** Reported, inferred, reproduced, independently accepted and owner-accepted states are distinct.
6. **Authority:** AgentZ cannot run an external side effect without a current scoped authorization.
7. **Revocation:** A revoked or expired delegation blocks the next execution.
8. **Independence:** A producer cannot mark its own output independently accepted.
9. **Adverse evidence:** Failed checks, missing files and contradictory evidence are retained.
10. **Security:** Restricted data classes are refused in unapproved environments.
11. **Payment:** An invoice or payment intent is not recorded as a settled receipt.
12. **Customer acceptance:** The owner can accept, reject or request correction against explicit criteria.

## 9. Implementation phases

### Phase 0 — docs and data contract
Document taxonomy, status model, schemas, security boundaries, sample evidence pack and reviewer checklist. This phase is the current branch's scope.

### Phase 1 — read-only AgentZ
Implement public-source retrieval, artifact retention, hashing, citation locators and amendment diff with no outbound messages or database writes.

### Phase 2 — AuthiChain appraisal record
Implement independent reviewer assignment, signer attribution, status separation, append-only event log and reproducible verifier output.

### Phase 3 — consented operator network
Allow a named specialist to accept a scoped work order and upload a signed artifact. Require user approval before any outbound request or paid work.

### Phase 4 — accepted-work receipts
Integrate payment only after the live payment method, authorization, refunds/disputes and independent settlement reconciliation are verified.

### Phase 5 — lifecycle monitoring
Track evidence expiry, permit/milestone changes, supplier changes, commissioning tests, O&M and decommissioning assurance.

## 10. Explicit non-claims

This design does not assert:
- AgentZ is already an autonomous, independently verified, production-grade operations agent;
- AVA is deployed;
- AuthiChain has validated all current source integrations;
- an evidence hash makes a professional report true;
- a supplier is qualified merely because it was found;
- a grid has capacity because a line or substation is nearby;
- any Army offeror has asked for this product;
- the Army has accepted AuthiChain, AgentZ or any work product;
- a paid receipt exists before actual settled funds are confirmed.
