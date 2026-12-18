# Shared Verification Runner — M1 / M2a architecture

**Status:** M1 shared appraisal core plus M2a GET-only public HTTPS collector foundation. M2a is not yet a production scanner or live service integration. No independent acceptance or customer delivery is claimed. Keep public exposure and Stripe inactive until the M4 commercial gate.

## Design intent

One deterministic appraisal engine should serve multiple revenue channels without giving any channel special trust authority. Each channel supplies normalized observations; a versioned profile declares which observations it requires and how to appraise them; the engine returns the same versioned report shape. A profile's `passed` result means only that its declared checks passed against the observations supplied for that run.

The engine does not acquire evidence, authenticate the caller, authorize execution, establish authenticity, anchor or custody records, deliver customer work, or accept customer work. Those are separate capabilities and states.

## Architecture

```text
Channel-specific adapter
  (AgentZ runtime | AuthiChain public MCP | marketplace API)
              |
              v
  Normalized, provenance-stamped observations
              |
              v
  Versioned verification profile
              |
              v
  Pure shared appraisal engine
              |
              v
  Stable verification report -> canonical JSON -> SHA-256 digest
              |
              v
  Separate storage / signing / custody / delivery / acceptance systems
```

### Shared core

- `VerificationObservationAdapter<Input>` maps a channel's native response into the common observation types and stamps adapter identity/version/source type.
- `VerificationProfile` defines required observation kinds and deterministic checks. Profile ID and version are included in each run and must exactly match the selected profile.
- `evaluateVerificationRun` validates run metadata and applies fail-closed observation handling. Missing required observations are `not_tested`; collector failures are `error`; conflicting duplicate observations are failed as ambiguous. It does not retry or fetch.
- Reports include run ID, target, source revision, runner version, profile version, per-check reason codes, observation provenance/digests and summary counts. Canonicalization and WebCrypto SHA-256 make a report reproducibly hashable.

### Future channel adapters

**AgentZ:** a runtime adapter will normalize independently collected runtime identity (process/PID, container, image digest, mounts, source revision and start identity) and named challenge outputs. It must not treat AgentZ's own narrative as independent evidence or infer owner authorization from a successful challenge.

**AuthiChain public MCP:** a transport adapter will normalize HTTP exchange, MCP `server/discover`, per-request `_meta`, and `tools/list` under the stateless 2026-07-28 profile; a separately versioned legacy profile supports the earlier `initialize` handshake (2025-11-25). The x402 v2 HTTP profile validates the 402 status plus the base64 `PAYMENT-REQUIRED` header and its `PaymentRequired` schema. MCP tool execution is not part of the initial conformance profile; any later read-only tool challenge must be separately authorized, bounded and explicitly profiled. It does not send `PAYMENT-SIGNATURE`, verify settlement, or prove a paid transaction.

**Third-party marketplaces:** each marketplace adapter maps its own listing/discovery and permitted read-only API responses into the same observation model. Marketplace badges, listing status, or directory visibility are source claims, not proof of independent acceptance.

## Evidence and authority boundaries

Keep these states independent and attributable:

1. **Authorization:** an owner/customer explicitly permits a defined scope; this is checked by an external policy/authorization boundary, not this engine.
2. **Execution:** an adapter performs the authorized bounded collection and records what happened.
3. **Observation:** captured outputs with adapter identity, timestamps, source revision and digest references.
4. **Appraisal:** the shared engine compares supplied observations against a versioned profile.
5. **Report integrity:** canonical report bytes and a digest bind the appraisal output; a digest alone does not prove who created or retained it.
6. **Independent custody:** an external operator receives and retains the exact artifact and returns an attributable receipt.
7. **Delivery and customer acceptance:** delivery receipts and buyer acceptance are separate records; neither is inferred from a successful engine result.

The report always labels authorization and authenticity as not assessed, independent custody as not established, and customer acceptance as not assessed. A green conformance result is not a release authorization.

## M1 scope and security boundary

M1 implements the pure engine, normalized adapter contract, fixture adapter, HTTP, versioned current/legacy MCP, and x402 v2 HTTP header profiles, report canonicalization/digest, and adversarial tests. It performs **no** network request, DNS resolution, redirect, MCP tool call, credential forwarding, payment, transaction, report delivery, or public integration. The target URL checks are input hygiene only; they are not SSRF protection.

Before a live collector is considered, a separate security review must cover: public-address-only DNS resolution and DNS-rebinding resistance; destination revalidation on every redirect (prefer rejecting redirects in the first live version); strict HTTPS/port policy; no caller credentials or ambient cookies; timeout, response-byte, redirect, per-host concurrency and rate limits; IPv4/IPv6 reserved ranges; canonical URL and DNS edge cases; safe error handling; and adversarial tests for private/link-local/loopback/cloud metadata destinations.

## Milestone sequence

