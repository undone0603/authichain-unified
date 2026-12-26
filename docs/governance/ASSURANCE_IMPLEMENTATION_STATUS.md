# Assurance Charter — Implementation Status

**Snapshot:** 2026-12-22  
**Charter:** 1.0.0 proposed  
**Branch:** governance/sovereign-assurance-charter-20261222  
**Implementation PR:** #2935

This document distinguishes repository implementation from live production state. A committed file, a passing local/static test, or an API route in source does not prove that a secret is bound, a database is mounted, a process is deployed, a public record exists, or an external party has accepted a result.

## Current implementation matrix

| Area | What exists in the repository | Status and remaining proof |
|---|---|---|
| AuthiChain root identity | Production issuer contract and Ed25519 JWKS documented in docs/launch/PRODUCTION_ISSUER.md | Separate AuthiChain issuer key exists in published roster; current live key and endpoint still require runtime verification |
| AgentZ identity | Existing AgentZ self-issued Ed25519 did:key, self-statement, and key-possession check in scripts/agent-identity and agentz/core/identity.py | Distinct published key identity exists. AgentZ remains operated by AuthiChain; independent custody/control is not established |
| AgentZ signer | agentz/assurance/crypto.py reuses AGENTZ_KEY_DIR/agentz.ed25519.pem, checks the published DID, expiry, file permissions, repository separation, and mismatch with AuthiChain issuer key | Implemented in branch. No key generated, rotated, copied, or bound by this change. Runtime key possession not observed |
| Evaluation record | agentz/assurance/service.py hashes evidence files from a configured private root and binds scope, method, criteria, source SHA, runtime, dependencies, test results, limitations, issuer, and Ed25519 signature | Implemented in branch. This is a signed technical evaluation, not a conformity certificate |
| Case and event ledger | agentz/assurance/store.py stores immutable case metadata, evaluation records, and AgentZ-signed hash-chained events in private SQLite | Implemented in branch. Requires a real durable private volume. Hash chain detects modifications but does not prove completeness if an administrator truncates/replaces the whole DB |
| Role separation | Nominations are pending until the nominated did:key signs an exact-scope acceptance; AgentZ/AuthiChain issuer keys are rejected and one principal cannot combine reviewer, conformity decision, and appeal roles | Implemented in branch. Acceptance proves key possession and scope acceptance only; competence, mandate, civil identity, and independence remain unverified |
| Challenge intake | Externally signed AgentZAssuranceChallenge messages are verified and appended to case history | Implemented in branch. HTTP intake is disabled by default pending rate limits and abuse handling |
| Appeal response | Only the assigned appeal-authority DID can submit a signed AgentZAssuranceAppealDecision; the event is appended without mutating original records | Implemented in branch. A reviewer response is recorded, not automatically treated as an independent resolution or certification decision |
| AgentZ API | Scoped READ/RUN routes mounted in agentz/api/assurance.py and included in agentz/api/main.py; exposes authority namespace urn:authichain:agentz:assurance separately from the AgentZ issuer did:key | Source implementation only. No production deployment or environment binding performed |
| Product registration | public.auth_seals remains the canonical registration index | Registration is not attestation, certificate, or physical-authenticity proof |
| Signed product attestations | AuthiChain v0.1 record table and issuer signing/lifecycle migrations exist in repository | Existing schema does not automatically become an AgentZ certificate register; production migration status is not established here |
| Certificate lifecycle | AuthiChain v0.1 has active, revoked, expired, and superseded statuses | Broader draft/review/suspend/withdraw/contested/appeal lifecycle is not fully implemented for certificates |
| External event checkpointing | Not implemented | Required before claiming durable independent custody or completeness of the ledger |
| External recognition federation | Not implemented | Relying parties must explicitly recognize a defined issuer, credential, scheme version, and scope |
| Accreditation | No current AgentZ accreditation certificate or scope evidence verified | Not established; no accreditation claim permitted |

## Cryptographic and operational separation

The repository already contains a distinct AgentZ Ed25519 identity key. The new AgentZ Assurance signer is bound to that existing DID and refuses to sign when:
- AGENTZ_KEY_DIR is unset, relative, inside the repository, or points to a symlink;
- the directory or private key file permissions are too broad;
- the private key does not derive the published AgentZ DID;
- the AgentZ key is not distinct from the AuthiChain issuer key;
- the published AgentZ identity is expired.

