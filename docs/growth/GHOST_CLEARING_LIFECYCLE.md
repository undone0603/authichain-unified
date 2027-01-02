# Ghost-clearing lifecycle: AuthiChain integration and verification boundary

**Status:** isolated synthetic test capability on a feature branch. This is not a production payment adapter, settlement service, entitlement writer, or AgentZ authority grant.

## Why this exists

The external VibeMirror-coder/n8n-nodes-omnidome example demonstrates a useful local HTTP lifecycle: signed buyer requests, nonce/expiry checks, simulated settlement, persistence before a dropped connection, recovery, buyer acknowledgement, and a signed receipt. Its in-memory ledger and process-generated receipt key make it a demonstration, not a durable or independently attributable settlement system.

AuthiChain already has a separate read-only x402 evidence path:

- `scripts/growth/x402-base-receipt.mjs` independently checks a Base USDC transfer receipt and confirmation depth.
- `scripts/growth/x402-reconcile.mjs` joins the dated offer, request, transaction and delivery evidence.
- `reconcileAuthenticated()` verifies delivery signatures against a separately supplied trusted Ed25519 public key.
- `scripts/growth/x402-authenticated.test.mjs` and the other x402 suites already cover invalid offer terms, wrong keys, invalid signatures, RPC outages, failed receipts and partial-evidence accounting.

The new `scripts/growth/ghost-clearing-lifecycle.mjs` is deliberately a local-only HTTP lifecycle fixture. The authenticated test suite now exercises it alongside the existing x402 reconciliation tests.

## State mapping

| Synthetic lab state | Meaning in the fixture | Production evidence still required |
|---|---|---|
| `QUOTED` | Local intent recorded | Independently trusted offer version, buyer identity and exact authorization |
| `SIMULATED_SETTLED` | Test-only transition; no funds move | Actual Stripe settlement or independently verified chain receipt |
| `RESULT_PERSISTED` | Result and digest committed before the simulated connection drop | Durable production database transaction and recoverable fulfillment record |
| `SETTLED_AND_DELIVERED` | Buyer acknowledgement recorded in the lab | Authenticated buyer acceptance tied to the same order, buyer, artifact digest and contract |

The word `settled` in the synthetic fixture must never be interpreted as real financial settlement. The fixture explicitly reports `real_chain_transfers: 0` and never contacts an RPC, Stripe, a wallet, or a production endpoint.

## Implemented regression coverage

- Atomic local-file replacement for fixture state and persisted single-use nonces.
- Process-restart simulation: after execution persists and the HTTP connection is intentionally dropped, a new ledger/server instance recovers the original result without another simulated payment.
- Request signatures bind protocol version, HTTP method, path, body digest, nonce and expiry.
- Buyer-key pinning, revoked-key rejection, nonce replay rejection and body-tampering rejection.
- Concurrent and sequential duplicate settlement, duplicate execution and duplicate acknowledgement rejection.
- Old buyer-key rejection after configuration rotation; revocation is injected test configuration, not an administrative API.
- Buyer acknowledgement is required before the fixture emits its Ed25519 receipt.
- Receipt includes an explicit `kid`; the test verifies the signature with a separately held public key.
- No external payment, wallet signing, chain transfer, email, database write or production API call.

Run the existing focused test command:

```sh
node --test scripts/growth/x402-authenticated.test.mjs scripts/growth/x402-base-receipt.test.mjs scripts/growth/x402-reconcile.test.mjs
```

The ghost lifecycle assertions are imported by `x402-authenticated.test.mjs`, which is already included in the repository's GitHub Actions and CircleCI focused test lists. No new CI workflow or paid infrastructure is required.

## Explicit non-goals and remaining production gates

This fixture is intentionally not wired to n8n, Stripe webhooks, x402 settlement, Supabase, D1, AgentZ, or customer delivery. The JSON ledger is a single-process test adapter, not a concurrency-safe multi-process database. Its local receipt key is supplied by the test and is not a deployed trust anchor.

Before any production adapter could be considered, a separately reviewed implementation would still need:

1. Transactional database state transitions and unique constraints for payment, execution and delivery idempotency across concurrent workers and restarts.
2. An owner-controlled signing-key registry with authenticated rotation and durable revocation checked at the execution boundary; the fixture's revoked-key list is injected test configuration, not an administrative API.
3. A separately distributed receipt public key and key-status policy; never trust a key supplied by the receipt being verified.
4. Payment-rail-specific authoritative settlement, refund, dispute and finality evidence.
5. Independently authenticated purchaser identity and explicit transaction-scoped authorization.
6. Delivery evidence and human acceptance tied to the exact order, purchaser, artifact digest and offer/SOW version.
7. Independent operator review and exact-head CI evidence before any production change.

A signed receipt proves only that the holder of a particular key signed the included bytes. It does not independently prove who the buyer is, that payment settled, that the buyer was external, that a refund/dispute cannot occur, or that a delivered artifact was useful.

## Safety boundary

This work is source-only and test-only. It does not change `humanHold`, `production_send=false`, owner approval requirements, release protections, payment configuration, production keys, or AgentZ runtime HOLD. No merge or deployment is authorized by a passing synthetic test.
