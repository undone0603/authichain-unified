# Coinbase Proposal: Independent Base Payment Evidence

**Prepared by:** AuthiChain  
**Status:** confidential discussion draft; no outreach sent  
**Product:** AuthiChain Base Evidence Verification Layer  
**Code status:** prototype branch; handler and route config are present, but not deployed or independently accepted

## Positioning

Coinbase already offers CDP Onchain Data for Base, including Node/RPC access, SQL API, webhooks, token balances, and pre-indexed Address History. Its public documentation describes enterprise-grade infrastructure, sub-500ms response times, and historical address data:

- https://www.coinbase.com/developer-platform/products/data-api
- https://docs.cdp.coinbase.com/data/get-started/overview

AuthiChain should not pitch a duplicate wallet-history or RPC product. The opportunity to validate is narrower: an independent evidence layer that checks selected transaction facts against a separately operated Base RPC source, normalizes the receipt, and produces a deterministic evidence digest that a downstream system can retain and independently reproduce.

This is a hypothesis to test with Coinbase, not a claim that Coinbase lacks internal verification systems or needs an external provider.

## Proposed product

A read-only Base evidence verification component for payment operations, x402, support, reconciliation, and agentic commerce:

1. **Transaction-by-hash evidence:** transaction, raw receipt, block reference, success/failure status, confirmations, and canonical-block comparison.
2. **Cross-provider comparison:** optionally compare transaction/receipt/block facts from two distinct RPC hostnames. Results distinguish matched, mismatch, unavailable, same-provider, and not-configured states.
3. **Deterministic evidence digest:** SHA-256 over a stable normalized evidence payload so a stored record can be checked for byte-level change.
4. **Bounded token transfer history:** incoming/outgoing ERC-20 Transfer logs for a selected token contract and explicit block range.
5. **Separation of facts and conclusions:** raw chain evidence remains distinct from x402 classification, payer independence, service delivery, customer acceptance, and legal interpretation.
6. **Future signed evidence receipts:** reuse AuthiChain's Ed25519/JWS receipt primitives only after a separate signing policy, key custody, and independent verifier review.

## Prototype evidence

The current branch adds:

- `workers/authichain-com/src/base-readonly-api.ts`
- `workers/authichain-com/src/base-readonly-api.test.ts`
- `docs/products/BASE_READ_ONLY_EVIDENCE_API.md`

It also mounts a GET-only, bearer-authenticated handler in the AuthiChain landing Worker and adds a specific Wrangler route. The API remains disabled until a strong `BASE_READ_API_TOKEN` is configured; no secret has been set and no deployment has occurred.

The prototype tests are mocked unit tests. A local focused test attempt could not start because Vitest is not installed in the laptop checkout. A dependency-free Node smoke test is queued separately. No live-chain, performance, production-readiness, or independent-acceptance claim is made.

## Proposed Coinbase evaluation

The evaluation should use a Coinbase-selected transaction sample or payment workflow and compare:

- Coinbase's native CDP Data API / Node / SQL outputs;
- AuthiChain's read-only receipt retrieval and canonical-block checks;
- a second independently hosted RPC response;
- deterministic evidence digest reproduction by a Coinbase-controlled verifier.

Acceptance criteria should be agreed before work begins:

- transaction hash, chain ID, receipt status, block number/hash, and key receipt logs match the expected Base facts;
- cross-provider mismatch and provider outage are explicit, never silently passed;
- evidence digest reproduces from the normalized payload;
- no signing, key custody, transaction submission, or transfer permission is required;
- latency, reliability, and operational cost are measured against Coinbase's existing stack;
- no payment is classified as a paid x402 settlement solely because a token transfer exists; payer authorization and application delivery remain separate evidence.

## Commercial structure

**Phase 1 — paid technical evaluation.** A scoped, time-boxed proof of value with a Coinbase-owned workflow, sample data, named acceptance contact, and written metrics. Coinbase supplies or approves the test transactions and verifier environment.

**Phase 2 — production license or integration.** If Phase 1 passes, negotiate a non-exclusive software license with support, a hosted evidence-verification service, or a separately priced source/IP acquisition after title and dependency diligence.

Pricing is intentionally not fixed until Coinbase confirms workflow, transaction volume, hosting requirements, security review, support expectations, and whether it wants a license, service, or acquisition. No unpaid production work, broad IP assignment, exclusivity, or repository ownership transfer is included in this draft.

## What is not being represented

- Coinbase has not requested, approved, purchased, or endorsed this product.
- AuthiChain does not replace Coinbase CDP Onchain Data, Base RPC, SQL, or Address History.
- The prototype does not provide complete native-coin or all-token address history.
- Two RPC hostnames do not prove organizational independence or finality.
- No production SLA, audit certification, or independent acceptance exists yet.
- No Coinbase-specific code or proprietary Coinbase data is included.

## Requested next step

Seek a technical discovery conversation with the Coinbase team responsible for CDP Onchain Data, payments, x402, or developer infrastructure. Coinbase's official CDP product page provides a “Talk to our team” route and a “Start Building with Coinbase” interest form: https://www.coinbase.com/developer-platform/developer-interest?country=US&currency=USD. The first question is whether an external, reproducible evidence record solves a concrete reconciliation or support problem that Coinbase's native tools do not already solve.

The companion demonstration plan is `docs/commercial/COINBASE_BASE_PAYMENT_DEMO_PACKAGE.md`; the current preliminary security findings and independent-review checklist are `docs/security/BASE_READ_ONLY_EVIDENCE_SECURITY_REVIEW.md`. Do not submit the interest form or claim a completed demonstration until a real transaction hash, two-provider evidence package, exact-head CI, and independent acceptance are available.

## Commercial safeguards

- Keep AuthiChain IP and repository ownership with its current owner unless a separately negotiated written agreement says otherwise.
- Grant no exclusivity or source assignment during evaluation.
- Define deliverables, acceptance criteria, and payment milestones in a signed statement of work.
- Do not incur paid RPC, infrastructure, travel, or contractor costs without explicit authorization and a funded customer scope.
- Do not publish customer names, logos, claims, or evaluation results without written permission.
