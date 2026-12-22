# AuthiChain Real Estate Intelligence Workspace — Roscommon demo

A no-cost, single-file, browser-runnable demonstration of an evidence-led public real-estate research workspace.

## Run

Open `index.html` directly in a modern browser. It has no build step, package install, API key, external JavaScript dependency, tracking script, or paid service. The scenario selector updates the verification checklist; **Export scenario brief** downloads a JSON evidence/assumption record; Print creates a review copy.

## What is real, and what is illustrative

The source register links to public Village of Roscommon and Roscommon County material:

- 2019 Village Master Plan: describes downtown as a pedestrian-oriented commercial/service center and sets streetscape/design goals.
- Village Zoning Ordinance: official regulatory document whose linked filename identifies an effective date of February 20, 2020. Confirm current amendments and parcel applicability with Village staff.
- 2022 Guide to Development: explains local development review and recommends contacting Village staff.
- Roscommon County GIS maps: official county entry point for online GIS and parcel mapping.

The scenarios are **question templates**, not proposals for a selected parcel. No parcel, owner, permitted use, property condition, utility capacity, cost, valuation, title, wetland status, approval, or stakeholder consent is represented as verified. No map geometry is fabricated.

## Governance boundary

The browser page is a presentation prototype, not an authenticated runtime. It does not invoke the production AgentZ `ExecutionBroker`, access live parcel data, write to a ledger, or claim independent appraisal. The shared SI kernel and downtown adapter are in the adjacent implementation branch/PR. Production use remains gated on durable atomic replay protection, authoritative identity/delegation/approval verifiers, broker integration at execution boundaries, and independent evidence appraisal.

## Safety and cost

- Public links only; no credentials, user accounts, payments, or external form submissions.
- $0 spend; no third-party paid data or infrastructure.
- No municipal authority, legal, engineering, appraisal, brokerage, or investment advice.
- Preserve unknowns as open verification tasks; do not infer permission from a plan document.

## Source URLs

- https://cms9files.revize.com/roscommonmi/Village%20of%20Roscommon%20Master%20Plan%202019.pdf
- https://cms9files.revize.com/roscommonmi/Document_Center/Departments_Boards/Building%20%26%20Zoning/Village-of-Roscommon-Zoning-OrdinanceEffective-2-20-20-1.pdf
- https://cms9files.revize.com/roscommonmi/Guide%20to%20Development%20Final%20%28R01.27.22%29.pdf
- https://www.roscommoncounty.net/302/Maps
