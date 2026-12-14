# Public MCP/x402 Listing Verification Pilot — $75

**Status: OFFER STAGED / INACTIVE. No buyer acceptance, checkout, payment, or completed delivery is evidenced.**

This document describes a bounded, one-time technical verification service. It is not a software subscription, security certification, MCP Registry endorsement, or guarantee that an endpoint is safe or compliant.

## Commercial object identity

The live Stripe catalog contains a dedicated service product and one-time price:

- Product: `Public MCP/x402 Listing Verification Pilot`
- Product ID: `prod_VoDNMuSwDcfUw9`
- Price ID: `price_1UmaxyGqTruSqV8TbC5kqqyF`
- Price: USD 75.00, one-time (7,500 cents)
- Product tax code: `txcd_20060017` — Technical Support Services
- Classification status: proposed
- Product active: false
- Price active: false
- Checkout session / payment link: none created

The product code is set at the product level only. The account-wide preset remains unchanged at `txcd_10000000`. The Price tax behavior is currently `unspecified`, using the account default `inferred_by_currency`. The buyer-facing tax presentation (USD 75 plus applicable tax versus USD 75 total including applicable tax) is unresolved. Do not activate the product, create checkout, or tell a buyer a final total until the owner decides the price presentation and tax treatment is reviewed. Stripe's product code and settings are not legal advice and do not settle taxability in every jurisdiction.

## Fixed scope

One prepaid service covers **up to 25 customer-supplied public URLs**. The customer must affirm that they are authorized to request the read-only checks.

### Included checks

1. HTTP reachability, status code, and response latency.
2. Public MCP discovery and protocol metadata; where available, read-only `initialize` and `tools/list` behavior.
3. Public x402 payment-required challenge metadata, including exposed resource, network, asset, amount, and protocol fields. A 402 challenge is observed as metadata only; no payment is made.
4. Comparison of observed public behavior with metadata and expected values supplied by the customer.
5. Classification of each URL as pass, fail, warning, or not tested, with the reason and observation time.

### Deliverables

- CSV row per URL/check.
- JSONL machine-readable observations.
- Markdown summary with scope, method, timestamps, findings, and limitations.
- `SHA256SUMS` for all delivered artifacts.

Delivery target: within two business days after both payment settlement and receipt of a complete input file. One correction pass is included for factual/transcription errors in the report. Corrections do not expand scope or add retesting of changed endpoints.

### Exclusions

No credentials, authenticated/private endpoints, admin access, payment transactions, wallet/signature operations, paid RPC/API calls, production changes, exploitation, penetration testing, fuzzing, load testing, vulnerability certification, legal/compliance certification, or guarantee of a third party's service. Any check that would cross these boundaries is marked not tested and requires a separately agreed scope.

## Buyer acceptance evidence

Before any checkout is activated, retain a human-originated acceptance that identifies the buyer and explicitly confirms both authority and scope. An automated ticket receipt, page view, quote request, protocol 402, or silence is not acceptance.

Suggested acceptance text:

> I accept AuthiChain's USD 75 one-time Public MCP/x402 Listing Verification Pilot for up to 25 public URLs. I confirm I am authorized to request the stated read-only checks and accept the scope, deliverables, exclusions, and tax/price presentation shown at checkout.

The actual checkout terms must match the buyer-approved price presentation. Do not infer consent from a click, inbound support ticket, or prior technical discussion.

## Evidence and sale-state boundaries

| Stage | Minimum evidence | Current status |
|---|---|---|
| Offer staged | Stripe product + price read-back | Confirmed; both inactive |
| Buyer interest | Human reply expressing need | Not established |
| Purchaser authority | Verifiable buyer authority | Not established |
| Scope acceptance | Explicit human acceptance tied to this scope version | Not established |
| Payment | Non-test, successful Stripe Checkout + linked succeeded PaymentIntent | Not established |
| Available funds | Positive available balance transaction | Not established |
| External attribution | Buyer shown to be unaffiliated with AuthiChain / not house traffic | Not established |
| Delivery | Actual artifact set with SHA-256 manifest | Not established |
| Customer acceptance | Human acceptance tied to exact delivered digest | Not established |
| Bank payout reconciliation | Stripe payout reconciled to bank evidence | Not established |

Do not record a sale, mark a deal Closed Won, or claim revenue until an independent authenticated review establishes the required payment, outside-buyer, fulfillment, and reconciliation evidence. Internal test fixtures never satisfy these stages.

## Stack implementation and verification

The offer uses the existing `scripts/ci/agentz-qualification-to-win.mjs` gate. The package key is `public_mcp_x402_listing_verification_pilot`; its expected amount is 7,500 cents. The gate requires buyer, authorization, checkout, payment-intent, available balance, outside-buyer, accepted fulfillment digest, and bank-payout evidence. It deliberately remains `HOLD` for quote release and never creates charges or sends messages. Even a synthetically complete manifest returns `EVIDENCE_CONSISTENT_UNATTESTED`, not an accepted WIN.

The reusable no-payment MCP smoke is `scripts/ci/glama-mcp-free-smoke.mjs`. It is limited to public GET discovery, MCP `initialize`, `tools/list`, and a free nonbinding `negotiate` quote-only request. It must never call the paid `verify` tool. A mock test pass is not live protocol evidence, and a live protocol smoke is not a paid sale.

## Acquisition and activation holds

- No unsolicited follow-up while a buyer conversation is pending.
- No self-payment, test payment, fake review, fabricated buyer, or fabricated acceptance.
- No new infrastructure, paid test calls, paid browser credits, or paid external RPC.
- No production deployment, product activation, payment-link creation, or checkout publication until the owner explicitly releases the applicable hold.
- Current leads: MCP Market has no recent human reply in the checked inbox; Glama's latest response is an automated ticket receipt only; PayAPI's previous response concerned free listing updates, not a purchase.
- If a buyer expresses real interest, record the exact human response, verify authority and suppression status, agree scope and total price, then request explicit owner release before activating a customer-facing payment path.

The acceptance milestone is one genuine outside buyer's explicit acceptance, one matched non-test USD 75 settlement, verified fulfillment of the same agreed scope, and customer acceptance tied to the delivered artifact digest. None of those buyer-dependent milestones is claimed by this document.
