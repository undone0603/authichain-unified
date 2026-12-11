# Investigator + notary + no-charge verification software profile v1

**Purpose:** combine substantive independent investigation with an independently performed notarial act and a local, privacy-preserving software evidence package.  
**Status:** design profile on an unmerged feature branch. It is not a deployed service, legal opinion, completed verification, verifier appointment, or notarized evidence.  
**Cost policy:** $0 to AuthiChain and the three reference participants. No paid hosting, credits, paid vendor plan, travel, subscription, reimbursement, or purchase is assumed.

## 1. The combined model — three separate authorities

### A. Independent professional investigator (substantive verifier)

The investigator is the only party that decides whether the reference process and evidence support the aggregate result. The investigator must:
- be independent of AuthiChain, the beneficiary, and all three reference subjects;
- disclose ownership, employment, family, material financial, referral, and other conflicts;
- receive three separate submissions directly;
- resolve identity and independently compare the identities to establish three distinct natural persons;
- interview each separately about first-hand observations, role, period, limitations, and source basis;
- examine whether the accounts are independently formed, including shared drafting, coaching, coercion, common incentives, organizational dependence, or common source material;
- classify the actual relationship accurately (client, collaborator, observer, or other);
- review only authorized supporting evidence; record adverse findings and uncertainty;
- keep all identities, original submissions, interview notes, evidence, consents, and identity-to-slot mapping confidential; and
- issue the aggregate receipt only if every required check is supported.

Three separate identity records do not automatically mean three independent sources. Independence of the attestations is a substantive finding that must consider the relationship between participants and the sources on which they rely.

### B. Separate impartial notary (execution / oath witness)

The notary is not the investigator and does not make the reference findings. In the selected Michigan profile, the investigator signs a final findings affidavit and takes an oath or affirmation before a separate, impartial Michigan notary using a **jurat**. Prefer a notary from an organization separate from the investigator's firm and AuthiChain; screen the notary's own conflicts and disclose any professional/referral relationship. The notary determines the signer's identity under the applicable statutory method, observes the required execution, and completes the official notarial certificate.

The jurat binds the investigator to the declared findings under oath. It adds attribution and an accountable execution event. It does not prove that the investigator's methods were adequate, that participants were distinct, or that the underlying reference statements are true. The independent verifier remains responsible for those conclusions.

**Separation rule:** the investigator and notary must be different people. Michigan law prohibits a notary from performing a notarial act on a record executed by the notary, notarizing their own signature, or taking their own affidavit. The notary must also refuse a transaction when a statutory conflict of interest exists. See MCL 55.291: https://legislature.mi.gov/Laws/MCL?objectName=MCL-55-291.

A notary should not choose the notarial act for the signer. The investigator should arrange the appropriate jurat wording and document form with the relevant legal/professional guidance before appearance. Do not turn a simple acknowledgment into an oath or claim that it is a jurat.

### C. No-charge software evidence kit

The reusable software supplied to outside investigators is the small offline notarial-integrity component in the Apache-2.0 `protocol/` directory. It is a neutral tool, not the verifier. The outside investigator can use it to:
- hash the exact final notarized findings affidavit;
- create a minimal notarial evidence manifest with jurisdiction, jurat act type, date, and SHA-256 digest;
- validate the manifest shape; and
- check later copies against the manifest to detect byte changes.

It requires Node 18+ and no paid hosting, SaaS account, or additional package dependency. The source-branch module is `protocol/notarial-evidence.mjs`; its TypeScript declarations are `protocol/notarial-evidence.d.ts`, tests are `protocol/notarial-evidence.test.mjs`, and schema is `protocol/schemas/notarial-evidence-manifest-v1.schema.json`. It is exported as `authichain-verify/notarial-evidence` in the branch's protocol package, but is not yet part of the published npm version 0.1.1. Until a package release is approved and published, the source must be used from a checkout of `protocol/`.

