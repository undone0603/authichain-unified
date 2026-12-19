# Privacy-preserving human reference validation receipts v1

**Status:** prototype contract on a feature branch. Not deployed. No real identities, attestations, evidence packets, or verifier keys have been collected or processed.

## Product promise

AuthiChain can present a recipient with a cryptographically signed, aggregate receipt stating that **three distinct human reference attestations were validated by a separately trusted independent verifier**, while keeping the attestators' names and contact details out of the public receipt.

The public receipt is not a public list of names, hashed email addresses, or pseudonymous per-person identifiers. It contains one aggregate count, a relationship-basis classification, the verifier's identifier and key ID, a salted commitment to the confidential evidence packet, issue/expiry times, and explicit limitations.

The product must never turn "anonymous" into "unverified." The confidential verifier must resolve identities privately, confirm distinct people, check consent and first-hand knowledge, and attest to the result. AuthiChain verifies the verifier's signature and current trust/status; it does not impersonate the verifier.

## Trust roles

| Role | Responsibility | Data it may see |
|---|---|---|
| Attestor | Voluntarily confirms their relationship and first-hand knowledge | Their own submission and consent choices |
| Independent verifier | Resolves identities, confirms distinctness, reviews relationship and supporting evidence, records consent | Identifying information and confidential source evidence, only as needed |
| AuthiChain | Verifies the verifier's signature, purpose-scoped key trust, receipt expiry and live status | Aggregate receipt, verifier metadata and salted evidence commitment |
| Recipient | Checks the aggregate receipt and requests a scoped confidential response when needed | Minimum claims requested for its stated purpose |

The independent verifier must be organizationally and operationally separate from the beneficiary of the references and from the AuthiChain operator for the relevant engagement. A key is not independent merely because it is different from the AuthiChain key. The trust registry must record an independently reviewed conflict-of-interest determination and authorize the key specifically for human-reference validation.

## Public receipt contract

The machine-readable contract is `schemas/reference-validation-receipt-v1.schema.json`; the pure TypeScript implementation is `packages/verifier/src/reference-receipt.ts`.

The public object discloses only:

- Exactly three validations, with three distinct natural persons confirmed and their attestations submitted independently. The investigator's final findings affidavit is separately sworn before an impartial notary, with the notarial act included in the confidential evidence packet.
- A high-level relationship basis: `client`, `professional`, `observer`, or `mixed`.
- A fixed list of verifier checks: identity resolved, person distinctness, separate independent submissions/non-coordination, investigator findings affidavit notarized, first-hand knowledge, relationship basis, consent, and supporting material reviewed.
- The independently trusted verifier ID and signing key ID.
- A SHA-256 commitment to the private evidence packet, salted with 32 secret random bytes retained by the verifier.
- Receipt issue and expiry times, plus the explicit `issuer-signed-time-only` time assurance.

The schema rejects unknown fields. Public objects must not contain names, email addresses, phone numbers, employer names, government identifiers, identity-document images, source records, or stable per-person pseudonyms. Do not publish hashes of names, email addresses, phone numbers, or other low-entropy identifiers; they can be guessed and correlated. Do not put any identity or evidence packet on a public blockchain.

The `client` basis may be used only when the verifier independently confirms that all three people were actual clients for the stated work. A collaborator, colleague, observer, friend, or personal reference is not silently converted into a client reference. Use `mixed` or a more accurate basis when the three relationships differ.

## Confidential verifier path

The confidential protocol is specified in `packages/verifier/src/reference-disclosure.ts`.

1. The recipient authenticates to the verifier through a confidential channel and identifies a stable recipient identity plus a declared purpose.
2. The recipient sends a short-lived challenge bound to the receipt ID, recipient ID, a cryptographically random 256-bit one-use nonce, and an allow-listed set of requested claims.
3. The verifier checks its private evidence packet and current receipt lifecycle, then returns a short-lived Ed25519-signed response bound to that exact recipient, receipt, and nonce.
4. The response includes only the requested aggregate disclosures, such as current receipt status, verifier independence, validated count, relationship basis, validation method, and evidence-commitment match.
5. The verifier atomically consumes the nonce. Reuse, missing authentication, stale status, or a mismatch fails closed.

The aggregate disclosure protocol cannot disclose attestor identity. A separate identity-level disclosure process is possible only when each affected person gives specific, informed consent to the named recipient and purpose, or when disclosure is legally compelled. One attestor's consent does not authorize disclosure for the other two. The verifier should prefer a claim-level confirmation over identity release.

The public receipt contains a verifier ID, not a bearer link or access token. The verifier locator is resolved from a trusted verifier registry. Never place access tokens in receipt URLs, query strings, public logs, analytics, referrers, or blockchain transactions.

## What the receipt proves—and does not prove

A successful local receipt verification establishes that:

- the exact public receipt bytes were signed by a key in the caller's trusted verifier-key set;
- that key is trusted and independently reviewed for the human-reference-validation purpose;
- the schema asserts three distinct-person validations and the required verifier checks;
- the receipt is within its validity period; and
- the caller's authoritative lifecycle input says the receipt is active.

