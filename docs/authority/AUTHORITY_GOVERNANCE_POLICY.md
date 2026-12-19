# AuthiChain Authority Claim Governance Policy

**Policy ID:** AC-AUTHORITY-001  
**Version:** 1.0.0  
**Status:** Normative policy for authority-bearing records and authority-dependent execution.  
**Scope:** AgentZ, the proposed AVA evaluator, AuthiChain services, issuers, external institutions, operators, and every record asserting legal, regulatory, organizational, delegated, licensing, access, signing, or decision-making authority.

## 1. Governing principle

AuthiChain is an independent evaluator of authority claims. It does not acquire, inherit, exercise, or represent an institution's authority by identifying, authenticating, evaluating, or recording that institution.

Authority must be attributable, bounded, supported by source instruments, independently corroborated, current, and revocable where applicable.

A record, credential, successful request, cryptographic signature, issuer registration, government logo, website, title, job role, API key, or agent statement does not independently establish legal authority.

## 2. Separate the questions

Every review MUST separately assess:

1. Identity of the principal, grantor, holder, submitter, and reviewers.
2. Authenticity of the instrument cited as creating the grantor's competence.
3. Whether the grantor was legally competent to grant the asserted authority.
4. Whether the instrument authorizes this specific holder.
5. Exact permitted actions, subjects, systems, records, and purposes.
6. Applicable jurisdiction.
7. Current validity, including expiration, suspension, revocation, supersession, and stays.
8. Independent corroboration by a reviewer who is not the claimant, holder, submitter, or prior reviewer.
9. Separate, explicit activation approval by a different authorized reviewer.

Identity is not authority. Issuer trust is not statutory power. Technical access is not permission. A signed assertion is not independent proof of its truth.

## 3. Authority status vocabulary

Every authority-bearing record MUST use one of these exact statuses:

| Status | Meaning |
|---|---|
| CLAIMED | Authority is asserted but not supported by complete source instruments. |
| DOCUMENTED | The purported establishing and holder-authorization instruments and their digests are supplied. Authenticity is not yet established. |
| AUTHENTICATED | A trusted instrument-authentication reviewer signed an assessment covering the source instruments and matching evidence digest. |
| INDEPENDENTLY_CORROBORATED | A different trusted reviewer signed a corroboration decision after checking grantor competence, holder, scope, jurisdiction, and current status. |
| ACTIVE | A third, separately authorized reviewer signed an explicit activation decision matching the same evidence digest. |
| DISPUTED | Material contradictory evidence or a challenge exists. No reliance is permitted. |
| EXPIRED | The authority's effective period ended. No reliance is permitted. |
| REVOKED | A competent source or authenticated revocation record withdrew the authority. No reliance is permitted. |
| HOLD | Evidence, freshness, trusted keys, verification, or approval is missing, unavailable, malformed, stale, or unresolved. No reliance is permitted. |

**No automatic elevation:** no ingestion, signature check, tool result, issuer registration, model conclusion, AgentZ action, AVA evaluation, or status refresh may promote a claim to ACTIVE. ACTIVE requires a separate signed activation decision from a trusted reviewer with the activation role, distinct from the submitter, principal, holder, instrument authenticator, and independent corroborator.

A missing status, missing database row, unconfigured trust store, or unavailable revocation source is HOLD—not ACTIVE.

## 4. Minimum authority claim record

The canonical contract is protocol/authority/authority-claim.ts; its JSON Schema is protocol/authority/authority-claim.schema.json.

Every claim includes a unique identifier, schema version, principal, holder, submitter, grantor-competence instrument, holder-authorization instrument, source URIs and SHA-256 digests, exact scope, jurisdiction, effective/expiry dates, and a digest covering the complete evidence set.

The evaluation chain requires three distinct signed decisions:

1. **Instrument authentication:** a reviewer trusted for instrument-authentication signs the instruments and evidence digest.
2. **Independent corroboration:** a different reviewer trusted for independent-review signs a corroborated/disputed disposition and a current source-status check.
3. **Activation:** a third reviewer trusted for authority-activation signs an explicit activation decision referencing the same evidence digest and prior review.

The verifier obtains reviewer public keys from a protected, operator-controlled trust configuration. Caller-supplied public keys, booleans, labels, or self-attestations never establish trust. Signatures use Ed25519 over the canonical payload exported by the protocol module.

## 5. Rules for AgentZ

AgentZ is an evidence-acquisition and execution agent, not an authority source.

AgentZ MUST collect source evidence, preserve provenance, label unverified claims as CLAIMED, and submit them for independent evaluation. Any workflow that depends on external legal, regulatory, agency, licensing, protected-record, or delegated authority MUST declare authority_required: true.

Until the shared runner is connected to the production authority verifier and has retrieved a valid, current ACTIVE claim matching the exact action, holder, jurisdiction, purpose, and subject, AgentZ MUST refuse live execution. Missing policy or verification is a denial.

AgentZ MUST NOT grant authority to itself, its tools, operators, or another agent; treat endpoint access or a successful API call as permission; approve its own evidence; or convert a workflow result into an authority claim.

## 6. Rules for AVA

AVA means Authorize / Validate / Authenticate. It is an evaluator, not a source or grantor of authority.

AVA MUST evaluate the canonical authority-claim contract using the same trusted reviewer registry and deterministic predicates as the production verifier. It MUST NOT enroll reviewers, change trust roots, issue activation decisions, or alter claim records. It may recommend HOLD, DISPUTED, EXPIRED, REVOKED, AUTHENTICATED, or INDEPENDENTLY_CORROBORATED. It may report ACTIVE only when it verifies the separate signed activation decision.

Repository status at policy adoption: AVA is not represented as deployed until its implementation, exact-head tests, independent review, protected release, and production route evidence are all present.

## 7. External institutions and AuthiChain issuer identity

External institutions are evaluated using public or lawfully supplied primary instruments, official registries, and independent corroboration. AuthiChain's trust in an issuer's cryptographic key is a separate fact from whether the institution has legal competence, whether a delegation is valid, or whether a particular action is authorized.

AuthiChain's own issuer registration does not make AuthiChain a government agency, regulator, court, licensing body, title office, or delegate of any institution.

## 8. Evidence, accountability, and privacy

Each decision preserves policy version, claim ID, evidence digest, verification time, source references, reviewer IDs and key IDs, signature-verification result, freshness, reason codes, and the status transition. Keep private source documents and unnecessary personal data out of public logs. Preserve originals under the applicable access and retention controls.

A reviewer may not authenticate their own instrument package, independently corroborate their own authentication, or activate a claim they submitted, hold, authenticated, or corroborated.

## 9. Production acceptance gates

The evaluator is not production-accepted until:

- deterministic protocol implementation and negative tests pass;
- trusted reviewer keys and role assignments are provisioned through a protected operator-controlled path;
- the source authority/revocation checks are independently reviewed;
- AgentZ's live-dispatch path blocks authority-required work unless a matching ACTIVE claim is verified;
- exact-head CI succeeds;
- an independent reviewer who did not author the implementation reproduces the result from the same signed test vectors;
- an approved protected deployment is completed and the live endpoint is tested;
- no database or issuer registry mutation silently grants trust or status.

A successful build, unit test, signature, HTTP 200, or deployment alone does not satisfy all gates.
