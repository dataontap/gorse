// Startup DDL for the managed Clerk identity mapping. Idempotent; executed by
// runStartupMigrations() and folded into the startup-migration hash so any
// edit here re-runs the self-healing pass on the next boot.
//
// Design (see docs/auth-clerk-cutover.md):
//   * auth_identities    — durable (issuer, subject) → users.id binding.
//   * auth_signin_cohort — explicit legacy population allowed to claim their
//                          existing account on first verified sign-in.
// Both tables reference users.id so deleting an application user removes its
// bindings; nothing here ever deletes or recreates application users.
export const CLERK_AUTH_DDL: string[] = [
  `CREATE TABLE IF NOT EXISTS auth_identities (
     id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
     provider TEXT NOT NULL DEFAULT 'clerk',
     issuer TEXT NOT NULL,
     subject TEXT NOT NULL,
     user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     verified_email TEXT,
     linked_via TEXT NOT NULL,
     linked_by_user_id VARCHAR,
     linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     last_seen_at TIMESTAMPTZ,
     revoked_at TIMESTAMPTZ,
     revoked_reason TEXT,
     CONSTRAINT auth_identities_issuer_subject_key UNIQUE (issuer, subject),
     CONSTRAINT auth_identities_linked_via_check
       CHECK (linked_via IN ('first_login','invite','owner_relink','migration'))
   )`,
  `CREATE INDEX IF NOT EXISTS auth_identities_user_id_idx ON auth_identities(user_id)`,
  // One ACTIVE binding per (issuer, user). Revoked rows stay as history.
  `CREATE UNIQUE INDEX IF NOT EXISTS auth_identities_active_user_key
     ON auth_identities(issuer, user_id) WHERE revoked_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS auth_signin_cohort (
     issuer TEXT NOT NULL,
     user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     email_lower TEXT NOT NULL,
     enrolled_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     enrolled_by TEXT NOT NULL,
     claimed_at TIMESTAMPTZ,
     withdrawn_at TIMESTAMPTZ,
     withdrawn_reason TEXT,
     PRIMARY KEY (issuer, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS auth_signin_cohort_email_idx ON auth_signin_cohort(issuer, email_lower)`,
];
// Note: app-context sessions (connect-pg-simple "session" table, which ships
// its own expiry index) are bound to the authenticated Clerk user + session by
// server/clerk-auth.ts. Legacy Passport sessions carry no binding and are
// therefore never honoured again after cutover.
