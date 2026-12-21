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
