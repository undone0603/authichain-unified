-- Unique record for a Nano.to checkout that has been reconciled against a
-- confirmed Nano send block. This is a settlement evidence ledger only:
-- there is no entitlement/fulfillment state and no wallet signing authority.
CREATE TABLE IF NOT EXISTS nano_settlements (
  request_id TEXT PRIMARY KEY,
  checkout_id TEXT NOT NULL UNIQUE,
  block_hash TEXT NOT NULL UNIQUE,
  sender_account TEXT NOT NULL,
  receive_address TEXT NOT NULL,
  amount_raw TEXT NOT NULL CHECK (amount_raw GLOB '[1-9]*' AND amount_raw NOT GLOB '*[^0-9]*'),
  proof_json TEXT NOT NULL,
  verified_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nano_settlements_verified_at
  ON nano_settlements(verified_at);
