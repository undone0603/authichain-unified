# AuthiChain Verified Receiptless Checkout — reference MVP

**Status:** local/reference domain implementation and automated tests. Not a payment processor, POS connector, hosted receipt vault, production API, merchant-key onboarding service, or production deployment.

## What this does

- Accepts an already-completed POS/order record as input (it does not initiate or authorize payment).
- Validates item arithmetic, tax, total, currency, merchant and source event fields.
- Produces a canonical JSON receipt payload, SHA-256 digest and Ed25519 merchant signature.
- Verifies integrity and checks the signing key against a separately supplied merchant trust registry.
- Reports payment and fulfillment as claims unless separate evidence is independently checked.
- Keeps AuthiChain appraisal pending; a valid merchant signature is not AuthiChain acceptance.
- Uses a strict v1 allowlist that rejects arbitrary customer fields and card data.

## Verification result semantics

| Result | Meaning |
|---|---|
| `invalid` | Payload structure, digest, or receipt integrity failed. |
| `integrity_only` | Digest/signature may be intact, but the key is unknown, untrusted, revoked, or identity-mismatched. |
| `merchant_authenticated` | Signature is valid and key registry explicitly binds an active trusted key to the claimed merchant. |

Even `merchant_authenticated` does **not** establish payment settlement, physical fulfillment, product quality, or AuthiChain appraisal. The result always keeps `paymentEvidence` and `fulfillmentEvidence` at `not_independently_verified` and `acceptanceGranted=false`.

## Run tests

```sh
pnpm test:verified-checkout
pnpm demo:verified-checkout
pnpm dev:verified-checkout
```

## Local HTTP demonstration

Run `pnpm dev:verified-checkout` and use `http://127.0.0.1:8787` only on the local machine:

- `GET /health` — confirms synthetic demo mode.
- `POST /v1/checkout/receipts` — issues a signed receipt for a completed synthetic POS order.
- `GET /v1/receipts/{receiptId}` — retrieves the in-memory receipt.
- `GET /v1/receipts/{receiptId}/verify` — checks digest, signature and the ephemeral demo merchant key.

The server binds only to loopback, keeps data in memory, generates an ephemeral key on startup, and accepts only the hard-coded demo merchant. It is not reachable as a hosted checkout service and does not process payment.

## Integration contract

The eventual POS adapter must authenticate the merchant's webhook/API request, enforce idempotency on `source.system + source.eventId`, and persist the receipt and immutable audit event. The key registry must be provisioned and reviewed separately from merchant self-assertions. Payment provider settlement attestations and fulfillment evidence must be ingested as distinct artifacts and independently verified. Public receipt retrieval must use unguessable IDs, rate limiting, access controls, retention/deletion policies, and avoid exposing order contents without customer authorization.

## Explicit non-goals for this increment

- No card handling, payment initiation, funds movement, wallet, refunds, or payment credentials.
- No live merchant POS integrations or external service calls.
- No automatic acceptance by AgentZ.
- No production data, database schema, secrets, Worker bindings, route registrations, deployment or release changes.
