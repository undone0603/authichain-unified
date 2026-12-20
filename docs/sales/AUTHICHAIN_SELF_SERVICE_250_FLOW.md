# AuthiChain $250 MCP/A2A self-service flow — reference model

**Status: offline reference state machine; not production checkout or fulfillment.**

The existing Agent Store already exposes service discovery and a non-binding quote for
\`mcp.a2a.review.250\`. The public A2A endpoint is currently an anonymous, stateless
demonstration. This reference model defines and tests the complete intended order
lifecycle without pretending those adapters already exist.

## Lifecycle

1. Discover and quote the fixed $250 service (existing MCP/Agent Store surface).
2. Create an order only after an independently authenticated buyer principal is
   supplied by a future identity adapter.
3. Accept the exact offer version, scope, amount and currency as that same buyer.
4. Attach a one-time Stripe Checkout Session bound to the order ID.
5. Mark paid only from a verified \`checkout.session.completed\` event whose session,
   order metadata, payment status, currency, amount and PaymentIntent all match.
6. Start evaluation only after settlement.
7. Deliver a report with a SHA-256 digest.
8. Record buyer acceptance only from the same independently authenticated buyer and
   for the exact delivered digest.

## Reference test

Run with Node 22 or later:

\`\`\`sh
node --test scripts/ci/agentz-self-service-250-flow.test.mjs
\`\`\`

The tests use synthetic principals, a synthetic Stripe session/webhook and a synthetic
report digest. They test transition logic and fail-closed gates; **they do not prove
Stripe settlement, buyer identity, A2A interoperability, persistent storage, execution,
delivery, or a production deployment**.

## Production adapters still required

- Authenticated buyer/agent identity and independent proof of purchasing authority.
- Durable, tenant-scoped order storage and replay/idempotency controls (the public A2A
  memory store must not be reused for cross-request order persistence).
- Stripe Checkout Session creation after acceptance, plus signature-verified webhook
  ingestion and independent PaymentIntent reconciliation.
- A bounded AgentZ fulfillment executor that consumes only a paid, accepted order and
  stores evidence/artifact hashes.
- Authenticated order-status, cancellation/refund, report retrieval and buyer-acceptance
  endpoints, plus A2A task mapping and authorization on every task operation.
- Exact-head CI, security review and an explicitly authorized production deployment.

No live charge, email, external message, database write, order, deployment or fulfillment
is performed by this reference model. No real buyer acceptance or revenue is implied.
