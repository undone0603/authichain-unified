# Preliminary human reference verification and coordination runbook v1

**Status:** operational procedure template; no reference has been collected, contacted, or checked under this runbook. The independent verifier has not been appointed.  
**Beneficiary-side role:** Human Reference Verification Coordinator (AuthiChain).  
**External review:** ChatGPT (OpenAI), external technical reviewer only; not an identity verifier and not a source of independent human-reference evidence.

## 1. Purpose and role boundary

This runbook lets the AuthiChain beneficiary coordinate three separate reference attestations, perform a preliminary consistency and evidence-completeness review, and preserve a minimal case record while protecting the people who provide references.

The coordinator is not independent of AuthiChain. The coordinator must not issue, sign, or describe the final independent validation receipt. The coordinator may:

- prepare the case and scope;
- provide a private submission route supplied by the independent verifier;
- explain consent and disclosure choices without coaching the substance of a reference;
- track three case-local submission slots without recording names or contact details;
- compare the attestations with project records the coordinator is authorized to use;
- classify relationship type accurately and flag conflicts or gaps;
- preserve a non-identifying chronology, evidence index, and verifier-issued aggregate commitment; and
- submit the redacted preliminary report to the independent verifier.

The coordinator must not represent a collaborator, friend, colleague, observer, or personal reference as a client. The coordinator must not state that three people are distinct unless the independent verifier has confirmed distinctness.

## 2. Stop gate before any identity collection

**Do not start identity intake until an independent verifier is selected and has accepted the engagement in writing.**

Before sending any invitation, document all of the following:

1. Verifier's legal/organizational identity and public verification contact.
2. The individual or organization that controls the verifier's signing key, and the key's intended purpose.
3. A documented independence review: no ownership, employment, household, family, material financial, or project-control relationship that would reasonably impair impartiality with AuthiChain or the three attestators. Disclose any residual relationship.
4. The verifier's identity-check method and how it confirms three distinct natural persons.
5. Confidential intake channel, access controls, encryption at rest/in transit, retention/deletion rules, incident contact, and any subprocessors.
6. The verifier's conflict-of-interest statement, consent wording, fee (if any), and written acceptance of the no-public-identities design.
7. A commitment that identity documents and direct contact data will not be sent to AuthiChain, ChatGPT, GitHub, a public ledger, or the beneficiary.

No independent verifier has been appointed by this source-only workflow. No submissions have been requested or received.

## 3. Privacy-preserving three-person coordination

After the stop gate passes, the verifier—not AuthiChain—creates three separate, single-use private invitations. Each person submits directly to the verifier through a private channel. Do not put all three people in a group email, shared form, shared document, public issue, or common thread. Do not tell one reference what another reference said.

For coordination, use only case-local slots `REF-01`, `REF-02`, and `REF-03`. These are internal workflow labels, not public identifiers or identity claims. Do not reuse them across unrelated cases. Do not publish a per-person pseudonym, identity hash, email hash, phone hash, or document hash.

The coordinator may tell each person the same neutral purpose statement:

> You are being invited to provide a voluntary, independent account of your own first-hand experience with a specified project or service. Please submit directly to the independent verifier, not to AuthiChain or the project beneficiary. You may decline any question or withdraw consent before a receipt is issued. The verifier will explain what identity checks are performed, what evidence is retained, who can receive an aggregate validation result, and whether identity disclosure could ever be required by your chosen consent or law. Please provide your own account; do not coordinate wording with other references.

The coordinator does not promise absolute anonymity. The verifier must describe legal process, security incidents, retention exceptions, and the exact consent scope before intake. A public receipt may disclose only aggregate results, but the confidential verifier necessarily knows enough to perform its identity checks.

## 4. Direct submission fields for each attestor

The independent verifier should request only what is necessary for this case:

