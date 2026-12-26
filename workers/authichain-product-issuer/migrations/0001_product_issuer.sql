-- Dedicated product issuer ledger. This migration reuses the existing
-- authichain-db D1 database; it provisions no new Cloudflare resource.
-- Records and lifecycle events are append-only. The issuer private key is
-- never stored in D1.

CREATE TABLE IF NOT EXISTS product_issuer_records (
  attestation_id TEXT PRIMARY KEY,
  issuer_id TEXT NOT NULL,
  issuer_kid TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (request_hash GLOB 'sha256:*'),
  record_hash TEXT NOT NULL CHECK (record_hash GLOB 'sha256:*'),
  payload_json TEXT NOT NULL,
  jws TEXT NOT NULL,
  appraisal_jws TEXT,
  issued_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (issuer_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS product_issuer_records_subject_idx
  ON product_issuer_records (issuer_id, attestation_id);

CREATE TABLE IF NOT EXISTS product_issuer_events (
  event_id TEXT PRIMARY KEY,
  issuer_id TEXT NOT NULL,
  attestation_id TEXT NOT NULL REFERENCES product_issuer_records(attestation_id),
  event_type TEXT NOT NULL CHECK (
    event_type IN ('attestation.issued', 'attestation.revoked', 'attestation.superseded')
  ),
  idempotency_key TEXT NOT NULL,
  reason_code TEXT,
  occurred_at TEXT NOT NULL,
  UNIQUE (issuer_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS product_issuer_events_current_idx
  ON product_issuer_events (issuer_id, attestation_id, occurred_at DESC);

CREATE TRIGGER IF NOT EXISTS product_issuer_events_no_update
BEFORE UPDATE ON product_issuer_events
BEGIN
  SELECT RAISE(ABORT, 'product_issuer_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS product_issuer_events_no_delete
BEFORE DELETE ON product_issuer_events
BEGIN
  SELECT RAISE(ABORT, 'product_issuer_events is append-only');
END;
