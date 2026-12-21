-- Task #859: durable, source-bound external collector checkpoints and jobs.
-- These tables carry opaque references and structured aggregate events only;
-- no credentials, raw logs, CDR archives, or subscriber identifiers.

CREATE TABLE IF NOT EXISTS observability_collector_checkpoints (
  source_id varchar NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  topic text NOT NULL,
  partition integer NOT NULL CHECK (partition >= 0),
  event_offset numeric(38,0) NOT NULL CHECK (event_offset >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, topic, partition)
);

CREATE TABLE IF NOT EXISTS observability_collector_nonces (
  source_id varchar NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  nonce varchar(128) NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_id, nonce)
);
CREATE INDEX IF NOT EXISTS observability_collector_nonces_expiry_idx
  ON observability_collector_nonces(expires_at);

CREATE TABLE IF NOT EXISTS observability_collector_events (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id varchar NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  topic text NOT NULL,
  partition integer NOT NULL CHECK (partition >= 0),
  event_offset numeric(38,0) NOT NULL CHECK (event_offset >= 0),
  event_id varchar(160) NOT NULL,
  occurred_at timestamptz NOT NULL,
  signal_family varchar(80) NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT observability_collector_event_unique UNIQUE(source_id, event_id)
);
CREATE INDEX IF NOT EXISTS observability_collector_events_checkpoint_idx
  ON observability_collector_events(source_id, topic, partition, event_offset);

CREATE TABLE IF NOT EXISTS observability_collection_jobs (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id varchar NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  job_kind varchar(40) NOT NULL CHECK (job_kind IN ('athena_query', 's3_manifest')),
  external_job_id varchar(160),
  status varchar(32) NOT NULL CHECK (status IN ('submission_pending', 'unknown_submission', 'submitted', 'running', 'succeeded', 'failed', 'cancelled')),
  connection_ref varchar(200) NOT NULL CHECK (connection_ref ~ '^secure-collector:[A-Za-z0-9_.:-]{1,160}$'),
  config_revision varchar(160) NOT NULL,
  approved_contract_id varchar(160) NOT NULL,
  plan_fingerprint varchar(64) NOT NULL,
  idempotency_token varchar(128) NOT NULL,
  page_checkpoint jsonb NOT NULL DEFAULT '{"page":0}'::jsonb,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  requested_by_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  result_cursor varchar(2048),
  safe_reason varchar(300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS observability_collection_jobs_idempotency_uniq
  ON observability_collection_jobs(source_id, idempotency_token);
CREATE INDEX IF NOT EXISTS observability_collection_jobs_source_idx
  ON observability_collection_jobs(source_id, created_at DESC);

CREATE TABLE IF NOT EXISTS observability_collection_job_results (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id varchar NOT NULL REFERENCES observability_collection_jobs(id) ON DELETE RESTRICT,
  source_id varchar NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  result_id varchar(160) NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT observability_collection_job_results_unique UNIQUE(job_id, result_id)
);
CREATE INDEX IF NOT EXISTS observability_collection_job_results_page_idx
  ON observability_collection_job_results(job_id, created_at, id);