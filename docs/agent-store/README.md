# AuthiChain Agent Store v0.2

**Status:** feature branch / draft implementation; not merged or production-deployed.

The Agent Store is the machine-readable service vending surface for AuthiChain. Discovery and quotes remain read-only. The $29 QuickCheck adds a separate purchase boundary: the buyer creates a scoped order, signs an exact EIP-191 mandate, transfers Base USDC, and submits the transaction hash. AuthiChain independently verifies the token-transfer receipt and safe-block inclusion before triggering a read-only report.

## Surfaces

- Human storefront: \`GET /agent-store\`
- JSON catalog: \`GET /api/agent-store/catalog\`
- Well-known discovery document: \`GET /.well-known/ai-store.json\`
- Non-binding quote API: \`POST /api/agent-store/quote\`
- MCP tools: \`discover_services\` and \`quote_service\` on \`https://authichain.com/mcp\`
- QuickCheck order challenge: \`POST /api/agent-store/quickcheck\`
- Buyer authorization: \`POST /api/agent-store/quickcheck/authorize\`
- Settlement and automatic delivery: \`POST /api/agent-store/quickcheck/settle\`
- Signed-buyer status/recovery: \`POST /api/agent-store/quickcheck/status\`

## $29 QuickCheck purchase flow

The catalog service ID is \`mcp.a2a.quickcheck.29\`. It costs exactly 29.00 USDC on Base mainnet (chain 8453), paid to the already designated AuthiChain treasury address. This is a custom HTTP 402 \`base-usdc-transfer\` scheme; it is **not** the blocked PayAI x402 settlement path and does not claim x402 interoperability.

1. Create an order by POSTing \`protocol\` (\`mcp\` or \`a2a\`), \`endpoint_url\`, \`buyer_address\`, and optionally up to three \`tool_names\` to the order path. The server persists a random order ID and returns HTTP 402 with the exact amount, Base USDC contract, treasury, expiry, and EIP-191 message.
2. The buyer signs the exact returned message with \`personal_sign\`. The message binds service ID, amount, chain, token, treasury, buyer address, order ID, protocol, endpoint, selected tool/skill names, expiry, and nonce.
3. POST \`order_id\` and \`signature\` to \`/authorize\`. The server recovers the signer and requires it to match the buyer address in the order.
4. The buyer sends exactly 29.00 USDC from that address to the listed treasury on Base and POSTs \`order_id\` plus \`transaction_hash\` to \`/settle\`. The buyer pays Base network gas. On-chain token transfers are irreversible.
5. Before any delivery, AuthiChain reads Base mainnet independently and verifies chain ID, successful transaction receipt, exact USDC contract, exact Transfer event, authorized buyer as sender, treasury as recipient, exact 29,000,000 atomic units, canonical block hash, and inclusion in the Base \`safe\` block. A signature, wallet balance, HTTP 402 response, submitted transaction hash, or facilitator response alone is not settlement evidence.
6. After the order ledger atomically claims the verified transaction, the Worker claims a delivery lease and runs the report. Duplicate settlement requests return the existing order and do not start concurrent deliveries. A failed Worker run can be retried through the signed-buyer status endpoint after the lease expires.

The EIP-191 mandate proves that the buyer address signed those exact purchase terms. It does not prove facts about the buyer's human operator or any off-chain delegation policy beyond control of that address. The first implementation accepts recoverable EOA personal-sign signatures; contract-wallet signature standards such as ERC-1271 are not included.

## Report scope

- **MCP:** performs \`initialize\` and \`tools/list\`, then hashes the input schema for up to three selected tools. It does not invoke MCP tools.
- **A2A:** retrieves the supplied public Agent Card and hashes up to three selected skill descriptions. It does not send an A2A task.
- Both protocols are limited to public HTTPS URLs. IP literals, local hostnames, credentials embedded in URLs, query strings, and redirects are rejected. No buyer credentials, cookies, or secrets are collected or forwarded.
- Report results include a machine-readable JSON summary and SHA-256 digest. A failed/unavailable target still receives a report of the observed failure; \`delivered\` means the report was produced, not that the target passed.
- Target annotations and Agent Card claims are self-asserted metadata. No tool execution, production write, certification, or independent acceptance is implied.

## Initial catalog

| Service | Buyer / fulfillment | Price / status |
| --- | --- | --- |
| \`seal.verify\` | AI agent / synchronous x402 API | Existing x402 tier schedule; available only when the live registry binding is ready |
| \`record.verify\` | AI agent / free MCP | Free reference verifier |
| \`dpp.readiness\` | AI agent / free MCP | Free informational readiness check |
| \`qron.scan\` | AI agent / free MCP | Free lookup of an existing presentation |
| \`mcp.a2a.quickcheck.29\` | AI agent / automatic read-only report | $29 USDC; signed Base purchase flow |
| \`mcp.a2a.review.250\` | Agent or operator / human reviewed | $250 quote-only, manual acceptance |
| \`dpp.workspace\` | Human operator / Stripe | Existing human checkout price and link from x402 catalog |
| \`qron.starter\` | Human operator / Stripe | Existing human checkout price and link from x402 catalog |

The $29 Stripe QRON Starter Pack is separate and is never reused for QuickCheck. No price or entitlement registry is shared between those products.

## Purchase and fulfillment boundaries

1. Discovery and quote remain read-only. A budget ceiling is not spending permission.
2. QuickCheck requires both an order-specific buyer signature and a matching on-chain transfer; it never spends a buyer wallet or holds a signing key.
3. Settlement fails closed if Base RPC, the order database, signature validation, receipt data, canonical block comparison, or safe-block finality is unavailable.
4. Paid delivery is restricted to public endpoint discovery and metadata/schema checks. No credentials, tool invocations, A2A tasks, production writes, or external side effects.
5. The $250 MCP/A2A review remains a distinct human-reviewed service. Buyer problem recognition, buyer authority and budget, written scope acceptance, and independently confirmed settled payment are still required before that work.
6. Stripe checkout products remain human-only. The Agent Store cannot spend a human's card.
7. A paid report is not buyer acceptance. Record buyer acceptance separately; do not infer it from a 200 response or a completed delivery state.

## Persistence and release requirements

- D1 table: \`agent_store_quickcheck_orders\`, created by \`workers/authichain-com/migrations/0003_agent_store_quickcheck_orders.sql\`.
- The protected deployment workflow must apply the remote D1 migration before Worker promotion. The existing Worker deployment token is intentionally scoped without D1 write rights; configure a separate account/database-scoped D1 migration token as \`AUTHICHAIN_PRODUCTION_D1_API_TOKEN\`. Without that secret, the protected deployment must fail closed.
- The new Worker route must not be enabled in production before the D1 migration exists.
- No new facilitator, paid API, or new infrastructure is introduced.

## Release checklist

- Run the AuthiChain Worker test suite, including \`agent-store.test.ts\` and \`quickcheck-orders.test.ts\`, plus the existing MCP route, x402, routing, and Worker type checks.
- Apply the D1 migration to the production \`authichain-db\` before promoting the Worker version.
- Verify a no-order request returns HTTP 402 and does not indicate authorization or settlement.
- Verify invalid signatures, wrong chain, wrong token, wrong sender, wrong recipient, wrong amount, duplicate transaction hashes, expired authorization, non-canonical blocks, and unavailable \`safe\` block all refuse fulfillment.
- Verify one exact signed and settled transaction produces one report and duplicate settlement/status requests return the same report.
- Review endpoint egress controls. The current hostname/redirect policy is bounded, but DNS rebinding defenses must be reviewed before exposing this fetch service broadly.
- Merge only through the protected PR gate. Deploy only after protected checks pass and a separately authorized release.
