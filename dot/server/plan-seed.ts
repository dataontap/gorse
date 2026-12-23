import { db } from "@shared/db";
import { plans, templates } from "@shared/schema";
import { count } from "drizzle-orm";
import { sessionPool } from "@shared/db";
import crypto from "crypto";
import {
  DEFAULT_TEMPLATE_UID,
  GLOBAL_PAYG_SECONDS,
  NORTH_AMERICA_45_TEMPLATE_UID,
  UNLIMITED_30_TEMPLATE_UID,
} from "@shared/global-templates";
import { PAYG_TEMPLATE_CORRECTION_SQL } from "./payg-catalog-correction";

const SEED_USER_ID = "c08eafed-fc8c-4340-9a7a-c7f0d7970f43";
// Real Dot plan ID for the GLOBAL PAYG plan (Task #688). Must stay in sync
// with server/service-profile-seed.ts. The old placeholder
// (a1b2c3d4-e5f6-7890-abcd-ef1234567890) is migrated at startup in
// server/index.ts runStartupMigrations.
const PAYG_PLAN_ID = "07e0b1a8-9958-4417-9571-b7d1c1bfa2c8";

export const SATELLITE_TEMPLATE_UIDS = {
  premiumMonthly: "83100000-0000-4000-8000-000000000001",
  basicMonthly: "83100000-0000-4000-8000-000000000002",
  premiumYearly: "83100000-0000-4000-8000-000000000003",
  basicYearly: "83100000-0000-4000-8000-000000000004",
  premiumGlobal50: "83100000-0000-4000-8000-000000000005",
  premiumGlobal100: "83100000-0000-4000-8000-000000000006",
} as const;

interface SeedPlan {
  id: string;
  name: string;
  description: string;
  eligibility: string;
  country: string[];
  plan_class: string;
  recurrence: string;
  duration: string;
  enable_roaming: boolean;
  general_data_amount: number | null;
  general_data_unit: string;
  voice_type: string;
  voice_minutes: number | null;
  sms_type: string;
  sms_count: number | null;
  enable_hotspot: boolean;
  enable_data_sharing: boolean;
  enable_idd: boolean;
  idd_minutes: number | null;
  roaming_type: string | null;
  roaming_countries: any;
  qci_priority: number;
  price: string;
  currency: string;
  status: string;
  plan_identifier: string;
  version: number;
  is_global: boolean;
  user_id: string;
}

