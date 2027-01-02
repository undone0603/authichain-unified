# Official Source Registry — Regional Energy Procurement

Use these primary sources first. Verify each source and any boundary/version changes at the time of a customer brief.

## Procurement

- SAM.gov Contract Opportunities: https://sam.gov/opportunities
  - Public discovery of presolicitations, solicitations, award notices and other federal procurement notices.
- GSA SAM.gov Get Opportunities Public API: https://open.gsa.gov/api/get-opportunities-public-api/
  - Public API v2 supports notice ID, solicitation number, notice type, state/place of performance, ZIP, NAICS, response deadline and pagination.
  - An API key is required. The API provides the latest active notice version; active notices are updated daily and archived notices weekly.
  - Never embed the user's key in a public client, skill file, log, or evidence package.

## Petroleum and fuels

- EIA PADD definitions: https://www.eia.gov/dnav/pet/TblDefs/pet_pri_refoth_tbldef2.asp
- EIA PADD map: https://www.eia.gov/petroleum/marketing/monthly/pdf/paddmap.pdf
  - PADD 1 is subdivided into 1A, 1B and 1C. PADD 2 is the Midwest and includes Michigan. PADD is petroleum statistical geography, not proof of a physical route, supplier, capacity, or resilience dependency.

## Electricity

- FERC RTOs and ISOs: https://www.ferc.gov/power-sales-and-markets/rtos-and-isos
- FERC introductory guide to electricity markets: https://www.ferc.gov/introductory-guide-electricity-markets-regulated-federal-energy-regulatory-commission
- EIA Open Data: https://www.eia.gov/opendata/
  - Includes hourly electricity operating data such as balancing-authority demand, net generation and flows between electric systems; generation and capacity data also available.
  - EIA API is a free public service and requires registration. Bulk downloads do not require an API key.

## Data-source discipline

- Record the exact source URL, publisher, publication/effective date when available, retrieval timestamp, and source type.
- Record whether a regional assignment is stated directly, produced by an official crosswalk, inferred by the analyst, or unknown.
- For electricity, FERC RTO/ISO, EIA balancing authority, utility service territory, and interconnection authority are distinct layers. Never substitute one for another.
- Do not use any source that requires non-public access, controlled data, or credentials the user has not authorized.
