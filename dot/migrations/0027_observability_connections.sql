-- Task #859: persisted, owner-managed secure collector connections.
-- Credentials are encrypted by server/observability-connections.ts before this
-- table is written.  No plaintext credential column exists.

CREATE TABLE IF NOT EXISTS observability_collector_connections (
  id varchar PRIMARY KEY,
  source_id varchar NOT NULL UNIQUE REFERENCES data_sources(id) ON DELETE RESTRICT,
  connection_ref text NOT NULL UNIQUE,
  -- Immutable copy of the bound source scope. Triggers below enforce equality.
  organization_id varchar NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  brand_id varchar NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  environment_scope text NOT NULL,
  collector_base_url text NOT NULL,
  encrypted_bearer_credential text NOT NULL,
  approved_contract_id text NOT NULL,
  collector_kind text NOT NULL DEFAULT 'metrics',
  operation_paths jsonb NOT NULL,
  read_plan jsonb NOT NULL,
  -- Opaque ID only. SQL text and object prefixes remain in a server-owned
  -- analytical-plan registry and never enter this settings table/API.
  analytical_plan jsonb NOT NULL DEFAULT '{}'::jsonb,
  reachability_mode text NOT NULL,
  gateway_evidence_id text,
  gateway_attestation text,
  config_revision varchar NOT NULL,
  connection_status text NOT NULL DEFAULT 'blocked',
  contract_status text NOT NULL DEFAULT 'blocked',
  preflight_result text NOT NULL DEFAULT 'not_run',
  verified_at timestamptz,
  verified_by_user_id varchar REFERENCES users(id) ON DELETE RESTRICT,
  created_by_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_by_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT observability_collector_connection_ref_chk
    CHECK (connection_ref ~ '^secure-collector:[A-Za-z0-9_.:-]{1,160}$'),
  CONSTRAINT observability_collector_connection_contract_chk
    CHECK (approved_contract_id ~ '^collector-contract-[A-Za-z0-9_.:-]{1,128}$'),
  CONSTRAINT observability_collector_kind_chk
    CHECK (collector_kind IN ('metrics','kafka','analytical')),
  CONSTRAINT observability_collector_analytical_reference_chk
    CHECK (
      collector_kind <> 'analytical'
      OR (
        analytical_plan->>'kind' IN ('athena_query','s3_manifest')
        AND analytical_plan->>'approvedPlanId' ~ '^analytical-plan:[A-Za-z0-9_.:-]{1,160}$'
        AND NOT (analytical_plan ? 'queryString')
        AND NOT (analytical_plan ? 'workGroup')
        AND NOT (analytical_plan ? 'prefix')
      )
    ),
  CONSTRAINT observability_collector_connection_encrypted_credential_chk
    CHECK (encrypted_bearer_credential ~ '^[-A-Za-z0-9]+:[0-9a-fA-F]+$'),
  CONSTRAINT observability_collector_connection_status_chk
    CHECK (connection_status IN ('blocked','connected','error','disconnected')),
  CONSTRAINT observability_collector_contract_status_chk
    CHECK (contract_status IN ('blocked','approved')),
  CONSTRAINT observability_collector_preflight_result_chk
    CHECK (preflight_result IN ('not_run','passed','failed')),
  CONSTRAINT observability_collector_reachability_chk
    CHECK (
      (reachability_mode = 'public' AND gateway_evidence_id IS NULL AND gateway_attestation IS NULL)
      OR
      (reachability_mode = 'private_gateway'
       AND gateway_evidence_id ~ '^gateway-evidence:[A-Za-z0-9_.:-]{1,180}$'
       AND length(gateway_attestation) BETWEEN 1 AND 300)
    ),
  CONSTRAINT observability_collector_verified_chk
    CHECK (
      (preflight_result = 'passed' AND connection_status = 'connected'
       AND contract_status = 'approved' AND verified_at IS NOT NULL AND verified_by_user_id IS NOT NULL)
      OR
      (preflight_result <> 'passed' AND contract_status = 'blocked')
    )
);

CREATE INDEX IF NOT EXISTS observability_collector_connections_source_status_idx
  ON observability_collector_connections(source_id, connection_status, contract_status);

