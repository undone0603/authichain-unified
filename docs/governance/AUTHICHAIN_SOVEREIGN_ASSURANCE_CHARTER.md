# AuthiChain Sovereign Assurance Charter

**Charter ID:** urn:authichain:assurance-charter:1.0  
**Version:** 1.0.0  
**Status:** proposed in branch; not effective until adopted under Section 13  
**Scope:** AuthiChain identity, product seals, attestations, evidence, AgentZ assessments, certificates, and external recognition

## Preamble

AuthiChain and AgentZ are self-governed authorities operating distinct trust and decision domains. Each defines its own identity, rules, keys, mandate, records, and limits. Neither claims its authority from an accreditation body, platform, vendor, government, or another private institution.

This charter establishes how those authorities make claims that other parties can inspect, reproduce, challenge, and choose to accept. Sovereign self-governance and external recognition are separate things: AuthiChain and AgentZ may publish and enforce their own rules, while every relying party remains free to accept, restrict, or reject a credential or assessment.

The terms **sovereign**, **independent**, and **authority** in this charter describe self-governance, cryptographic identity, and bounded decision rights. They do not, by themselves, assert state sovereignty, separate legal personhood, regulatory delegation, statutory authority, accreditation, or universal recognition.

## 1. Foundational principles

1. **Self-defined authority.** AuthiChain controls its product-identity namespace, issuer policy, seal format, certificate registry, and root trust policy. AgentZ controls its own assessment mandate, evaluator identity, methods, findings, and evidence records.
2. **Distinct domains.** AuthiChain and AgentZ must not sign, publish, or exercise authority under one another's identity. They must use distinct identifiers, keys, permissions, and audit trails before asserting cryptographic separation as operational fact.
3. **Evidence before status.** A claim is no stronger than its evidence. A signature proves control of a signing key and integrity of the signed bytes; it does not prove that a physical item, issuer statement, or transaction is true.
4. **Reproducibility.** Material evaluations must include enough versioned method and evidence metadata for a competent independent party to repeat the relevant test, subject to lawful and security-based access limits.
5. **Impartial decisions.** The party that develops, issues, sells, or controls the subject under assessment must not be the sole decision-maker for an assertion of independent certification.
6. **Contestability.** Every material adverse or positive decision must have a reason, a versioned basis, and a defined challenge path. Corrections append new facts; they do not erase history.
7. **Relying-party choice.** No certificate, accreditation, or recognition claim binds a relying party unless that party or its governing rules accept it.
8. **Least authority.** A role receives only the powers required by its mandate. No agent may grant itself additional authority, access, budget, signing rights, or recognition.
9. **No fabricated authority.** Internal tests, self-assessments, directory listings, successful deployments, signatures, and payment responses are not external endorsement, independent reproduction, accreditation, or customer acceptance.

## 2. Two sovereign domains

### 2.1 AuthiChain Root Authority

The AuthiChain Root Authority governs:
- the AuthiChain namespace and product identity model;
- issuer admission, suspension, retirement, and key status;
- product seal and attestation schemas;
- certificate publication, status, supersession, and revocation rules;
- verifier policy and public trust metadata;
- versioning and publication of AuthiChain rules.

AuthiChain may issue an **AuthiChain-issued** product identity record or assurance statement within its published policy. That statement must identify the issuer, claim, subject, evidence class, policy version, limitations, and live status source.

### 2.2 AgentZ Assurance Authority

The AgentZ Assurance Authority governs:
- its evaluator identity and signing key;
- test methods, test harnesses, and evidence collection;
- evaluation records and technical findings;
- assessor qualification criteria and scope declarations;
- internal quality control and reproducibility records;
- its own operational logs, policy versions, and appeals within its mandate.

AgentZ may issue a signed **AgentZ Evaluation Record** describing tests it performed and the results it observed. That record is evidence of AgentZ's evaluation activity, not automatically a product certificate, accreditation, or third-party endorsement.

AgentZ's assessment conclusions must not be rewritten by AuthiChain product systems. A challenged conclusion is handled through the documented review or appeal process, with the original record retained.

### 2.3 Separation requirements

