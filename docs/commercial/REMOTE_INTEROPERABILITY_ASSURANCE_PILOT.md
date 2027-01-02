# Remote Interoperability Assurance Pilot

**Starter pilot: $250 fixed fee, prepaid.**  
**Delivery target: two business days after payment, scope agreement, and receipt of the required test materials.**

## Bounded scope

One buyer-authorized, nonproduction interface and one batch of up to 50 synthetic or sanitized records.

The pilot checks:

1. Request/response schema and required-field compatibility.
2. Valid and invalid record handling.
3. Duplicate submission and idempotency behavior.
4. Retry/replay behavior and acknowledgement consistency.
5. Reconciliation of submitted, accepted, rejected, and missing records.
6. SHA-256 integrity manifest for the exact evidence files and report.

The pilot is diagnostic and evidence-producing. It does not promise that the buyer's interface will pass. Failures, unsupported behavior, and missing prerequisites are recorded rather than hidden.

## Buyer supplies

- Written authorization naming the nonproduction endpoint and permitted test window.
- A least-privilege test credential or a local/exported request-response fixture.
- Interface documentation or schemas and the expected outcomes for the agreed cases.
- Up to 50 synthetic or sanitized records and any matching response examples.
- A technical contact who can resolve access or test-environment questions.

No production credentials, personal data, regulated records, payment authority, deployment authority, or production signing keys are required or accepted.

## Reproducible pilot runner

The branch includes a Node.js runner at `scripts/pilot/remote-interoperability-assurance.mjs`. It is dry-run-only by default. A dry run produces a BLOCKED report and makes no network calls.

The plan file contains the exact non-secret request cases and buyer-authored expected results. The separate buyer authorization file must identify the nonproduction environment, exact origin, allowed paths, expiry, authorizing representative, authorization reference, and request cap. The runner rejects origin/path mismatches, expired authorization, destructive methods, secrets in the plan, and more than 50 requests or record entries. The API credential is read only from the `PILOT_API_TOKEN` environment variable and is never included in outputs.

Example commands:

    node scripts/pilot/remote-interoperability-assurance.mjs --plan pilot-plan.json --out ./pilot-output

    PILOT_API_TOKEN="$PILOT_API_TOKEN" node scripts/pilot/remote-interoperability-assurance.mjs --plan pilot-plan.json --approval buyer-authorization.json --execute --out ./pilot-output

Execution is allowed only after the buyer has supplied written authorization for the exact nonproduction target. The tool never follows redirects. The output includes the plan snapshot, request digests and payloads, redacted responses, per-case PASS/FAIL/BLOCKED results, a Markdown report, and SHA256SUMS.txt. The buyer can recompute all artifact hashes.

Runner tests:

    node --test scripts/pilot/remote-interoperability-assurance.test.mjs

## Delivery package

The buyer receives:

- A test matrix with each case marked PASS, FAIL, BLOCKED, or NOT RUN.
- Exact request and response artifacts, redacted only for secrets and separately hashed after redaction.
- A reconciliation table of submitted and returned counts/identifiers.
- A failure register with reproducible inputs, observed outputs, and expected behavior.
- A SHA-256 manifest covering every delivered artifact.
- A concise findings report and one retest of the agreed corrections.

The buyer can independently recompute every SHA-256 value and inspect the included fixtures. The report distinguishes synthetic demonstrations from results actually observed against the buyer-authorized endpoint.

## Acceptance criteria

The pilot is complete when the agreed test cases have been executed or explicitly classified BLOCKED/NOT RUN, the exact result artifacts and manifest have been delivered, and the report identifies every unresolved exception. A PASS is reported only where the captured output meets the buyer's agreed expected result.

Delivery does not mean that every integration test passed, that an external party independently accepted the report, or that production operation is authorized.

## Out of scope

Production integration, live data migration, legal/regulatory certification, physical-product authenticity, penetration testing, security certification, production deployment, signing authority, payment movement, and ongoing support.

## Commercial terms

- $250 fixed fee, prepaid before work begins.
- Two-business-day target begins only after payment settles, the written scope is agreed, and authorized test materials are received.
- Additional interfaces, batches, or retests require a separately agreed scope and fee.
- No new paid infrastructure or third-party credits are required for the bounded pilot.

## Current delivery caveat

The AuthiChain Remote Product Issuer Worker is a separate nonproduction development track. This $250 assurance pilot does not depend on that Worker being deployed or on issuer-level identity issuance being enabled. The pilot can be delivered using local/reproducible fixtures or a buyer-authorized nonproduction endpoint. Any live product-issuer signing or trust assertion remains unavailable until the owner-root delegation, issuer key, independent appraiser keys, and deployment acceptance gates are satisfied.
