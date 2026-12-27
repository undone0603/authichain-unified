# Network-Aware AuthiChain Optimization Plan

**Status:** proposed engineering plan; no performance measurements or production changes are asserted by this document.  
**Baseline commit:** `7fa1b246dfdb426bd3c904fe20b8fd06069ab0dc`  
**Date:** 2026-12-27

## Purpose

Make AuthiChain and AgentZ dependable over variable last-mile networks, including satellite broadband, without coupling product correctness to any particular ISP, router, region, or transport.

A Starlink connection is an operator-side access path. It can improve the ability to reach GitHub, Cloudflare, Supabase, and public endpoints from a remote workstation, but it does not accelerate deployed Workers or change their server-side network path. No Starlink router, dish, account, or local device telemetry was accessed for this plan.

## Non-negotiable product invariants

- AuthiChain remains useful with every payment integration removed. Its core is portable authenticated intent, enforceable authorization, tamper-evident execution evidence, and independent verification.
- Discovery and quote generation are non-binding. A quote is not authorization, buyer acceptance, payment, settlement, or fulfillment.
- Payment integrations are optional, provider-owned adapters. Payment success alone does not establish fulfillment.
- AgentZ may make bounded progress under explicit delegated authority. It must not self-certify work, invent acceptance, or bypass evidence and authorization checks.
- Preserve raw evidence, timestamps, source/runtime/dependency identity, and SHA-256 hashes. Label self-tests separately from independent reproduction and external acceptance.
- Keep signing, spending, production deployment, irreversible changes, and binding commercial commitments behind their existing authorization gates.

## Priority 0 — establish a reproducible baseline

Before tuning, capture a baseline for each public surface and important MCP/A2A path:

1. Timestamped DNS, TLS, HTTP status, response headers, response body, and body hash.
2. Cold and warm request latency: p50, p95, and p99.
3. Timeout rate, connection failures, retry count, HTTP 429/5xx rate, and payload size.
4. For MCP: initialize, initialized notification, tools/list, and one harmless read-only tools/call; retain JSON-RPC IDs and raw request/response bytes.
5. For A2A: raw Agent Card, advertised endpoint, protocol version, harmless SendMessage request/response, matching JSON-RPC ID, and hashes.
6. Record vantage point, network type, DNS resolver, client version, and test command. Do not attribute a result to Starlink unless the test device's active WAN path is verified.

Run tests in more than one window. Satellite network conditions and peak demand vary; a single speed test is not a performance baseline.

## Priority 1 — resilience to variable latency and transient loss

- Use explicit, per-operation connect and total deadlines. Keep discovery/read timeouts distinct from bounded write-operation deadlines.
- Retry only transient, safe, idempotent operations. Use bounded exponential backoff with jitter and a retry budget; respect Retry-After for 429/503.
- Never blindly retry payment, signing, authorization, or other non-idempotent operations. Require idempotency keys and reconcile authoritative provider receipts before retrying.
- Preserve JSON-RPC request IDs across a retry only when the protocol semantics permit it; otherwise create a new request and record the relationship.
- Treat redirects as policy decisions. Do not follow redirects across trust boundaries or silently change a pinned endpoint.
- Bound request/response bytes, SSE event size, connection duration, and concurrent fan-out.
- Keep streaming and long-running tasks observable. Emit heartbeat/progress where protocol semantics support it; do not interpret an idle stream as success.
- Separate transient transport failure from application-level denial, invalid evidence, policy rejection, and remote protocol errors.

## Priority 2 — optimize the operator development path

- Prefer GitHub-hosted, reproducible CI and connected repository operations over dependence on a continuously available local runner.
- Use frozen lockfile installs and dependency caching keyed by lockfile and runtime version.
- Split checks into fast changed-surface tests and required release gates; do not mark skipped jobs as passing.
- Keep production deployment workflows separate from PR validation. A docs-only change must not be mistaken for runtime validation.
- Preserve the repository's staging-only artifact exclusions and do not commit local A2A staging artifacts to main.
- Record exact commit SHA, workflow run URL, job conclusions, and artifact hashes for every claimed validation.