const seedPlanData: SeedPlan[] = [
  {
    id: crypto.randomUUID(),
    name: "Dot Basic",
    description: "Affordable entry-level plan with essential connectivity for light users.",
    eligibility: "Individual",
    country: ["US"],
    plan_class: "Base",
    recurrence: "Subscription",
    duration: "CalendarMonth",
    enable_roaming: false,
    general_data_amount: 5,
    general_data_unit: "GB",
    voice_type: "Custom",
    voice_minutes: 300,
    sms_type: "Custom",
    sms_count: 500,
    enable_hotspot: false,
    enable_data_sharing: false,
    enable_idd: false,
    idd_minutes: null,
    roaming_type: null,
    roaming_countries: null,
    qci_priority: 9,
    price: "25.00",
    currency: "USD",
    status: "active",
    plan_identifier: "PLAN-BASIC-001",
    version: 1,
    is_global: true,
    user_id: SEED_USER_ID,
  },
  {
    id: crypto.randomUUID(),
    name: "Dot Standard",
    description: "Our most popular plan with generous data, unlimited talk and text.",
    eligibility: "Individual",
    country: ["US"],
    plan_class: "Base",
    recurrence: "Subscription",
    duration: "CalendarMonth",
    enable_roaming: true,
    general_data_amount: 25,
    general_data_unit: "GB",
    voice_type: "Unlimited",
    voice_minutes: null,
    sms_type: "Unlimited",
    sms_count: null,
    enable_hotspot: true,
    enable_data_sharing: false,
    enable_idd: false,
    idd_minutes: null,
    roaming_type: "RoamLikeHome",
    roaming_countries: ["CA", "MX"],
    qci_priority: 9,
    price: "45.00",
    currency: "USD",
    status: "active",
    plan_identifier: "PLAN-STD-001",
    version: 1,
    is_global: true,
    user_id: SEED_USER_ID,
  },
  {
    id: crypto.randomUUID(),
    name: "Dot Premium",
    description: "Unlimited everything with premium network priority, international roaming, and hotspot.",
    eligibility: "Individual",
    country: ["US"],
    plan_class: "Base",
    recurrence: "Subscription",
    duration: "CalendarMonth",
    enable_roaming: true,
    general_data_amount: 100,
    general_data_unit: "GB",
    voice_type: "Unlimited",
    voice_minutes: null,
    sms_type: "Unlimited",
    sms_count: null,
    enable_hotspot: true,
    enable_data_sharing: false,
    enable_idd: true,
    idd_minutes: 120,
    roaming_type: "RoamLikeHome",
    roaming_countries: ["CA", "MX", "GB", "FR", "DE", "ES", "IT"],
    qci_priority: 8,
    price: "75.00",
    currency: "USD",
    status: "active",
    plan_identifier: "PLAN-PREM-001",
    version: 1,
    is_global: true,
    user_id: SEED_USER_ID,
  },
  {
    id: crypto.randomUUID(),
    name: "Dot Family Share",
    description: "Shared data pool plan for families with up to 5 lines, each with unlimited talk and text.",
    eligibility: "Shared",
    country: ["US"],
    plan_class: "Base",
    recurrence: "Subscription",
    duration: "CalendarMonth",
    enable_roaming: false,
    general_data_amount: 50,
    general_data_unit: "GB",
    voice_type: "Unlimited",
    voice_minutes: null,
    sms_type: "Unlimited",
    sms_count: null,
    enable_hotspot: true,
    enable_data_sharing: true,
    enable_idd: false,
    idd_minutes: null,
    roaming_type: null,
    roaming_countries: null,
    qci_priority: 9,
    price: "90.00",
    currency: "USD",
    status: "active",
    plan_identifier: "PLAN-FAM-001",
    version: 1,
    is_global: true,
    user_id: SEED_USER_ID,
  },
  {
    id: crypto.randomUUID(),
    name: "Dot Mexico Prepaid",
    description: "Prepaid plan for Mexico market with generous data, voice, and SMS.",
    eligibility: "Individual",
    country: ["MX"],
    plan_class: "Base",
    recurrence: "Subscription",
    duration: "30Days",
    enable_roaming: false,
    general_data_amount: 10,
    general_data_unit: "GB",
    voice_type: "Custom",
    voice_minutes: 500,
    sms_type: "Unlimited",
    sms_count: null,
    enable_hotspot: false,
    enable_data_sharing: false,
    enable_idd: false,
    idd_minutes: null,
    roaming_type: null,
    roaming_countries: null,
    qci_priority: 9,
    price: "349.00",
    currency: "MXN",
    status: "active",
    plan_identifier: "PLAN-MX-001",
    version: 1,
    is_global: true,
    user_id: SEED_USER_ID,
  },
  {
    id: crypto.randomUUID(),
    name: "Dot Data Booster 10GB",
    description: "One-time data add-on for subscribers who need extra data mid-cycle.",
    eligibility: "Individual",
    country: ["US"],
    plan_class: "Booster",
    recurrence: "OneTime",
    duration: "CalendarMonth",
    enable_roaming: false,
    general_data_amount: 10,
    general_data_unit: "GB",
    voice_type: "NoVoice",
    voice_minutes: null,
    sms_type: "NoSMS",
    sms_count: null,
    enable_hotspot: false,
    enable_data_sharing: false,
    enable_idd: false,
    idd_minutes: null,
    roaming_type: null,
    roaming_countries: null,
    qci_priority: 9,
    price: "15.00",
    currency: "USD",
    status: "active",
    plan_identifier: "PLAN-BOOST-001",
    version: 1,
    is_global: true,
    user_id: SEED_USER_ID,
  },
  {
    id: PAYG_PLAN_ID,
    name: "GLOBAL PAYG",
    description: "10 GB of global data, valid for 10 years from activation.",
    eligibility: "Individual",
    country: ["US", "CA", "MX"],
    plan_class: "Base",
    recurrence: "PayAsYouGo",
    duration: "Custom",
    enable_roaming: true,
    general_data_amount: 10,
    general_data_unit: "GB",
    voice_type: "NoVoice",
    voice_minutes: 0,
    sms_type: "NoSMS",
    sms_count: 0,
    enable_hotspot: false,
    enable_data_sharing: false,
    enable_idd: false,
    idd_minutes: null,
    roaming_type: "PAYG",
    roaming_countries: ["US", "CA", "MX"],
    qci_priority: 9,
    price: "20.00",
    currency: "USD",
    status: "active",
    plan_identifier: "PLAN-PAYG-GLOBAL-001",
    version: 1,
    is_global: true,
    user_id: SEED_USER_ID,
  },
];

