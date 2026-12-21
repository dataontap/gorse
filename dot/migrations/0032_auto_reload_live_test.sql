-- Additive DEVELOPMENT schema only. Managed production schema is applied by Publish.
-- Separate from simulated auto_reload_* ledgers; never repurpose fixture intents.
CREATE TABLE IF NOT EXISTS auto_reload_live_runs (
  slot integer PRIMARY KEY DEFAULT 1 CHECK(slot=1),
  test_key uuid NOT NULL UNIQUE,
  brand_id text NOT NULL,
  trigger_id text NOT NULL,
  usage_trigger_id text NOT NULL,
  authorization_source text NOT NULL DEFAULT 'deployment_owner_explicit'
    CHECK(authorization_source='deployment_owner_explicit'),
  expires_at timestamptz,
  cancelled_at timestamptz,
  startup_evaluated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS auto_reload_live_items (
  id uuid PRIMARY KEY,
  test_key uuid NOT NULL REFERENCES auto_reload_live_runs(test_key),
  line_id varchar NOT NULL,
  user_id varchar NOT NULL,
  carrier_line_id text NOT NULL,
  snapshot jsonb NOT NULL,
  state text NOT NULL DEFAULT 'eligible',
  reason text,
  episode integer NOT NULL DEFAULT 1 CHECK(episode>0),
  armed boolean NOT NULL DEFAULT true,
  requested_seq integer NOT NULL DEFAULT 0,
  processed_seq integer NOT NULL DEFAULT 0,
  last_source text,
  last_callback_at timestamptz,
  last_evaluation_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(test_key,line_id)
);
CREATE TABLE IF NOT EXISTS auto_reload_live_attempts (
  id uuid PRIMARY KEY,
  item_id uuid NOT NULL REFERENCES auto_reload_live_items(id),
  episode integer NOT NULL CHECK(episode>0),
  intent_id text NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'helper_started'
    CHECK(state IN ('helper_started','pending_reconciliation','completed','not_submitted')),
  helper_started_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL CHECK(source IN ('startup','manual','callback')),
  before_ids jsonb NOT NULL,
  purchased_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  amount text NOT NULL,
  currency text NOT NULL,
  subscription_id integer,
  order_id integer,
  notification_confirmed boolean NOT NULL DEFAULT false,
  next_reconcile_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(item_id,episode)
);
CREATE TABLE IF NOT EXISTS auto_reload_live_wakeups (
  item_id uuid NOT NULL REFERENCES auto_reload_live_items(id),
  event_hash text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(item_id,event_hash)
);