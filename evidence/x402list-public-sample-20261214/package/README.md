# Public-record review evidence package

Batch: x402list-public-sample-20261214

This package records one bounded, read-only run against exactly 25 manifest-supplied public HTTPS records. delivery-report.json is the exact report artifact to be delivered and attested; the complete package contains its source response bytes, exception report, scope, and hashes.

## Reproduce

From the repository root, run python -m agentz.integrations.public_record_review verify-package --package-dir PATH. To execute a new batch, supply a new 25-record manifest and explicitly allowlist every DNS hostname with --allow-host. The runner refuses overwrites and non-public destinations.

## Data attribution

Data: x402-list.com (CC BY 4.0). Reuse requires attribution. The per-record canonical citation URL is preserved in delivery-report.json under each record's source_facts.provenance.cite_as. API specification: https://x402-list.com/api/v1/openapi.json.

## Acceptance boundary

HTTP capture is not independent appraisal or buyer acceptance. See acceptance-request.json and the independent delivery-attestation profile. No evaluator key is included, no receipt is fabricated, and payment remains disabled.
