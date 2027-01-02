# Independent Evaluator Kit v1 — delivery attestation

Status: **protocol draft only**. This document is an operational specification, not an invitation that has been sent, an evaluator appointment, a trust enrollment, or proof of delivery. No external party is represented as having consented.

## 1. Purpose and non-delegable boundaries

The kit enables one genuinely independent evaluator to appraise one completed, recipient-accepted delivery. It must not be used to manufacture buyer identity, recipient authority, consent, acceptance, payment, custody, or release authorization.

Keep four evidence layers separate:

1. **Authority** — independently sourced evidence that the named recipient is authorized to accept this exact scope for the buyer.
2. **Executor statement** — AgentZ's record of the agreed scope, artifact digest, delivery event, and acceptance-evidence digest. This is a claim, not proof.
3. **External effect** — the exact report bytes were delivered to the intended recipient, and the recipient produced a distinct acceptance artifact.
4. **Independent appraisal/custody** — an evaluator outside AuthiChain independently obtains or witnesses the exact evidence, checks it, and signs a receipt. AuthiChain cannot issue this receipt or self-appoint its signer.

A successful signature verification is not, by itself, proof that the signer was independent, that the recipient had authority, or that delivery occurred. Those facts require separate provenance.

## 2. Bounded evaluator assignment

The proposed first assignment is limited to **one** sample delivery under offer identifier `agentz-buyer-review-25-records-75-usd`, version `1`. The evaluator's scope must be agreed in writing before any evidence is shared.

The evaluator must be free to decline, must not be paid or controlled in a way that compromises independence, and must disclose conflicts. No personal or confidential buyer data should be included unless the buyer has authorized that disclosure and the evaluator has an appropriate handling agreement.

### Evaluator consent record (template; not sent)

- Evaluator legal/organization identity:
- Authorized representative and role:
- Independent contact channel and how it was authenticated:
- Exact assignment scope and exclusions:
- Evidence categories and data classification:
- Confidentiality/retention/deletion terms:
- Conflict-of-interest disclosure:
- Whether evaluator may retain a sealed evidence copy:
- Public-key fingerprint and key ID (provided only after consent):
- Consent statement, date/time, and attributable signature:
- Explicit right to decline or stop:

Consent is valid only when attributable to the evaluator's authorized representative and explicitly covers the stated scope. Silence, a public profile, an email delivery receipt, or an agent's assertion is not consent.

## 3. Evidence bundle manifest

Create a manifest for each proposed sample using opaque identifiers. Do not put secrets, credentials, unnecessary personal data, or raw private customer records in the manifest.

Required bundle entries:

| Evidence | Required content | Verification |
|---|---|---|
| Scope | Signed/otherwise attributable agreement, offer/version, record limit, exclusions, acceptance criteria | Compare exact scope bytes and SHA-256 |
| Authority | Evidence the recipient can accept for the buyer | Evaluator independently validates source and role |
| Executor record | Delivery ID, recipient ID, timestamps, artifact digest | Treat as AgentZ statement only |
| Delivered artifact | Exact report bytes | Independently hash bytes; compare digest |
| Delivery event | Recipient-bound transmission or handoff evidence | Validate origin, destination, and time |
| Acceptance | Distinct recipient acceptance artifact | Independently authenticate recipient and hash exact bytes |
| Attestation | Signed receipt over the above identifiers/digests | Verify signature against independently pinned key |
| Provenance | How each item was obtained, by whom, and when | Preserve attributable chain-of-custody notes |

The bundle manifest itself should be canonicalized, hashed, and retained with the evidence. A hash proves byte identity, not truth or authority.

Suggested directory layout:

```text
delivery-<opaque-id>/
  manifest.json
  scope/
    agreed-scope.bin
  authority/
    recipient-authority-evidence.bin
  executor/
    agentz-delivery-record.json
  artifact/
    delivered-report.bin
  external-effect/
    delivery-proof.bin
    recipient-acceptance.bin
  evaluator/
    appraisal-notes.txt
    signed-attestation.json
  provenance/
    acquisition-log.json
    trust-pin-record.json
```

This is a layout specification only; it does not assert that any such bundle currently exists.

## 4. Independent key authentication and enrollment

Do not accept a public key merely because it appears in an attestation envelope, PR, chat message, or a document controlled by AuthiChain.

1. Evaluator first consents to the exact assignment.
2. Evaluator generates and retains its Ed25519 private key in its own controlled environment. The private key is never sent to AuthiChain or AgentZ.
3. Evaluator communicates the public key, key ID, and fingerprint over a separately authenticated channel agreed during consent.
4. A second verification step confirms the fingerprint with the evaluator's authorized representative using a different channel or pre-established identity proof.
5. Record who performed each check, timestamps, channel, exact key bytes/fingerprint, key ID, signer identity, scope, and validity period.
6. An independent reviewer approves the trust-pin record before any verifier trusts it.
7. Store only the public key and provenance record in the trust-pin store. Protect changes with owner authorization and independent review.

The test-only fixture key in the verifier tests is never eligible for enrollment. Do not enroll a key until the actual evaluator and independent reviewer are identified and the checks above are completed.

## 5. Appraisal and signing procedure

The evaluator—not AuthiChain—must:

