/**
 * Local-only canonical catalog fixture for HTTP validation checks.
 *
 * This is deliberately a complete, readiness-approved *simulation* chain.
 * It has no external binding, BOSS configuration, or carrier identifier, so
 * creating it cannot submit or represent a real carrier service.  Its stable
 * identities are retained: subscriptions created by the validation trigger
 * immutable assignment history and therefore must never be removed.
 */

const BASE_FIXTURE = {
  // Catalog read endpoints validate these external identities as UUIDs. Keep
  // every fixture identity UUID-shaped so the local fixture cannot poison an
  // admin selector or a readiness URL.
  organizationId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818101",
  brandId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818102",
  profileId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818103",
  contractId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818104",
  planId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818105",
  commercialTemplateId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818106",
  commercialRevisionId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818107",
  // v2 supersedes the initial fixture revision, which was sealed before its
  // component could be written. Keep that immutable failed revision as audit
  // evidence; the v2 identity follows the required open -> component -> seal
  // lifecycle.
  technicalTemplateId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818108",
  technicalRevisionId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818109",
  mappingId: "6f1c11a0-6af8-4d4f-8ca1-1fa4d3818110",
};

const LEGACY_FIXTURE = {
  brandId: "validation-simulation-brand-v1",
  profileId: "validation-simulation-profile-v1",
  contractId: "validation-simulation-contract-v1",
  planId: "validation-simulation-canonical-plan-v1",
  commercialTemplateId: "validation-simulation-commercial-template-v1",
  commercialRevisionId: "validation-simulation-commercial-revision-v1",
  technicalTemplateIds: [
    "validation-simulation-technical-template-v1",
    "validation-simulation-technical-template-v2",
  ],
};

function assertSimulationDatabase() {
  if (process.env.REPLIT_DEPLOYMENT === "1" || process.env.NODE_ENV === "production" || process.env.BOSS_ENVIRONMENT === "production") {
    throw new Error(
      "Refusing to create the subscriber validation simulation fixture in a production environment",
    );
  }
}

/**
 * The first fixture attempt used descriptive IDs. It failed before any
 * subscriber could be created, but it can still be an active option in a UI
 * selector. Retire only these exact fixture records and only when they have
 * no live subscription reference; immutable revisions/history are retained.
 */
async function retireLegacyNonUuidFixture(pool) {
  await pool.query(
    `UPDATE plans
        SET status = 'inactive'
      WHERE id = $1::varchar
        AND NOT EXISTS (
          SELECT 1 FROM user_subscriptions
           WHERE plan_id = $1::varchar
             AND status <> 'cancelled'
        )`,
    [LEGACY_FIXTURE.planId],
  );
  await pool.query(
    `UPDATE brands
        SET status = 'inactive'
      WHERE id = $1::varchar
        AND NOT EXISTS (
          SELECT 1 FROM plans
           WHERE brand_id = $1::varchar
             AND status = 'active'
        )`,
    [LEGACY_FIXTURE.brandId],
  );
  await pool.query(
    `UPDATE service_profiles
        SET is_active = false
      WHERE id = $1::varchar
        AND NOT EXISTS (
          SELECT 1 FROM plans
           WHERE service_profile_id = $1::varchar
             AND status = 'active'
        )`,
    [LEGACY_FIXTURE.profileId],
  );
  await pool.query(
    `UPDATE wholesale_contracts
        SET status = 'terminated'
      WHERE id = $1::varchar
        AND NOT EXISTS (
          SELECT 1 FROM plans
           WHERE brand_id = $2::varchar
             AND status = 'active'
        )`,
    [LEGACY_FIXTURE.contractId, LEGACY_FIXTURE.brandId],
  );
  await pool.query(
    `UPDATE catalog_commercial_template_revisions
        SET lifecycle_status = 'retired',
            orderable = false
      WHERE id = $1::varchar
        AND NOT EXISTS (
          SELECT 1 FROM catalog_plan_lineage
           WHERE commercial_revision_id = $1::varchar
        )`,
    [LEGACY_FIXTURE.commercialRevisionId],
  );
  await pool.query(
    `UPDATE catalog_commercial_templates
        SET lifecycle_status = 'retired'
      WHERE id = $1::varchar
        AND NOT EXISTS (
          SELECT 1
            FROM catalog_commercial_template_revisions revision
            JOIN catalog_plan_lineage lineage
              ON lineage.commercial_revision_id = revision.id
           WHERE revision.template_id = $1::varchar
        )`,
    [LEGACY_FIXTURE.commercialTemplateId],
  );
  for (const technicalTemplateId of LEGACY_FIXTURE.technicalTemplateIds) {
    await pool.query(
      `UPDATE catalog_technical_templates
          SET lifecycle_status = 'retired'
        WHERE id = $1::varchar
          AND NOT EXISTS (
            SELECT 1
              FROM catalog_technical_template_revisions revision
              JOIN catalog_plan_lineage lineage
                ON lineage.technical_revision_id = revision.id
             WHERE revision.template_id = $1::varchar
          )`,
      [technicalTemplateId],
    );
  }
}

