ALTER TABLE walkthrough_runs ADD COLUMN IF NOT EXISTS scenario_snapshot jsonb,
 ADD COLUMN IF NOT EXISTS request_key text, ADD COLUMN IF NOT EXISTS claim_id uuid,
 ADD COLUMN IF NOT EXISTS lease_until timestamptz, ADD COLUMN IF NOT EXISTS recorder_revision text;
CREATE UNIQUE INDEX IF NOT EXISTS walkthrough_request_key_uq ON walkthrough_runs(scenario_id,requested_by_user_id,request_key) WHERE request_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS walkthrough_recorder_presence (revision text PRIMARY KEY, seen_at timestamptz NOT NULL);
