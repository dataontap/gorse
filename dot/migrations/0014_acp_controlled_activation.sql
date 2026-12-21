-- Controlled ChatGPT line activation. Policy is default-off and
-- request/audit records contain no request body, email, credential, or carrier
-- activation material.
CREATE TABLE IF NOT EXISTS acp_activation_policies (
  environment TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  organization_id VARCHAR REFERENCES organizations(id) ON DELETE SET NULL,
  brand_id VARCHAR REFERENCES brands(id) ON DELETE SET NULL,
  allowed_profile_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  per_key_hourly_cap INTEGER NOT NULL DEFAULT 0 CHECK (per_key_hourly_cap >= 0),
  per_key_daily_cap INTEGER NOT NULL DEFAULT 0 CHECK (per_key_daily_cap >= 0),
  revision INTEGER NOT NULL DEFAULT 0,
  production_approved_at TIMESTAMP,
  production_approved_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  updated_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS acp_activation_approval_challenges (
  id VARCHAR PRIMARY KEY,
  actor_user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  policy_hash TEXT NOT NULL,
  policy_revision INTEGER NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  consumed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
ALTER TABLE acp_activation_policies ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE acp_activation_approval_challenges ADD COLUMN IF NOT EXISTS policy_revision INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS acp_activation_approval_challenges_expiry_idx
  ON acp_activation_approval_challenges(expires_at);

CREATE TABLE IF NOT EXISTS acp_activation_requests (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  acp_api_key_id VARCHAR NOT NULL REFERENCES acp_api_keys(id) ON DELETE RESTRICT,
  request_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  environment TEXT NOT NULL,
  target_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  profile_id VARCHAR,
  checkout_id VARCHAR,
  subscription_id INTEGER,
  outcome TEXT NOT NULL DEFAULT 'processing'
    CHECK (outcome IN ('processing','completed','denied','throttled','upstream_failure')),
  status_code INTEGER,
  error_code TEXT,
  latency_ms INTEGER,
  completed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT acp_activation_key_request_uniq UNIQUE (acp_api_key_id, request_key)
);
CREATE INDEX IF NOT EXISTS acp_activation_requests_caps_idx
  ON acp_activation_requests(acp_api_key_id, created_at DESC);

CREATE TABLE IF NOT EXISTS acp_activation_audits (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  activation_request_id VARCHAR REFERENCES acp_activation_requests(id) ON DELETE SET NULL,
  acp_api_key_id VARCHAR REFERENCES acp_api_keys(id) ON DELETE SET NULL,
  target_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  environment TEXT NOT NULL,
  profile_id VARCHAR,
  outcome TEXT NOT NULL
    CHECK (outcome IN ('completed','denied','throttled','duplicate','upstream_failure')),
  status_code INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS acp_activation_audits_stats_idx
  ON acp_activation_audits(created_at DESC, outcome);