CREATE TABLE IF NOT EXISTS service_verification_runs (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id integer NOT NULL REFERENCES user_subscriptions(id) ON DELETE CASCADE,
  tester_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS service_verification_runs_subscription_tester_idx
  ON service_verification_runs(subscription_id, tester_id, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS service_verification_runs_one_active_uniq
  ON service_verification_runs(subscription_id, tester_id)
  WHERE status = 'in_progress';

CREATE TABLE IF NOT EXISTS service_verification_case_results (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id varchar NOT NULL REFERENCES service_verification_runs(id) ON DELETE CASCADE,
  case_key text NOT NULL CHECK (case_key IN ('voicemail', 'wifi_calling')),
  status text NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started', 'passed', 'failed', 'blocked')),
  notes text,
  evidence_reference text,
  tested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_verification_case_results_run_case_uniq UNIQUE (run_id, case_key)
);