export const canonicalSatelliteTemplates = [
  {
    templateUid: SATELLITE_TEMPLATE_UIDS.premiumMonthly,
    name: "Satellite Premium Monthly",
    description: "Monthly premium satellite connectivity add-on with unrestricted hotspot use.",
    isGlobal: true,
    userId: SEED_USER_ID,
    associatedIds: [],
    planData: {
      eligibility: "Individual",
      country: ["US", "CA", "MX"],
      planClass: "Booster",
      recurrence: "Subscription",
      duration: "CalendarMonth",
      voiceType: "NoVoice",
      smsType: "NoSMS",
      enableHotspot: true,
      hotspotPolicy: "Unrestricted",
      enableSatellite: true,
      satelliteTier: "Premium",
      satellitePremiumRequired: true,
      price: "30.00",
      currency: "USD",
    },
  },
  {
    templateUid: SATELLITE_TEMPLATE_UIDS.basicMonthly,
    name: "Satellite Basic Monthly",
    description: "Monthly basic satellite connectivity add-on without hotspot use.",
    isGlobal: true,
    userId: SEED_USER_ID,
    associatedIds: [],
    planData: {
      eligibility: "Individual",
      country: ["US", "CA", "MX"],
      planClass: "Booster",
      recurrence: "Subscription",
      duration: "CalendarMonth",
      voiceType: "NoVoice",
      smsType: "NoSMS",
      enableHotspot: false,
      hotspotPolicy: "Blocked",
      enableSatellite: true,
      satelliteTier: "Basic",
      satellitePremiumRequired: false,
      price: "10.00",
      currency: "USD",
    },
  },
  {
    templateUid: SATELLITE_TEMPLATE_UIDS.premiumYearly,
    name: "Satellite Premium Yearly",
    description: "Annual premium satellite connectivity add-on with unrestricted hotspot use.",
    isGlobal: true,
    userId: SEED_USER_ID,
    associatedIds: [],
    planData: {
      eligibility: "Individual",
      country: ["US", "CA", "MX"],
      planClass: "Booster",
      recurrence: "Subscription",
      duration: "365Days",
      voiceType: "NoVoice",
      smsType: "NoSMS",
      enableHotspot: true,
      hotspotPolicy: "Unrestricted",
      enableSatellite: true,
      satelliteTier: "Premium",
      satellitePremiumRequired: true,
      price: "129.00",
      currency: "USD",
    },
  },
  {
    templateUid: SATELLITE_TEMPLATE_UIDS.basicYearly,
    name: "Satellite Basic Yearly",
    description: "Annual basic satellite connectivity add-on without hotspot use.",
    isGlobal: true,
    userId: SEED_USER_ID,
    associatedIds: [],
    planData: {
      eligibility: "Individual",
      country: ["US", "CA", "MX"],
      planClass: "Booster",
      recurrence: "Subscription",
      duration: "365Days",
      voiceType: "NoVoice",
      smsType: "NoSMS",
      enableHotspot: false,
      hotspotPolicy: "Blocked",
      enableSatellite: true,
      satelliteTier: "Basic",
      satellitePremiumRequired: false,
      price: "69.00",
      currency: "USD",
    },
  },
  ...[
    { templateUid: SATELLITE_TEMPLATE_UIDS.premiumGlobal50, amount: 50, price: "100.00" },
    { templateUid: SATELLITE_TEMPLATE_UIDS.premiumGlobal100, amount: 100, price: "200.00" },
  ].map(({ templateUid, amount, price }) => ({
    templateUid,
    name: `Premium Global Wireless ${amount}GB`,
    description: `${amount}GB premium North America wireless plan with Satellite Premium included.`,
    isGlobal: true,
    userId: SEED_USER_ID,
    associatedIds: [SATELLITE_TEMPLATE_UIDS.premiumMonthly],
    planData: {
      eligibility: "Individual",
      country: ["US", "CA", "MX"],
      planClass: "Base",
      recurrence: "Subscription",
      duration: "CalendarMonth",
      generalDataAmount: amount,
      generalDataUnit: "GB",
      voiceType: "Unlimited",
      smsType: "Unlimited",
      enableHotspot: true,
      hotspotPolicy: "Unrestricted",
      enableRoaming: true,
      roamingType: "RoamLikeHome",
      roamingCountries: ["US", "CA", "MX"],
      enableSatellite: true,
      satelliteTier: "Premium",
      satellitePremiumRequired: true,
      satellitePremiumPrice: "0.00",
      price,
      currency: "USD",
    },
  })),
] as const;

