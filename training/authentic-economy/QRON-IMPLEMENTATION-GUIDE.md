# QRON Implementation Guide (Track G — Vertical Application)

> **Live Domain:** `https://qron.space` (verified HTTP `200`, 2026-12-28 UTC)
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. What Is Live vs. What Is Scaffolded (Verified From Source)

| Component | Path | Actual Status |
|---|---|---|
| **Live QRON Edge Worker** | `workers/qron-space/` | **LIVE** front-end & generation routes at `https://qron.space` (`/generate` per `docs/ESTATE.md`) |
| **Shared QRON Resolution Helper** | `workers/_shared/estate-qron-resolve.ts` (+ `.test.ts`) | Shared across estate workers (`qron-space`, `govchain-us`, etc.) |
| **Operator Registry MCP** | `mcp/manifest.json` (`v1.0.0`, stdio) | Read-only Postgres tools `verify_product` & `list_qrons`. Explicitly discloses: *"A row proves the id was registered; it does not inspect a physical product."* |
| **QRON Tokenomics Module** | `agentz/core/qron_tokenomics.py` (+ `agentz/tests/test_qron_tokenomics.py`) | Python module tested via pytest (see `EXECUTION-AND-VERIFICATION-REPORT.md`) |
| **Scaffolded Worker** | `workers/authichain-qron-provenance/STATUS.md` | **EXPLICITLY SCAFFOLDED — not deployed, not maintained** (226 LOC, decided 2026-04-27) |

## 2. Teaching Boundary: Presentation ≠ Verification

QRON is the **programmable visual & Living QR presentation layer**. A visually authentic QR image or fast scan experience **never** replaces:
- Issuer signature verification (`protocol/verifier.mjs`),
- JWKS key provenance & temporal validity,
- Revocation lookup (`/.well-known/revocation-list.json`), or
- Clone-burst analysis (`workers/gs1-resolver/src/clone.ts`).

## 3. Exercise
Inspect `workers/authichain-qron-provenance/STATUS.md` and `mcp/manifest.json`. Explain why training docs must verify `STATUS.md` before telling learners a worker directory is deployed in production.
