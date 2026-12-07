# Isolated service benchmark plan

Branch: benchmark/isolated-service-evidence-2026-12-07
Base: 5be44fc8d44183d6e5c936f7f8696ab45a937b6d

This branch is benchmark-only. It does not change production routing, deploy Workers,
resume Local Runner, change AgentZ runtime HOLD, authorize payments/trades/signatures,
or dispatch CI.

## Evidence lanes (never aggregate pass/fail)

### Signals
Target the real `claimReplay` function in `src/lib/paid-seal-verify.ts` through
the actual paid-route test harness. Use a persistent SQLite adapter. First reproduce
the existing check-then-put race under a barrier; then compare an atomic SQLite
`INSERT OR IGNORE` unique-key claim. Restart the adapter and prove claims remain
rejected. SQLite is a benchmark adapter, not a production Cloudflare KV replacement.
Do not claim the production handler is fixed until its runtime store interface is
atomic and production binding is independently verified.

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
The standalone Node sandbox validated the deterministic legacy race (32/32 incorrectly
accepted) and the SQLite transaction primitive (32 independent connections, exactly
one winner, restart persistence). The GitHub-hosted Vitest workflow failed before
runner assignment (runner_id=0; no steps ran), so the imported suite remains
AUTHORED_NOT_EXECUTED. No production backend is wired and no production replay-safety
claim is authorized. Harness commits do not equal test-suite success. All measured
fields must be populated from an actual isolated run; never substitute estimates or
mock-server timings.
