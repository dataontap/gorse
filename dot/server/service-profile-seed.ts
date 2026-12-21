import { sessionPool } from "@shared/db";

// Real Dot plan ID for the GLOBAL PAYG plan (Task #688). Must stay in sync
// with server/plan-seed.ts.
const PAYG_PLAN_ID = "07e0b1a8-9958-4417-9571-b7d1c1bfa2c8";

interface SeedProfile {
  code: string;
  name: string;
  description: string;
  country: string;
  category: "consumer" | "data_only" | "m2m_iot" | "b2b_voice";
  enabledServices: string[];
  optionalServices: string[];
  connectivity: string[];
  simType: "SIM" | "eSIM" | "Both";
}

const DEFAULT_PROFILES: SeedProfile[] = [
  {
    code: "consumer_mobile_usa",
    name: "Consumer Mobile USA",
    description:
      "Standard consumer mobile profile for the United States — voice, SMS, and data with hotspot.",
    country: "USA",
    category: "consumer",
    enabledServices: ["voice", "sms", "data", "hotspot", "voicemail"],
    optionalServices: ["roaming"],
    connectivity: ["LTE", "5G"],
    simType: "Both",
  },
  {
    code: "consumer_mobile_mex",
    name: "Consumer Mobile Mexico",
    description:
      "Standard consumer mobile profile for Mexico — voice, SMS, and data with hotspot.",
    country: "Mexico",
    category: "consumer",
    enabledServices: ["voice", "sms", "data", "hotspot"],
    optionalServices: ["roaming"],
    connectivity: ["LTE"],
    simType: "Both",
  },
  {
    code: "data_only_sim_usa",
    name: "Data-Only SIM (USA)",
    description:
      "Data-only SIM profile for the United States — no voice or SMS, ideal for tablets, hotspots, and IoT data devices.",
    country: "USA",
    category: "data_only",
    enabledServices: ["data", "hotspot"],
    optionalServices: [],
    connectivity: ["LTE", "5G"],
    simType: "Both",
  },
  {
    code: "m2m_iot_usa",
    name: "M2M/IOT (USA)",
    description:
      "Machine-to-machine and IoT data profile for the United States — low-bandwidth telemetry devices.",
    country: "USA",
    category: "m2m_iot",
    enabledServices: ["data"],
    optionalServices: ["sms"],
    connectivity: ["LTE-M", "NB-IoT", "LTE"],
    simType: "SIM",
  },
  {
    code: "m2m_iot_mex",
    name: "M2M/IOT (Mexico)",
    description:
      "Machine-to-machine and IoT data profile for Mexico — low-bandwidth telemetry devices.",
    country: "Mexico",
    category: "m2m_iot",
    enabledServices: ["data"],
    optionalServices: ["sms"],
    connectivity: ["LTE-M", "LTE"],
    simType: "SIM",
  },
  {
    code: "b2b_voice_usa",
    name: "B2B Voice USA",
    description:
      "Business voice-centric profile for the United States — voice and SMS with optional data add-on.",
    country: "USA",
    category: "b2b_voice",
    enabledServices: ["voice", "sms", "voicemail"],
    optionalServices: ["data"],
    connectivity: ["LTE", "5G"],
    simType: "Both",
  },
];

/**
 * Idempotent DDL bootstrap for the Task #131 schema artifacts. We run this
 * on every server start so a fresh environment always has the new tables and
 * the `plans.service_profile_id` column even when `npm run db:push` cannot be
 * applied (the project's drizzle-kit invocation currently blocks on an
 * unrelated rename prompt — see follow-up task #137). The statements below
 * are guarded with IF NOT EXISTS / pg_attribute checks so re-running is a
 * no-op once the schema is in place.
 */
