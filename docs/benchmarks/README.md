# Isolated service benchmark plan

Branch: benchmark/isolated-service-evidence-2026-12-07
Base: 5be44fc8d44183d6e5c936f7f8696ab45a937b6d

This branch is benchmark-only. It does not change production routing, deploy Workers,
resume Local Runner, change AgentZ runtime HOLD, authorize payments/trades/signatures,
or deploy production. The GitHub-hosted workflow is test-only.

## Evidence lanes (never aggregate pass/fail)

### Signals
The production paid-verification path uses Supabase Postgres, not Cloudflare KV, for
replay claims. Migration
`supabase/migrations/20261207000000_atomic_x402_replay_claims.sql` creates a
unique-key ledger and service-role-only RPCs:

- `claim_x402_replay`: transactionally acquires all nonce/signature/tx keys or none.
- `release_x402_replay`: releases only rows still owned by the claim UUID.
- `settle_x402_replay`: finalizes all owned rows and adds the settlement tx key in
  one transaction.
- Claims live through the maximum accepted authorization validity (7 days); stale
  owners cannot delete or overwrite a newer claim.

The paid x402 and MCP handlers use the Supabase adapter when a service-role key is
present. The old Cloudflare KV binding is not accepted as an atomic backend. Missing
service-role credentials or missing RPCs fail closed before settlement. In-memory
stores are test injection only.

The Signals suite tests the SQL migration with PGlite, RPC adapter request shapes,
owner-token semantics, the actual paid helper, route forwarding, the deterministic
legacy race, and a 32-connection SQLite concurrency/restart comparison. SQLite is
a local test adapter, not the production backend. The migration is committed but
NOT applied to the live Supabase project; the Worker secret is NOT verified or
changed; no production deploy has occurred. Do not claim production replay safety
until the migration and service-role Worker binding are provisioned under the
protected release process and independently verified.
### DEX
Repository tree at base commit was inspected recursively. No DEX-specific service
implementation or DEX Worker source was located. Issue #2674 describes a strategy
and simulation claims; it is not executable service-source evidence. Therefore
there is no DEX throughput benchmark in this branch. First deliver source provenance:
canonical repo/path, commit SHA, entry point, dependencies, configuration, and deployed
artifact digest (if any). Until then, DEX throughput is NOT MEASURED.

### AgentZ
Keep a separate suite for actual read-only API/MCP service components. Use synthetic
principals, in-memory or isolated persistent fixtures, mocked outbound dependencies,
and explicit effect-deny assertions. Do not invoke workflow dispatch, browser actions,
payments, signing, network/OS tools, or runtime services. Do not resume Local Runner.
Do not use the mock MCP server benchmark as proof of service throughput.

## Common measurements
Per lane and per source SHA: attempted calls, successful unique completions, expected
rejections, errors, p50/p95/p99 latency, CPU, peak RSS, storage growth, queue depth,
restart recovery, and failure-injection outcomes. Report offered load separately
from achieved successful throughput.

## Ramp
100, 250, 500, 1,000, 2,000, 4,000 calls/minute per lane. Run each lane alone.
Only after all three pass independently may an aggregate test be considered.

## Status
Supabase Postgres atomic claim/release/finalize code and migration are authored.
The PGlite migration suite and full Signals Vitest suite have not yet completed.
Two GitHub-hosted attempts failed before runner assignment (runner_id=0; no steps ran),
so no test assertion was executed. No production migration was applied and no Worker
secret was modified. All measured fields must come from an actual isolated
run; do not substitute estimates or mock-server timings.
