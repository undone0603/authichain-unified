# StrainChain Case Study (Track G — Vertical Application)

> **Live Domain:** `https://strainchain.io` (verified HTTP `200`, 2026-12-28 UTC)
> **Regulatory Notice:** Provenance records stored by StrainChain are **NOT** independent laboratory certification, state-agency approval, or product-safety guarantees.
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. What Actually Exists in Source

| Component | Path | Actual Status |
|---|---|---|
| **StrainChain Edge Worker** | `workers/strainchain-io/` (`src/`, `wrangler.toml`) | **LIVE** at `https://strainchain.io` (`/onboard` per `docs/ESTATE.md`) |
| **StrainChain Python Agent** | `agentz/core/strain.py` (92 lines) | `register_strain_identity()` writes cannabis metadata (`thc_content`, `terpene_profile`, `lab_results_url`) to Supabase `products`; `generate_golden_batch_narrative()` uses LLM copywriting; **`get_mock_lab_results()` returns hardcoded mock values** (`THC 24.5%`, `https://strainchain.io/labs/verify/12345`) |

## 2. Critical Engineering Lesson

**Provenance record ≠ Laboratory or regulatory certification.**
- Storing a `lab_results_url` string or generating an LLM sensory narrative (`Master Grower` copy) does **not** verify that an accredited lab tested that physical jar, nor does it validate jurisdiction-specific compliance.
- Learners must clearly separate: (a) marketing/narrative copy, (b) self-reported batch metadata, (c) cryptographic integrity of the record, and (d) independent accredited laboratory testing.

## 3. Exercise
Read `agentz/core/strain.py` and classify each field in `metadata` as *narrative*, *self-reported claim*, *external link needing verification*, or *mock fixture*.
