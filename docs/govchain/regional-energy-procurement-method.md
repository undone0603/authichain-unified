# GovChain Regional Energy Procurement — Method and Data Contract

**Status:** Proposed capability specification; not deployed.  
**Owner:** AuthiChain / GovChain.  
**Scope:** Public-source enrichment of existing federal procurement notices.  
**Guardrail:** Regional context supplements—not replaces—NAICS, PSC, procurement fit, contracting eligibility, and official solicitation review.

## 1. Problem

NAICS and PSC are procurement classification systems. They do not tell a buyer where fuel is produced, refined, stored, delivered, or consumed; which electricity market or balancing authority serves a facility; or which pipeline or transmission region is relevant. GovChain should preserve procurement classification and add independently sourced regional energy context.

## 2. Regional frameworks

| Energy domain | Primary regional framework | Secondary context | Forbidden shortcut |
|---|---|---|---|
| Petroleum / refined fuels | EIA PADD / sub-PADD where sufficiently granular | EIA regional production, stocks, imports, movements, refinery data | Do not assign PADD from vendor or contracting-office address |
| Electricity | FERC RTO/ISO context plus EIA balancing authority; utility service territory/interconnection source where available | Plant/facility generation, demand and interregional flow statistics | Do not treat a whole state as one RTO or imply interconnection availability |
| Natural gas | Named pipeline, tariff/market zone, receipt/delivery point | EIA regional production, storage and flows | Do not assume one pipeline serves an entire state |
| Mixed energy site | Independent per-domain regional records | Asset-specific public records | Do not collapse fuel, power and gas into one region |

PADD is a petroleum statistics geography. EIA identifies Michigan as part of PADD 2 (Midwest). FERC publishes current RTO/ISO context; EIA publishes electricity data including balancing-authority operating data. The crosswalk must preserve the framework name and version instead of storing a generic region label.

## 3. Proposed enrichment record

This is a logical data contract, not a migration or live table.

```json
{
  "notice_id": "SAM.gov notice identifier",
  "energy_domain": "petroleum_fuels | electricity | natural_gas | mixed | other",
  "asset_role": "production | generation | transmission | storage | terminal | delivery | installation | services | program_assurance",
  "location_type": "place_of_performance | delivery_point | installation | named_asset | route | office | vendor",
  "location_text": "Verbatim public notice location",
  "location_source_url": "https://...",
  "location_source_type": "official_notice | official_attachment | agency_page | secondary",
  "region_framework": "EIA_PADD | FERC_RTO_ISO | EIA_BALANCING_AUTHORITY | UTILITY_TERRITORY | GAS_PIPELINE_ZONE | NONE",
  "region_code": "PADD2 | MISO | PJM | ...",
  "region_name": "Human-readable name",
  "crosswalk_method": "direct | official_geospatial_overlay | official_state_crosswalk | analyst_inference",
  "confidence": "direct | crosswalked | inferred | unknown",
  "effective_at": "ISO-8601 or null",
  "retrieved_at": "ISO-8601",
  "source_url": "https://...",
  "source_publisher": "EIA / FERC / agency / operator",
  "source_digest": "sha256:... or null",
  "limitations": ["..."],
  "review_status": "unreviewed | reviewed | blocked | superseded"
}
```

### Required rules

- Keep office location and performance location in separate records.
- A notice may have multiple site or delivery records.
- Multiple region assignments are allowed when the asset spans boundaries or the source supports multiple locations.
- Unknown location is a valid value and should be visible.
- Every mapped region must have source URL, retrieval time, framework, and crosswalk method.
- Preserve historical source observations; do not silently overwrite a past region assignment when boundaries or source data change.
- Do not store third-party contact PII in the regional enrichment object.
- Keep the base opportunity table and public read view unchanged until security review and migration planning are complete.

## 4. Procurement fit and regional context remain independent

Suggested output dimensions (not yet production scores):
1. Existing GovChain fit score — untouched.
2. Energy relevance — explicit / inferred / unclear.
3. Geographic resolution — exact facility / delivery points / state / national / unknown.
4. Regional evidence — direct / official crosswalk / secondary / inference / unknown.
5. Source freshness — retrieved time and source effective date.
6. Qualification blockers — deadline, set-aside, vehicle, key-personnel, clearance, registration, and attachment access.

No composite score is proposed until labelled historical examples are validated. Unknown fields must not count as a positive match.

## 5. Source register

| Source | Use | Limits |
|---|---|---|
| SAM.gov public notice/API | Notice, type, dates, NAICS, set-aside, place of performance, public resource links | Public API requires key; API provides current active notice version; attachments may be gated |
| EIA PADD definitions | Petroleum-district crosswalk | Statistical district; not physical route proof |
| EIA Open Data | Petroleum, natural gas, electricity; hourly balancing-authority operations | API requires registration; bulk data download does not require API key |
| FERC RTO/ISO | Official wholesale market operator context | Not equal to utility service territory or interconnection capacity |
| Local utility / ISO / pipeline operator | Facility or route-specific context | Use only when the named facility/territory/route is verified |

## 6. Privacy and publication

- Store internal source metadata and confidence separately from buyer-facing summaries.
- Do not expose contact_email, raw SAM payload, private evidence, CUI, internal scoring rationale, or private proposal data through public views.
- Any public read view must use an explicit allowlist, RLS/security review, and tests. Never use `select *` against a public view.
- User-supplied proprietary evidence remains private and is excluded from public training/examples unless separately authorized.

## 7. Definition of done for an implementation

- The taxonomy and source registry are implemented.
- State/PADD crosswalk tests include PADD 1 subdistrict caution and all PADD 2 states.
- Test cases verify an agency office address is not mistaken for place of performance.
- Test cases verify a multi-site notice can return multiple regions.
- Test cases verify grid region and PADD are never conflated.
- Missing/ambiguous geography returns `unknown`.
- Source URL, retrieved_at, confidence and limitation fields survive round-trip.
- Public-view security review confirms no sensitive columns are exposed.
- Current data is ingested and sample records independently reviewed.
- Production deployment occurs only after tests, migration review and owner authorization.