async function ensureSchema(client: import("pg").PoolClient): Promise<void> {
  // ID columns mirror the rest of the codebase's Drizzle convention:
  // varchar primary keys defaulted via gen_random_uuid()::text. This keeps
  // the bootstrap DDL aligned with shared/schema.ts (`varchar("id")...`) so
  // a fresh environment ends up with the same column types Drizzle expects,
  // avoiding silent type drift between bootstrap and `db:push`.
  await client.query(`
    CREATE TABLE IF NOT EXISTS service_profiles (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,
      code varchar(64) NOT NULL UNIQUE,
      name varchar(128) NOT NULL,
      description text,
      country varchar(64) NOT NULL,
      category varchar(32) NOT NULL,
      enabled_services jsonb NOT NULL DEFAULT '[]'::jsonb,
      optional_services jsonb NOT NULL DEFAULT '[]'::jsonb,
      connectivity jsonb NOT NULL DEFAULT '[]'::jsonb,
      sim_type varchar(16) NOT NULL DEFAULT 'Both',
      is_active boolean NOT NULL DEFAULT true,
      is_system boolean NOT NULL DEFAULT false,
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      updated_at timestamp with time zone NOT NULL DEFAULT now()
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS brand_service_profiles (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,
      brand_id varchar NOT NULL,
      service_profile_id varchar NOT NULL REFERENCES service_profiles(id) ON DELETE CASCADE,
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      UNIQUE (brand_id, service_profile_id)
    );
  `);
  await client.query(`
    CREATE TABLE IF NOT EXISTS contract_service_profiles (
      id varchar PRIMARY KEY DEFAULT gen_random_uuid()::text,
      contract_id varchar NOT NULL,
      service_profile_id varchar NOT NULL REFERENCES service_profiles(id) ON DELETE CASCADE,
      created_at timestamp with time zone NOT NULL DEFAULT now(),
      UNIQUE (contract_id, service_profile_id)
    );
  `);
  // Add the column if missing. We deliberately do NOT inline a REFERENCES
  // clause here — Postgres would auto-name the resulting constraint
  // `plans_service_profile_id_fkey`, which does not match the Drizzle
  // convention `plans_service_profile_id_service_profiles_id_fk`. The
  // explicit ADD CONSTRAINT block below handles the FK with the correct
  // name so `db:push` does not see drift (Task #151).
  await client.query(`
    DO $$ BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name='plans' AND column_name='service_profile_id'
      ) THEN
        ALTER TABLE plans ADD COLUMN service_profile_id varchar;
      END IF;
    END $$;
  `);

  // Normalize the foreign key on plans.service_profile_id so it always
  // ends up as exactly one constraint named after the Drizzle convention
  // (`plans_service_profile_id_service_profiles_id_fk`) with the right
  // ON DELETE behavior (RESTRICT — see the matching comment in
  // shared/schema.ts; SET NULL would conflict with the NOT NULL column).
  //
  // Convergent algorithm — runs at every boot, idempotent in all cases:
  //   1. Drop any extra FK on `service_profile_id` whose name OR
  //      ON DELETE clause does not match the desired definition.
  //   2. If no FK on `service_profile_id` remains, add one with the
  //      canonical name and ON DELETE RESTRICT.
  //
  // Every ALTER is wrapped in EXCEPTION WHEN undefined_object /
  // duplicate_object so a racing connection or manual cleanup never
  // aborts boot. The error `constraint "plans_service_profile_id_fkey"
  // of relation "plans" does not exist` (Task #151) was caused by a
  // bare DROP CONSTRAINT in an earlier version of this code that had no
  // such guard.
  await client.query(`
    DO $$
    DECLARE
      drizzle_name CONSTANT text := 'plans_service_profile_id_service_profiles_id_fk';
      desired_action CONSTANT char := 'r'; -- pg_constraint.confdeltype: r = RESTRICT
      r record;
      has_canonical boolean;
    BEGIN
      -- 1) Drop any FK on service_profile_id that is not exactly what we want.
      --    "Exactly what we want" = canonical name + ON DELETE RESTRICT +
      --    target = service_profiles(id). The target check guards against a
      --    manually corrupted canonical-named FK pointing at the wrong table.
      FOR r IN
        SELECT c.conname,
               c.confdeltype,
               c.conname = drizzle_name AS name_ok,
               c.confrelid = 'service_profiles'::regclass
                 AND c.confkey = ARRAY[
                   (SELECT attnum FROM pg_attribute
                     WHERE attrelid = 'service_profiles'::regclass
                       AND attname = 'id')
                 ] AS target_ok
          FROM pg_constraint c
          JOIN pg_attribute a
            ON a.attrelid = c.conrelid
           AND a.attnum = ANY (c.conkey)
         WHERE c.conrelid = 'plans'::regclass
           AND c.contype  = 'f'
           AND a.attname  = 'service_profile_id'
           AND array_length(c.conkey, 1) = 1
      LOOP
        IF r.name_ok AND r.confdeltype = desired_action AND r.target_ok THEN
          -- Already exactly what we want; leave it alone.
          CONTINUE;
        END IF;

        IF NOT r.target_ok THEN
          -- Wrong target table/column — drop unconditionally and re-add below.
          BEGIN
            EXECUTE format('ALTER TABLE plans DROP CONSTRAINT %I', r.conname);
          EXCEPTION
            WHEN undefined_object THEN NULL;
          END;
          CONTINUE;
        END IF;

        IF r.name_ok AND r.confdeltype <> desired_action THEN
          -- Right name but wrong ON DELETE — drop so we can re-add with RESTRICT.
          BEGIN
            EXECUTE format('ALTER TABLE plans DROP CONSTRAINT %I', r.conname);
          EXCEPTION
            WHEN undefined_object THEN NULL;
          END;
          CONTINUE;
        END IF;

        -- Wrong name (legacy plans_service_profile_id_fkey, an unexpected
        -- custom name, or a stale duplicate). If the ON DELETE matches, try
        -- a cheap RENAME first; otherwise drop and let step 2 re-add.
        IF r.confdeltype = desired_action THEN
          BEGIN
            EXECUTE format(
              'ALTER TABLE plans RENAME CONSTRAINT %I TO %I',
              r.conname, drizzle_name
            );
          EXCEPTION
            WHEN undefined_object THEN
              NULL;
            WHEN duplicate_object THEN
              -- Canonical-named FK already exists; just drop this duplicate.
              BEGIN
                EXECUTE format('ALTER TABLE plans DROP CONSTRAINT %I', r.conname);
              EXCEPTION
                WHEN undefined_object THEN NULL;
              END;
          END;
        ELSE
          BEGIN
            EXECUTE format('ALTER TABLE plans DROP CONSTRAINT %I', r.conname);
          EXCEPTION
            WHEN undefined_object THEN NULL;
          END;
        END IF;
      END LOOP;

      -- 2) Add the canonical FK if no single-column FK on service_profile_id
      --    remains. (Step 1 only normalizes single-column FKs, so we mirror
      --    that scope here — composite FKs, if any, are out of our purview.)
      SELECT EXISTS (
        SELECT 1
          FROM pg_constraint c
          JOIN pg_attribute a
            ON a.attrelid = c.conrelid
           AND a.attnum = ANY (c.conkey)
         WHERE c.conrelid = 'plans'::regclass
           AND c.contype  = 'f'
           AND a.attname  = 'service_profile_id'
           AND array_length(c.conkey, 1) = 1
      ) INTO has_canonical;

      IF NOT has_canonical THEN
        BEGIN
          EXECUTE format(
            'ALTER TABLE plans ADD CONSTRAINT %I '
            'FOREIGN KEY (service_profile_id) REFERENCES service_profiles(id) '
            'ON DELETE RESTRICT',
            drizzle_name
          );
        EXCEPTION
          WHEN duplicate_object THEN
            -- Another connection added it first; ignore.
            NULL;
        END;
      END IF;
    END $$;
  `);
}

