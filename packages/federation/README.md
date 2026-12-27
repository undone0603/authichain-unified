# Federation envelope: offline conformance

This package implements only the transport-neutral envelope contract. It has no network clients, sockets, credentials, persistence, remote URL fetching, or publication side effects.

## Run

Requires the repository's supported Node.js runtime (Node 22.9+):

```sh
node --test packages/federation/test/*.test.mjs
```

## Contents

- `schema/envelope-0.1.schema.json`: formal JSON Schema draft 2020-12.
- `src/envelope.mjs`: dependency-free runtime validation, consent-scoped field projection, and an in-memory duplicate guard for tests/offline adapters.
- `test/fixtures/action-reported.valid.json`: deterministic valid fixture.
- `test/envelope.test.mjs`: offline conformance tests using Node's built-in test runner.

## Security and trust boundaries

- A valid envelope is not proof that an action happened.
- Transport signatures are not AuthiChain attestations or independent appraisal.
- Event type/evidence-class mismatches fail closed; an `action.reported` event cannot claim `witnessed` or `independently evidenced`.
- Outbound projection requires an explicit destination, purpose, field allowlist, and current consent state. Callers must pass withdrawal state from the authoritative lifecycle source; the envelope's historic consent receipt is not itself proof that consent remains active.
- Projection omits consent receipt and attestation references by default. It includes only explicitly requested payload fields and preserves the evidence class.
- The deduplicator is process-local test scaffolding, not a durable outbox or cross-process replay defense.
- The validator enforces a 16 KiB envelope limit and HTTPS-only attestation references. It does not fetch those references.
- The JSON Schema is a structural contract; semantic constraints (including event/evidence alignment and expiry ordering) are also enforced by the runtime validator.

## Deliberate non-goals

No ActivityPub, Matrix, or Nostr integration; no external operator tests; no deployment; no participant data; no account creation; no paid infrastructure. Those require separate reviewed work and explicit authorization.
