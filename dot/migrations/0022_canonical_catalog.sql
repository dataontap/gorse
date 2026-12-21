-- Task #834: revisioned commercial/technical catalog.
-- Legacy catalog tables remain in place and are backfilled into this model.
CREATE TABLE IF NOT EXISTS catalog_commercial_templates (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), stable_key text NOT NULL UNIQUE,
  legacy_template_id integer REFERENCES templates(id) ON DELETE SET NULL,
  name text NOT NULL, lifecycle_status text NOT NULL DEFAULT 'draft',
  created_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_commercial_templates_lifecycle_chk
    CHECK (lifecycle_status IN ('draft','active','retired','quarantined'))
);
CREATE TABLE IF NOT EXISTS catalog_commercial_template_revisions (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id varchar NOT NULL REFERENCES catalog_commercial_templates(id) ON DELETE RESTRICT,
  revision integer NOT NULL, snapshot jsonb NOT NULL, content_hash text NOT NULL,
  lifecycle_status text NOT NULL DEFAULT 'draft', orderable boolean NOT NULL DEFAULT false,
  effective_from timestamp NOT NULL DEFAULT now(), effective_to timestamp,
  supersedes_revision_id varchar REFERENCES catalog_commercial_template_revisions(id) ON DELETE RESTRICT,
  created_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_commercial_template_revisions_number_uniq UNIQUE(template_id, revision),
  CONSTRAINT catalog_commercial_template_revisions_hash_uniq UNIQUE(template_id, content_hash),
  CONSTRAINT catalog_commercial_template_revisions_revision_chk CHECK(revision > 0),
  CONSTRAINT catalog_commercial_template_revisions_lifecycle_chk
    CHECK(lifecycle_status IN ('draft','active','retired','quarantined')),
  CONSTRAINT catalog_commercial_template_revisions_effective_chk
    CHECK(effective_to IS NULL OR effective_to > effective_from)
);
CREATE TABLE IF NOT EXISTS catalog_technical_templates (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), stable_key text NOT NULL UNIQUE,
  legacy_service_profile_id varchar REFERENCES service_profiles(id) ON DELETE SET NULL,
  name text NOT NULL, lifecycle_status text NOT NULL DEFAULT 'draft',
  created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_technical_templates_lifecycle_chk
    CHECK(lifecycle_status IN ('draft','active','retired','quarantined'))
);
CREATE TABLE IF NOT EXISTS catalog_technical_template_revisions (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id varchar NOT NULL REFERENCES catalog_technical_templates(id) ON DELETE RESTRICT,
  revision integer NOT NULL, snapshot jsonb NOT NULL, content_hash text NOT NULL,
  lifecycle_status text NOT NULL DEFAULT 'draft',
  effective_from timestamp NOT NULL DEFAULT now(), effective_to timestamp,
  definition_sealed_at timestamp,
  supersedes_revision_id varchar REFERENCES catalog_technical_template_revisions(id) ON DELETE RESTRICT,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_technical_template_revisions_number_uniq UNIQUE(template_id, revision),
  CONSTRAINT catalog_technical_template_revisions_hash_uniq UNIQUE(template_id, content_hash),
  CONSTRAINT catalog_technical_template_revisions_revision_chk CHECK(revision > 0),
  CONSTRAINT catalog_technical_template_revisions_lifecycle_chk
    CHECK(lifecycle_status IN ('draft','active','retired','quarantined')),
  CONSTRAINT catalog_technical_template_revisions_effective_chk
    CHECK(effective_to IS NULL OR effective_to > effective_from)
);
ALTER TABLE catalog_technical_template_revisions
  ADD COLUMN IF NOT EXISTS definition_sealed_at timestamp;
CREATE TABLE IF NOT EXISTS catalog_compatibility_mappings (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  commercial_revision_id varchar NOT NULL REFERENCES catalog_commercial_template_revisions(id) ON DELETE RESTRICT,
  technical_revision_id varchar NOT NULL REFERENCES catalog_technical_template_revisions(id) ON DELETE RESTRICT,
  compatibility_version integer NOT NULL DEFAULT 1,
  mapping_kind text NOT NULL DEFAULT 'PRIMARY',
  is_primary boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active', constraints jsonb NOT NULL DEFAULT '{}'::jsonb,
  effective_from timestamp NOT NULL DEFAULT now(), effective_to timestamp,
  reviewed_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_compatibility_mapping_version_uniq
    UNIQUE(commercial_revision_id, technical_revision_id, compatibility_version),
  CONSTRAINT catalog_compatibility_mapping_version_chk CHECK(compatibility_version > 0),
  CONSTRAINT catalog_compatibility_mapping_status_chk
    CHECK(status IN ('active','deprecated','blocked','quarantined')),
  CONSTRAINT catalog_compatibility_mapping_kind_chk
    CHECK(mapping_kind IN ('PRIMARY','FALLBACK','EXCEPTION'))
);
CREATE UNIQUE INDEX IF NOT EXISTS catalog_compatibility_mapping_one_primary_idx
  ON catalog_compatibility_mappings(commercial_revision_id)
  WHERE is_primary = true AND status = 'active';
-- Publication guard: callers must not publish a commercial revision unless it
-- has exactly one active PRIMARY mapping. This is deliberately a guard rather
-- than a mutable revision update; revisions remain append-only.
CREATE OR REPLACE FUNCTION catalog_assert_publishable_revision(p_revision_id varchar)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE primary_count integer;
BEGIN
  SELECT count(*) INTO primary_count FROM catalog_compatibility_mappings
   WHERE commercial_revision_id = p_revision_id
     AND status = 'active' AND mapping_kind = 'PRIMARY' AND is_primary = true;
  IF primary_count <> 1 THEN
    RAISE EXCEPTION 'commercial revision % requires exactly one active PRIMARY mapping (found %)',
      p_revision_id, primary_count;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS catalog_setting_targets (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  technical_revision_id varchar NOT NULL REFERENCES catalog_technical_template_revisions(id) ON DELETE RESTRICT,
  setting_key text NOT NULL, owner_target text NOT NULL, delivery_mode text NOT NULL,
  required boolean NOT NULL DEFAULT true, created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_setting_targets_key_uniq UNIQUE(technical_revision_id, setting_key),
  CONSTRAINT catalog_setting_targets_owner_chk
    CHECK(owner_target IN ('technical_catalog','boss','direct_ocs','direct_hss','direct_other')),
  CONSTRAINT catalog_setting_targets_delivery_chk
    CHECK(delivery_mode IN ('internal_snapshot','boss_characteristic','direct_api','unbound'))
);
CREATE TABLE IF NOT EXISTS catalog_setting_dependencies (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  setting_target_id varchar NOT NULL REFERENCES catalog_setting_targets(id) ON DELETE CASCADE,
  depends_on_setting_target_id varchar NOT NULL REFERENCES catalog_setting_targets(id) ON DELETE RESTRICT,
  dependency_type text NOT NULL DEFAULT 'delivery', created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_setting_dependencies_edge_uniq UNIQUE(setting_target_id, depends_on_setting_target_id),
  CONSTRAINT catalog_setting_dependencies_self_chk CHECK(setting_target_id <> depends_on_setting_target_id)
);
CREATE TABLE IF NOT EXISTS catalog_external_bindings (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  technical_revision_id varchar NOT NULL REFERENCES catalog_technical_template_revisions(id) ON DELETE RESTRICT,
  brand_id varchar NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
  environment text NOT NULL, target text NOT NULL, external_template_id text NOT NULL,
  external_version text, status text NOT NULL DEFAULT 'unverified',
  effective_from timestamp NOT NULL DEFAULT now(), effective_to timestamp,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_external_bindings_owner_uniq
    UNIQUE(technical_revision_id, brand_id, environment, target, external_template_id),
  CONSTRAINT catalog_external_bindings_environment_chk
    CHECK(environment IN ('staging','production','legacy_unknown')),
  CONSTRAINT catalog_external_bindings_target_chk
    CHECK(target IN ('boss','direct_ocs','direct_hss','direct_other')),
  CONSTRAINT catalog_external_bindings_status_chk
    CHECK(status IN ('unverified','active','stale','retired','quarantined'))
);
CREATE TABLE IF NOT EXISTS catalog_technical_components (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  technical_revision_id varchar NOT NULL REFERENCES catalog_technical_template_revisions(id) ON DELETE RESTRICT,
  component_key text NOT NULL, configuration jsonb NOT NULL,
  owner_target text NOT NULL, delivery_mode text NOT NULL,
  external_binding_id varchar REFERENCES catalog_external_bindings(id) ON DELETE RESTRICT,
  content_hash text NOT NULL, created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_technical_components_key_uniq UNIQUE(technical_revision_id,component_key),
  CONSTRAINT catalog_technical_components_writer_uniq
    UNIQUE(technical_revision_id,component_key,owner_target,delivery_mode),
  CONSTRAINT catalog_technical_components_owner_chk
    CHECK(owner_target IN ('technical_catalog','boss','direct_ocs','direct_hss','direct_other')),
  CONSTRAINT catalog_technical_components_delivery_chk
    CHECK(delivery_mode IN ('internal_snapshot','boss_characteristic','direct_api','unbound'))
);
CREATE TABLE IF NOT EXISTS catalog_plan_lineage (
  plan_id varchar PRIMARY KEY REFERENCES plans(id) ON DELETE CASCADE,
  commercial_revision_id varchar NOT NULL REFERENCES catalog_commercial_template_revisions(id) ON DELETE RESTRICT,
  technical_revision_id varchar NOT NULL REFERENCES catalog_technical_template_revisions(id) ON DELETE RESTRICT,
  compatibility_mapping_id varchar NOT NULL REFERENCES catalog_compatibility_mappings(id) ON DELETE RESTRICT,
  parent_plan_id varchar REFERENCES plans(id) ON DELETE RESTRICT,
  root_plan_id varchar NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  lineage_depth integer NOT NULL DEFAULT 0, fork_reason text,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_plan_lineage_depth_chk CHECK(lineage_depth >= 0)
);
CREATE TABLE IF NOT EXISTS catalog_migration_reviews (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(), source_table text NOT NULL,
  source_id text NOT NULL, reason_code text NOT NULL, details jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending', orderable boolean NOT NULL DEFAULT false,
  reviewed_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamp, resolution text, created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_migration_reviews_source_uniq UNIQUE(source_table, source_id, reason_code),
  CONSTRAINT catalog_migration_reviews_status_chk CHECK(status IN ('pending','approved','rejected','resolved'))
);
CREATE TABLE IF NOT EXISTS catalog_assignments (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id integer REFERENCES user_subscriptions(id) ON DELETE CASCADE,
  service_instance_key text NOT NULL UNIQUE,
  user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  plan_id varchar REFERENCES plans(id) ON DELETE SET NULL,
  line_key text, service_kind text NOT NULL DEFAULT 'primary', add_on_key text,
  originating_order_id integer REFERENCES orders(id) ON DELETE SET NULL,
  external_service_id text,
  commercial_revision_id varchar NOT NULL REFERENCES catalog_commercial_template_revisions(id) ON DELETE RESTRICT,
  technical_revision_id varchar NOT NULL REFERENCES catalog_technical_template_revisions(id) ON DELETE RESTRICT,
  compatibility_mapping_id varchar NOT NULL REFERENCES catalog_compatibility_mappings(id) ON DELETE RESTRICT,
  revision integer NOT NULL DEFAULT 1, snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'active', effective_from timestamp NOT NULL DEFAULT now(),
  effective_to timestamp, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_assignments_scope_chk CHECK(subscription_id IS NOT NULL OR length(service_instance_key) > 0),
  CONSTRAINT catalog_assignments_revision_chk CHECK(revision > 0),
  CONSTRAINT catalog_assignments_status_chk CHECK(status IN ('active','suspended','ended','quarantined')),
  CONSTRAINT catalog_assignments_effective_chk CHECK(effective_to IS NULL OR effective_to > effective_from)
);
CREATE TABLE IF NOT EXISTS catalog_assignment_history (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id varchar NOT NULL REFERENCES catalog_assignments(id) ON DELETE RESTRICT,
  revision integer NOT NULL, action text NOT NULL, snapshot jsonb NOT NULL,
  effective_at timestamp NOT NULL DEFAULT now(),
  changed_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT catalog_assignment_history_revision_uniq UNIQUE(assignment_id, revision),
  CONSTRAINT catalog_assignment_history_revision_chk CHECK(revision > 0)
);

