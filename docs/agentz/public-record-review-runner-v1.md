# Public-record review runner and acceptance path v1

## Scope

agentz.integrations.public_record_review implements the fixed-scope, read-only review runner for exactly 25 public records. It uses HTTPS GET only, requires an explicit hostname allowlist, rejects credentials and credential-like URL query parameters, requires globally routable DNS answers, constrains redirects to the same allowlist, limits concurrency to five, applies per-record time and byte limits, and refuses to overwrite an existing output directory.

It does not authenticate, submit forms, modify remote data, send messages, create checkout, take payments, or assert that captured statements are true. A 2xx response means only that the endpoint returned a 2xx status. Non-2xx responses and fetch/validation failures are listed in exceptions.json.

## Manifest

UTF-8 JSON with exactly these top-level keys and exactly 25 records:

    {
      "schema_version": "1",
      "batch_id": "buyer-batch-001",
      "records": [
        {
          "record_id": "record-01",
          "label": "Directory listing 1",
          "url": "https://public.example/listing/1"
        }
      ]
    }

The example shows one row; the actual manifest must contain 25 unique, safe record IDs. Pass each DNS hostname separately using --allow-host. Do not include private/customer URLs or credentials.

## Public x402 List sample cohort

A concrete 25-record sample manifest is committed at
`agentz/fixtures/public-record-review/x402-list-25-manifest.json`.
It contains the first 25 listings from the public directory results page
(`https://x402-list.com/services`), with one API detail URL per service at
`https://x402-list.com/api/v1/services/{slug}`. The API reference documents
unauthenticated GET access and the individual service endpoint. The manifest
stores only the public slugs and URLs; source bodies are collected at run time
and are not checked into the repository.

The directory documentation states that public reads are free up to 2,000 GET
requests per IP per UTC day. This cohort uses 25 detail reads, plus no API
write/payment calls. The operator must still respect the published rate limits
and the provider's reuse terms.

The manifest selects the `x402-list-service-detail-v1` validation profile. In
addition to capturing exact bytes, it checks the documented `data` and
`provenance` envelope; requested-versus-returned slug; required service fields;
source and status enums; separate `verified` and `payment_ready` booleans;
active endpoint count; aligned network arrays; and the API's CC BY 4.0
attribution block. Each field-level finding is included with a stable code and
path in the delivery report and exception report. The raw response remains in
the package for reproduction.

The source's API specification defines `verified` as evidence of a settled and
delivered paid probe, while `payment_ready` is a separate, time-decaying valid
402/readiness signal. The profile preserves these as separate facts; it does
not infer either from the other. A listing marked `imported:bazaar` or
`imported:x402scan` is identified as imported, not treated as an operator
endorsement. The API requires the attribution `Data: x402-list.com (CC BY 4.0)`;
the package README and report retain that attribution and each record's
canonical citation URL.

API schema and semantics: `https://x402-list.com/api/v1/openapi.json`.

Run the real sample with:

```bash
python -m agentz.integrations.public_record_review run \
  --manifest agentz/fixtures/public-record-review/x402-list-25-manifest.json \
  --output-dir ./evidence/x402list-public-sample-20261214 \
  --allow-host x402-list.com
```

This cohort is a public-data collection smoke test, not an audit conclusion about
x402 List or its listed operators. A successful HTTP 2xx only confirms that the
directory API returned a response for that slug at capture time.

## Run and reproduce

    python -m agentz.integrations.public_record_review run \
      --manifest ./25-records.json \
      --output-dir ./evidence/buyer-batch-001 \
      --allow-host public.example

    python -m agentz.integrations.public_record_review verify-package \
      --package-dir ./evidence/buyer-batch-001

The runner emits a directory and deterministic ZIP archive containing manifest.json, scope.json, delivery-report.json (the exact report bytes to deliver and attest), records.jsonl (one record per input row), exact response bodies under responses/, exceptions.json, acceptance-request.json, evidence_manifest.json, and SHA256SUMS.

The archive uses fixed ZIP timestamps and stable file order. The run timestamp is evidence and therefore changes between real runs. Hash verification establishes byte integrity against the package inventory, not truth, source ownership, signer identity, or recipient acceptance.

## Independent delivery acceptance

The following are distinct and required:

1. **Authority:** establish the recipient's identity and authority through a separate, independently sourced channel.
2. **Delivery:** send the exact delivery-report.json bytes to the intended recipient through an agreed channel. Retain attributable delivery evidence.
3. **Recipient acceptance:** obtain a distinct acceptance artifact from the recipient. Silence, an email open, an HTTP 2xx, and a sender-side delivery statement are not acceptance.
4. **Independent appraisal/custody:** a genuinely independent evaluator must consent to the assignment, disclose conflicts, independently inspect the exact scope, report and acceptance artifact, and sign the complete profile in independent-delivery-attestation-v1.md. Its public-key pin must be authenticated out-of-band. No test key or key contained in a submitted envelope is trusted.
5. **Cryptographic + durable verification:** call verify_package_delivery() with the exact package, acceptance bytes, receipt bytes, out-of-band trust pins, expected recipient/delivery IDs, and a replay_rpc callback that invokes the restricted primary-database consume_delivery_attestation RPC. The helper verifies the artifact, scope and acceptance digests and Ed25519 signature before requesting atomic durable replay consumption. If durable replay cannot confirm first use, it raises HOLD. It has no local-memory or file fallback.

Example integration shape (the Supabase client and credentials must be independently provisioned by the protected operator; this module does not connect to a database or store a secret):

    from supabase import create_client
    from agentz.integrations.public_record_review import verify_package_delivery

    client = create_client(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

    def replay_rpc(name, params):
        if name != "consume_delivery_attestation":
            raise ValueError("unexpected RPC")
        response = client.rpc(name, params).execute()
        return response.data is True

    result = verify_package_delivery(
        package_dir="./evidence/buyer-batch-001",
        acceptance_evidence_path="./recipient-acceptance.bin",
        receipt_path="./independent-receipt.json",
        trusted_signers=OUT_OF_BAND_TRUST_PINS,
        expected_delivery_id="delivery-id-from-the-agreed-handoff",
        expected_recipient_id="independently-established-recipient-id",
        replay_rpc=replay_rpc,
    )

This example is an integration contract, not a claim that production credentials, a production trust pin, or the production RPC are configured. The migration committed in PR #2872 remains review-only and has not been applied to production. A genuinely independent evaluator has not yet consented or enrolled. Until those facts change through separate approvals, the acceptance path returns no real-world acceptance, and the commercial gate remains false.

## Test boundary

agentz/tests/test_public_record_review.py exercises a complete 25-row fixture run, two HTTP 404 exceptions, raw response storage, report/scope hashes, archive content, inventory verification, tamper detection, host/redirect restrictions, duplicate inputs, overwrite refusal, and the exact-byte handoff to the existing independent-attestation verifier with a durable replay callback. Tests use synthetic fixture responses and no external network calls. They do not establish that any customer batch has been collected or accepted.