The utility proves **exact-byte integrity only**. It does not verify the notary's commission, appearance, oath, impartiality, or the truth of the investigator's findings. It does not collect participant data, create notarial certificates, issue the aggregate receipt, or decide whether evidence passes.

Separate proprietary AuthiChain platform integration under `packages/verifier/` handles the aggregate receipt schema, salted evidence commitment, Ed25519 signing/verification, purpose-scoped trust and lifecycle checks, and recipient-bound disclosure contract. That platform integration is not part of the free Apache-2.0 utility and is not supplied to outside investigators under this profile. The independent investigator must keep their private evidence and signing key under their own control; the utility does not sign in the investigator's name.

The software must never manufacture notarial certificates, validate a notary's commission by assertion, claim that a hash proves the notarial act, or create favorable findings from synthetic test fixtures.

## 2. Evidence sequence

1. **Accept and screen the investigator.** The investigator signs the complete acceptance form, discloses conflicts, confirms the $0 scope, and agrees to the confidential intake, findings, affidavit, and receipt requirements. No reference invitation before this gate.
2. **Approve the notary.** Select a separate commissioned notary who has no disqualifying interest. Verify the commission on the official state register for the relevant date and confirm the notary's willingness to perform a jurat for $0. Keep identity and commission evidence in the verifier's confidential record.
3. **Receive three separate submissions.** Each participant submits directly to the investigator, in a one-person channel. AuthiChain receives no names, contact details, documents, statements, or per-person hashes.
4. **Perform the substantive verification.** The investigator resolves and compares identities, interviews separately, assesses first-hand knowledge and relationships, checks non-coordination and evidence independence, and records both favorable and adverse facts.
5. **Prepare the investigator findings affidavit.** The affidavit should identify the investigator and the case, state the checks actually performed and their limitations, and declare that the findings are true to the investigator's knowledge. It should not include participant names, identity numbers, private statements, or per-person identifiers. The investigator signs and swears/affirms before the separate notary.
6. **Preserve the exact notarized instrument.** Retain the exact final bytes, including signature and notarial certificate, in the investigator's confidential vault. Confirm the notarial certificate is complete and the commission/act details are genuine through appropriate official sources. The software hashes the exact instrument; a hash alone does not authenticate the notary.
7. **Create the notarial integrity manifest.** Use `schemas/notarial-evidence-manifest-v1.schema.json` and `packages/verifier/src/notarial-evidence.ts`. Keep the manifest and notarial instrument in the confidential evidence packet.
8. **Create the evidence commitment and receipt.** The investigator's private packet includes original attestations, identity-check outcomes, consents, interview/evidence log, findings affidavit, notarial certificate, manifest, and verifier-held salt. The independent investigator signs the aggregate receipt with their own key. The receipt check `investigator-findings-affidavit-notarized` can be included only after a valid jurat instrument and commission/act review exist.
9. **Verify and disclose.** AuthiChain/recipient validates the investigator's signature, separately authenticated verifier key and purpose authorization, receipt expiry, live status, and aggregate claims. A recipient never receives identity data by default.

## 3. Notarial integrity manifest

The companion manifest carries only:
- schema and version;
- jurisdiction (`US-MI`);
- act type (`jurat`);
- notarial act date; and
- SHA-256 digest of the exact final notarized instrument.

It deliberately contains no participant identity, investigator name, notary name, commission number, signature image, or sworn statement. Those belong only in the verifier's confidential evidence vault and, where legally required, the notary's own recordkeeping system.

The software's `verifyNotarialEvidenceInstrument` function establishes only that the supplied bytes match the manifest digest. It does not prove:
- the notary was commissioned or active on the act date;
- the signer appeared or was identified;
- an oath was actually administered;
- the document was not altered before notarization;
- the notary was impartial; or
- any statement in the affidavit is true.

Those facts require inspection of the original notarial instrument and independent credential/procedure review. The digest is tamper-evidence after capture, not a substitute for the notary's legal act.