/**
 * Creates a minimal but fully evaluated catalog chain after the caller has
 * proved that no existing plan passes the HTTP readiness gate.  The technical
 * component is internal_snapshot only; therefore readiness exercises the
 * normal commercial, brand, contract, revision, and mapping gates without
 * requiring or faking external carrier health.
 */
export async function ensureSubscriberActivationSimulationFixture(pool, portal = false) {
  // A second local commercial offer shares the existing internal-only technical
  // revision. Never rewrite the wireless fixture or add a fake carrier ID.
  const FIXTURE = portal ? {...BASE_FIXTURE,
    planId:'6f1c11a0-6af8-4d4f-8ca1-1fa4d3818205',commercialTemplateId:'6f1c11a0-6af8-4d4f-8ca1-1fa4d3818206',
    commercialRevisionId:'6f1c11a0-6af8-4d4f-8ca1-1fa4d3818207',mappingId:'6f1c11a0-6af8-4d4f-8ca1-1fa4d3818210'} : BASE_FIXTURE;
  assertSimulationDatabase();
  await retireLegacyNonUuidFixture(pool);

  await pool.query(
    `INSERT INTO organizations (id, name, description, status)
     VALUES ($1, 'Validation Simulation Organization',
             'Local-only validation fixture; not a production organization.',
             'active')
     ON CONFLICT (id) DO NOTHING`,
    [FIXTURE.organizationId],
  );
  await pool.query(
    `INSERT INTO service_profiles
       (id, code, name, description, country, category, enabled_services,
        optional_services, connectivity, sim_type, is_active, is_system)
     VALUES
       ($1, 'validation_simulation_catalog_uuid_v1', 'Validation simulation service',
        'Local-only catalog readiness fixture; no carrier delivery.', 'USA',
        'consumer', '[]'::jsonb, '[]'::jsonb, '["LTE"]'::jsonb, 'eSIM', true, false)
     ON CONFLICT (id) DO NOTHING`,
    [FIXTURE.profileId],
  );
  await pool.query(
    `INSERT INTO brands (id, organization_id, name, description, status)
     VALUES ($1, $2, 'Validation Simulation Brand',
             'Local-only validation fixture; not a carrier brand.', 'active')
     ON CONFLICT (id) DO UPDATE
       SET organization_id = EXCLUDED.organization_id`,
    [FIXTURE.brandId, FIXTURE.organizationId],
  );
  await pool.query(
    `INSERT INTO brand_service_profiles (brand_id, service_profile_id)
     SELECT $1::varchar, $2::varchar
      WHERE NOT EXISTS (
        SELECT 1 FROM brand_service_profiles
         WHERE brand_id = $1::varchar
           AND service_profile_id = $2::varchar
      )`,
    [FIXTURE.brandId, FIXTURE.profileId],
  );
  await pool.query(
    `INSERT INTO wholesale_contracts
       (id, brand_id, name, contract_type, status, effective_date,
        expiration_date, notes)
     VALUES
       ($1, $2, 'Validation simulation contract', 'simulation', 'active',
        $3, $4, 'Local-only readiness fixture. No supplier or carrier service.')
     ON CONFLICT (id) DO NOTHING`,
    [
      FIXTURE.contractId,
      FIXTURE.brandId,
      new Date(Date.now() - 24 * 60 * 60_000).toISOString(),
      new Date(Date.now() + 365 * 24 * 60 * 60_000).toISOString(),
    ],
  );
  await pool.query(
    `INSERT INTO contract_service_profiles (contract_id, service_profile_id)
     SELECT $1::varchar, $2::varchar
      WHERE NOT EXISTS (
        SELECT 1 FROM contract_service_profiles
         WHERE contract_id = $1::varchar
           AND service_profile_id = $2::varchar
      )`,
    [FIXTURE.contractId, FIXTURE.profileId],
  );
  await pool.query(
    `INSERT INTO plans
       (id, name, description, eligibility, country, plan_class, recurrence,
        duration, price, currency, status, plan_identifier, version,
        is_global, service_type, service_profile_id, brand_id)
     VALUES
       ($1, 'Validation Simulation Plan',
        'Local-only plan used solely by subscriber release validation.',
        'Individual', ARRAY['US'], 'Base', 'Subscription', 'CalendarMonth',
        1.00, 'USD', 'active', $4, 1, false,
        $5, $2, $3)
     ON CONFLICT (id) DO NOTHING`,
    [FIXTURE.planId, FIXTURE.profileId, FIXTURE.brandId, portal?'VALIDATION-PORTAL-SIMULATION':'VALIDATION-SIMULATION-UUID-V1', portal?'broadband':'wireless'],
  );
  await pool.query(
    `INSERT INTO catalog_commercial_templates
       (id, stable_key, name, lifecycle_status)
     VALUES ($1, $2, 'Validation simulation commercial', 'active')
     ON CONFLICT (id) DO NOTHING`,
    [FIXTURE.commercialTemplateId, `legacy-plan:${FIXTURE.planId}`],
  );
  await pool.query(
    `INSERT INTO catalog_commercial_template_revisions
       (id, template_id, revision, snapshot, content_hash, lifecycle_status,
        orderable, effective_from)
     VALUES
       ($1, $2, 1,
        '{"name":"Validation Simulation Plan","planData":{"name":"Validation Simulation Plan","price":"1.00","country":["US"],"recurrence":"Subscription","eligibility":"Individual"}}'::jsonb,
        'validation-simulation-commercial-content-v1', 'active', true,
        NOW() - interval '1 minute')
     ON CONFLICT (id) DO NOTHING`,
    [FIXTURE.commercialRevisionId, FIXTURE.commercialTemplateId],
  );
  await pool.query(
    `INSERT INTO catalog_technical_templates
       (id, stable_key, legacy_service_profile_id, name, lifecycle_status)
     VALUES ($1, 'validation-simulation-technical-uuid-v1', $2,
             'Validation simulation technical', 'active')
     ON CONFLICT (id) DO NOTHING`,
    [FIXTURE.technicalTemplateId, FIXTURE.profileId],
  );
  await pool.query(
    `INSERT INTO catalog_technical_template_revisions
       (id, template_id, revision, snapshot, content_hash, lifecycle_status,
        effective_from, definition_sealed_at)
     VALUES
       ($1, $2, 1, '{"fixture":"validation-simulation-v1"}'::jsonb,
        'validation-simulation-technical-content-v1', 'active',
        NOW() - interval '1 minute', NULL)
     ON CONFLICT (id) DO NOTHING`,
    [FIXTURE.technicalRevisionId, FIXTURE.technicalTemplateId],
  );
  await pool.query(
    `INSERT INTO catalog_technical_components
       (technical_revision_id, component_key, configuration, owner_target,
        delivery_mode, content_hash)
     VALUES
       ($1, 'local-simulation', '{"mode":"simulation"}'::jsonb,
        'technical_catalog', 'internal_snapshot',
        'validation-simulation-component-content-v1')
     ON CONFLICT (technical_revision_id, component_key) DO NOTHING`,
    [FIXTURE.technicalRevisionId],
  );
  await pool.query(
    `UPDATE catalog_technical_template_revisions
        SET definition_sealed_at = NOW()
      WHERE id = $1::varchar
        AND definition_sealed_at IS NULL`,
    [FIXTURE.technicalRevisionId],
  );
  await pool.query(
    `INSERT INTO catalog_compatibility_mappings
       (id, commercial_revision_id, technical_revision_id,
        compatibility_version, mapping_kind, is_primary, status, constraints,
        effective_from)
     VALUES ($1, $2, $3, 1, 'PRIMARY', true, 'active', '{}'::jsonb,
             NOW() - interval '1 minute')
     ON CONFLICT (id) DO NOTHING`,
    [
      FIXTURE.mappingId,
      FIXTURE.commercialRevisionId,
      FIXTURE.technicalRevisionId,
    ],
  );
  await pool.query(
    `INSERT INTO catalog_plan_lineage
       (plan_id, commercial_revision_id, technical_revision_id,
        compatibility_mapping_id, root_plan_id, lineage_depth, fork_reason)
     VALUES ($1::varchar, $2::varchar, $3::varchar, $4::varchar, $1::varchar, 0,
             'Local-only subscriber activation validation simulation')
     ON CONFLICT (plan_id) DO NOTHING`,
    [
      FIXTURE.planId,
      FIXTURE.commercialRevisionId,
      FIXTURE.technicalRevisionId,
      FIXTURE.mappingId,
    ],
  );

  return FIXTURE.planId;
}
// Authenticate a dedicated development fixture instead of moving an Owner or
// relaxing the subscriber catalog boundary just to exercise a simulation.
export async function portalSimulationSession(pool, origin) {
  assertSimulationDatabase();
  if (!(await pool.query(`SELECT to_regclass('subscriber_portal_brands') AS tab`)).rows[0].tab ||
      (await pool.query(`SELECT count(*)::int AS n FROM subscriber_portal_brands WHERE builtin IS NOT NULL`)).rows[0].n!==2) return null;
  const planId=await ensureSubscriberActivationSimulationFixture(pool,true);
  const {randomUUID}=await import('node:crypto');
  const email='portal-simulation-subscriber@e2e.local';
  const existing=await pool.query(`SELECT u.id FROM users u WHERE u.email=$1 AND NOT (u.role='user' AND EXISTS
    (SELECT 1 FROM auth_identities a WHERE a.user_id=u.id AND a.issuer='dev-test-login' AND a.subject=$2))`,[email,`dev-test-login:${email}`]);
  if(existing.rowCount) throw Error('Validation subscriber identity conflict');
  const token=randomUUID();
  await pool.query(`INSERT INTO invites(email,role,status,token,expires_at) VALUES($1,'user','pending',$2,now()+interval '5 minutes')`,[email,token]);
  try {
    const res=await fetch(`${origin}/api/dev/test-login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({inviteToken:token,name:'Portal simulation subscriber'})});
    if(res.status!==201)throw Error(`Validation subscriber admission failed (${res.status})`);
    const user=await res.json();
    if(user.email!==email||user.role!=='user')throw Error('Unexpected validation subscriber');
    await pool.query(`INSERT INTO subscriber_portal_brands(brand_id,organization_id,launched) SELECT id,organization_id,true FROM brands WHERE id=$1 AND organization_id=$2 ON CONFLICT DO NOTHING`,[BASE_FIXTURE.brandId,BASE_FIXTURE.organizationId]);
    await pool.query(`INSERT INTO subscriber_portal_accounts(user_id,brand_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,[user.id,BASE_FIXTURE.brandId]);
    return {cookie:res.headers.get('set-cookie').split(';')[0],userId:user.id,planId};
  } finally {await pool.query('DELETE FROM invites WHERE token=$1',[token]);}
}
