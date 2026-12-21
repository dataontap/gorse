-- Task #836: durable, snapshot-pinned multi-system fulfillment work.
-- This does not replace OXIO. OXIO remains the canonical line provider until
-- an explicitly enabled target is represented by an operation below.
CREATE TABLE IF NOT EXISTS service_fulfillment_orders (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  subscription_id integer REFERENCES user_subscriptions(id) ON DELETE SET NULL,
  local_order_id integer REFERENCES orders(id) ON DELETE SET NULL,
  catalog_assignment_id varchar REFERENCES catalog_assignments(id) ON DELETE SET NULL,
  plan_id varchar REFERENCES plans(id) ON DELETE SET NULL,
  brand_id varchar REFERENCES brands(id) ON DELETE SET NULL,
  environment text NOT NULL CHECK (environment IN ('staging','production')),
  correlation_id text NOT NULL UNIQUE,
  idempotency_key text NOT NULL,
  order_kind text NOT NULL DEFAULT 'base_plan',
  status text NOT NULL DEFAULT 'acknowledged',
  commercial_revision_id varchar NOT NULL REFERENCES catalog_commercial_template_revisions(id) ON DELETE RESTRICT,
  technical_revision_id varchar NOT NULL REFERENCES catalog_technical_template_revisions(id) ON DELETE RESTRICT,
  compatibility_mapping_id varchar NOT NULL REFERENCES catalog_compatibility_mappings(id) ON DELETE RESTRICT,
  intent_snapshot jsonb NOT NULL,
  requested_resources jsonb NOT NULL DEFAULT '{}'::jsonb,
  confirmed_resources jsonb NOT NULL DEFAULT '{}'::jsonb,
  remediation_code text,
  remediation_message text,
  acknowledged_at timestamp NOT NULL DEFAULT now(),
  completed_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT service_fulfillment_orders_idempotency_uniq UNIQUE(user_id,idempotency_key),
  CONSTRAINT service_fulfillment_orders_status_chk CHECK (status IN
    ('acknowledged','in_progress','confirmed','partial','failed','cancelled','remediation_required','simulated'))
);
CREATE INDEX IF NOT EXISTS service_fulfillment_orders_subscription_idx
  ON service_fulfillment_orders(subscription_id, created_at DESC);
CREATE TABLE IF NOT EXISTS service_fulfillment_operations (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  fulfillment_order_id varchar NOT NULL REFERENCES service_fulfillment_orders(id) ON DELETE CASCADE,
  operation_key text NOT NULL,
  target text NOT NULL CHECK (target IN ('boss','direct_ocs','direct_hss','oxio')),
  status text NOT NULL DEFAULT 'acknowledged',
  dependency_keys jsonb NOT NULL DEFAULT '[]'::jsonb,
  setting_keys jsonb NOT NULL DEFAULT '[]'::jsonb,
  contract_version text,
  external_binding_id varchar REFERENCES catalog_external_bindings(id) ON DELETE SET NULL,
  external_operation_id text,
  idempotency_key text NOT NULL,
  request_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  confirmed_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  failure_code text,
  failure_message text,
  submitted_at timestamp,
  completed_at timestamp,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT service_fulfillment_operations_key_uniq UNIQUE(fulfillment_order_id,operation_key),
  CONSTRAINT service_fulfillment_operations_idempotency_uniq UNIQUE(fulfillment_order_id,idempotency_key),
  CONSTRAINT service_fulfillment_operations_status_chk CHECK (status IN
    ('acknowledged','in_progress','confirmed','partial','failed','cancelled','remediation_required','simulated'))
);
CREATE INDEX IF NOT EXISTS service_fulfillment_operations_external_idx
  ON service_fulfillment_operations(target, external_operation_id)
  WHERE external_operation_id IS NOT NULL;