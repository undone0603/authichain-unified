# Independent source evidence collectors v1

**Status:** isolated read-only collector adapters; not an attestation authority, runtime gate, or production integration.

## Scope

Three independently injectable collection boundaries:

1. **GitHub:** exact commit SHA, exact-head workflow check runs, and pull-request review candidates.
2. **Documentation:** exact-ref file retrieval, safe repository-relative paths, byte limits, Git blob locator, and locally recomputed SHA-256.
3. **RPC:** exact HTTPS endpoint allowlist, JSON-RPC request/response ID matching, and allowlisted read-only methods/tools only.

## Safety contract

- Adapters are injected by the caller; this module creates no network client and reads no credentials.
- The GitHub collector treats skipped, pending, failed, missing, or wrong-head checks as incomplete.
- Review approvals are candidates only. Reviewer identity, independence, signing authority, and owner authorization remain separate checks.
- Documentation hashes identify observed bytes; they do not prove authorship or truth.
- RPC defaults to the public free MCP endpoint and permits only initialize, tools/list, and selected read-only tools. Negotiation, payment, mutation, and outbound message tools are rejected.
- RPC response payloads are SHA-256 fingerprinted and size-bounded; raw response contents are not retained by the collector.
- Every successful result is COLLECTED_UNVERIFIED; every failure is INCOMPLETE. No collector can set independentlyVerified=true.
- No production sends, deployments, merges, financial transactions, runtime changes, or stateful service calls occur.

## Test

Run:

    node --experimental-strip-types --test scripts/ci/independent-source-collectors.test.mjs

The test suite uses in-memory adapters only. It makes no network requests and uses no credentials.

## Promotion requirements

Before any live integration, separately review adapter authentication, provider response provenance, reviewer identity, source freshness, endpoint ownership, privacy redaction, and exact-head CI. A collector receipt is evidence for an independent reviewer; it is not the review itself.
