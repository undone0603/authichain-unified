# AuthiChain evidence provenance and shadow pilot

This package adds a source/claim/artifact/custody register and a strictly non-authoritative shadow comparison runner. It is an offline extension to the existing evidence-manifest and signed-attestation layers.

## Provenance register

The register keeps four collections distinct:

- **Artifacts:** physical originals, loose originals, digital captures, photographic copies, transcripts, publications, correspondence, or metadata-only records. Original/derivative status is explicit.
- **Sources:** attributable records with URI, type, capture state, limitations, and optional digest.
- **Claims:** atomic observations, source assertions, custody assertions, interpretations, and conclusions. Each links to sources/artifacts and has a review state.
- **Custody events:** append-only records linking artifacts to reported custodians, time precision, event type, supporting sources, and recorder. Unknown values remain null.

Validate:

```bash
python3 scripts/evidence_provenance/provenance_register.py validate --register evidence/provenance-register.json
```

Append one custody event:

```bash
python3 scripts/evidence_provenance/provenance_register.py append-event --register evidence/provenance-register.json --event evidence/new-custody-event.json
```

The append operation rejects duplicate event IDs and validates the entire candidate before atomic replacement. Git history is an audit trail, not tamper-proof storage.

## Shadow pilot

The shadow runner compares an existing baseline output with a separately produced shadow output. It is offline: it does not call AuthiChain endpoints, update a record, change a live verdict, or promote evidence.

Each input uses `authichain.shadow-pilot-input.v1`:

```json
{
  "schema": "authichain.shadow-pilot-input.v1",
  "run_id": "baseline-2026-001",
  "case_id": "CASE-001",
  "decision": "HOLD",
  "evidence_manifest_sha256": null,
  "provenance_register_sha256": null,
  "findings": ["primary source not acquired"]
}
```

Run:

```bash
python3 scripts/evidence_provenance/shadow_pilot.py \
  --baseline pilot/baseline.json \
  --shadow pilot/shadow.json \
  --output pilot/shadow-comparison.json
```

The report is always `SHADOW_ONLY`, includes field-level differences, hard-codes `live_decision_changed: false` and `promotion: PROHIBITED_BY_SHADOW_RUNNER`, and requires independent review. Differences are review signals; agreement is not independent acceptance.

## Trust and safety invariants

1. SHA-256 establishes byte identity of a captured file only; it does not establish authorship, custody, authority, truth, or physical identity.
2. Never hash a webpage transcript and label it as the physical original.
3. Originals and derivatives get separate artifact IDs and custody events.
4. Unknown times/custodians remain null. A custody claim is not a transfer receipt.
5. Conflicting claims remain separate; do not overwrite or average them.
6. Independent verification requires a named reviewer distinct from the asserting party. This structural check does not prove reviewer independence.
7. A valid register or matching shadow decision is not a trust decision or external acceptance.
8. AgentZ may gather and prepare evidence; it must not self-certify independent appraisal.
9. The runner does not invoke a live verifier, issue a production decision, or write to production.
10. Storage/API/DB integration remains deferred pending schema ownership, tenant isolation, access control, retention, and migration review.

## Tests

```bash
python3 -m unittest skills/authichain-dpp-evidence-audit/tests/test_provenance_register.py
python3 -m unittest skills/authichain-dpp-evidence-audit/tests/test_shadow_pilot.py
```


## Persistent agentic sales episode evaluator

The sales-episode evaluator records the complete prospect-to-fulfillment decision journey in a local SQLite journal. It is deliberately **shadow-only**: an autonomous decision right means the agent may choose a proposed action within the recorded policy, not that this evaluator can perform the action.

### Initialize an explicit authority policy

Start from `scripts/evidence_provenance/commercial-authority-policy.template.json`. Replace every `REPLACE-` field with an attributable owner authorization reference, identity, effective timestamps, approved offer ID, and scope reference. Set the approved price floor and ceiling. The template is not authorization until those fields are completed and approved. Live mode is rejected.