export async function seedServiceProfiles(): Promise<void> {
  const client = await sessionPool.connect();
  try {
    await ensureSchema(client);
    console.log("[service-profile-seed] Ensuring default service profiles…");

    // 1) Upsert the 6 default service profiles (idempotent on `code`).
    for (const p of DEFAULT_PROFILES) {
      const existing = await client.query(
        `SELECT id FROM service_profiles WHERE code = $1 LIMIT 1`,
        [p.code]
      );
      if (existing.rows.length > 0) continue;
      await client.query(
        `INSERT INTO service_profiles
          (code, name, description, country, category, enabled_services,
           optional_services, connectivity, sim_type, is_active, is_system)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9,true,true)`,
        [
          p.code,
          p.name,
          p.description,
          p.country,
          p.category,
          JSON.stringify(p.enabledServices),
          JSON.stringify(p.optionalServices),
          JSON.stringify(p.connectivity),
          p.simType,
        ]
      );
      console.log(`[service-profile-seed] Created default profile: ${p.name}`);
    }

    // 2) Ensure the Dot USA supplier exists.
    let oxioUsaRes = await client.query(
      `SELECT id FROM imsi_providers WHERE provider_code = 'OXIO_USA' LIMIT 1`
    );
    let oxioUsaId: string | null = oxioUsaRes.rows[0]?.id ?? null;
    if (!oxioUsaId) {
      const ins = await client.query(
        `INSERT INTO imsi_providers
           (name, provider_code, coverage_regions, is_oxio_owned, is_active)
         VALUES ('Dot USA', 'OXIO_USA', $1::jsonb, true, true)
         RETURNING id`,
        [JSON.stringify(["USA"])]
      );
      oxioUsaId = ins.rows[0].id;
      console.log(
        `[service-profile-seed] Created Dot USA supplier (${oxioUsaId}).`
      );
    }

    // 3) Ensure exactly one "Data-Only SIM (USA)" wholesale contract exists,
    //    linked to the Dot USA supplier and tagged with the
    //    Data-Only SIM (USA) Service Profile. We scope it to the first
    //    (default) brand only — not every brand — so the seed doesn't
    //    pollute every tenant. If no brands exist yet we skip silently;
    //    Owner admins can attach the contract to a brand later through the
    //    UI.
    const dataOnlyRes = await client.query(
      `SELECT id FROM service_profiles WHERE code = 'data_only_sim_usa' LIMIT 1`
    );
    const dataOnlyId: string | null = dataOnlyRes.rows[0]?.id ?? null;
    if (!dataOnlyId) {
      console.warn(
        "[service-profile-seed] Data-Only profile missing after seed — aborting contract link."
      );
    } else {
      const existingDataOnlyContract = await client.query(
        `SELECT id, brand_id, supplier_id FROM wholesale_contracts
          WHERE name = 'Data-Only SIM (USA)' LIMIT 1`
      );
      let contractId: string | null = existingDataOnlyContract.rows[0]?.id ?? null;
      let contractBrandId: string | null = existingDataOnlyContract.rows[0]?.brand_id ?? null;
      let contractSupplierId: string | null = existingDataOnlyContract.rows[0]?.supplier_id ?? null;

      if (!contractId) {
        const targetBrandRes = await client.query(
          `SELECT id, name FROM brands ORDER BY created_at ASC LIMIT 1`
        );
        const targetBrand = targetBrandRes.rows[0];
        if (!targetBrand) {
          console.log(
            "[service-profile-seed] No brands found — skipping Data-Only SIM (USA) contract seed (run again after a brand is created)."
          );
        } else {
          const contractIns = await client.query(
            `INSERT INTO wholesale_contracts
               (brand_id, supplier_id, name, contract_type, status, notes)
             VALUES ($1, $2, 'Data-Only SIM (USA)', 'data_only', 'active', $3)
             RETURNING id, brand_id, supplier_id`,
            [
              targetBrand.id,
              oxioUsaId,
              "Auto-seeded by Task #131 — links the Data-Only SIM (USA) Service Profile to the Dot USA supplier.",
            ]
          );
          contractId = contractIns.rows[0].id;
          contractBrandId = contractIns.rows[0].brand_id;
          contractSupplierId = contractIns.rows[0].supplier_id;
          console.log(
            `[service-profile-seed] Created Data-Only SIM (USA) contract on brand ${targetBrand.name}.`
          );
        }
      } else if (!contractSupplierId && oxioUsaId) {
        await client.query(
          `UPDATE wholesale_contracts SET supplier_id = $1, updated_at = now()
            WHERE id = $2`,
          [oxioUsaId, contractId]
        );
        contractSupplierId = oxioUsaId;
      }

      if (contractId) {
        const join = await client.query(
          `SELECT id FROM contract_service_profiles
            WHERE contract_id = $1 AND service_profile_id = $2 LIMIT 1`,
          [contractId, dataOnlyId]
        );
        if (join.rows.length === 0) {
          await client.query(
            `INSERT INTO contract_service_profiles
               (contract_id, service_profile_id) VALUES ($1, $2)`,
            [contractId, dataOnlyId]
          );
        }
      }

      if (contractBrandId) {
        const brandJoin = await client.query(
          `SELECT id FROM brand_service_profiles
            WHERE brand_id = $1 AND service_profile_id = $2 LIMIT 1`,
          [contractBrandId, dataOnlyId]
        );
        if (brandJoin.rows.length === 0) {
          await client.query(
            `INSERT INTO brand_service_profiles
               (brand_id, service_profile_id) VALUES ($1, $2)`,
            [contractBrandId, dataOnlyId]
          );
        }
      }
    }

    // 4) Backfill the GLOBAL PAYG plan's serviceProfileId to
    //    "Data-Only SIM (USA)" (the profile this PAYG plan ships under).
    if (dataOnlyId) {
      const paygRes = await client.query(
        `SELECT id, service_profile_id FROM plans WHERE id = $1 LIMIT 1`,
        [PAYG_PLAN_ID]
      );
      const payg = paygRes.rows[0];
      if (payg && payg.service_profile_id !== dataOnlyId) {
        await client.query(
          `UPDATE plans SET service_profile_id = $1, updated_at = now()
            WHERE id = $2`,
          [dataOnlyId, PAYG_PLAN_ID]
        );
        console.log(
          `[service-profile-seed] Backfilled GLOBAL PAYG plan with Data-Only SIM (USA) service profile.`
        );
      }
    }

    // 5) Backfill any remaining plans with a NULL service_profile_id so the
    //    "exactly one Service Profile per plan" invariant holds for the
    //    pre-existing dataset. Mapping is conservative and country-based:
    //    Mexico-only plans → consumer_mobile_mex; everything else →
    //    consumer_mobile_usa. Plans whose name suggests a data add-on
    //    (e.g. "Data Booster") map to data_only_sim_usa for US.
    //    Owners can re-tag any plan via the wizard afterwards.
    const profilesByCode = await client.query<{ code: string; id: string }>(
      `SELECT code, id FROM service_profiles
        WHERE code IN ('consumer_mobile_usa','consumer_mobile_mex','data_only_sim_usa')`
    );
    const profileId: Record<string, string> = {};
    for (const row of profilesByCode.rows) profileId[row.code] = row.id;

    if (
      profileId.consumer_mobile_usa &&
      profileId.consumer_mobile_mex &&
      profileId.data_only_sim_usa
    ) {
      // Data-add-on style plans (US) → data_only_sim_usa.
      const dataAddon = await client.query(
        `UPDATE plans
            SET service_profile_id = $1, updated_at = now()
          WHERE service_profile_id IS NULL
            AND country LIKE '%US%'
            AND (name ILIKE '%data%' OR name ILIKE '%booster%')
        RETURNING id`,
        [profileId.data_only_sim_usa]
      );
      // Mexico-only plans → consumer_mobile_mex.
      const mexResult = await client.query(
        `UPDATE plans
            SET service_profile_id = $1, updated_at = now()
          WHERE service_profile_id IS NULL
            AND country LIKE '%MX%'
            AND country NOT LIKE '%US%'
        RETURNING id`,
        [profileId.consumer_mobile_mex]
      );
      // Everything else → consumer_mobile_usa.
      const usaResult = await client.query(
        `UPDATE plans
            SET service_profile_id = $1, updated_at = now()
          WHERE service_profile_id IS NULL
        RETURNING id`,
        [profileId.consumer_mobile_usa]
      );
      const totalBackfilled =
        dataAddon.rowCount! + mexResult.rowCount! + usaResult.rowCount!;
      if (totalBackfilled > 0) {
        console.log(
          `[service-profile-seed] Backfilled ${totalBackfilled} pre-existing plan(s) with a default service profile (data=${dataAddon.rowCount}, mex=${mexResult.rowCount}, usa=${usaResult.rowCount}).`
        );
      }
    } else {
      console.warn(
        "[service-profile-seed] Default profiles missing — skipping bulk backfill."
      );
    }

    // 6) Enforce NOT NULL on plans.service_profile_id once every row is
    //    tagged. Idempotent: only runs the ALTER when zero NULLs remain
    //    AND the column is currently nullable.
    const remainingNullsRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM plans WHERE service_profile_id IS NULL`
    );
    const remainingNulls = parseInt(remainingNullsRes.rows[0]?.count ?? "0", 10);
    if (remainingNulls > 0) {
      console.warn(
        `[service-profile-seed] ${remainingNulls} plan(s) still have NULL service_profile_id — skipping NOT NULL enforcement.`
      );
    } else {
      await client.query(`
        DO $$ BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_name='plans'
              AND column_name='service_profile_id'
              AND is_nullable='YES'
          ) THEN
            ALTER TABLE plans ALTER COLUMN service_profile_id SET NOT NULL;
          END IF;
        END $$;
      `);
    }

    console.log("[service-profile-seed] Done.");
  } finally {
    client.release();
  }
}
