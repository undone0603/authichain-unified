# AuthiChain Agent Store v0.1

**Status:** feature branch / draft implementation; not merged or production-deployed.

The Agent Store is the machine-readable service vending surface for existing AuthiChain capabilities. It lets an agent discover services, inspect limits and current payment terms, and request a non-binding quote. It does not create orders, settle payment, or grant an agent authority to spend.

## Surfaces

- Human storefront: \`GET /agent-store\`
- JSON catalog: \`GET /api/agent-store/catalog\`
- Well-known discovery document: \`GET /.well-known/ai-store.json\`
- Non-binding quote API: \`POST /api/agent-store/quote\`
- MCP tools: \`discover_services\` and \`quote_service\` on \`https://authichain.com/mcp\`

The quote API accepts only \`service_id\`, \`tier\`, \`currency\`, and \`max_budget_usd\`. Request size is bounded. Unknown fields, invalid tiers, unsupported currencies, and invalid budgets fail closed.

## Initial catalog

| Service                | Buyer / fulfillment                | Price / status                                                                  |
| ---------------------- | ---------------------------------- | ------------------------------------------------------------------------------- |
| \`seal.verify\`        | AI agent / synchronous x402 API    | Existing x402 tier schedule; available only when live registry binding is ready |
| \`record.verify\`      | AI agent / free MCP                | Free reference verifier                                                         |
| \`dpp.readiness\`      | AI agent / free MCP                | Free informational readiness check                                              |
| \`qron.scan\`          | AI agent / free MCP                | Free lookup of an existing presentation                                         |
| \`mcp.a2a.review.250\` | Agent or operator / human reviewed | $250 quote-only, manual acceptance                                              |
| \`dpp.workspace\`      | Human operator / Stripe            | Existing human checkout price and link from x402 catalog                        |
| \`qron.starter\`       | Human operator / Stripe            | Existing human checkout price and link from x402 catalog                        |

No second price registry is introduced. Paid x402 terms are read from the existing \`x402Catalog\` and health path. At request time, the HTTP 402 challenge returned by the paid resource is authoritative. Do not use catalog values as a substitute for the live challenge.

## Purchase and fulfillment boundaries

1. Discovery is read-only.
2. A quote is non-binding. \`max_budget_usd\` is a ceiling, not spending permission.
3. The paid API does not auto-pay. The agent must obtain separate buyer authorization and verify that the live x402 resource terms exactly match the buyer's limits before signing.
4. A missing registry record is not a counterfeit verdict. A valid signature does not establish physical authenticity, ownership, or custody.
5. The $250 MCP/A2A review is not an autonomous order. Buyer problem recognition, buyer authority and budget, written scope acceptance, and independently confirmed settled payment are required before any work.
6. Stripe checkout products remain human-only. The Agent Store cannot spend a human's card or create a checkout session.

All quote outputs explicitly mark \`binding=false\`, \`accepted=false\`, \`payment_authorized=false\`, \`settled=false\`, and \`side_effects=false\`.

## Deliberate exclusions

- No general marketplace for arbitrary third-party services.
- No autonomous wallet, agent treasury, budget grant, transaction signer, auto-pay, or settlement engine.
- No order acceptance or paid fulfilment workflow for manual work.
- No new payment facilitator, token, contract, database, migration, paid infrastructure, or dependency.
- No claim that AuthiChain is the world's first AI-agent vending machine. Existing autonomous commerce and machine-payment projects exist; the differentiator is evidence-bound, human-governed service commerce.

## Release checklist

- Run the AuthiChain worker tests, especially \`agent-store.test.ts\`, \`mcp-negotiate.test.ts\`, \`mcp-routes.test.ts\`, \`x402-routes.test.ts\`, and worker type checks.
- Confirm the catalog accurately reflects live \`x402Catalog\`, not a fixture.
- Confirm unauthenticated discovery and quote endpoints are read-only and return no payment authorization or order state.
- Review CSP/security headers, CORS policy, output privacy, and route precedence.
- Merge only through the protected PR gate. Deploy only after protected checks pass and a separately authorized release.
- After release, GET the storefront and discovery endpoints, call MCP \`tools/list\`, and run a non-binding manual quote; do not execute a payment as a smoke test.
