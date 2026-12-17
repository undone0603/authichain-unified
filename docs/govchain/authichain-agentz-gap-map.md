# AuthiChain + AgentZ: GovCon and Energy Project Evidence-Gap Map

**Research date:** 2026-12-17  
**Status:** Product strategy and workflow specification; not a production implementation.  
**Recommended wedge:** Evidence operations, assurance and authorized specialist handoffs for complex, multi-party public infrastructure and energy procurements.  
**Initial proof case:** U.S. Army nine-installation Enhanced Use Lease (EUL), RFP DACA27-1-27-0015900.

## Executive decision

Do not compete head-on with GovTribe, GovWin, HigherGov or proposal-management platforms on broad notice discovery, award history, contact databases, bid/no-bid drafting, pipeline management or proposal matrices. GovTribe already publicly advertises federal/state/local opportunity search, award and vendor intelligence, alerts, capture pipelines, teaming partners, AI agents, MCP access, compliance matrices and proposal file generation.

Do not compete with engineering, environmental, legal, real-estate, finance or interconnection specialists by pretending an agent can perform regulated professional work.

**Build the layer between them:** a permissioned evidence control plane that turns separate documents, expert findings, supplier claims, agent actions and customer decisions into a versioned, source-linked, independently reviewable record. It should follow a requirement from solicitation through diligence, teaming, build, commissioning, operations and decommissioning.

The defensible buyer outcome is not "more intelligence." It is **less unpriced uncertainty and fewer unsupported claims at decision gates**.

## What is established vs. what remains a hypothesis

### Established by public evidence

1. GovTribe already occupies the broad GovCon intelligence and capture/proposal workflow category. Its published features include opportunity/award/vendor/vehicle search, alerts, competitor and partner intelligence, shared capture pipelines, AI research and automation, proposal compliance workbooks, and MCP/agent integration.
2. The Army's nine-installation EUL program requires private offerors to finance, develop, permit, construct, operate and decommission projects, identify third-party off-takers, and provide resilient power. The U.S. Army's public release describes the program and the Feb. 2, 2027 response deadline.
3. The Army's Q&A and amendment summaries disclose important work that the agency is not doing for offerors: it has not assessed grid capacity, natural-gas availability or fair-market land values; it will not provide teaming/vendor lists or a networking forum; and offerors must self-assess utilities and supply empirical real-estate evidence.
4. Public site summaries show materially different utility, environmental, site-access and jurisdictional constraints across the nine locations.
5. Grid interconnection is a distinct, formal process involving the relevant transmission provider, studies, network upgrades, cost responsibility and an interconnection agreement. Public map overlays cannot prove capacity or an interconnection path.

### Hypotheses requiring buyer validation

- Developers, infrastructure investors, capture leaders and their primes will pay a separate provider to coordinate and appraise evidence across specialist workstreams.
- Buyers will pay more for an evidence control plane and independently checkable delivery than for a conventional one-time regional map.
- A neutral third-party workflow can reduce the time and risk of assembling specialist evidence, but no quantified savings or win-rate improvement has yet been established.
- Recurring revenue is possible from amendment changes, evidence expiry, supplier qualification refreshes, milestone attestations and operations evidence; it is not yet proven.

## Lifecycle gap register

The gaps below are evidence-work gaps, not claims that no consultant or software vendor exists. Existing specialists may perform each underlying discipline. AuthiChain should coordinate and verify the work product rather than replace it.