## Priority 3 — reduce architectural and commercial ambiguity

- Keep one authoritative trust model across web, API, MCP, A2A, AgentZ, and vertical products.
- Keep runtime tool schemas authoritative; static discovery cards describe capabilities but do not redefine invocation contracts.
- Make public materials answer, in order: who has the problem, what AuthiChain proves, what evidence is returned, what is excluded, how a buyer starts, and what a paid pilot costs.
- Position the initial fixed-scope offer as one buyer-designated endpoint, protocol discovery and compatibility, safe invocation, failure analysis, and an evidence-linked findings report. Explicitly exclude production changes, penetration testing, broad audits, and customer data.
- Display the $250 pilot as an offer, not as a customer, sale, acceptance, or revenue claim. Start work only after written scope acceptance and independently confirmed settled payment.
- Keep the website, README, MCP Server Card, A2A Agent Card, AI Catalog/ARD, registry metadata, and AgentZ CLI descriptions consistent. Validate the live artifacts after any copy or metadata change.

## Priority 4 — Starlink-specific operator diagnostics (optional)

Use the Starlink app's built-in tests rather than assuming the workstation's browser speed test isolates the WAN:

- Router-to-Internet establishes the Starlink connection's available throughput.
- Device-to-Router isolates local Wi-Fi performance.
- Device-to-Internet includes both Wi-Fi and the WAN.
- Compare tests at different times and correlate with app alerts, obstructions, and packet-loss notifications.
- If Device-to-Router is materially worse than Router-to-Internet, investigate Wi-Fi signal/band, distance, interference, and local equipment before changing application code.
- If Router-to-Internet is degraded, investigate Starlink service conditions and the plan's expected range before blaming AuthiChain.
- Do not enable bypass mode, change router configuration, purchase hardware, or change the service plan as part of software optimization.

Official reference: https://starlink.com/ls/support/article/a72d6157-210d-d5f4-76d8-27c932dc4457

## Acceptance criteria for a future optimization change

A change is ready for review only when it includes:

- A specific measured bottleneck and reproducible baseline.
- A narrowly scoped implementation with no weakened authorization or evidence boundary.
- Tests covering success, timeout, transient loss, malformed response, oversized response, redirect, retry exhaustion, and idempotency where applicable.
- Before/after latency and failure-rate measurements from the same vantage point and test conditions.
- CI results tied to the exact commit; skipped jobs remain skipped, not green.
- Explicit statement of what remains untested and whether any result is self-tested or independently reproduced.

## Current repository observations (2026-12-27)

- The repository's default branch is `main`; the baseline commit for this plan is `7fa1b246dfdb426bd3c904fe20b8fd06069ab0dc`.
- The repository has many concurrent open draft PRs spanning discovery, remote MCP, A2A, AgentZ authority, and positioning. Consolidate and review overlapping work rather than creating another competing implementation.
- The open positioning PR #2954 contains a broader autonomous-software trust narrative and aligns the public machine interfaces, offer feed, and AgentZ description. It is not merged; its current mergeability must be re-evaluated against current main.
- PR #3017 adds a guarded remote MCP client and quote-only AuthiChain negotiation. Its stated invariants are non-binding and no payment/production side effects; it remains a draft pending review and CI.
- PR #3016 adds zero-cost outbound A2A discovery. Review its network safety, rate limits, evidence capture, and explicit separation between discovery and outreach before activation.
- The latest observed main workflow set includes a pending Cloudflare production-health job and other skipped jobs. Skipped checks are not successful validations; inspect the terminal workflow results before making readiness claims.

## Execution sequence

1. Review and reconcile #2954, #3016, and #3017 against current main.
2. Capture public HTTP/MCP/A2A baseline evidence from the connected execution vantage point.
3. Add transport-resilience tests where a measured failure mode justifies them.
4. Consolidate the public positioning and the $250 pilot page/readme/discovery descriptions.
5. Re-run CI and independent protocol checks; publish evidence without overstating the result.
