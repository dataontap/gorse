-- Additive source/history guards. No migration-consumer tables are referenced.
-- All collection and identity inserts lock the parent source so registration,
-- ingestion and source scope changes cannot race past one another.
UPDATE data_sources source SET observability_managed = TRUE
WHERE NOT source.observability_managed AND (
  source.restricted_source OR source.source_purpose IS NOT NULL
  OR source.metadata->>'registryManaged' = 'true'
  OR EXISTS (SELECT 1 FROM observability_observations WHERE source_id = source.id)
  OR EXISTS (SELECT 1 FROM observability_identity_source_authorizers WHERE source_id = source.id)
  OR EXISTS (SELECT 1 FROM observability_identity_crosswalks WHERE source_id = source.id)
  OR EXISTS (SELECT 1 FROM observability_collector_connections WHERE source_id = source.id)
  OR EXISTS (SELECT 1 FROM observability_collection_jobs WHERE source_id = source.id)
  OR EXISTS (SELECT 1 FROM observability_collector_events WHERE source_id = source.id)
);

CREATE OR REPLACE FUNCTION observability_lock_source_history_insert()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_row data_sources%ROWTYPE;
BEGIN
  -- Claim the namespace under the same row lock as the history insertion.
  -- Generic CRUD must acquire that lock before checking its unmanaged scope.
  UPDATE data_sources SET observability_managed = TRUE
    WHERE id = NEW.source_id AND NOT observability_managed;
  IF TG_TABLE_NAME IN ('observability_identity_source_authorizers', 'observability_identity_crosswalks') THEN
    SELECT * INTO source_row FROM data_sources WHERE id = NEW.source_id FOR UPDATE;
  ELSE
    SELECT * INTO source_row FROM data_sources WHERE id = NEW.source_id FOR SHARE;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Observability source is unavailable'; END IF;
  IF TG_TABLE_NAME = 'observability_observations' THEN
    IF NEW.organization_id IS DISTINCT FROM source_row.organization_id
       OR NEW.brand_id IS DISTINCT FROM source_row.brand_id
       OR NEW.environment IS DISTINCT FROM source_row.environment_scope THEN
      RAISE EXCEPTION 'Observation scope differs from its registered source';
    END IF;
  ELSIF TG_TABLE_NAME = 'observability_identity_crosswalks' THEN
    IF NEW.canonical_account_id IS DISTINCT FROM source_row.organization_id
       OR NEW.canonical_brand_id IS DISTINCT FROM source_row.brand_id
       OR NEW.environment IS DISTINCT FROM source_row.environment_scope THEN
      RAISE EXCEPTION 'Identity attribution scope differs from its registered source';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'observability_observations',
    'observability_identity_source_authorizers',
    'observability_identity_crosswalks',
    'observability_collector_connections',
    'observability_collection_jobs',
    'observability_collector_events'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS observability_lock_source_insert ON %I', relation_name);
    EXECUTE format(
      'CREATE TRIGGER observability_lock_source_insert BEFORE INSERT ON %I
       FOR EACH ROW EXECUTE FUNCTION observability_lock_source_history_insert()', relation_name);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION observability_guard_source_history_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.observability_managed AND NOT NEW.observability_managed THEN
    RAISE EXCEPTION 'Observability management cannot be removed from a source';
  END IF;
  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.brand_id IS DISTINCT FROM OLD.brand_id
     OR NEW.environment_scope IS DISTINCT FROM OLD.environment_scope
     OR NEW.upstream_feed_id IS DISTINCT FROM OLD.upstream_feed_id
     OR NEW.upstream_signal_id IS DISTINCT FROM OLD.upstream_signal_id
     OR NEW.collection_method IS DISTINCT FROM OLD.collection_method
     OR (OLD.restricted_source AND NOT NEW.restricted_source) THEN
    IF EXISTS (SELECT 1 FROM observability_observations WHERE source_id = OLD.id)
       OR EXISTS (SELECT 1 FROM observability_identity_source_authorizers WHERE source_id = OLD.id)
       OR EXISTS (SELECT 1 FROM observability_identity_crosswalks WHERE source_id = OLD.id)
       OR EXISTS (SELECT 1 FROM observability_collector_connections WHERE source_id = OLD.id)
       OR EXISTS (SELECT 1 FROM observability_collection_jobs WHERE source_id = OLD.id)
       OR EXISTS (SELECT 1 FROM observability_collector_events WHERE source_id = OLD.id) THEN
      RAISE EXCEPTION 'Source scope and restricted history cannot be rebound; register a new source';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS observability_source_history_scope ON data_sources;
CREATE TRIGGER observability_source_history_scope
  BEFORE UPDATE ON data_sources FOR EACH ROW
  EXECUTE FUNCTION observability_guard_source_history_scope();

-- Authorizer IDs are part of the canonical crosswalk binding. A source may
-- correct metadata, but it cannot switch authorization namespace once
-- protected references or protected observations have been retained.
CREATE OR REPLACE FUNCTION observability_guard_source_authorizer_binding()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE binding_source_id varchar;
BEGIN
  binding_source_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.source_id ELSE NEW.source_id END;
  PERFORM 1 FROM data_sources WHERE id = binding_source_id FOR UPDATE;
  IF (
       TG_OP = 'INSERT'
       OR TG_OP = 'DELETE'
       OR NEW.source_authorizer_id IS DISTINCT FROM OLD.source_authorizer_id
     )
     AND (
       EXISTS (
         SELECT 1 FROM observability_identity_crosswalks
          WHERE source_id = binding_source_id
       )
       OR EXISTS (
         SELECT 1 FROM observability_observations
          WHERE source_id = binding_source_id
            AND protected_subject_reference IS NOT NULL
       )
     ) THEN
    RAISE EXCEPTION
      'Source membership authorizer is immutable after protected identity or observation history; register a new source';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS observability_source_authorizer_binding_immutable
  ON observability_identity_source_authorizers;
CREATE TRIGGER observability_source_authorizer_binding_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON observability_identity_source_authorizers
  FOR EACH ROW EXECUTE FUNCTION observability_guard_source_authorizer_binding();

CREATE OR REPLACE FUNCTION observability_immutable_evidence()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Evidence snapshots are immutable';
END $$;
DROP TRIGGER IF EXISTS observability_evidence_immutable ON observability_evidence_snapshots;
CREATE TRIGGER observability_evidence_immutable
  BEFORE UPDATE OR DELETE ON observability_evidence_snapshots
  FOR EACH ROW EXECUTE FUNCTION observability_immutable_evidence();