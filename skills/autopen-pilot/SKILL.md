---
name: autopen-pilot
description: Sellable TRL 7 Autopen Pilot skill extending AuthiChain's existing evidence-audit and A2A probe stack for read-only discovery audits, minimal remediation diffs, independent agent402.tools validation evidence capture, and SHA-256 hash-chained Proof-or-Block receipts.
---

# Autopen Pilot — Proof-or-Block Agent Readiness Audit

Autopen Pilot is a fixed-scope, read-only technical audit and remediation workflow for AI agents, A2A endpoints, MCP servers, and x402 payment-gated APIs. It **extends existing `undone0603/authichain-unified` modules** rather than duplicating them.

> **Repo baseline note (verified Dec 30, 2026):** No path named `autopen`, `auto-pen`, `auto_pen`, `pentest`, or `playdough` exists on `main` (7,368 entries) or in Google Drive/Keep. This skill builds directly on the verified existing repo components below.

## Reused Existing Repo Base (`undone0603/authichain-unified`)

- `skills/authichain-dpp-evidence-audit/scripts/evidence_manifest.py` — existing SHA-256 evidence-manifest generator.
- `scripts/a2a_post_probe.py` — existing discovery-only-by-default A2A JSON-RPC probe client.
- `scripts/alliances/a2a-card-evidence-audit.mjs` — existing offline A2A Agent Card evidence auditor (pinned to `https://authichain.com/api/a2a` for AuthiChain self-audits; must be parameterized or replaced with a target-configurable card auditor before auditing external customer hosts).
- `scripts/autonomy/probes.mjs` — existing autonomy readiness probes.
- `workers/authichain-com/src/pilot-page.ts` — live `/pilot` offer route (merged via PR `#3068`).
- `workers/_shared/estate-agent-discovery.ts` — shared estate agent discovery helper.
- `src/lib/x402.ts` — canonical x402 v2 helper bound to `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` (`BASE_USDC`).
- `workers/authichain-signal` — live Signal x402 worker.

## Commercial Tiers

| Tier | Scope | Price | Settlement |
| --- | --- | --- | --- |
| **Tier 1 — Autonomous Canary** | Automated single-endpoint verification canary on `https://authichain.com/api/v1/agent-verify` with strict `@x402/extensions/bazaar` Draft 2020-12 metadata. | `$0.05` (`50000` atomic units) | Base (`eip155:8453`) USDC to `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` |
| **Tier 2 — Fixed-Scope Pilot** | Full Proof-or-Block Audit for one authorized endpoint or agent surface: discovery probe, minimal remediation diff, independent `agent402.tools` validation capture, SHA-256 evidence manifest, 3-business-day SLA, and 14-day reprobe. | `$250` fixed | Invoice/settlement issued only after qualified intent and written scope approval (no cold Stripe links) |

## Workflow

### 1. Read-Only Discovery Audit (`a2a_post_probe.py` / target-configurable card auditor)

Run strictly read-only, explicitly authorized checks with **$0 spend**:

- **A2A Card Compatibility:** Compare A2A v0.3 vs v1.0 Agent Card structure, required fields, skill declarations, and canonical URL resolution. Note: `scripts/alliances/a2a-card-evidence-audit.mjs` pins `https://authichain.com/api/a2a` for AuthiChain self-audits; when auditing an authorized external customer endpoint, use a target-configurable card validator (or explicitly adapt the expected host/path) and never report a hostname mismatch against `authichain.com` as a customer defect.
- **Relative & Trap URL Detection:** Flag relative endpoints and non-terminating/trap routes (such as `/api/retain`) that break autonomous parsers.
- **CORS Headers:** Verify `Access-Control-Allow-Origin` (`ACAO`) and `Access-Control-Expose-Headers` (`ACEH`) expose required x402 and A2A headers.
- **RFC 9728 Metadata:** Validate OAuth Protected Resource Metadata (`/.well-known/oauth-protected-resource`) consistency where advertised.
- **Cryptographic Identity:** Check JWKS reachability and key declarations (Ed25519 / ML-DSA where configured).
- **Strict Bazaar Schema Check:** Validate `@x402/extensions/bazaar` descriptors against JSON Schema **Draft 2020-12**.
- **HTTP 402 Budget:** Verify HTTP 402 Payment Required payload stays under the `<4 KB` budget.

### 2. Automated Remediation Diff Generation

Produce exact, minimal unified diffs (`git diff` / PR-patch style) for every confirmed defect:

- Ground every line change in observed probe evidence—**zero fabricated claims** or speculative refactors.
- Never apply changes directly to production, protected branches, or protected PRs.
- Keep patches minimal, reversible, and ready for human or CI review.

### 3. Independent Validation & Proof-or-Block Receipt

Capture independent `agent402.tools` validation evidence and emit a SHA-256 hash-chained Proof-or-Block receipt (extending `skills/authichain-dpp-evidence-audit/scripts/evidence_manifest.py`) classifying each check strictly as:

- `PASS` — Verified directly by observed live evidence.
- `FAIL` — Directly contradicted by observed live evidence.
- `BLOCKED` — Cannot proceed due to missing access, external gate, or policy boundary.
- `INCONCLUSIVE` — Insufficient or conflicting evidence to assert pass or fail.

## Strict Guardrails

- **TRL 7 only** — Operational system prototype demonstrated in a live environment; no unverified claims.
- **$0 spend** during audits and preflight checks.
- **No cold Stripe links** — checkout/settlement links are issued only after qualified buyer intent and written scope approval.
- **No legacy wallet `0x5db5…6AA2`** — Base USDC settlement uses `0xC0D26735fd9e868eacc60400ef3171Fa4161177f` exclusively.
- **Zero sensitive data** — no PII, EIN, Metrc data, or private keys in prompts, diffs, receipts, or listings.
- **Integrity boundary** — no self-buys, wash trades, or fake revenue.
- **Protected infrastructure** — never touch PRs `#2990`, `#3005`, `#3065`, `#3025`, `#3076`, CircleCI App `173266840`, GitHub billing, or direct commits to `main`.

## Companion Offer Descriptor

Use `autopen_pilot_offer.json` in this directory for machine-readable submissions to:

- `agent-tools.cloud/submit`
- `a2ascout.com/a2a`
- `agentic.market`
- Virtuals ACP v2
