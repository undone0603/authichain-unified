# GiftProof — Prior-Art Review & Commercialization Evaluation

> **Date Reviewed:** 2026-12-28 UTC | **Status:** Working protocol + durable SQLite store + offline verifier (`live_checkout_enabled: false`)
> **Novelty Discipline:** This document supports **differentiation, NOT a "world's first" claim**. Do not assert uniqueness without independent patent/literature clearance.

## 1. Competitor & Prior-Art Comparison Matrix (Public Capabilities Reviewed 2026-12-28)

| Platform / Protocol | Primary Focus | Buyer Acceptance -> Settled Earned Work Link | Owner Allocation + Exact Terms Receipt | Independent Offline Zero-Import Verifier | Functional Overlap |
|---|---|---|---|---|---|
| **Stripe Agent Toolkit / SPT** | Tokenized card checkout & payment intents | No | Partial (scoped payment token) | No | Checkout & payment adapter |
| **Visa Intelligent Commerce / TAP** | Cardholder-approved agentic payments | No | Partial (tokenized passkeys/limits) | No | Delegated card authority |
| **Mastercard Agent Pay** | Agentic tokenized payment rails | No | Partial | No | Payment authorization |
| **Coinbase x402 / AgentKit** | HTTP `402` USDC settlement on Base | No | Wallet limits only | On-chain tx only | Micropayment transport |
| **Skyfire KYAPay** | Agent identity + checkout credentials | No | Partial (KYA limits) | No | Agent identity at checkout |
| **Nevermined Pay** | AI services metering & x402 facilitator | Metering receipt | No gift allocation chain | No | Per-call monetization |
| **Crossmint Agent Wallets** | Managed wallets & card/USDC checkout | No | Partial | No | Wallet + checkout rail |
| **Natural** | MCP-aware ACH/wire/RTP agent payments | No | Partial | No | Real-money B2B settlement |
| **OpenAI ACP / Google AP2** | Commerce & payment mandate specs | No | Mandate specs (emerging) | No | Checkout/mandate schemas |
| **GoFundMe / Stripe Connect** | Voluntary personal fundraising | No | Platform payout rules | No | Campaign intake only |
| **GiftProof (This Repo)** | **Combined earned-work -> gift lifecycle** | **Yes** (`work_accepted -> payment_settled`) | **Yes** (`gift_fund_allocated -> gift_approved`) | **Yes** (`scripts/verification/giftproof_verifier.py`) | Composes with optional rails above |

**Conclusion:** Payment rails, wallets, and mandate protocols exist widely across the market. GiftProof's **narrowest defensible novelty hypothesis** is:
> *"A proof-carrying earned-to-gift workflow that binds buyer acceptance and independently reconciled revenue to owner-authorized gifting and fulfillment evidence."*

**Do NOT claim:** "world's first", "unique in history", "guaranteed returnable", or "fully autonomous real-money purchasing".

## 2. Commercialization Evaluation (Verified Settled External Revenue: **`$0.00`**)

| Rail / Entity | Model | Status | Constraint |
|---|---|---|---|
| **AuthiChain** | Dev tier, verification API, `$250` 1-case MCP/A2A pilot | Open offers (`$0.00` settled) | Payment precedes fulfillment |
| **AgentZ** | Bounded execution / orchestration workshops | Prototype / self-tested | Keep trust authority separate |
| **Gift Concierge** | Consumer premium / family plans / concierge | Sandbox demo only | Live checkout **HELD** |
| **GiftProof** | Evidence verification fees / enterprise licensing | Working store + verifier | Requires independent external reproduction |
| **Merchant Ecosystem** | Integrations / disclosed affiliates | Not started | Zero fabricated merchant agreements |

**Smallest Credible Paid Use Case:** Fixed-scope **`$250` MCP/A2A or single-flow verification receipt pilot** — proves willingness to pay before building live consumer checkout or public fundraising compliance.
