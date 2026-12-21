-- Task 808: private, resource-bound OAuth credentials for the production MCP.
CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
  id varchar PRIMARY KEY, owner_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  acp_api_key_id varchar NOT NULL REFERENCES acp_api_keys(id) ON DELETE RESTRICT,
  name text NOT NULL, redirect_uris jsonb NOT NULL DEFAULT '[]', scopes jsonb NOT NULL DEFAULT '[]',
  organization_id varchar REFERENCES organizations(id) ON DELETE SET NULL,
  brand_id varchar REFERENCES brands(id) ON DELETE SET NULL, secret_hash text,
  is_active boolean NOT NULL DEFAULT true, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mcp_oauth_authorization_codes (
  id varchar PRIMARY KEY, code_hash text NOT NULL UNIQUE, client_id varchar NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE, resource text NOT NULL,
  redirect_uri text NOT NULL, scope text NOT NULL, code_challenge text NOT NULL,
  expires_at timestamp NOT NULL, consumed_at timestamp, created_at timestamp NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mcp_oauth_access_tokens (
  id varchar PRIMARY KEY, token_hash text NOT NULL UNIQUE, client_id varchar NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE,
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE, resource text NOT NULL,
  scope text NOT NULL, expires_at timestamp NOT NULL, revoked_at timestamp, created_at timestamp NOT NULL DEFAULT now(), last_used_at timestamp
);
CREATE TABLE IF NOT EXISTS mcp_tool_audits (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), client_id varchar REFERENCES mcp_oauth_clients(id) ON DELETE SET NULL,
  user_id varchar REFERENCES users(id) ON DELETE SET NULL, organization_id varchar REFERENCES organizations(id) ON DELETE SET NULL,
  brand_id varchar REFERENCES brands(id) ON DELETE SET NULL, tool text NOT NULL, outcome text NOT NULL,
  status_code integer NOT NULL, latency_ms integer NOT NULL, target_digest text,
  created_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_oauth_codes_hash_idx ON mcp_oauth_authorization_codes(code_hash);
CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_hash_idx ON mcp_oauth_access_tokens(token_hash);
CREATE INDEX IF NOT EXISTS mcp_oauth_clients_owner_idx ON mcp_oauth_clients(owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mcp_oauth_codes_client_idx ON mcp_oauth_authorization_codes(client_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_client_idx ON mcp_oauth_access_tokens(client_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS mcp_tool_audits_client_idx ON mcp_tool_audits(client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS mcp_tool_audits_target_idx ON mcp_tool_audits(client_id, tool, target_digest, created_at DESC);
CREATE INDEX IF NOT EXISTS mcp_tool_audits_created_idx ON mcp_tool_audits(created_at DESC);