- identity information needed to resolve the person and distinguish them from the other two; do not retain document images or numbers unless strictly necessary and disclosed;
- a relationship classification: actual client, professional collaborator, independent observer, or other accurately described relationship;
- the project/service and the period the person personally knows;
- the person's role and what they directly observed;
- a free-form statement in their own words, including limitations or uncertainty;
- optional supporting evidence references that the verifier is authorized to inspect;
- an explicit accuracy declaration and an opportunity to flag a conflict or lack of first-hand knowledge;
- separate, informed consent to (a) identity resolution, (b) confidential verifier review, (c) aggregate receipt issuance, and (d) any specific recipient or purpose for any identity-level disclosure.

Do not require a positive statement. A truthful negative, qualified, or declined response is valid evidence of the process and must not be coached into a favorable testimonial. Participation must not be made conditional on a favorable statement.

## 5. Coordinator's preliminary checks

The coordinator performs these checks using only redacted statements and non-personal project records the coordinator is entitled to access:

| Check | Pass condition | Failure / escalation |
|---|---|---|
| Case linkage | Each statement concerns the defined project/service and time scope | Mark out-of-scope; do not count it |
| Relationship basis | Actual role is described accurately and consistently | Reclassify; never upgrade observer/collaborator to client |
| First-hand knowledge | Each statement describes what the person personally observed | Mark hearsay or unclear knowledge as incomplete |
| Separate independent submission | Each person submitted and was interviewed separately; the verifier checks for shared drafting, coordination, coercion, common incentives, and dependencies between evidence sources | Flag shared wording, common coaching, pressure, undisclosed dependencies, or common source material; disclose limits rather than count as independent corroboration |
| Investigator's sworn findings | The investigator signs a final findings affidavit and personally takes the required oath/affirmation before an impartial, separate notary; the notarized instrument is preserved with the evidence packet | If no valid jurat is obtained, do not mark the notarization check complete; the notary's act authenticates execution/oath only, not the truth or sufficiency of the evidence |
| Project consistency | Claims are compared with redacted project records and known dates/deliverables | Record mismatch without silently correcting the statement |
| Evidence traceability | Each supporting item has a source, custodian, authorization basis, and private evidence reference | Do not rely on untraceable or unauthorized material |
| Consent completeness | Consent choices are recorded by the verifier for the specific purpose and recipient | Stop use until consent is clear |
| Conflict / limitation | Known relationships, incentives, and limitations are disclosed | Escalate to the independent verifier |

The coordinator cannot perform the verifier's private identity resolution or the cross-person distinctness check if the identities are intentionally withheld. Those checks belong exclusively to the independent verifier. The coordinator's preliminary review is not a cryptographic or legal certification.

## 6. Evidence preservation and access control

### Keep with the independent verifier

- identifying information and the identity-check result;
- evidence used to establish distinctness;
- each original attestation and consent record;
- any confidential contact or source evidence that reveals a person;
- the private evidence packet and its 32-byte secret salt;
- the mapping between private invitation/case slots and the real people;
- the authoritative issuance, revocation, and disclosure records.

The verifier should retain the minimum necessary information and document its retention/deletion schedule before intake. AuthiChain must not request or mirror the identity packet.

### Keep with the coordinator

- a case ID and three case-local slots only;
- the project scope and dates necessary to assess the beneficiary's own records;
- redacted statements or a verifier-approved summary, only if permitted;
- project evidence inventory with source/custodian and authorization status;
- a chronology of receipt, review, escalation, and handoff events;
- the independent verifier's aggregate signed receipt and salted evidence commitment after issuance.

Do not place personal data, original reference messages, identity files, access tokens, or unsanitized customer records in GitHub, public issue trackers, the public branch, on-chain transactions, or this ChatGPT conversation.

### Append-only handling

Record events as new entries; never overwrite a prior review outcome. Each entry should include a case-local event number, UTC time, actor role, event type, prior event digest, and current event digest. A local hash chain detects accidental or later alteration only if its head is preserved independently; it is not an external timestamp and does not prove completeness. Obtain an independent timestamp only after a separately authorized service has actually returned a verifiable token.

