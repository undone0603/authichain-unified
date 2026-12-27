# AHA-1 — Authentic Agent Handshake and Agreement

**Status:** Draft specification / implementation target  
**Version:** 0.1.0-draft  
**Owner:** AuthiChain  
**Protocol role:** Cross-protocol trust, negotiation, authorization, and evidence layer  
**Normative language:** MUST, MUST NOT, SHOULD, MAY have their usual RFC-style meanings.

AHA-1 is designed to sit above agent transport protocols such as MCP and A2A. It does not replace MCP tool invocation, A2A message delivery, an identity provider, a payment rail, or a legal contract. It binds independently checkable identity, capability, terms, authorization, execution, and fulfillment evidence into one attributable lifecycle.

## 1. Security and truth model

AHA-1 MUST distinguish these statements:

- **Identity claim:** a key or identifier was presented.
- **Key possession:** the peer proved control of the private key bound to that identifier.
- **Capability claim:** a peer advertised a tool, schema, or skill.
- **Capability observation:** a verifier retrieved and hashed the actual descriptor/schema.
- **Agreement:** both parties acknowledged the same canonical terms.
- **Authorization:** a valid, scoped grant permits a particular action.
- **Execution:** an action was observed with attributable request/response evidence.
- **Fulfillment:** an independent evaluator determined that the agreed acceptance criteria were met.
- **Settlement:** a payment rail independently reports final settlement.

None of these states implies the next. A signature proves control of a signing key and integrity of signed bytes; it does not prove that a real-world statement is true. An Agent Card, DID document, MCP server name, TLS certificate, or self-reported tool list is not by itself authenticated agent identity.

## 2. Actors and roles

An AHA-1 session has two or more named roles:

- **Requester:** proposes a task or service request.
- **Provider:** offers a capability or service.
- **Verifier:** evaluates evidence; MUST be independent of the party whose claim it evaluates for any result labelled independent.
- **Authorizer:** the human or policy authority that grants permission for consequential actions.
- **Executor:** the agent or service that performs an authorized operation.

One organization may operate multiple roles, but the evidence record MUST disclose common control. A party MUST NOT label its own execution as independent verification.

## 3. Identity and authenticated session

### 3.1 Identity descriptor

An identity descriptor MUST include:

- stable subject identifier;
- public-key algorithm and public key (initial profile: Ed25519);
- key identifier and validity interval;
- issuer or self-issued status;
- optional service/agent endpoint and protocol bindings;
- optional delegation chain and revocation/status reference.

The descriptor is a claim. Its trust level MUST be represented separately from key-possession status and issuer trust.

### 3.2 Mutual challenge-response

Both peers MUST prove possession of their respective keys. Each side generates a cryptographically random nonce of at least 256 bits and signs a domain-separated transcript containing:

- protocol identifier and version;
- session identifier;
- both party identifiers and key identifiers;
- both nonces;
- both endpoint origins;
- negotiated transport/protocol bindings;
- creation and expiry times.

The responder MUST verify the requester's proof and the requester MUST verify the responder's proof. Nonces MUST be single-use; sessions MUST expire; duplicate or stale transcripts MUST be rejected. A one-way signature is not a mutual handshake.

The implementation MUST bind the authenticated key to the endpoint and protocol session actually used. It MUST NOT infer identity from a claimed agent name, user-supplied agent ID, or an Agent Card alone.

## 4. Capability negotiation

Capability negotiation MUST use observed protocol data, not marketing descriptions.

For MCP, the parties MUST record:

- negotiated MCP protocol version and transport;
- server identity metadata and endpoint origin;
- exact `tools/list` response;
- each tool's name, description, input schema, output schema when present, and annotations;
- canonical schema digest and toolset digest;
- pagination/completeness status and observation timestamp.

For A2A, the parties MUST record the exact Agent Card, its digest, protocol binding, advertised skills, supported operations, and authentication requirements. A card is a descriptor, not proof that a skill works.

Each side MUST state the minimum capabilities required and the maximum capabilities it is willing to expose. Negotiation MUST fail closed if required tools are absent, schemas are ambiguous, a digest changes after agreement, or an advertised operation is not actually supported. A tool's annotation is advisory; authorization is enforced separately.

The negotiation result MUST identify the exact schema/tool versions that the agreement pins. Silent schema drift invalidates the affected authorization until renegotiated.

## 5. Canonical agreement