Operational separation is established only when observable controls exist. At minimum:
- AuthiChain and AgentZ have distinct stable public identifiers and separate signing keys;
- private keys are held in separate access domains and are never copied into repository source, prompts, or shared runtime configuration;
- issuance authority and assessment authority use separate credentials and authorization policies;
- evidence logs identify the actor, role, policy version, time, environment, and action;
- neither domain can silently alter the other's signed records;
- key rotation, suspension, and compromise procedures exist for each domain;
- cross-domain delegations are explicit, scoped, expiring, and revocable.

A common founder, owner, funder, or controller is disclosed where relevant. Cryptographic separation is not represented as ownership independence or third-party impartiality. Until separate control and decision arrangements are evidenced, AgentZ's evaluation of AuthiChain's own product is classified as **related-party self-assessment**.

## 3. Authority and role boundaries

| Role | Authority | Prohibited powers |
|---|---|---|
| AuthiChain root steward | Publish AuthiChain policy and manage AuthiChain root trust | Alter AgentZ findings or impersonate external recognition |
| Product issuer | Sign claims for subjects it is authorized to represent | Issue claims outside mandate or hide lifecycle events |
| AgentZ evaluator | Execute approved methods, collect evidence, sign evaluation records | Change source evidence, issue accreditation, or self-expand scope |
| Independent reviewer | Reproduce or inspect an evaluation within a declared scope | Decide a matter in which the reviewer has an undisclosed conflict |
| Certification decision authority | Make a scoped conformity decision from sufficient reviewed evidence | Substitute a signature or model output for competence and evidence |
| Appeal authority | Review challenged decisions independently of the original decision | Quietly erase or rewrite the original decision |
| Relying party | Define its own acceptance policy and trust anchors | Represent acceptance of one credential as universal recognition |

No role may combine evaluator, original decision-maker, and appeal authority for the same case. A person or agent may hold multiple roles in unrelated cases only where the assignment and conflict screening are recorded.

A reviewer, conformity decision-maker, or appeal authority is only **nominated** when the operator records the proposed assignment. The role remains pending until the nominated principal signs a case-specific acceptance that binds the assignment ID, role, exact scope and version, conflict declaration, and competence reference. The signature proves control of that principal's did:key and acceptance of the stated scope; it does not prove civil identity, organizational authority, competence, impartiality, or the truth of the conflict declaration. Appeal responses must reference the exact accepted appeal-authority assignment and preserve its accepted conflict declaration.

### AgentZ decision boundary

AgentZ is authorized by this charter to produce observations, test results, evidence digests, reproducibility reports, and recommendations within an assigned scope. AgentZ's own signed assessment is a first-party evaluation record. A conformity certificate that is represented as independent requires a separate, qualified decision authority and a disclosed impartiality analysis.

AgentZ may reject a test, report a failure, or place an evaluation on hold without AuthiChain approval. Neither AuthiChain nor an operator may convert a failed or incomplete result into a pass by editing the result. A correction requires a new, linked record.

## 4. Independence and conflicts of interest

Independence is a demonstrated control condition, not a label, organizational chart, separate email address, or second cryptographic key.

For each assessment, record:
- who developed, owns, funds, operates, and benefits from the subject;
- who selected the method and executed each test;
- who reviewed the evidence and made the decision;
- any financial, operational, familial, employment, or governance relationship;
- recusals, safeguards, and residual risks;
- whether the result is self-assessment, related-party assessment, independent assessment, or accredited assessment.

### Mandatory treatment

- An AuthiChain assessment of AuthiChain's own product is a first-party self-assessment.
- An AgentZ assessment of AuthiChain's own product is related-party self-assessment while common control or material influence exists.
- AgentZ may publish the technical result, but may not label that result independent third-party certification.
- An independent reviewer may reproduce the test and publish a separately signed review. The review must identify its scope and relationship to both authorities.
- A product conformity certificate requires a decision authority that is not the product developer, issuer, seller, or conflicted evaluator.
- Where an effective impartiality safeguard cannot be demonstrated, the decision is **HOLD — conflict not resolved**. Commercial urgency cannot waive this rule.

## 5. Evidence and assessment record

Every material evaluation record must preserve, where applicable:
- a stable evaluation ID and the exact subject identifiers;
- assessment scheme, version, scope, criteria, test method, and expected outcomes;
- evaluator identity, role, authority grant, and public key identifier;
- runtime, source commit, artifact hash, dependencies, configuration class, and test fixture versions;
- exact commands or reproducible procedure, timestamps, outputs, and error states;
- original evidence references and SHA-256 digests;
- custody transfers, transformations, redactions, and their actors;
- positive, negative, skipped, inconclusive, and not-tested cases;
- limitations, assumptions, environmental dependencies, and known coverage gaps;
- reviewer identity and independent reproduction status;
- decision, reason codes, policy version, and appeal/challenge references.

