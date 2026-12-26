---
name: govchain-regional-energy-procurement
description: Enriches GovChain federal energy procurement research with evidence-backed regional supply-chain context using EIA PADD geography, FERC RTO/ISO frameworks, EIA balancing-authority and energy statistics, and official procurement notices. Use when users ask to find, qualify, compare, or package energy-related opportunities by region, commodity, facility, or logistics role. It does not predict awards, establish engineering feasibility, or certify eligibility.
metadata:
  author: AuthiChain
  version: "1.0"
---

# GovChain Regional Energy Procurement Intelligence

## Purpose

Turn federal procurement notices into a source-attributed regional energy opportunity brief. Regional context supplements the existing GovChain opportunity record; it does not replace NAICS, PSC, set-aside, deadline, contracting-vehicle, eligibility, or proposal review.

Keep these dimensions separate:

- **Procurement fit:** existing GovChain fit and contracting requirements.
- **Energy relevance:** petroleum/fuels, electricity, natural gas, renewables, storage, nuclear, or supporting infrastructure.
- **Asset and logistics role:** production, generation, transmission, storage, terminal, delivery, installation, services, or operations.
- **Geographic context:** actual place of performance, delivery destination, named installation, facility, or documented route.
- **Regional crosswalk:** PADD for petroleum; FERC RTO/ISO, EIA balancing authority, or utility service territory for electricity; documented pipeline/market area for natural gas.
- **Evidence quality:** direct, geographically crosswalked, inferred, or unknown.

## When to use

Use this skill to:
- discover federal energy opportunities relevant to a region, commodity, asset type, or logistics corridor;
- enrich existing SAM.gov/GovChain opportunities with verified regional context;
- distinguish petroleum districts from electricity markets and gas pipeline regions;
- prepare a buyer-facing procurement shortlist, teaming brief, or public-source evidence pack;
- qualify a potential prime/subcontract work package without claiming award, buyer acceptance, or contract eligibility.

## Non-negotiable guardrails

1. Never infer place of performance from a contracting-office address, agency headquarters, incumbent address, supplier headquarters, or a company’s location.
2. Keep place of performance, contracting office, shipment/delivery location, energy-asset location, and vendor location as separate fields.
3. Apply PADD only to petroleum, crude, refined products, and fuel supply-chain context. PADD is not an electricity or generic energy market region.
4. For electricity, distinguish FERC RTO/ISO footprints, EIA balancing-authority areas, utility service territories, interconnection queues, and physical transmission topology. These are related but not interchangeable.
5. Do not assign a single RTO/ISO to an entire state when that state crosses multiple footprints or utility territories. Use a verified facility location and appropriate authoritative boundary source; otherwise return multiple candidates or unknown.
6. For natural gas, do not invent pipeline paths, capacity, constraints, receipt/delivery points, or market zones. Require a named pipeline, meter/receipt/delivery point, county, or other traceable locator and a source for the crosswalk.
7. Do not call a region an operational dependency, bottleneck, shortage, resilience risk, or strategic vulnerability unless a cited source explicitly supports that statement.
8. No classified, CUI, procurement-sensitive, export-controlled, non-public, credentialed, or otherwise restricted source material. Stop at authentication walls, CAPTCHA, and restricted attachment portals.
9. Do not contact buyers, contracting officers, primes, suppliers, or other parties; do not submit questions, bids, offers, forms, registrations, or expressions of interest.
10. Do not mutate GovChain database rows, scores, public views, APIs, or production configuration from this skill. Produce research and proposed enrichment only.
11. Never represent the output as government endorsement, legal advice, engineering certification, an award prediction, or proof of contract eligibility.
12. Never promise a guaranteed award, sale, response, savings amount, or procurement outcome.

## Required inputs

Collect only what is necessary:
- solicitation/notice ID, SAM.gov URL, or a search topic;
- target geography, if specified;
- energy domain (petroleum/fuels, electricity, natural gas, renewables, storage, nuclear, or cross-domain);
- user role (prime, prospective subcontractor, supplier, developer, or internal research);
- optional commodity, asset, installation, or logistics focus.

If the user has not selected a region, return relevant national notices with region marked unknown where the public notice lacks adequate location evidence.

## Workflow

### 1. Resolve the procurement record

Start with the exact notice ID and authoritative SAM.gov record. Verify:
- notice ID, solicitation number, notice type, and current status;
- initial and latest updated/published dates;
- offer deadline, time, and time zone;
- NAICS and PSC;
- set-aside, applicable size standard, and eligibility conditions;
- ordering/contract vehicle, if expressly stated;
- place of performance, shipping/delivery points, and named asset locations;
- amendment history, attachments, Q&A, and submission method.

Use search snippets and aggregators only for discovery. Follow through to the official notice. If the official attachment or PIEE/SAM package cannot be retrieved, state the limitation and leave affected requirements unverified. Do not infer a vehicle from a prior award or the incumbent's contract history.

SAM.gov's public contract-opportunities search is available to the public. The official Get Opportunities API requires an API key; do not invent or reuse a key. The API returns the latest active version of an opportunity and is updated daily for active notices. Record the retrieval time and exact source URL.

### 2. Classify energy relevance

Assign one primary label and optional secondary labels:

- `petroleum_fuels`
- `electricity_generation`
- `electricity_transmission_distribution`
- `electricity_storage_microgrid`
- `natural_gas`
- `renewables`
- `nuclear`
- `energy_efficiency`
- `energy_it_ot`
- `energy_program_assurance`
- `other_energy_related`
- `not_energy_relevant`
- `unclear`

