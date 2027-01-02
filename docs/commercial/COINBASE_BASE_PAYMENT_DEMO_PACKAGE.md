# Coinbase Demonstration Package — Real Base Payment

**Status:** prepared; awaiting a real transaction hash and independent acceptance  
**Implementation PR:** https://github.com/undone0603/authichain-unified/pull/2860  
**Production:** HOLD; demonstration is direct read-only RPC and does not require deployment or API secrets

## Demonstration objective

Reproduce one real Base mainnet USDC payment using two separately operated RPC services, capture the transaction and raw receipt, compare the canonical block evidence, and produce a deterministic digest over the evidence and declared provider identities.

The demonstration does not claim that a chain receipt alone proves payer identity, buyer independence, x402 settlement, service delivery, or acceptance.

## Candidate transaction

The user's December 13 wallet screenshot shows USDC activity but does not expose a transaction hash, complete sender/recipient addresses, timestamp, or raw receipt. The visible `0x83...2913` asset identifier corresponds to the Base USDC token contract, not a complete wallet address.

Previously identified candidates, not yet independently verified:

- December 11, 2026 — $0.05 USDC (preferred candidate; newest exact-price candidate).
- December 4, 2026 — $0.10 USDC (higher-value alternative).

Neither candidate has an exact transaction hash or raw receipt in the available evidence. Do not fabricate or guess a hash.

## Zero-cost read-only provider pair

Default demonstration endpoints:

- **Base public RPC:** `https://mainnet.base.org`
- **Alchemy public Base RPC:** `https://base-mainnet.g.alchemy.com/public`

These are configured as two separate RPC endpoints. The API preserves both providers' raw transaction and receipt payloads inside the digest-bearing evidence response, and compares the complete normalized transaction/receipt objects rather than only selected fields. Before claiming independent-provider corroboration, the reviewer must verify the actual operator and upstream provenance for each service; different hostnames alone are not sufficient proof. No API keys, paid credits, or infrastructure are required for this read-only demonstration.

The implementation also verifies Base chain ID 8453 and refuses to call a transaction successful unless the receipt succeeds and the receipt block matches the canonical block returned by the primary RPC.

## Run the reproduction

From the repository root, after the transaction hash is supplied:

```bash
BASE_DEMO_TX_HASH=0x<64-hex-transaction-hash> \
pnpm --dir workers/authichain-com exec tsx scripts/base-payment-demo.ts
```

Optional overrides:

- `BASE_DEMO_PRIMARY_RPC_URL`
- `BASE_DEMO_SECONDARY_RPC_URL`
- `BASE_DEMO_PRIMARY_PROVIDER`
- `BASE_DEMO_SECONDARY_PROVIDER`

The script is read-only. It does not sign, construct, submit, broadcast, or transfer a transaction. It exits non-zero if the transaction is not successful, the canonical block check fails, the second RPC does not match, or the endpoints use the same hostname.

## Evidence outputs

The script emits a JSON package containing:

1. Chain ID and network.
2. Exact transaction hash.
3. Declared provider identities and endpoint hostnames.
4. Primary provider's raw transaction object and raw transaction receipt.
5. Secondary provider's raw transaction object and raw transaction receipt, retained in the response for independent comparison.
6. Receipt success/failure status.
7. Receipt block number/hash and canonical-block comparison.
8. Primary head block and confirmation count; secondary head and confirmation metadata.
9. Cross-provider comparison state.
10. SHA-256 evidence digest from the API, now binding both raw provider evidence sets.
11. A second SHA-256 demonstration digest binding the evidence digest to the transaction hash, chain, and declared provider identities.
12. Explicit claim boundaries for payer identity, settlement, delivery, and acceptance.

The JSON output must be preserved byte-for-byte with the exact source commit, command, Node version, and UTC collection time. The retrievedAt timestamp is descriptive metadata and is not part of the deterministic manifest digest.

## Acceptance criteria

| Gate | Pass condition |
|---|---|
| Transaction identity | Hash is supplied by owner/source record and resolves on Base mainnet |
| Settlement | Receipt status is `0x1`; transaction/receipt hashes and block identity agree |
| Canonicality | Primary provider's block at receipt height matches receipt block hash |
| Independent reproduction | Second provider returns matching transaction, receipt, and block facts |
| Operator independence | Reviewer verifies provider operators and upstream provenance, not just hostnames |
| Digest | Reviewer independently recomputes both SHA-256 digests from the saved evidence |
| Application settlement | Separately linked to AgentZ signal/order/settlement record |
| Delivery | Separately evidenced by the actual delivered artifact or service record |
| Buyer acceptance | Explicit buyer acceptance or independently verifiable completion criterion |
| Reproducibility | Independent reviewer reruns the read-only procedure from the exact commit |

## Engineering acceptance record

- Source review: `docs/security/BASE_READ_ONLY_EVIDENCE_SECURITY_REVIEW.md`.
- Mocked unit tests: `workers/authichain-com/src/base-readonly-api.test.ts`.
- CI inclusion: worker test script and root Vitest discovery.
- Exact-head required CI: outstanding.
- Independent reviewer and signed acceptance: outstanding.
- Live transaction reproduction: outstanding until the exact hash is provided.
- No production deployment, merge, API secret, or external commercial outreach has occurred.

## Coinbase presentation

The demo should be presented as an independent evidence-verification component complementary to Coinbase's existing CDP Onchain Data, not as a replacement for Coinbase transaction history or RPC infrastructure.

The proposed paid evaluation should use a Coinbase-selected payment/reconciliation workflow, named acceptance contact, written metrics, and a signed scope. No unpaid production integration, exclusivity, or IP transfer is included.
