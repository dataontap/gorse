ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider_environment TEXT;
ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider_line_key TEXT;
ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider_event_key TEXT;
ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider_payload JSONB;

-- Rows written by the retired report importer used the generic `oxio`
-- provider. Keep them for audit/history, but move only rows with the complete
-- report signature out of the live line-endpoint namespace. A partial payload
-- remains in its original namespace rather than being guessed or rewritten.
UPDATE usage_records AS legacy
SET provider = 'oxio-data-share'
WHERE legacy.provider = 'oxio'
  AND legacy.provider_payload IS NOT NULL
  AND legacy.provider_payload ?& ARRAY['lineId', 'consumptionDate', 'isBalanceDeducted']
  AND jsonb_typeof(legacy.provider_payload->'lineId') = 'string'
  AND jsonb_typeof(legacy.provider_payload->'consumptionDate') = 'string'
  AND jsonb_typeof(legacy.provider_payload->'isBalanceDeducted') IN ('boolean', 'string')
  AND NULLIF(BTRIM(legacy.provider_payload->>'lineId'), '') IS NOT NULL
  AND NULLIF(BTRIM(legacy.provider_payload->>'consumptionDate'), '') IS NOT NULL
  AND (
    jsonb_typeof(legacy.provider_payload->'isBalanceDeducted') = 'boolean'
    OR LOWER(legacy.provider_payload->>'isBalanceDeducted') IN ('true', 'false')
  )
  AND NOT EXISTS (
    SELECT 1
    FROM usage_records AS existing
    WHERE existing.id <> legacy.id
      AND existing.provider = 'oxio-data-share'
      AND existing.provider_environment = legacy.provider_environment
      AND existing.provider_line_key = legacy.provider_line_key
      AND existing.provider_event_key = legacy.provider_event_key
  );

CREATE UNIQUE INDEX IF NOT EXISTS usage_records_provider_event_unique
  ON usage_records(provider, provider_environment, provider_line_key, provider_event_key)
  WHERE provider IS NOT NULL;

CREATE TABLE IF NOT EXISTS usage_sync_checkpoints (
  id SERIAL PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_environment TEXT NOT NULL,
  provider_line_id TEXT NOT NULL,
  user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subscription_id INTEGER NOT NULL REFERENCES user_subscriptions(id) ON DELETE CASCADE,
  cursor_time TIMESTAMP,
  last_success_at TIMESTAMP,
  direct_success_at TIMESTAMP,
  last_attempt_at TIMESTAMP,
  last_error TEXT,
  updated_at TIMESTAMP DEFAULT NOW()
);
ALTER TABLE usage_sync_checkpoints ADD COLUMN IF NOT EXISTS direct_success_at TIMESTAMP;

-- The retired report importer and the line endpoint shared the `oxio`
-- checkpoint namespace. Reset the ambiguous cursor once, but preserve the
-- provider, success/error evidence, and checkpoint row itself. The daily line
-- event identity is replay-safe, so this does not require deleting history.
CREATE TABLE IF NOT EXISTS oxio_usage_checkpoint_migrations (
  migration_key TEXT PRIMARY KEY,
  applied_at TIMESTAMP NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM oxio_usage_checkpoint_migrations
    WHERE migration_key = 'reset-ambiguous-cursors-v2'
  ) THEN
    UPDATE usage_sync_checkpoints
    SET cursor_time = NULL
    WHERE provider = 'oxio';
    INSERT INTO oxio_usage_checkpoint_migrations (migration_key)
    VALUES ('reset-ambiguous-cursors-v2');
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS usage_sync_checkpoints_provider_line_unique
  ON usage_sync_checkpoints(provider, provider_environment, provider_line_id);
CREATE INDEX IF NOT EXISTS usage_sync_checkpoints_owner_idx
  ON usage_sync_checkpoints(user_id, subscription_id);