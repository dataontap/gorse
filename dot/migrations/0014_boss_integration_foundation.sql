-- Task #792: durable BOSS integration/orchestration foundation.
-- Existing users/service_profiles and subscriber line fields remain canonical.
CREATE TABLE IF NOT EXISTS user_service_template_assignments (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service_profile_id VARCHAR NOT NULL REFERENCES service_profiles(id) ON DELETE RESTRICT,
  source TEXT NOT NULL DEFAULT 'system', reason TEXT, external_template_id TEXT,
  template_version TEXT, configuration_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  revision INTEGER NOT NULL DEFAULT 1, effective_at TIMESTAMP NOT NULL DEFAULT NOW(),
  assigned_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT user_service_template_assignments_user_uniq UNIQUE (user_id),
  CONSTRAINT user_service_template_assignments_revision_chk CHECK (revision > 0)
);
CREATE INDEX IF NOT EXISTS user_service_template_assignments_profile_idx
  ON user_service_template_assignments(service_profile_id);

CREATE TABLE IF NOT EXISTS user_service_template_assignment_history (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id VARCHAR NOT NULL REFERENCES user_service_template_assignments(id) ON DELETE CASCADE,
  user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service_profile_id VARCHAR NOT NULL REFERENCES service_profiles(id) ON DELETE RESTRICT,
  previous_service_profile_id VARCHAR REFERENCES service_profiles(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL, action TEXT NOT NULL DEFAULT 'assigned',
  source TEXT NOT NULL DEFAULT 'system', reason TEXT, external_template_id TEXT,
  template_version TEXT, configuration_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  changed_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  effective_at TIMESTAMP NOT NULL DEFAULT NOW(), metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT user_service_template_assignment_history_revision_uniq UNIQUE (assignment_id, revision),
  CONSTRAINT user_service_template_assignment_history_revision_chk CHECK (revision > 0)
);
CREATE INDEX IF NOT EXISTS user_service_template_assignment_history_user_idx
  ON user_service_template_assignment_history(user_id, created_at);

CREATE TABLE IF NOT EXISTS boss_brand_configs (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'production',
  rollout_stage TEXT NOT NULL DEFAULT 'simulation', external_brand_id TEXT,
  catalog_sync_enabled BOOLEAN NOT NULL DEFAULT false,
  order_submission_enabled BOOLEAN NOT NULL DEFAULT false,
  callback_processing_enabled BOOLEAN NOT NULL DEFAULT false,
  reconciliation_enabled BOOLEAN NOT NULL DEFAULT false,
  config JSONB NOT NULL DEFAULT '{}'::jsonb, last_catalog_sync_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_brand_configs_brand_environment_uniq UNIQUE (brand_id, environment),
  CONSTRAINT boss_brand_configs_environment_chk CHECK (environment IN ('staging','production')),
  CONSTRAINT boss_brand_configs_rollout_stage_chk
    CHECK (rollout_stage IN ('simulation','staging_readonly','shadow','staging_writes','beta','cutover','killed'))
);

CREATE TABLE IF NOT EXISTS boss_catalog_offerings (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'production', external_offering_id TEXT NOT NULL,
  code TEXT NOT NULL, name TEXT NOT NULL, description TEXT,
  offering_type TEXT NOT NULL DEFAULT 'service', lifecycle_status TEXT NOT NULL DEFAULT 'active',
  source_state TEXT NOT NULL DEFAULT 'unavailable',
  version TEXT, service_profile_id VARCHAR REFERENCES service_profiles(id) ON DELETE SET NULL,
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb, source_updated_at TIMESTAMP,
  synced_at TIMESTAMP NOT NULL DEFAULT NOW(), fresh_until TIMESTAMP, content_hash TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_catalog_offerings_external_uniq UNIQUE (brand_id, environment, external_offering_id),
  CONSTRAINT boss_catalog_offerings_code_uniq UNIQUE (brand_id, environment, code),
  CONSTRAINT boss_catalog_offerings_environment_chk CHECK (environment IN ('staging','production')),
  CONSTRAINT boss_catalog_offerings_source_state_chk
    CHECK (source_state IN ('live','stale','unavailable','simulated'))
);
CREATE INDEX IF NOT EXISTS boss_catalog_offerings_status_idx
  ON boss_catalog_offerings(brand_id, environment, lifecycle_status);
CREATE INDEX IF NOT EXISTS boss_catalog_offerings_freshness_idx ON boss_catalog_offerings(fresh_until);

CREATE TABLE IF NOT EXISTS boss_catalog_offering_characteristics (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  offering_id VARCHAR NOT NULL REFERENCES boss_catalog_offerings(id) ON DELETE CASCADE,
  name TEXT NOT NULL, value_type TEXT NOT NULL DEFAULT 'string',
  value JSONB NOT NULL DEFAULT 'null'::jsonb, unit TEXT,
  is_required BOOLEAN NOT NULL DEFAULT false, sort_order INTEGER NOT NULL DEFAULT 0,
  source_updated_at TIMESTAMP, synced_at TIMESTAMP NOT NULL DEFAULT NOW(),
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_catalog_offering_characteristics_name_uniq UNIQUE (offering_id, name),
  CONSTRAINT boss_catalog_offering_characteristics_sort_chk CHECK (sort_order >= 0)
);

CREATE TABLE IF NOT EXISTS boss_service_orders (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'production',
  user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  profile_assignment_id VARCHAR REFERENCES user_service_template_assignments(id) ON DELETE SET NULL,
  profile_revision INTEGER,
  idempotency_key TEXT NOT NULL, order_type TEXT NOT NULL DEFAULT 'provision',
  status TEXT NOT NULL DEFAULT 'simulated',
  requested_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  correlation_id TEXT, external_id TEXT, transaction_id TEXT, external_order_id TEXT,
  requested_characteristics JSONB NOT NULL DEFAULT '{}'::jsonb,
  supporting_resources JSONB NOT NULL DEFAULT '[]'::jsonb,
  requested_state JSONB NOT NULL DEFAULT '{}'::jsonb,
  confirmed_state JSONB NOT NULL DEFAULT '{}'::jsonb,
  request_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  response_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  failure_code TEXT, failure_message TEXT, submitted_at TIMESTAMP, completed_at TIMESTAMP,
  last_polled_at TIMESTAMP, poll_attempt_count INTEGER NOT NULL DEFAULT 0, next_poll_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_service_orders_idempotency_uniq UNIQUE (brand_id, environment, idempotency_key),
  CONSTRAINT boss_service_orders_external_id_uniq UNIQUE (brand_id, environment, external_id),
  CONSTRAINT boss_service_orders_transaction_id_uniq UNIQUE (brand_id, environment, transaction_id),
  CONSTRAINT boss_service_orders_environment_chk CHECK (environment IN ('staging','production')),
  CONSTRAINT boss_service_orders_status_chk
    CHECK (status IN ('simulated','pending','in_progress','confirmed','failed','partial')),
  CONSTRAINT boss_service_orders_profile_revision_chk CHECK (profile_revision IS NULL OR profile_revision > 0),
  CONSTRAINT boss_service_orders_poll_attempt_count_chk CHECK (poll_attempt_count >= 0)
);
CREATE INDEX IF NOT EXISTS boss_service_orders_user_idx ON boss_service_orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS boss_service_orders_status_idx
  ON boss_service_orders(brand_id, environment, status, updated_at);

CREATE TABLE IF NOT EXISTS boss_service_order_items (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id VARCHAR NOT NULL REFERENCES boss_service_orders(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL, external_item_id TEXT, action TEXT NOT NULL DEFAULT 'add',
  offering_id VARCHAR REFERENCES boss_catalog_offerings(id) ON DELETE SET NULL,
  service_profile_id VARCHAR REFERENCES service_profiles(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending', quantity INTEGER NOT NULL DEFAULT 1,
  characteristics JSONB NOT NULL DEFAULT '{}'::jsonb,
  supporting_resources JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_service_order_items_line_uniq UNIQUE (order_id, line_number),
  CONSTRAINT boss_service_order_items_external_item_uniq UNIQUE (order_id, external_item_id),
  CONSTRAINT boss_service_order_items_line_chk CHECK (line_number > 0),
  CONSTRAINT boss_service_order_items_quantity_chk CHECK (quantity > 0),
  CONSTRAINT boss_service_order_items_status_chk
    CHECK (status IN ('simulated','pending','in_progress','confirmed','failed','partial'))
);

CREATE TABLE IF NOT EXISTS boss_service_order_status_history (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id VARCHAR NOT NULL REFERENCES boss_service_orders(id) ON DELETE CASCADE,
  status TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'internal', external_event_id TEXT,
  message TEXT, details JSONB NOT NULL DEFAULT '{}'::jsonb,
  occurred_at TIMESTAMP NOT NULL DEFAULT NOW(), created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_service_order_status_history_event_uniq UNIQUE (order_id, external_event_id),
  CONSTRAINT boss_service_order_status_history_status_chk
    CHECK (status IN ('simulated','pending','in_progress','confirmed','failed','partial'))
);
CREATE INDEX IF NOT EXISTS boss_service_order_status_history_order_idx
  ON boss_service_order_status_history(order_id, occurred_at);

CREATE TABLE IF NOT EXISTS boss_service_order_external_refs (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id VARCHAR NOT NULL REFERENCES boss_service_orders(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'boss', reference_type TEXT NOT NULL DEFAULT 'order',
  external_id TEXT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_service_order_external_refs_provider_uniq UNIQUE (provider, reference_type, external_id),
  CONSTRAINT boss_service_order_external_refs_order_uniq UNIQUE (order_id, provider, reference_type)
);

CREATE TABLE IF NOT EXISTS boss_resource_inventory (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'production', resource_type TEXT NOT NULL,
  external_resource_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'AVAILABLE',
  attributes JSONB NOT NULL DEFAULT '{}'::jsonb, source_updated_at TIMESTAMP,
  synced_at TIMESTAMP NOT NULL DEFAULT NOW(),
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_resource_inventory_owner_resource_uniq
    UNIQUE (brand_id, environment, resource_type, external_resource_id),
  CONSTRAINT boss_resource_inventory_owner_identity_uniq UNIQUE (id, brand_id, environment),
  CONSTRAINT boss_resource_inventory_environment_chk CHECK (environment IN ('staging','production')),
  CONSTRAINT boss_resource_inventory_status_chk
    CHECK (status IN ('AVAILABLE','RESERVED','ASSIGNED','QUARANTINED','RETIRED'))
);
CREATE INDEX IF NOT EXISTS boss_resource_inventory_availability_idx
  ON boss_resource_inventory(brand_id, environment, resource_type, status);

CREATE TABLE IF NOT EXISTS boss_resource_holds (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id VARCHAR NOT NULL,
  brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'production',
  user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  order_id VARCHAR REFERENCES boss_service_orders(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'HELD',
  held_until TIMESTAMP NOT NULL, released_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_resource_holds_idempotency_uniq UNIQUE (brand_id, environment, idempotency_key),
  CONSTRAINT boss_resource_holds_environment_chk CHECK (environment IN ('staging','production')),
  CONSTRAINT boss_resource_holds_status_chk CHECK (status IN ('HELD','CONSUMED','RELEASED','EXPIRED')),
  CONSTRAINT boss_resource_holds_owner_fk FOREIGN KEY (resource_id, brand_id, environment)
    REFERENCES boss_resource_inventory(id, brand_id, environment) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS boss_resource_holds_one_active_idx
  ON boss_resource_holds(resource_id) WHERE status = 'HELD';
CREATE INDEX IF NOT EXISTS boss_resource_holds_expiry_idx ON boss_resource_holds(status, held_until);

CREATE TABLE IF NOT EXISTS boss_callback_events (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'production', provider TEXT NOT NULL DEFAULT 'boss',
  external_event_id TEXT NOT NULL, event_type TEXT NOT NULL,
  correlation_id TEXT, transaction_id TEXT, external_order_id TEXT,
  user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
  order_id VARCHAR REFERENCES boss_service_orders(id) ON DELETE SET NULL,
  profile_revision INTEGER, safe_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload_hash TEXT, status TEXT NOT NULL DEFAULT 'received',
  attempt_count INTEGER NOT NULL DEFAULT 0, duplicate_count INTEGER NOT NULL DEFAULT 0,
  occurred_at TIMESTAMP, received_at TIMESTAMP NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMP, next_attempt_at TIMESTAMP, last_error TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_callback_events_dedup_uniq
    UNIQUE (brand_id, environment, provider, external_event_id),
  CONSTRAINT boss_callback_events_environment_chk CHECK (environment IN ('staging','production')),
  CONSTRAINT boss_callback_events_attempt_count_chk CHECK (attempt_count >= 0),
  CONSTRAINT boss_callback_events_duplicate_count_chk CHECK (duplicate_count >= 0),
  CONSTRAINT boss_callback_events_profile_revision_chk
    CHECK (profile_revision IS NULL OR profile_revision > 0),
  CONSTRAINT boss_callback_events_status_chk
    CHECK (status IN ('received','processing','processed','failed','ignored'))
);
CREATE INDEX IF NOT EXISTS boss_callback_events_processing_idx
  ON boss_callback_events(status, next_attempt_at);

CREATE TABLE IF NOT EXISTS boss_reconciliation_runs (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'production',
  source TEXT NOT NULL DEFAULT 'scheduled', status TEXT NOT NULL DEFAULT 'pending',
  started_at TIMESTAMP, completed_at TIMESTAMP,
  scanned_count INTEGER NOT NULL DEFAULT 0, drift_count INTEGER NOT NULL DEFAULT 0,
  error TEXT, created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_reconciliation_runs_environment_chk CHECK (environment IN ('staging','production')),
  CONSTRAINT boss_reconciliation_runs_status_chk
    CHECK (status IN ('pending','running','completed','failed','partial')),
  CONSTRAINT boss_reconciliation_runs_counts_chk CHECK (scanned_count >= 0 AND drift_count >= 0)
);
CREATE INDEX IF NOT EXISTS boss_reconciliation_runs_status_idx
  ON boss_reconciliation_runs(brand_id, environment, status, created_at);

CREATE TABLE IF NOT EXISTS boss_reconciliation_observations (
  id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  run_id VARCHAR REFERENCES boss_reconciliation_runs(id) ON DELETE SET NULL,
  environment TEXT NOT NULL DEFAULT 'production', source TEXT NOT NULL DEFAULT 'boss',
  observation_key TEXT NOT NULL,
  entity_type TEXT NOT NULL, internal_entity_id TEXT, external_entity_id TEXT,
  observation_type TEXT NOT NULL DEFAULT 'reconciliation',
  drift_type TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'warning',
  status TEXT NOT NULL DEFAULT 'open',
  internal_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  external_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  first_observed_at TIMESTAMP NOT NULL DEFAULT NOW(),
  last_observed_at TIMESTAMP NOT NULL DEFAULT NOW(), resolved_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  CONSTRAINT boss_reconciliation_observations_key_uniq
    UNIQUE (brand_id, environment, observation_key),
  CONSTRAINT boss_reconciliation_observations_environment_chk
    CHECK (environment IN ('staging','production')),
  CONSTRAINT boss_reconciliation_observations_type_chk
    CHECK (observation_type IN ('reconciliation','legacy_drift')),
  CONSTRAINT boss_reconciliation_observations_severity_chk
    CHECK (severity IN ('info','warning','error','critical')),
  CONSTRAINT boss_reconciliation_observations_status_chk
    CHECK (status IN ('open','acknowledged','resolved','ignored'))
);
CREATE INDEX IF NOT EXISTS boss_reconciliation_observations_open_idx
  ON boss_reconciliation_observations(brand_id, environment, status, severity, last_observed_at);