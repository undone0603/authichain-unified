# Public MCP/x402 Listing Verification Pilot

**Release state: HOLD — hidden and not available for purchase.** This is a bounded one-time service offer, not a software subscription.

## Commercial terms

- Fixed service subtotal: **$75 USD** once; no recurring billing.
- Scope: up to 25 public HTTP(S) URLs supplied by an authorized customer.
- Included: read-only HTTP reachability/status/latency; public MCP initialize and `tools/list` checks where available; x402 unpaid challenge/402 response, payment headers and manifest checks; comparison with supplied listing metadata.
- Deliverables: findings CSV, findings JSONL, Markdown summary with evidence references and exceptions, and SHA256SUMS.
- Delivery target: within two business days after payment and complete inputs; one correction pass.
- Excluded: credentials, paid RPC/API usage, payment transactions, production changes, penetration testing, fuzzing and load testing.

## Stripe records

- Product: `prod_VoDNMuSwDcfUw9` (`Public MCP/x402 Listing Verification Pilot`).
- Product tax code: `txcd_20060017` (`Technical Support Services`), proposed product-level classification.
- Price: `price_1UmaxyGqTruSqV8TbC5kqqyF`, $75.00 USD (7,500 cents), one time.
- Both Stripe Product and Price are inactive. Catalog entry is `available: false`; the public list filters it out and the checkout router rejects direct purchase.
- Future Checkout must use the product-attached Price and `automatic_tax.enabled=true`. The webhook compares the order amount to Checkout `amount_subtotal`, verifies `amount_total = amount_subtotal + amount_tax`, and books service subtotal separately from tax. Promotion codes remain disabled.
- The account-wide tax preset is unchanged. Price `tax_behavior` remains `unspecified` and relies on the configured account default; confirm buyer-facing treatment with a qualified tax advisor before first sale. Stripe's code is a classification input, not a legal tax determination.

## Customer authorization and acceptance boundary

Before a future checkout is enabled, the customer must submit 1–25 valid HTTP(S) URLs and affirm:

> I confirm that I am authorized to request read-only checks of the public URLs I submit and accept the stated scope and restrictions. I understand that admin credentials, payment transactions, paid RPC/API calls, production changes, penetration testing, fuzzing and load testing are excluded.

The service-order details record the supplied URL list, confirmation timestamp, statement and version `public-mcp-x402-pilot-v1`.

Keep these records separate:

1. **Buyer authorization:** account-bound scope confirmation and submitted URLs.
2. **Payment settlement:** signed Stripe webhook proving `complete` + `paid`, matching one-time USD subtotal, PaymentIntent, tax and gross total; atomic pending-to-paid claim and ledger writes.
3. **Delivery evidence:** delivered-file hashes and a transmission/receipt record.
4. **Buyer acceptance:** attributable external acceptance of the delivered scope/results. Internal checks and self-issued reports do not provide this evidence.

## Current status — 2026-12-14

- Product and Price exist in Stripe but are inactive; no live checkout, payment link, or charge was created.
- Catalog entry is hidden and the checkout API rejects direct attempts to buy it. Guest checkout is not implemented; the existing service order requires an AuthiChain login.
- The feature branch is for draft review only; no merge or deployment is authorized by this change.
- The internal sample report `authichain-public-mcp-x402-pilot-sample.zip` is not a customer's paid report. MCP discovery was observed, but MCP initialize/tools/list and the unpaid 402 challenge were not independently verified in the sample. Older x402 health/catalog evidence is marked stale.
- No external buyer acceptance, matched non-test $75 settlement, or customer-accepted delivery has been evidenced. Do not report the commercial milestone as reached until all three are attributable.

## Fulfillment work still required before activation

This branch does not yet execute customer-supplied network checks, generate a report from arbitrary customer URLs, transmit deliverables, or capture external acceptance. It records buyer authorization/intake and implements tax-aware service-order settlement only. Do not activate the offer until a constrained read-only runner is implemented and reviewed. That runner must reject private, loopback, link-local and reserved IPv4/IPv6 destinations after DNS resolution; revalidate every redirect and resolved address; enforce time, response-size, redirect and per-host limits; and never send credentials or perform payment transactions. A fulfillment step must hash outputs, record a delivery receipt, and preserve buyer acceptance as separate evidence.