-- Revision and history rows are evidence, not mutable documents.
CREATE OR REPLACE FUNCTION catalog_reject_immutable_change() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is immutable', TG_TABLE_NAME; END $$;
DO $$ DECLARE n text; BEGIN
  FOREACH n IN ARRAY ARRAY[
    'catalog_technical_components','catalog_setting_targets',
    'catalog_setting_dependencies','catalog_assignment_history'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', n || '_immutable', n);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION catalog_reject_immutable_change()', n || '_immutable', n);
  END LOOP;
END $$;
CREATE OR REPLACE FUNCTION catalog_reject_revision_content_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE mutable_columns text[];
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION '% is immutable',TG_TABLE_NAME;
  END IF;
  mutable_columns := CASE
    WHEN TG_TABLE_NAME='catalog_commercial_template_revisions'
      THEN ARRAY['lifecycle_status','orderable','effective_from','effective_to']
    ELSE ARRAY['lifecycle_status','effective_from','effective_to','definition_sealed_at']
  END;
  IF TG_TABLE_NAME='catalog_technical_template_revisions' THEN
    IF NEW.definition_sealed_at IS DISTINCT FROM OLD.definition_sealed_at
       AND NOT (
         OLD.definition_sealed_at IS NULL
         AND NEW.definition_sealed_at IS NOT NULL
       ) THEN
      RAISE EXCEPTION '% revision seal cannot be removed or changed',TG_TABLE_NAME;
    END IF;
  END IF;
  IF (to_jsonb(NEW)-mutable_columns) IS DISTINCT FROM
     (to_jsonb(OLD)-mutable_columns) THEN
    RAISE EXCEPTION '% revision content is immutable',TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS catalog_commercial_template_revisions_immutable
  ON catalog_commercial_template_revisions;
CREATE TRIGGER catalog_commercial_template_revisions_immutable
  BEFORE UPDATE OR DELETE ON catalog_commercial_template_revisions
  FOR EACH ROW EXECUTE FUNCTION catalog_reject_revision_content_change();
DROP TRIGGER IF EXISTS catalog_technical_template_revisions_immutable
  ON catalog_technical_template_revisions;
CREATE TRIGGER catalog_technical_template_revisions_immutable
  BEFORE UPDATE OR DELETE ON catalog_technical_template_revisions
  FOR EACH ROW EXECUTE FUNCTION catalog_reject_revision_content_change();
CREATE OR REPLACE FUNCTION catalog_require_open_technical_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE revision_id varchar;
DECLARE sealed boolean;
BEGIN
  IF TG_TABLE_NAME='catalog_setting_dependencies' THEN
    SELECT technical_revision_id
      INTO revision_id
      FROM catalog_setting_targets
     WHERE id=NEW.setting_target_id;
  ELSE
    revision_id := NEW.technical_revision_id;
  END IF;
  SELECT definition_sealed_at IS NOT NULL
    INTO sealed
    FROM catalog_technical_template_revisions
   WHERE id=revision_id;
  IF sealed THEN
    IF TG_TABLE_NAME='catalog_technical_components' THEN
      IF EXISTS (
        SELECT 1 FROM catalog_technical_components existing
         WHERE existing.technical_revision_id=NEW.technical_revision_id
           AND existing.component_key=NEW.component_key
      ) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME='catalog_setting_targets' THEN
      IF EXISTS (
        SELECT 1 FROM catalog_setting_targets existing
         WHERE existing.technical_revision_id=NEW.technical_revision_id
           AND existing.setting_key=NEW.setting_key
      ) THEN
        RETURN NULL;
      END IF;
    ELSIF TG_TABLE_NAME='catalog_setting_dependencies' THEN
      IF EXISTS (
        SELECT 1 FROM catalog_setting_dependencies existing
         WHERE existing.setting_target_id=NEW.setting_target_id
           AND existing.depends_on_setting_target_id=NEW.depends_on_setting_target_id
      ) THEN
        RETURN NULL;
      END IF;
    END IF;
    RAISE EXCEPTION 'technical revision % is sealed',revision_id;
  END IF;
  RETURN NEW;
END $$;
DO $$ DECLARE n text; BEGIN
  FOREACH n IN ARRAY ARRAY[
    'catalog_technical_components','catalog_setting_targets','catalog_setting_dependencies'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I',n||'_sealed_insert',n);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION catalog_require_open_technical_revision()',
      n||'_sealed_insert',n
    );
  END LOOP;
END $$;

-- Technical identities/revisions: one exact snapshot per legacy profile.
INSERT INTO catalog_technical_templates(id, stable_key, legacy_service_profile_id, name, lifecycle_status, created_at, updated_at)
SELECT md5('technical:service_profile:' || sp.id), 'service-profile:' || sp.id, sp.id, sp.name,
       CASE WHEN sp.is_active THEN 'active' ELSE 'retired' END, sp.created_at, sp.updated_at
FROM service_profiles sp ON CONFLICT(stable_key) DO NOTHING;
-- Runtime catalog writers may already have created the same stable identity
-- with a generated UUID. Always resolve the FK through the strong stable key;
-- the deterministic seed ID is only for a brand-new migration-owned identity.
INSERT INTO catalog_technical_template_revisions
  (id, template_id, revision, snapshot, content_hash, lifecycle_status, effective_from, created_at)
SELECT md5('technical-revision:service_profile:' || sp.id || ':1'),
       tt.id,
       COALESCE((
         SELECT max(existing.revision)
           FROM catalog_technical_template_revisions existing
          WHERE existing.template_id=tt.id
       ),0)+1,
       jsonb_build_object('legacyServiceProfileId',sp.id,'code',sp.code,'name',sp.name,
         'country',sp.country,'category',sp.category,'enabledServices',sp.enabled_services,
         'optionalServices',sp.optional_services,'connectivity',sp.connectivity,'simType',sp.sim_type),
       md5(jsonb_build_object('code',sp.code,'name',sp.name,'country',sp.country,'category',sp.category,
         'enabledServices',sp.enabled_services,'optionalServices',sp.optional_services,
         'connectivity',sp.connectivity,'simType',sp.sim_type)::text),
       CASE WHEN sp.is_active THEN 'active' ELSE 'retired' END, COALESCE(sp.created_at,now()), COALESCE(sp.created_at,now())
 FROM service_profiles sp
 JOIN catalog_technical_templates tt
   ON tt.stable_key='service-profile:' || sp.id
  ON CONFLICT DO NOTHING;