| # | Work gap | Why it exists / evidence | AgentZ bounded work | AuthiChain appraisal and buyer value | Professional boundary |
|---:|---|---|---|---|---|
| 1 | Solicitation version and amendment control | Several public mirrors show inconsistent deadline metadata; the Army published a later official release while an aggregator's timeline and amendment summaries differ. | Retrieve authorized public versions; detect changed fields/attachments; build a before/after diff; flag conflicts. | Hash/version ledger, source timestamp, conflict HOLD, owner approval before relying on a deadline. Prevents stale bid assumptions. | SAM.gov remains authoritative; do not submit questions or bids. |
| 2 | Requirements-to-evidence traceability | Large RFPs distribute requirements across the RFP, amendments, Q&A, lease, site attachments and regulatory documents. | Extract requirement IDs, exact cited passages, deliverable, due gate and evidence request. | Each requirement linked to source version, owner, proof artifact, review and acceptance state. | No legal interpretation or bid-writing promise. |
| 3 | Utility and interconnection readiness | Army says it has not assessed grid capacity or natural-gas availability; offerors must self-assess. FERC describes formal studies, network upgrades, cost allocation and agreements. | Collect official utility/operator identifiers, published queue data, site utility statements and provider responses where authorized. | Distinguish "nearby line", "utility service stated", "provider-confirmed", "study complete", "agreement executed"; preserve evidence and source. | No capacity, deliverability, queue-position, engineering or interconnection certification. Utility/provider and licensed engineers own those conclusions. |
| 4 | Natural-gas and fuel deliverability | Pipeline proximity is not firm capacity or a deliverable supply contract; the Army says gas availability was not assessed. | Identify named pipeline/utility, receipt/delivery points, tariff/market region and written provider evidence. | Provenance-tagged dependency graph and explicit unknowns. | No pipeline capacity, pressure, fuel availability or supply commitment assertion. |
| 5 | Water, wastewater and cooling availability | Site summaries range from no water/wastewater infrastructure to on-site treatment and contaminated groundwater constraints; cooling water can determine technology/site feasibility. | Compile site-stated services, permitted source types, water/wastewater providers, permit references and open data gaps. | Evidence register separating "available", "nearby", "not connected", "restricted" and "unverified". | No hydrology, water-rights, engineering, treatment or permit opinion. |
| 6 | Environmental and natural-resource diligence | Site summaries include wetlands, floodplains, PFAS, habitat/species constraints, archaeological resources, soil concerns and possible unexploded ordnance. | Build a parcel-by-parcel list of required studies, agency records, dependencies, responsible specialists and status. | Versioned ECP/NEPA/ESA/CWA artifact custody, specialist identity, signature and review evidence. | No environmental determination, NEPA document authorship, species finding, legal opinion or field survey by AgentZ. |
| 7 | Land, parcel, survey and jurisdiction diligence | Nine sites have different parcels, access conditions, easements, legislative jurisdiction, rights-of-way and use restrictions; fair-market land values were not assessed by Army. | Reconcile parcel IDs, maps, legal descriptions, access notes and stated constraints; mark conflicts. | Chain of custody for surveys, appraisals, title/lease review, map versions and sign-offs. | No title opinion, survey certification, real-estate appraisal, lease interpretation or valuation. |
| 8 | Security, aviation, electromagnetic and mission compatibility | Public site summaries identify gate/fence and AT/FP constraints, airport/aviation height limits, EMI/noise and installation mission safety zones. | Translate source requirements into evidence requests and dependency gates; track approvals. | Approval chain, source hashes, named authority and expiration/change conditions. | No security authorization, aviation safety determination or classified/base access handling. |
| 9 | Off-taker and revenue readiness | Army expects third-party off-takers; private offeror must identify and secure them. Market access varies by jurisdiction and site. | Organize public market context and buyer-authorized counterparty evidence; track offer/LOI/PPA status by version. | Distinguish prospect, discussion, LOI, executed agreement, conditions precedent and credit support. | No broker representation, counterparty commitment, credit opinion or power-price forecast without qualified provider. |
| 10 | Project finance and lease consideration | No government contribution; projects carry long development and operating lives; lease consideration may include cash/in-kind value and decommissioning financial assurance. | Reconcile finance evidence, capital commitments, model versions, assumptions and evidence owners. | Signed source manifest, model version hash, approvals and open conditions. | No investment banking, valuation, tax, securities or financial advice. |
| 11 | Consortium, supplier and specialist teaming | Army says it will not facilitate partnering or publish vendor lists; attendees are not publicly disclosed. | Discover and compare candidate organizations using public, authorized data; collect capability evidence only with their consent. | Consent records, identity/authority checks, capability claims linked to proof, scope-specific mutual acceptance. | No scraping restricted attendance lists, deceptive contact, unconsented representation or fabricated teaming claims. |
| 12 | Domestic ownership, sourcing and workforce evidence | Army's earlier EUL award notice describes domestic entity/control restrictions and Buy American/Davis-Bacon requirements for specified in-kind infrastructure improvements. Exact solicitation clauses must be checked. | Inventory applicable clauses; collect supplier origin, ownership/control, workforce/wage and exception evidence. | Claim-by-claim evidence ledger with valid date, source, supplier attestation and reviewer. | No legal eligibility opinion, origin certification or payroll compliance certification. |
| 13 | Cyber / FOCI / CUI boundaries | Army EUL materials describe security and cybersecurity restrictions; DFARS CMMC provisions may apply where included in contract clauses. | Classify information type and clause references; route to approved environment; refuse restricted data where environment is not authorized. | Access consent, least-privilege task scopes, audit records and HOLD on unauthorized material. | Do not ingest CUI, classified, export-controlled or sensitive procurement information into an unapproved system. Do not claim CMMC/FedRAMP compliance without a verified authorization. |
| 14 | Proposal completeness and submission readiness | Multiple installations/projects may require separate complete proposals; specific PDF, page, font, size and portal rules can change by amendment. | Compare each submission package against a versioned checklist; identify missing files and inconsistent site facts. | Integrity manifest and final human approval record for each site package. | No autonomous submission, signature, certification or government representation. |
| 15 | Contract award to execution handoff | Selection/conditional award does not itself complete lease negotiation, permits, financing or construction. | Convert accepted proposal commitments into an evidence-backed obligation register with owners and milestone dependencies. | Signed change log, accepted baselines and proof for each milestone before status advances. | No claim that an award announcement equals an executed lease, NTP or approved project. |
| 16 | Construction quality and supplier delivery | Long projects rely on EPCs, equipment vendors, subcontractors, test records, warranties and change orders. | Track authorized work orders, submittals, certificates, inspections, delivery records and changes. | Supplier identity, artifact hashes, test evidence, nonconformance and independent acceptance trail. | No quality inspection or engineer-of-record certification unless performed by qualified external party. |
| 17 | Resilience commissioning and ongoing operation | EULs require resilient power delivery; Army public descriptions cite 14 days of islanded power. The claim must be proven by design, commissioning and tests. | Collect test plans, witness records, telemetry exports, fuel logs, maintenance and outage reports. | Timestamped, signed test evidence, independent witness and precise criterion-level PASS/FAIL/HOLD. | AgentZ cannot certify 14-day performance from a proposal narrative or telemetry screenshot alone. |
| 18 | Decommissioning and financial assurance | Site restoration and financial assurance obligations extend to end-of-term or early termination; values and instruments can change. | Track plan, bond/LOC/insurance instrument versions, issuer, expiry and renewal notices. | Custody and expiry watch; alert owner before evidence lapses. | No underwriting, sufficiency opinion or legal interpretation of bonds/letters of credit. |
| 19 | Payment, milestone and subcontract acceptance | Multi-party projects produce fragmented evidence for work completion, invoices, change orders and acceptance. | Assemble task-level proof packets and reconcile submitted evidence against authorized scope. | Accept/reject/hold record attributable to authorized buyer or independent verifier; payment only under signed terms. | No auto-release of funds without authorized payment integration, explicit owner approval and verified settlement controls. |
| 20 | Long-term audit, dispute and change reconstruction | A 50-year project can outlive teams, vendors, links and software. | Preserve event timelines, superseding documents, approvals, delivery proofs and adverse results. | Append-only evidence history with hashes, custody, signer, reviewer, and reason for each state change. | A hash proves integrity of the retained bytes, not truth of a claim or correctness of a professional conclusion. |

