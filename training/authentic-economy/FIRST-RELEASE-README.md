# Authentic Economy Academy — First Release (`v1.0-draft`)

> **Status:** `DRAFT — INTERNAL REVIEW ONLY` (no external publication, outreach, licensing, or binding quotes without explicit founder approval).
> **Founder:** Zac Kietzman (Zachary Kietzman, DBA AuthiChain)
> **Canonical Source:** `undone0603/authichain-unified` @ `7e5aeb78f5852eab44aa4b79d24b63e6b04cde7e` (2026-12-28 UTC)
> **Discretionary Cost:** `$0.00` (all labs execute locally with free runtimes and synthetic fixtures)
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

---

## Quickstart (`$0`, Read-Only / Isolated)

```powershell
# 1. Validate ecosystem structure, 21-field dataset schema, cited paths, secrets, and SHA-256 checksums:
python training/authentic-economy/15-provenance/validate_training_ecosystem.py
python -m pytest -v training/authentic-economy/15-provenance/test_training_ecosystem.py

# 2. Run real repository verification suites (all $0, local):
npx vitest run protocol/verifier.test.mjs protocol/jws.test.mjs protocol/draft-record.test.mjs
node --experimental-strip-types workers/gs1-resolver/src/gs1.test.ts
node --experimental-strip-types workers/gs1-resolver/src/clone.test.ts
node --test agentz/cloudflare-mcp/scheduler-recovery.test.mjs
python -m pytest -v scripts/verification/test_gift_concierge_verifier.py agentz/tests/test_gift_concierge.py agentz/tests/test_gift_concierge_api.py
python -m pytest -q agentz/tests/test_qron_tokenomics.py agentz/tests/test_govchain_grant_proposal.py agentz/tests/test_a2a_client.py agentz/tests/test_a2a_evidence.py
node --test scripts/x402-inbound-receipts.test.mjs
node agentz/cloudflare-mcp/verify-release-evidence.mjs training/authentic-economy/REPRODUCIBLE-LABS/fixtures/synthetic-release-evidence.json
```

**AI-Agent Entry Points:**
- Curriculum graph: [`00-foundations/curriculum.json`](00-foundations/curriculum.json)
- Manifest & checksums: [`DATASET-MANIFEST.json`](DATASET-MANIFEST.json) & [`15-provenance/CHECKSUMS.sha256`](15-provenance/CHECKSUMS.sha256)
- Provenance-tracked JSONL (15 records, 21 fields): [`12-datasets/dataset.jsonl`](12-datasets/dataset.jsonl)

## 21 Root Deliverables

1. `FIRST-RELEASE-README.md` — Release entry point & `$0` quickstart
2. `MASTER-SOURCE-INVENTORY.md` — Repos, live domains, `docs/ESTATE.md`, `docs/NETWORK.md`, inaccessible SaaS table
3. `REPOSITORY-ARCHITECTURE-GUIDE.md` — Actual repo layout & historical supersession analysis
4. `AUTHENTIC-ECONOMY-FOUNDATIONS.md` — Track A / Module 1 (6-step flow + Two-Rail + 7 evidence states)
5. `AUTHICHAIN-DEVELOPER-COURSE.md` — Track B / Module 2 (`protocol/`, GS1, JWKS, revocation, `mcp/`)
6. `QRON-IMPLEMENTATION-GUIDE.md` — Track G: QRON (`workers/qron-space` vs scaffolded `authichain-qron-provenance`)
7. `GOVCHAIN-CASE-STUDY.md` — Track G: GovChain (`workers/govchain-us` vs `gov.py` simulation stub)
8. `STRAINCHAIN-CASE-STUDY.md` — Track G: StrainChain (`workers/strainchain-io` vs `strain.py` mock labs)
9. `AGENTZ-OPERATOR-COURSE.md` — Track C / Modules 3 & 10 (workflows, leases, replay, conflict precedence)
10. `MCP-A2A-PRACTITIONER-GUIDE.md` — Track D / Module 4 (`server.json`, `mcp/manifest.json`, A2A, `CONF-005`)
11. `TRUST-AND-SECURITY-ENGINEERING.md` — Track E / Module 5 (Zero Trust, `CONF-006`, PQC, SBOM, Dependabot)
12. `GIFT-CONCIERGE-CASE-STUDY.md` — Track F / Module 7 (10/10 matrix, `PR #3037`, open `PR #3038`)
13. `ENGINEERING-ACHIEVEMENTS-CASEBOOK.md` — 8 real historical 14-section case studies
14. `REPRODUCIBLE-LABS/` — 7 lab guides covering all **14 required scenarios** + synthetic fixtures
15. `DATASET-MANIFEST.json` — Machine-readable manifest & SHA-256 digests
16. `DATASET-RIGHTS-REGISTER.md` — 10-check source classification & 9 non-interchangeable permissions
17. `DATASET-PROVENANCE.md` — Lineage, transformation log, version history, integrity-vs-rights rule
18. `COMMERCIAL-PRODUCT-CATALOG.md` — Buyer-oriented ladder (hypotheses; `$250` kit ≠ `$250` service)
19. `LICENSING-BOUNDARIES.md` — Draft licensing framework (`NOT LEGAL ADVICE`)
20. `FREE-TO-PAID-LEARNING-PATH.md` — Free-to-enterprise progression
21. `EXECUTION-AND-VERIFICATION-REPORT.md` — Observed verification outputs, gaps, readiness, next action

## Honesty Disclosures

- **Verified settled external revenue:** **`$0.00`**.
- **Self-tests ≠ independent verification:** Every local run sets `independent_verification: false`.
- **No government/security certification claimed:** No NSA, CISA, NIST, FedRAMP, SOC 2, FIPS 140-3, or CNSA 2.0 certification.
- **Hashes ≠ legal clearance:** SHA-256 digests prove byte integrity relative to a reference only.