Rights are explicit per action:
- `autonomous`: agent may decide; evaluator records `SHADOW_PROPOSAL_ONLY`.
- `restricted`: decision is recorded as `HUMAN_AUTHORIZATION_REQUIRED`.
- `prohibited` or an unknown action: recorded as `DENIED_BY_POLICY`.

Expired or not-yet-effective owner authorization is rejected. A proposed price outside the approved envelope is downgraded to restricted. The evaluator enforces zero spend and prohibits new paid services.

### Record a persistent episode

```bash
python3 scripts/evidence_provenance/sales_episode.py create \\
  --db pilot/sales-episodes.sqlite \\
  --policy pilot/commercial-authority-policy.json \\
  --episode-id MCC-250-001 --prospect-ref prospect:MCC \\
  --offer-id authichain-mcp-a2a-250 --actor agentz
```

Record decisions at any of the nine stages: discover, select, qualify, position, communicate, negotiate, close, fulfill, learn.

```bash
python3 scripts/evidence_provenance/sales_episode.py decide \\
  --db pilot/sales-episodes.sqlite \\
  --policy pilot/commercial-authority-policy.json \\
  --episode-id MCC-250-001 --stage qualify --actor agentz \\
  --decision qualified --rationale "Evidence-backed fit" \\
  --evidence-ref evidence:lead-record-001 --action qualify_or_disqualify
```

Evaluate the complete episode or verify its hash chain:

```bash
python3 scripts/evidence_provenance/sales_episode.py evaluate \\
  --db pilot/sales-episodes.sqlite --episode-id MCC-250-001
python3 scripts/evidence_provenance/sales_episode.py verify \\
  --db pilot/sales-episodes.sqlite --episode-id MCC-250-001
```

The journal stores ordered events, decision rationales, evidence references, alternatives, authority disposition, policy hash, and event hash chaining. SQLite triggers reject event updates/deletes. Hash chaining detects alteration but is not external tamper-proof custody. Independent appraisal remains required. The evaluator does not send email/SMS, update CRM, schedule meetings, issue payment requests, accept contracts, mark payments settled, spend funds, or fulfill work. It has no production integration or promotion command.


Record an observed buyer reply, payment receipt, or fulfillment artifact as an evidence-linked observation (this records an observation; it does not send a message or reconcile payment):

```bash
python3 scripts/evidence_provenance/sales_episode.py observe \\
  --db pilot/sales-episodes.sqlite --episode-id MCC-250-001 \\
  --stage communicate --actor agentz --type buyer_reply_received \\
  --details pilot/buyer-reply-summary.json \\
  --evidence-ref evidence:captured-message-001
```

For a price-bearing decision, pass `--proposed-price`; values outside the policy floor/ceiling are downgraded to restricted. The episode's offer ID must be listed in `approved_offer_ids`.


## Live commercial authority gate (architecture only)

`live_authority_gate.py` adds a fail-closed policy gate for four future side-effect classes: external messages, payment acceptance/reconciliation, binding-term acceptance, and production-record writes. It is deliberately separate from the shadow evaluator.

The inactive template is `scripts/evidence_provenance/live-commercial-authority.template.json`. It starts with `enabled: false`, all four action rights set to `restricted`, empty counterparty/channel/record-type allowlists, a fixed USD 250 price envelope, zero spend, and no permission to add paid services. It is not active owner authorization.

Before a separately reviewed policy could be activated, it must contain:
- An attributable owner authorization with a signature reference, verification-key reference, effective/expiry timestamps, and revocation-check reference.
- A distinct activation record and independent policy-review reference.
- Explicit per-action rights and allowlists for counterparties, message channels, and production record types.
- The approved offer and scope digest; the initial envelope is exactly USD 250 and spend remains zero.

Each intent is checked for action-specific evidence and safety controls. Messages require recipient, allowlisted channel, content digest, and opt-out/suppression evidence. Payment acceptance requires a provider receipt and an independent reconciliation result; a checkout session is not settlement. Binding terms require legal-entity and representative-authority evidence, exact terms digest, attributable signature evidence, and an exact match to the approved scope and price. Production writes require an allowlisted record type, change-set and preimage digests, validated event, idempotency key, and rollback plan plus rollback-test reference.