## The non-competitive wedge

**Category:** Trusted Evidence Operations for Public Infrastructure.

**Positioning:** "Use your existing GovCon intelligence, CRM, proposal and specialist vendors. AuthiChain makes the resulting evidence accountable, reviewable and safe to act on."

- GovTribe / GovWin / SAM.gov: discover and contextualize opportunities.
- Capture/proposal platforms: qualify pursuits and prepare proposal artifacts.
- Professional specialists: engineer, survey, assess, value, finance, permit, broker and certify within their disciplines.
- **AgentZ:** execute bounded evidence collection, reconciliation, change detection and task coordination.
- **AuthiChain:** verify evidence integrity/provenance, enforce authorization and review gates, preserve independent acceptance and settlement receipts.

This is a complement/integration proposition, not a replacement proposition.

## Proposed initial product: Evidence Readiness Ledger

A scoped ledger for one live procurement/site package with:
1. requirement-to-evidence matrix;
2. site/utility/environment/land/security/market dependency register;
3. source and attachment version manifest;
4. supplier and specialist claim registry;
5. issue, blocker and owner queue;
6. authorized evidence requests and responses;
7. explicit verification status and independent acceptance;
8. customer export: PDF decision brief + CSV/XLSX ledger + SHA-256 manifest + signed acceptance receipt.

Every claim must show whether it is: source-stated, supplier-asserted, agent-inferred, independently reproduced, independently accepted, superseded or unknown. No hidden composite score.

## AgentZ / AuthiChain division of responsibility

