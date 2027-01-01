# Instructor Guide & Answer Keys (Tracks A–G, Labs 1–7, Capstone)

> **Status:** `v1.0-draft` | **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

## Key Misconceptions to Correct
1. Green CI merge ≠ reachable live route (`PR #3031` → `PR #3033`).
2. SHA-256 hash ≠ ownership, copyright clearance, or legal permission.
3. Self-test ≠ independent verification (`independent_verification: false`).
4. On-chain USDC transfer ≠ customer independence or fulfilled delivery (`LAB-07` / `x402-inbound-receipts`).
5. Advisory NSA/CISA guidance ≠ certification or accreditation.
6. Simulation stubs (`gov.py:verify_grant_proposal()`, `strain.py:get_mock_lab_results()`) ≠ live compliance/lab verification.

## Answer Keys Summary
- **Track A / M1:** Separate authority, scope, execution, evidence, and independent verifier across all 7 states.
- **Track B / M2 (`LAB-01`, `LAB-02`):** Resolution parses URI/linkset; verification checks signature/expiry/revocation; registration ≠ physical authenticity; `not_found` is neutral.
- **Track C / M3 & M10 (`LAB-05`):** SQL `CHECK(authorization_class IN ('read_only_public'))` blocks writes; `0003` recovers legacy rows once w/ `outcome='unknown'`; resolve safe conflicts autonomously, escalate protected actions.
- **Track D / M4 (`LAB-03`, `LAB-04`):** Discovery ≠ execution permission; separate hosted `/mcp` (`v1.5.0`) vs stdio `mcp/manifest.json` (`v1.0.0`); isolate vendored `CONF-005`.
- **Track E / M5:** Anon keys w/ bounded timeouts for read-only probes (`health.py`/`pulse.py`); mediate write paths (`CONF-006`) without blind deletion; recycle DOs after secret changes (`7c21ab7b`).
- **Track F / M7 & M8 (`LAB-06`, `LAB-07`):** Exact approval binds all material fields; `+$0.01`/swap/revocation fail closed; `(tx, log_index)` dedup; synthetic ≠ revenue.
- **Track G (QRON / GovChain / StrainChain):** Check `STATUS.md`, separate stubs/mock data from live verification, never claim agency/lab certification.
- **Capstone:** All 10 steps at `$0`, zero producer imports in verifier, 3 negative controls `FAIL`, canonical `bundle_sha256` matched.
