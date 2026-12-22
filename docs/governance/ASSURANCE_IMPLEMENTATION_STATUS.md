# Assurance Charter — Implementation Status

**Snapshot:** 2026-12-22  
**Charter:** 1.0.0 proposed  
**Branch:** governance/sovereign-assurance-charter-20261222

This file separates repository evidence from live production assertions. Repository code is not proof that a migration is applied, a Worker is deployed, a secret is configured, a public record exists, or a third party has accepted a result.

## Existing foundations found in the repository

| Area | Repository evidence | Charter status |
|---|---|---|
| AuthiChain issuer identity | docs/launch/PRODUCTION_ISSUER.md records the production issuer contract, EdDSA/Ed25519, JWKS URLs, and a key rotation history | Implementation evidence exists; current live key and endpoint must be rechecked before relying on it |
| Product registration | public.auth_seals is the canonical registration index described by docs/operations/AUTHICHAIN_UNIFIED_RECOVERY.md | Registration only; not a signature, product certificate, or physical-authenticity proof |
| Signed product attestations | supabase/migrations/20261031195157_authichain_signed_product_records.sql defines authichain_attestation_records and published-only public reads | Schema exists in repository; applied production state is not established by this change |
| Issuer trust | supabase/migrations/20260930152032_attestation_trust_registry_and_status.sql defines attestation_issuers | Schema and trust logic exist in repository; live rows and current issuer state need runtime evidence |
| Lifecycle events | The same migration defines append-only attestation_status_events and attestation_current_status; docs/attestation/durable-status.md describes fail-closed verification | Attestation lifecycle foundation exists; not a complete certification lifecycle or appeal ledger |
| Canonical contract | docs/attestation/v0.1.md defines issuer, subject, evidence, decision, status, JWS, verification, revocation, and supersession | Existing contract is narrower than the charter's target certificate model |
| AgentZ operations | agentz/README.md and docs/execution/AGENT_OPERATIONS.md describe workflow orchestration, authorization modes, evidence, and budget controls | Operational agent exists; a separately published AgentZ Assurance identity and decision authority are not established here |
| Independent assessment | No separate reviewer authority, independent decision register, or conflict/recusal ledger was verified in the inspected repository paths | Not implemented as an enforceable process |
| Challenge and appeal | No public challenge intake, independently assigned appeal authority, or appeal-status registry was verified | Not implemented |
| External recognition | No external recognition contract or accepted-credential federation was verified | Not implemented |
| Accreditation | No AgentZ accreditation certificate or public scope evidence was verified | Not established; no accreditation claim permitted |

## Important existing distinctions

- A registration in auth_seals is not an issuer-signed attestation.
- A valid JWS establishes signature integrity and issuer key control, not truth of the claim.
- Product-class identifiers, serials, lots, and provider-scoped object IDs are different identifier classes and must not be collapsed.
- A signed product record is not proof that the scanned physical object is the object described.
- The legacy authichain_certificates seed dataset is not an authoritative certificate source and must not be used to claim named customers or certifications.
- The v0.1 attestation lifecycle supports active, revoked, expired, and superseded states. The charter's broader review, suspension, withdrawal, contest, and appeal states require additional explicit implementation.
- The current issuer registry and lifecycle schema cover AuthiChain attestations; they do not yet provide a separate AgentZ assessor registry or conformity-certificate register.

## Required implementation sequence

### Gate A — establish the two authority identities

- Publish distinct AuthiChain and AgentZ authority identifiers.
- Generate or provision separate signing keys using independently controlled secret stores.
- Publish public keys and key status only; never commit private key material.
- Sign the same charter adoption digest with each authority key.
- Publish the control relationship and any shared principal or material influence.

**HOLD:** do not claim distinct cryptographic authority until both public identities and signed adoption proofs are independently verified.

### Gate B — make AgentZ evaluations portable and reproducible

- Define a versioned AgentZ Evaluation Record schema.
- Bind each record to scope, method, source revision, runtime, dependencies, fixture versions, evidence hashes, result, limitations, and signing identity.
- Keep original evidence immutable and store corrections as linked records.
- Publish deterministic positive, negative, tamper, expiry, revocation, and replay test vectors.
- Permit external reproduction without requiring the external reviewer to trust AgentZ's own conclusion.

**HOLD:** no independent-reproduction label until a distinct reviewer produces a signed result from the same method and evidence.

### Gate C — separate assessment from certification decisions

- Add an assessor registry and scoped delegation records.
- Add a conflict-of-interest and recusal record for each case.
- Add an independently staffed decision role.
- Block independent certification where the evaluator, developer, issuer, seller, or decision-maker has an unresolved conflict.
- Add an independent appeal assignment and linked decision history.

**HOLD:** AgentZ may publish evaluation reports; it may not self-certify AuthiChain or claim accreditation.

### Gate D — complete public product-identity and certificate lifecycle

- Distinguish seal registration, issuer attestation, evaluation report, conformity certificate, accreditation record, and external recognition endorsement.
- Publish a versioned certificate schema and status endpoint.
- Add append-only issue, suspend, reinstate where policy permits, revoke, withdraw, expire, supersede, contest, and appeal events.
- Ensure the public registry only returns explicitly published and currently resolvable records.
- Link every certificate to evidence, method, scope, decision authority, status, and limitations.

**HOLD:** do not expose a legacy seed row as a real certificate or product assurance claim.

### Gate E — external recognition

- Publish an interoperable trust profile and verifier test suite.
- Invite independent reviewers and relying parties to reproduce a defined test.
- Record each external acceptance as a separately signed, scope-specific recognition statement.
- Claim accreditation only after current documentary and public-directory evidence confirms the exact assessment scope.

**HOLD:** no implied universal recognition or accreditation.

## Validation available in this branch

Run:

    node scripts/governance/validate-assurance-policy.mjs

The validator checks the machine-readable policy's required roles, non-combinable decision assignments, claim vocabulary, conflict blocks, lifecycle distinctions, and the fact that runtime enforcement is not yet asserted.

It is a local/static validation utility in this change. It is not yet wired into mandatory CI and does not enforce runtime authorization or certificate issuance.

## Out of scope for this change

- No production database migration was created or applied.
- No keys were generated, rotated, or bound.
- No Worker, AgentZ process, or public endpoint was deployed or changed.
- No product seal or certificate was issued.
- No external accreditation application or recognition request was submitted.
- No service, subscription, API credit, or other spend was incurred.

The charter is ready for owner review as a repository policy proposal. Runtime activation remains gated by the evidence above.