### AgentZ — bounded operator
- discover authorized public evidence;
- retrieve and hash exact source artifacts;
- extract citations and requirement mappings;
- compare amendment versions;
- open only customer-authorized tasks;
- request evidence from a named operator only after explicit approval;
- assemble a complete evidence packet;
- preserve errors, failed attempts and adverse evidence.

AgentZ does not grant its own authority, self-certify a result, approve its own work, issue buyer-facing legal/engineering/financial opinions, contact parties without authorization, or claim completion from an agent message alone.

### AuthiChain — evidence appraiser and trust layer
- validate artifact integrity and source linkage;
- preserve identities, delegations, scope, consent and revocation;
- separate reported, reproduced and accepted evidence;
- bind each acceptance to a named criterion, authorized reviewer and exact artifact version;
- record HOLD/FAIL/INCONCLUSIVE/PASS at criterion level;
- preserve payment/settlement receipts only when a real authorized transaction occurs.

AVA remains a proposed evaluator until deployed and independently tested. No agent, verifier, wallet or system may self-grant owner authority.

## MVP sequence

1. **Evidence ledger:** JSON/CSV data contract, immutable source manifest, owner + verifier fields, status machine.
2. **AgentZ read-only research worker:** public sources only, no messaging or state mutation, no secrets.
3. **Amendment/version diff:** notice/attachment changes generate candidate alerts; human accepts relevance.
4. **Authorized work-order protocol:** scope, operator identity, inputs, tools, environment, costs, limits, output, acceptance and revocation recorded before execution.
5. **Independent appraisal:** another reviewer/tool checks exact evidence; AgentZ's own statement is not acceptance.
6. **Receipt/settlement linkage:** only after a contract is approved and a live payment rail is verified; no invented or simulated "paid" state.
7. **Recurring evidence operations:** renewals, milestone tests, supplier proof and decommissioning assurance.

## MVP exclusions

- Building a second GovCon opportunity database or a full proposal-writing suite.
- Engineering studies, grid capacity determination, interconnection applications, utility negotiations, environmental surveys, NEPA/EIS authorship, legal advice, appraisals, financing, off-taker brokering or construction inspection.
- Classified/CUI/export-controlled/procurement-sensitive information.
- Autonomous emails, teaming commitments, contract signatures, bid submission or money movement.
- Claims of FedRAMP/CMMC or production readiness until independently evidenced.

## Sales evidence required

A commercial opportunity is not a receipt. Track separately:
1. named buyer and use case;
2. buyer-confirmed pain and current workaround;
3. written bounded scope and acceptance criteria;
4. authorized signer;
5. written acceptance of price;
6. settled funds evidenced by processor/bank receipt;
7. delivered artifact hash and customer receipt;
8. customer acceptance or documented correction/HOLD.

Only step 6 supports a settled-payment claim. Only step 8 supports an accepted-delivery claim.

## Source register

- GovTribe features: https://govtribe.com/features
- GovTribe automations: https://govtribe.com/features/automations
- Army, RFP deadline extension, Dec. 15, 2026: https://www.army.mil/article/297472/rfp_extended_proposals_for_commercial_power_generation_facilities_and_data_centers_on_army_land_now_due_feb_2_2027
- Current SAM.gov link surfaced by Army: https://sam.gov/workspace/contract/opp/73fce2ff9cb44b34808f768470b25537/view
- Public solicitation/document index (secondary; use for discovery only): https://console.sweetspotgov.com/federal-contracts/d5535d4d-8604-546e-8330-a794c30bec6a
- Army public explanation of conditional EUL awards and lifecycle responsibilities: https://www.army.mil/article/295486/army_announces_conditional_lease_solicitation_awards_for_commercial_power_generation_securing_installation_power_resilience
- FERC interconnection process explainer: https://ferc.gov/explainer-interconnection-notice-proposed-rulemaking
- 10 U.S.C. § 2667: https://uscode.house.gov/uscode-cgi/fastweb.exe?getdoc+uscview+t09t12+1206+1++%2810%29%20%20AND%20%28%2810%29%20%29%20%20%20%20%20%20%20%20%20
- EPA CWA Section 404: https://www.epa.gov/cwa-404/section-404-permit-program
- USFWS ESA Section 7: https://www.fws.gov/laws/endangered-species-act/section-7
- FAR Buy American construction materials: https://www.acquisition.gov/far/25.201
- DOL Davis-Bacon and Related Acts: https://www.dol.gov/index.php/agencies/whd/government-contracts/construction
- DFARS CMMC clause (applicability depends on contract terms): https://www.acquisition.gov/dfars/252.204-7021-contractor-compliance-cybersecurity-maturity-model-certification-level-requirements.
