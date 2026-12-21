-- Archive staging-era OXIO end-user IDs alongside the active (production) ID.
-- The active users.oxio_end_user_id column now only ever holds IDs minted
-- against the currently configured OXIO environment; staging IDs moved to the
-- archive column remain queryable history. Mirrored by the self-healing
-- startup migration in server/index.ts.
ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_staging_end_user_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_staging_archived_at TIMESTAMP;
