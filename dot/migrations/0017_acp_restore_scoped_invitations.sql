-- Compensate for the previously deployed singleton invitation policy. A former
-- global policy is never treated as authorization for an unknown organization
-- or brand: retain its non-secret operational values only in disabled rows.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'acp_invitation_policies'
      AND column_name = 'id'
  ) THEN
    ALTER TABLE acp_invitation_policies RENAME TO acp_invitation_policies_global_legacy;
    CREATE TABLE acp_invitation_policies (
      environment TEXT PRIMARY KEY,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      organization_id VARCHAR REFERENCES organizations(id) ON DELETE RESTRICT,
      brand_id VARCHAR REFERENCES brands(id) ON DELETE RESTRICT,
      expires_in_hours INTEGER NOT NULL DEFAULT 24 CHECK (expires_in_hours BETWEEN 1 AND 720),
      per_key_hourly_cap INTEGER NOT NULL DEFAULT 0 CHECK (per_key_hourly_cap >= 0),
      per_key_daily_cap INTEGER NOT NULL DEFAULT 0 CHECK (per_key_daily_cap >= 0),
      updated_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
    INSERT INTO acp_invitation_policies
      (environment, enabled, expires_in_hours, per_key_hourly_cap, per_key_daily_cap,
       updated_by, created_at, updated_at)
    SELECT environment, FALSE, expires_in_hours, per_key_hourly_cap, per_key_daily_cap,
           updated_by, created_at, updated_at
    FROM acp_invitation_policies_global_legacy
    CROSS JOIN (VALUES ('staging'::TEXT), ('production'::TEXT)) AS env(environment)
    WHERE id = 'global'
    ON CONFLICT (environment) DO NOTHING;
    DROP TABLE acp_invitation_policies_global_legacy;
  END IF;
END $$;

ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS environment TEXT;
ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS organization_id VARCHAR;
ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS brand_id VARCHAR;
-- Legacy audit rows have no trustworthy scope. Preserve history as explicitly
-- unscoped records rather than inventing an organization or brand.
UPDATE acp_invitation_requests SET environment = 'legacy_unscoped' WHERE environment IS NULL;
ALTER TABLE acp_invitation_requests ALTER COLUMN environment SET NOT NULL;