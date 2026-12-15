# Independent review challenge: x402 List 25-record evidence package

**Status:** Open for a voluntary, zero-cost, independent review  
**Mode:** Offline package inspection only; no credentials, service calls, payments, or production access  
**Requested result:** An independently reproducible, attributable, detached-signed report stating PASS, FAIL, or INCONCLUSIVE

## Purpose

AuthiChain invites an unaffiliated reviewer to independently inspect the exact x402 List public-data evidence package below. The task is to verify its byte integrity, inventory, record-to-response links, and the accuracy and limits of the reported observations.

A reviewer is free to reject the package or report that the evidence is insufficient. This challenge does not presume acceptance and does not ask the reviewer to endorse AuthiChain.

## Exact artifact under review

- **Batch:** x402list-public-sample-20261214
- **Archive:** [package.zip](https://github.com/undone0603/authichain-unified/raw/refs/heads/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214/package.zip)
- **Expected archive SHA-256:** 465574d68dc95c8b2f843baad9eb611618003119a5f899fc53e199a237638c20
- **Evidence branch:** [browse the complete evidence folder](https://github.com/undone0603/authichain-unified/tree/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214)
- **Review summary:** [REVIEW-SUMMARY.md](https://github.com/undone0603/authichain-unified/blob/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214/REVIEW-SUMMARY.md)
- **Detailed report:** [delivery-report.json](https://github.com/undone0603/authichain-unified/blob/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214/package/delivery-report.json)
- **Run provenance:** [run-provenance.json](https://github.com/undone0603/authichain-unified/blob/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214/run-provenance.json)
- **Source commit:** 9f90bc2ea10799d4390cde68cbfe16befd65a4b9
- **Workflow run:** [49435646580](https://github.com/undone0603/authichain-unified/actions/runs/49435646580)
- **Source API specification:** https://x402-list.com/api/v1/openapi.json

The archive SHA-256 above is the artifact identity to anchor the review. If the downloaded bytes do not produce that digest, stop and report FAIL or INCONCLUSIVE; do not silently substitute a newer package.

## What the original capture reports

The capture was observed at **2026-12-15 01:09:35 UTC** (2026-12-14 20:09:35 Eastern). It made 25 unauthenticated, read-only HTTPS GET requests to x402 List service-detail endpoints.

The retained report records:

- 25 manifest records and 25 HTTP 200 responses;
- zero fetch exceptions and zero profile findings;
- 25 returned slugs matching the requested record IDs;
- 196 active endpoints in aggregate;
- 25 directory entries reporting online and payment_ready=true, while all 25 reported verified=false;
- provenance labels of 18 imported:bazaar, 6 submitted, and 1 imported:x402scan.

These are claims in the retained evidence package to be independently checked, not acceptance criteria to assume true. The directory's uptime and service-status fields are source-reported values, not independent uptime measurements.

## Prior independent cryptographic review already completed on a separate scope

AuthiChain has already participated in a documented external cryptographic interoperability review. It must not be described as though no external cryptographic review has occurred:

- [AMEP PR #166](https://github.com/stafordtituss/amep/pull/166) was merged at `d1cfc55517d263b304f13f2a2acfc01bc529dc33`.
- Brennan Zambo (`zambodotdev`, AER-1) performed a cold run and an independent standard-library reimplementation of the linkage logic from the profile documents alone, reporting 9/9 cases matched with byte-identical digests: [review comment](https://github.com/stafordtituss/amep/pull/166#issuecomment-7634903267).
- Reviewer `01ehex` subsequently reran the revised linkage check and approved the PR after reporting 24/24 AMEP cases and 9/9 Sanction Gate A5 cases, with separately checked Ed25519 signatures on three TEST-key receipts: [approval review](https://github.com/stafordtituss/amep/pull/166#pullrequestreview-6321187224).

**Scope boundary:** that completed review concerns the Sanction Gate ↔ AMEP receipt-linkage profile at AMEP commit `51e42b333668e0c72f215f6272df963915584704). It is valid external review evidence for that profile. Its own record says the AMEP core verdict is outside scope and that the Sanction Gate receipts used TEST keys. It is not an independent review of this separate x402 List 25-record archive, nor a custody receipt for the TRUST custody-k2 package.

This challenge therefore requests only the additional, artifact-specific examination of the x402 List archive. It does not reset, replace, or diminish the completed AMEP review.

## Independence and scope

A qualifying reviewer must:

1. Not be the AuthiChain project owner, author of this capture, author of the reviewed runner, or an agent operating under AuthiChain's control.
2. Disclose any employment, financial, ownership, family, contractual, or other relationship that could reasonably affect independence. Disclose compensation; this challenge requests a voluntary review with no payment or expense.
3. Obtain and inspect the package independently, record the exact artifact hash, tools, versions, operating environment, and commands used.
4. Make and sign their own decision. AuthiChain will not edit, countersign, or convert the report into an acceptance on the reviewer's behalf.

The review is limited to the package bytes and claims preserved in it. Do not call any listed service, make x402 requests, submit API writes, make payments, use a wallet, access secrets, request private keys, or access the AuthiChain production environment. No additional infrastructure or paid tooling is needed.

## Reproduction procedure

Use your own operating system's standard SHA-256, archive, JSON, and comparison tools. The examples below use curl, unzip, sha256sum, jq, and cmp. Record tool versions and exact output in your report. You may use an independently written method instead, but do not rely solely on AgentZ/AuthiChain's own package-verification command or its generated PASS claim.

### 1. Download and anchor the archive

~~~sh
curl --fail --location --output package.zip 'https://github.com/undone0603/authichain-unified/raw/refs/heads/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214/package.zip'
printf '%s  %s\n' '465574d68dc95c8b2f843baad9eb611618003119a5f899fc53e199a237638c20' 'package.zip' | sha256sum --check
~~~

The checksum command must report OK. Preserve the downloaded ZIP unchanged.

### 2. Extract and verify the retained file inventory

~~~sh
mkdir extracted
unzip -q package.zip -d extracted
find extracted -type f -print | sort
~~~

Locate the directory containing evidence_manifest.json and run the following commands from that directory. The package's SHA256SUMS list, when present, can also be checked directly.

~~~sh
if [ -f SHA256SUMS ]; then sha256sum --check SHA256SUMS; fi
jq -r '.files[] | "\(.sha256)  \(.path)"' evidence_manifest.json | sha256sum --check -
~~~

The second command independently recomputes the SHA-256 and byte inventory for every file listed in the evidence manifest. Confirm the manifest's file_count equals the number of listed entries, inspect the listed paths for duplicates or traversal paths, and record any unlisted files. The evidence manifest is itself covered by the archive-level digest.

### 3. Reconcile the manifest, report, and JSONL records

~~~sh
jq -r '.records[].record_id' manifest.json > /tmp/manifest-ids.txt
jq -r '.records[].record_id' delivery-report.json > /tmp/report-ids.txt
jq -r '.record_id' records.jsonl > /tmp/jsonl-ids.txt
cmp /tmp/manifest-ids.txt /tmp/report-ids.txt
cmp /tmp/report-ids.txt /tmp/jsonl-ids.txt
jq -e '([.records[].record_id] | unique | length) == 25' manifest.json
jq -e 'all(.records[]; .url == ("https://x402-list.com/api/v1/services/" + .record_id))' manifest.json
wc -l /tmp/manifest-ids.txt /tmp/report-ids.txt /tmp/jsonl-ids.txt
~~~

All three ordered ID lists should match and contain 25 unique IDs. Independently inspect the manifest URLs and report URLs; the requested and final URL for each row should remain on the explicitly scoped HTTPS host x402-list.com and correspond to that row's manifest ID.

### 4. Recompute each retained response-body digest

~~~sh
jq -r '.records[] | "\(.response_sha256)  \(.response_path)"' delivery-report.json | sha256sum --check -
~~~

Every response digest should report OK. Independently compare each report response_bytes value with the actual byte length of its response_path file (for example, using wc -c), and confirm the response path resolves to the expected record. Inspect the raw response JSON, rather than relying only on the flattened report. In particular, compare each row's reported slug, name, source, status, verified, payment_ready, endpoint_count, active endpoint count, and network fields with the original response body.

For a compact independent view of the report's extracted fields:

~~~sh
jq -r '.records[] | [.record_id, .source_facts.slug, .source_facts.endpoint_count, .source_facts.active_endpoint_count, .source_facts.status, .source_facts.payment_ready, .source_facts.verified] | @tsv' delivery-report.json
~~~

For the raw response bodies:

~~~sh
for f in responses/*.body; do
  jq -r --arg file "$f" '.data | [$file, .slug, .name, .source, .status, .verified, .payment_ready, .endpoint_count, ([.endpoints[]? | select(.is_active == true)] | length)] | @tsv' "$f"
done
~~~

Match rows by slug, not by an assumed filesystem order. Investigate any disagreement between raw JSON and report fields.

### 5. Check exceptions, outcomes, and interpretation

~~~sh
jq -e '.exception_count == 0 and (.exceptions | length) == 0' exceptions.json
jq -e '.record_count == 25 and .success_count == 25 and .exception_count == 0 and .completed_all_records == true and (.records | length) == 25 and all(.records[]; .http_status == 200 and .outcome == "http_2xx" and .exception_code == null and (.quality_findings | length) == 0)' delivery-report.json
jq -e 'all(.records[]; .requested_url == .final_url and (.requested_url | startswith("https://x402-list.com/api/v1/services/")))' delivery-report.json
~~~

Review the source attribution and the x402 List API specification. Preserve the distinction between payment_ready (a time-decaying directory readiness signal) and verified (the directory's paid-probe/settlement signal). Neither a successful HTTP GET nor a payment_ready value demonstrates a successful paid transaction, a completed service delivery, or independent verification of a listed service.

## Explicit acceptance criteria

A report may conclude **PASS** only when all of the following are independently established:

- The downloaded archive exactly matches the expected SHA-256.
- The package inventory and every listed file digest/byte count are consistent; there are no unexplained or unsafe paths or unaccounted files.
- The 25 manifest IDs, 25 report rows, and 25 JSONL rows reconcile in order with no duplicate or missing record.
- Every retained response body matches its report SHA-256 and byte count.
- The reviewer checks the raw bodies against the flattened report fields and finds no unexplained discrepancy.
- All 25 outcomes, zero exceptions, zero profile findings, URL scope, source attribution, and the interpretation boundary are accurately reported.
- The reviewer meets the independence disclosure requirement and signs the exact final report bytes.

Conclude **FAIL** if a material integrity or data-consistency check fails. Conclude **INCONCLUSIVE** if the archive cannot be obtained, evidence is missing, the check cannot be completed, independence cannot be established, or an unexplained discrepancy prevents a defensible decision. Do not convert an incomplete review into PASS. Record minor limitations and non-material observations even when the conclusion is PASS.

This is an acceptance decision about the reproducibility and integrity of this specific read-only evidence package only. It is not acceptance of a customer delivery, a paid service, the AuthiChain product, AgentZ, or any production release.

## Signed report and submission

Start from [SIGNED-REVIEW-REPORT.template.json](SIGNED-REVIEW-REPORT.template.json). Replace every placeholder, record the exact commands and outcomes, and choose exactly one conclusion: PASS, FAIL, or INCONCLUSIVE.

Sign the exact final JSON file bytes with a reviewer-controlled Ed25519 key. One OpenSSL method is:

~~~sh
openssl genpkey -algorithm ED25519 -out reviewer-private.pem
openssl pkey -in reviewer-private.pem -pubout -out reviewer-public.pem
openssl pkeyutl -sign -rawin -inkey reviewer-private.pem -in signed-review-report.json -out signed-review-report.sig
openssl pkeyutl -verify -rawin -pubin -inkey reviewer-public.pem -in signed-review-report.json -sigfile signed-review-report.sig
openssl pkey -pubin -in reviewer-public.pem -outform DER | openssl dgst -sha256
~~~

Keep the private key under your control; never send it to AuthiChain. Publish or attach the final JSON report, detached signature, public key, and the public-key SHA-256 fingerprint. Do not modify or reformat the report after signing. Record the detached signature verification result.

Submit by opening a public issue in this repository and linking the immutable report, signature, and public key, or by publishing them in a reviewer-controlled repository and posting that URL. The reviewer—not AuthiChain—must publish the decision. If the report contains confidential identity information, agree on a safe public attribution method first; do not disclose sensitive personal data.

## Attribution and current status

The source data is attributed to **x402-list.com, CC BY 4.0**; retain that attribution in any redistribution.

**Review status: COMPLETED — independent PASS published.**

Brennan Zambo (`zambodotdev`, Zambo / zambo.dev) explicitly opted in, independently retrieved the exact archive, completed the review with independently written Python standard-library tooling, and published the full report, detached Ed25519 signature, and public key in [GitHub Issue #2873, review comment #7720442897](https://github.com/undone0603/authichain-unified/issues/2873#issuecomment-7720442897).

- **Decision:** PASS, limited to the integrity and reproducibility of this exact x402 List archive.
- **Reviewer report SHA-256:** `a9ff79892d9a981c4601832cda0677dae5157417c7d1a655659802cf52e074b7`.
- **Public-key DER SHA-256 fingerprint:** `e190fe58856f62e94530cbb2e8181d78374e450d82586f5aba61cf095b4c35aa`.
- The reviewer reports that detached Ed25519 verification returned `Signature Verified Successfully`.
- **Checks reported:** 32/32 evidence-manifest files, 33/33 SHA256SUMS entries, 25/25 record-ID parity, 25/25 response hashes and byte counts, 25/25 raw-field reconciliations, zero exceptions, and zero quality findings.
- **Non-material observations:** the flattened uptime object omits the raw `uptime.coverage` sub-object; the per-record provenance block is constructed by the report generator, with accurate attribution. Both are disclosed in the signed report.

The reviewer disclosed the completed AMEP #166 review as prior contact on a separate scope, declared no other relationship, and no compensation. The report expressly does not claim independently measured uptime, service truth, paid transaction, or completed service delivery.

This challenge's requested artifact-specific independent review is complete. The package's original provenance value `independent_acceptance=not_performed` remains a historical description of the capture-time package; the later signed review is a separate, append-only acceptance record. The $75 offer remains disabled. No checkout, payment, production deployment, protected-runtime access, or production authorization is created by this review.