const seedTemplateData = [
  {
    templateUid: DEFAULT_TEMPLATE_UID,
    name: "GLOBAL PAYG",
    description: "10 GB of global data, valid for 10 years from activation.",
    isGlobal: true,
    userId: SEED_USER_ID,
    planData: {
      // Task #731 — OXIO-equivalent plan id. A template's plan becomes
      // directly subscribable in the subscriber Browse section once this id
      // is in the verified Dot allowlist (server/oxio-plan-attach.ts).
      oxioPlanId: PAYG_PLAN_ID,
      eligibility: "Individual",
      country: ["US", "CA", "MX"],
      planClass: "Base",
      recurrence: "PayAsYouGo",
      duration: "Custom",
      customDuration: GLOBAL_PAYG_SECONDS,
      generalDataAmount: 10,
      generalDataUnit: "GB",
      voiceType: "NoVoice",
      smsType: "NoSMS",
      enableHotspot: false,
      enableRoaming: true,
      roamingType: "PAYG",
      price: "20.00",
      currency: "USD",
    },
  },
  {
    templateUid: UNLIMITED_30_TEMPLATE_UID,
    name: "Unlimited Smartphone 30GB + Roam Like Home",
    description: "Unlimited voice and SMS with 30GB data and roam-like-home coverage across North America.",
    isGlobal: true,
    userId: SEED_USER_ID,
    planData: {
      eligibility: "Individual",
      country: ["US"],
      planClass: "Base",
      recurrence: "Subscription",
      duration: "CalendarMonth",
      generalDataAmount: 30,
      generalDataUnit: "GB",
      voiceType: "Unlimited",
      smsType: "Unlimited",
      enableHotspot: true,
      enableRoaming: true,
      roamingType: "RoamLikeHome",
      roamingCountries: ["CA", "MX"],
      price: "55.00",
      currency: "USD",
    },
  },
  {
    templateUid: NORTH_AMERICA_45_TEMPLATE_UID,
    name: "North America 45 Plan",
    description: "North America coverage plan with 45GB data, unlimited talk and text across US, Canada, and Mexico.",
    isGlobal: true,
    userId: SEED_USER_ID,
    planData: {
      eligibility: "Individual",
      country: ["US", "CA", "MX"],
      planClass: "Base",
      recurrence: "Subscription",
      duration: "CalendarMonth",
      generalDataAmount: 45,
      generalDataUnit: "GB",
      voiceType: "Unlimited",
      smsType: "Unlimited",
      enableHotspot: true,
      enableRoaming: true,
      roamingType: "RoamLikeHome",
      roamingCountries: ["US", "CA", "MX"],
      price: "45.00",
      currency: "USD",
    },
  },
  ...canonicalSatelliteTemplates,
];

