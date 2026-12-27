# A2A Agent Card crypto agility — implementation boundary

Status: **preparatory implementation only; production signing disabled**.

## Key separation

- `1nFo24ne7oUuuK50fGyd2avdwtTFu8VosLpZ7-2aoDI` remains receipt-only.
- Agent Card signing requires a separately provisioned Ed25519 keypair and distinct `kid`.
- No private key, key material, secret binding, or production endpoint is introduced by this change.
- The current JWKS is not modified. No placeholder public key is published.

## Signer abstraction

`workers/authichain-com/src/a2a-agent-card-signing.ts` accepts an ordered array of descriptors (`kid`, `alg`, `privateKeyPath`) and an injected private-key resolver. This keeps secret loading outside the signing core and permits later adapters without coupling the Worker to a filesystem.

The module implements EdDSA/Ed25519 only. It creates A2A v1.0 §8.4 `AgentCardSignature` values using JCS for the unsigned Agent Card, excluding the `signatures` property, and the RFC 7515 signing input. It does not claim that multiple signatures constitute a standardized hybrid-signature envelope.

## Enablement gates

1. Provision a dedicated Agent Card Ed25519 key outside source control.
2. Derive and review its public JWK and RFC 7638 `kid`; publish only the public JWK after approval.
3. Verify the emitted signature with an independent implementation against the exact served Agent Card bytes and A2A v1.0 §8.4.
4. Test unknown `kid`, altered payload, malformed protected header, duplicate `kid`, unavailable key, and algorithm mismatch.
5. Only then consider enabling the route integration in a separate reviewed change.

Until all gates pass, `AGENT_CARD_PRODUCTION_SIGNING_ENABLED` remains `false`, and the public Agent Card route remains unchanged.

## Post-quantum extension

ML-DSA-87 is not implemented here. It must be added only with available tooling, a defined interoperable envelope/verification policy, and independent verification vectors. Existing ML-DSA-65 work is not interchangeable with ML-DSA-87.
