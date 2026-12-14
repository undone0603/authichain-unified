# AuthiChain Verification Runner (M1)

A transport-neutral, deterministic appraisal core for endpoint, protocol, runtime, and marketplace observations. It is deliberately separate from the AuthiChain attestation verifier and Trust Kernel: this package assesses whether supplied observations satisfy a named conformance profile; it does not decide authenticity, authorize an action, or certify independent acceptance.

## M1 scope

- Pure evaluation of normalized observations against versioned profiles.
- Explicit `passed`, `failed`, `not_tested`, and `error` check states. Missing observations never become a pass.
- A report records channel/surface, target, profile version, source revision, runner version, capture provenance, check results, and a clear authority boundary.
- Canonical JSON plus a WebCrypto SHA-256 helper supports hash-binding the exact report.
- Fixture mapper contract for deterministic tests. No live network collector is included in M1.

## Shared-engine architecture

Channel adapters normalize their own evidence into `VerificationObservation`:

- AgentZ runtime adapter: process/container/image/mount/source and runtime challenge results.
- Public MCP adapter: stateless MCP 2026-07-28 server/discover, per-request _meta, and tools/list; separately versioned legacy initialize support; and x402 v2 HTTP PAYMENT-REQUIRED challenge validation.
- Marketplace adapters: listing/discovery and protocol results from each marketplace's native API.

All adapters call the same `evaluateVerificationRun` and receive the same report shape. A profile owns the checks; a channel adapter only translates observations. Report storage, signed custody receipts, delivery, customer acceptance, authorization, and payment are separate services and are not implemented by this engine.

## Security boundary

M1 performs no DNS lookup, HTTP request, redirect, tool invocation, credential exchange, transaction, or payment. A future network collector must enforce HTTPS, public-address-only resolution after DNS, DNS-rebinding resistance, redirect revalidation (preferably no redirects for the first live version), strict port/scheme allowlists, bounded time/bytes/concurrency, and must never forward caller credentials. A URL string or successful fixture is not evidence that a live target is safe.

## Decision semantics

`passed` means only that every check in the selected profile passed against the supplied observations. Any failed check yields `failed`. Any missing or errored required observation without a failure yields `incomplete`. No state implies owner authorization, execution authority, authenticity, independent custody, or customer acceptance.

See [`docs/architecture/shared-verification-runner-m1.md`](../../docs/architecture/shared-verification-runner-m1.md) for the channel integration boundaries, evidence/authority model, security review requirements, and M1–M4 gates.
