-- Task #780: internal free eSIM checkout pilot. No payment data is stored.
-- Resume secrets are persisted only as SHA-256 hashes.
CREATE TABLE IF NOT EXISTS free_esim_checkouts (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  api_version TEXT NOT NULL DEFAULT 'v1',
  user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'draft',
  create_idempotency_key TEXT NOT NULL,
  resume_token_hash TEXT NOT NULL UNIQUE,
  plan_id VARCHAR,
  country_code VARCHAR(4) NOT NULL DEFAULT 'US',
  preferred_area_code VARCHAR(3),
  quote_subtotal_cents INTEGER NOT NULL DEFAULT 0,
  quote_tax_cents INTEGER NOT NULL DEFAULT 0,
  quote_total_cents INTEGER NOT NULL DEFAULT 0,
  quote_currency VARCHAR(3) NOT NULL DEFAULT 'USD',
  subscription_id INTEGER,
  line_id TEXT,
  failure_code TEXT,
  failure_message TEXT,
  confirmed_at TIMESTAMP,
  completed_at TIMESTAMP,
  cancelled_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT free_esim_checkout_user_create_key_uniq UNIQUE (user_id, create_idempotency_key),
  CONSTRAINT free_esim_checkout_zero_quote_chk CHECK
    (quote_subtotal_cents = 0 AND quote_tax_cents = 0 AND quote_total_cents = 0),
  CONSTRAINT free_esim_checkout_status_chk CHECK
    (status IN ('draft','quoted','awaiting_identity','awaiting_confirmation','confirmed',
      'subscription_creating','line_provisioning','esim_ready','completed','failed','cancelled'))
);
CREATE INDEX IF NOT EXISTS free_esim_checkouts_user_idx
  ON free_esim_checkouts(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS free_esim_checkout_operations (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  checkout_id VARCHAR NOT NULL REFERENCES free_esim_checkouts(id) ON DELETE CASCADE,
  user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  operation TEXT NOT NULL,
  resulting_status TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT free_esim_checkout_user_operation_key_uniq UNIQUE (user_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS free_esim_checkout_operations_checkout_idx
  ON free_esim_checkout_operations(checkout_id);