## 7. Case register template (no identifying information)

Copy this empty template into an access-controlled working record only after the verifier and storage location have been approved. Never fill the public copy with real statements or identities.

| Slot | Invite status | Direct verifier submission | Relationship class | Coordinator completeness | Verifier identity/distinctness result |
|---|---|---|---|---|---|
| REF-01 | not-started | not-received | unknown | not-reviewed | pending |
| REF-02 | not-started | not-received | unknown | not-reviewed | pending |
| REF-03 | not-started | not-received | unknown | not-reviewed | pending |

Case-level status: `NOT_STARTED_NO_VERIFIER_APPOINTED`  
Verifier appointment record: `not supplied`  
Consent policy accepted: `not supplied`  
Confidential intake channel approved: `not supplied`  
Evidence retention schedule approved: `not supplied`  
Evidence commitment: `not created`  
Independent receipt: `not issued`

Do not replace a `pending` or `not-received` value with a pass. Do not infer that three invitations equal three attestations.

## 8. Coordinator handoff report

Once all three private submissions exist and the preliminary review is complete, hand the verifier only:

1. the case purpose, scope, and project period;
2. the three case-local slot status results;
3. a neutral completeness matrix and a description of any discrepancy;
4. authorized, redacted project evidence or references to evidence the verifier can inspect;
5. the coordinator's conflict disclosure and preliminary limitations;
6. an explicit request that the verifier independently resolve identities, confirm distinctness, validate each relationship/consent, inspect source evidence, and decide whether three attestations pass.

Do not include names, contact details, identity documents, per-person identity hashes, or unredacted originals in the handoff.

## 9. Issuance and review gates

The independent verifier may issue the aggregate receipt only after all three people have individually passed the verifier's required checks. If only one or two pass, no three-person receipt is issued. If a statement is withdrawn, unverifiable, duplicated, conflicted, or outside the declared relationship class, the result remains incomplete or is re-opened; it is not silently counted.

On receipt, the coordinator checks that the delivered public object matches the agreed schema and that the number, purpose, verifier ID, validity interval, and commitment are internally consistent. The external technical reviewer checks signature verification, key purpose/trust evidence, schema, current status, challenge/response binding, nonce replay controls, and minimization. Neither the coordinator nor the technical reviewer substitutes for the verifier's underlying human checks.

Only after independent verifier issuance and technical review may the receipt be offered to a recipient. Before using it in a government or institutional procurement, obtain written confirmation that confidential independent validation is acceptable where the solicitation asks for named, contactable references. Otherwise comply with the solicitation's stated requirements or do not claim compliance.

## 10. Present execution status and next actions

| Action | Status |
|---|---|
| Beneficiary-side coordinator role defined | procedure ready |
| Three-person case slots prepared | empty only |
| Neutral invitation wording prepared | ready; do not send before verifier is appointed |
| Verifier appointment and independence determination | **blocked — no accepted verifier** |
| Confidential intake channel and retention terms | **blocked — verifier not selected** |
| Attestor consent/submissions | **not started** |
| Coordinator preliminary consistency checks | **not started — no submissions** |
| Private evidence vault and custody | **not started — no approved custodian** |
| Independent aggregate receipt | **not issued** |

The immediate next operational dependency is an independent verifier who agrees to the privacy and no-cost constraints. Until then, preserve this procedure and empty case register only. Do not ask the three people to send identity materials to AuthiChain or ChatGPT.


## 11. Related artifacts

- [Blank, non-identifying case register](./reference-case-register-template-v1.json) — three empty workflow slots; contains no human submissions.
- [Independent verifier candidate screen](./reference-verifier-candidate-screen-20261210.md) — public-option research; no candidate appointed.
- [Privacy-preserving receipt and disclosure contract](./privacy-preserving-reference-receipts-v1.md) — signed aggregate receipt, confidential verifier path, and system boundaries.
