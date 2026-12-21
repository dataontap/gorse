ALTER TABLE plans ADD COLUMN IF NOT EXISTS communications_routing jsonb;
CREATE TABLE IF NOT EXISTS communications_policy_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id),
  subscription_id integer NOT NULL REFERENCES user_subscriptions(id),
  line_id text NOT NULL,
  brand_id varchar NOT NULL REFERENCES brands(id),
  environment text NOT NULL CHECK (environment IN ('staging','production')),
  revision integer NOT NULL,
  pending_plan_id varchar UNIQUE REFERENCES plans(id),
  state text NOT NULL CHECK (state IN ('draft','pending_review','approved','provisioning','verified_active','failed','unknown','disabled')),
  requested jsonb NOT NULL,
  resolved jsonb NOT NULL,
  baseline_plan_id varchar NOT NULL,
  baseline_policy jsonb NOT NULL,
  diff jsonb NOT NULL,
  actor_id varchar NOT NULL REFERENCES users(id),
  assignment varchar REFERENCES users(id),
  reasons text NOT NULL DEFAULT 'Provider contract unverified; no network enforcement',
  review_note text,
  reviewed_by varchar REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  UNIQUE(user_id, subscription_id, line_id, brand_id, environment, revision)
);
CREATE TABLE IF NOT EXISTS communications_org_controls (
  organization_id varchar PRIMARY KEY REFERENCES organizations(id),
  revision integer NOT NULL DEFAULT 1,
  policies jsonb NOT NULL DEFAULT '[]',
  updated_by varchar NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS communications_reviewers (
  organization_id varchar NOT NULL REFERENCES organizations(id),
  user_id varchar NOT NULL REFERENCES users(id),
  assigned_by varchar NOT NULL REFERENCES users(id),
  PRIMARY KEY(organization_id,user_id)
);
CREATE TABLE IF NOT EXISTS communications_review_audit (
  id bigserial PRIMARY KEY,
  organization_id varchar NOT NULL,
  actor_id varchar NOT NULL REFERENCES users(id),
  history_id uuid,
  action text NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS communications_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  history_id uuid NOT NULL UNIQUE REFERENCES communications_policy_history(id),
  status text NOT NULL DEFAULT 'blocked',
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS communications_review_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id),
  subscription_id integer NOT NULL REFERENCES user_subscriptions(id),
  line_id text NOT NULL,
  brand_id varchar NOT NULL REFERENCES brands(id),
  environment text NOT NULL,
  synthetic boolean NOT NULL DEFAULT true CHECK (synthetic=true),
  source_id text NOT NULL DEFAULT 'synthetic-fixture-v1',
  evidence jsonb NOT NULL,
  reason text NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','needs_context','dismissed','escalated')),
  assignment varchar REFERENCES users(id),
  resolution text,
  reviewed_by varchar REFERENCES users(id),
  legal_hold boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id,subscription_id,line_id,brand_id,environment,source_id)
);
