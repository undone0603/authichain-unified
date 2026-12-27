# MCP Negotiation and Tooling Strategy

**Status:** strategy proposal for AuthiChain 2.0. This document does not claim that the proposed negotiation profile or tools are implemented, deployed, independently tested, or accepted by a peer.

## 1. Negotiation objective

Negotiate interoperability of **authenticated portable intent and independently verifiable execution evidence**. Do not lead with a price quote, payment rail, integration count, or generic tool-catalog exchange.

The acceptance question is:

> Can two independently operated agent systems exchange and validate the same bounded authorization, execute only within that authorization, and independently verify what happened from an exported evidence bundle?

AuthiChain must remain useful when every payment integration is removed. Payment is optional, provider-owned, and outside the core negotiation contract.

## 2. Current MCP `negotiate` call: observed contract and boundary

The current `negotiate` tool is a pure, read-only, non-binding quote function. Its present input contract is:

- `service`: one of the existing service identifiers.
- `mode`: `quote_only` only.
- `currency`: `USD` only, display denomination.
- `max_budget_usd`: optional caller ceiling; never authorization.

The existing free smoke uses:

```json
{
  "service": "verify_record",
  "mode": "quote_only",
  "max_budget_usd": 0
}
```

That call is a $0, non-binding quote for the free reference-record verifier. It is **not** a negotiation of portable intent, evidence formats, trust roots, execution semantics, or independent acceptance. It must not be described as having established peer interoperability.

Current implementation safeguards to preserve:

- `additionalProperties: false`; reject unknown terms and authorization attempts.
- No contract acceptance, checkout, payment authorization, settlement, external fetch, or state mutation.
- `payment_authorized=false`, `settled=false`, `side_effects=false` on quote responses.
- A price quote, even if it describes an optional x402 rail, is never consent, authorization, or a binding agreement.
- Do not pass payment credentials, bearer tokens, wallet proofs, customer data, or secrets to negotiation.

**Compatibility rule:** retain `quote_only` behavior for existing clients. Do not silently reinterpret the current `service` field or send a new mode to production before its schema, implementation, tests, versioning, and deployment are verified.

## 3. Proposed next negotiation profile (not yet implemented)

Add a separately versioned, provider-neutral capability-exchange profile. It should be a new explicit mode/profile, not a breaking reinterpretation of `quote_only`.

Illustrative future request only; current production `negotiate` does not accept this payload:

```json
{
  "profile": "authichain.interop-negotiation/0.1.0",
  "mode": "capability_exchange",
  "intent_schema": "authichain.portable-intent/0.1.0",
  "evidence_schema": "authichain.execution-evidence/0.1.0",
  "protocols": ["MCP", "A2A"],
  "required_capabilities": [
    "intent_signature_validation",
    "audience_and_scope_enforcement",
    "delegation_validation",
    "replay_protection",
    "actor_signed_execution_events",
    "evidence_export",
    "independent_evidence_verification"
  ],
  "payment_dependency": false,
  "max_budget_usd": 0
}
```

The response should be a structured, non-binding capability matrix, not a sales quote:

- `supported`, `unsupported`, or `unknown` per capability.
- Schema/profile versions and canonicalization/signature algorithms actually supported.
- Supported MCP and A2A protocol versions and transport bindings.
- Trust/key-discovery and revocation model, including explicit limitations.
- Whether intent validation occurs before side effects.
- Whether events are actor-signed and bound to the exact intent digest.
- Whether an exported bundle can be verified without producer database/runtime access.
- Evidence references and test-fixture digests, where available.
- Explicit `payment_dependency: false`, `payment_authorized: false`, `settled: false`, `binding: false`, and `side_effects: false`.

Unknown capability claims remain UNKNOWN; do not infer support from a tool name, README, Agent Card, HTTP 200, or catalog listing.

## 4. MCP tooling sequence

Use the smallest safe sequence. Keep protocol negotiation separate from commercial negotiation.

| Step | MCP operation | Purpose | Acceptance evidence |
|---|---|---|---|
| 1 | GET discovery / `initialize` | Identify endpoint, server, protocol version, and capabilities | Raw sanitized response, HTTP status, request ID, UTC, hashes |
| 2 | `tools/list` | Inspect schemas, annotations, and tool boundaries | Exact catalog snapshot and digest |
| 3 | `tools/call negotiate` | Exchange versioned intent/evidence capability profiles | Structured capability matrix; non-binding and $0 |
| 4 | `tools/call intent_validate` (proposed) | Validate a synthetic signed intent without executing it | Signature, issuer/trust, audience, expiry, delegation, scope and replay outcomes |
| 5 | `tools/call evidence_verify` (proposed) | Verify a synthetic exported evidence bundle | Independent result, verifier profile/version, bundle digest and reason-coded outcome |

Only steps 1–3 are within the current free MCP smoke's intended boundary, and step 3 currently tests only the old quote-only call. Steps 4–5 are proposed tools, not claims about the live catalog.

