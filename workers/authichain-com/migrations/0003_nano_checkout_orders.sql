-- Nano.to hosted-checkout intake. This records payment requests only.
-- A redirect, provider notification, or invoice URL is NOT proof of settlement.
-- Paid status and entitlement fulfilment remain disabled until a separately
-- tested webhook/check endpoint verifies confirmed block details.
CREATE TABLE IF NOT EXISTS nano_checkout_orders (
  request_id TEXT PRIMARY KEY,
  offer_id TEXT NOT NULL,
  title TEXT NOT NULL,
  amount_usd_cents INTEGER NOT NULL CHECK (amount_usd_cents > 0),
  provider_checkout_id TEXT UNIQUE,
  browser_url TEXT,
  check_url TEXT,
  receive_address TEXT,
  state TEXT NOT NULL DEFAULT 'creating'
    CHECK (state IN ('creating', 'pending_confirmation', 'reconcile_required')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nano_checkout_orders_created
  ON nano_checkout_orders(created_at);

CREATE TABLE IF NOT EXISTS nano_checkout_rate (
  ip_hash TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL
);