- **M1 — shared engine:** deterministic profiles, normalized evidence, fail-closed states, report provenance and hash. Fixture tests only.
- **M2a — GET-only public HTTPS foundation (implemented):** strict target policy, public IPv4 DNS pinning, no redirects or credentials, bounded GET transport, atomic grant-reservation interface, and hash-bound HTTP/x402 observations. Fixture-only validation; authoritative grant service not wired.
- **M2b — protocol/runtime collectors:** separately authorized MCP POST discovery/tools-list, AgentZ runtime evidence and marketplace-specific read-only adapters.
- **M2c — evidence lifecycle:** durable storage, reproducible replay, delivery records and independent custody/acceptance evidence; still no buyer charge or public activation.
- **M3 — independent evidence:** exact-byte external custody, independent reproduction/falsification, attributable receipt, and separate delivery/acceptance workflow tests.
- **M4 — commercial activation:** only after explicit owner approval, customer scope/authorization, security/review gates, tax/product review, successful non-test settlement, delivery and acceptance evidence. Until then keep Stripe objects inactive and checkout unavailable.

## M1 tests

The package test suite covers stateless MCP/x402 v2 appraisal, legacy initialize compatibility, missing/error/ambiguous evidence, malformed JSON-RPC IDs and per-request metadata, invalid/duplicate tool schemas, report digest stability, cross-surface AgentZ/marketplace adapter interoperability, and M2a egress-policy/collector tests. Collector tests inject DNS and transport; they do not contact live services. Passing tests prove deterministic behavior against fakes, not safe production egress or an operational authorization backend.

## Protocol reference baseline

- MCP 2026-07-28 change log: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/changelog.mdx (stateless per-request metadata; `server/discover`; `initialize` handshake removed).
- MCP `server/discover`: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/server/discover.mdx.
- MCP per-request metadata and `tools/list`: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/index.mdx and https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/server/tools.mdx.
- x402 v2 HTTP transport: https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/http.md; core `PaymentRequired` schema: https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md.

Profiles are deliberately version-pinned. When a specification changes, add a new profile version and tests; do not silently mutate the meaning of an existing profile ID/version.

## M2a collector boundary

The M2a collector is GET-only. It requires an injected `authorizeAndConsume` grant adapter that atomically binds owner/customer subject, exact canonical URL, method, purpose, expiry and quota and returns a durable reservation receipt. The package contains this contract, not the authoritative grant service. If that backend is absent, the collector cannot be used; do not substitute the test verifier in production. Failed attempts after a reservation may consume quota.

DNS is resolved through A records. Any non-public answer rejects the full set; one validated public IPv4 is pinned for the TCP connection and the original hostname is used for TLS SNI and certificate-name checking. IPv6 is rejected. No redirect is followed; caller credentials, cookies and custom headers are not sent. Response headers are allowlisted, the body is bounded and SHA-256 hashed, and a 402 yields an unpaid x402 observation only.

Defaults are a 5-second deadline, 64 KiB body, two concurrent requests per collector instance, one per host, and four requests per host per rolling minute. Rate/concurrency counters are in-process; they are not distributed egress controls. A production deployment must share one collector instance per worker and enforce global egress/rate policy separately.

M2a does not implement MCP POST requests, AgentZ runtime acquisition, marketplace API adapters, durable report storage, independent custody or customer delivery. Tests inject DNS and transport; no live endpoint was contacted. Keep public activation and Stripe inactive.

The IPv4 special-purpose denylist is checked against the [IANA IPv4 Special-Purpose Address Registry](https://www.iana.org/assignments/iana-ipv4-special-registry). Registered special-purpose entries marked globally reachable (including AS112/AMT and `192.175.48.0/24`) are not rejected solely for being special-purpose; `192.0.0.0/24` is conservatively blocked as a whole. IANA cautions that registry entries do not guarantee routability in every local or global context.

## M2a collector boundary

The M2a collector is GET-only. It requires an injected `authorizeAndConsume` grant adapter that atomically binds owner/customer subject, exact canonical URL, method, purpose, expiry and quota and returns a durable reservation receipt. The package contains this contract, not the authoritative grant service. If that backend is absent, the collector cannot be used; do not substitute the test verifier in production. Failed attempts after a reservation may consume quota.

DNS is resolved through A records. Any non-public answer rejects the full set; one validated public IPv4 is pinned for the TCP connection and the original hostname is used for TLS SNI and certificate-name checking. IPv6 is rejected. No redirect is followed; caller credentials, cookies and custom headers are not sent. Response headers are allowlisted, body size is capped, and SHA-256 is recorded. A 402 yields an unpaid x402 challenge observation only.

Defaults are a 5-second deadline, 64 KiB body, two concurrent requests per collector instance, one per host, and four requests per host per rolling minute. Rate/concurrency counters are in-process; they are not distributed egress controls. A production deployment must separately enforce global egress/rate policy.

M2a does not implement MCP POST requests, AgentZ runtime acquisition, marketplace API adapters, durable report storage, independent custody or customer delivery. Tests inject DNS and transport; no live endpoint was contacted. Keep public activation and Stripe inactive.

The IPv4 denylist is checked against the [IANA IPv4 Special-Purpose Address Registry](https://www.iana.org/assignments/iana-ipv4-special-registry). Entries marked globally reachable (including AS112/AMT and `192.175.48.0/24`) are not rejected solely for being special-purpose; `192.0.0.0/24` is conservatively blocked as a whole. The registry does not guarantee routability in every local or global context.