### Proposed minimal tool responsibilities

- `intent_validate`: read-only validation of a supplied synthetic Portable Intent; no execution, nonce consumption, or authority grant during negotiation.
- `evidence_verify`: deterministic verification of an exported synthetic evidence bundle; must not call back into the producer's runtime or database.
- `evidence_export`: optional later capability for a caller-owned run; export must preserve source bytes, signatures, event chain, and payload digests while applying explicit redaction.
- `policy_check`: optional preflight decision for an exact intent/action pair; must not itself execute the action. Actual enforcement remains at the side-effect boundary.

Do not add an `intent_authorize`, `execute`, `settle`, or payment-bearing action to the initial negotiation surface. Issuing or consuming authorization is a distinct principal-controlled workflow, not a discovery side effect.

## 5. Peer negotiation agenda

Offer a no-cost, read-only technical exchange with a willing peer:

1. Exchange public MCP catalogs and A2A Agent Cards; pin exact bytes and hashes.
2. Compare protocol versions, transports, schemas, authentication declarations, errors, and tool annotations.
3. Map complementary capabilities to the Portable Intent and Execution Evidence schemas.
4. Validate synthetic positive and negative fixtures: valid signature; altered intent; wrong audience; expired/replayed intent; unauthorized delegate; unsigned event; broken chain; actor/key mismatch; missing payload; producer-authored PASS.
5. Export one evidence bundle and have the other operator verify it without access to the producer runtime/database.
6. Agree attribution, provenance, privacy/redaction, source licensing, and publication consent before publishing results.

No credentials, customer data, production write access, funds, payment proofs, or paid endpoints are required. No live POST beyond explicitly consented, allowlisted, harmless tests. A catalog exchange is not a successful reproduction; a successful owner-side test is not independent acceptance.

### Existing peer lead: AI Fusion One

AI Fusion One was previously identified as exposing JSON-RPC A2A and stateless Streamable HTTP MCP. The prior operator inquiry to `ops@allaiforms.com` was already sent. No response or completed negotiation is established in the available record. Treat this as an existing lead only: do not send another message or claim partnership, acceptance, or interoperability without a reply and explicit authorization for any further outreach.

## 6. Scorecard: measure proof, not activity

Track each stage separately:

- `DISCOVERED`: public endpoint/card/catalog retrieved and hashed.
- `SCHEMA_COMPATIBLE`: exact schemas and protocol versions validated.
- `CAPABILITY_MATCHED`: both parties explicitly report supported capabilities.
- `SYNTHETIC_CONFORMANCE_PASS`: deterministic fixtures pass on each implementation.
- `INDEPENDENT_REPRODUCTION`: a separately operated peer runs the agreed test and supplies authenticated, redacted evidence.
- `INDEPENDENT_ACCEPTANCE`: reviewer accepts the evidence and records exact source/runtime versions.
- `PILOT_AGREED`: written scope, limits, attribution and terms accepted by authorized parties.
- `COMMERCIAL`: separately evidenced buyer authorization and settled payment, if any.

Never collapse these states into an integration count, adoption claim, partner badge, or revenue claim. Expressed interest, a catalog listing, owner CI, a self-test, and an independent passing reproduction are different evidence classes.

## 7. Mandatory architecture and safety gates

A negotiation or tool change fails the AuthiChain architectural test if it:

- Requires x402, Stripe, a wallet, payment credentials, or settlement to validate intent or evidence.
- Treats payment success, HTTP success, MCP tool completion, or A2A task completion as proof of fulfillment.
- Allows an action before authenticated intent, audience, scope, delegation, expiry, and replay checks pass.
- Accepts unsigned events or treats a hash chain alone as proof of actor authenticity.
- Accepts a producer-authored PASS as independent verification.
- Requires producer database/runtime access to verify an exported evidence bundle.
- Silently broadens tool permissions, accepts unknown negotiation fields, or turns a quote into authorization.
- Publishes credentials, private data, or unredacted transcripts.

Any violation must be called out explicitly and held for a design decision; it must not be introduced silently.

## 8. Immediate implementation order

1. Keep the current quote-only negotiate contract unchanged and preserve its no-side-effect tests.
2. Add versioned JSON Schemas and deterministic fixtures for the proposed capability-exchange request/response.
3. Add offline tests for strict field allowlists, zero-budget/no-payment invariants, unsupported capability handling, and protocol-version mismatches.
4. Implement `intent_validate` and `evidence_verify` as deterministic, read-only tools over supplied fixtures/bundles.
5. Run the same fixtures through a second independent implementation; record raw, redacted evidence and exact hashes.
6. Only after conformance, consider a live peer test with explicit consent. No external outreach is authorized by this document.

**Release criterion:** the negotiation profile is not complete until a peer can validate the same Portable Intent and independently verify the same exported Execution Evidence bundle, without payment dependencies or producer-side access.