-- Produces the closed technical aggregate for one legacy plan without placing
-- commercial fields or environment-specific deployment identifiers in it.
CREATE OR REPLACE FUNCTION catalog_legacy_plan_technical_snapshot(
  plan_row jsonb,
  profile_row jsonb
) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'serviceProfile',jsonb_build_object(
      'legacyServiceProfileId',profile_row->>'id',
      'code',profile_row->'code',
      'name',profile_row->'name',
      'country',profile_row->'country',
      'category',profile_row->'category',
      'enabledServices',profile_row->'enabled_services',
      'optionalServices',profile_row->'optional_services',
      'connectivity',profile_row->'connectivity',
      'simType',profile_row->'sim_type'
    ),
    'simProfileId',plan_row->'sim_profile_id',
    'components',jsonb_build_object(
      'network',jsonb_build_object(
        'qciPriority',plan_row->'qci_priority',
        'networkSlice',plan_row->'network_slice',
        'networkSliceId',plan_row->'network_slice_id',
        'apnConfig',plan_row->'apn_config',
        'networkSteeringConfig',plan_row->'network_steering_config'
      ),
      'ocs',CASE WHEN COALESCE((plan_row->>'ocs_enabled')::boolean,false)
        THEN jsonb_build_object(
          'sharedWalletEnabled',plan_row->'ocs_shared_wallet_enabled',
          'sharedWalletId',plan_row->'ocs_shared_wallet_id',
          'balanceThreshold',plan_row->'ocs_balance_threshold',
          'balanceWebhookUrl',plan_row->'ocs_balance_webhook_url',
          'topUpWebhookUrl',plan_row->'ocs_top_up_webhook_url',
          'deductionWebhookUrl',plan_row->'ocs_deduction_webhook_url',
          'ratingGroup',plan_row->'ocs_rating_group',
          'quotaManagement',plan_row->'ocs_quota_management',
          'reservationUnits',plan_row->'ocs_reservation_units'
        ) ELSE 'null'::jsonb END,
      'hss',CASE WHEN COALESCE((plan_row->>'hss_enabled')::boolean,false)
        THEN jsonb_build_object(
          'apnBindingPresent',(plan_row->>'hss_apn_profile_id') IS NOT NULL,
          'apnName',plan_row->'hss_apn_name',
          'qosProfileId',plan_row->'hss_qos_profile_id',
          'qci',plan_row->'hss_qci_value',
          'arpPriority',plan_row->'hss_arp_priority',
          'arpPreemptionCapability',plan_row->'hss_arp_preemption_capability',
          'arpPreemptionVulnerability',plan_row->'hss_arp_preemption_vulnerability',
          'ambrUplink',plan_row->'hss_ambr_uplink',
          'ambrDownlink',plan_row->'hss_ambr_downlink',
          'networkAccess3g',plan_row->'hss_network_access_3g',
          'networkAccess4g',plan_row->'hss_network_access_4g',
          'networkAccess5g',plan_row->'hss_network_access_5g',
          'roamingRestriction',plan_row->'hss_roaming_restriction'
        ) ELSE 'null'::jsonb END
    )
  )
$$;
CREATE OR REPLACE FUNCTION catalog_legacy_plan_technical_revision_id(
  plan_row jsonb,
  profile_row jsonb
) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT md5(
    'technical-revision:plan-config:'||(profile_row->>'id')||':'||
    md5(catalog_legacy_plan_technical_snapshot(plan_row,profile_row)::text)
  )
$$;

-- Plan technical revisions are deduplicated by exact technical content under
-- the service-profile identity. Plans can reuse them only via their own
-- compatibility mappings.
WITH candidates AS (
  SELECT p.service_profile_id,
         catalog_legacy_plan_technical_snapshot(to_jsonb(p),to_jsonb(sp)) snapshot
    FROM plans p
    JOIN service_profiles sp ON sp.id=p.service_profile_id
), distinct_snapshots AS (
  SELECT DISTINCT service_profile_id,snapshot,md5(snapshot::text) content_hash
    FROM candidates
), ranked AS (
  SELECT *,
         dense_rank() OVER (
           PARTITION BY service_profile_id ORDER BY content_hash
          )::integer revision
    FROM distinct_snapshots
)
INSERT INTO catalog_technical_template_revisions
  (id,template_id,revision,snapshot,content_hash,lifecycle_status,effective_from)
SELECT md5('technical-revision:plan-config:'||service_profile_id||':'||content_hash),
       tt.id,
       COALESCE((
         SELECT max(existing.revision)
           FROM catalog_technical_template_revisions existing
          WHERE existing.template_id=tt.id
       ),0)+revision,
       snapshot,content_hash,'active',now()
FROM ranked
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||ranked.service_profile_id
ON CONFLICT DO NOTHING;
-- Existing runtime revisions are sealed and immutable. Their components and
-- setting targets are already authoritative; only open migration-created
-- revisions may receive idempotent evidence backfills below.
INSERT INTO catalog_technical_components
  (id,technical_revision_id,component_key,configuration,owner_target,delivery_mode,content_hash)
SELECT md5('component:'||r.id||':service_profile'),r.id,'service_profile',
       r.snapshot->'serviceProfile','technical_catalog','internal_snapshot',
       md5((r.snapshot->'serviceProfile')::text)
FROM catalog_technical_template_revisions r
WHERE r.snapshot ? 'serviceProfile'
  AND r.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,component_key) DO NOTHING;
INSERT INTO catalog_technical_components
  (id,technical_revision_id,component_key,configuration,owner_target,delivery_mode,content_hash)
SELECT md5('component:'||r.id||':sim_profile'),r.id,'sim_profile',
       jsonb_build_object('simProfileId',r.snapshot->'simProfileId'),
       'technical_catalog','internal_snapshot',
       md5((r.snapshot->'simProfileId')::text)
FROM catalog_technical_template_revisions r
WHERE r.snapshot->'simProfileId' IS NOT NULL
  AND r.snapshot->'simProfileId' <> 'null'::jsonb
  AND r.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,component_key) DO NOTHING;
INSERT INTO catalog_technical_components
  (id,technical_revision_id,component_key,configuration,owner_target,delivery_mode,content_hash)
SELECT md5('component:'||r.id||':network'),r.id,'network',
       r.snapshot->'components'->'network',
       'technical_catalog','internal_snapshot',
       md5((r.snapshot->'components'->'network')::text)
FROM catalog_technical_template_revisions r
WHERE r.snapshot->'components'->'network' IS NOT NULL
  AND r.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,component_key) DO NOTHING;

-- Every persisted technical setting has explicit application ownership and an
-- orchestration delivery dependency; no downstream provider is guessed.
INSERT INTO catalog_setting_targets(id, technical_revision_id, setting_key, owner_target, delivery_mode, required)
SELECT md5('setting:'||r.id||':service_profile.'||k), r.id,
       'service_profile.'||k, 'technical_catalog', 'internal_snapshot', true
FROM catalog_technical_template_revisions r
CROSS JOIN unnest(ARRAY['country','category','enabledServices','optionalServices','connectivity','simType']) k
WHERE r.snapshot ? 'serviceProfile'
  AND r.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,setting_key) DO NOTHING;
INSERT INTO catalog_setting_targets(id, technical_revision_id, setting_key, owner_target, delivery_mode, required)
SELECT md5('setting:'||r.id||':network.'||k),r.id,'network.'||k,
       'technical_catalog','internal_snapshot',false
FROM catalog_technical_template_revisions r
CROSS JOIN LATERAL jsonb_object_keys(r.snapshot->'components'->'network') k
WHERE r.snapshot->'components'->'network' IS NOT NULL
  AND r.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,setting_key) DO NOTHING;

-- MATRIXX rows without a verified relation are still represented as technical
-- evidence, never silently discarded or promoted to an external deployment.
INSERT INTO catalog_technical_templates(id,stable_key,name,lifecycle_status)
SELECT md5('technical:matrixx:'||m.id), 'matrixx:'||m.id,
       'Quarantined MATRIXX '||m.config_name, 'quarantined'
FROM matrixx_service_configs m
WHERE NOT EXISTS (
  SELECT 1 FROM catalog_technical_templates t
  WHERE t.stable_key='matrixx:'||m.id
)
ON CONFLICT(stable_key) DO NOTHING;
INSERT INTO catalog_technical_template_revisions
  (id,template_id,revision,snapshot,content_hash,lifecycle_status,effective_from)
SELECT md5('technical-revision:matrixx:'||m.id||':1'),
       tt.id,
       COALESCE((
         SELECT max(existing.revision)
           FROM catalog_technical_template_revisions existing
          WHERE existing.template_id=tt.id
       ),0)+1,
       jsonb_build_object('source','matrixx_service_configs','legacyId',m.id,
         'templateId',m.template_id,'configName',m.config_name,'configData',m.config_data,
         'steps',jsonb_build_object('step1',m.step1_config,'step2',m.step2_config,'step3',m.step3_config)),
       md5(jsonb_build_object('legacyId',m.id,'configData',m.config_data,
         'step1',m.step1_config,'step2',m.step2_config,'step3',m.step3_config)::text),
       'quarantined',COALESCE(m.created_at,now())
FROM matrixx_service_configs m
JOIN catalog_technical_templates tt
  ON tt.stable_key='matrixx:'||m.id
ON CONFLICT DO NOTHING;
INSERT INTO catalog_technical_components
  (id,technical_revision_id,component_key,configuration,owner_target,delivery_mode,content_hash)
SELECT md5('component:matrixx:'||m.id),
       r.id,
       'matrixx',
       jsonb_build_object(
         'configName',m.config_name,'configData',m.config_data,
         'steps',jsonb_build_object(
           'step1',m.step1_config,'step2',m.step2_config,'step3',m.step3_config
         )
       ),
       'direct_ocs','unbound',
       md5(jsonb_build_object(
         'configData',m.config_data,'step1',m.step1_config,
         'step2',m.step2_config,'step3',m.step3_config
       )::text)
