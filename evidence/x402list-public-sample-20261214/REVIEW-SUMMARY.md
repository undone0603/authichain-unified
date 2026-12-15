# x402 List public 25-record sample review

**Batch:** `x402list-public-sample-20261214`  
**Captured:** 2026-12-15 01:09:35 UTC (2026-12-14 8:09:35 PM Eastern)  
**Source:** x402 List public service-detail API; CC BY 4.0  
**Validation profile:** `x402-list-service-detail-v1`

## Result

- **25 of 25** individual service-detail GET requests returned HTTP 200.
- **0** HTTP/fetch exceptions.
- **0** profile/schema/provenance findings across the 25 responses.
- **25 of 25** returned service slugs matched the requested manifest IDs.
- **25 of 25** had endpoint counts matching the number of active endpoints in the payload; **196** active endpoints in aggregate.
- **25 of 25** directory entries reported `status=online`, `payment_ready=true`, and `verified=false`.
- Source provenance: **18** `imported:bazaar`, **6** `submitted`, **1** `imported:x402scan`.

## Main evidence observation

The dominant signal is the separation between `payment_ready` and `verified`. The directory reported a currently payment-ready challenge for all 25 entries, but marked none of them verified. Per the source API specification, these fields have different meanings: `payment_ready` is a time-decaying valid 402/readiness signal, whereas `verified` represents evidence of a paid probe that settled and delivered. A readiness flag must not be represented as proof of a successful paid delivery. Imported sources identify index provenance and are not operator endorsements.

The directory also reported 24-hour uptime of 100% for all 25 entries. Those are **directory-reported values**, not independent uptime measurements made by this read-only capture. The runner did not call any listed service endpoint and did not issue a paid probe.

## Per-record snapshot

All rows below share the common directory-reported flags `online / payment_ready=true / verified=false`. Endpoint counts and minimum prices are reproduced from the public detail responses; prices are directory fields, not independently tested charges.

| Service | Listing source | Active endpoints | Directory min price (USD) |
|---|---|---:|---:|
| TBS Weather & Climate API | imported:bazaar | 1 | 0.002 |
| Agent Data Tools | submitted | 12 | 0.002 |
| keyring-agent | imported:bazaar | 6 | 0 |
| X Pay | imported:bazaar | 14 | 0.005 |
| AX1 Console | imported:bazaar | 1 | 0.02 |
| CheapTokens | imported:bazaar | 1 | 5 |
| claw402 | imported:x402scan | 10 | 0.002 |
| Blockchain IQ | submitted | 51 | 0.01 |
| Oblique Markets | submitted | 3 | 0.002 |
| Bitrefill | imported:bazaar | 8 | 0.001 |
| glim.sh | imported:bazaar | 15 | 0.001 |
| Clash of Coins Checkout | imported:bazaar | 2 | 0.001 |
| OneSource | imported:bazaar | 10 | 0.001 |
| Venice AI | submitted | 1 | 10 |
| Nansen | submitted | 3 | 0.01 |
| Exa | submitted | 1 | 0.007 |
| Federal Spending Trend | imported:bazaar | 7 | 0.005 |
| Sift Web Tools | imported:bazaar | 10 | 0.004 |
| x4o2 FOMO Data | imported:bazaar | 10 | 0.001 |
| Agentic Reservations | imported:bazaar | 3 | 0.01 |
| Artillerist Wallet Test | imported:bazaar | 7 | 0.001 |
| Base gas price | imported:bazaar | 1 | 0.002 |
| hyperextend | imported:bazaar | 7 | 0.001 |
| ASIN402 | imported:bazaar | 10 | 0.005 |
| Crypto Data Agent | imported:bazaar | 2 | 0.002 |

## Reproduction and integrity

The complete package includes the exact raw response body for each record, the manifest, scope, delivery report, JSONL copy, exception report, acceptance request, CC BY 4.0 attribution, `evidence_manifest.json`, and `SHA256SUMS`. The package verifier passed with 25 records, 25 successes, 0 exceptions, and a valid 33-file inventory.

- **ZIP SHA-256:** `465574d68dc95c8b2f843baad9eb611618003119a5f899fc53e199a237638c20`
- **Source code commit:** `9f90bc2ea10799d4390cde68cbfe16befd65a4b9`
- **Workflow run:** [49435646580](https://github.com/undone0603/authichain-unified/actions/runs/49435646580)
- **Archive:** [package.zip](package.zip)
- **Detailed report:** [package/delivery-report.json](package/delivery-report.json)
- **Exceptions:** [package/exceptions.json](package/exceptions.json)
- **Source API specification:** https://x402-list.com/api/v1/openapi.json

Attribution: **Data: x402-list.com (CC BY 4.0)**.

## Acceptance boundary

This is a live public-data capture and format/provenance review, **not** proof that any listed service completed a paid x402 request, not a customer delivery, and not independent acceptance. `independent_acceptance=not_performed`; recipient acceptance has not been provided; no independent evaluator signed a receipt. No API writes, wallet actions, paid probes, x402 transactions, checkout activation, or payment occurred. The $75 offer remains disabled pending separate recipient acceptance, genuinely independent evaluator consent and signature, durable replay verification, owner authorization, and release approval.
