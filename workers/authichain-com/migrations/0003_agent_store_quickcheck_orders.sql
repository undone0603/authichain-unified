-- Machine-purchased $29 QuickCheck orders.
-- Applied before enabling the matching Worker routes. No user identity is required:
-- the buyer is bound to an EVM wallet by an EIP-191 signature.
CREATE TABLE IF NOT EXISTS agent_store_quickcheck_orders (
  order_id TEXT PRIMARY KEY NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('mcp', 'a2a')),
  endpoint_url TEXT NOT NULL,
  tool_names_json TEXT NOT NULL DEFAULT '[]',
  buyer_address TEXT NOT NULL,
  pay_to TEXT NOT NULL,
  token_address TEXT NOT NULL,
  amount_atomic TEXT NOT NULL,
  authorization_message TEXT NOT NULL,
  authorization_signature TEXT,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('created', 'authorized', 'paid', 'delivering', 'delivered', 'delivery_failed')
  ),
  payment_tx_hash TEXT UNIQUE,
  payment_block_number INTEGER,
  delivery_report_json TEXT,
  delivery_sha256 TEXT,
  delivery_error TEXT,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  delivery_lease_until TEXT,
  delivery_lease_token TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_store_quickcheck_buyer_created
  ON agent_store_quickcheck_orders (buyer_address, created_at);

CREATE INDEX IF NOT EXISTS idx_agent_store_quickcheck_status
  ON agent_store_quickcheck_orders (status, updated_at);
