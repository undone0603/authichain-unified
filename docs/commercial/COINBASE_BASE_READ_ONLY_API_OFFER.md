# Coinbase Proposal: Read-Only Base Evidence Gateway

**Prepared by:** AuthiChain  
**Status:** confidential discussion draft; no outreach sent  
**Product:** Base Read-Only Evidence API  
**Code status:** prototype branch; handler and route config are present, but not deployed or independently accepted

## The problem

Wallet and payment operations need dependable, auditable answers to questions such as:

- What happened in this transaction?
- Did it succeed, which block included it, and is that block still canonical?
- Which USDC Transfer events involved this wallet?
- Can support, reconciliation, risk, and x402 payment systems retrieve the same raw chain evidence without granting transaction authority?

Coinbase already operates its own blockchain infrastructure and may have internal equivalents. This proposal is therefore not a claim that Coinbase lacks this capability. It is an offer to evaluate whether AuthiChain's evidence normalization, provenance, and independent-verification layer can reduce integration or reconciliation work in a specific Coinbase workflow.

## Proposed product

A read-only Base evidence gateway with:

1. Transaction-by-hash retrieval: transaction, raw receipt, block reference, status, confirmations, and canonical-block comparison.
2. Bounded ERC-20 Transfer history by address and token contract.
3. Explicit chain identity and source metadata.
4. Deterministic response shapes suitable for support tooling, audit trails, reconciliation, and agent/MCP integrations.
5. A future indexed-history adapter for complete native and token address activity.
6. Optional cryptographically signed evidence receipts, reusing AuthiChain's existing receipt-verification primitives where appropriate.

## Prototype evidence

The current repository already contains a Base USDC x402 receipt verifier, a Python settlement-proof implementation, and a USDC Transfer-log revenue scanner. The new prototype adds a generic read-only client and authenticated HTTP handler.

Repository paths:

- `workers/authichain-com/src/base-readonly-api.ts`
- `workers/authichain-com/src/base-readonly-api.test.ts`
- `docs/products/BASE_READ_ONLY_EVIDENCE_API.md`

The prototype is deliberately not mounted or deployed. Its tests use mocked RPC responses. Live-chain performance, full address-history coverage, and independent acceptance are not yet claimed.

## What Coinbase would evaluate

A technical evaluation should compare the gateway against Coinbase's existing node, indexer, and internal wallet-history capabilities. The useful question is not whether AuthiChain can replace Coinbase infrastructure; it is whether an independently verifiable evidence contract provides incremental value.

Suggested evaluation criteria:

- Correct transaction and receipt retrieval on Base.
- Canonical block comparison and explicit confirmation semantics.
- Accurate ERC-20 transfer decoding, including USDC.
- Clear distinction between raw chain facts and inferred payment classifications.
- Reproducible evidence records with stable hashes.
- Read-only isolation: no wallet keys, signing, transaction submission, or transfer permissions.
- Operational cost, latency, coverage, and failure behavior compared with Coinbase's current stack.

## Proposed engagement

**Phase 1 — paid technical evaluation.** Agree one Coinbase-owned workflow, acceptance contact, data scope, traffic profile, and success metrics. Deliver a time-boxed integration proof with a written comparison against Coinbase's current method.

**Phase 2 — production license or integration.** If the evaluation passes, negotiate one of:
- a non-exclusive software license and annual support;
- a hosted API and support agreement; or
- a source-code / IP acquisition, subject to title, dependency, contributor, and open-source-license diligence.

Pricing should be set only after Coinbase confirms the workflow, volume, deployment model, security requirements, and ownership preference. No unpaid production work, broad IP assignment, exclusivity, or transfer of repository ownership is included in this draft.

## What is not being represented

- No claim that Coinbase requested or endorses this product.
- No claim that the prototype provides complete wallet history today.
- No claim of production readiness, SLA, audit certification, or independent acceptance.
- No Coinbase-specific code or proprietary Coinbase data is included.
- No access to Coinbase internal systems is assumed.

## Requested next step

A technical discovery session with the Coinbase team responsible for Base data, wallet infrastructure, developer platform, or payments reconciliation. The first decision is whether a bounded paid evaluation is useful relative to Coinbase's existing infrastructure.

## Commercial safeguards

- Keep AuthiChain IP and repository ownership with its current owner unless a separately negotiated written agreement says otherwise.
- Grant no exclusivity or source assignment during evaluation.
- Scope deliverables, acceptance criteria, and payment milestones in a signed statement of work.
- Do not incur paid RPC, infrastructure, travel, or contractor costs without explicit authorization and a funded customer scope.
- Do not publish customer names, logos, claims, or evaluation results without written permission.
