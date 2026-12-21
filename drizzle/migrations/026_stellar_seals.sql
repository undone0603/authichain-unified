-- Optional persistence for Stellar Seal mode (pack quotas / audit).
-- Apply with your usual drizzle / postgres path. Not required for
-- deterministic mint+verify; only for metering and history.

CREATE TABLE IF NOT EXISTS stellar_seals (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL,
  seed TEXT NOT NULL,
  location_hash TEXT,
  pack TEXT NOT NULL CHECK (pack IN ('starter', 'launch')),
  svg TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stellar_seals_pack_created
  ON stellar_seals (pack, created_at);

CREATE INDEX IF NOT EXISTS idx_stellar_seals_product
  ON stellar_seals (product_id);