FROM matrixx_service_configs m
JOIN catalog_technical_templates tt
  ON tt.stable_key='matrixx:'||m.id
JOIN catalog_technical_template_revisions r
  ON r.template_id=tt.id
 AND r.content_hash=md5(jsonb_build_object(
   'legacyId',m.id,'configData',m.config_data,
   'step1',m.step1_config,'step2',m.step2_config,'step3',m.step3_config
 )::text)
WHERE r.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,component_key) DO NOTHING;
INSERT INTO catalog_setting_targets
  (id,technical_revision_id,setting_key,owner_target,delivery_mode,required)
SELECT md5('setting:matrixx:'||m.id||':'||k),
       r.id,
       'matrixx.'||k,'direct_ocs','unbound',false
FROM matrixx_service_configs m
JOIN catalog_technical_templates tt
  ON tt.stable_key='matrixx:'||m.id
JOIN catalog_technical_template_revisions r
  ON r.template_id=tt.id
 AND r.content_hash=md5(jsonb_build_object(
   'legacyId',m.id,'configData',m.config_data,
   'step1',m.step1_config,'step2',m.step2_config,'step3',m.step3_config
 )::text)
CROSS JOIN unnest(ARRAY['configData','step1','step2','step3']) k
WHERE r.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,setting_key) DO NOTHING;

-- Commercial identities for legacy templates (not automatically orderable,
-- because a JSON resemblance is not a technical compatibility declaration).
INSERT INTO catalog_commercial_templates
  (id, stable_key, legacy_template_id, name, lifecycle_status, created_by_user_id, created_at, updated_at)
SELECT md5('commercial:template:'||t.id), 'legacy-template:'||COALESCE(t.template_uid::text,t.id::text),
       t.id,t.name,'quarantined',t.user_id,COALESCE(t.created_at,now()),COALESCE(t.updated_at,now())
FROM templates t ON CONFLICT(stable_key) DO NOTHING;
INSERT INTO catalog_commercial_template_revisions
  (id,template_id,revision,snapshot,content_hash,lifecycle_status,orderable,effective_from,created_by_user_id,created_at)
SELECT md5('commercial-revision:template:'||t.id||':1'),c.id,
       COALESCE((
         SELECT max(existing.revision)
           FROM catalog_commercial_template_revisions existing
          WHERE existing.template_id=c.id
       ),0)+1,
       jsonb_build_object('legacyTemplateId',t.id,'templateUid',t.template_uid,'name',t.name,
          'description',t.description,'planData',
          COALESCE(t.plan_data::jsonb,'{}'::jsonb) - ARRAY[
            'serviceProfileId','simProfileId',
            'qciPriority','networkSlice','networkSliceId','apnConfig','networkSteeringConfig',
            'ocsEnabled','ocsSharedWalletEnabled','ocsSharedWalletId',
            'ocsBalanceThreshold','ocsBalanceWebhookUrl','ocsTopUpWebhookUrl',
            'ocsDeductionWebhookUrl','ocsRatingGroup','ocsQuotaManagement','ocsReservationUnits',
            'hssEnabled','hssApnProfileId','hssApnName','hssQosProfileId',
            'hssQciValue','hssArpPriority','hssArpPreemptionCapability',
            'hssArpPreemptionVulnerability','hssAmbrUplink','hssAmbrDownlink',
            'hssNetworkAccess3g','hssNetworkAccess4g','hssNetworkAccess5g',
            'hssRoamingRestriction','status','createdAt','updatedAt'
          ]),
        md5((COALESCE(t.plan_data::jsonb,'{}'::jsonb) - ARRAY[
          'serviceProfileId','simProfileId',
          'qciPriority','networkSlice','networkSliceId','apnConfig','networkSteeringConfig',
          'ocsEnabled','ocsSharedWalletEnabled','ocsSharedWalletId',
          'ocsBalanceThreshold','ocsBalanceWebhookUrl','ocsTopUpWebhookUrl',
          'ocsDeductionWebhookUrl','ocsRatingGroup','ocsQuotaManagement','ocsReservationUnits',
          'hssEnabled','hssApnProfileId','hssApnName','hssQosProfileId',
          'hssQciValue','hssArpPriority','hssApnName','hssArpPreemptionCapability',
          'hssArpPreemptionVulnerability','hssAmbrUplink','hssAmbrDownlink',
          'hssNetworkAccess3g','hssNetworkAccess4g','hssNetworkAccess5g',
          'hssRoamingRestriction','status','createdAt','updatedAt'
        ])::text),'quarantined',false,
       COALESCE(t.created_at,now()),t.user_id,COALESCE(t.created_at,now())
 FROM templates t
 JOIN catalog_commercial_templates c
   ON c.stable_key='legacy-template:'||COALESCE(t.template_uid::text,t.id::text)
  ON CONFLICT DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'templates',t.id::text,'TECHNICAL_MAPPING_MISSING',
       jsonb_build_object(
         'templateUid',t.template_uid,'name',t.name,
         'technicalReferencesPresent',t.associated_ids IS NOT NULL
       )
FROM templates t
WHERE NOT EXISTS (
  SELECT 1 FROM matrixx_service_configs m WHERE m.template_id=t.id
)
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;
INSERT INTO catalog_compatibility_mappings
  (id,commercial_revision_id,technical_revision_id,compatibility_version,
   mapping_kind,is_primary,status,constraints,effective_from)
SELECT md5('compat:template-matrixx:'||t.id||':'||m.id),
       cr.id,
       tr.id,
       1,'PRIMARY',true,'active',
       jsonb_build_object(
         'source','matrixx_service_configs.template_id',
         'componentKeys',ARRAY['matrixx']
       ),
       COALESCE(m.created_at,now())
FROM templates t
JOIN matrixx_service_configs m ON m.template_id=t.id
JOIN catalog_commercial_templates c
  ON c.stable_key='legacy-template:'||COALESCE(t.template_uid::text,t.id::text)
JOIN catalog_commercial_template_revisions cr
  ON cr.template_id=c.id
 AND cr.snapshot->>'legacyTemplateId'=t.id::text
JOIN catalog_technical_templates tt
  ON tt.stable_key='matrixx:'||m.id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(jsonb_build_object(
   'legacyId',m.id,'configData',m.config_data,
   'step1',m.step1_config,'step2',m.step2_config,'step3',m.step3_config
 )::text)
WHERE 1=(
  SELECT count(*) FROM matrixx_service_configs candidate
   WHERE candidate.template_id=t.id
)
-- A runtime/operator mapping may already be the active primary for this
-- commercial revision while the legacy backfill's inferred technical revision
-- is different.  The partial one-primary index is a separate uniqueness
-- boundary from the version key, so a targeted ON CONFLICT clause would still
-- abort the rerun.  Never displace that decision; skip this inferred row on
-- any uniqueness conflict.
ON CONFLICT DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'templates',t.id::text,'TECHNICAL_MAPPING_AMBIGUOUS',
       jsonb_build_object(
         'templateUid',t.template_uid,
         'matrixxConfigIds',jsonb_agg(m.id ORDER BY m.id)
       )
FROM templates t
JOIN matrixx_service_configs m ON m.template_id=t.id
GROUP BY t.id,t.template_uid
HAVING count(*)>1
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;

-- Plans become distinct commercial revisions. Their explicit service_profile_id
-- is the only fact used to create compatibility; no BOSS/MATRIXX ID is inferred.
CREATE OR REPLACE FUNCTION catalog_plan_parent_cycle(start_id varchar)
RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH RECURSIVE chain(id,parent_id,path,cycle) AS (
    SELECT p.id,p.parent_plan_id,ARRAY[p.id]::varchar[],false
      FROM plans p WHERE p.id=start_id
    UNION ALL
    SELECT p.id,p.parent_plan_id,c.path||p.id,p.id=ANY(c.path)
      FROM chain c
      JOIN plans p ON p.id=c.parent_id
     WHERE NOT c.cycle
  )
  SELECT COALESCE(bool_or(cycle),false) FROM chain
$$;
CREATE OR REPLACE FUNCTION catalog_plan_ancestry_complete(start_id varchar)
RETURNS boolean LANGUAGE sql STABLE AS $$
  WITH RECURSIVE chain(id,parent_id,path,cycle) AS (
    SELECT p.id,p.parent_plan_id,ARRAY[p.id]::varchar[],false
      FROM plans p WHERE p.id=start_id
    UNION ALL
    SELECT p.id,p.parent_plan_id,c.path||p.id,p.id=ANY(c.path)
      FROM chain c
      JOIN plans p ON p.id=c.parent_id
     WHERE NOT c.cycle
  )
  SELECT COALESCE(
    NOT bool_or(cycle)
    AND bool_or(parent_id IS NULL AND NOT cycle),
    false
  )
  FROM chain
$$;
INSERT INTO catalog_commercial_templates(id,stable_key,name,lifecycle_status,created_by_user_id,created_at,updated_at)
SELECT md5('commercial:plan:'||p.id),'legacy-plan:'||p.id,p.name,
       CASE WHEN p.status='active' AND EXISTS(
         SELECT 1 FROM service_profiles sp WHERE sp.id=p.service_profile_id AND sp.is_active
        )
        AND NOT COALESCE(p.ocs_enabled,false)
        AND NOT COALESCE(p.hss_enabled,false)
        AND catalog_plan_ancestry_complete(p.id)
        THEN 'active' ELSE 'quarantined' END,
       p.user_id,COALESCE(p.created_at,now()),COALESCE(p.updated_at,now())
