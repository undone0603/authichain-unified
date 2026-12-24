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
