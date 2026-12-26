# AuthiChain OS: third-party boundary and independence plan

**Status:** architecture proposal only. No connectors, credentials, production resources, billing settings, deployments, or external accounts are changed by this document.

## Goal

Build AuthiChain OS as an owner-controlled, vendor-neutral operating layer. “Horseblinders” is the boundary around each external connection: a provider may perform only the capability explicitly granted through its adapter. It cannot silently become the policy engine, system of record, identity authority, or deployment authority.

The practical target is **no single-vendor dependency** and **portable operation**, rather than a claim that the system can operate without the public internet, counterparties, or physical infrastructure.

## Current evidence and limits

The repository architecture map dated 2026-10-22 describes Cloudflare Workers as the public routing layer, Supabase as the primary database/auth service, Stripe and Paddle as payment integrations, GitHub Actions as source/CI, and additional AI, email, CRM, storage, identity, and chain connections. It describes 61 Wrangler configurations, but explicitly says whether each Worker is live is unverified. Package manifests and committed configs are not proof of current production bindings.

## Live read-only observations — 2026-11-29

These observations come from connected account APIs, not from committed configuration. They are intentionally narrow and do not reveal credential values.

- **Cloudflare:** the authenticated account returned 78 Worker script names. A script listing does not prove each script has traffic, a custom-domain route, current source parity, or product ownership. The source map’s 61 Wrangler configurations and the live count of 78 scripts describe different inventories.
- **Cloudflare routing and bindings:** the `authichain.com` zone is active with 66 Worker routes. The live route map places `/api/stripe/webhook` and `/api/checkout` on `authichain-edge-router`; x402 routes are handled by `authichain-com`; `api.authichain.com/*` routes to `authichain-api-gateway`. `agentz.authichain.com/*` has no Worker script target, so its origin/tunnel ownership is a separate unresolved boundary.
- **Provider credential names only:** settings for `authichain-edge-router`, `authichain-com`, `authichain-api`, and `authichain-app` expose named bindings for Stripe, Supabase, x402/facilitator, HubSpot, Resend, and OpenAI. Values were not requested or returned into the inventory. A configured binding does not prove a valid credential or working connection.
- **Supabase:** the repository’s QRON-v2 project reports `ACTIVE_HEALTHY` on Postgres 17. This proves project availability at observation time, not recoverability or portability.
- **Vercel:** the `authichain-unified` project is connected. The most recent production-target deployment returned by the 40-record query was `READY` at 2026-10-28T15:52:58Z, source `f67fdfda`. Preview deployments appeared in the listing later. This is not a live health check of the bounded daemon, nor proof of its current execution.
- **GitHub:** the unified repository is connected and supports source review. It remains an external source/CI dependency until a verified mirror and independently reproducible release flow exist.
- **Stripe:** no account-context or financial read was made for this inventory. This pass does not prove product, endpoint, balance, or payment configuration.
- **Local AgentZ/CHAT runner and laptop FastAPI:** no live process or secret-presence check was made in this pass.

No secret values were read, compared, or copied. No provider resources were modified. These observations do not authorize disconnecting or replacing a production provider.

Current owner constraints that this design preserves:

- Keep the existing Vercel daemon for bounded background work; it is dry-run only.
- Do not move the FastAPI API off the laptop until an HTTP-capable host and durable external state are chosen. A new paid host remains blocked by the $0-until-revenue policy.
- Do not change live payment configuration, spend money, deploy, rotate secrets, or weaken approvals as part of the independence program.
- Never expose credential values in inventory or evidence. Record secret names and presence only.

## The Horseblinders contract

Every provider connection must pass through a small adapter that:

1. **Names its capability.** Examples: read a checkout session, create a checkout session, verify a webhook, read a record, send one approved message. Unknown operations are denied.
2. **Scopes authority.** Separate read, write, financial, identity, deploy, and administrative capabilities. No credential inherits broader access from a shared client.
3. **Minimizes data.** Use typed request/response schemas, explicit field allowlists, redaction before logs or cross-provider transfer, and bounded retention.
4. **Preserves evidence.** Record provider, operation ID, UTC time, request/response hashes where safe, outcome class, adapter version, and authorization reference. Keep raw secrets and unnecessary personal data out of the record.
5. **Fails predictably.** Timeouts, retries, idempotency keys, circuit breakers, rate limits, and a fail-closed rule for actions where a missing result could cause a charge, grant, denial, deployment, or disclosure.
6. **Can be replaced.** Provider types do not escape the adapter. The canonical domain model and export format remain AuthiChain-owned. A second adapter or local substitute must be testable without changing business policy.
7. **Can be disconnected.** Each adapter has a documented disable switch, data export, replay/reconciliation procedure, and rollback. Disconnecting one vendor must not silently route authority to another.

