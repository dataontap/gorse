-- Task #858: extends the isolated migration workspace controlled-document
-- records with private-object lifecycle fields. The base table is created in
-- 0025_cohort_migration_workspace.sql. No document/content cascade is allowed.

ALTER TABLE migration_controlled_documents
  ADD COLUMN IF NOT EXISTS source_key text,
  ADD COLUMN IF NOT EXISTS private_object_key text,
  ADD COLUMN IF NOT EXISTS content_type text,
  ADD COLUMN IF NOT EXISTS lifecycle_status text NOT NULL DEFAULT 'registered',
  ADD COLUMN IF NOT EXISTS reviewed_by varchar REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamp,
  ADD COLUMN IF NOT EXISTS review_disposition text,
  ADD COLUMN IF NOT EXISTS retired_at timestamp;

CREATE UNIQUE INDEX IF NOT EXISTS migration_controlled_documents_source_version_uniq
  ON migration_controlled_documents(project_id, source_key, version)
  WHERE source_key IS NOT NULL;

ALTER TABLE migration_controlled_documents
  DROP CONSTRAINT IF EXISTS migration_controlled_documents_lifecycle_status_chk;
ALTER TABLE migration_controlled_documents
  ADD CONSTRAINT migration_controlled_documents_lifecycle_status_chk
  CHECK (lifecycle_status IN ('registered', 'under_review', 'approved', 'rejected', 'retired', 'missing'));

CREATE TABLE IF NOT EXISTS migration_sanitized_knowledge_reviews (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  controlled_document_id varchar NOT NULL
    REFERENCES migration_controlled_documents(id) ON DELETE RESTRICT,
  sanitized_artifact_reference text NOT NULL,
  sanitized_checksum_sha256 char(64) NOT NULL,
  approved_by varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  approved_at timestamp NOT NULL DEFAULT now(),
  revoked_at timestamp,
  CONSTRAINT migration_sanitized_knowledge_reviews_artifact_uniq
    UNIQUE (controlled_document_id, sanitized_artifact_reference),
  CONSTRAINT migration_sanitized_knowledge_reviews_checksum_chk
    CHECK (sanitized_checksum_sha256 ~ '^[a-f0-9]{64}$')
);

CREATE TABLE IF NOT EXISTS migration_controlled_document_audit (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  controlled_document_id varchar NOT NULL
    REFERENCES migration_controlled_documents(id) ON DELETE RESTRICT,
  actor_id varchar REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  request_fingerprint char(64),
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT migration_controlled_document_audit_action_chk
    CHECK (action IN (
      'registered', 'version_uploaded', 'metadata_viewed', 'version_reviewed',
      'sanitized_knowledge_approved', 'content_reviewed', 'retired'
    ))
);
CREATE INDEX IF NOT EXISTS migration_controlled_document_audit_document_idx
  ON migration_controlled_document_audit(controlled_document_id, created_at DESC);