# Independent delivery-attestation profile v1

## Purpose and boundary

This profile defines a recipient-bound, independently signed receipt for one
completed delivery under the $75 / 25-record buyer-review offer. It is evidence
of a past delivery and recipient acceptance, not a payment authorization,
future delivery guarantee, production-release approval, or substitute for
owner authorization.

The verifier is implemented in
`agentz/integrations/delivery_attestation.py`. It is deliberately not wired
into `buyer_response.delivery_ready()`; that function remains fail-closed.
A successful synthetic fixture test proves verifier behavior only. It is not
an external delivery, buyer, signer, or custody contribution.

## Four evidence layers

1. **Authority:** the recipient's identity and authority to accept the scoped
   deliverable are established through an independently sourced channel and
   recorded separately. A signature does not create recipient authority.
2. **Executor statement:** AgentZ records the exact offer/version, delivery ID,
   scope digest, artifact digest, delivery time, recipient ID, and acceptance
   evidence digest. AgentZ's statement is not independent proof.
3. **External effect:** the exact report bytes are delivered to the intended
   recipient and the recipient produces a distinct acceptance artifact.
4. **Independent custody/appraisal:** an evaluator outside AuthiChain signs
   the complete receipt with an Ed25519 key whose public-key pin was obtained
   out-of-band. The evaluator checks the artifact and acceptance evidence
   itself before signing. AuthiChain verifies, but does not issue, this receipt.

## Signed envelope

The envelope has exactly two keys: `attestation` and `signature`.
The signature object has exactly `key_id` and `value`. The Ed25519 signature
covers UTF-8 canonical JSON of the complete attestation object, with sorted
keys, compact separators, Unicode preserved, and no floating-point values.

Required attestation fields:

- `version`: `"1"`
- `attestation_id`, `delivery_id`
- `offer_id`: `agentz-buyer-review-25-records-75-usd`
- `offer_version`: `"1"`
- `recipient_id`
- `scope_sha256`: SHA-256 of the agreed fixed scope
- `artifact_sha256`: SHA-256 of the exact delivered report bytes
- `delivered_at`, `accepted_at`: timezone-aware ISO-8601 timestamps
- `acceptance_evidence_sha256`: SHA-256 of the recipient's acceptance artifact
- `signer_id`: independent HTTPS organization identifier
- `expires_at`

The verifier requires the caller to supply the exact artifact bytes, exact
acceptance evidence bytes, expected delivery ID, expected recipient ID, and
an out-of-band trust-pin map. The pin map binds signer ID to key ID and raw
32-byte Ed25519 public key. A key embedded only in the submitted envelope is
never trusted. AuthiChain's own domain is explicitly rejected as an independent
signer. Unknown keys, mismatched digests, wrong recipients/delivery IDs,
invalid signatures, malformed timestamps, future acceptance, and expired
receipts all fail closed.

## Reproduction

Run:

```bash
python -m pytest -q agentz/tests/test_delivery_attestation.py
```

The test fixture uses a deterministic test-only Ed25519 private key and
synthetic report/acceptance bytes. It covers valid verification, report
tampering, acceptance tampering, unknown trust pins, wrong delivery/recipient,
AuthiChain self-attestation rejection, signature-bound claim modification,
expiry, and invalid event ordering. The fixture key is not a production key
and must never be installed as a trust pin.

## Independent evidence still required

The profile is not operationally proven until a real independent evaluator:

- explicitly consents to the evaluator role and exact scope;
- supplies its public-key fingerprint through a separately authenticated,
  out-of-band channel;
- independently obtains and hashes the exact delivered artifact and recipient
  acceptance evidence;
- signs a receipt binding the delivery, recipient, offer version, scope, and
  both evidence digests; and
- makes the receipt and reproduction materials available for independent
  verification.

The trust-pin change itself requires separate review. No key enrollment,
external delivery, outreach, checkout, payment, deployment, or service mutation
is performed by this implementation.

## Release gate

A valid receipt for one completed sample delivery is necessary evidence for
evaluating the offer's delivery process, but it does not automatically enable
the paid offer. Before any production activation, independently review the
actual receipt, recipient authority, sample scope, verifier tests, trust-pin
custody, revocation/replacement procedure, replay/idempotency handling,
retention/privacy, and all runtime/release approvals. Keep
`delivery_ready() == False`, `can_accept_payment == False`, and the
two-business-day promise disabled until that separate approval decision.
