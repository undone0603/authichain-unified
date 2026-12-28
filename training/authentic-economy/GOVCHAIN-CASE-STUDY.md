# GovChain Case Study (Track G — Vertical Application)

> **Live Domain:** `https://govchain.us` (verified HTTP `200`, 2026-12-28 UTC)
> **Non-Endorsement Notice:** GovChain does **NOT** claim government adoption, agency ATO, FedRAMP authorization, or procurement acceptance.
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. What Actually Exists in Source

| Component | Path | Actual Status |
|---|---|---|
| **GovChain Edge Worker** | `workers/govchain-us/src/index.ts` (2,570 lines), `gov-gift.ts`, `nft-metadata.ts`, `supabase.ts`, `routing.test.ts` | **LIVE** at `https://govchain.us` (federal contract intelligence, onboarding `/onboard`, shared estate discovery/verify/MCP/x402 helpers) |
| **Grant Proposal Test Suite** | `agentz/tests/test_govchain_grant_proposal.py` | Verified in pytest run (included in 27/27 QRON/GovChain/A2A batch) |
| **GovChain Python Agent** | `agentz/core/gov.py` | `register_public_project()` inserts metadata + anchors via `BlockchainAgent`; **`verify_grant_proposal()` is a SIMULATION STUB** returning hardcoded `{"verified": True, "confidence": 98.5, "timestamp": "ISO8601-NOW"}` |

## 2. Critical Engineering Lesson

Never present a simulation stub (`verify_grant_proposal()`) as a live verification engine or government compliance proof. Real procurement readiness (e.g., pending DoD Tradewinds portal submission prior to Dec 31, 2026 12:00 PM ET) requires **verifiable source evidence, honest disclosure of stub/prototype paths, and zero fabricated agency endorsements**.

## 3. Exercise
Read `agentz/core/gov.py` lines 48–58 and list 4 defects that make `verify_grant_proposal()` unsuitable for production verification (hardcoded boolean, fake confidence score, literal `"ISO8601-NOW"` timestamp, zero input validation/evidence hashing).