This is **key-identity separation**, not proof of independent control. The current identity roster states that AgentZ is operated by AuthiChain. The key may therefore still be under common organizational control. Do not label the relationship independent until a distinct custodian, access domain, and governance arrangement are evidenced.

## Procedural separation

- AgentZ can sign its own technical evaluation record and append it to the case ledger.
- AuthiChain product issuance cannot rewrite AgentZ's signed finding.
- A different did:key principal must be nominated for reviewer, conformity decision, or appeal roles; the nomination grants no role until that principal signs an exact-scope acceptance.
- The accepted role assignment proves control of the nominated key and acknowledgement of the scope. Conflict declarations and competence references remain unverified until independently reviewed.
- Appeal decisions are rejected until the appeal-authority nomination has been accepted with that reviewer's signature.
- External challenges and appeal responses must carry signatures from the challenger's or assigned reviewer's own did:key.
- An appeal response is preserved as a separate fact; it does not change the original evaluation or a product's registry status.
- AgentZ does not issue product conformity certificates or claim accreditation through these routes.

## Runtime configuration still required

The protected AgentZ host needs:
- AGENTZ_KEY_DIR pointing to the existing private AgentZ key outside the repository;
- AGENTZ_ASSURANCE_DB pointing to a persistent private SQLite path outside the repository;
- AGENTZ_ASSURANCE_EVIDENCE_ROOT pointing to the controlled evidence directory.

The public challenge/appeal HTTP endpoints additionally require abuse controls and rate limiting before AGENTZ_ASSURANCE_PUBLIC_INTAKE_ENABLED may be enabled. It is disabled by default.

Do not enable public intake on the basis of signed messages alone: an attacker can still submit large volumes of cryptographically valid messages from self-generated keys.

## Validation in the branch

- scripts/governance/validate-assurance-policy.mjs checks the machine-readable policy and separation gates; agentz/tests/test_assurance_policy.py executes it inside the existing AgentZ pytest suite.
- agentz/tests/test_assurance_authority.py covers signer binding, signature tampering, evidence path constraints, case/event integrity, role conflicts, external challenges, required reviewer-signed role acceptance, and assigned reviewer appeal responses.
- The new tests are included under agentz/tests and are in the existing AgentZ Python test path.
- A branch/CI result must be checked against the exact final PR head. No passing CI claim is made in this document.

## Remaining activation gates

### Gate 1 — real key and storage custody
Bind the existing AgentZ key only through the protected host; confirm its identity without exposing private material. Configure a persistent, private database volume and the evidence root. Independently verify permissions, backup, restore, and access logs.

### Gate 2 — externally auditable event history
Implement signed event-head checkpoints held by a party or system outside the assurance database. Test truncation, replacement, restore, key rotation, and checkpoint continuity. Current hash chaining alone cannot prove that a database administrator did not remove its tail.

### Gate 3 — actual independent reviewers
Recruit reviewers with documented identity, competence, scope, conflict declarations, and an independent method of accepting assignments. Verify that the reviewer has no prohibited relationship with the subject, evaluator, issuer, or decision-maker. A self-declared conflict statement is not sufficient proof.

### Gate 4 — certification program
Publish a scheme with versioned requirements, assessment procedures, sampling rules, decision criteria, surveillance, complaint handling, appeals, suspension, withdrawal, and certificate lifecycle. Implement a decision authority distinct from the evaluator. Keep accreditation claims separate from first-party AgentZ assessments.

### Gate 5 — safe public intake
Add rate limits, replay windows, payload and evidence bounds, spam/abuse monitoring, notifications, retention, and an operational response process. Only then consider enabling public challenge/appeal intake.

### Gate 6 — external recognition
Allow independent parties to reproduce the methods and record explicit, signed, scope-specific acceptance. Accreditation, where commercially useful, remains an optional external recognition path—not the source of AuthiChain's sovereign root policy.

## Explicit HOLDs

- No evidence yet that a distinct human/legal custodian controls AgentZ's key separately from AuthiChain.
- No external signed ledger checkpoint or independent custody proof.
- No verified external reviewer competence or independence.
- No live public challenge intake.
- No conformity certificate issuance or accreditation.
- No external recognition or third-party acceptance.
- No production deployment, database creation, key binding, or external outreach was performed by this change.

All work in this branch is repository implementation for review. Runtime activation and claims remain gated by the evidence above.
