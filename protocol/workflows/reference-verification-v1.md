# AuthiChain Independent Reference Verification Workflow v1

**Package:** `authichain-verify` 0.2.0 release candidate  
**Mode:** offline / verifier-controlled / no AuthiChain-hosted identity intake  
**License:** Apache-2.0 for the `protocol/` runtime  
**Status:** implementation and release candidate on a feature branch; no real verifier appointment, participant intake, notarial act, or receipt has occurred in the live case.

## 1. Trust roles

| Role | Authority | Must not do |
|---|---|---|
| Three adult attestors | Voluntarily provide their own account and consent directly to the investigator | Coordinate a shared statement, provide another person's identity data, or be pressured to give a favorable result |
| Independent professional investigator | Performs identity resolution, distinctness comparison, separate interviews, non-coordination assessment, relationship classification, evidence review, conflict assessment, and final findings | Delegate the substantive decision to AuthiChain, accept a fee/reward tied to a favorable outcome, or send participant identities/source statements to AuthiChain |
| Separate impartial notary | Confirms the investigator signer's identity and observes the oath/affirmation for the investigator's findings affidavit using a proper jurat | Act as investigator, validate the three reference statements, notarize their own record/signature, or proceed with a disqualifying conflict |
| AuthiChain operator / coordinator | Coordinates only after the verifier is appointed; distributes the aggregate receipt and verifies protocol mechanics using recipient-trusted inputs | Collect identity documents, adjudicate the references, set the verifier's own trust status, or issue the independent receipt |
| Recipient / independent trust authority | Authenticates the investigator's public key out-of-band, independently reviews conflicts and purpose, and verifies receipt/status | Trust a key or independence assertion merely because the receipt or issuer says so |

## 2. Case state machine and hard gates

| State | Entry condition | Permitted next state |
|---|---|---|
| `DRAFT_NO_VERIFIER` | Case definition only; no identity intake | `VERIFIER_ACCEPTED` after signed scope acceptance |
| `VERIFIER_ACCEPTED` | Candidate has signed the complete $0 scope and conflict disclosure | `INDEPENDENCE_SCREENED` after credentials, public identity, authority, conflicts and key control are checked |
| `INDEPENDENCE_SCREENED` | Separate reviewer accepts the independence determination and purpose-specific key record | `NOTARY_ACCEPTED` after separate notary and $0 jurat terms are checked |
| `NOTARY_ACCEPTED` | Investigator and notary are different people; commission and conflict check are documented | `INTAKE_OPEN` after secure channel, retention/deletion, consent and incident terms are accepted |
| `INTAKE_OPEN` | Verifier creates three separate one-person invitations | `SUBMISSIONS_COMPLETE` only when all three submit voluntarily |
| `SUBMISSIONS_COMPLETE` | Confidential verifier has three submissions and identity/consent records | `REVIEW_COMPLETE` only after all three pass identity, distinctness, separate submission, relationship, first-hand knowledge, source independence and evidence review |
| `REVIEW_COMPLETE` | Investigator has a complete evidence index and adverse/limitation record | `AFFIDAVIT_NOTARIZED` after the investigator signs and swears findings before the separate notary |
| `AFFIDAVIT_NOTARIZED` | Original affidavit, completed jurat, commission check, and byte digest are retained by verifier | `RECEIPT_ISSUED` after receipt validation and signing with verifier key |
| `RECEIPT_ISSUED` | Signed aggregate receipt and initial signed status snapshot exist | `ACTIVE`, `REVOKED`, `EXPIRED`, or `CLOSED` |
| `ACTIVE` | Recipient supplies an independently curated trust-key registry and a fresh signed status snapshot | Remains active until revoked, expired, superseded, or unknown |
| `REVOKED` / `EXPIRED` / `CLOSED` | Verifier signs status change or receipt validity ends | No transition back to active without a new receipt and a complete fresh review |

**Stop conditions:** any decline, missing consent, unresolved identity collision, evidence dependency, undisclosed conflict, insufficient first-hand knowledge, unsupported relationship basis, missing notarial record, failed signature, unavailable key trust, or stale/unknown status prevents a favorable three-of-three result. Do not quietly count two as three.

## 3. Investigator's actual work

The investigator does not just count three documents or three identity checks. They must perform and preserve separate findings for:

1. Identity resolved and identity evidence sufficient for this purpose.
2. Three distinct natural persons after private cross-person comparison.
3. Separate independent submissions and interviews.
4. Cross-attestor contact, common drafting, shared coaching, coercion, common incentives, organizational dependency, and shared source evidence assessed.
5. First-hand observations, scope, period, role, limits, and hearsay distinguished for each person.
6. Accurate relationship basis (actual client, professional collaborator, or observer); never convert an observer or collaborator into a client.
7. Separate informed consent, including retention/deletion, aggregate receipt, recipient/purpose, and legal/security exceptions.
8. Supporting evidence reviewed only where the participant has authority to provide it and the investigator has authority to inspect it.
9. Conflicts, inconsistencies, adverse facts, gaps, withdrawals, and limits recorded, not silently normalized.

Three distinct identities do not establish three independent sources. The investigator must assess whether the substance of each account is independent of the other two and of the evidence sources they rely upon.

## 4. Investigator + notary handoff

The investigator prepares a findings affidavit that:
- identifies the investigator and the case, not the participants;
- describes only checks actually performed;
- states the basis and limitations of the findings;
- acknowledges adverse evidence and unresolved uncertainty;
- makes no claim that a notary has certified the truth of the underlying statements.

