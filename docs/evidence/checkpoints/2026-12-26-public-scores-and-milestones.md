# Public score and milestone checkpoint — 2026-12-26

- **ID:** 2026-12-26/public-scores-and-milestones/01
- **Captured:** 2026-12-26 10:34:32 America/New_York (15:34:32 UTC)
- **Repository main:** a665408b735feb1f9b0e693ebecced916c23eae7
- **Status:** Evidence captured; detached OpenTimestamps proof is **pending**, not claimed.
- **Scope:** Public Kin Score, Agent Readiness, Glama TDQS/health, the live OpenAPI surface, and A2A signer release gates.

## Current external score snapshots

| Evaluator | Latest observed value | Evaluator's score date | Evidence boundary |
|---|---:|---|---|
| APIs.io / Kin Score | 25.9/100, Emerging | 2026-12-20, rubric 0.42.1 | Latest structured badge retrieved; predates rubric 0.43.0 and today's live OpenAPI observation. |
| APIs.io / Agent Readiness | 16/100, Agent-Aware | 2026-12-20, rubric 0.42.1 | Same badge snapshot; no points from the 0.43.0 dimensions have yet been confirmed. |
| Glama / TDQS | 3.9/5.0 across 11 tools | 2026-12-25 19:25 | Fresh page scrape; scores tool-definition quality, not Kin Score or runtime correctness. |
| Glama / public health | Healthy; 100.0% uptime over preceding 24h | Last tested 2026-12-26 09:18 | External directory health observation; not a paid-call or fulfillment test. |

**Freshness warning:** the APIs.io HTML provider page and a cached Glama page returned older score snapshots in separate retrievals. The machine-readable APIs.io badge and the more recent Glama scrape are recorded above, but both should be checked again after the external indexes refresh. Do not combine scores from different dates or rubric versions.

## Kin Score 0.43.0 re-score candidate

The published Kin Score rubric changed to **0.43.0 on 2026-12-21**. It added two Agent Readiness dimensions:

1. **Per-Operation Cost** — 2 points, with machine-readable price/cost data on at least half of the provider's OpenAPI operations.
2. **Standard Rate-Limit Headers** — 2 points, with IETF RateLimit or RateLimit-Policy declared on at least one operation.

A fresh parse of [AuthiChain's live OpenAPI 3.1.0](https://authichain.com/openapi.json) on 2026-12-26 found:

- **15** operations in the document.
- **10/15** operations with a numeric or numeric-string value in their x-payment-info.price structure, including fixed, dynamic and per-plan pricing.
- **4/15** operations declaring the IETF RateLimit and/or RateLimit-Policy response headers.

Those figures meet the published coverage predicates for the two 0.43.0 dimensions **at the contract level**. They are candidate evidence only; no API Evangelist re-score has confirmed that points were awarded. The live spec, not a source-code comment or test fixture, was inspected.

Additional first-party discovery artifacts observed:

- [APIs.yml](https://authichain.com/apis.yml), modified 2026-12-22.
- [RFC 9727 API Catalog](https://authichain.com/.well-known/api-catalog).
- [API Onboarding Descriptor](https://authichain.com/.well-known/api-onboarding).
- [OpenAPI 3.1](https://authichain.com/openapi.json).

The key score issue is now a **freshness and ingestion question**: the structured badge still reports 0.42.1 from December 20, and the public provider HTML has an even older snapshot. Ask for a free re-check against the current first-party artifacts. Do not purchase scoring or claim unearned points.

## Glama quality findings

The latest observed Glama tool-definition score is **3.9/5.0** across 11 tools:

- Disambiguation: **3/5** — verification/lookup and quote tools still require clearer intent selection.
- Naming consistency: **4/5** — readable snake_case, with some legacy naming variation.
- Tool count: **5/5** — current surface size is appropriate; do not add tools just to inflate a count.
- Completeness: **3/5** — the MCP surface is intentionally read/verify/quote-oriented; issuance, registration, purchase and production mutation are not exposed.

The connector was ownership-verified and reported healthy at the last external test. Improvement should focus on clearer tool routing and complete schemas/descriptions, not exposing unsafe write tools. Preserve the deliberate read-only boundary and human authorization for purchases.

## A2A signing milestone: staging only

[PR #3005](https://github.com/undone0603/authichain-unified/pull/3005) records an offline A2A Agent Card signer abstraction and a separate verifier:

- Staging Card SHA-256: 64569a88e972576b42e0fcee3f0b4989ccc731a23562ab6998a44ad1c3995f4e
- Staging JWKS SHA-256: 8c33b0ccbf5555869425fc5a7006f7b839ca0e643548afdfacb1b15fa0d624bb
- A Node/WebCrypto signer and Python verifier reportedly checked loopback-staged bytes.

**Boundary:** this is staging-only, owner-reported evidence. The production Agent Card remains unsigned as described in the PR; the new public JWK is not deployed, no worker secret was provisioned, and no production deployment occurred. AGENT_CARD_PRODUCTION_SIGNING_ENABLED = false remains a release gate. Do not merge or deploy the live signer on the strength of the staging result alone.

## Ranking objective

**Target: #1 on relevant public scoreboards.** This is an objective, not an achieved rank or a guaranteed result. Benchmark within the same evaluator, rubric version and leaderboard cohort. Kin Score measures public API artifact completeness, not popularity, revenue, product truth, certification or security. Do not use redundant tools, fabricated verification claims, hidden side effects or misleading metadata to chase a leaderboard.

## Cryptographic timestamp state

This checkpoint is **not yet cryptographically timestamped**. No detached .ots file was generated in this execution, because the execution environment could not reach the public OpenTimestamps calendars. A GitHub commit timestamp is not a substitute.

Follow the append-only procedure in the folder README: stamp the finalized JSON record with OpenTimestamps, commit the detached proof, then upgrade and verify it after Bitcoin confirmation. Only then update a subsequent checkpoint to anchored_and_verified, including the proof digest and verification details.

## Next evidence-producing actions

1. Request a **free APIs.io re-score** and ask the catalog owner to ingest the current first-party OpenAPI, APIs.yml, API Catalog and onboarding descriptor.
2. Re-check the Kin badge after the next scoring run; record the returned rubric version, date, facets and readiness dimensions.
3. Improve Glama tool disambiguation and documentation while retaining the read-only/quote-only boundary; re-inspect after the listing refresh.
4. Keep A2A production signing disabled until the separately provisioned public key is published and an independent verifier checks the actual production-served Agent Card and JWKS bytes.
5. Cryptographically timestamp this checkpoint with a detached OpenTimestamps proof and retain the upgraded proof alongside the record.

No revenue, buyer acceptance, production signing, production deployment or independent production verification is claimed in this checkpoint.
