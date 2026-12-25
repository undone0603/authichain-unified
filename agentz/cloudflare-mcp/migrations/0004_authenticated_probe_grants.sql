-- Authenticated scheduled probe envelopes. Existing legacy queue rows remain
-- unattested and are excluded from execution until re-enqueued with owner JWS.
ALTER TABLE agentz_tasks ADD COLUMN owner_envelope_jws TEXT;
ALTER TABLE agentz_tasks ADD COLUMN delegation_jws TEXT;
ALTER TABLE agentz_tasks ADD COLUMN agent_attestation_jws TEXT;
ALTER TABLE agentz_tasks ADD COLUMN task_grant_jti TEXT;
ALTER TABLE agentz_tasks ADD COLUMN task_grant_nonce TEXT;
ALTER TABLE agentz_tasks ADD COLUMN delegation_jti TEXT;
ALTER TABLE agentz_tasks ADD COLUMN request_payload_json TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_agentz_task_grant_jti
  ON agentz_tasks(task_grant_jti) WHERE task_grant_jti IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_agentz_tasks_delegation
  ON agentz_tasks(delegation_jti, status);
