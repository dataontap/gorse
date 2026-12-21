-- Task #833: typed test-payment provenance and durable activation claims.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_mode TEXT NOT NULL DEFAULT 'live';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS settlement_status TEXT NOT NULL DEFAULT 'settled';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS simulation_reference TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'self_service';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS actor_id VARCHAR REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS actor_role TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_mode TEXT NOT NULL DEFAULT 'live';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS settlement_status TEXT NOT NULL DEFAULT 'settled';
DO $$ BEGIN
  ALTER TABLE payments ADD CONSTRAINT payments_payment_mode_chk CHECK (payment_mode IN ('live','test'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE payments ADD CONSTRAINT payments_settlement_status_chk CHECK (settlement_status IN ('pending','settled','failed','simulated'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE orders ADD CONSTRAINT orders_payment_mode_chk CHECK (payment_mode IN ('live','test'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE orders ADD CONSTRAINT orders_settlement_status_chk CHECK (settlement_status IN ('pending','settled','failed','simulated'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS payments_simulation_reference_uniq
  ON payments(simulation_reference) WHERE simulation_reference IS NOT NULL;
CREATE TABLE IF NOT EXISTS activation_idempotency (
  idempotency_key TEXT PRIMARY KEY,
  actor_user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  target_user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  source TEXT NOT NULL CHECK (source IN ('admin_crm','agent_crm')),
  request_hash VARCHAR(64) NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
  response JSONB,
  order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
  payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
  subscription_id INTEGER REFERENCES user_subscriptions(id) ON DELETE SET NULL,
  oxio_environment TEXT,
  request_plan_id VARCHAR,
  request_operation TEXT,
  request_country_code TEXT,
  request_area_code TEXT,
  carrier_stage TEXT,
  carrier_reference VARCHAR(64),
  port_attempt_number INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ
);
ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS carrier_stage TEXT;
ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS carrier_reference VARCHAR(64);
ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS oxio_environment TEXT;
ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS request_plan_id VARCHAR;
ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS request_operation TEXT;
ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS request_country_code TEXT;
ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS request_area_code TEXT;
ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS port_attempt_number INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS activation_idempotency_pending_target_env_idx
  ON activation_idempotency(target_user_id, oxio_environment, updated_at)
  WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS oxio_line_submission_fences (
  target_user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  oxio_environment TEXT NOT NULL,
  fence_id UUID NOT NULL DEFAULT gen_random_uuid(),
  country_code TEXT NOT NULL,
  preferred_area_code TEXT,
  baseline_line_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  baseline_known BOOLEAN NOT NULL DEFAULT false,
  force_requested BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (target_user_id, oxio_environment)
);
ALTER TABLE oxio_line_submission_fences ADD COLUMN IF NOT EXISTS fence_id UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE oxio_line_submission_fences ADD COLUMN IF NOT EXISTS baseline_line_ids JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE oxio_line_submission_fences ADD COLUMN IF NOT EXISTS baseline_known BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE oxio_line_submission_fences ADD COLUMN IF NOT EXISTS force_requested BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS oxio_port_submission_fences (
  line_id TEXT NOT NULL,
  oxio_environment TEXT NOT NULL,
  fence_id UUID NOT NULL DEFAULT gen_random_uuid(),
  phone_reference VARCHAR(64) NOT NULL,
  attempt_reference VARCHAR(64),
  baseline_requests JSONB NOT NULL DEFAULT '[]'::jsonb,
  baseline_known BOOLEAN NOT NULL DEFAULT false,
  submission_owner TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (line_id, oxio_environment)
);
ALTER TABLE oxio_port_submission_fences ADD COLUMN IF NOT EXISTS attempt_reference VARCHAR(64);
ALTER TABLE oxio_port_submission_fences ADD COLUMN IF NOT EXISTS baseline_requests JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE oxio_port_submission_fences ADD COLUMN IF NOT EXISTS baseline_known BOOLEAN NOT NULL DEFAULT false;