Evidence classes must remain distinct:
1. synthetic demonstration;
2. reference fixture or verifier result;
3. historical execution record;
4. current execution by the named evaluator;
5. independent reproduction;
6. external acceptance or recognition.

One class must never silently be promoted to another. A successful internal run is not independent reproduction. An HTTP 200, a signature, a registry row, or a payment receipt does not establish the truth of an unrelated product claim.

## 6. Claim and certificate vocabulary

Public surfaces must use the narrowest accurate label.

| Label | Minimum meaning |
|---|---|
| Registered | A registration record exists in the named registry |
| Issuer-attested | A named issuer signed the specified claim |
| Cryptographically verified | The signature, key and signed bytes passed the named verifier and policy |
| Lifecycle-current | The current status source reports no effective revocation, expiry, or supersession |
| Evidence-assessed | A named evaluator assessed specified evidence under a stated method |
| Independently reproduced | A distinct reviewer repeated the defined test and signed its own result |
| Conformity-certified | A qualified decision authority issued a certificate against a published scheme and scope |
| Accredited assessment | The named assessment body holds valid accreditation covering the exact activity and scope |
| Externally recognized | A named relying party or recognition arrangement explicitly accepts the named credential, issuer, scheme, and scope |

The words **authentic**, **genuine**, **certified**, **accredited**, **independent**, and **recognized** must never be used as generic synonyms for a valid signature or registry match.

A product identity credential can prove a signed relationship between identifiers and issuer claims. Physical authenticity requires evidence linking the credential to the item in hand, including appropriate inspection, secure product binding, supply-chain custody, or other domain-specific evidence. A copied or transferred QR code is not proof that the scanned physical object is genuine.

## 7. Product identity and certificate issuance

A product record must distinguish:
- product class identifiers, such as GTIN;
- item identifiers, such as serial;
- batch or lot identifiers;
- the provider-scoped object identifier;
- issuer identity and key;
- the signed claims and evidence digest;
- the applicable scheme and version;
- the current lifecycle status.

A certificate must identify its subject and scope precisely. It must not generalize an item-level result to an entire brand, model, facility, or supply chain without evidence and an explicit scheme rule.

Issuance is permitted only when:
1. the issuer is authorized and currently trusted for the claim type;
2. subject and seal linkage are validated;
3. mandatory evidence is present and its provenance is recorded;
4. the signature verifies against the issuer's public key;
5. the decision meets the published criteria;
6. the durable issuance event is recorded before publication;
7. limitations and status lookup are publicly resolvable.

A missing record means **unknown**, not counterfeit. A valid signature means issuer control and byte integrity, not that the underlying statement is true.

## 8. Lifecycle, registry and revocation

Lifecycle history is append-only. A correction, suspension, revocation, expiry, or supersession is a new event linked to the affected certificate; historical events are not deleted or silently changed.

The target certificate lifecycle is:
- draft;
- submitted;
- under review;
- issued;
- suspended;
- revoked or withdrawn;
- expired;
- superseded;
- contested.

The existing AuthiChain v0.1 attestation contract has a narrower implementation model: issuer status (trusted, suspended, retired) and claim status (active, revoked, expired, superseded). This charter does not claim that the broader certificate workflow is already implemented. Mapping between these vocabularies must be explicit and versioned.

The public registry must expose, at minimum, certificate ID, subject reference, issuer, claim class, scheme and version, scope, issue and expiry times, decision summary, evidence digest or public evidence reference, current status, status endpoint, supersession reference, and limitations. Sensitive evidence and personal data remain access-controlled; public status must not require publication of secrets or unsafe exploit details.

Registry availability failure, unknown issuer, unknown status, invalid signature, expired credential, or unresolved conflict must fail closed for decisions that require that evidence.

## 9. Challenges, appeals and corrections

Any affected party may challenge an identity binding, issuer authority, evidence item, test method, status, or decision. A challenge must receive a stable reference and a recorded disposition.