It does **not** prove that the underlying statements are true, that a project was successful, that a customer was satisfied, that a contract was paid, or that a supplier meets a solicitation's eligibility requirements. It is a signed statement that a defined verification process was performed. The verifier's source evidence and methodology remain confidential and may be challenged through the scoped verifier path.

The v1 receipt's time is **issuer-signed only**. It is not an independent timestamp. Add an RFC 3161 timestamp token or another independently verifiable time proof only in a versioned extension after an actual timestamp has been obtained; never imply that a hash or the receipt's own `issued_at` independently timestamps an event.

## Procurement use

This feature is a privacy-preserving evidence option, not a procurement waiver. A solicitation may require each reference's name, organization, title, email, telephone number, or permission for direct contact. The receipt does not satisfy such a requirement automatically. Before relying on it in a bid, request written confirmation from the contracting authority that an independent verifier's confidential confirmation is an acceptable substitute. If the authority declines, the bidder must either meet the stated reference requirement with each person's specific consent or not claim compliance.

For the active University of Michigan telemetry/log-management opportunity, do not treat an anonymous receipt as equivalent to requested client references without written procurement approval. Keep the solicitation's own reference instructions authoritative.

## Privacy and security requirements

- Collect only the identity evidence the independent verifier needs for identity resolution and distinctness. Prefer a documented verification outcome over retaining full identity-document images.
- Keep identity records and source evidence in the verifier's access-controlled, encrypted store—not in AuthiChain's public receipt, public event ledger, ordinary application logs, GitHub, or a public chain.
- Use a fresh, cryptographically random 32-byte salt for each private evidence commitment. Retain it with the confidential packet; never publish it. The commitment helper computes `SHA-256(salt || canonical-json(packet))`.
- Use verifier-specific Ed25519 keys and a fixed `kid`; do not accept a token-provided key URL or algorithm. Trust and purpose must be resolved from a separately maintained verifier registry.
- The confidential request must be authenticated, recipient-bound, purpose-bound, rate-limited, and protected by an atomic one-use nonce store. The library verifies signed challenge binding but does not implement recipient authentication or nonce persistence.
- Check live issuer trust and receipt lifecycle every time a receipt is acted upon. If either source is unavailable, return indeterminate; never treat missing status as active.
- Give each attestor a private explanation of what is checked, who may see the result, retention/deletion policy, revocation limits, and what happens if a recipient asks for more disclosure.

## Implementation boundary in this branch

Implemented as a source-only first slice:

- Strict public receipt schema and TypeScript validation.
- External-verifier Ed25519 signing and verification helpers.
- Purpose-scoped independent-verifier trust input.
- Mandatory current lifecycle input with fail-closed handling.
- Salted private evidence commitment helper.
- Recipient-bound, short-lived confidential challenge/response contract with exact requested-claim allow-list and identity disclosure prohibited.
- Adversarial unit tests for signature tampering, verifier conflict, missing/revoked status, schema over-disclosure, challenge mismatch, replay-binding and expiry conditions.

Not implemented here:

- A production independent-verifier registry or conflict-review workflow.
- A live authenticated verifier endpoint, recipient authentication provider, encrypted evidence vault, consent workflow, or atomic one-use nonce store.
- Production migrations, deployment, keys, public receipt issuance, actual human identity checks, or external timestamping.
- Procurement acceptance by any contracting authority.

The new verification functions deliberately accept trusted verifier metadata and current receipt status as inputs. They do not invent a production trust record or silently create a new database migration. Production integration must first establish the independent verifier, data controller/processor roles, retention and consent rules, key custody, status store, and review of the existing migration baseline.

## Immediate three-attestor intake sequence

1. Identify an independent verifier before collecting identity documents or source evidence. The three people should submit directly to that verifier using separate private invitations; AuthiChain and the beneficiary should not receive their identity packets.
2. Each person separately confirms the project, their own relationship category, first-hand knowledge, scope/time period, voluntary consent, and whether their identity may ever be disclosed to a named recipient.
3. The verifier independently checks identity and distinctness, validates the relationship category for each person, reviews proportionate supporting evidence, and records a separate consent decision for each person.
4. Only after all three pass every required check should the verifier issue a receipt. If fewer than three pass, no "three validated" receipt is issued.
5. Provide the recipient the aggregate receipt. Use the confidential verifier path for scoped follow-up. Do not publish names or person-level identifiers.

No real attestation has been evaluated and no independent verifier has been appointed as part of this source-only implementation. Synthetic fixtures are tests, not human evidence.

## Standards alignment

This design follows the data-minimization and issuer/holder/verifier separation principles in the [W3C Verifiable Credentials Data Model v2.0](https://www.w3.org/TR/vc-data-model/) (W3C Recommendation, 15 May 2025). The v1 object is an AuthiChain-specific signed receipt, **not** a claim of complete W3C VC Data Model, selective-disclosure cryptosuite, OpenID4VP, or wallet interoperability conformance.
