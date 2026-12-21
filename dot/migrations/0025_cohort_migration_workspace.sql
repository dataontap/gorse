-- Task #858.  Migration is an isolated additive control plane.  These tables
-- intentionally do not share writes with observability, fulfilment, CMS, or
-- subscriber identity tables.  RESTRICT/SET NULL preserve recovery evidence.

-- Bad source timestamps must produce an eligibility "unknown", never an SQL
-- exception or permissive calendar normalization.
CREATE OR REPLACE FUNCTION migration_safe_timestamptz(value text)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
  RETURN value::timestamptz;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION migration_safe_numeric(value text)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  RETURN value::numeric;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

CREATE TABLE IF NOT EXISTS migration_projects (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  seed_key text UNIQUE,
  display_order integer,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','paused','archived')),
  source_contract jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_contract jsonb NOT NULL DEFAULT '{}'::jsonb,
  membership_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  stages jsonb NOT NULL DEFAULT '[]'::jsonb,
  brand_id varchar,
  environment text NOT NULL DEFAULT 'staging' CHECK (environment IN ('staging','production')),
  live_writes_enabled boolean NOT NULL DEFAULT false,
  created_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS migration_projects_status_idx ON migration_projects(status, display_order);

CREATE TABLE IF NOT EXISTS migration_controlled_documents (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  kind text NOT NULL,
  title text NOT NULL,
  version text NOT NULL,
  checksum_sha256 text NOT NULL,
  private_reference text NOT NULL,
  classification text NOT NULL DEFAULT 'unvalidated_evidence',
  approved_sanitized_at timestamp,
  registered_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_document_version_uniq UNIQUE(project_id, kind, version),
  CONSTRAINT migration_document_checksum_format CHECK (checksum_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE TABLE IF NOT EXISTS migration_sources (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  name text NOT NULL,
  source_type text NOT NULL,
  contract_status text NOT NULL CHECK (contract_status IN ('existing','disconnected','proposed','vendor_unverified','blocked')),
  identity_joinability text NOT NULL DEFAULT 'unresolved',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS migration_ingestion_jobs (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  source_id varchar REFERENCES migration_sources(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','completed','failed','quarantined')),
  source_checksum text NOT NULL,
  schema_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  chunk_size integer NOT NULL DEFAULT 1000 CHECK (chunk_size BETWEEN 1 AND 10000),
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  row_count bigint NOT NULL DEFAULT 0,
  accepted_count bigint NOT NULL DEFAULT 0,
  quarantined_count bigint NOT NULL DEFAULT 0,
  created_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_ingestion_source_uniq UNIQUE(project_id, source_checksum)
);
CREATE TABLE IF NOT EXISTS migration_ingestion_records (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  ingestion_job_id varchar NOT NULL REFERENCES migration_ingestion_jobs(id) ON DELETE RESTRICT,
  source_key text NOT NULL,
  record_checksum text NOT NULL,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  observed_at timestamp,
  state text NOT NULL DEFAULT 'accepted' CHECK (state IN ('accepted','quarantined')),
  quarantine_reason text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_ingestion_record_dedupe UNIQUE(project_id, source_key)
);
CREATE INDEX IF NOT EXISTS migration_ingestion_records_project_state_idx ON migration_ingestion_records(project_id, state, source_key);
CREATE TABLE IF NOT EXISTS migration_ingestion_chunks (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  ingestion_job_id varchar NOT NULL REFERENCES migration_ingestion_jobs(id) ON DELETE RESTRICT,
  chunk_token text NOT NULL,
  checksum_sha256 text NOT NULL,
  received_count integer NOT NULL CHECK (received_count BETWEEN 0 AND 10000),
  accepted_count integer NOT NULL DEFAULT 0,
  quarantined_count integer NOT NULL DEFAULT 0,
  duplicate_count integer NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'accepted' CHECK (state IN ('accepted','quarantined')),
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_ingestion_chunk_idempotency UNIQUE(ingestion_job_id, chunk_token)
);
ALTER TABLE migration_ingestion_chunks ADD COLUMN IF NOT EXISTS duplicate_count integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS migration_ingestion_chunks_job_idx ON migration_ingestion_chunks(ingestion_job_id, created_at);
CREATE TABLE IF NOT EXISTS migration_adapters (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('source','target','evidence')),
  contract_version text NOT NULL,
  availability text NOT NULL DEFAULT 'unavailable'
    CHECK (availability IN ('available','disconnected','unavailable','blocked')),
  contract_status text NOT NULL DEFAULT 'proposed'
    CHECK (contract_status IN ('existing','disconnected','proposed','vendor_unverified','blocked')),
  contract jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_adapter_name_version_uniq UNIQUE(name, contract_version)
);

-- Population-scale cursor and watermark scans; measured on synthetic data.
CREATE INDEX IF NOT EXISTS migration_ingestion_records_cohort_page_cover_idx
  ON migration_ingestion_records(project_id,source_key) INCLUDE(observed_at,state,attributes);
CREATE INDEX IF NOT EXISTS migration_ingestion_records_cohort_freeze_cover_idx
  ON migration_ingestion_records(project_id,ingestion_job_id) INCLUDE(id,source_key,state,attributes);
CREATE INDEX IF NOT EXISTS migration_ingestion_records_watermark_cursor_idx
  ON migration_ingestion_records(project_id,ingestion_job_id,source_key)
  INCLUDE(id,observed_at,state,attributes,provenance);

CREATE TABLE IF NOT EXISTS migration_cohorts (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','frozen','archived')),
  rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  grouping_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS migration_cohort_snapshots (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  cohort_id varchar NOT NULL REFERENCES migration_cohorts(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  source_watermark text NOT NULL,
  policy_version text NOT NULL,
  catalog_version text,
  brand_id varchar,
  environment text NOT NULL CHECK (environment IN ('staging','production')),
  migration_path text NOT NULL,
  member_count bigint NOT NULL DEFAULT 0,
  created_by varchar REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_snapshot_version_uniq UNIQUE(cohort_id, version)
);
CREATE TABLE IF NOT EXISTS migration_cohort_members (
  snapshot_id varchar NOT NULL REFERENCES migration_cohort_snapshots(id) ON DELETE RESTRICT,
  ingestion_record_id varchar NOT NULL REFERENCES migration_ingestion_records(id) ON DELETE RESTRICT,
  source_identity jsonb NOT NULL,
  canonical_identity jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_identity jsonb NOT NULL DEFAULT '{}'::jsonb,
  eligibility_state text NOT NULL CHECK (eligibility_state IN ('eligible','blocked','unknown')),
  eligibility_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY(snapshot_id, ingestion_record_id)
);

CREATE TABLE IF NOT EXISTS migration_evidence_snapshots (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  provider text NOT NULL,
  provider_version text NOT NULL,
  scope_reference text NOT NULL,
  payload jsonb NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('pass','fail','unknown')),
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS migration_approvals (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  snapshot_id varchar REFERENCES migration_cohort_snapshots(id) ON DELETE RESTRICT,
  decision text NOT NULL CHECK (decision IN ('approved','rejected','expired')),
  policy_version text NOT NULL,
  policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_snapshot_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  expires_at timestamp NOT NULL,
  decided_by varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  rationale text NOT NULL,
  created_at timestamp NOT NULL DEFAULT now()
);
ALTER TABLE migration_approvals ADD COLUMN IF NOT EXISTS policy jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE TABLE IF NOT EXISTS migration_waves (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  snapshot_id varchar NOT NULL REFERENCES migration_cohort_snapshots(id) ON DELETE RESTRICT,
  approval_id varchar REFERENCES migration_approvals(id) ON DELETE RESTRICT,
  mode text NOT NULL DEFAULT 'dry_run' CHECK (mode IN ('dry_run','live')),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','scheduled','running','paused','stopped','completed')),
  controls jsonb NOT NULL DEFAULT '{}'::jsonb,
  paused_reason text,
  created_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS migration_wave_members (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  wave_id varchar NOT NULL REFERENCES migration_waves(id) ON DELETE RESTRICT,
  ingestion_record_id varchar NOT NULL REFERENCES migration_ingestion_records(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'frozen',
  source_identity jsonb NOT NULL,
  canonical_identity jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_oxio_user_id text,
  identity_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  provisioning_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  verification_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  exception_code text,
  operation_key text NOT NULL,
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_wave_member_uniq UNIQUE(wave_id, ingestion_record_id),
  CONSTRAINT migration_wave_member_operation_uniq UNIQUE(wave_id, operation_key)
);

CREATE TABLE IF NOT EXISTS migration_worker_jobs (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('synthetic_rehearsal','ingestion','reconciliation','wave_dry_run')),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','leased','completed','dead_letter')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  checkpoint jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  lease_owner text,
  lease_expires_at timestamp,
  last_error text,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now()
);
ALTER TABLE migration_worker_jobs DROP CONSTRAINT IF EXISTS migration_worker_jobs_kind_check;
ALTER TABLE migration_worker_jobs ADD CONSTRAINT migration_worker_jobs_kind_check
  CHECK (kind IN ('synthetic_rehearsal','ingestion','reconciliation','wave_dry_run'));
CREATE INDEX IF NOT EXISTS migration_worker_claim_idx ON migration_worker_jobs(state, lease_expires_at, created_at);
CREATE TABLE IF NOT EXISTS migration_audit_events (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  actor_id varchar REFERENCES users(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamp NOT NULL DEFAULT now()
);

-- Frozen snapshot member identities and approval decisions are append-only,
-- retaining the exact evidence consulted at a go/no-go decision.
CREATE OR REPLACE FUNCTION reject_migration_approval_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'migration approvals are immutable';
END; $$;
DROP TRIGGER IF EXISTS migration_approvals_immutable ON migration_approvals;
CREATE TRIGGER migration_approvals_immutable BEFORE UPDATE OR DELETE ON migration_approvals
FOR EACH ROW EXECUTE FUNCTION reject_migration_approval_mutation();
DROP TRIGGER IF EXISTS migration_evidence_snapshots_immutable ON migration_evidence_snapshots;
CREATE TRIGGER migration_evidence_snapshots_immutable BEFORE UPDATE OR DELETE ON migration_evidence_snapshots
FOR EACH ROW EXECUTE FUNCTION reject_migration_approval_mutation();
DROP TRIGGER IF EXISTS migration_cohort_snapshots_immutable ON migration_cohort_snapshots;
CREATE TRIGGER migration_cohort_snapshots_immutable BEFORE UPDATE OR DELETE ON migration_cohort_snapshots
FOR EACH ROW EXECUTE FUNCTION reject_migration_approval_mutation();
DROP TRIGGER IF EXISTS migration_cohort_members_immutable ON migration_cohort_members;
CREATE TRIGGER migration_cohort_members_immutable BEFORE UPDATE OR DELETE ON migration_cohort_members
FOR EACH ROW EXECUTE FUNCTION reject_migration_approval_mutation();