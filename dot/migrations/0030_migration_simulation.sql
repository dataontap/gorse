-- Task #862: compact, durable synthetic source population.  This is separate
-- from operational identities and from migration ingestion JSON so a complete
-- 11M user / 12.1M line fixture does not duplicate full line payloads.

CREATE TABLE IF NOT EXISTS migration_simulation_project_state (
  project_id varchar PRIMARY KEY REFERENCES migration_projects(id) ON DELETE RESTRICT,
  execution_mode text NOT NULL DEFAULT 'simulation' CHECK (execution_mode IN ('simulation','real')),
  generation_fence bigint NOT NULL DEFAULT 0 CHECK (generation_fence >= 0),
  active_run_id varchar,
  real_started_at timestamp,
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS migration_simulation_runs (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  scenario_version text NOT NULL,
  scenario_checksum text NOT NULL CHECK (scenario_checksum ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','running','partial','awaiting_canonical_bridge','complete','failed','cancel_requested','clearing','awaiting_canonical_cleanup','cleared')),
  generation_fence bigint NOT NULL CHECK (generation_fence >= 0),
  target_users bigint NOT NULL CHECK (target_users > 0),
  target_lines bigint NOT NULL CHECK (target_lines > 0),
  target_accounts bigint NOT NULL DEFAULT 0,
  generated_users bigint NOT NULL DEFAULT 0,
  generated_lines bigint NOT NULL DEFAULT 0,
  generated_accounts bigint NOT NULL DEFAULT 0,
  catalog_provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  capacity_measurement jsonb NOT NULL DEFAULT '{}'::jsonb,
  canonical_ingestion_job_id varchar REFERENCES migration_ingestion_jobs(id) ON DELETE RESTRICT,
  canonical_boundary_state text NOT NULL DEFAULT 'not_started'
    CHECK (canonical_boundary_state IN ('not_started','pending','attached','cleared')),
  created_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS migration_simulation_one_active_run_idx
  ON migration_simulation_runs(project_id)
  WHERE state IN ('queued','running','partial','awaiting_canonical_bridge','clearing','awaiting_canonical_cleanup');

ALTER TABLE migration_simulation_project_state
  DROP CONSTRAINT IF EXISTS migration_simulation_project_state_active_run_fk;
ALTER TABLE migration_simulation_project_state
  ADD CONSTRAINT migration_simulation_project_state_active_run_fk
  FOREIGN KEY (active_run_id) REFERENCES migration_simulation_runs(id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS migration_simulation_run_plans (
  run_id varchar NOT NULL REFERENCES migration_simulation_runs(id) ON DELETE RESTRICT,
  plan_slot smallint NOT NULL CHECK (plan_slot > 0),
  commercial_template_id varchar NOT NULL REFERENCES catalog_commercial_templates(id) ON DELETE RESTRICT,
  commercial_revision_id varchar NOT NULL REFERENCES catalog_commercial_template_revisions(id) ON DELETE RESTRICT,
  stable_key text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  lifecycle_status text NOT NULL CHECK (lifecycle_status IN ('active','quarantined')),
  market_scope text NOT NULL CHECK (market_scope IN ('global','source_market_only','unknown')),
  target_mapping_status text NOT NULL CHECK (target_mapping_status IN ('verified','missing','quarantined','unknown')),
  source_illustration_only boolean NOT NULL DEFAULT false,
  PRIMARY KEY (run_id, plan_slot),
  UNIQUE (run_id, commercial_revision_id)
);

CREATE TABLE IF NOT EXISTS migration_simulation_accounts (
  run_id varchar NOT NULL REFERENCES migration_simulation_runs(id) ON DELETE RESTRICT,
  account_number bigint NOT NULL,
  synthetic_account_key text NOT NULL,
  account_kind text NOT NULL CHECK (account_kind IN ('household_shared','business_shared','individual')),
  account_status text NOT NULL,
  geography text NOT NULL,
  PRIMARY KEY (run_id, account_number),
  UNIQUE (run_id, synthetic_account_key)
);

CREATE TABLE IF NOT EXISTS migration_simulation_users (
  run_id varchar NOT NULL REFERENCES migration_simulation_runs(id) ON DELETE RESTRICT,
  user_number bigint NOT NULL,
  synthetic_user_key text NOT NULL,
  account_number bigint NOT NULL,
  segment text NOT NULL CHECK (segment IN ('consumer','business','other_wireless')),
  lifecycle text NOT NULL CHECK (lifecycle IN ('active','pending_activation','suspended','expired','terminated','porting','fraud_hold','unknown')),
  scenario_progress text NOT NULL CHECK (scenario_progress IN ('simulated_completed','simulated_in_progress','pending','held_for_review','failed_retry')),
  plan_slot smallint NOT NULL,
  service_state text NOT NULL,
  observed_at timestamp NOT NULL,
  expiry_at timestamp,
  PRIMARY KEY (run_id, user_number),
  UNIQUE (run_id, synthetic_user_key),
  FOREIGN KEY (run_id, account_number) REFERENCES migration_simulation_accounts(run_id, account_number) ON DELETE RESTRICT,
  FOREIGN KEY (run_id, plan_slot) REFERENCES migration_simulation_run_plans(run_id, plan_slot) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS migration_simulation_users_keyset_idx
  ON migration_simulation_users(run_id, user_number);
CREATE INDEX IF NOT EXISTS migration_simulation_users_account_idx
  ON migration_simulation_users(run_id, account_number, user_number);
CREATE INDEX IF NOT EXISTS migration_simulation_users_dimensions_idx
  ON migration_simulation_users(run_id, segment, lifecycle, scenario_progress, plan_slot, user_number);

CREATE TABLE IF NOT EXISTS migration_simulation_lines (
  run_id varchar NOT NULL,
  user_number bigint NOT NULL,
  line_ordinal smallint NOT NULL CHECK (line_ordinal IN (1,2)),
  synthetic_line_key text NOT NULL,
  line_type text NOT NULL CHECK (line_type IN ('handset','data_only','fwa','iot')),
  service_state text NOT NULL,
  sim_type text NOT NULL CHECK (sim_type IN ('physical_sim','esim','unknown')),
  device_type text NOT NULL,
  PRIMARY KEY (run_id, user_number, line_ordinal),
  UNIQUE (run_id, synthetic_line_key),
  FOREIGN KEY (run_id, user_number) REFERENCES migration_simulation_users(run_id, user_number) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS migration_simulation_lines_keyset_idx
  ON migration_simulation_lines(run_id, synthetic_line_key);
CREATE INDEX IF NOT EXISTS migration_simulation_lines_type_idx
  ON migration_simulation_lines(run_id, line_type, user_number);

-- Updated transactionally for each bounded generation chunk. Status/report
-- reads must use this compact projection rather than re-scanning 11M rows.
CREATE TABLE IF NOT EXISTS migration_simulation_run_statistics (
  run_id varchar NOT NULL REFERENCES migration_simulation_runs(id) ON DELETE RESTRICT,
  dimension text NOT NULL CHECK (dimension IN ('segment','lifecycle','progress','lineType','plan')),
  bucket text NOT NULL,
  record_count bigint NOT NULL DEFAULT 0 CHECK (record_count >= 0),
  PRIMARY KEY(run_id, dimension, bucket)
);
ALTER TABLE migration_simulation_run_statistics
  DROP CONSTRAINT IF EXISTS migration_simulation_run_statistics_dimension_check;
ALTER TABLE migration_simulation_run_statistics
  ADD CONSTRAINT migration_simulation_run_statistics_dimension_check
  CHECK (dimension IN ('segment','lifecycle','progress','lineType','plan'));

-- One compact, persisted deterministic preview per owned draft scenario
-- cohort. This prevents status/dashboard reads from repeatedly scanning the
-- complete canonical population after bridge completion.
CREATE TABLE IF NOT EXISTS migration_simulation_cohort_summaries (
  run_id varchar NOT NULL REFERENCES migration_simulation_runs(id) ON DELETE RESTRICT,
  cohort_id varchar NOT NULL REFERENCES migration_cohorts(id) ON DELETE CASCADE,
  source_watermark varchar NOT NULL REFERENCES migration_ingestion_jobs(id) ON DELETE RESTRICT,
  eligible_count bigint NOT NULL DEFAULT 0 CHECK (eligible_count >= 0),
  blocked_count bigint NOT NULL DEFAULT 0 CHECK (blocked_count >= 0),
  unknown_count bigint NOT NULL DEFAULT 0 CHECK (unknown_count >= 0),
  total_count bigint NOT NULL DEFAULT 0 CHECK (total_count >= 0),
  calculated_at timestamp NOT NULL DEFAULT now(),
  PRIMARY KEY(run_id, cohort_id),
  CHECK (eligible_count + blocked_count + unknown_count = total_count)
);
CREATE INDEX IF NOT EXISTS migration_simulation_cohort_summaries_run_idx
  ON migration_simulation_cohort_summaries(run_id, calculated_at DESC);

-- Scenario events are intentionally compact references, not copies of source
-- population or operational evidence.  They cannot be used as approvals.
CREATE TABLE IF NOT EXISTS migration_simulation_waves (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id varchar NOT NULL REFERENCES migration_simulation_runs(id) ON DELETE RESTRICT,
  wave_number smallint NOT NULL,
  name text NOT NULL,
  state text NOT NULL CHECK (state IN ('completed','in_progress','planned','held')),
  user_count bigint NOT NULL DEFAULT 0,
  started_at timestamp,
  completed_at timestamp,
  UNIQUE(run_id, wave_number)
);
CREATE TABLE IF NOT EXISTS migration_simulation_exceptions (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id varchar NOT NULL REFERENCES migration_simulation_runs(id) ON DELETE RESTRICT,
  user_number bigint NOT NULL,
  code text NOT NULL,
  disposition text NOT NULL CHECK (disposition IN ('held_for_review','retry_pending','recovered')),
  observed_at timestamp NOT NULL DEFAULT now(),
  UNIQUE(run_id, user_number, code),
  FOREIGN KEY (run_id, user_number) REFERENCES migration_simulation_users(run_id, user_number) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS migration_simulation_exceptions_run_idx
  ON migration_simulation_exceptions(run_id, code, disposition);

CREATE TABLE IF NOT EXISTS migration_simulation_jobs (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  run_id varchar NOT NULL REFERENCES migration_simulation_runs(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('generate','canonical_bridge','cohort_summary','cleanup')),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','leased','completed','cancelled','dead_letter')),
  generation_fence bigint NOT NULL,
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  lease_owner text,
  lease_expires_at timestamp,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  last_error text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
ALTER TABLE migration_simulation_jobs
  DROP CONSTRAINT IF EXISTS migration_simulation_jobs_kind_check;
ALTER TABLE migration_simulation_jobs
  ADD CONSTRAINT migration_simulation_jobs_kind_check
   CHECK (kind IN ('generate','canonical_bridge','cohort_summary','cleanup'));
CREATE UNIQUE INDEX IF NOT EXISTS migration_simulation_one_active_job_idx
  ON migration_simulation_jobs(run_id, kind)
  WHERE state IN ('queued','leased');
CREATE INDEX IF NOT EXISTS migration_simulation_job_claim_idx
  ON migration_simulation_jobs(state, lease_expires_at, created_at);

CREATE TABLE IF NOT EXISTS migration_simulation_archives (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  run_id varchar NOT NULL,
  scenario_version text NOT NULL,
  summary jsonb NOT NULL,
  archived_by varchar REFERENCES users(id) ON DELETE SET NULL,
  archived_at timestamp NOT NULL DEFAULT now(),
  UNIQUE(project_id, run_id)
);
CREATE OR REPLACE FUNCTION reject_migration_simulation_archive_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'migration simulation archives are immutable';
END; $$;
DROP TRIGGER IF EXISTS migration_simulation_archives_immutable ON migration_simulation_archives;
CREATE TRIGGER migration_simulation_archives_immutable
  BEFORE UPDATE OR DELETE ON migration_simulation_archives
  FOR EACH ROW EXECUTE FUNCTION reject_migration_simulation_archive_mutation();