## 4. Michigan legal and cost boundaries

Michigan MCL 55.285 authorizes acknowledgments, oaths/affirmations, and signature witnessing; it requires the notary to determine the signer's identity under the applicable standard and to require the signer to sign in the notary's presence for a jurat or signature-witness act. The statute sets a maximum fee of $10 for an individual transaction/notarial act; it does not require notaries to work for free. A separate travel fee may be agreed before the notary travels.

- MCL 55.285: https://www.legislature.mi.gov/Laws/MCL?objectName=mcl-55-285
- MCL 55.291 (prohibitions and conflicts): https://legislature.mi.gov/Laws/MCL?objectName=MCL-55-291
- Michigan Secretary of State notary manual: https://www.michigan.gov/sos/notary-services

For this project, a notary must explicitly agree to $0 and no travel expense before any act. If no notary will do so, this notarized profile is not available inside the current budget; do not imply otherwise. A normal notarial fee may be no more than the statutory cap, but it still violates the $0 project constraint unless separately authorized.

For a remote/online jurat, Michigan requires the use of an approved remote electronic notarization platform. The official approved-vendor list expressly says that questions about vendor cost must be directed to the vendors; inclusion on the approved list does not imply free service. See: https://www.michigan.gov/sos/-/media/Project/Websites/sos/Notary/List_of_Vendors.pdf.

## 5. Independence safeguards and no quid pro quo

The free software must be offered on identical public terms to any qualified investigator, notary, candidate, or recipient. Do not give a selected verifier exclusive software, free bespoke development, special hosting, marketing benefits, a referral payment, or other individualized benefit in exchange for accepting or issuing a receipt. A targeted free license, service, or support package can be an in-kind benefit and may compromise perceived independence.

Permitted neutrality model:
- the standalone protocol helper is available to all recipients on the same Apache-2.0 terms from `protocol/LICENSE`;
- offline/local execution with no AuthiChain account, subscription, hosted service, or upload of private case material;
- no fee, reward, or favorable-outcome condition;
- no preferential feature, access, or support for the selected verifier;
- explicit disclosure of any prior software, business, or personal relationship;
- software output accepted only after an independent operator validates it.

The platform integration under `packages/verifier/` remains proprietary according to `docs/project/LICENSE.md`; it is not the software being offered to external investigators. The root `package.json` previously declared `MIT`, which conflicted with the repository's two-part license. This feature branch changes the root metadata to `SEE LICENSE IN docs/project/LICENSE.md` so the package metadata points to the governing proprietary/platform and Apache-2.0/protocol terms. Do not imply that platform code is Apache-2.0 or that the protocol helper has already been published to npm.

## 6. What the product can claim

After all gates pass, the product may say:

> An independent investigator reviewed three separately submitted human reference attestations, applied the documented identity, distinctness, consent, first-hand-knowledge, relationship, source-independence, and evidence checks, and signed an aggregate result. The investigator's final findings affidavit was sworn before a separate commissioned notary. Public output omits participant identities; the confidential evidence packet is retained by the independent verifier under disclosed terms.

It must not say:
- "the notary verified the references";
- "the notary certified the truth of the evidence";
- "three identities are independent because three notary acts occurred";
- "the receipt guarantees truth, performance, payment, procurement eligibility, or endorsement"; or
- "independent" when the investigator has not passed the conflict and custody review.

## 7. Remaining acceptance gates

This software profile is usable only after:
1. one independent investigator accepts the complete scope in writing;
2. the investigator passes the conflict/credential review;
3. a separate impartial notary agrees to a $0 jurat and passes commission/conflict review;
4. participants separately consent and submit directly to the investigator;
5. the investigator completes substantive review and swears to their findings;
6. the exact notarized instrument and manifest are preserved and independently checked;
7. the investigator's signing key and live status method are authenticated.

As of this profile's creation, none of those external evidence gates has been completed. The feature is source-only and unmerged.