AHA-1 agreement objects MUST be serialized deterministically (JSON Canonicalization Scheme, RFC 8785) before hashing or signing. Unknown fields MUST be rejected in version 0.1.

An agreement MUST contain:

- `protocol`, `version`, `agreement_id`, `session_id`;
- requester and provider subject/key identifiers;
- task description and exact deliverables;
- allowed tool names and schema digests;
- explicit prohibited operations;
- price, currency, payment rail, payer, payee, and whether payment is merely quoted or separately authorized;
- request/data limits, rate limits, privacy and retention conditions;
- deadline and expiry;
- objective acceptance criteria and evidence required;
- failure, cancellation, refund/dispute, and remediation terms;
- independent-verification requirements;
- revocation and change-control rules.

An offer, quote, counteroffer, and acceptance are separate signed events. A budget ceiling is not payment authority. A quote is not a contract. A signed agreement is not payment authorization unless a separately scoped payment grant is explicitly present.

Both parties MUST sign the hash of the exact same canonical agreement. A counteroffer MUST create a new agreement version and invalidate prior acceptance signatures for the changed version. No party may silently amend accepted terms.

## 6. Mutual authorization and delegation

Agreement and authorization are distinct.

An authorization grant MUST bind:

- grant ID and issuer/subject;
- authorized actor and target service;
- exact tool/operation allowlist;
- resource and argument constraints;
- maximum spend and payment rail, if applicable;
- rate and volume limits;
- expiry;
- parent delegation ID, if delegated;
- revocation/status reference;
- agreement digest.

Delegation MUST be attenuating: a delegate cannot expand tools, resources, time, budget, or permissions beyond its parent grant. Every execution boundary MUST check the current grant and revocation state. Missing, stale, or unavailable revocation state MUST fail closed for consequential actions.

AHA-1 MUST NOT provide blanket wallet access, private-key export, arbitrary code execution, or ambient credentials. Payment requires a separate explicit grant with exact asset, network, amount ceiling, recipient, resource, and expiry. The implementation MUST NOT infer permission from a negotiated price or an agent's statement that it has authority.

## 7. Execution evidence

Each execution event MUST be linked to the agreement digest, authorization grant, authenticated actor, tool/schema digest, request digest, response digest, timestamp, result, and relevant error state.

Evidence records SHOULD be signed by the executing service and countersigned or independently timestamped where available. Raw artifacts MUST be preserved alongside hashes. Hashes alone do not preserve or reveal the artifact.

Evidence MUST distinguish synthetic fixtures, local tests, owner-controlled runs, historical observations, independent reproductions, and external acceptance. A test result MUST NOT be promoted to an independent result without evidence of who ran it, where, using which build and tools, and under whose control.

## 8. Fulfillment verification

Fulfillment is evaluated against the exact acceptance criteria in the accepted agreement.

A fulfillment decision MUST include:

- agreement and agreement-version digest;
- acceptance criteria and per-criterion PASS / FAIL / HOLD;
- artifact references and SHA-256 digests;
- execution and environment identifiers;
- verifier identity, affiliation/conflict disclosure, tool versions, and method;
- payment/settlement evidence when payment is in scope;
- limitations and unresolved evidence.

A 402 response is a payment challenge, not settlement. A transaction hash alone is not proof of finality, correct recipient, request correlation, or service delivery. A successful tool response is not proof that the requested real-world outcome occurred. The verifier MUST return HOLD when required evidence is missing.

## 9. Session state machine

The only valid progression is:

`DISCOVERED → AUTHENTICATED → CAPABILITIES_PINNED → TERMS_PROPOSED ↔ COUNTEROFFERED → AGREED → AUTHORIZED → EXECUTING → EVIDENCE_COMPLETE → FULFILLMENT_REVIEW → ACCEPTED`

Terminal or interrupt states include `REJECTED`, `EXPIRED`, `REVOKED`, `CANCELLED`, and `HOLD`.

Transitions MUST be explicit, attributable, timestamped, and bound to the prior event digest. No transition may skip authentication, agreement, or authorization. `ACCEPTED` MUST only be emitted by a verifier meeting the independence requirements in the agreement.

## 10. MCP skill surface (proposed)

The following names are proposed AHA-1 operations, not claims that the current production MCP endpoint implements them:

