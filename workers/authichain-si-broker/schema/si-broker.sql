-- Migration: 20261222_si_authoritative_broker
-- Apply only after reviewing the broker Worker and confirming the existing D1
-- database is the intended authority store. No owner keys or grants are created.
CREATE TABLE IF NOT EXISTS si_execution_nonces (
  jti TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  action_digest TEXT NOT NULL,
  consumed_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_si_execution_nonces_expiry ON si_execution_nonces(expires_at);

CREATE TABLE IF NOT EXISTS si_revocations (
  jti TEXT PRIMARY KEY,
  revocation_id TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('task', 'agent_attestation', 'delegation', 'approval', 'appraisal')),
  revoked_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  revoked_by TEXT NOT NULL,
  evidence_ref TEXT
);

-- Authorization and completion are separate append-only facts.
CREATE TABLE IF NOT EXISTS si_execution_receipts (
  receipt_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  authorization_jti TEXT NOT NULL UNIQUE,
  action_digest TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  plan_digest TEXT NOT NULL,
  principal TEXT NOT NULL,
  agent TEXT NOT NULL,
  operation TEXT NOT NULL,
  target TEXT NOT NULL,
  mode TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  receipt_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_si_execution_receipts_task ON si_execution_receipts(task_id, created_at);

CREATE TABLE IF NOT EXISTS si_execution_completions (
  receipt_id TEXT PRIMARY KEY REFERENCES si_execution_receipts(receipt_id),
  status TEXT NOT NULL CHECK (status IN ('executed', 'failed', 'unknown')),
  result_digest TEXT,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  completed_at TEXT NOT NULL,
  receipt_jws TEXT NOT NULL
);
