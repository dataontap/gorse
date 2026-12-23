-- Application order only. The Stripe catalog and payment data live in StripeSync.
CREATE TABLE IF NOT EXISTS dot_esim_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','paid','activating','issued','review')),
  session_id text UNIQUE, price_id text NOT NULL, live boolean NOT NULL,
  attempt integer NOT NULL DEFAULT 1, paid_at timestamptz, line_id text UNIQUE,
  updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS oxio_line_submission_fences (
  target_user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  oxio_environment text NOT NULL, fence_id uuid NOT NULL DEFAULT gen_random_uuid(),
  country_code text NOT NULL, preferred_area_code text,
  baseline_line_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  baseline_known boolean NOT NULL DEFAULT false, force_requested boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (target_user_id, oxio_environment)
);
-- ChatGPT (Agentic Commerce) checkout. Only SHA-256 hashes of access keys are stored.
CREATE TABLE IF NOT EXISTS dot_acp_keys (
  key_hash text PRIMARY KEY, name text NOT NULL, active boolean NOT NULL DEFAULT true, last_used_at timestamptz
);
CREATE TABLE IF NOT EXISTS dot_acp_orders (
  id text PRIMARY KEY,
  state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','canceled','paid','activating','issued','review')),
  email text, first_name text, last_name text, phone text, address jsonb,
  item_id text NOT NULL, order_id text UNIQUE NOT NULL, idempotency_key text UNIQUE,
  session_id text UNIQUE, price_id text NOT NULL, live boolean NOT NULL,
  attempt integer NOT NULL DEFAULT 1, paid_at timestamptz,
  user_id varchar REFERENCES users(id) ON DELETE SET NULL, line_id text UNIQUE,
  email_attempts integer NOT NULL DEFAULT 0, email_attempt_at timestamptz, emailed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now()
);
-- GLOBAL PAYG data, bought by members who already have an active line.
CREATE TABLE IF NOT EXISTS dot_payg_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','paid','activating','issued','review')),
  line_id text, session_id text UNIQUE, price_id text NOT NULL, live boolean NOT NULL,
  attempt integer NOT NULL DEFAULT 1, paid_at timestamptz,
  subscription_id integer, carrier_baseline integer, carrier_plan_id text, problem text,
  updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now()
);
-- One purchase at a time per member, so a double click cannot charge twice.
CREATE UNIQUE INDEX IF NOT EXISTS dot_payg_orders_one_current ON dot_payg_orders(user_id,live) WHERE state<>'issued';
-- Emailed eSIM links. Only the link's hash is stored; the activation code stays on the line.
ALTER TABLE dot_acp_orders ADD COLUMN IF NOT EXISTS mcp_subject text,
  ADD COLUMN IF NOT EXISTS access_version integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS access_hash text UNIQUE,
  ADD COLUMN IF NOT EXISTS access_expires_at timestamptz, ADD COLUMN IF NOT EXISTS access_used_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
-- One unfinished ChatGPT purchase per member, so a repeated request cannot charge twice.
CREATE UNIQUE INDEX IF NOT EXISTS dot_acp_orders_one_current ON dot_acp_orders(mcp_subject,live) WHERE mcp_subject IS NOT NULL AND state NOT IN ('issued','canceled');
-- The temporary default marks website orders from before these emails existed as already handled.
ALTER TABLE dot_esim_orders ADD COLUMN IF NOT EXISTS emailed_at timestamptz DEFAULT now(),
  ADD COLUMN IF NOT EXISTS email_attempts integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS email_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS access_version integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS access_hash text UNIQUE,
  ADD COLUMN IF NOT EXISTS access_expires_at timestamptz, ADD COLUMN IF NOT EXISTS access_used_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz;
ALTER TABLE dot_esim_orders ALTER COLUMN emailed_at DROP DEFAULT;
UPDATE dot_esim_orders SET emailed_at=NULL WHERE state='open' AND emailed_at IS NOT NULL;
-- DOTM rewards: one row per paid order, so an order can never be rewarded twice.
CREATE TABLE IF NOT EXISTS dot_wallets (
  user_id varchar PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  address text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
-- The encrypted key of each wallet Dot created. Kept even if the account is deleted, because it is the only way to reach the tokens.
CREATE TABLE IF NOT EXISTS dot_wallet_keys (
  address text PRIMARY KEY, user_id varchar UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  sealed_key text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS dot_rewards (
  order_key text PRIMARY KEY, user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  live boolean NOT NULL, amount_cents integer NOT NULL CHECK(amount_cents>0), session_id text NOT NULL,
  state text NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','sent','minted','canceled','review')),
  -- The signed transaction is saved before it is sent, so a retry repeats it and cannot mint again.
  wallet text, nonce integer, raw_tx text, tx_hash text UNIQUE, problem text, checked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS dot_rewards_one_sending ON dot_rewards(live) WHERE state='sent';

-- Guest MCP: keep even the address out of legacy email-based joins. One private
-- purchase attempt per environment, one customer record per paid delivery address.
CREATE TABLE IF NOT EXISTS dot_guest_customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), live boolean NOT NULL,
  email text NOT NULL, UNIQUE(live,email)
);
ALTER TABLE dot_acp_orders
  ADD COLUMN IF NOT EXISTS guest_attempt text,
  ADD COLUMN IF NOT EXISTS confirmed_email text,
  ADD COLUMN IF NOT EXISTS guest_id uuid REFERENCES dot_guest_customers(id),
  ADD COLUMN IF NOT EXISTS guest_subject text, -- no longer used
  ADD COLUMN IF NOT EXISTS guest_intent text,
  ADD COLUMN IF NOT EXISTS guest_carrier_id text UNIQUE,
  ADD COLUMN IF NOT EXISTS guest_retries integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS retry_after timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS dot_guest_attempt ON dot_acp_orders(live,guest_attempt) WHERE guest_attempt IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS dot_guest_payment ON dot_acp_orders(live,guest_intent) WHERE guest_intent IS NOT NULL;
CREATE INDEX IF NOT EXISTS dot_guest_delivery ON dot_acp_orders(live,confirmed_email,created_at) WHERE guest_attempt IS NOT NULL;
-- Short check-ins with new customers: one row per step.
CREATE TABLE IF NOT EXISTS dot_checkins (
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  step text NOT NULL CHECK(step IN ('purchase','install','plan','data')),
  ok boolean NOT NULL, needed_help boolean NOT NULL DEFAULT false,
  score integer CHECK(score BETWEEN 0 AND 10), data_seen boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id, step)
);
-- Payment links for 10 GB sent by support. The price, any discount and who gave it are fixed when the link is made.
CREATE TABLE IF NOT EXISTS dot_payg_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  live boolean NOT NULL, percent integer NOT NULL CHECK(percent BETWEEN 0 AND 50),
  actor_id varchar REFERENCES users(id) ON DELETE SET NULL, actor_role text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dot_payg_offers_user ON dot_payg_offers(user_id,live,created_at DESC);
-- What the customer is asked to pay. Orders from before discounts were all US$20.
ALTER TABLE dot_payg_orders ADD COLUMN IF NOT EXISTS amount_cents integer NOT NULL DEFAULT 2000 CHECK(amount_cents BETWEEN 1000 AND 2000),
  ADD COLUMN IF NOT EXISTS offer_id uuid REFERENCES dot_payg_offers(id) ON DELETE SET NULL;
