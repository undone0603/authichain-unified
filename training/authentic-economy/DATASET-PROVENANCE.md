# Dataset Provenance & Transformation Log

> **Dataset ID:** `authentic-economy-training-core` | **Version:** `1.0.0-draft` | **Date:** 2026-12-28 UTC
> **Source:** `https://github.com/undone0603/authichain-unified` @ `7e5aeb78f5852eab44aa4b79d24b63e6b04cde7e`
> **Signer:** `author_signature: null` (unsigned internal draft)
> **Required Notice:** Copyright (c) 2026 Zachary Kietzman (DBA AuthiChain). Commercial licenses: zachary@authichain.com

> **Integrity vs. Rights:** SHA-256 checksums prove byte integrity relative to a reference snapshot only; they do **NOT** prove ownership, copyright clearance, or legal permission.

## 21-Field Schema (`12-datasets/dataset.jsonl`)
`record_id`, `dataset_id`, `topic`, `project`, `subsystem`, `content_type`, `source_reference`, `source_commit`, `source_version`, `historical_context`, `problem`, `implementation`, `outcome`, `verification_status`, `reproduction_instructions`, `learning_objectives`, `rights_classification`, `commercial_license_status`, `transformation_history`, `exclusions`, `version`.

## Transformation Log
1. `T1` (2026-12-28): Inspected `undone0603/authichain-unified@7e5aeb78f`, satellite repos (`authichain-protocol` PRIVATE/ARCHIVED, `authichain-verify` Apache-2.0), `docs/ESTATE.md`, `docs/NETWORK.md`, `mcp/manifest.json`, vertical workers, and license texts.
2. `T2` (2026-12-28): Quarantined private repos, vendored `signal/src/`, raw chats, emails, credentials, PII, and third-party survey PDFs.
3. `T3` (2026-12-28): Created 15 sanitized, evidence-linked records in `12-datasets/dataset.jsonl`.
4. `T4` (2026-12-28): Executed `15-provenance/validate_training_ecosystem.py` (schema, cited paths, secret scan, SHA-256 manifest + `15-provenance/CHECKSUMS.sha256`).

## Version History & Verification
- `1.0.0-draft` (2026-12-28): Initial 15-record release inside `training/authentic-economy/`.
- Verify with `python training/authentic-economy/15-provenance/validate_training_ecosystem.py`.
