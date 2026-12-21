-- Task #837: durable, tenant-scoped bounded integrity coverage cursor.
CREATE TABLE IF NOT EXISTS catalog_fulfillment_integrity_checkpoints (
  brand_id varchar NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('staging','production')),
  cursor_commercial_revision_id varchar
    REFERENCES catalog_commercial_template_revisions(id) ON DELETE SET NULL,
  generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
  last_completed_at timestamp,
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_fulfillment_integrity_checkpoint_uniq UNIQUE(brand_id, environment)
);