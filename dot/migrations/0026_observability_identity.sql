-- Task #859: protected canonical identity attribution.
-- This is deliberately independent of rollout/workflow and cohort tables.
-- An observation source may carry an opaque subject reference, but it never
-- establishes subscriber ownership; only the canonical catalog crosswalk does.

CREATE TABLE IF NOT EXISTS observability_identity_source_authorizers (
  source_id varchar PRIMARY KEY REFERENCES data_sources(id) ON DELETE RESTRICT,
  source_authorizer_id text NOT NULL,
  provenance text NOT NULL,
  registered_by_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  registered_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz,
  CONSTRAINT observability_identity_source_authorizer_id_chk
    CHECK (source_authorizer_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  CONSTRAINT observability_identity_source_authorizer_provenance_chk
    CHECK (length(provenance) BETWEEN 1 AND 300)
);

CREATE TABLE IF NOT EXISTS observability_identity_crosswalks (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id varchar NOT NULL REFERENCES data_sources(id) ON DELETE RESTRICT,
  -- Opaque, source-scoped reference only. It is not an upstream user ID.
  source_subject_reference text NOT NULL,
  source_authorizer_id text NOT NULL,
  canonical_account_id varchar NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  canonical_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  canonical_line_assignment_id varchar NOT NULL REFERENCES catalog_assignments(id) ON DELETE RESTRICT,
  canonical_subscription_id integer NOT NULL REFERENCES user_subscriptions(id) ON DELETE RESTRICT,
  canonical_brand_id varchar NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  environment text NOT NULL,
  attribution_status text NOT NULL DEFAULT 'verified',
  provenance text NOT NULL,
  verified_at timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  last_observed_at timestamptz,
  registered_by_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT observability_identity_crosswalk_source_subject_uniq
    UNIQUE(source_id, source_subject_reference),
  CONSTRAINT observability_identity_crosswalk_subject_ref_chk
    CHECK (source_subject_reference ~ '^crosswalk:[A-Za-z0-9_.-]{1,160}$'),
  CONSTRAINT observability_identity_crosswalk_authorizer_chk
    CHECK (source_authorizer_id ~ '^[A-Za-z0-9_.:-]{1,160}$'),
  CONSTRAINT observability_identity_crosswalk_environment_chk
    CHECK (length(environment) BETWEEN 1 AND 80),
  CONSTRAINT observability_identity_crosswalk_status_chk
    CHECK (attribution_status IN ('verified','stale','unknown','revoked')),
  CONSTRAINT observability_identity_crosswalk_provenance_chk
    CHECK (length(provenance) BETWEEN 1 AND 300),
  CONSTRAINT observability_identity_crosswalk_validity_chk
    CHECK (valid_until > verified_at)
);

CREATE INDEX IF NOT EXISTS observability_identity_crosswalk_scope_idx
  ON observability_identity_crosswalks
  (source_id, canonical_account_id, canonical_brand_id, environment, valid_until);

-- Ownership-bearing columns are append-only. An operator can retire a
-- crosswalk by changing its status, but cannot repoint an opaque reference at
-- another subscriber, account, line, brand, or environment.
CREATE OR REPLACE FUNCTION observability_reject_identity_crosswalk_repoint()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.source_id IS DISTINCT FROM OLD.source_id
     OR NEW.source_subject_reference IS DISTINCT FROM OLD.source_subject_reference
     OR NEW.source_authorizer_id IS DISTINCT FROM OLD.source_authorizer_id
     OR NEW.canonical_account_id IS DISTINCT FROM OLD.canonical_account_id
     OR NEW.canonical_user_id IS DISTINCT FROM OLD.canonical_user_id
     OR NEW.canonical_line_assignment_id IS DISTINCT FROM OLD.canonical_line_assignment_id
     OR NEW.canonical_subscription_id IS DISTINCT FROM OLD.canonical_subscription_id
     OR NEW.canonical_brand_id IS DISTINCT FROM OLD.canonical_brand_id
     OR NEW.environment IS DISTINCT FROM OLD.environment
     OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
     OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
     OR NEW.provenance IS DISTINCT FROM OLD.provenance
     OR NEW.registered_by_user_id IS DISTINCT FROM OLD.registered_by_user_id THEN
    RAISE EXCEPTION 'observability identity crosswalk ownership is immutable';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS observability_identity_crosswalk_no_repoint
  ON observability_identity_crosswalks;
CREATE TRIGGER observability_identity_crosswalk_no_repoint
  BEFORE UPDATE ON observability_identity_crosswalks
  FOR EACH ROW EXECUTE FUNCTION observability_reject_identity_crosswalk_repoint();