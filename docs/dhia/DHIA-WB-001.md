# DHIA-WB-001 — Wayback historical commitment verification

**Status:** research prototype. Local evidence checks pass; independent acceptance is **BLOCKED**.  
**Observed:** 2026-12-10 UTC date.

## Question

Can a historical public commitment be retrieved from the Wayback Machine today, tied to its archived publication context, and compared with later outcome evidence without broadening the original metric?

## Historical source

- Publisher: Google.
- Author as displayed by publisher: Urs Hölzle, Senior Vice President, Technical Infrastructure.
- Original publication: 2016-12-06.
- Original URL: https://www.blog.google/topics/environment/100-percent-renewable-energy/
- Exact Wayback capture: 20161206185500 (2016-12-06 18:55:00 UTC).
- Archive provider response: HTTP 200, text/html, exact_timestamp_match=true.
- Archived page: https://web.archive.org/web/20161206185500/https://www.blog.google/topics/environment/100-percent-renewable-energy/
- Extracted response: https://web.archive.org/web/20161206185500id_/https://www.blog.google/topics/environment/100-percent-renewable-energy/

The archived statement commits to matching global operational electricity consumption with renewable purchases on an **annual** basis in 2017. The page also distinguishes that target from the longer-term ambition of renewable power every hour of every day.

The fixture stores short source excerpts and their SHA-256 hashes. It does **not** contain the original WARC payload or a byte-for-byte copy of the archived HTML. Hashes protect only the excerpt strings and the local record.

## Current-day check

The 2026 Environmental Report landing page was retrieved live on 2026-12-10 (HTTP 200). A Wayback history lookup requested for 2026-12-10 returned a nearest capture at 20261130015710 (2026-11-30 01:57:10 UTC), HTTP 200. The provider returned exact_date_match=false.

- Live report page: https://sustainability.google/reports/google-2026-environmental-report/
- Wayback report-page capture: https://web.archive.org/web/20261130015710/https://sustainability.google/reports/google-2026-environmental-report/
- Report PDF: https://sustainability.google/files/1699a2e19277e478b38a659f00cb38398a836e8c/download-1699a2e1.pdf

**Result:** the original pledge has an exact 2016 capture. The 2026 report page does not have an exact 2026-12-10 capture in the lookup result; the nearest capture is ten days earlier. The live report page and PDF were retrieved on the observation date.

## Outcome comparison

1. Google's 2021 report says it matched 100% of global electricity use with renewable purchases in 2020, identifies 2017 as the year it first achieved the milestone, and says it repeated the accomplishment annually.
   - https://cloud.google.com/blog/topics/sustainability/google-achieves-four-consecutive-years-of-100-percent-renewable-energy
2. Google's 2026 Environmental Report, covering fiscal 2025, says it again matched 100% of electricity consumption with renewable purchases on a global and annual basis for the ninth consecutive year.
   - https://sustainability.google/reports/google-2026-environmental-report/
   - https://sustainability.google/files/1699a2e19277e478b38a659f00cb38398a836e8c/download-1699a2e1.pdf

**Bounded appraisal:** the annual 2017 target is supported as *publisher-reported fulfilled*. The 2025 report supports continued annual matching. This is not independent measurement of Google's energy procurement. The evidence does not establish 24/7 hourly carbon-free energy; that broader metric must not be substituted for the original annual promise.

## Attribution and independence

- Human author: named on the publisher's archived page; publisher attribution is not cryptographic proof of authorship or legal identity.
- Historical existence: exact Wayback capture timestamp returned for the original page.
- Archive custody: not independently attested. No separately signed custodian receipt or exact original WARC bytes were obtained.
- Outcome: reported by Google; no independent auditor source was collected in this run.
- Independent reproduction: no third-party verifier executed this test or signed a receipt.
- Acceptance: **BLOCKED**.

## Implemented prototype

- scripts/dhia/wayback_record.py validates the packet schema, capture timestamp and URL consistency, chronology, HTTP status/content type, source inventory, excerpt hashes, outcome-source references, and metric-scope matching.
- It requires outcome evidence to be published after the commitment deadline and to match the commitment's metric scope.
- It never treats boolean assertions as proof of independent custody or verification. Acceptance stays blocked because this prototype does not validate signed third-party receipts.
- scripts/dhia/test_wayback_record.py injects timestamp mismatch, pre-publication capture, future capture, non-200 status, inexact timestamp, excerpt tampering, original-URL mismatch, empty inventory, metric-scope mismatch, missing/early outcome evidence, unreferenced sources, current-capture metadata mismatch, and false independence assertions.

Run:

    cd scripts/dhia
    python -m unittest -v test_wayback_record.py
    python wayback_record.py record.json

## Test result

- Unit tests: **16 passed, 0 failed, 0 errors**.
- CLI: exit code 0; evidence_packet_valid.
- Source excerpts checked: 5.
- Scope-matched post-deadline outcome sources: 2.
- Outcome: supported_by_publisher_reports.
- Independent custody: not_established.
- Independent reproduction: not_established.
- Acceptance: blocked.
- Current-day Wayback page lookup: nearest_capture_only.

Run output is recorded in DHIA-WB-001-run-evidence.json; SHA-256 inventory is in DHIA-WB-001-manifest.json.

## Next evidence required

1. A separately operated custodian retrieves and preserves the exact archived response (preferably the original WARC payload or an independently verifiable byte stream), publishes byte count and SHA-256, and issues an attributable signed receipt.
2. A verifier outside the creator and custodian environments independently retrieves the same capture, compares exact bytes/digests, inspects the original statement and outcome evidence, and publishes a signed reproducibility receipt.
3. An independent evaluator appraises only the stated annual-matching target and preserves any disagreement or metric-scope limitation.

No production changes, migrations, deployments, wallet operations, blockchain writes, paid verification, external outreach, or independent-acceptance actions occurred.
