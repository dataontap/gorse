-- Task #127: Audit trail for invite resends.
-- Resending currently rotates the token and extends expiry, but leaves no
-- record of who triggered it or how often. These columns mirror the existing
-- retracted_by_user_id / retracted_at pattern and are populated by
-- POST /api/admin/invites/:id/resend.

ALTER TABLE invites
  ADD COLUMN IF NOT EXISTS resend_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE invites
  ADD COLUMN IF NOT EXISTS last_resent_at TIMESTAMP;

ALTER TABLE invites
  ADD COLUMN IF NOT EXISTS last_resent_by_user_id VARCHAR
  REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE invites
  ADD COLUMN IF NOT EXISTS last_resent_by_name TEXT;