FROM plans p ON CONFLICT(stable_key) DO NOTHING;
-- The legacy plan version is the semantic revision key. Do not advance past
-- an existing runtime revision on rerun: doing so manufactures an active,
-- orderable revision without a corresponding mapping. A changed legacy
-- version still gets its own row, while an occupied version is retried by its
-- exact natural key and left untouched.
INSERT INTO catalog_commercial_template_revisions
  (id,template_id,revision,snapshot,content_hash,lifecycle_status,orderable,effective_from,created_by_user_id,created_at)
SELECT md5('commercial-revision:plan:'||p.id||':'||COALESCE(p.version,1)),
       c.id,GREATEST(COALESCE(p.version,1),1),
       to_jsonb(p) - ARRAY[
         'service_profile_id','sim_profile_id',
          'qci_priority','network_slice','network_slice_id','apn_config','network_steering_config',
         'ocs_enabled','ocs_shared_wallet_enabled','ocs_shared_wallet_id',
         'ocs_balance_threshold','ocs_balance_webhook_url','ocs_top_up_webhook_url',
         'ocs_deduction_webhook_url','ocs_rating_group','ocs_quota_management','ocs_reservation_units',
         'hss_enabled','hss_apn_profile_id','hss_apn_name','hss_qos_profile_id',
         'hss_qci_value','hss_arp_priority','hss_arp_preemption_capability',
         'hss_arp_preemption_vulnerability','hss_ambr_uplink','hss_ambr_downlink',
         'hss_network_access_3g','hss_network_access_4g','hss_network_access_5g',
         'hss_roaming_restriction','status','created_at','updated_at'
       ],
       md5((to_jsonb(p) - ARRAY[
         'service_profile_id','sim_profile_id',
          'qci_priority','network_slice','network_slice_id','apn_config','network_steering_config',
         'ocs_enabled','ocs_shared_wallet_enabled','ocs_shared_wallet_id',
         'ocs_balance_threshold','ocs_balance_webhook_url','ocs_top_up_webhook_url',
         'ocs_deduction_webhook_url','ocs_rating_group','ocs_quota_management','ocs_reservation_units',
         'hss_enabled','hss_apn_profile_id','hss_apn_name','hss_qos_profile_id',
         'hss_qci_value','hss_arp_priority','hss_arp_preemption_capability',
         'hss_arp_preemption_vulnerability','hss_ambr_uplink','hss_ambr_downlink',
         'hss_network_access_3g','hss_network_access_4g','hss_network_access_5g',
         'hss_roaming_restriction','status','created_at','updated_at'
       ])::text),
       CASE WHEN p.status='active' AND EXISTS(
         SELECT 1 FROM service_profiles sp WHERE sp.id=p.service_profile_id AND sp.is_active
        )
        AND NOT COALESCE(p.ocs_enabled,false)
        AND NOT COALESCE(p.hss_enabled,false)
        AND catalog_plan_ancestry_complete(p.id)
        THEN 'active' ELSE 'quarantined' END,
       p.status='active' AND EXISTS(
         SELECT 1 FROM service_profiles sp WHERE sp.id=p.service_profile_id AND sp.is_active
        )
        AND NOT COALESCE(p.ocs_enabled,false)
        AND NOT COALESCE(p.hss_enabled,false)
        AND catalog_plan_ancestry_complete(p.id),
       COALESCE(p.created_at,now()),p.user_id,COALESCE(p.created_at,now())
 FROM plans p
 JOIN catalog_commercial_templates c
   ON c.stable_key='legacy-plan:'||p.id
  ON CONFLICT DO NOTHING;
INSERT INTO catalog_compatibility_mappings
  (id,commercial_revision_id,technical_revision_id,compatibility_version,mapping_kind,is_primary,status,constraints,effective_from)
SELECT md5('compat:plan:'||p.id||':'||COALESCE(p.version,1)||':'||p.service_profile_id),
       cr.id,
       tr.id,1,'PRIMARY',true,
        CASE
          WHEN p.status='active' AND sp.is_active
            AND NOT COALESCE(p.ocs_enabled,false)
            AND NOT COALESCE(p.hss_enabled,false)
            AND catalog_plan_ancestry_complete(p.id)
          THEN 'active'
          WHEN COALESCE(p.ocs_enabled,false) OR COALESCE(p.hss_enabled,false)
          THEN 'quarantined'
          ELSE 'blocked'
        END,
       jsonb_build_object(
         'source','plans.service_profile_id',
         'componentKeys',
         ARRAY_REMOVE(ARRAY[
            'service_profile',
            CASE WHEN p.sim_profile_id IS NOT NULL THEN 'sim_profile' END,
            CASE WHEN p.ocs_enabled THEN 'ocs' END,
            CASE WHEN p.hss_enabled THEN 'hss' END
         ],NULL)
       ),COALESCE(p.created_at,now())
 FROM plans p
 JOIN service_profiles sp ON sp.id=p.service_profile_id
 JOIN catalog_commercial_templates c
   ON c.stable_key='legacy-plan:'||p.id
 JOIN catalog_commercial_template_revisions cr
   ON cr.template_id=c.id
  AND cr.revision=GREATEST(COALESCE(p.version,1),1)
 JOIN catalog_technical_templates tt
   ON tt.stable_key='service-profile:'||p.service_profile_id
 JOIN catalog_technical_template_revisions tr
   ON tr.template_id=tt.id
  AND tr.content_hash=md5(
    catalog_legacy_plan_technical_snapshot(to_jsonb(p),to_jsonb(sp))::text
  )
-- See the template/MATRIXX mapping above: the current primary mapping is
-- authoritative even when it points at a runtime-created technical revision.
ON CONFLICT DO NOTHING;

-- Recursive ancestry is deterministic and cycles are quarantined below.
WITH RECURSIVE ancestry(plan_id,root_id,depth,path,cycle) AS (
  SELECT p.id,p.id,0,ARRAY[p.id]::varchar[],false FROM plans p WHERE p.parent_plan_id IS NULL
  UNION ALL
  SELECT c.id,a.root_id,a.depth+1,a.path||c.id,c.id=ANY(a.path)
  FROM plans c JOIN ancestry a ON c.parent_plan_id=a.plan_id WHERE NOT a.cycle
)
INSERT INTO catalog_plan_lineage(plan_id,commercial_revision_id,technical_revision_id,compatibility_mapping_id,parent_plan_id,root_plan_id,lineage_depth,fork_reason)
SELECT p.id,cr.id,m.technical_revision_id,m.id,
       parent.id,a.root_id,a.depth,p.version_notes
FROM plans p JOIN ancestry a ON a.plan_id=p.id AND NOT a.cycle
LEFT JOIN plans parent ON parent.id=p.parent_plan_id
JOIN service_profiles sp ON sp.id=p.service_profile_id
JOIN catalog_commercial_templates c
  ON c.stable_key='legacy-plan:'||p.id
JOIN catalog_commercial_template_revisions cr
  ON cr.template_id=c.id
 AND cr.revision=GREATEST(COALESCE(p.version,1),1)
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||p.service_profile_id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(
   catalog_legacy_plan_technical_snapshot(to_jsonb(p),to_jsonb(sp))::text
 )
JOIN LATERAL (
  SELECT current_mapping.id,current_mapping.technical_revision_id
    FROM catalog_compatibility_mappings current_mapping
   WHERE current_mapping.commercial_revision_id=cr.id
     AND current_mapping.mapping_kind='PRIMARY'
     AND current_mapping.is_primary=true
     AND current_mapping.status IN ('active','blocked','quarantined')
     AND current_mapping.effective_to IS NULL
   ORDER BY CASE WHEN current_mapping.status='active' THEN 0 ELSE 1 END,
            current_mapping.compatibility_version DESC
   LIMIT 1
) m ON true
WHERE catalog_plan_ancestry_complete(p.id)
ON CONFLICT(plan_id) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'plans',p.id,'SERVICE_PROFILE_MISSING',jsonb_build_object('name',p.name)
FROM plans p WHERE p.service_profile_id IS NULL
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'matrixx_service_configs',m.id,'EXTERNAL_TEMPLATE_UNVERIFIED',
       jsonb_build_object('legacyTemplateId',m.template_id,'status',m.status)
FROM matrixx_service_configs m
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'plans',p.id,'PARENT_PLAN_MISSING',
       jsonb_build_object('parentPlanId',p.parent_plan_id)
FROM plans p LEFT JOIN plans parent ON parent.id=p.parent_plan_id
WHERE p.parent_plan_id IS NOT NULL AND parent.id IS NULL
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'plans',p.id,'PARENT_ANCESTRY_INCOMPLETE',
       jsonb_build_object('parentPlanId',p.parent_plan_id)
FROM plans p
WHERE p.parent_plan_id IS NOT NULL
  AND NOT catalog_plan_parent_cycle(p.id)
  AND NOT catalog_plan_ancestry_complete(p.id)
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'plans',p.id,'PARENT_PLAN_CYCLE',
       jsonb_build_object('parentPlanId',p.parent_plan_id)
FROM plans p
WHERE catalog_plan_parent_cycle(p.id)
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;