## Initial connection inventory

This is a source-derived inventory, not a live account audit. Confirm runtime bindings and actual usage before classifying any connection as active.

| Boundary | Evidence in repository | Independence target |
| --- | --- | --- |
| Edge, DNS, tunnel, serverless state | Cloudflare Workers, routes, KV, D1, R2, Durable Objects, tunnel references | AuthiChain-owned deployment manifests; portable containers for core services; exportable state; a second documented HTTP edge/origin path before any cutover |
| Database, authentication, storage | Supabase Postgres/REST/Auth and service/anon key names | Postgres-compatible schema and tested dumps; AuthiChain-owned identity mapping; encrypted object export; no provider-specific objects in domain logic |
| Checkout, webhooks, subscriptions | Stripe and Paddle code paths; x402/Base/facilitator configuration | Provider-neutral payment intent and entitlement records; event IDs namespaced by provider; idempotent reconciliation; keep rails replaceable and do not count checkout as settled cash |
| Source, CI, release | GitHub repository, workflows, protected branches | Content-addressed source and artifacts; reproducible builds; exported evidence; a documented mirror/recovery path that does not bypass protected release gates |
| Bounded background execution | Existing Vercel daemon; AgentZ/CHAT runner; local FastAPI API | Keep the daemon dry-run/bounded; define a runner protocol; preserve owner-bound revocation and local audit; no new paid host until the existing economic gate is satisfied |
| AI/model providers | OpenAI/Anthropic SDKs and model abstractions in the package manifest | Model-neutral task contracts; local or separately hosted fallback where feasible; identical policy/evidence checks regardless of model |
| Email and CRM | Resend and HubSpot code/config references | Queue and consent state owned locally; export contacts/activity; provider-specific send adapters; outbound remains human-held |
| Identity and sign-in | Supabase Auth, Clerk/Auth packages, OAuth paths | Stable internal subject IDs; exportable credentials where supported; recovery and key-rotation procedure; avoid a single external login provider as owner identity |

## Critical path

1. **Inventory without secret disclosure.** For each integration, record source path, observed live binding, owner, data classes, capability, spend/impact ceiling, evidence quality, and disable/recovery method. Use provider APIs in read-only mode where available. Mark unknowns as unknown.
2. **Set one canonical internal contract.** Define AuthiChain OS identity, event, authorization, task, payment, evidence, and storage interfaces. Keep provider payloads at adapter boundaries.
3. **Build the local control plane first.** Store policy, owner authority, execution grants, audit evidence, and state export in AuthiChain-controlled formats. AgentZ may propose and execute only through revocable scoped grants.
4. **Make state portable.** Start with repeatable, encrypted Postgres and object-store export/import plus integrity manifests. Prove restore in isolation before considering any production move.
5. **Add replacement adapters in shadow mode.** Compare normalized outputs and failure behavior without causing charges, sends, grants, or production writes. Keep the current provider authoritative until a separate acceptance decision.
6. **Prove one-vendor-loss recovery.** Simulate a provider outage in an isolated environment; show the system either uses an accepted substitute or stops safely, exports evidence, and resumes without duplicate side effects.
7. **Only then consider cutover.** Require independent reproduction, exact-head checks, owner authorization, a rollback path, and an explicit spend decision where applicable.

## Acceptance gates

AuthiChain OS is not “independent” until evidence shows:

- Every live external connection is inventoried with owner, scope, data class, and disable path.
- No unapproved network call or privileged action can bypass the adapter boundary.
- Core policy, identities, payment-to-entitlement records, and evidence can be exported and restored without the source vendor.
- A replacement provider can be exercised in shadow mode with reproducible equivalence criteria.
- Losing any single provider does not lose the owner’s authority or the canonical evidence record.
- The owner can revoke a provider credential or AgentZ grant and verify that further actions stop.
- Real customer revenue, vendor spend, and system costs are separately reconciled from source evidence.

## Immediate next action

Complete the read-only runtime inventory of Cloudflare, Supabase, GitHub, Stripe/Paddle, Vercel, and the CHAT/AgentZ runner. Record only secret names/presence, redacted bindings, endpoint status, and evidence references. Do not rotate, add, remove, or reveal credentials.