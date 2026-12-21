-- Controlled ACP invitations. This policy and its caps are independent from
-- controlled activation. Operational records contain no email, token, account
-- status, or mail-provider detail.
CREATE TABLE IF NOT EXISTS acp_invitation_policies (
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

CREATE TABLE IF NOT EXISTS acp_invitation_requests (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  acp_api_key_id VARCHAR REFERENCES acp_api_keys(id) ON DELETE SET NULL,
  environment TEXT NOT NULL,
  target_digest TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK
    (outcome IN ('accepted','reused','denied','throttled')),
  organization_id VARCHAR,
  brand_id VARCHAR,
  delivery_state TEXT NOT NULL DEFAULT 'not_attempted' CHECK
    (delivery_state IN ('not_attempted','queued','sent','failed','skipped','throttled')),
  latency_ms INTEGER,
  completed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS organization_id VARCHAR;
ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS brand_id VARCHAR;
ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS delivery_state TEXT NOT NULL DEFAULT 'not_attempted';
ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS latency_ms INTEGER;
ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP;
CREATE INDEX IF NOT EXISTS acp_invitation_requests_caps_idx
  ON acp_invitation_requests(acp_api_key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS acp_invitation_requests_audit_idx
  ON acp_invitation_requests(created_at DESC, outcome);