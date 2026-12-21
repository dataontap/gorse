-- Cross-instance claim/backoff stamp for view-triggered OXIO background line
-- refreshes ("do not attempt again before this time"). Claimed atomically
-- (conditional UPDATE) before any OXIO call so replicas never double-refresh
-- the same user. Mirrored by the self-healing startup migration in
-- server/index.ts.
ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_refresh_not_before TIMESTAMP;
