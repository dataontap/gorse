-- Task #202: Scope Business Plans to each wholesale partner.
--
-- Adds an organization (and optional brand) tag to each business plan so the
-- Partner role only sees its own org's plans, while admin/owner still see
-- everything. The route handlers in /api/business-plans filter on
-- `organization_id` for partners and force the column to the partner's org
-- on create/update.
ALTER TABLE "business_plans"
  ADD COLUMN IF NOT EXISTS "organization_id" varchar
  REFERENCES "organizations"("id") ON DELETE CASCADE;

ALTER TABLE "business_plans"
  ADD COLUMN IF NOT EXISTS "brand_id" varchar
  REFERENCES "brands"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "business_plans_organization_id_idx"
  ON "business_plans" ("organization_id");

CREATE INDEX IF NOT EXISTS "business_plans_brand_id_idx"
  ON "business_plans" ("brand_id");

-- Backfill: assign every un-scoped legacy plan to the canonical "house"
-- organization (the oldest row in `organizations`). This is a deliberate
-- best-effort attribution because `business_plans` has no `created_by`
-- column, so a per-row "who created this" lookup is impossible.
--
-- For a single-tenant install we prefer the unique brand-owning org
-- (it is by definition the only possible owner). Otherwise we fall back
-- to the oldest org (typically the platform owner / OXIO).
--
-- This is non-destructive because the admin business-planning editor
-- now exposes Organization + Brand selectors (admin/owner only) and
-- the PUT /api/business-plans/:id route accepts `organizationId`. So
-- if a partner-created plan got attributed to the wrong org, an admin
-- can reassign it in-app via the editor without any DB surgery.
--
-- Idempotent: only touches rows that are still NULL. No-op when no
-- organizations exist yet.
DO $$
DECLARE
  brand_orgs INT;
  target_org VARCHAR;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM organizations) THEN
    RETURN;
  END IF;

  SELECT COUNT(DISTINCT organization_id) INTO brand_orgs
    FROM brands WHERE organization_id IS NOT NULL;

  IF brand_orgs = 1 THEN
    SELECT DISTINCT organization_id INTO target_org
      FROM brands WHERE organization_id IS NOT NULL LIMIT 1;
  ELSE
    SELECT id INTO target_org
      FROM organizations ORDER BY created_at ASC NULLS LAST LIMIT 1;
  END IF;

  IF target_org IS NOT NULL THEN
    UPDATE business_plans
       SET organization_id = target_org
     WHERE organization_id IS NULL;
  END IF;
END $$;
