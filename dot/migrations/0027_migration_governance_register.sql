-- Task #858: Owner-only, planning-only migration governance register.
-- These records describe unresolved dependencies and runbooks; they do not
-- configure adapters, routing, network services, cohorts, or provider writes.

CREATE TABLE IF NOT EXISTS migration_governance_entries (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  section text NOT NULL CHECK (section IN (
    'dependency', 'open_decision', 'lifecycle_ownership', 'staged_runbook',
    'pre_cutover_cleanup', 'post_cutover_compensation', 'irreversible_boundary'
  )),
  entry_key text NOT NULL CHECK (entry_key ~ '^[a-z0-9][a-z0-9_-]{1,119}$'),
  title text NOT NULL,
  status text NOT NULL CHECK (status IN (
    'unresolved', 'proposed', 'verified', 'blocked', 'not_started', 'in_progress', 'complete'
  )),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by varchar REFERENCES users(id) ON DELETE SET NULL,
  updated_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_governance_entry_uniq UNIQUE(project_id, section, entry_key)
);
CREATE INDEX IF NOT EXISTS migration_governance_entries_project_section_idx
  ON migration_governance_entries(project_id, section, created_at);

-- A full entry snapshot is appended on creation and each Owner edit. It is
-- deliberately independent of the mutable current entry so recovery/audit
-- evidence is retained without allowing history rewrites.
CREATE TABLE IF NOT EXISTS migration_governance_entry_history (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id varchar NOT NULL REFERENCES migration_governance_entries(id) ON DELETE RESTRICT,
  project_id varchar NOT NULL REFERENCES migration_projects(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  action text NOT NULL CHECK (action IN ('created', 'updated')),
  section text NOT NULL,
  entry_key text NOT NULL,
  title text NOT NULL,
  status text NOT NULL,
  payload jsonb NOT NULL,
  changed_by varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_governance_history_version_uniq UNIQUE(entry_id, version)
);
CREATE INDEX IF NOT EXISTS migration_governance_history_entry_idx
  ON migration_governance_entry_history(entry_id, version DESC);

CREATE OR REPLACE FUNCTION reject_migration_governance_history_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'migration governance history is immutable';
END; $$;
DROP TRIGGER IF EXISTS migration_governance_history_immutable ON migration_governance_entry_history;
CREATE TRIGGER migration_governance_history_immutable
BEFORE UPDATE OR DELETE ON migration_governance_entry_history
FOR EACH ROW EXECUTE FUNCTION reject_migration_governance_history_mutation();