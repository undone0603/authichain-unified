# Base Read-Only Evidence API

**Status:** prototype on `base-readonly-evidence-api-20261213`; handler is mounted in the Worker code and route config, but not deployed, independently accepted, or offered as a Coinbase integration.

## Purpose

Provide a narrowly scoped, read-only Base data interface for transaction-hash evidence and bounded ERC-20 transfer history. The API is designed for wallet, payments, x402, reconciliation, risk, and support workflows that need raw chain evidence without transaction-signing or transfer authority.

This builds on existing AuthiChain modules:

- `workers/authichain-com/src/x402-receipt.ts`: single-payment Base receipt verification and signed receipt issuance.
- `agentz/integrations/settlement_proof.py`: read-only x402 settlement proof.
- `agentz/integrations/x402_revenue.py`: Base USDC transfer-log scanning and EIP-3009 settlement classification.

The new module is a reusable generic read layer; it does not replace those policy-specific verifiers.

## Implemented prototype surface

Module: `workers/authichain-com/src/base-readonly-api.ts`

| Endpoint | Behavior |
|---|---|
| `GET /api/base-read/v1/transactions/{txHash}` | Transaction by hash, raw receipt, block metadata, chain ID, confirmation count, canonical-block comparison, optional second-provider comparison, deterministic SHA-256 evidence digest |
| `GET /api/base-read/v1/addresses/{address}/transfers?fromBlock={n}&toBlock={n}` | Incoming/outgoing ERC-20 Transfer logs for a token contract, bounded to an explicit block range |

Transfer endpoint parameters:

- `token`: optional 20-byte token contract; defaults to canonical Base USDC.
- `direction`: `in`, `out`, or `both`; defaults to `both`.
- `fromBlock`, `toBlock`: required decimal or hex block numbers.
- Maximum range: 50,000 blocks per request.
- Maximum response: 10,000 logs; larger responses fail closed and require a narrower range.

All responses are marked read-only and non-cacheable. The handler accepts GET only and requires a configured bearer token. RPC URLs must be HTTPS. The client verifies `eth_chainId == 8453` before chain reads. If `BASE_READ_SECONDARY_RPC_URL` is configured on a distinct hostname, transaction evidence is fetched from both providers; both raw transaction and receipt objects plus block/confirmation metadata are retained in the response and included in the digest. Complete normalized transaction/receipt objects are compared. Same-host configuration is explicitly reported as `same_provider`; provider failure is `unavailable`. A deterministic SHA-256 digest is emitted for the normalized evidence payload.

## Explicit limitations

This is not yet a complete wallet explorer or indexed chain data service. Coinbase already offers CDP Onchain Data, including Base RPC, SQL API, webhooks, token balances, and pre-indexed Address History. The commercial hypothesis is therefore an independent evidence-verification layer that complements those products, not a replacement address-history API. See https://docs.cdp.coinbase.com/data/get-started/overview.

1. **Arbitrary transaction lookup is by hash.** A transaction can be fetched when its hash is known.
2. **Address history currently means ERC-20 Transfer events for a selected token and bounded block range.** It is not a complete list of every transaction involving an address.
3. **Native ETH/Base coin address history is not implemented.**
4. **Full historical address activity requires an indexer or bounded block scanning.** Standard JSON-RPC has no universal `getTransactionsByAddress` method. Do not market this prototype as complete wallet history.
5. **No websocket subscriptions, mempool feed, trace API, token metadata registry, NFT indexing, or multi-chain support.**
6. Confirmation count and canonical block match are evidence fields, not a universal finality guarantee. Consumers must apply their own finality policy.
7. The prototype has bearer authentication but no deployed rate limiter, tenant isolation, usage metering, SLA, or production operations runbook. A second RPC host is not proof of organizational independence or a cryptographic finality certificate; it is a provider-response consistency check. For a demonstration, record each RPC operator and endpoint provenance separately; distinct hostnames alone do not establish independent operation.

## Security invariants

- No private keys, signing methods, wallet connection, transaction construction, broadcast, send, or transfer endpoints.
- No POST endpoint.
- No RPC URL supplied by callers; RPC target is server-configured to prevent SSRF.
- No caller-supplied arbitrary JSON-RPC method.
- Base mainnet chain ID is checked before data is returned.
- Input address/hash formats and block-range bounds are validated.
- Raw receipt/logs are returned as observed; interpretation is separate from evidence.
- A successful receipt does not prove buyer identity, buyer independence, service delivery, or customer acceptance.
- Keep production routing, secrets, deployment, merge, and release on HOLD until security review and independent acceptance.

## Local verification

From the repository root, run the focused suite with the worker's installed Vitest:

```bash
pnpm --dir workers/authichain-com exec vitest run src/base-readonly-api.test.ts
```

The test is also included in `workers/authichain-com/package.json`'s worker test script.

The tests use a mocked JSON-RPC transport and are included in the worker test script. They do not claim live-chain verification. A live read-only smoke test must be separately recorded with request/response hashes and no credentials.

## Next engineering gates

1. Add canonical response-hash and request-correlation evidence.
2. Add pagination cursor semantics that cannot skip same-block logs.
3. Add configurable token registry and metadata with provenance.
4. Add a dedicated indexer adapter for full native and token address history; keep provider selection server-side.
5. Add per-tenant authentication, quotas, abuse controls, and audit logs.
6. The handler is mounted in the `authichain-com` Worker and the Wrangler route is present; add/retain route-level regression coverage and verify the deployed route only after approval.
7. Run security review, exact-head CI, independent acceptance, and production approval before any deployment.

## Commercial boundary

Potential offering: a licensed, read-only Base evidence gateway and integration kit for transaction support, payment reconciliation, and x402 settlement verification. Coinbase must not be described as a customer, partner, endorser, or adopter unless it explicitly agrees in writing.