Use `explicit` only when the notice states the energy domain. Use `inferred` only when a named asset or requirement supports the conclusion; explain the inference. NAICS alone is never sufficient to label the opportunity energy-related.

### 3. Resolve the actual geography

Capture independent fields where present:
- `place_of_performance`
- `contracting_office_location`
- `delivery_destination`
- `facility_or_installation`
- `asset_coordinates_or_locator`
- `route_or_corridor`

For each value, retain the verbatim source statement, source URL, and source date. If the notice lists multiple installations or worldwide delivery points, preserve each separately.

### 4. Apply the right regional framework

**Petroleum and fuels**
- Apply the EIA Petroleum Administration for Defense Districts (PADD) crosswalk only when the actual petroleum location is sufficiently identified.
- PADD 1 includes subdistricts 1A, 1B, and 1C. State-only evidence may be insufficient to select a subdistrict in some cases.
- PADD 2 includes Michigan and other Midwest states. Do not apply PADD 2 merely because a contracting office or supplier is located in Michigan.
- Record the EIA source URL, the input geography, the crosswalk version/date, and the resulting PADD.
- PADD is a statistical geography, not a proof of physical shipment route, refinery supply, pipeline capacity, or resilience dependency.

**Electricity**
- Identify the named facility and exact location first.
- Use FERC's current RTO/ISO material for market-operator context and EIA's electricity data for balancing-authority and operating context.
- Where appropriate, resolve the actual utility service territory and interconnection authority separately.
- Some states contain more than one market footprint or utility territory; never assign one operator to an entire state without evidence.
- ERCOT has a distinct regulatory status and must not be described as a FERC-regulated RTO.
- Market-operator geography does not prove an available interconnection, capacity, tariff, queue position, or ability to deliver power.

**Natural gas**
- Use named pipelines, pipeline tariff/zone data, public capacity notices, and documented receipt/delivery points where accessible.
- Do not map broad state locations to a single pipeline or assume capacity.

**Cross-domain sites**
- Store separate petroleum, electricity, and natural-gas contexts. Do not merge them into one generic "energy region."

### 5. Add regional supply-chain signals

For each signal, record:
- the proposition being assessed;
- asset/commodity/domain;
- geographic scope;
- source publisher and URL;
- publication/effective date and retrieval time;
- direct fact vs crosswalk vs inference;
- confidence label (`direct`, `crosswalked`, `inferred`, `unknown`);
- limitations and any contradictory evidence.

Examples of permissible public-source signals:
- EIA regional petroleum production, receipts, stocks, imports, refinery capacity or product movements;
- EIA electricity generation, balancing-authority demand, net generation or interregional flows;
- FERC market-operator boundary and public market information;
- named public energy infrastructure, installation or delivery points;
- publicly posted procurement amendments, performance descriptions, and contract requirements.

A public statistic is contextual evidence, not proof that a specific vendor can supply a contract or that a site has capacity.

### 6. Score without hiding unknowns

Do not collapse all dimensions into a single opaque ranking. Return:
- existing GovChain procurement fit (unchanged);
- energy-domain relevance;
- geography-resolution status;
- regional-context evidence quality;
- source freshness;
- hard eligibility and deadline blockers.

Use `unknown` for missing evidence. Do not assign a positive regional match where geography is absent. A high NAICS match cannot compensate for a missed set-aside, expired deadline, missing contract vehicle, or mandatory qualification.

### 7. Produce a buyer-ready evidence pack

For each opportunity provide:
1. verified notice identifiers and official notice link;
2. current response deadline with time zone;
3. NAICS, PSC, set-aside, vehicle, and eligibility notes;
4. energy domain and role;
5. separate actual place-of-performance, office, delivery, and facility locations;
6. regional crosswalks with evidence and confidence;
7. regional supply-chain context signals with dates and sources;
8. likely prime/subcontract work packages, clearly labelled as hypotheses until a buyer confirms need;
9. explicit unknowns and what evidence would resolve each;
10. a manifest of the captured source URLs and retrieval timestamps.

A buyer-facing PDF or spreadsheet should not include PII, private government records, internal model reasoning, or sensitive raw SAM payloads. Do not copy protected solicitation attachments into a public deliverable.

## Source hierarchy

Prefer, in order:
1. SAM.gov / PIEE official notice and public solicitation records;
2. EIA official data, PADD definitions, and bulk downloads;
3. FERC official RTO/ISO materials and official market/operator sources;
4. DOE, USACE, DLA, agency, state utility commission, public utility, and pipeline operator records;
5. credible secondary aggregators only when primary source access is unavailable, clearly identified as secondary.

EIA's API is a free public service requiring registration; EIA bulk downloads do not require an API key. SAM.gov public API access requires an API key. Do not claim either API has been integrated into production unless an actual implementation and test confirms it.

## Output labels

Every substantive regional claim must be assigned:
- `DIRECT_SOURCE`
- `OFFICIAL_GEOGRAPHIC_CROSSWALK`
- `SECONDARY_SOURCE`
- `INFERENCE`
- `UNKNOWN`

Keep provenance in the output and data model, not just in analyst prose.

## Fail-closed rules

- If an official notice or attachment is unavailable, report exactly which package sections remain unverified.
- If the location is only an agency or office address, do not assign an energy region.
- If a state crosses multiple grid regions, do not force a single assignment.
- If a public data source is stale or lacks the required geographic granularity, mark the signal unknown.
- Do not initiate paid API use, paid data subscriptions, paid compute, external messages, form submissions, or production data changes.
- Do not describe a research brief as a guaranteed bid result, award, contract, sale, or procurement eligibility determination.
