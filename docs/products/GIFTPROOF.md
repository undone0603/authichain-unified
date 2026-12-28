# GiftProof — earned-work-to-gift evidence protocol

**Product thesis:** an autonomous agent may coordinate a gift, but it must not turn an unverified promise, contribution, or payment authorization into spendable gift funds. GiftProof binds a buyer-accepted work result, independently reconciled settlement, owner-authorized allocation, exact gift approval, purchase settlement, and fulfillment into one tamper-evident lifecycle.

## What is differentiated

Generic agentic shopping starts with a product search and ends at checkout. GiftProof starts earlier: it asks where the gift budget came from and whether the underlying work was accepted and paid. It then carries that provenance through owner authority, exact purchase approval, and delivery evidence.

The differentiator is the combined control chain:

1. **Buyer acceptance** — a named buyer's acceptance reference and deliverable digest.
2. **Independent settlement** — provider/chain settlement reference, proof digest, verifier identity and method. Pending, authorized, pledged, or synthetic funds do not qualify.
3. **Owner allocation** — a separate, hash-bound policy authorizes only a specified portion of settled earned revenue for gifts.
4. **Gift proposal** — exact product snapshot and return-policy digest.
5. **Exact owner approval** — approval binds the exact total, not a category-level guess.
6. **Purchase settlement** — merchant order, payment reference, and idempotency key.
7. **Fulfillment evidence** — a separate delivery/fulfillment reference and evidence digest.

This is a product hypothesis and a concrete implementation differentiator, **not proof that no other system in the world has implemented the same combination**. A first-in-world claim requires a dated, independently reproducible prior-art and competitor review plus a publicly inspectable implementation and evidence.

## Product boundary

- AuthiChain is the authority and evidence layer.
- AgentZ is the bounded execution coordinator.
- Gift Concierge is the user-facing research and gifting workflow.
- GiftProof is the lifecycle/evidence protocol that connects accepted work to a gift without conflating earning, allocation, approval, payment, and fulfillment.
- Payment rails remain provider-owned adapters. AuthiChain does not custody funds by virtue of recording evidence.
- Voluntary contributions are a distinct funding class and must never be labeled earned revenue. This initial reference flow intentionally accepts only `source_type=earned_service`.
- A hash chain detects edits to the recorded event sequence; it does not prove the truth of source events, authenticate actor identities, or replace independent provider verification.

## Reference implementation

- `agentz/core/giftproof.py` defines a strict state machine and hash-linked event export.
- `agentz/tests/test_giftproof.py` covers lifecycle ordering, role boundaries, earned-versus-contribution distinction, settlement gating, amount caps, and tamper detection.

## Production gates still required

This first vertical slice is **not a live payment product**. Before production use, integrate authenticated buyer/owner/provider identities with AuthiChain, independently verify payment-provider receipts and buyer acceptance evidence, persist events in a durable append-only store, add tenant isolation and replay/idempotency controls, connect a reviewed merchant-specific checkout adapter, reconcile refunds/chargebacks, and independently test fulfillment evidence. No live checkout or fundraising is enabled by this module.

## Defensible novelty claim

Use: **“A proof-carrying earned-to-gift workflow that binds buyer acceptance and independently reconciled revenue to owner-authorized gifting and fulfillment evidence.”**

Do not use: “world's first,” “unique,” “guaranteed returnable,” or “fully autonomous purchasing” until those claims have been independently established.
