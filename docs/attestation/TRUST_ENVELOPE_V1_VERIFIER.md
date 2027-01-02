# Trust Envelope v1 verifier

The implementation lives in `packages/verifier/src/trust-envelope-v1.ts` and is exported additively from `packages/verifier/src/index.ts`. Existing v0.1 attestation behavior is unchanged.

## API

`verifyTrustEnvelopeV1(input, options)` accepts an envelope and injected trust dependencies:

- `expectedAudience`: exact audience URI expected by the relying party.
- `resolveIssuerKey(issuerId, keyId)`: resolve a trusted issuer key from a preconfigured/pinned registry. Return `null` when unknown. Never resolve arbitrary key URLs supplied by the envelope.
- `resolveLifecycle(envelope)`: query the authoritative lifecycle registry at verification time. Return active, revoked, superseded, expired, or unavailable.
- `resolveDelegation(grant)`: resolve each delegation grant's current status. Required whenever a delegation chain is present.
- `loadEvidence(item)`: retrieve original evidence bytes for SHA-256 verification.

The verifier returns PASS, HOLD, or FAIL with individual gate results. Missing issuer keys, delegation resolvers, evidence bytes, or lifecycle status fail closed to HOLD. Invalid signatures, tampered canonical payloads, audience mismatch, revoked/expired authority, evidence digest mismatch, issuer self-appraisal, and revoked/superseded/expired envelopes fail.

## Signing profile

The JWS payload is RFC 8785 canonical JSON for the complete envelope with the top-level `proof` member omitted. Protected header:

```json
{ "alg": "EdDSA", "kid": "<issuer-registry-key-id>", "typ": "AC-TRUST-ENVELOPE+JWS" }
```

The resolver binds the pair (issuer ID, key ID) to a trusted Ed25519 public JWK. If the resolved JWK itself includes `kid`, it must match the envelope key ID. The signature does not establish truth of claims, authority, provenance, or independent appraisal; those are separate gates.

## Negative test coverage

The Vitest suite covers:
- payload tampering and non-canonical payload rejection;
- wrong audience and wrong issuer key;
- unknown issuer key;
- issuer self-appraisal and missing appraisal;
- explicit denial and unknown authority;
- expired and revoked delegation;
- partial/unobserved execution;
- missing evidence, unavailable evidence bytes, and digest mismatch;
- revoked, superseded, expired, and unavailable lifecycle status;
- malformed schema and invalid JCS values.

## Current limits

This is a first verifier core, not a production-ready trust service. The injected resolvers must be implemented against authenticated, independently governed registries. The schema is not yet fully validated using a JSON Schema 2020-12 engine at runtime; the TypeScript validator enforces the core fields/gates and must be kept in parity with the schema. Key rotation/compromise policy, replay nonce handling, certificate trust, registry consistency proofs, and independent operator acceptance remain separate work before production reliance.
