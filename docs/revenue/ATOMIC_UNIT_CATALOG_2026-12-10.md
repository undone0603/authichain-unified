# Atomic revenue units — market evidence and tests

**As of:** 2026-12-10 · **Status:** price hypotheses only; no live price changed.  
**Atomic unit definition:** small repeatable work with defined inputs, output, price, acceptance test, source evidence and stop condition.

## Findings

### Agent-facing API market: transactions exist, but are concentrated
AgentMarketIndex's 2026-12-10 snapshot reported 3,413,344 platform-reported x402 calls across 140,569 listings over 30 days; $104,549.35 at provider list prices. Its methodology explicitly says it reads platform counters and list prices, not payments; verified earnings are unknown. Ten endpoints account for 86.1% of calls and one endpoint 53.7%. Only 44.9% of the catalogue had call-count data. It reported 82,030 MCP servers but only 125 measured MCP calls. Source: https://agentmarketindex.com/reports/2026-12

Tanod reported a $0.003 median Coinbase Bazaar call price for week 49 (Nov 30–Dec 6, 2026). Source: https://tanod.dev/reports/weekly/2026-W49.html. A separate ChainReport snapshot (Dec 10) also reports a long tail dominated by one-payer endpoints, but its endpoint counts differ from AgentMarketIndex: https://chainreport.co/agent-economy/. These are directory/market trackers, not AuthiChain transaction records.

**Implications:** directories are not customers; MCP listing presence alone is weak monetization evidence; x402 is the stronger per-call transaction rail. At $0.05, AuthiChain's historical verify price is ~16.7x a $0.003 median and needs a demonstrably better result. Keep the $0.05 premium only for enhanced evidence; consider a separate $0.01–$0.02 read-only discovery/lookup unit as a controlled pricing hypothesis, not a production change.

### Battery Passport: recurring records, commoditized software layer
The European Commission says the passport duty starts 2027-02-18 for relevant EV, LMT, and industrial batteries over 2 kWh. Its FAQ distinguishes day-one, conditional, and later data points; not every field is mandatory on day one. A responsible operator may authorize another operator in writing to create/update passport data, but ultimate responsibility remains with the responsible economic operator. Sources:
- https://single-market-economy.ec.europa.eu/single-market/digital-product-passport/eu-digital-product-passport-faq-batteries_en
- https://eur-lex.europa.eu/eli/reg/2023/1542/oj

Published competitor price examples:
- Digital Battery Pass lists €59/month for up to 500 passports/year, €139/month for 2,000, €429/month for 25,000, and €0.04 per additional passport: https://digitalbatterypass.eu/pricing.html
- Stele Passport lists €2.50 per battery plus €1/year hosting in its August 2026 pricing comparison: https://stele-passport.eu/cost

These are vendor-published offers, not proof of realized sales or identical scope. Passport creation/hosting is being commoditized. Sell exception work—missing source, wrong identifier, stale document, unsupported value, absent supplier authorization, or broken predecessor/successor lineage—not the cheapest registry/passport generator.

### ITAD: asset-level evidence is a buyer requirement
IAITAM's vendor-evaluation guide describes serial-number-bearing certificates of recycling/data destruction and audit/settlement data including manufacturer, model, serial, asset tag, weight and resale value: https://iaitam.org/wp-content/uploads/2023/12/Must_Ask_Questions_ITAD_digital.pdf

NIST SP 800-88 Rev. 2 is the current media-sanitization guideline, finalized 2025-09-26 and superseding Rev. 1: https://csrc.nist.gov/pubs/sp/800/88/r2/final. This supports a repeatable evidence-review problem, not a claim that AuthiChain sanitizes media or certifies a vendor.

## Atomic offer catalogue

Prices are tests, not verified market rates. Obtain a paid sample order before building volume.

| Unit | Output and acceptance | Test price | Volume path |
|---|---|---:|---|
| ITAD asset evidence row | One asset row: serial/model/asset-tag match, custody, certificate, downstream disposition, resale/recovery. Output is pass / exception / unknown with source refs. Buyer can replay evidence. | $5–$15 routine; $25–$50 human exception | 100 routine rows = $500–$1,500 gross. |
| Device-return case packet | One historical return with cross-source match, exception narrative, and hash manifest; operations reviewer accepts packet. | $75–$150 complex case | 10-case pilot $950–$1,500; recurring batches. |
| Downstream batch reconciliation | One incoming lot to downstream certificate/settlement crosswalk; every in-scope row accounted for or flagged unknown. | $150–$300 per batch | Ten-batch subcontract $1,500–$2,500, depending on scope/source quality. |
| Battery data-gap review | One model/sample passport: applicability, source, identifier, document validity, authorization, lineage, and gaps. Data owner accepts map. | $49–$99 per sample | 10 samples $490–$990; expand to $950–$2,500 engagement. |
| GovChain procurement record | One official issuer/solicitation with URL, dates, eligibility/set-aside, NAICS/PSC if published, prime/subcontract path, fit score, unknowns. Buyer validates source/fit. | $15–$40 per qualified record; ten-record minimum | Weekly watchlist; buyer demand still unconfirmed. |
| Read-only MCP/x402 verify | One machine-readable result with exact verdict, issuer scope, evidence refs and limitations; caller validates schema/replay. | $0.01–$0.02 entry hypothesis; $0.05 enhanced | Requires external repeat callers, efficient delivery, and transaction proof. |
| Signal discovery/pass | One read-only discovery request or bounded 60-minute pass with explicit limits. | Existing concept $0.01 request / $0.10 pass | Measure unique paying agents and repeat purchases, not requests/quotes. |

## Gross unit arithmetic (not forecasts)

| Price | Units for $1,000 gross/day | Units for $4,000 gross/day |
|---:|---:|---:|
| $0.01 | 100,000 | 400,000 |
| $0.02 | 50,000 | 200,000 |
| $0.05 | 20,000 | 80,000 |
| $10 | 100 | 400 |
| $25 | 40 | 160 |
| $150 | 7 | 27 |

These figures exclude payment fees, refunds, tax, labor, rework, nonpayment, delivery capacity, and acquisition cost. At a micro-call price, $4,000/day requires extreme call volume; a repeat B2B batch is the nearer initial cash path.

## Execution order
1. Close I.T. Refresh's signed, paid ten-batch QA subcontract first; Blue Star remains alternate. Re-check inbox before any follow-up and suppress anyone who replied.
2. Use one buyer-authorized historical case as the specimen; measure reviewer minutes, exception rates, mismatch detection, and buyer acceptance.
3. Turn it into monthly minimum plus per-unit overage only after a buyer accepts the pilot and repeat volume exists.
4. In parallel, acquire a battery maker/importer/LMT data owner for one paid gap-map sample. Do not assert every data point is mandatory in Feb 2027.
5. Test one low-price read-only x402 endpoint separately from the enhanced verify service; track unique external wallets, second paid call, settlement, refund, and per-call cost. No feature or price change before approval.
6. Create a ten-record GovChain sample only when a buyer agrees to pay for that exact pack.
7. Do not rely on generic click-task platforms or the previously selected Taskmarket bounty while the legal bundle remains draft and the submit path can charge a fee.

## Scale gates
Require repeat buyer need, paid acceptance rate, unique external payers, repeat-payer rate, settled amount per SKU/currency, reviewer minutes/unit, exception/rework rate, buyer acceptance time, and renewal/expansion. Stop if a unit needs unapproved spend, lacks a lawful data source, cannot be independently checked, is mistaken for certification, or cannot cover labor and delivery risk.

