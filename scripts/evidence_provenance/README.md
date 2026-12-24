# AuthiChain evidence provenance register

## Purpose

This layer generalizes the provenance method used in the Wrangel Island diary case to product, supplier, device, document, software, and historical evidence. It complements—not replaces—the existing SHA-256 evidence manifest and signed attestation verifier.

## Data model

A register contains four separate collections:

- **Artifacts:** physical originals, loose originals, digital captures, photographic copies, transcripts, publications, correspondence, or metadata-only records. Original/derivative status is explicit.
- **Sources:** attributable records supporting claims, with source type, URI, capture status, limitations, and optional digest.
- **Claims:** atomic statements classified as direct observations, source assertions, custody assertions, interpretations, or conclusions. Each claim links to its supporting sources and artifacts and carries an explicit review status.
- **Custody events:** append-only event records linking artifacts to reported custodians, time precision, event type, supporting sources, and recorder. Unknown custodian/time values remain null; gaps are not interpolated.

## CLI

Validate a register:

```bash
python3 scripts/evidence_provenance/provenance_register.py validate --register evidence/provenance-register.json
```

Append one custody event (the event must reference existing artifacts and sources):

```bash
python3 scripts/evidence_provenance/provenance_register.py append-event --register evidence/provenance-register.json --event evidence/new-custody-event.json
```

The append command rejects duplicate event IDs and validates the complete candidate before atomically replacing the JSON file. Preserve the Git commit history as the append-only audit trail; this utility alone is not tamper-proof storage and does not prevent a privileged repository writer from rewriting history.

## Trust and safety invariants

1. A SHA-256 digest establishes byte identity of a captured file only; it does not establish authorship, custody, authority, truth, or physical identity.
2. Never hash a webpage transcript and label the digest as the original physical artifact.
3. Never merge an original with a derivative. Each copy has its own artifact ID and its own custody events.
4. Unknown times and custodians remain null. A claim that a person held an artifact is not a transfer receipt.
5. Every claim links to at least one source. Conflicting claims remain separate; do not overwrite or average them.
6. `independently_verified` requires a named reviewer distinct from the claim's `asserted_by` value. This is a structural check, not proof of reviewer independence; identity, conflicts, competence, and review evidence still require appraisal.
7. No positive trust/verification outcome follows merely from a valid register or manifest. Use the canonical AuthiChain verification decision contract for signed attestations.
8. Keep raw private evidence out of public ledgers. Store only authorized references and digests where appropriate.

## Relationship to existing stack

- Existing `skills/authichain-dpp-evidence-audit/scripts/evidence_manifest.py` remains the byte-integrity layer.
- This register adds source/claim/artifact/custody semantics that a file manifest cannot express.
- Existing attestation verification remains the cryptographic and issuer/lifecycle decision layer.
- AgentZ may collect and prepare records, but must not self-certify independent appraisal or external acceptance.
- Storage/API/DB integration is intentionally deferred until schema ownership, tenant isolation, access control, retention, and migration reconciliation are approved. No production migration is introduced by this package.


## Shadow pilot (offline, non-authoritative)

The shadow runner compares an existing baseline output with a separately produced shadow output. It is deliberately offline: it does not call AuthiChain endpoints, update a record, change a live verdict, or promote evidence.

Prepare two JSON inputs using `authichain.shadow-pilot-input.v1`:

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

The report is always marked `SHADOW_ONLY`, includes all differences, and hard-codes `live_decision_changed: false` and `promotion: PROHIBITED_BY_SHADOW_RUNNER`. Differences require human review; agreement is not independent acceptance. Use the exact same case ID and record both input hashes. Keep baseline and shadow captures immutable and separate. Have a reviewer who did not prepare the shadow run inspect the raw inputs, output, and differences before any separate promotion decision. No pilot is authorized to alter a production verdict.