The gate requires three independent callbacks: cryptographic owner-authorization verification, a positive current revocation check, and independent appraisal of the exact action intent. Missing callbacks fail closed. The result is only `PERMIT_CANDIDATE_NOT_EXECUTABLE`; it is not a bearer token and cannot trigger an action. There are no messaging, payment, contract-signing, CRM, or production-write adapters or dispatch functions in this change. A future integration must persist the candidate and evidence in the episode journal, implement least-privilege adapters separately, and pass independent security/replay/idempotency/rollback review before any live enablement.

Test the gate with:

```bash
python3 -m unittest skills/authichain-dpp-evidence-audit/tests/test_live_authority_gate.py
```

These tests are committed but must not be described as passing until executed in CI or an independent environment.


## Authorization journaling and adapter contracts (disabled)

`sales_authority_journal.py` connects the live-authority gate to the existing SQLite sales-episode journal. Use `record_authorization_evaluation(...)` to evaluate one proposed action and append an `authorization_evaluated` event to the same per-episode SHA-256 event chain. The event stores:
- action and verdict (`DENIED`, `INDEPENDENT_REVIEW_REQUIRED`, or `PERMIT_CANDIDATE_NOT_EXECUTABLE`);
- digest of the exact intent and digest of the live-authority policy;
- the episode's original shadow-policy digest and owner authorization reference;
- evidence references, validation errors, and missing independent controls;
- explicit `execution_performed: false`, `adapter_invoked: false`, and no adapter receipt.

The episode `evaluate` report now includes `authorization_evaluation_count` and a compact `authorization_evaluations` list, so authorization outcomes are visible alongside the agent's stage decisions and covered by the same journal integrity verification. `authorization_event_summary(...)` retrieves the complete persisted authorization-event payloads. Message bodies and signed contract contents are not copied into the authorization event; their content digests and evidence references are recorded instead.

### Four future adapter interfaces

The module defines Python Protocol contracts only:
- `MessageAdapter.send(MessageSendRequest) -> AdapterReceipt`
- `PaymentAdapter.accept_reconciled_payment(PaymentAcceptanceRequest) -> AdapterReceipt`
- `BindingTermsAdapter.accept_signed_terms(BindingTermsAcceptanceRequest) -> AdapterReceipt`
- `ProductionRecordAdapter.apply_validated_change(ProductionRecordWriteRequest) -> AdapterReceipt`

Every request is tied to an episode, the exact approved offer ID, policy digest, idempotency key, and evidence references. The journal serializes authorization writes and enforces per-episode idempotency: an identical retry returns the original event, while reuse of a key for a different intent is denied and journaled. A future adapter receipt must provide adapter identity/version, idempotency key, external receipt reference, and request/response digests; record writers additionally return before/after digests and rollback receipt evidence. Payment is reconciliation of an externally issued provider receipt, not treating a checkout session as settled. Contract acceptance records already signed and verified terms; it does not manufacture a signature. Production writes are constrained to validated, allowlisted changes with a tested rollback plan.

**Hard stop:** `ADAPTER_EXECUTION_ENABLED = False`; `assert_live_execution_disabled()` always raises. There is no dispatcher, adapter implementation, network client, payment processor client, contract-signing client, CRM client, or production database writer in this module. A permit candidate is a journaled appraisal result, not an execution credential.

No future implementation may enable an adapter until each adapter has a separately reviewed least-privilege implementation, independent verification of owner authorization and revocation, independent appraisal of each exact intent, counterparty/record allowlists, replay/idempotency tests, provider receipt reconciliation, legal authority/signature verification, production rollback tests, and a separately approved release. Enabling an adapter, merging, deploying, or performing a real-world action is outside this change.

Test with:

```bash
python3 -m unittest skills/authichain-dpp-evidence-audit/tests/test_sales_authority_journal.py
```

Tests are committed but remain unverified until executed successfully in CI or an independent environment.