export async function reconcileCanonicalSatelliteTemplates(client: any) {
  for (const template of canonicalSatelliteTemplates) {
    const result = await client.query(
      `INSERT INTO templates
         (template_uid, name, description, plan_data, associated_ids, is_global, user_id)
       SELECT $1::varchar, $2, $3, $4, $5, $6, $7
       WHERE NOT EXISTS (SELECT 1 FROM templates WHERE template_uid = $1::varchar)`,
      [
        template.templateUid,
        template.name,
        template.description,
        JSON.stringify(template.planData),
        JSON.stringify(template.associatedIds),
        template.isGlobal,
        template.userId,
      ],
    );
    if (result.rowCount) {
      console.log(`[Plan Seed] Inserted canonical template "${template.name}".`);
    }
  }
}

export const GLOBAL_TEMPLATE_UIDS: ReadonlySet<string> = new Set(seedTemplateData.map((t) => t.templateUid));

/**
 * Create the built-in global templates once. This adds templates only: no
 * plans, subscriptions or carrier records. It does nothing if any of them
 * already exist, so later edits and deletions by an admin are kept.
 */
export async function seedGlobalPlanTemplates(client: {
  query(sql: string, params?: unknown[]): Promise<{ rowCount: number | null }>;
}): Promise<number> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('dot-global-plan-templates'))");
    const existing = await client.query(
      "SELECT 1 FROM templates WHERE template_uid = ANY($1::text[]) LIMIT 1",
      [[...GLOBAL_TEMPLATE_UIDS]],
    );
    if (existing.rowCount) {
      await client.query("COMMIT");
      return 0;
    }
    for (const template of seedTemplateData) {
      await client.query(
        `INSERT INTO templates (template_uid, name, description, plan_data, associated_ids, is_global)
         VALUES ($1, $2, $3, $4, $5, true)`,
        [
          template.templateUid, template.name, template.description, JSON.stringify(template.planData),
          JSON.stringify("associatedIds" in template ? template.associatedIds : []),
        ],
      );
    }
    await client.query("COMMIT");
    return seedTemplateData.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function seedPlansAndTemplates() {
  const client = await sessionPool.connect();
  try {
    const planCountResult = await client.query("SELECT COUNT(*)::int AS count FROM plans");
    const planCount = planCountResult.rows[0]?.count || 0;

    const templateCountResult = await client.query("SELECT COUNT(*)::int AS count FROM templates");
    const templateCount = templateCountResult.rows[0]?.count || 0;

    const paygExistsResult = await client.query("SELECT id FROM plans WHERE id = $1", [PAYG_PLAN_ID]);
    const paygPlanExists = paygExistsResult.rows.length > 0;

    if (!paygPlanExists) {
      const paygPlan = seedPlanData.find(p => p.id === PAYG_PLAN_ID);
      if (paygPlan) {
        try {
          await client.query(
            `INSERT INTO plans (id, name, description, eligibility, country, plan_class, recurrence, duration,
             enable_roaming, general_data_amount, general_data_unit, voice_type, voice_minutes,
             sms_type, sms_count, enable_hotspot, enable_data_sharing, enable_idd, idd_minutes,
             roaming_type, roaming_countries, qci_priority, price, currency, status,
             plan_identifier, version, is_global, user_id, custom_duration)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30)`,
            [
              paygPlan.id, paygPlan.name, paygPlan.description, paygPlan.eligibility, paygPlan.country,
              paygPlan.plan_class, paygPlan.recurrence, paygPlan.duration, paygPlan.enable_roaming,
              paygPlan.general_data_amount, paygPlan.general_data_unit, paygPlan.voice_type, paygPlan.voice_minutes,
              paygPlan.sms_type, paygPlan.sms_count, paygPlan.enable_hotspot, paygPlan.enable_data_sharing,
              paygPlan.enable_idd, paygPlan.idd_minutes, paygPlan.roaming_type,
              paygPlan.roaming_countries ? JSON.stringify(paygPlan.roaming_countries) : null,
              paygPlan.qci_priority, paygPlan.price, paygPlan.currency, paygPlan.status,
              paygPlan.plan_identifier, paygPlan.version, paygPlan.is_global, paygPlan.user_id, GLOBAL_PAYG_SECONDS,
            ]
          );
          console.log("[Plan Seed] Inserted GLOBAL PAYG plan.");
        } catch (e: any) {
          console.error("[Plan Seed] Error inserting GLOBAL PAYG plan:", e.message);
        }
      }
    }

    if (planCount > 0) {
      console.log(`[Plan Seed] Already have ${planCount} plans, skipping plan seed.`);
    } else {
      console.log("[Plan Seed] No plans found, seeding sample plans...");
      for (const plan of seedPlanData) {
        try {
          await client.query(
            `INSERT INTO plans (id, name, description, eligibility, country, plan_class, recurrence, duration,
             enable_roaming, general_data_amount, general_data_unit, voice_type, voice_minutes,
             sms_type, sms_count, enable_hotspot, enable_data_sharing, enable_idd, idd_minutes,
             roaming_type, roaming_countries, qci_priority, price, currency, status,
             plan_identifier, version, is_global, user_id, custom_duration)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30)`,
            [
              plan.id, plan.name, plan.description, plan.eligibility, plan.country,
              plan.plan_class, plan.recurrence, plan.duration, plan.enable_roaming,
              plan.general_data_amount, plan.general_data_unit, plan.voice_type, plan.voice_minutes,
              plan.sms_type, plan.sms_count, plan.enable_hotspot, plan.enable_data_sharing,
              plan.enable_idd, plan.idd_minutes, plan.roaming_type,
              plan.roaming_countries ? JSON.stringify(plan.roaming_countries) : null,
              plan.qci_priority, plan.price, plan.currency, plan.status,
              plan.plan_identifier, plan.version, plan.is_global, plan.user_id, plan.id === PAYG_PLAN_ID ? GLOBAL_PAYG_SECONDS : null,
            ]
          );
        } catch (e: any) {
          console.error(`[Plan Seed] Error seeding plan "${plan.name}":`, e.message);
        }
      }
      console.log(`[Plan Seed] Seeded ${seedPlanData.length} plans.`);
    }

    if (templateCount > 0) {
      console.log(`[Plan Seed] Already have ${templateCount} templates, skipping template seed.`);
    } else {
      console.log("[Plan Seed] No templates found, seeding sample templates...");
      for (const tmpl of seedTemplateData) {
        try {
          await client.query(
            `INSERT INTO templates (name, description, plan_data, associated_ids, is_global, user_id, template_uid)
              VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              tmpl.name, tmpl.description, JSON.stringify(tmpl.planData),
              JSON.stringify("associatedIds" in tmpl ? tmpl.associatedIds : []),
              tmpl.isGlobal, tmpl.userId, "templateUid" in tmpl ? tmpl.templateUid : crypto.randomUUID(),
            ]
          );
        } catch (e: any) {
          console.error(`[Plan Seed] Error seeding template "${tmpl.name}":`, e.message);
        }
      }
      console.log(`[Plan Seed] Seeded ${seedTemplateData.length} templates.`);
    }

    // Existing installations may already have templates, so reconcile the
    // canonical records by stable identity without changing any existing row.
    await reconcileCanonicalSatelliteTemplates(client);

    // Keep existing GLOBAL PAYG templates aligned with the canonical data-only
    // offer as well as its Dot plan mapping.
    try {
      const bf = await client.query(PAYG_TEMPLATE_CORRECTION_SQL, [PAYG_PLAN_ID]);
      if (bf.rowCount) console.log(`[Plan Seed] Corrected ${bf.rowCount} GLOBAL PAYG template(s).`);
    } catch (e: any) {
      console.error("[Plan Seed] GLOBAL PAYG template correction failed:", e.message);
    }

    await seedPaygSubscriptions(client);
    await seedBroadbandPlan(client);

    // The SQL migration normally backfills these rows. This reconciliation
    // also covers templates/plans first introduced by a later seed run.
    const canonicalReady = await client.query(
      `SELECT to_regclass('catalog_commercial_templates') IS NOT NULL AS ready`,
    );
    if (canonicalReady.rows[0]?.ready) {
      const {
        assignCanonicalSubscription,
        reconcileCanonicalGlobalTemplates,
        recordCanonicalLegacyTemplate,
        recordCanonicalPlanRevision,
      } =
        await import("./canonical-catalog");
      const templateIds = await client.query(`SELECT id FROM templates ORDER BY id`);
      for (const row of templateIds.rows) await recordCanonicalLegacyTemplate(row.id);
      const planIds = await client.query(
        `SELECT id FROM plans
          WHERE status='active' OR service_profile_id IS NOT NULL
          ORDER BY id`,
      );
      for (const row of planIds.rows) await recordCanonicalPlanRevision(row.id);
      await reconcileCanonicalGlobalTemplates();
      const subscriptionIds = await client.query(
        `SELECT id FROM user_subscriptions ORDER BY id`,
      );
      for (const row of subscriptionIds.rows) await assignCanonicalSubscription(row.id);
    }
  } finally {
    client.release();
  }
}

// Task #230: Home Internet (Broadband) seed plan. Idempotent — only inserts
// if no plan with service_type='broadband' exists yet. Uses the canonical
// plan id below so referential code (and follow-up tasks) can find it.
export const HOME_UNLIMITED_BROADBAND_PLAN_ID = "b0a0dba0-0000-4000-8000-000000000230";

async function seedBroadbandPlan(client: any) {
  try {
    const existing = await client.query(
      "SELECT id FROM plans WHERE service_type = 'broadband' LIMIT 1",
    );
    if (existing.rows.length > 0) return;
    // The plans.service_profile_id column is NOT NULL even though broadband
    // doesn't fit any wireless profile; pick the first available profile so
    // the row passes the constraint. A future task can add a dedicated
    // "Home Broadband" profile.
    const profile = await client.query(
      "SELECT id FROM service_profiles ORDER BY created_at ASC NULLS LAST LIMIT 1",
    );
    const serviceProfileId = profile.rows[0]?.id ?? null;
    if (!serviceProfileId) {
      console.log("[Plan Seed] No service profile yet — broadband plan will be seeded on next boot.");
      return;
    }
    await client.query(
      `INSERT INTO plans (id, name, description, eligibility, country, plan_class,
         recurrence, duration, enable_roaming, general_data_amount, general_data_unit,
         voice_type, sms_type, enable_hotspot, enable_data_sharing, enable_idd,
         qci_priority, price, currency, status, plan_identifier, version, is_global,
         user_id, service_type, service_profile_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
               $17, $18, $19, $20, $21, $22, $23, $24, $25, $26)
       ON CONFLICT (id) DO NOTHING`,
      [
        HOME_UNLIMITED_BROADBAND_PLAN_ID,
        "Home Unlimited 1 Gbps",
        "Home Internet over fiber/cable. Symmetric 1 Gbps, no data cap, includes the Dot Home Gateway G1 with WiFi 6.",
        "Individual",
        ["US"],
        "Base",
        "Subscription",
        "CalendarMonth",
        false,
        null, // unlimited
        "GB",
        "NoVoice",
        "NoSms",
        true,
        false,
        false,
        9,
        "30.00",
        "USD",
        "active",
        "home-unlimited-1g",
        1,
        true,
        SEED_USER_ID,
        "broadband",
        serviceProfileId,
      ],
    );
    console.log("[Plan Seed] Inserted Home Unlimited 1 Gbps broadband plan.");
  } catch (e: any) {
    console.error("[Plan Seed] Error inserting broadband plan:", e.message);
  }
}

async function seedPaygSubscriptions(client: any) {
  try {
    const canonicalReady = await client.query(
      `SELECT to_regclass('catalog_plan_lineage') IS NOT NULL AS ready`,
    );
    if (canonicalReady.rows[0]?.ready) {
      const { recordCanonicalPlanRevision } = await import("./canonical-catalog");
      await recordCanonicalPlanRevision(PAYG_PLAN_ID);
    }
    const subCountResult = await client.query("SELECT COUNT(*)::int AS count FROM user_subscriptions");
    const subCount = subCountResult.rows[0]?.count || 0;

    if (subCount > 0) {
      console.log(`[Plan Seed] Already have ${subCount} subscriptions, skipping subscription seed.`);
      return;
    }

    const paygPlanResult = await client.query("SELECT id FROM plans WHERE id = $1", [PAYG_PLAN_ID]);
    if (paygPlanResult.rows.length === 0) {
      console.log("[Plan Seed] GLOBAL PAYG plan not found, skipping subscription seed.");
      return;
    }

    // Task #689: seeded activations carry the SAME 30-day validity window the
    // normal activation transition stamps (see SUBSCRIPTION_VALIDITY_DAYS in
    // server/storage.ts), plus a matching 'activated' audit event — never a
    // century-long placeholder expiry.
    const VALIDITY_DAYS = 30;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + VALIDITY_DAYS * 24 * 60 * 60 * 1000);

    const result = await client.query(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, expires_at, billing_cycle_start, billing_cycle_end, auto_renew)
       SELECT u.id, $1::varchar, 'active', $2::timestamp, $3::timestamp, $2::timestamp, $3::timestamp, true
       FROM users u
       WHERE NOT EXISTS (
         SELECT 1 FROM user_subscriptions us
         WHERE us.user_id = u.id AND us.plan_id = $1::varchar AND us.status = 'active'
       )
       RETURNING id, user_id`,
      [PAYG_PLAN_ID, now, expiresAt]
    );

    for (const row of result.rows || []) {
      await client.query(
        `INSERT INTO subscription_events (subscription_id, user_id, event_type, from_state, to_state, actor_id, actor_role, metadata)
         VALUES ($1, $2, 'activated', NULL, 'active', $2, 'system',
                 jsonb_build_object('seed', true, 'planId', $3::text,
                                    'activatedAt', $4::text, 'validUntil', $5::text, 'validityDays', $6::int))`,
        [row.id, row.user_id, PAYG_PLAN_ID, now.toISOString(), expiresAt.toISOString(), VALIDITY_DAYS]
      );
    }

    const inserted = result.rowCount || 0;
    if (inserted > 0) {
      console.log(`[Plan Seed] Seeded ${inserted} GLOBAL PAYG subscriptions (30-day validity).`);
    } else {
      console.log("[Plan Seed] All users already have GLOBAL PAYG subscriptions.");
    }
  } catch (e: any) {
    console.error("[Plan Seed] Error seeding subscriptions:", e.message);
  }
}
