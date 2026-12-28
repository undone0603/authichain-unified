# Trust and Security Engineering (Track E / Module 5)

> **Non-Certification Notice:** No NSA, CISA, NIST, FedRAMP, SOC 2, FIPS 140-3 CMVP, or CNSA 2.0 approval, certification, or endorsement is claimed.
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## 1. Zero Trust & Secret Hygiene

- **Remediated:** `agentz/core/health.py` (`PR #3034`) & `agentz/core/pulse.py` (`PR #3035`) switched to anon keys + bounded timeouts.
- **Open gap (`CONF-006`):** `credentials.py:44,267`, `billing_webhook.py:35`, `main.py:65`, `governor.py:481`, `grants_pipeline.py:32` still reference `supabase_service_key`.
- **DO isolate caching incident (`7c21ab7b`):** After uploading `SIGNAL_RECEIPT_PRIVATE_JWK` via BOM-free UTF-8 `wrangler secret bulk`, `jwks.json` stayed `{"keys": []}` until `wrangler deploy --keep-vars` recycled the `SignalShop` DO isolate. Lesson: verify live output post-rotation; never print private keys.
- **Historical hygiene note (`docs/NETWORK.md`):** Historical local backup filenames flagged for owner review/rotation are referenced only by remediation policy — **zero secret values are reproduced here**.

## 2. Cryptographic Inventory & Supply Chain

- **Live classical signing:** Ed25519 (`EdDSA`) on `authichain-com` and `authichain-signal` (`kid: HVBG77jtNtuoWeVToc80peLvs0-VBRb4zxDjRh5I0Pc`); ECDSA P-256 fallback; secp256k1 EIP-191; SHA-256 / HMAC-SHA256.
- **PQC status:** Live `/trust` reports `quantum_safe: false` (offline ML-DSA-87 PR `#3012` is not deployed live; **no CNSA 2.0 claim**).
- **Dependabot (observed on push):** **`796` alerts** (`24` critical, `308` high, `392` moderate, `72` low), incl. `pip:orjson`, `npm:vite`, `npm:cross-spawn`.
- **2026 CycloneDX 1.6 SBOM:** Open Draft **PR `#3036`** (`7b4f2dc18`; `174` direct components; `ci/circleci: quality` currently failing; transitive visibility incomplete).
- **CI backbone:** GitHub Actions hosted runners billing-locked; CircleCI + AppVeyor run green.