-- The only durable location for server-approved analytical SQL/prefixes.
-- Collection jobs receive only `kind`; their route cannot supply or replace
-- either value.
CREATE TABLE IF NOT EXISTS observability_analytical_plans (
  id varchar PRIMARY KEY,
  source_id varchar NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  plan_kind text NOT NULL,
  query_string text,
  work_group text,
  object_prefix text,
  approved_by_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  CONSTRAINT observability_analytical_plan_source_id_uniq UNIQUE(source_id, id),
  CONSTRAINT observability_analytical_plan_kind_chk
    CHECK (plan_kind IN ('athena_query','s3_manifest')),
  CONSTRAINT observability_analytical_plan_shape_chk
    CHECK (
      (plan_kind = 'athena_query' AND query_string IS NOT NULL AND work_group IS NOT NULL AND object_prefix IS NULL)
      OR
      (plan_kind = 's3_manifest' AND object_prefix IS NOT NULL AND query_string IS NULL AND work_group IS NULL)
    )
);
CREATE INDEX IF NOT EXISTS observability_analytical_plans_source_active_idx
  ON observability_analytical_plans(source_id, plan_kind) WHERE retired_at IS NULL;

-- A bounded audit trail deliberately excludes endpoints, credentials, request
-- bodies, DNS answers, and external error text.
CREATE TABLE IF NOT EXISTS observability_collector_connection_audits (
  id varchar PRIMARY KEY,
  connection_id varchar NOT NULL REFERENCES observability_collector_connections(id) ON DELETE RESTRICT,
  source_id varchar NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  actor_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_type text NOT NULL,
  result text NOT NULL,
  config_revision varchar NOT NULL,
  verified_at timestamptz,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT observability_collector_connection_audit_event_chk
    CHECK (event_type IN ('configured','preflight')),
  CONSTRAINT observability_collector_connection_audit_result_chk
    CHECK (result IN ('blocked','passed','failed'))
);
CREATE INDEX IF NOT EXISTS observability_collector_connection_audits_source_created_idx
  ON observability_collector_connection_audits(source_id, created_at DESC);

-- A connection binds source organization, brand, and environment permanently.
-- This prevents a previously approved credential from being repointed at a
-- different tenant or environment by a later metadata update.
CREATE OR REPLACE FUNCTION observability_assert_collector_connection_binding()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source_org varchar;
  source_brand varchar;
  source_environment text;
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW.source_id IS DISTINCT FROM OLD.source_id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.brand_id IS DISTINCT FROM OLD.brand_id
    OR NEW.environment_scope IS DISTINCT FROM OLD.environment_scope
  ) THEN
    RAISE EXCEPTION 'observability collector source binding is immutable';
  END IF;
  SELECT organization_id, brand_id, environment_scope
    INTO source_org, source_brand, source_environment
    FROM data_sources WHERE id = NEW.source_id FOR SHARE;
  IF source_org IS NULL OR source_brand IS NULL OR source_environment IS NULL
     OR source_org IS DISTINCT FROM NEW.organization_id
     OR source_brand IS DISTINCT FROM NEW.brand_id
     OR source_environment IS DISTINCT FROM NEW.environment_scope THEN
    RAISE EXCEPTION 'observability collector connection must match a fully scoped source';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS observability_collector_connection_binding_guard
  ON observability_collector_connections;
CREATE TRIGGER observability_collector_connection_binding_guard
  BEFORE INSERT OR UPDATE ON observability_collector_connections
  FOR EACH ROW EXECUTE FUNCTION observability_assert_collector_connection_binding();

CREATE OR REPLACE FUNCTION observability_reject_connected_source_rebind()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.brand_id IS DISTINCT FROM OLD.brand_id
     OR NEW.environment_scope IS DISTINCT FROM OLD.environment_scope THEN
    IF EXISTS (SELECT 1 FROM observability_collector_connections WHERE source_id = OLD.id) THEN
      RAISE EXCEPTION 'source organization, brand, and environment are immutable after secure collector binding';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS observability_source_no_collector_rebind ON data_sources;
CREATE TRIGGER observability_source_no_collector_rebind
  BEFORE UPDATE ON data_sources
  FOR EACH ROW EXECUTE FUNCTION observability_reject_connected_source_rebind();