- `aha_discover_peer`
- `aha_authenticate_peer`
- `aha_observe_capabilities`
- `aha_negotiate_terms`
- `aha_counter_offer`
- `aha_verify_agreement`
- `aha_issue_authorization`
- `aha_check_authorization`
- `aha_revoke_authorization`
- `aha_record_execution`
- `aha_verify_fulfillment`

Read-only discovery, observation, and quote operations MUST be separable from state-changing acceptance, authorization, execution, and payment operations. Tool descriptions and annotations MUST accurately disclose side effects.

## 11. Interoperability profile

Version 0.1 targets:

- MCP: negotiated initialize/version and exact `tools/list` schema observation;
- A2A: Agent Card discovery and JSON-RPC `SendMessage` interoperability;
- identity: Ed25519 challenge-response and explicit key-status model;
- agreement: RFC 8785 canonical JSON plus Ed25519 signatures;
- evidence: SHA-256 artifact digests and signed event records;
- payment: optional x402 observation/reconciliation, never implicit authorization.

Adapters MUST preserve the source protocol's semantics and raw evidence. AHA-1 MUST NOT claim that a transport protocol itself supplies mutual identity, commercial agreement, or fulfillment assurance unless those exact guarantees are independently established.

## 12. Threat model and mandatory negative tests

Implementations MUST test and reject:

1. replayed, expired, or mismatched nonce/transcript;
2. endpoint/key substitution and Agent Card identity spoofing;
3. tool/schema changes after capability pinning;
4. unknown agreement fields and non-canonical serialization;
5. signature mismatch or only one party signing;
6. counteroffer replay against an earlier agreement digest;
7. expired, revoked, overbroad, or non-attenuating delegation;
8. unauthorized tool, resource, argument, or spend request;
9. missing/unavailable revocation status for consequential actions;
10. execution with a different tool/schema digest than the agreement;
11. fabricated or incomplete fulfillment evidence;
12. a 402 challenge or unfinalized transaction represented as settlement;
13. the provider evaluating its own work as independent;
14. missing artifacts represented as PASS.

## 13. Independent conformance gates

AHA-1 MUST NOT be described as interoperable or independently demonstrated until all of these gates pass:

- **G1 — Two implementations:** two separately controlled implementations complete the same handshake.
- **G2 — Mutual identity:** both sides verify the other's challenge-response and key binding.
- **G3 — Capability agreement:** both sides independently derive identical pinned MCP tool/schema digests.
- **G4 — Agreement:** both sides sign the same canonical terms digest; tampering and counteroffer replay tests fail.
- **G5 — Authorization:** least-privilege and revocation tests pass at each execution boundary.
- **G6 — Evidence:** an independent verifier validates signatures, event linkage, artifact hashes, and timestamps.
- **G7 — Fulfillment:** a verifier not controlled by the provider checks objective acceptance criteria; payment settlement is separately reconciled if applicable.
- **G8 — Reproduction:** a named unaffiliated operator reproduces the full flow from a clean environment and publishes raw evidence, versions, commands, and limitations.

Each gate is PASS / FAIL / HOLD. Missing evidence is HOLD. A local test suite can establish implementation behavior but cannot establish independent reproduction or ecosystem adoption.

## 14. Initial AuthiChain implementation boundary

The current AuthiChain repository already contains MCP capability/price quote logic, MCP protocol handling, A2A JSON-RPC handling, signed-attestation verification, and evidence-oriented tooling. Those are reusable components, not proof that AHA-1 exists end-to-end.

Initial implementation MUST be additive and isolated behind a draft adapter. It MUST NOT:
- change production routes or deploy;
- call paid x402 endpoints or sign/submit payments;
- use customer or production credentials;
- grant AgentZ new authority;
- claim external operator acceptance;
- modify existing identity or attestation trust roots without review.

The first deliverable is a deterministic, offline conformance harness with two independent test identities, fixed test vectors, schema-drift tests, signed agreement round-trips, authorization attenuation/revocation tests, and a machine-readable evidence bundle. Production integration follows only after review and independent reproduction.

## 15. Claim policy

Until G1–G8 are satisfied, the approved description is:

> AuthiChain is developing AHA-1, a draft cross-protocol profile for authenticated agent identity, negotiated capabilities and terms, scoped authorization, cryptographic evidence, and independent fulfillment verification.

Do not claim "world's first", "fully interoperable", "independently verified", "mutually authenticated", or "fulfillment certified" without dated, public, reproducible evidence supporting the exact claim.
