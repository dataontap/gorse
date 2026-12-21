-- Task #122: Invite-only auth lockdown.
-- Idempotent housekeeping for existing deployments. Safe to re-run.

-- 1. Add `users.enabled` so the OAuth callback can refuse disabled accounts.
--    Defaults to TRUE so all existing users keep authenticating normally.
ALTER TABLE users ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE;


-- 2. Allow `owner` as a valid invite role.
--    The `invites.role` column is plain text (no DB-level CHECK constraint
--    in our Drizzle schema), but if a previous deployment introduced one
--    named `invites_role_check` we drop it so application-level Zod
--    validation is the single source of truth.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
     WHERE table_name = 'invites' AND constraint_name = 'invites_role_check'
  ) THEN
    ALTER TABLE invites DROP CONSTRAINT invites_role_check;
  END IF;
END$$;
