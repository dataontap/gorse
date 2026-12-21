-- Fixture delivery and mock funding never imply verified OXIO delivery.
CREATE TABLE IF NOT EXISTS auto_reload_policies (
  user_id varchar PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  enabled boolean NOT NULL DEFAULT true,
  threshold_percent integer NOT NULL DEFAULT 20 CHECK (threshold_percent IN (10,20,30)),
  max_reloads integer CHECK (max_reloads > 0),
  max_spend_minor integer CHECK (max_spend_minor > 0),
  reset_period text NOT NULL DEFAULT 'month' CHECK (reset_period IN ('day','month')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS auto_reload_policy_audit (
  id bigserial PRIMARY KEY,
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version integer NOT NULL,
  actor_id varchar NOT NULL REFERENCES users(id),
  change jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, version)
);
-- Only explicitly authenticated fixture input can write observations. No
-- provider-envelope guesses, raw callback bodies, credentials or PANs.
CREATE TABLE IF NOT EXISTS auto_reload_fixture_balances (
  line_key varchar PRIMARY KEY REFERENCES oxio_lines(id) ON DELETE CASCADE,
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK(environment IN ('staging','production')),
  brand_id text NOT NULL,
  sequence bigint NOT NULL CHECK(sequence > 0),
  allocation_key text NOT NULL,
  remaining_percent numeric NOT NULL CHECK(remaining_percent BETWEEN 0 AND 100),
  usable boolean NOT NULL,
  observed_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS auto_reload_inbox (
  id uuid PRIMARY KEY,
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  line_key varchar NOT NULL REFERENCES oxio_lines(id) ON DELETE CASCADE,
  environment text NOT NULL,
  brand_id text NOT NULL,
  delivery_key text NOT NULL,
  payload_hash text NOT NULL,
  sequence bigint NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','processed','failed')),
  reason text,
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(environment, brand_id, delivery_key)
);
CREATE INDEX IF NOT EXISTS auto_reload_inbox_queue_idx ON auto_reload_inbox(status, available_at);
CREATE TABLE IF NOT EXISTS auto_reload_episodes (
  line_key varchar PRIMARY KEY REFERENCES oxio_lines(id) ON DELETE CASCADE,
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  generation integer NOT NULL DEFAULT 1,
  armed boolean NOT NULL DEFAULT true,
  allocation_key text,
  last_sequence bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS auto_reload_intents (
  id uuid PRIMARY KEY,
  inbox_id uuid NOT NULL REFERENCES auto_reload_inbox(id),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  line_key varchar NOT NULL REFERENCES oxio_lines(id) ON DELETE CASCADE,
  plan_id varchar NOT NULL REFERENCES plans(id),
  generation integer NOT NULL,
  policy_version integer NOT NULL,
  status text NOT NULL CHECK(status IN ('reserved','submitted','simulated','pending_reconciliation','failed','paused','limit_reached')),
  reason text,
  price_minor integer NOT NULL CHECK(price_minor >= 0),
  currency text NOT NULL,
  payment_mode text NOT NULL DEFAULT 'test' CHECK(payment_mode = 'test'),
  carrier_mode text NOT NULL DEFAULT 'simulated' CHECK(carrier_mode = 'simulated'),
  subscription_id integer,
  period_start timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(line_key, generation)
);
CREATE INDEX IF NOT EXISTS auto_reload_intents_owner_idx ON auto_reload_intents(user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS user_subscriptions_topup_intent_uniq
  ON user_subscriptions(user_id, (metadata->>'topUpIntentId'))
  WHERE metadata->>'topUpIntentId' IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payments_mock_topup_transaction_uniq
  ON payments(transaction_id)
  WHERE metadata->>'provenance' = 'mock_topup' AND transaction_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS auto_reload_fixture_fulfillments (
  intent_id uuid PRIMARY KEY REFERENCES auto_reload_intents(id) ON DELETE CASCADE,
  submitted boolean NOT NULL DEFAULT false,
  confirmed boolean NOT NULL DEFAULT false,
  reload_gb integer NOT NULL DEFAULT 1 CHECK(reload_gb=1),
  created_at timestamptz NOT NULL DEFAULT now()
);