The challenge process must:
1. acknowledge receipt and identify the authority handling it;
2. preserve the challenged records and relevant logs;
3. classify the issue and identify any immediate risk to relying parties;
4. place the affected certificate on hold or mark it contested when continued reliance would be unsafe;
5. assign a reviewer who did not make the original decision and has no unresolved conflict;
6. record findings, reasons, evidence references, and any correction;
7. publish a status event and notify affected relying parties when feasible and lawful.

An appeal is heard by an authority independent of the original evaluator and decision-maker. If no such reviewer is available, the appeal remains pending and the disputed claim must not be described as independently resolved. Silence is not acceptance. A party may submit new evidence; it may not force deletion of an adverse historical finding.

Time targets may be published as service commitments only after staffing and operational capacity are verified.

## 10. External recognition and accreditation

AuthiChain and AgentZ may publish their own schemes, tests, and credentials without external accreditation. Such results must be described as self-issued or first-party according to the actual relationship.

External recognition is opt-in and scope-specific. A recognition statement must identify:
- the recognizing party or arrangement;
- the recognized issuer and credential type;
- the accepted scheme and exact version;
- the activity, subject class, jurisdiction, and scope;
- validity dates, conditions, exclusions, and withdrawal mechanism;
- the evidence that the recognition remains current.

Accreditation claims require documentary evidence from the named accreditation body, a current public directory entry where available, and a scope matching the actual assessment activity. The body name alone is insufficient. Accreditation of a testing laboratory does not automatically accredit product certification; accreditation for one technical test does not authorize a different test or certification scheme.

No assertion of ISO conformity, accreditation, regulatory approval, Visa acceptance, or universal trust may be made until the relevant evidence exists and is independently checked. Standards references in this charter are design inputs, not a declaration of conformity.

## 11. Security, keys and delegated authority

Every authority grant must specify principal, delegate, action, subject, scope, not-before and expiry, revocation method, evidence requirements, and any spend or resource ceiling. Grants are not transferable unless explicitly permitted.

Private signing keys must remain outside source control and public evidence bundles. Public key publication, rotation, retirement, compromise handling, and status changes must be auditable. The two sovereign domains require distinct key custody and signing identities before a cryptographic separation claim is made.

No evaluation process may grant itself a key, widen its scope, approve its own delegation, or remove a hold imposed by a different authority. Emergency key suspension is permitted under a pre-published compromise rule and must be followed by a durable, reviewable event.

## 12. Transparency, versioning and amendments

The public policy set consists of this charter, the machine-readable policy, published scheme versions, evaluator scopes, trust metadata, status history, and challenge/appeal rules, subject to privacy and security redactions.

Amendments are versioned and published with a change record, rationale, affected claims, migration notes, and effective time. A change may not retroactively upgrade old evidence or certificates to a stronger claim. Existing credentials retain the policy version under which they were issued.

A relying party may pin a prior version or reject a new version. No policy update silently changes a relying party's trust settings.

## 13. Adoption and activation gates

This charter is a proposed repository policy until all of the following occur:
1. the owner reviews and merges the charter and machine-readable policy;
2. AuthiChain and AgentZ publish distinct public authority identifiers;
3. each authority proves distinct key custody and signs the same adoption digest;
4. the role and conflict register identifies the current controller relationships and decision assignments;
5. runtime enforcement and public status semantics are implemented and tested;
6. at least one independent reviewer can challenge and reproduce a defined test without controlling the original execution;
7. public product and certificate surfaces use the claim vocabulary in Section 6.

Until then, use **proposed charter**, **reference policy**, and **related-party self-assessment** as applicable. Do not claim that AgentZ is an accredited conformity-assessment body, that its separation is already established, or that this charter has external recognition.

## 14. Current implementation binding

The implementation status is maintained in ASSURANCE_IMPLEMENTATION_STATUS.md. The existing code and contracts remain authoritative for what is actually running. This charter does not itself deploy code, apply a database migration, create keys, change a registry row, issue a certificate, or alter production trust.

Where this charter is stricter than existing code, the stricter rule is the target policy; affected functionality remains on HOLD until enforceable controls are implemented. Where an existing runtime behavior conflicts with this charter, do not silently assume this document has changed runtime behavior.

---

**Adoption rule:** no self-approval of independent status. No claim stronger than the evidence. No trust transfer without explicit scope.
