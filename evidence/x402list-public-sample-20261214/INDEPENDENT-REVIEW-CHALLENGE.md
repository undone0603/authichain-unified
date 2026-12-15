# Independent Review Challenge — x402 List 25-Record Evidence Package

**Status:** OPEN — seeking an unaffiliated, unpaid independent reviewer  
**Challenge version:** 1.0  
**Evidence batch:** `x402list-public-sample-20261214`  
**Capture time:** 2026-12-15 01:09:35 UTC (2026-12-14 8:09:35 PM Eastern)  
**Scope:** Offline package-integrity and evidence-consistency review only  
**Cost to participate:** $0; no account, subscription, wallet, paid API, or protected-system access required

## 1. Purpose

AuthiChain invites an independent technical reviewer to obtain the public evidence archive, reproduce its integrity and consistency checks using tools and methods independent of AgentZ/AuthiChain, test that the checks reject altered evidence, and publish an attributable signed report.

The objective is a reproducible external review of the **archived package**. This is not a request to endorse AuthiChain, x402 List, any listed service, or the original data claims.

No access to private keys, production infrastructure, protected runtime, customer data, or internal systems is needed or authorized.

## 2. Exact artifact under review

- **Repository:** [undone0603/authichain-unified](https://github.com/undone0603/authichain-unified)
- **Evidence branch:** [evidence/x402list-public-sample-20261214-run-49435646580](https://github.com/undone0603/authichain-unified/tree/evidence/x402list-public-sample-20261214-run-49435646580)
- **Evidence directory:** [x402list-public-sample-20261214](https://github.com/undone0603/authichain-unified/tree/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214)
- **Archive:** [package.zip](https://raw.githubusercontent.com/undone0603/authichain-unified/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214/package.zip)
- **Review summary:** [REVIEW-SUMMARY.md](https://github.com/undone0603/authichain-unified/blob/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214/REVIEW-SUMMARY.md)
- **Machine-readable delivery report:** [delivery-report.json](https://github.com/undone0603/authichain-unified/blob/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214/package/delivery-report.json)
- **Run provenance:** [run-provenance.json](https://github.com/undone0603/authichain-unified/blob/evidence/x402list-public-sample-20261214-run-49435646580/evidence/x402list-public-sample-20261214/run-provenance.json)
- **Source workflow:** [GitHub Actions run 49435646580](https://github.com/undone0603/authichain-unified/actions/runs/49435646580)
- **Source API specification:** https://x402-list.com/api/v1/openapi.json
- **Data attribution:** x402-list.com, CC BY 4.0

**Pinned archive SHA-256:**

```text
465574d68dc95c8b2f843baad9eb611618003119a5f899fc53e199a237638c20
```

**Source code commit recorded by the package:** `9f90bc2ea10799d4390cde68cbfe16befd65a4b9`.

The ZIP hash above is the challenge's expected artifact identity. A matching hash establishes that the reviewer has the same bytes as the published archive; by itself it does not prove who created the archive, when the underlying observations occurred, or whether the observations are true.

## 3. What the package reports (claims to check, not facts to assume)

The publisher's review summary reports:

- 25 individual service-detail GET responses; 25 HTTP 200 responses.
- 0 fetch exceptions and 0 findings from the publisher's stated validation profile.
- 25 returned slugs matching requested record IDs.
- Endpoint counts reconciling to 196 active endpoints in total.
- 18 records attributed as `imported:bazaar`, 6 as `submitted`, and 1 as `imported:x402scan`.
- At capture, all 25 directory records reported `status=online`, `payment_ready=true`, and `verified=false`.

The reviewer must recompute the relevant counts from the archived raw response bodies and explain any disagreement. Do not merely repeat the summary.

### Interpretation boundary

The archive records a read-only directory capture. It did not call the listed service endpoints, issue paid probes, make x402 payments, or verify settlement and delivery.

In particular:

- `payment_ready` is a directory-reported readiness signal, not proof of a paid request, settlement, or delivery.
- `verified=false` is the captured directory field; it is not an independent investigation of a service.
- The uptime figures in the responses are directory-reported values, not independently measured uptime.
- `imported:*` and `submitted` describe listing provenance, not endorsement or operator identity.
- A valid archive and internally consistent JSON do not establish the truth, completeness, freshness, or authenticity of the source claims.

A report that promotes any of those fields into proof of successful service delivery or uptime will not satisfy this challenge.

## 4. Required review procedure

Use a clean working directory and preserve the downloaded original archive unchanged. Do not use the AgentZ capture runner or rely solely on AuthiChain's package-verifier output. You may inspect the published source code, but your review method and results must be independently reproducible.

### A. Establish artifact identity

1. Download `package.zip` from the archive link above.
2. Compute SHA-256 using a standard independent tool.
3. Compare the result with the pinned digest in section 2.
4. Record the exact command, tool/version, observed digest, and result in your report.

Example commands:

```sh
sha256sum package.zip
```

On macOS:

```sh
shasum -a 256 package.zip
```

On Windows PowerShell:

```powershell
Get-FileHash .\package.zip -Algorithm SHA256
```

### B. Inspect archive structure and internal checksums

1. List archive entries before extraction.
2. Check for absolute paths, parent-directory traversal (for example, `../`), duplicate paths, unexpected symlinks, or other unsafe entries.
3. Extract into a new, isolated directory.
4. Locate the package's `SHA256SUMS` and verify every listed file against its digest using a standard checksum utility or an independently written implementation.
5. Reconcile the archive inventory with the package's stated **33-file** inventory. Explain whether your count includes directories or files and identify any discrepancy.

Example listing/extraction commands:

```sh
unzip -l package.zip
mkdir review-work
unzip -q package.zip -d review-work
find review-work -type f -print
```

Do not execute files from the archive. Treat all archive content as untrusted data.

### C. Reconcile the raw evidence

Independently inspect the manifest, `evidence_manifest.json`, `delivery-report.json`, exception report, and raw response bodies. At minimum:

1. Reconcile the manifest's requested record IDs with the delivery report's 25 record entries.
2. Check that record IDs are unique and each response path resolves to exactly one archived raw body.
3. Recompute SHA-256 for every raw response body and compare it with the corresponding recorded digest and internal checksum entry.
4. Parse each raw body as JSON independently.
5. Check each returned slug against its requested record ID.
6. Recompute active endpoint counts from the payloads and reconcile the aggregate to the stated total of 196.
7. Reconcile HTTP status, outcome, exception count, quality-finding count, and per-record metadata between the raw package and delivery report.
8. Verify the data attribution and license statement are present and consistent with the cited x402 List API specification.

Record the exact count checked and list all exceptions. Do not use a passing aggregate count to conceal an individual mismatch.

### D. Exercise negative controls

Work only on a disposable copy. Keep the original archive and extracted package untouched.

At minimum, perform **two** negative controls:

- **Byte-tamper control:** alter one byte in a copied raw response body. Your independently implemented verification process must detect the altered digest or integrity mismatch and fail the affected check.
- **Missing-file control:** remove or rename one copied file referenced by the checksum manifest or delivery report. Your process must detect the missing file and fail the affected check.

Record the exact mutation, the check expected to fail, the observed result, and whether the failure was detected. Restore from the original extracted copy before any additional test. A negative control passes only when the deliberately invalid copy is rejected for the expected reason.

### E. Assess scope and limitations

State explicitly whether your work independently confirms only:
- byte identity against the pinned archive digest;
- archive structure and internal checksum consistency;
- internal consistency of the archived manifest, delivery report, and raw response bodies; and
- rejection of the two altered-copy controls.

Do **not** claim that this review independently proves:
- the source API's statements are true;
- any service was reachable or operational beyond the captured directory response;
- a paid request succeeded, settled, or delivered;
- uptime, service quality, or endpoint behavior;
- the real-world identity of listing submitters or operators; or
- independent custody before your own download.

Any additional live testing is outside scope and must not involve paid requests, wallets, signing transactions, or contacting listed services.

## 5. Explicit acceptance criteria

A reviewer may mark the challenge **PASS** only when every mandatory criterion below is satisfied and the signed report contains enough detail for another person to reproduce the review.

| ID | Mandatory criterion | PASS condition |
|---|---|---|
| AC-01 | Artifact identity | Independently computed ZIP SHA-256 exactly matches the pinned digest. |
| AC-02 | Archive safety | Archive entries were inspected; no unaddressed unsafe path, duplicate-entry, or extraction issue remains. |
| AC-03 | Inventory | The stated 33-file inventory is reconciled, with a clear counting method and no unexplained missing/extra files. |
| AC-04 | Internal checksums | Every checksum entry resolves to the intended file and every computed digest matches. |
| AC-05 | Response coverage | All 25 expected records are accounted for exactly once; no unexplained missing or duplicate response exists. |
| AC-06 | Response integrity | All raw response body digests match the corresponding records and package checksums. |
| AC-07 | Semantic consistency | JSON parsing, requested IDs/slugs, endpoint counts, status/outcome, exceptions, and aggregate counts reconcile; exceptions are documented. |
| AC-08 | Provenance and interpretation | Attribution is present, and directory-reported readiness, verification, and uptime fields are not misrepresented as paid delivery or independent uptime proof. |
| AC-09 | Negative controls | Both byte-tamper and missing-file controls are detected and rejected for the expected reason. |
| AC-10 | Reproducibility | Commands, versions, methods, observed values, exceptions, and relevant output excerpts are included. |
| AC-11 | Independence and attribution | Reviewer discloses relevant relationships/conflicts and supplies a verifiable signature over the final report. |

**Disposition rules**

- **PASS:** AC-01 through AC-11 all pass; no unexplained discrepancy remains.
- **FAIL:** One or more criteria demonstrably fail, or the package contains an unexplained integrity/consistency discrepancy.
- **INCONCLUSIVE:** A required check could not be completed, evidence/tooling was unavailable, or reviewer attribution/independence could not be established.

A partial review must be labeled partial or inconclusive; it must not be presented as acceptance.

## 6. Reviewer independence and safety boundaries

The reviewer should be independent of AuthiChain, AgentZ, the package author, and the entities whose listings are represented. Disclose employment, contractor, ownership, financial, advisory, close personal, or other material relationships with any of those parties. Also disclose whether you contributed to the package or its capture tooling.

This challenge is unpaid and does not promise work, compensation, endorsement, or a future contract. Do not share private keys, seed phrases, credentials, customer information, or confidential material. Do not request or use production access. Do not run paid probes, initiate transactions, contact listing operators, or change any live service.

The publisher does not ask the reviewer to trust the publisher's identity claims. The reviewer should state the basis on which the reviewer's own identity and signing key can be independently attributed.

## 7. Required deliverables

Submit:

1. A completed copy of [INDEPENDENT-REVIEW-REPORT-TEMPLATE.md](INDEPENDENT-REVIEW-REPORT-TEMPLATE.md), including pass/fail/inconclusive status for every criterion.
2. A detached cryptographic signature over the final report file (for example, an OpenPGP detached signature), with the public-key fingerprint and a public way to verify the signer's identity/affiliation.
3. The exact verification commands or source code used, plus concise output excerpts. Include hashes for any additional files submitted.
4. A clear statement of whether you recommend PASS, FAIL, or INCONCLUSIVE, and why.

A valid signature binds the report to the signing key; it does not by itself prove the key holder's real-world identity or independence. Include a public identity/affiliation reference and conflict disclosure. Do not alter the report after signing; any revision requires a new signature.

### Submission

Preferred: open a pull request from your own fork adding the report, detached signature, and reproducibility materials under a new directory such as `independent-reviews/<reviewer-id>/`. Alternatively, publish the signed report and supporting materials at a public URL and open a GitHub issue on this repository linking to them. Do not add review material to or modify the original evidence archive.

## 8. Current status and non-claims

At publication of this challenge, the package's own provenance records `independent_acceptance=not_performed`. No independent reviewer report or third-party custody receipt is claimed here. Publication of this challenge is not a review, acceptance, custody event, release authorization, customer delivery, or payment event.

**The milestone is complete only when an unaffiliated reviewer has completed the checks, disclosed independence, and published a verifiable signature over the result.**
