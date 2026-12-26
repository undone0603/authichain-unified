# AgentZ Assurance — Operational Controls

**Implementation:** repository code in the sovereign-assurance feature branch  
**Production state:** not deployed or configured by this change  
**Authority identity:** existing AgentZ self-issued Ed25519 did:key from the published bot roster

## Purpose and boundary

This subsystem creates cryptographically signed AgentZ technical evaluation records and an append-only case history. It does not make AgentZ an accredited conformity-assessment body, prove separate legal personhood, prove independent ownership or key custody, issue product certificates, or automatically resolve appeals.

The current published identity roster describes AgentZ as operated by AuthiChain. Therefore:
- An assessment of an AuthiChain-controlled subject is **related_party_self_assessment**.
- An assessment of another subject is **independence_not_established** unless separate governance and conflict evidence are evaluated; it is never automatically classified as independent.
- The AgentZ signature proves control of the published AgentZ key and integrity of the signed record. It does not prove reviewer competence, impartiality, or truth of the underlying claim.

## Runtime prerequisites

Configure these only on the protected AgentZ runtime:

| Variable | Requirement |
|---|---|
| **AGENTZ_KEY_DIR** | Absolute path outside the repository containing the existing agentz.ed25519.pem; directory private (0700) and key file private (0600). |
| **AGENTZ_ASSURANCE_DB** | Absolute path outside the repository for the assurance SQLite database on a durable private volume. Parent directory must be 0700; database file is set to 0600. |
| **AGENTZ_ASSURANCE_EVIDENCE_ROOT** | Existing absolute directory containing artifacts to hash. Evidence paths are relative to this root. |
| **AGENTZ_ASSURANCE_PUBLIC_INTAKE_ENABLED** | Must remain unset/false until the deployment adds and verifies rate limiting, abuse monitoring, retention, and notification controls. |

The module never generates a key or falls back to the AuthiChain issuer key. It refuses to sign if the AgentZ private key does not match the AgentZ DID in the published roster, if the identity has expired, if the AgentZ DID equals the AuthiChain issuer DID, or if the key file permissions are unsafe.

The repository already has AGENTZ_KEY_DIR identity-possession checks. Do not copy private key material into Git, a database, API input, prompt, evidence bundle, or public environment variable.

## API

The routes are mounted under /assurance in the AgentZ FastAPI application. The API identifies the assurance mandate as urn:authichain:agentz:assurance and separately identifies the existing AgentZ Ed25519 did:key that signs evaluation and ledger records.

| Method and route | Authentication | Effect |
|---|---|---|
| GET /assurance/status | AgentZ READ scope | Reports key match, storage readiness, and event-chain verification; never exposes secrets. |
| POST /assurance/cases | AgentZ RUN scope | Opens a scoped case and records party/control disclosures. |
| GET /assurance/cases/{case_id} | AgentZ READ scope | Reads case metadata, signed evaluation records, challenges, appeals, and event history after verifying the full event chain. |
| POST /assurance/cases/{case_id}/evaluations | AgentZ RUN scope | Hashes real files from the configured evidence root, evaluates the bounded test outcomes, signs and stores an AgentZ Evaluation Record. |
| POST /assurance/cases/{case_id}/assignments | AgentZ RUN scope | Nominates a distinct reviewer, conformity decision, or appeal principal by did:key; nomination alone grants no role. |
| POST /assurance/assignments/acceptances | External did:key signature; disabled by default | The nominated principal signs acceptance of the exact case scope and conflict/competence declarations. Proves key possession and acceptance, not competence or independence. |
| POST /assurance/challenges | External did:key signature; disabled by default | Records a signed external challenge. |
| POST /assurance/appeals/decisions | Signature by the assigned appeal authority; disabled by default | Records a signed appeal response. Does not itself change certificate status. |

### Evaluation request requirements

A case binds a subject reference and a versioned scope. An evaluation request supplies:
- scope elements, method ID and version, and test criteria;
- positive/negative/skipped/inconclusive test cases, each with expected and observed result;
- evidence file paths relative to the configured evidence root;
- a full source Git SHA, runtime metadata, and dependency versions;
- any additional limitations.

The service hashes evidence bytes itself. It refuses absolute paths, path traversal, symlinks, missing files, duplicate paths, and oversized evidence. Limits: 64 evidence files, 32 MiB per file, 128 MiB total. The signed record computes pass, fail, or hold from the test-case outcomes; callers cannot set the overall result directly.

Every AgentZ Evaluation Record explicitly sets conformity_certified, accredited_assessment, externally_recognized, independently_reproduced, and physical_authenticity_established to false. A record is not a product certificate.

### Reviewer and appeal procedure

1. AgentZ opens a case and publishes the technical evaluation.
2. An external challenger signs an AgentZAssuranceChallenge with its own Ed25519 did:key. The challenge references the case and includes category, statement, evidence references, nonce/creation metadata, and whether an appeal is requested.
3. An authorized operator nominates a distinct appeal authority to that case. The nominated DID must not be the AgentZ key or AuthiChain issuer key and cannot be nominated for another review/decision/appeal role in the same case. A nomination is not an accepted assignment.
4. The nominated reviewer signs an AgentZAssuranceRoleAcceptance message that binds the assignment ID, exact role, case scope ID/version, explicit acceptance, scope acknowledgement, conflict declaration, and competence reference. AgentZ verifies the signature against the nominated did:key and appends a role.accepted event. This proves key possession and acceptance of the nominated scope; competence and independence remain unverified.
5. Only an accepted appeal-authority DID may sign an AgentZAssuranceAppealDecision containing the appeal ID, exact accepted assignment ID, decision (uphold, modify, vacate, or remand), reason, evidence references, and the same conflict declaration that was accepted during role assignment.
6. AgentZ verifies the signature against the DID on the exact accepted assignment, checks that the appeal statement preserves the accepted conflict declaration, and appends the response. The public case view reports reviewer_response_recorded and independence_not_established.

A did:key signature establishes key control, not the reviewer's civil identity, authority to bind an organization, technical competence, independence, or absence of undisclosed conflicts. Those require separate verifiable credentials, references, qualifications, and/or relying-party checks. The appeal response does not mutate the original evaluation or automatically alter any product certificate or registry status.

### Event ledger guarantees and limitations

- Case and evidence records are append-only through SQLite triggers.
- Events include an AgentZ signature, an event hash, sequence number, and previous-event hash.
- Reads verify every event signature and the full current hash chain; ledger mismatch fails closed.
- This is tamper-evident local storage, not immutable external custody. A database administrator could truncate the tail or replace the whole database. Before making external auditability claims, publish or independently retain signed head checkpoints outside this database and test recovery from an independently held checkpoint.
- Use a durable volume. An ephemeral container filesystem is not acceptable as the only case ledger.
- The current public intake remains disabled because abuse controls and rate limiting are not part of this change.

## Current blockers

- No independent key custodian or separate legal/governance controller has been evidenced. Distinct AgentZ and AuthiChain signing keys are technical separation, not control independence.
- Reviewer identity, competence, conflicts, and authority are self-declared or unverified unless independently documented.
- No conformity certificate issuance workflow or accreditation scope register is implemented.
- Public challenge/appeal intake needs rate limiting, spam/abuse controls, notification, and retention before activation.
- No external signed checkpoint service or relying-party federation exists.
- No production storage mount, environment binding, or deployment was changed by this branch.

Do not claim independent certification, accreditation, external recognition, or live public operation until those gates have passed.
