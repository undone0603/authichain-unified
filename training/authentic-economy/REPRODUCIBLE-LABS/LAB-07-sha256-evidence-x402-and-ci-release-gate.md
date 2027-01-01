# LAB-07 — SHA-256 Evidence Manifests, x402 Reconciliation & CI Release Gate (Scenarios #14, #15)

- **Objective:** Validate SHA-256 evidence manifests, catch tampered release SHAs, and prove synthetic/duplicate transfers never count as revenue.
- **Prerequisites:** Node.js 22+, Python 3.11+.
- **Sources:** `agentz/cloudflare-mcp/verify-release-evidence.mjs`, `scripts/x402-inbound-receipts.test.mjs`, `training/authentic-economy/15-provenance/validate_training_ecosystem.py`.
- **Setup & Run:**
  ```powershell
  python training/authentic-economy/15-provenance/validate_training_ecosystem.py
  node --test scripts/x402-inbound-receipts.test.mjs
  node agentz/cloudflare-mcp/verify-release-evidence.mjs training/authentic-economy/REPRODUCIBLE-LABS/fixtures/synthetic-release-evidence.json
  node agentz/cloudflare-mcp/verify-release-evidence.mjs training/authentic-economy/REPRODUCIBLE-LABS/fixtures/synthetic-release-evidence-tampered.json
  ```
- **Expected Output:** Validator `ok: true`, x402 **`13/13 PASS`**, positive fixture exit `0` (`"verified":true`), tampered fixture exit **`1`** (`AssertionError`).
- **Validation:** Also test `POST https://authichain.com/api/training/verify-exercise` (`type: "sha256_verify"`).
- **Cleanup:** None.
- **Instructor & Answer Key:** Hashes prove byte integrity only — never copyright clearance; valid transfers never prove delivery or external customer revenue (`$0.00` current).
