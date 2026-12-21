-- Task #193: Partner role for wholesale customers.
--
-- 1. Add `users.organization_id` so a Partner user is scoped to exactly one
--    organization. The org-scope is what every /api/admin/* endpoint that a
--    partner can hit is filtered against. Nullable for non-partners; ON
--    DELETE SET NULL so removing an org does not cascade-delete the user.
-- 2. The `users.role` column already accepts free text; no enum migration
--    is required for the new "partner" value. Existing checks that branch
--    on owner/admin/agent/user remain unchanged.
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "organization_id" varchar
  REFERENCES "organizations"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "users_organization_id_idx"
  ON "users" ("organization_id");
