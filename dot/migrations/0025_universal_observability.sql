-- Task #859: additive standalone observability persistence.
-- No migration/workflow table is referenced: this remains deployable alone.
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS provider text;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS source_purpose text;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS environment_scope text;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS brand_id varchar REFERENCES brands(id) ON DELETE SET NULL;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS owner_user_id varchar REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS collection_method text;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS upstream_feed_id text;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS upstream_signal_id text;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS restricted_source boolean NOT NULL DEFAULT false;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS observability_managed boolean NOT NULL DEFAULT false;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS signal_families jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS connection_status text NOT NULL DEFAULT 'unverified';
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS contract_status text NOT NULL DEFAULT 'blocked';
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS freshness_seconds integer;
-- Current observed collection age is operational status; it must not double
-- as the approved evidence freshness SLA.
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS freshness_sla_seconds integer;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS completeness numeric(5,4);
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS lag_seconds integer;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS last_successful_collection_at timestamptz;
ALTER TABLE data_sources ADD COLUMN IF NOT EXISTS sanitized_error text;

CREATE TABLE IF NOT EXISTS observability_observations (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id varchar NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  source_version text NOT NULL,
  external_event_id text NOT NULL,
  protected_subject_reference text,
  upstream_feed_id text,
  metric_id text NOT NULL,
  value numeric(20,6) NOT NULL,
  unit text NOT NULL,
  denominator integer,
  observed_at timestamptz NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now(),
  organization_id varchar REFERENCES organizations(id) ON DELETE RESTRICT,
  brand_id varchar REFERENCES brands(id) ON DELETE RESTRICT,
  environment text,
  dimensions jsonb NOT NULL DEFAULT '{}'::jsonb,
  attribution_confidence text NOT NULL DEFAULT 'unknown',
  classification text NOT NULL DEFAULT 'measured',
  completeness numeric(5,4) NOT NULL DEFAULT 1,
  provenance text NOT NULL
);
ALTER TABLE observability_observations ADD COLUMN IF NOT EXISTS upstream_feed_id text;
ALTER TABLE observability_observations ADD COLUMN IF NOT EXISTS protected_subject_reference text;
CREATE UNIQUE INDEX IF NOT EXISTS observability_observations_source_event_uniq
  ON observability_observations(source_id, source_version, external_event_id);
CREATE UNIQUE INDEX IF NOT EXISTS observability_observations_upstream_event_uniq
  ON observability_observations(upstream_feed_id, external_event_id) WHERE upstream_feed_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS observability_observations_protected_subject_idx
  ON observability_observations(source_id, protected_subject_reference, observed_at)
  WHERE protected_subject_reference IS NOT NULL;
CREATE INDEX IF NOT EXISTS observability_observations_scope_window_idx
  ON observability_observations(organization_id, brand_id, metric_id, observed_at);

CREATE TABLE IF NOT EXISTS observability_segments (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL, description text,
  organization_id varchar REFERENCES organizations(id) ON DELETE RESTRICT,
  brand_id varchar REFERENCES brands(id) ON DELETE RESTRICT,
  filters jsonb NOT NULL,
  created_by_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE observability_segments ADD COLUMN IF NOT EXISTS environment text;
CREATE INDEX IF NOT EXISTS observability_segments_scope_idx ON observability_segments(organization_id, brand_id, updated_at);

CREATE TABLE IF NOT EXISTS observability_reports (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL, report_type text NOT NULL, definition jsonb NOT NULL,
  organization_id varchar REFERENCES organizations(id) ON DELETE RESTRICT,
  brand_id varchar REFERENCES brands(id) ON DELETE RESTRICT,
  created_by_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS observability_reports_scope_idx ON observability_reports(organization_id, brand_id, updated_at);

CREATE TABLE IF NOT EXISTS observability_evidence_snapshots (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  evidence_version text NOT NULL,
  organization_id varchar REFERENCES organizations(id) ON DELETE RESTRICT,
  brand_id varchar REFERENCES brands(id) ON DELETE RESTRICT,
  payload jsonb NOT NULL,
  restricted_consumer_context boolean NOT NULL DEFAULT false,
  membership_snapshot_id text,
  membership_source_id varchar REFERENCES data_sources(id) ON DELETE RESTRICT,
  membership_captured_at timestamptz,
  created_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE observability_evidence_snapshots ADD COLUMN IF NOT EXISTS membership_snapshot_id text;
ALTER TABLE observability_evidence_snapshots ADD COLUMN IF NOT EXISTS membership_source_id varchar REFERENCES data_sources(id) ON DELETE RESTRICT;
ALTER TABLE observability_evidence_snapshots ADD COLUMN IF NOT EXISTS membership_captured_at timestamptz;
CREATE INDEX IF NOT EXISTS observability_evidence_snapshots_scope_idx
  ON observability_evidence_snapshots(organization_id, brand_id, created_at DESC);