1. Confirm its consent and assignment are current and conflict disclosures are complete.
2. Independently verify recipient identity and authority to accept the scoped work.
3. Obtain the exact agreed scope, delivered report bytes, delivery evidence, and recipient acceptance evidence through the agreed channel.
4. Recompute SHA-256 for the scope, artifact, and acceptance evidence locally.
5. Compare the evidence against the offer/version, record limits, exclusions, delivery ID, and recipient ID.
6. Confirm the delivery preceded acceptance; timestamps are timezone-aware and supported by source evidence.
7. Check for substitution, missing pages/records, altered files, incomplete handoff, and contradictory evidence.
8. Record findings and limitations. If any required element is absent or unverifiable, decline to sign and report HOLD.
9. If all criteria pass, sign the complete canonical attestation using its own private key and provide the signed receipt plus reproduction materials.
10. Make the receipt available to the buyer/recipient and the authorized AuthiChain verifier without surrendering the private key.

The evaluator's signature is an attestation to the evaluator's appraisal, not a magical guarantee of every underlying fact. The appraisal notes must identify evidence sources and limitations.

## 6. Receipt and verification profile

Use the exact schema and canonicalization rules in [Independent delivery-attestation profile v1](independent-delivery-attestation-v1.md). The signed payload must bind signer identity and key ID as well as:

- attestation ID, delivery ID, offer ID/version;
- recipient ID and agreed-scope digest;
- delivered-artifact digest and acceptance-evidence digest;
- delivery, acceptance, and expiry timestamps.

The verifier must receive artifact, acceptance, and scope bytes plus expected delivery and recipient IDs. Trust pins must be supplied from the independently approved trust store, not from the envelope.

Before production use, the implementation must also reject:
- a signer/key ID mismatch or modified key identity;
- wrong recipient and wrong scope;
- malformed, naive, future, or inconsistent timestamps;
- revoked, expired, or superseded keys;
- duplicate/replayed attestation IDs and delivery IDs where policy requires uniqueness;
- canonicalization ambiguity and duplicate JSON object keys;
- invalid signatures and all digest mismatches.

Replay protection requires durable state outside the pure offline signature verifier. A successful offline verification alone must not mark a commercial delivery accepted or consume a receipt.

## 7. Revocation, replacement, and incident handling

Maintain an append-only, independently reviewed key-status history with: signer ID, key ID, fingerprint, effective-from, revoked-at, reason, authorizing owner, independent reviewer, and evidence reference.

- A compromised or withdrawn key is immediately marked revoked through the protected key-management process.
- Verification checks key status at the policy-defined appraisal time and preserves the status proof used.
- Replacement keys require the complete out-of-band authentication procedure; never silently overwrite a key.
- Revoke/replace actions require owner authorization and a separate reviewer; evaluator self-service cannot silently alter the relying party's trust store.
- If status cannot be established, verification returns HOLD.
- Preserve prior receipts and the historical trust-status evidence needed to reproduce the original decision. Do not retroactively claim a revoked key was always invalid; assess compromise timing and evidence.

## 8. Retention, privacy, and data minimization

Before any real sample, document the lawful basis/authorization, data owner, permitted purpose, evaluator access, retention period, deletion process, breach contact, and any cross-border handling. Prefer public or synthetic-free non-sensitive sample data only when it genuinely represents the agreed work. Do not upload buyer records to a third party without explicit authorization.

Retain exact bytes only as long as the agreed evidence and legal requirements require. If raw bytes cannot be retained, document the custodian, hash, access procedure, and limitations; a hash alone cannot reproduce the content.

## 9. Reproduction checklist

An independent reproducer should be able to:

- obtain the exact manifest and every referenced evidence object;
- verify each byte length and SHA-256 digest;
- validate source provenance and recipient authority separately;
- authenticate the evaluator key fingerprint from the recorded out-of-band evidence;
- verify key status/revocation at the relevant time;
- run the documented verifier command against exact bytes and explicit expected IDs;
- confirm negative tests for tampering, wrong recipient/scope, unknown/revoked keys, malformed/future/expired times, invalid signatures, and replay;
- reproduce the same decision and record software revision, environment, command, output, and timestamp.

Reproduction result must state exactly what was verified and what was not. Internal test output is not external acceptance.

## 10. Explicit HOLD and release gates

Keep all of the following false/disabled until separately approved:

- `delivery_ready() == False`
- payment acceptance disabled;
- delivery-time promise disabled;
- no production trust key enrolled;
- no automatic checkout, payment, or delivery activation;
- no deployment authorization implied by PR merge or CI.

A single accepted sample receipt is evidence for a separate commercial-readiness review; it does not automatically activate the offer. That review must consider actual buyer commitment, settled non-test payment matched to buyer/order, delivery, recipient acceptance, independent attestation, privacy/retention, replay and revocation controls, and owner approval.

Deployment readiness is a different decision against an exact reviewed commit, complete required CI, runtime provenance, security review, rollback plan, and explicit owner/release approvals.

## 11. Current execution record

At the time this draft was prepared:

- PR #2872 remains draft and unmerged.
- CI had passed on the then-current PR head; any new commit requires fresh CI.
- No evaluator has been contacted, consented, appointed, or enrolled.
- No production key has been configured.
- No real buyer delivery, recipient acceptance, or independent attestation exists.
- No outreach, checkout, payment, deployment, or service mutation has been performed.

**Next permissible milestone:** after technical review and CI, obtain explicit consent from a genuinely independent evaluator through an owner-approved channel. Do not fabricate a consent record or pre-populate evaluator identity/key fields.