-- Only explicitly linked BOSS offerings become bindings. Freshness determines
-- status; ingesting a mirror alone never makes writes possible.
CREATE OR REPLACE FUNCTION catalog_legacy_boss_technical_snapshot(
  offering_row jsonb,
  profile_row jsonb
) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'serviceProfile',jsonb_build_object(
      'legacyServiceProfileId',profile_row->>'id',
      'code',profile_row->'code',
      'name',profile_row->'name',
      'country',profile_row->'country',
      'category',profile_row->'category',
      'enabledServices',profile_row->'enabled_services',
      'optionalServices',profile_row->'optional_services',
      'connectivity',profile_row->'connectivity',
      'simType',profile_row->'sim_type'
    ),
    'components',jsonb_build_object(
      'boss',jsonb_build_object(
        'offeringType',offering_row->'offering_type',
        'characteristics',COALESCE((
          SELECT jsonb_object_agg(
            c.name,
            jsonb_build_object(
              'valueType',c.value_type,'value',c.value,'unit',c.unit,
              'required',c.is_required
            )
          )
          FROM boss_catalog_offering_characteristics c
          WHERE c.offering_id=offering_row->>'id'
        ),'{}'::jsonb)
      )
    )
  )
$$;
CREATE OR REPLACE FUNCTION catalog_legacy_boss_technical_revision_id(
  offering_row jsonb,
  profile_row jsonb
) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(
    'technical-revision:boss-config:'||(profile_row->>'id')||':'||
    md5(catalog_legacy_boss_technical_snapshot(offering_row,profile_row)::text)
  )
$$;
WITH candidates AS (
  SELECT b.service_profile_id,
         catalog_legacy_boss_technical_snapshot(to_jsonb(b),to_jsonb(sp)) snapshot
    FROM boss_catalog_offerings b
    JOIN service_profiles sp ON sp.id=b.service_profile_id
), distinct_snapshots AS (
  SELECT DISTINCT service_profile_id,snapshot,md5(snapshot::text) content_hash
    FROM candidates
), ranked AS (
  SELECT d.*,
         dense_rank() OVER (
           PARTITION BY d.service_profile_id ORDER BY d.content_hash
         )::integer revision
    FROM distinct_snapshots d
)
INSERT INTO catalog_technical_template_revisions
  (id,template_id,revision,snapshot,content_hash,lifecycle_status,effective_from)
SELECT md5('technical-revision:boss-config:'||service_profile_id||':'||content_hash),
       tt.id,
       COALESCE((
         SELECT max(existing.revision)
           FROM catalog_technical_template_revisions existing
          WHERE existing.template_id=tt.id
       ),0)+revision,
       snapshot,content_hash,'active',now()
FROM ranked
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||ranked.service_profile_id
ON CONFLICT DO NOTHING;
INSERT INTO catalog_technical_components
  (id,technical_revision_id,component_key,configuration,owner_target,delivery_mode,content_hash)
SELECT md5('component:'||r.id||':service_profile'),r.id,'service_profile',
       r.snapshot->'serviceProfile','technical_catalog','internal_snapshot',
       md5((r.snapshot->'serviceProfile')::text)
FROM catalog_technical_template_revisions r
WHERE r.snapshot ? 'serviceProfile'
  AND r.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,component_key) DO NOTHING;
INSERT INTO catalog_setting_targets
  (id,technical_revision_id,setting_key,owner_target,delivery_mode,required)
SELECT md5('setting:'||r.id||':service_profile.'||k),r.id,
       'service_profile.'||k,
       'technical_catalog','internal_snapshot',true
FROM catalog_technical_template_revisions r
CROSS JOIN unnest(
  ARRAY['country','category','enabledServices','optionalServices','connectivity','simType']
) k
WHERE r.snapshot ? 'serviceProfile'
  AND r.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,setting_key) DO NOTHING;
INSERT INTO catalog_external_bindings
  (id,technical_revision_id,brand_id,environment,target,external_template_id,external_version,status,metadata,created_at)
SELECT md5('binding:boss:'||b.id),
       tr.id,
       b.brand_id,b.environment,'boss',b.external_offering_id,b.version,
       CASE WHEN b.source_state='live' AND b.lifecycle_status='active'
                  AND (b.fresh_until IS NULL OR b.fresh_until>now()) THEN 'active'
            WHEN b.source_state='stale' THEN 'stale' ELSE 'unverified' END,
       jsonb_build_object('legacyBossOfferingId',b.id),COALESCE(b.created_at,now())
FROM boss_catalog_offerings b
JOIN service_profiles sp ON sp.id=b.service_profile_id
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||b.service_profile_id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(
   catalog_legacy_boss_technical_snapshot(to_jsonb(b),to_jsonb(sp))::text
 )
ON CONFLICT(technical_revision_id,brand_id,environment,target,external_template_id) DO NOTHING;
INSERT INTO catalog_technical_components
  (id,technical_revision_id,component_key,configuration,owner_target,delivery_mode,external_binding_id,content_hash)
SELECT md5('component:'||catalog_legacy_boss_technical_revision_id(to_jsonb(b),to_jsonb(sp))||':boss'),
       tr.id,
       'boss',
       jsonb_build_object(
         'offeringType',b.offering_type,
         'characteristics',COALESCE((
           SELECT jsonb_object_agg(
             c.name,
             jsonb_build_object(
               'valueType',c.value_type,'value',c.value,'unit',c.unit,
               'required',c.is_required
             )
           )
           FROM boss_catalog_offering_characteristics c
           WHERE c.offering_id=b.id
         ),'{}'::jsonb)
       ),
       'boss','boss_characteristic',NULL,
       md5(jsonb_build_object(
         'offeringType',b.offering_type,
         'characteristics',COALESCE((
           SELECT jsonb_object_agg(
             c.name,
             jsonb_build_object(
               'valueType',c.value_type,'value',c.value,'unit',c.unit,
               'required',c.is_required
             )
           )
           FROM boss_catalog_offering_characteristics c
           WHERE c.offering_id=b.id
         ),'{}'::jsonb)
       )::text)
FROM boss_catalog_offerings b
JOIN service_profiles sp ON sp.id=b.service_profile_id
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||b.service_profile_id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(
   catalog_legacy_boss_technical_snapshot(to_jsonb(b),to_jsonb(sp))::text
 )
WHERE tr.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,component_key) DO NOTHING;
INSERT INTO catalog_setting_targets
  (id,technical_revision_id,setting_key,owner_target,delivery_mode,required)
SELECT md5('setting:'||catalog_legacy_boss_technical_revision_id(to_jsonb(b),to_jsonb(sp))||':boss:'||c.name),
       tr.id,
       'boss.'||c.name,
       'boss','boss_characteristic',c.is_required
FROM boss_catalog_offerings b
JOIN service_profiles sp ON sp.id=b.service_profile_id
JOIN boss_catalog_offering_characteristics c ON c.offering_id=b.id
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||b.service_profile_id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(
   catalog_legacy_boss_technical_snapshot(to_jsonb(b),to_jsonb(sp))::text
 )
WHERE tr.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,setting_key) DO NOTHING;

INSERT INTO catalog_external_bindings
  (id,technical_revision_id,brand_id,environment,target,external_template_id,status,metadata)
SELECT md5('binding:direct_hss:'||p.id||':'||p.hss_apn_profile_id),
       tr.id,
       p.brand_id,'legacy_unknown','direct_hss',p.hss_apn_profile_id,'quarantined',
       jsonb_build_object('legacyPlanId',p.id,'source','plans.hss_apn_profile_id')
FROM plans p
JOIN service_profiles sp ON sp.id=p.service_profile_id
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||p.service_profile_id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(
   catalog_legacy_plan_technical_snapshot(to_jsonb(p),to_jsonb(sp))::text
 )
WHERE p.brand_id IS NOT NULL AND p.service_profile_id IS NOT NULL
  AND p.hss_enabled=true AND p.hss_apn_profile_id IS NOT NULL
ON CONFLICT(technical_revision_id,brand_id,environment,target,external_template_id) DO NOTHING;

-- Legacy OCS/HSS configuration becomes immutable technical intent whether or
-- not a deployment binding exists. OCS wallet/rating-group values are settings,
-- not deployment identifiers, so they are never promoted to external bindings.
INSERT INTO catalog_technical_components
  (id,technical_revision_id,component_key,configuration,owner_target,delivery_mode,external_binding_id,content_hash)
SELECT md5('component:'||catalog_legacy_plan_technical_revision_id(to_jsonb(p),to_jsonb(sp))||':ocs'),
       tr.id,
       'ocs',
       jsonb_build_object(
         'enabled',p.ocs_enabled,'sharedWalletEnabled',p.ocs_shared_wallet_enabled,
         'sharedWalletId',p.ocs_shared_wallet_id,'balanceThreshold',p.ocs_balance_threshold,
         'balanceWebhookUrl',p.ocs_balance_webhook_url,'topUpWebhookUrl',p.ocs_top_up_webhook_url,
         'deductionWebhookUrl',p.ocs_deduction_webhook_url,'ratingGroup',p.ocs_rating_group,
         'quotaManagement',p.ocs_quota_management,'reservationUnits',p.ocs_reservation_units
       ),
       'direct_ocs','unbound',NULL,
       md5(jsonb_build_object(
         'enabled',p.ocs_enabled,'sharedWalletEnabled',p.ocs_shared_wallet_enabled,
         'sharedWalletId',p.ocs_shared_wallet_id,'balanceThreshold',p.ocs_balance_threshold,
         'balanceWebhookUrl',p.ocs_balance_webhook_url,'topUpWebhookUrl',p.ocs_top_up_webhook_url,
         'deductionWebhookUrl',p.ocs_deduction_webhook_url,'ratingGroup',p.ocs_rating_group,
         'quotaManagement',p.ocs_quota_management,'reservationUnits',p.ocs_reservation_units
       )::text)
FROM plans p
JOIN service_profiles sp ON sp.id=p.service_profile_id
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||p.service_profile_id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(
   catalog_legacy_plan_technical_snapshot(to_jsonb(p),to_jsonb(sp))::text
 )
