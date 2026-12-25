-- authichain-db: Drift Witness observations for POST /api/v1/agent-verify
-- {"url": ...} / {"sha256": ...} (workers/authichain-com/src/drift-witness.ts).
-- Same DDL as WITNESS_SCHEMA there; the Worker also runs it idempotently
-- (CREATE ... IF NOT EXISTS) on first use, so a deploy that has not applied
-- this migration still works. Stores only public URLs, hashes, timestamps,
-- counts and the signed receipts (which carry the payer address that is
-- already public on Base). No IPs, no request bodies, no page content.
-- Rollback: DROP TABLE IF EXISTS drift_receipts; DROP TABLE IF EXISTS drift_content;
--           DROP TABLE IF EXISTS drift_subjects;
CREATE TABLE IF NOT EXISTS drift_subjects (
  subject_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('url','sha256')),
  subject TEXT NOT NULL,
  label TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  prev_seen_at TEXT,
  observation_count INTEGER NOT NULL,
  last_sha256 TEXT NOT NULL CHECK (length(last_sha256) = 64),
  previous_sha256 TEXT,
  last_changed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drift_content (
  subject_key TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  observation_count INTEGER NOT NULL,
  PRIMARY KEY (subject_key, sha256)
);
CREATE TABLE IF NOT EXISTS drift_receipts (
  id TEXT PRIMARY KEY,
  subject_key TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  payload TEXT NOT NULL,
  jws TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_drift_receipts_subject ON drift_receipts (subject_key, observed_at);