A separate impartial notary performs the jurat after verifying the investigator signer's identity and execution under the applicable law. The notary's record proves execution/oath formalities only. The investigator and notary must not be the same person; conflicts and commission status must be independently checked for the act date.

Store the exact signed/notarized bytes and the official commission/certificate-check evidence inside the verifier's confidential dossier. The software's notarial manifest stores only the jurisdiction, jurat type, act date and SHA-256 digest. Hash agreement means only that the bytes match the manifest.

## 5. Offline runtime module map

| File | Function |
|---|---|
| `bin/authichain-reference.mjs` | CLI for keygen, affidavit manifest, encrypted dossier seal/open, receipt issue, status active/revoked and offline verify |
| `reference-validation.mjs` | Strict decision validation, aggregate receipt construction, Ed25519 JWS, caller-curated key trust, signed status snapshot, salted evidence commitment |
| `reference-validation.d.ts` | TypeScript API declarations |
| `notarial-evidence.mjs` | Exact-byte digest and notarial-manifest validation |
| `schemas/investigator-reference-decision-v1.schema.json` | Non-identifying investigator checklist contract |
| `schemas/reference-validation-receipt-v1.schema.json` | Public aggregate receipt contract |
| `schemas/notarial-evidence-manifest-v1.schema.json` | Public, non-identifying affidavit integrity manifest |
| `schemas/reference-trusted-keys-v1.schema.json` | Recipient-curated trust registry contract |
| `schemas/reference-receipt-status-v1.schema.json` | Short-lived signed status snapshot contract |

The runtime requires Node.js 18+ and uses built-in Node cryptography. No AuthiChain account, server, database, paid API, hosted vault or network call is required.

## 6. Suggested private workspace layout

The investigator—not AuthiChain—controls this workspace. It should reside on encrypted storage with access control and documented backups/retention. Never commit this directory.

```text
private-case/
  investigator-decision.json              # aggregate-only; no participant identifiers
  confidential-case-dossier.zip           # original identity/consent/interviews/source material
  confidential-case-dossier.acv           # AES-256-GCM sealed packet
  investigator-findings-affidavit.pdf     # signed and notarized original
  notarial-manifest.json                  # non-identifying exact-byte manifest
  verifier-ed25519.pem                    # encrypted Ed25519 private key; never share
  verifier-key-candidate.json             # public key; UNTRUSTED until external review
  receipt.jws                             # aggregate-only public receipt
  status.jws                              # signed status snapshot (<= 24 hours)
```

The package's `.gitignore` excludes common local key, encrypted evidence, and workspace artifacts. The operator must still verify the destination path and backup policy before running a command.

## 7. CLI lifecycle

1. `keygen`: create an encrypted Ed25519 private key and a public key **candidate**. The candidate record is marked `untrusted`, `independent:false`, and has no allowed purposes.
2. External trust reviewer: confirm investigator legal identity, authority, key control, purpose, independence and conflict declaration by a channel not controlled by the candidate. Add the key to the recipient's private trust registry only after that review. The verifier must not curate its own independence flag.
3. `vault seal`: encrypt a ZIP (or other dossier archive) with AES-256-GCM using scrypt-derived key material. Never place plaintext documents in AuthiChain's source tree or ordinary logs.
4. `manifest`: hash the exact final notarized affidavit bytes.
5. Investigator writes `investigator-decision.json` from the completed work. The JSON contains only aggregate check outcomes and relationship categories; all seven per-person result fields must be true for each of exactly three entries.
6. `issue`: authenticate the encrypted packet, verify the affidavit's exact-byte manifest and act date, validate the complete decision gates, hash the encrypted packet + manifest with a fresh 32-byte secret salt, and sign the aggregate receipt and initial status snapshot with the investigator's own private key.
7. Recipient: use a registry it independently curated, plus the signed status snapshot, with `verify`. Verification fails closed for untrusted keys, wrong purpose, key fingerprint mismatch, invalid signature, expired receipt, stale status, revoked status or mismatched issuer/receipt binding.
8. `status`: issue a new signed active/revoked/unknown status snapshot. A stale snapshot becomes indeterminate. This is a manual signed snapshot, not an online status endpoint.

## 8. What the software does not automate

- It does not inspect identities, compare faces/documents, interview people, adjudicate relationships, or decide whether evidence supports a claim.
- It does not verify the notary commission or legal sufficiency of the jurat. The investigator/recipient must inspect the official instrument and commission evidence.
- It does not independently authenticate the trust registry. The registry is a caller-supplied, externally curated input; a self-supplied registry is not proof of independence.
- It does not host encrypted records or provide remote intake, secure messaging, automatic revocation, real-time status, qualified timestamping, multi-tenant access control, secure deletion, backup orchestration, or incident response.
- It does not establish procurement eligibility, customer satisfaction, service performance, payment, or truth of every statement.

## 9. Privacy and release contract

- No names, emails, phone numbers, government identifiers, source text, identity images, or per-person pseudonyms are permitted in the decision or public receipt.
- The confidential dossier, salt, private key, original affidavit and per-person mapping remain with the independent investigator.
- Only the aggregate receipt and signed status snapshot are transferred to a recipient.
- The open protocol utility is Apache-2.0 and may be used commercially; the separate AuthiChain platform integration remains proprietary.
- npm publication is a manual owner-run release step. CI must pass first. The 0.2.0 version bump and package files are release-candidate metadata on this branch, not evidence of publication.

