# Portable Intent and Execution Evidence — schema v0.1.0

**Status:** experimental interoperability contract. These schemas are an initial provider-neutral design, not a finalized standard, deployed feature, cryptographic certification, or proof of production readiness.

## Files

- `portable-intent/0.1.0/schema.json` — bounded authorization object.
- `execution-evidence/0.1.0/schema.json` — ordered evidence envelope tied to one exact intent.

Both use JSON Schema Draft 2020-12. Implementations MUST validate the schema and MUST also enforce the cross-field and cryptographic rules below; JSON Schema alone cannot prove signatures, freshness, replay resistance, or event-chain correctness.

## 1. Portable Intent

The intent is the principal's portable, authenticated statement of what a named agent may do.

Required semantics:

- `issuer`: authority that issued the intent and whose signing key is trusted by the verifier.
- `principal`: person or organization on whose authority the agent acts.
- `agent.agentId` and `agent.operator`: distinct agent and controlling operator identities.
- `audience`: exact relying parties or execution domains permitted to consume the intent. An implementation MUST reject an audience mismatch.
- `action`: action name and target; `parametersDigest`, when present, binds the approved material parameters.
- `constraints`: effect class, maximum calls, optional time/resource/amount constraints. An implementation MUST reject any requested action outside these limits.
- `issuedAt`, `expiresAt`, `nonce`: validity window and replay-control input. Verifiers MUST reject future-issued, expired, revoked, or previously consumed nonces according to issuer policy.
- `approval`: reference to the authenticated approval event and its method. The reference is evidence, not a substitute for verifying the issuer's authorization policy.
- `proof`: detached signature metadata. Raw private keys, bearer tokens, payment credentials, and secrets MUST NOT be embedded.

### Signing and canonicalization

1. Remove the top-level `proof` property.
2. Canonicalize the remaining JSON object using RFC 8785 JSON Canonicalization Scheme (JCS).
3. Sign the resulting UTF-8 bytes using the declared algorithm and issuer-controlled key identified by `proof.keyId`.
4. Encode the signature using base64url without padding.
5. Verifiers MUST resolve the key through an authenticated trust mechanism and verify issuer authority, key status/revocation, algorithm allow-list, signature, validity window, audience, scope, and nonce state before authorizing execution.

The v0.1.0 algorithm allow-list is EdDSA (Ed25519) and ES256. Algorithm negotiation or fallback MUST NOT occur silently. This version does not prescribe a global identity registry or key-discovery provider.

## 2. Execution Evidence Envelope

An envelope references exactly one Portable Intent by `intentId`, schema version, and SHA-256 digest of the complete signed intent JSON bytes as exported. Each event repeats the intent ID and digest so detached events cannot be silently reassigned to another authorization.

Events are ordered by `sequence`, beginning at zero and increasing by exactly one. The first event has no `previousEventDigest`; every subsequent event MUST reference the preceding event's digest. Implementations MUST reject duplicate event IDs, gaps, reordered events, mismatched intent references, and broken digest links.

### Event digest and signature

For each event:

1. Remove `eventDigest` and `signature` from the event object.
2. Canonicalize the remaining event JSON using RFC 8785 JCS.
3. Compute SHA-256 over the resulting UTF-8 bytes; encode as `sha256:` followed by 64 lowercase hexadecimal characters.
4. Set `eventDigest` to that value.
5. Every event MUST include a signature. Sign the raw 32-byte SHA-256 digest using the declared algorithm and the key controlled by the event actor; encode the signature as base64url without padding. A missing signature, untrusted key, revoked key, or actor/key identity mismatch MUST produce FAIL or HOLD according to whether the contradiction is established or trust data is unavailable. Unsigned events are not conformant.

Payload references MUST carry a digest and byte length. A verifier that can access the referenced bytes MUST recompute and compare the digest and length. A URI alone is not proof that a payload is authentic or available. Sensitive values MUST be redacted or excluded before capture; a redacted payload digest proves only the captured redacted bytes.

### Verification outcome

- `PASS`: all required intent, policy, event-chain, payload, protocol, and outcome checks for the declared verification profile succeeded.
- `FAIL`: evidence affirmatively contradicts the intent or a required integrity/protocol check fails.
- `HOLD`: required evidence or a required external trust decision is missing or unavailable.
- `UNKNOWN`: available evidence cannot establish the claim either way.

A payment authorization or settlement event MUST NOT by itself produce an execution or fulfillment PASS. Payment, execution, fulfillment, and buyer acceptance are distinct states. A producer's own conclusion is an assertion, never independent verification. A PASS is acceptable only when a verifier distinct from the producer independently recomputes the checks, identifies its verification profile/version, and supplies a separately authenticated verification report. A producer-authored PASS, or a verifier identity that resolves to the producer, MUST be treated as UNKNOWN/FAIL rather than independent acceptance.

## 3. Required cross-field checks

Schema-valid data is not automatically authorized or trustworthy. Verifiers MUST additionally enforce:

1. Intent issuer equals the authenticated signer identity and is trusted for the stated principal.
2. Agent identity and operator binding are valid at the time of execution.
3. Current time is within the intent validity window; `notBefore`, if present, has passed.
4. Requested audience, action, target, parameters, resources, amount, currency, and effect are within intent constraints.
5. Delegation chain is complete, time-valid, and does not exceed the delegator's authority.
6. Nonce has not been consumed; maxCalls and idempotency constraints are enforced atomically by the authority responsible for consumption.
7. Each event binds to the exact intent digest; event sequence and hash chain are continuous; every event has a valid actor-bound signature. The event signature authenticates the event digest; the hash chain alone is not an authenticity mechanism.
8. Policy decision precedes any event with external side effects and is ALLOW for the exact action and intent version.
9. Payload bytes, protocol identifiers, task transitions, and outcome claims are checked against the selected verification profile.
10. Fulfillment is independently evidenced; it is not inferred from HTTP success, task completion, payment authorization, or a producer summary.

## 4. Privacy and portability

- Identifiers should be stable within their declared issuer namespace; do not assume a global identifier system.
- Use opaque references for external approval proofs and provider-issued tokens. Do not embed payment credentials, authentication secrets, or unnecessary personal data.
- Evidence bundles should be exportable without access to the producer's database. Any external payload dependency must be clearly marked and may force HOLD when unavailable.
- Providers may attach extensions only through a future versioned extension mechanism; v0.1.0 rejects unknown fields to avoid ambiguous authorization semantics.
- This format is payment-provider-neutral. It does not issue credentials, authorize card payments, move funds, or replace issuer/acquirer/network controls.

## 5. Minimal conformance vectors still required

Before implementation is declared conformant, add deterministic fixtures and tests for:

- valid signature and trusted issuer;
- invalid signature, unknown/revoked key, and unsupported algorithm;
- expired, not-yet-valid, wrong-audience, replayed nonce, and exhausted maxCalls;
- altered action/target/parameters and out-of-scope delegation;
- valid signed evidence chain; missing/invalid event signature; actor/key mismatch; broken/reordered/gapped chain;
- producer-authored PASS without a distinct independently authenticated verifier report must not pass;
- altered payload bytes, wrong byte length, missing external payload, and secret redaction;
- task success without fulfillment evidence;
- payment success with failed or unverified execution;
- independent verification from an exported bundle without producer database access.

**Release rule:** do not call v0.1.0 production-ready or interoperable until at least two independent implementations validate the same fixtures and a verifier reproduces the expected outcomes from exported evidence alone.