WHERE p.service_profile_id IS NOT NULL AND p.ocs_enabled=true
  AND tr.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,component_key) DO NOTHING;
INSERT INTO catalog_technical_components
  (id,technical_revision_id,component_key,configuration,owner_target,delivery_mode,external_binding_id,content_hash)
SELECT md5('component:'||catalog_legacy_plan_technical_revision_id(to_jsonb(p),to_jsonb(sp))||':hss'),
       tr.id,
       'hss',
       jsonb_build_object(
         'enabled',p.hss_enabled,'apnBindingPresent',p.hss_apn_profile_id IS NOT NULL,'apnName',p.hss_apn_name,
         'qosProfileId',p.hss_qos_profile_id,'qci',p.hss_qci_value,'arpPriority',p.hss_arp_priority,
         'arpPreemptionCapability',p.hss_arp_preemption_capability,
         'arpPreemptionVulnerability',p.hss_arp_preemption_vulnerability,
         'ambrUplink',p.hss_ambr_uplink,'ambrDownlink',p.hss_ambr_downlink,
         'networkAccess3g',p.hss_network_access_3g,'networkAccess4g',p.hss_network_access_4g,
         'networkAccess5g',p.hss_network_access_5g,'roamingRestriction',p.hss_roaming_restriction
       ),
       'direct_hss','unbound',
       NULL,
       md5(jsonb_build_object(
         'enabled',p.hss_enabled,'apnBindingPresent',p.hss_apn_profile_id IS NOT NULL,'apnName',p.hss_apn_name,
         'qosProfileId',p.hss_qos_profile_id,'qci',p.hss_qci_value,'arpPriority',p.hss_arp_priority,
         'arpPreemptionCapability',p.hss_arp_preemption_capability,
         'arpPreemptionVulnerability',p.hss_arp_preemption_vulnerability,
         'ambrUplink',p.hss_ambr_uplink,'ambrDownlink',p.hss_ambr_downlink,
         'networkAccess3g',p.hss_network_access_3g,'networkAccess4g',p.hss_network_access_4g,
         'networkAccess5g',p.hss_network_access_5g,'roamingRestriction',p.hss_roaming_restriction
       )::text)
FROM plans p
JOIN service_profiles sp ON sp.id=p.service_profile_id
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||p.service_profile_id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(
   catalog_legacy_plan_technical_snapshot(to_jsonb(p),to_jsonb(sp))::text
 )
WHERE p.service_profile_id IS NOT NULL AND p.hss_enabled=true
  AND tr.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,component_key) DO NOTHING;
INSERT INTO catalog_setting_targets
  (id,technical_revision_id,setting_key,owner_target,delivery_mode,required)
SELECT md5('setting:ocs:'||p.id||':'||k),
       tr.id,
       'ocs.'||k,'direct_ocs','unbound',false
FROM plans p
JOIN service_profiles sp ON sp.id=p.service_profile_id
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||p.service_profile_id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(
   catalog_legacy_plan_technical_snapshot(to_jsonb(p),to_jsonb(sp))::text
 )
CROSS JOIN unnest(ARRAY[
  'sharedWalletEnabled','sharedWalletId','balanceThreshold','balanceWebhookUrl',
  'topUpWebhookUrl','deductionWebhookUrl','ratingGroup','quotaManagement','reservationUnits'
]) k
WHERE p.service_profile_id IS NOT NULL AND p.ocs_enabled=true
  AND tr.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,setting_key) DO NOTHING;
INSERT INTO catalog_setting_targets
  (id,technical_revision_id,setting_key,owner_target,delivery_mode,required)
SELECT md5('setting:hss:'||p.id||':'||k),
       tr.id,
       'hss.'||k,'direct_hss',
       'unbound',false
FROM plans p
JOIN service_profiles sp ON sp.id=p.service_profile_id
JOIN catalog_technical_templates tt
  ON tt.stable_key='service-profile:'||p.service_profile_id
JOIN catalog_technical_template_revisions tr
  ON tr.template_id=tt.id
 AND tr.content_hash=md5(
   catalog_legacy_plan_technical_snapshot(to_jsonb(p),to_jsonb(sp))::text
 )
CROSS JOIN unnest(ARRAY[
  'apnBinding','apnName','qosProfileId','qci','arpPriority',
  'arpPreemptionCapability','arpPreemptionVulnerability','ambrUplink','ambrDownlink',
  'networkAccess3g','networkAccess4g','networkAccess5g','roamingRestriction'
]) k
WHERE p.service_profile_id IS NOT NULL AND p.hss_enabled=true
  AND tr.definition_sealed_at IS NULL
ON CONFLICT(technical_revision_id,setting_key) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'plans',p.id,'DIRECT_TARGET_ID_MISSING',
       jsonb_build_object('ocsEnabled',p.ocs_enabled,'hssEnabled',p.hss_enabled)
FROM plans p
WHERE (p.ocs_enabled AND p.ocs_shared_wallet_id IS NULL AND p.ocs_rating_group IS NULL)
   OR (p.hss_enabled AND p.hss_apn_profile_id IS NULL)
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'plans',p.id,'DIRECT_TARGET_BINDING_UNVERIFIED',
       jsonb_build_object('ocsEnabled',p.ocs_enabled,'hssEnabled',p.hss_enabled)
FROM plans p
WHERE COALESCE(p.ocs_enabled,false) OR COALESCE(p.hss_enabled,false)
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'boss_catalog_offerings',b.id,'TECHNICAL_MAPPING_MISSING',
       jsonb_build_object('brandId',b.brand_id,'environment',b.environment,
         'externalOfferingId',b.external_offering_id)
FROM boss_catalog_offerings b WHERE b.service_profile_id IS NULL
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'user_service_template_assignments',a.id,'SERVICE_INSTANCE_SCOPE_MISSING',
       jsonb_build_object('userId',a.user_id,'serviceProfileId',a.service_profile_id)
FROM user_service_template_assignments a
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;

-- Subscription-scoped immutable assignment snapshots and initial history.
INSERT INTO catalog_assignments
  (id,subscription_id,service_instance_key,user_id,plan_id,service_kind,line_key,
   originating_order_id,external_service_id,commercial_revision_id,technical_revision_id,
   compatibility_mapping_id,revision,snapshot,status,effective_from,created_at,updated_at)
SELECT md5('assignment:subscription:'||s.id),s.id,'subscription:'||s.id,s.user_id,s.plan_id,'primary',
       COALESCE(s.external_subscription_id,s.iccid,s.msisdn),o.id,s.external_subscription_id,
       l.commercial_revision_id,m.technical_revision_id,m.id,1,
       jsonb_build_object('subscriptionId',s.id,'planId',s.plan_id,
         'userId',s.user_id,'lineKey',COALESCE(s.external_subscription_id,s.iccid,s.msisdn),
         'originatingOrderId',o.id,'externalServiceId',s.external_subscription_id,
         'commercialRevisionId',l.commercial_revision_id,'technicalRevisionId',m.technical_revision_id,
         'compatibilityMappingId',m.id),
       CASE WHEN m.status='active' THEN 'active' ELSE 'quarantined' END,
       COALESCE(s.activated_at,s.created_at,now()),COALESCE(s.created_at,now()),COALESCE(s.updated_at,now())
FROM user_subscriptions s
JOIN catalog_plan_lineage l ON l.plan_id=s.plan_id
JOIN catalog_compatibility_mappings m ON m.id=l.compatibility_mapping_id
  AND m.mapping_kind='PRIMARY' AND m.is_primary=true
LEFT JOIN LATERAL (
  SELECT id FROM orders WHERE subscription_id=s.id ORDER BY created_at ASC, id ASC LIMIT 1
) o ON true
ON CONFLICT(service_instance_key) DO NOTHING;
INSERT INTO catalog_assignment_history(id,assignment_id,revision,action,snapshot,effective_at,created_at)
SELECT md5('assignment-history:'||a.id||':1'),a.id,1,'migrated',a.snapshot,a.effective_from,a.created_at
FROM catalog_assignments a ON CONFLICT(assignment_id,revision) DO NOTHING;

-- Orders and old user-scoped assignments remain compatibility/audit records.
-- Incomplete subscriptions/orders are review-only and cannot create a
-- canonical orderable assignment.
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'user_subscriptions',s.id::text,'CANONICAL_ASSIGNMENT_MISSING',
       jsonb_build_object('planId',s.plan_id,'status',s.status)
FROM user_subscriptions s
LEFT JOIN catalog_assignments a ON a.subscription_id=s.id WHERE a.id IS NULL
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;
INSERT INTO catalog_migration_reviews(source_table,source_id,reason_code,details)
SELECT 'orders',o.id::text,'CANONICAL_ASSIGNMENT_MISSING',
       jsonb_build_object('subscriptionId',o.subscription_id,'planId',o.plan_id,'status',o.status)
FROM orders o
LEFT JOIN catalog_assignments a ON a.subscription_id=o.subscription_id
WHERE o.subscription_id IS NOT NULL AND a.id IS NULL
ON CONFLICT(source_table,source_id,reason_code) DO NOTHING;

