# GovChain Buying-Event Qualification Standard

**Purpose:** turn procurement discovery into evidence-backed buyer / prime opportunities, not company-name lists or AI fit-score vanity metrics.

## Core distinction

A procurement notice is a **buying event**. An agency, contracting office, prime contractor, subcontractor and vendor are different actors.

A SAM.gov point-of-contact email is ordinarily a published government procurement contact. It is not evidence that a private prime contractor has been identified, that the contact controls a subcontract budget, or that the agency will buy AuthiChain's service. Never relabel an agency POC as a private-company buyer.

## Event classes

Every candidate must be classified as one of:

- Open solicitation / request for proposal.
- RFI, sources-sought notice or market research.
- Forecast / pre-solicitation.
- Award notice / incumbent contract requiring further subcontract research.
- Explicit prime-contractor subcontracting request.
- Vendor onboarding / supplier qualification event.
- Unclear / unverified event.

The event class must come from the notice or another cited primary source. Do not infer award status, subcontract permission, set-aside eligibility or incumbent identity from a title alone.

## Required evidence record

Each reviewed event should carry:

| Field | Required evidence |
|---|---|
| Event ID | Notice ID, solicitation ID or unique source identifier. |
| Source | Primary-source URL and access / verification date. |
| Event status | Open, forecast, awarded, cancelled, closed or unclear. |
| Posting / due dates | Exact date; preserve time zone when stated. |
| Buyer / issuer | Agency or organization as named by the source. |
| Prime / incumbent | Named legal entity only when a source identifies it; otherwise “not identified.” |
| Contact identity | Published name, role, organization and source URL, if available. |
| Contact role | Agency POC, contracting officer, prime procurement, prime operations, supplier manager, unknown. |
| Work requirement | Exact requirement that creates the need; include source excerpt or section / page reference. |
| AuthiChain work package | Bounded documentary deliverable that fits existing capabilities. |
| Subcontract route | Explicit, plausible but unconfirmed, none, or unknown—with evidence. |
| Mandatory qualifications | Certifications, registrations, insurance, security / facility or onsite requirements. |
| Delivery feasibility | Remote / records-only feasible, onsite required, physical handling required, or unclear. |
| Buying path | Portal, written quote, prime supplier intake, contract vehicle or unknown. |
| Next action | Specific human-owned verification action and target date. |

Never invent a contact name, role, email address, award value, subcontract permission or qualification. Do not generate email addresses from a domain.

## Fit to current AuthiChain ITAD deliverable

The currently defined package is documentary QA only:

- Up to 10 completed batches.
- Up to 30 files and 500 pages total.
- Manifest / receiving reconciliation.
- Serial and asset-tag consistency checks across supplied custody records.
- Presence and internal consistency checks for supplied certificates and disposition records.
- Source-referenced exception register and batch closeout summary.

It excludes physical pickup, handling, sanitization, destruction, recycling, certification, legal opinions, onsite work and independent observation. Opportunities requiring those services can qualify only when the records-only work package is separately identifiable and subcontractable without implying AuthiChain performs the excluded work.

## 100-point event score

| Criterion | Points | Evidence standard |
|---|---:|---|
| Direct ITAD / device-return need | 25 | Notice explicitly describes ITAD, electronics disposition, asset return, recycling records or closely related work. |
| Evidence-documentation gap | 25 | Source explicitly mentions serial inventories, manifests, custody, destruction certificates, downstream records, reconciliation, audit packages or reporting. |
| Subcontract work-package fit | 15 | Notice or prime source identifies subcontracting / supplier participation, or a real records-only work package is independently verified. |
| Buying-event stage | 15 | Open solicitation, active RFI, awarded work with a verified subcontract route, or current supplier request. |
| Buyer / prime contact quality | 10 | Named and source-verified relevant contact; distinguish agency contacts from private-company contacts. |
| Deadline and delivery feasibility | 10 | Dates are current and the documentary work is feasible within the stated schedule and access constraints. |

### Decision bands

- **80–100: pursue qualification.** Still requires a human to verify mandatory requirements, contact role, subcontract path and buying authority.
- **65–79: manual review.** Do not generate an outreach-ready lead until gaps are resolved.
- **0–64: monitor or skip.** A high company-level similarity score cannot override weak event evidence.

### Hard-stop rules

Regardless of score, do not label an event pursue-ready when it is expired, cancelled, sole-source to another entity without a verified subcontract route, requires an unheld mandatory certification or facility status, or requires physical / onsite performance that is not covered by a separately qualified partner and written scope.

## Evidence and automation safeguards

1. Every high-impact score must cite the exact source URL and a short excerpt from the notice / prime source.
2. Keyword overlap alone is not a buying signal. Generic mentions of blockchain, CMMC, FedRAMP, cybersecurity or supply chain cannot create a positive fit boost.
3. Do not claim AuthiChain is CMMC-certified, FedRAMP-authorized, an approved recycler, a certified data-destruction provider or eligible for a set-aside unless independently established.
4. Do not count a SAM.gov agency POC as a named prime or private-company buyer.
5. If the source does not establish an incumbent / prime, store “not identified” and research award history separately.
6. Every result carries `last_verified_at`, verifier, source freshness and a reason for rejection / uncertainty.
7. AI may summarize and propose a score; it cannot self-certify source accuracy, buyer identity, eligibility or acceptance.

## Commercial funnel states

1. **Event found:** public source exists.
2. **Event verified:** status, date and requirements checked against primary source.
3. **Prime identified:** legal entity supported by an award / incumbent / prime source, not guessed.
4. **Subcontract path verified:** published supplier path, explicit request or confirmation from the prime.
5. **Buyer confirmed:** named person confirms a relevant problem and purchasing route.
6. **Scope agreed:** bounded work package and acceptance criteria in writing.
7. **Authorized and paid:** signed SOW / PO or equivalent and external payment settled.
8. **Delivered and accepted:** required artifacts delivered and customer acceptance evidence recorded.

Only stage 7 establishes a paid engagement. Revenue reporting must additionally reconcile the settled external payment to the buyer, order and agreed deliverable; completion and acceptance close the cycle.

## Known implementation gaps to resolve before changing live scoring

Repository review found that `scripts/score-opportunities.ts` contains outdated CMMC / FedRAMP marketing claims and an automatic keyword urgency boost. It also assigns `recommended_action = 'qualify'` for borderline scores, while the original government-opportunity table constraint allows only `pursue`, `monitor` and `skip`. The update result is not currently checked.

Repository review also found `scripts/qualify-leads.ts` creates CRM lead rows from SAM.gov `contact_email` values. These contacts must remain typed as agency procurement contacts; they must not be presented as private prime buyers or company purchasing decision-makers.

**Implementation sequence:** remove unsupported capability claims / keyword boosts; make scoring event-specific; persist structured source-backed qualification evidence; correct the enum mismatch and check database write errors; segregate agency POCs from private contractor contacts; then validate using dry-run fixtures before any live write or outbound action.