-- All future subscription writers, including legacy raw-SQL paths, use the
-- same fail-closed orderability rule and receive an atomic initial assignment.
-- Native manual reservations are not catalogue publication decisions. Validate
-- their exact owned production line and active base before exempting INSERT.
CREATE OR REPLACE FUNCTION catalog_is_native_manual_reservation(s user_subscriptions)
RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE automatic_ok boolean := false;
BEGIN
  IF s.metadata->>'source'='auto_reload' AND to_regclass('auto_reload_live_attempts') IS NOT NULL THEN
    SELECT EXISTS(
      SELECT 1 FROM auto_reload_live_attempts a JOIN auto_reload_live_items i ON i.id=a.item_id
      WHERE a.intent_id=s.metadata->>'topUpIntentId' AND a.state='helper_started'
        AND i.user_id=s.user_id AND i.carrier_line_id=s.metadata->>'lineId'
        AND i.snapshot->>'planId'=s.plan_id
        AND i.snapshot->>'baseSubscriptionId'=s.metadata->>'topUpOf'
        AND a.amount=s.metadata->>'paymentAmount' AND a.currency=s.metadata->>'paymentCurrency'
    ) INTO automatic_ok;
  END IF;
  RETURN COALESCE(
    s.status='created' AND s.plan_id='07e0b1a8-9958-4417-9571-b7d1c1bfa2c8'
    AND s.metadata->>'topUp'='true'
    AND s.metadata->>'fulfillmentPath'='oxio_native_manual'
    AND (s.metadata->>'source' IN ('self_service','admin') OR automatic_ok)
    AND s.metadata->>'carrierEnvironment'='production'
    AND s.metadata->>'paymentMode'='test'
    AND s.metadata->>'paymentExecution'='simulated'
    AND length(s.metadata->>'reservationToken')>0
    AND length(s.metadata->>'topUpIntentId')>0
    AND EXISTS (
      SELECT 1 FROM user_subscriptions b JOIN oxio_lines l ON l.subscription_id=b.id
       WHERE b.id::text=s.metadata->>'topUpOf' AND b.user_id=s.user_id
         AND b.plan_id=s.plan_id AND b.status='active'
         AND COALESCE(b.metadata->>'topUp','false')<>'true'
         AND l.user_id=s.user_id AND l.line_id=s.metadata->>'lineId'
         AND l.oxio_environment='production' AND l.archived_at IS NULL
         AND upper(l.status) IN ('ACTIVE','ACTIVATED')
    )
    AND EXISTS (
      SELECT 1 FROM topup_purchase_guards g WHERE g.user_id=s.user_id
        AND g.plan_id=s.plan_id AND g.held=true
        AND g.claimed_at>now()-interval '10 minutes'
    ), false);
END;
$$;

CREATE OR REPLACE FUNCTION catalog_require_orderable_subscription_plan()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' AND catalog_is_native_manual_reservation(NEW) THEN
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE' AND NEW.plan_id IS NOT DISTINCT FROM OLD.plan_id THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM catalog_plan_lineage l
      JOIN catalog_commercial_template_revisions cr
        ON cr.id=l.commercial_revision_id
      JOIN catalog_compatibility_mappings m
        ON m.id=l.compatibility_mapping_id
       AND m.commercial_revision_id=cr.id
       AND m.technical_revision_id=l.technical_revision_id
      JOIN catalog_technical_template_revisions tr
        ON tr.id=l.technical_revision_id
     WHERE l.plan_id=NEW.plan_id
       AND cr.lifecycle_status='active'
       AND cr.orderable=true
       AND cr.effective_from<=now()
       AND (cr.effective_to IS NULL OR cr.effective_to>now())
       AND m.status='active'
       AND m.mapping_kind='PRIMARY'
       AND m.is_primary=true
       AND m.effective_from<=now()
       AND (m.effective_to IS NULL OR m.effective_to>now())
       AND tr.lifecycle_status='active'
       AND tr.effective_from<=now()
       AND (tr.effective_to IS NULL OR tr.effective_to>now())
       AND NOT EXISTS (
         SELECT 1 FROM catalog_migration_reviews review
          WHERE review.source_table='plans'
            AND review.source_id=NEW.plan_id
            AND review.status='pending'
            AND review.orderable=false
       )
  ) THEN
    RAISE EXCEPTION 'plan % is not orderable through the canonical catalog',NEW.plan_id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_subscriptions_catalog_orderable ON user_subscriptions;
CREATE TRIGGER user_subscriptions_catalog_orderable
  BEFORE INSERT OR UPDATE OF plan_id ON user_subscriptions
  FOR EACH ROW EXECUTE FUNCTION catalog_require_orderable_subscription_plan();

CREATE OR REPLACE FUNCTION catalog_create_initial_subscription_assignment()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lineage catalog_plan_lineage%ROWTYPE;
DECLARE assignment_id varchar;
DECLARE assignment_snapshot jsonb;
BEGIN
  IF catalog_is_native_manual_reservation(NEW) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO lineage FROM catalog_plan_lineage WHERE plan_id=NEW.plan_id;
  assignment_id := gen_random_uuid()::text;
  assignment_snapshot := jsonb_build_object(
    'subscriptionId',NEW.id,
    'planId',NEW.plan_id,
    'userId',NEW.user_id,
    'lineKey',COALESCE(NEW.external_subscription_id,NEW.iccid,NEW.msisdn),
    'externalServiceId',NEW.external_subscription_id,
    'commercialRevisionId',lineage.commercial_revision_id,
    'technicalRevisionId',lineage.technical_revision_id,
    'compatibilityMappingId',lineage.compatibility_mapping_id
  );
  INSERT INTO catalog_assignments(
    id,subscription_id,service_instance_key,user_id,plan_id,line_key,service_kind,
    external_service_id,commercial_revision_id,technical_revision_id,
    compatibility_mapping_id,revision,snapshot,status,effective_from
  ) VALUES (
    assignment_id,NEW.id,'subscription:'||NEW.id,NEW.user_id,NEW.plan_id,
    COALESCE(NEW.external_subscription_id,NEW.iccid,NEW.msisdn),'primary',
    NEW.external_subscription_id,lineage.commercial_revision_id,
    lineage.technical_revision_id,lineage.compatibility_mapping_id,1,
    assignment_snapshot,
    CASE
      WHEN NEW.status='active' THEN 'active'
      WHEN NEW.status='suspended' THEN 'suspended'
      WHEN NEW.status='cancelled' THEN 'ended'
      ELSE 'quarantined'
    END,
    COALESCE(NEW.activated_at,NEW.created_at,now())
  );
  INSERT INTO catalog_assignment_history(
    assignment_id,revision,action,snapshot,effective_at
  ) VALUES (
    assignment_id,1,'assigned',assignment_snapshot,
    COALESCE(NEW.activated_at,NEW.created_at,now())
  );
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_subscriptions_catalog_assignment ON user_subscriptions;
CREATE TRIGGER user_subscriptions_catalog_assignment
  AFTER INSERT ON user_subscriptions
  FOR EACH ROW EXECUTE FUNCTION catalog_create_initial_subscription_assignment();

CREATE OR REPLACE FUNCTION catalog_reassign_subscription_plan()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lineage catalog_plan_lineage%ROWTYPE;
DECLARE current_assignment catalog_assignments%ROWTYPE;
DECLARE next_revision integer;
DECLARE assignment_snapshot jsonb;
BEGIN
  SELECT * INTO lineage FROM catalog_plan_lineage WHERE plan_id=NEW.plan_id;
  SELECT * INTO current_assignment
    FROM catalog_assignments
   WHERE service_instance_key='subscription:'||NEW.id
   FOR UPDATE;
  IF current_assignment.id IS NULL THEN
    RAISE EXCEPTION 'canonical assignment missing for subscription %',NEW.id;
  END IF;
  next_revision := current_assignment.revision+1;
  assignment_snapshot := jsonb_build_object(
    'subscriptionId',NEW.id,
    'planId',NEW.plan_id,
    'userId',NEW.user_id,
    'lineKey',COALESCE(
      current_assignment.line_key,
      NEW.external_subscription_id,NEW.iccid,NEW.msisdn
    ),
    'originatingOrderId',current_assignment.originating_order_id,
    'externalServiceId',COALESCE(
      current_assignment.external_service_id,
      NEW.external_subscription_id
    ),
    'commercialRevisionId',lineage.commercial_revision_id,
    'technicalRevisionId',lineage.technical_revision_id,
    'compatibilityMappingId',lineage.compatibility_mapping_id
  );
  UPDATE catalog_assignments
     SET plan_id=NEW.plan_id,
         line_key=COALESCE(
           current_assignment.line_key,
           NEW.external_subscription_id,NEW.iccid,NEW.msisdn
         ),
         external_service_id=COALESCE(
           current_assignment.external_service_id,
           NEW.external_subscription_id
         ),
         commercial_revision_id=lineage.commercial_revision_id,
         technical_revision_id=lineage.technical_revision_id,
         compatibility_mapping_id=lineage.compatibility_mapping_id,
         revision=next_revision,
         snapshot=assignment_snapshot,
         status=CASE
           WHEN NEW.status='active' THEN 'active'
           WHEN NEW.status='suspended' THEN 'suspended'
           ELSE 'ended'
         END,
         effective_from=now(),
         effective_to=NULL,
         updated_at=now()
   WHERE id=current_assignment.id;
  INSERT INTO catalog_assignment_history(
    assignment_id,revision,action,snapshot,effective_at
  ) VALUES (
    current_assignment.id,next_revision,'reassigned',assignment_snapshot,now()
  );
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS user_subscriptions_catalog_reassignment ON user_subscriptions;
CREATE TRIGGER user_subscriptions_catalog_reassignment
  AFTER UPDATE OF plan_id ON user_subscriptions
  FOR EACH ROW
  WHEN (OLD.plan_id IS DISTINCT FROM NEW.plan_id)
  EXECUTE FUNCTION catalog_reassign_subscription_plan();

UPDATE catalog_technical_template_revisions
   SET definition_sealed_at=COALESCE(definition_sealed_at,now());