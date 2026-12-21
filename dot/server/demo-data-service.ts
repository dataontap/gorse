// server/demo-data-service.ts
//
// Task #622 — Unified demo data lifecycle (seed / clear / status) across every
// demo-tagged dataset:
//
//   1. Network intelligence alerts   (is_demo / 'demo-%' channel / '[DEMO]' title)
//   2. Business KPI & subscriber analytics dataset (users @wnoc-demo.example, …)
//   3. Wholesale demo invoices       (invoice_number LIKE 'INV-DEMO-%')
//   4. Demo campaign templates       (campaigns.metadata: isTemplate + demo:true)
//   5. BrandIQ reporting facts       (provenance = demo + dedicated source)
//   6. LitHelp simulated tasks + demo reports (lithelp_* is_demo = true)
//
// Each area is idempotent to seed and clears ONLY its demo-tagged rows.
// Startup catalog/product-default seeders (plans, service profiles, docs,
// network slices) are deliberately out of scope — they are not demo data.
//
// The Admin console header toggle and the WNOC Intelligence tab buttons both
// go through these functions, so the two surfaces always stay in sync.

import { sessionPool } from "@shared/db";
import { seedIntelligenceData } from "./network-intelligence-ingestion";
import {
  deleteDemoNetworkAlerts,
  countDemoNetworkAlerts,
} from "./storage";
import {
  seedDemoKpiData,
  clearDemoKpiData,
  DEMO_EMAIL_DOMAIN,
  type DemoKpiSeedResult,
  type DemoKpiClearResult,
} from "./demo-kpi-seed";
import { seedDemoInvoices } from "./billing-invoice-seed";
import { seedLitHelpDemo, clearLitHelpDemo, countLitHelpDemo } from "./lithelp";

export const DEMO_INVOICE_PREFIX = "INV-DEMO-";
export const DEMO_REPORTING_FACT_SOURCE = "brandiq-demo-lifecycle-v1";

// ---------------------------------------------------------------------------
// BrandIQ reporting facts — one deterministic set for every brand that has an
// organization. The reporting fact source key and ordinal are stable; the
// table's brand-scoped source-event unique index provides a second idempotency
// barrier in addition to the lifecycle's clear-before-seed convention.
//
// No subscriber, line, SIM, device, or payment identifiers are inserted.
// provenance is explicit rather than inferred from labels so live/backfill
// facts can never be selected by clear.
// ---------------------------------------------------------------------------

async function seedDemoReportingFacts(): Promise<number> {
  await clearDemoReportingFacts();
  const res = await sessionPool.query(
    `WITH demo_fact (
       ordinal, event_type, day_offset, action, category, reason_code, outcome,
       feature, sim_type, device_type, purchase_type, activation_type,
       disconnection_type, feedback_type, plan_code, plan_name_snapshot,
       charge_type, amount_minor, currency, metric_value
     ) AS (
       VALUES
         (1,  'feature_change',    0, 'added',   'network', NULL, NULL, '5G access', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL::numeric, NULL, NULL::numeric),
         (2,  'feature_change',    2, 'removed', 'addon',   NULL, NULL, 'International roaming', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (3,  'device_line_pair',  0, 'paired',  NULL,      NULL, 'completed', NULL, NULL, 'smartphone', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (4,  'device_line_pair',  7, 'changed', NULL,      NULL, 'completed', NULL, NULL, 'tablet', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (5,  'sim_swap',          0, NULL,       NULL,      NULL, 'completed', NULL, 'eSIM', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (6,  'sim_swap',          1, NULL,       NULL,      NULL, 'completed', NULL, 'pSIM', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (7,  'imei_change',       0, 'changed',  NULL,      NULL, 'completed', NULL, NULL, 'smartphone', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (8,  'purchase',          0, NULL,       NULL,      NULL, 'completed', NULL, NULL, NULL, 'plan', NULL, NULL, NULL, 'demo-unlimited', 'Demo Unlimited', 'subscription', 4500, 'USD', NULL),
         (9,  'purchase',          5, NULL,       NULL,      NULL, 'completed', NULL, NULL, NULL, 'top_up', NULL, NULL, NULL, NULL, NULL, 'top_up', 1500, 'USD', NULL),
         (10, 'renewal',           0, NULL,       NULL,      NULL, 'succeeded', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (11, 'renewal',           1, NULL,       NULL,      'payment_declined', 'failed', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (12, 'disconnection',     0, NULL,       NULL,      'customer_request', 'completed', NULL, NULL, NULL, NULL, NULL, 'cancellation', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (13, 'disconnection',     1, NULL,       NULL,      'ported_to_other_carrier', 'completed', NULL, NULL, NULL, NULL, NULL, 'port_out', NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (14, 'customer_feedback', 0, NULL,       NULL,      NULL, 'submitted', NULL, NULL, NULL, NULL, NULL, NULL, 'csat', NULL, NULL, NULL, NULL, NULL, 5),
         (15, 'customer_feedback', 6, NULL,       NULL,      NULL, 'submitted', NULL, NULL, NULL, NULL, NULL, NULL, 'nps', NULL, NULL, NULL, NULL, NULL, 9),
         (16, 'activation',        0, NULL,       NULL,      NULL, 'completed', NULL, NULL, NULL, NULL, 'port_in', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (17, 'activation',        1, NULL,       NULL,      NULL, 'completed', NULL, NULL, NULL, NULL, 'new_number', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
         (18, 'revenue',           0, NULL,       NULL,      NULL, 'recognized', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'demo-unlimited', 'Demo Unlimited', 'subscription', 4500, 'USD', NULL),
         (19, 'revenue',           5, NULL,       NULL,      NULL, 'recognized', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'demo-unlimited', 'Demo Unlimited', 'top_up', 1500, 'USD', NULL),
         (20, 'revenue',          15, NULL,       NULL,      NULL, 'recognized', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'demo-starter', 'Demo Starter', 'subscription', 2500, 'USD', NULL)
     ),
     fixture_period (period_key, base_date) AS (
       VALUES
         ('current-day', date_trunc('day', now())),
         ('previous-day', date_trunc('day', now()) - interval '1 day'),
         ('previous-month', date_trunc('month', now()) - interval '1 month'),
         ('previous-year', date_trunc('year', now()) - interval '1 year')
     ),
     expanded AS (
       SELECT d.*,
              p.period_key,
              CASE
                WHEN p.period_key IN ('current-day', 'previous-day') THEN p.base_date
                ELSE p.base_date + ((d.ordinal - 1) % 20) * interval '1 day'
              END AS occurred_at
       FROM demo_fact d
       CROSS JOIN fixture_period p
     ),
     inserted AS (
       INSERT INTO reporting_facts (
         organization_id, brand_id, event_type, occurred_at, source_system,
         source_event_id, provenance, action, category, reason_code, outcome,
         feature, sim_type, device_type, purchase_type, activation_type,
         disconnection_type, feedback_type, plan_code, plan_name_snapshot,
         charge_type, amount_minor, currency, metric_value
       )
        SELECT b.organization_id, b.id, d.event_type, d.occurred_at,
               $1, d.period_key || '-fact-' || lpad(d.ordinal::text, 2, '0'), 'demo',
              d.action, d.category, d.reason_code, d.outcome, d.feature,
              d.sim_type, d.device_type, d.purchase_type, d.activation_type,
              d.disconnection_type, d.feedback_type, d.plan_code,
              d.plan_name_snapshot, d.charge_type, d.amount_minor, d.currency,
              d.metric_value
       FROM brands b
        CROSS JOIN expanded d
       WHERE b.organization_id IS NOT NULL
       ORDER BY b.id, d.period_key, d.ordinal
       ON CONFLICT (organization_id, brand_id, source_system, source_event_id, event_type)
       DO NOTHING
       RETURNING 1
     )
     SELECT COUNT(*)::int AS n FROM inserted`,
    [DEMO_REPORTING_FACT_SOURCE],
  );
  return Number(res.rows[0]?.n ?? 0);
}

async function clearDemoReportingFacts(): Promise<number> {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL app.brandiq_demo_cleanup = 'on'`);
    const res = await client.query(`
      WITH demo_users AS (
        SELECT id FROM users WHERE lower(email) LIKE '%@wnoc-demo.example'
      )
      DELETE FROM reporting_facts f
      WHERE f.provenance = 'demo'
         OR (
           f.provenance IN ('live','backfill')
           AND (
             (f.source_system = 'payments' AND EXISTS (
               SELECT 1 FROM payments p JOIN demo_users du ON du.id = p.user_id
               WHERE split_part(f.source_event_id, ':', 1) = p.id::text
             ))
             OR (f.source_system = 'orders' AND EXISTS (
               SELECT 1 FROM orders o JOIN demo_users du ON du.id = o.user_id
               WHERE split_part(f.source_event_id, ':', 1) = o.id::text
             ))
             OR (f.source_system = 'user_subscriptions' AND EXISTS (
               SELECT 1 FROM user_subscriptions s JOIN demo_users du ON du.id = s.user_id
               WHERE split_part(f.source_event_id, ':', 1) = s.id::text
             ))
              OR (f.source_system = 'subscription_events' AND EXISTS (
                SELECT 1 FROM subscription_events e JOIN demo_users du ON du.id = e.user_id
                WHERE split_part(f.source_event_id, ':', 1) = e.id::text
              ))
             OR (f.source_system = 'device_history' AND EXISTS (
               SELECT 1 FROM device_history d JOIN demo_users du ON du.id = d.user_id
               WHERE split_part(f.source_event_id, ':', 1) = d.id::text
             ))
             OR (f.source_system IN ('csat_responses','nps_responses') AND EXISTS (
               SELECT 1
               FROM (
                 SELECT id::text, respondent_id FROM csat_responses
                 UNION ALL
                 SELECT id::text, respondent_id FROM nps_responses
               ) response
               JOIN demo_users du ON du.id = response.respondent_id
               WHERE response.id = f.source_event_id
             ))
             OR (f.source_system = 'port_requests' AND EXISTS (
               SELECT 1 FROM port_requests pr
               LEFT JOIN user_subscriptions ps ON ps.id = pr.target_subscription_id
               JOIN demo_users du ON du.id = COALESCE(ps.user_id, pr.submitted_by)
               WHERE split_part(f.source_event_id, ':', 1) = pr.id::text
             ))
             OR (f.source_system = 'oxio_lines' AND EXISTS (
               SELECT 1 FROM oxio_lines l JOIN demo_users du ON du.id = l.user_id
               WHERE split_part(f.source_event_id, ':', 1) = l.line_id
             ))
           )
         )
    `);
    await client.query("COMMIT");
    return res.rowCount || 0;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function countDemoReportingFacts(): Promise<number> {
  const res = await sessionPool.query(
    `WITH demo_users AS (
       SELECT id FROM users WHERE lower(email) LIKE '%@wnoc-demo.example'
     )
     SELECT COUNT(*)::int AS n
     FROM reporting_facts f
     WHERE f.provenance = 'demo'
        OR (
          f.provenance IN ('live','backfill')
          AND (
            (f.source_system = 'user_subscriptions' AND EXISTS (
              SELECT 1 FROM user_subscriptions s JOIN demo_users du ON du.id = s.user_id
              WHERE split_part(f.source_event_id, ':', 1) = s.id::text
            ))
            OR (f.source_system = 'subscription_events' AND EXISTS (
              SELECT 1 FROM subscription_events e JOIN demo_users du ON du.id = e.user_id
              WHERE split_part(f.source_event_id, ':', 1) = e.id::text
            ))
          )
        )`,
  );
  return Number(res.rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------
// Demo campaign templates — demo-tagged variants (metadata.demo = true) so
// clear can remove exactly these rows. The legacy /seed-templates route seeds
// untagged templates and stays untouched.
// ---------------------------------------------------------------------------

const DEMO_CAMPAIGN_TEMPLATES = [
  { name: "[DEMO] Welcome Pack", description: "Initial onboarding sequence for new subscribers", channel: "email", type: "marketing", content: "Welcome to our network, {{subscriber.name}}!" },
  { name: "[DEMO] Low Balance Alert", description: "Notification for subscribers running low on data/credit", channel: "sms", type: "informational", content: "Your balance is low. Top up now to stay connected!" },
  { name: "[DEMO] Data Usage Warning", description: "Alert at 80% and 100% data consumption thresholds", channel: "push", type: "informational", content: "You have used 80% of your data allowance." },
  { name: "[DEMO] Promo: Weekend Special", description: "Time-limited offer for high-value data add-ons", channel: "sms", type: "marketing", content: "Get extra data this weekend with code {{promo.code}}!" },
  { name: "[DEMO] SIM Activation Guide", description: "Step-by-step walkthrough for new SIM card provisioning", channel: "in_app", type: "informational", content: "Follow these steps to activate your new SIM card." },
];

async function seedDemoCampaignTemplates(): Promise<number> {
  // Idempotent: remove the previous demo templates first, then re-insert.
  await clearDemoCampaignTemplates();
  let inserted = 0;
  for (const t of DEMO_CAMPAIGN_TEMPLATES) {
    await sessionPool.query(
      `INSERT INTO campaigns (name, description, channel, type, content, status, metadata)
       VALUES ($1, $2, $3, $4, $5, 'draft', $6::jsonb)`,
      [t.name, t.description, t.channel, t.type, t.content, JSON.stringify({ isTemplate: true, demo: true })],
    );
    inserted++;
  }
  return inserted;
}

async function clearDemoCampaignTemplates(): Promise<number> {
  const res = await sessionPool.query(
    `DELETE FROM campaigns
     WHERE metadata->>'demo' = 'true'
       AND metadata->>'isTemplate' = 'true'
       AND name LIKE '[DEMO]%'`,
  );
  return res.rowCount || 0;
}

async function countDemoCampaignTemplates(): Promise<number> {
  const res = await sessionPool.query(
    `SELECT COUNT(*)::int AS n FROM campaigns
     WHERE metadata->>'demo' = 'true'
       AND metadata->>'isTemplate' = 'true'
       AND name LIKE '[DEMO]%'`,
  );
  return Number(res.rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------
// Demo wholesale invoices (INV-DEMO-*) — seed reuses billing-invoice-seed;
// clear removes children first (anomaly flags, line items), then invoices.
// ---------------------------------------------------------------------------

async function seedDemoWholesaleInvoices(): Promise<number> {
  await seedDemoInvoices(sessionPool);
  return countDemoWholesaleInvoices();
}

async function clearDemoWholesaleInvoices(): Promise<number> {
  const like = DEMO_INVOICE_PREFIX + "%";
  await sessionPool.query(
    `DELETE FROM billing_anomaly_flags
     WHERE invoice_id IN (SELECT id FROM wholesale_invoices WHERE invoice_number LIKE $1)`,
    [like],
  );
  await sessionPool.query(
    `DELETE FROM wholesale_invoice_line_items
     WHERE invoice_id IN (SELECT id FROM wholesale_invoices WHERE invoice_number LIKE $1)`,
    [like],
  );
  const res = await sessionPool.query(
    `DELETE FROM wholesale_invoices WHERE invoice_number LIKE $1`,
    [like],
  );
  return res.rowCount || 0;
}

async function countDemoWholesaleInvoices(): Promise<number> {
  const res = await sessionPool.query(
    `SELECT COUNT(*)::int AS n FROM wholesale_invoices WHERE invoice_number LIKE $1`,
    [DEMO_INVOICE_PREFIX + "%"],
  );
  return Number(res.rows[0]?.n ?? 0);
}

async function countDemoKpiUsers(): Promise<number> {
  const res = await sessionPool.query(
    `SELECT COUNT(*)::int AS n
       FROM users
      WHERE email LIKE $1
        AND enabled = true`,
    ["%@" + DEMO_EMAIL_DOMAIN],
  );
  return Number(res.rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------
// Unified lifecycle
// ---------------------------------------------------------------------------

export interface DemoDataSeedResult {
  alerts: number;
  kpi: DemoKpiSeedResult;
  invoices: number;
  campaignTemplates: number;
  reportingFacts: number;
  lithelp: number;
}

export interface DemoDataClearResult {
  alerts: number;
  kpi: DemoKpiClearResult;
  invoices: number;
  campaignTemplates: number;
  reportingFacts: number;
  lithelp: number;
}

export interface DemoDataStatus {
  present: boolean;
  migrationSimulation: {
    management: "owner_project_scoped";
    automaticSeed: false;
    clearRequiresProjectConfirmation: true;
  };
  areas: {
    alerts: number;
    kpiUsers: number;
    invoices: number;
    campaignTemplates: number;
    reportingFacts: number;
    lithelp: number;
  };
}

// actorUserId: LitHelp demo tasks are per-admin, so they are seeded for the
// admin who pressed seed (skipped when no actor is known).
export async function seedAllDemoData(actorUserId?: string | null): Promise<DemoDataSeedResult> {
  const alerts = await seedIntelligenceData();
  const kpi = await seedDemoKpiData();
  const invoices = await seedDemoWholesaleInvoices();
  const campaignTemplates = await seedDemoCampaignTemplates();
  const reportingFacts = await seedDemoReportingFacts();
  const lithelp = await seedLitHelpDemo(actorUserId);
  const result = { alerts, kpi, invoices, campaignTemplates, reportingFacts, lithelp };
  console.log("[Demo Data] Seeded all demo areas:", {
    alerts,
    kpiUsers: kpi.users,
    invoices,
    campaignTemplates,
    reportingFacts,
    lithelp,
  });
  return result;
}

export async function clearAllDemoData(): Promise<DemoDataClearResult> {
  const alerts = await deleteDemoNetworkAlerts();
  // Run an initial reporting cleanup while source rows still exist so legacy
  // facts mislabeled as live/backfill can be identified without ever touching
  // confirmed non-demo service history.
  const sourceLinkedReportingFacts = await clearDemoReportingFacts();
  const kpi = await clearDemoKpiData();
  // Retiring a demo subscription emits a demo cancellation fact through the
  // normal append-only capture trigger. Clear that second batch after
  // retirement; the initial pass above already handled source-linked legacy
  // facts before their ephemeral source rows were removed.
  const reportingFacts = sourceLinkedReportingFacts + await clearDemoReportingFacts();
  const invoices = await clearDemoWholesaleInvoices();
  const campaignTemplates = await clearDemoCampaignTemplates();
  const lithelp = await clearLitHelpDemo();
  const result = { alerts, kpi, invoices, campaignTemplates, reportingFacts, lithelp };
  console.log("[Demo Data] Cleared all demo areas:", {
    alerts,
    kpiUsers: kpi.users,
    invoices,
    campaignTemplates,
    reportingFacts,
    lithelp,
  });
  return result;
}

export async function getDemoDataStatus(): Promise<DemoDataStatus> {
  const [alerts, kpiUsers, invoices, campaignTemplates, reportingFacts, lithelp] = await Promise.all([
    countDemoNetworkAlerts(),
    countDemoKpiUsers(),
    countDemoWholesaleInvoices(),
    countDemoCampaignTemplates(),
    countDemoReportingFacts(),
    countLitHelpDemo(),
  ]);
  return {
    present: alerts > 0 || kpiUsers > 0 || invoices > 0 || campaignTemplates > 0 || reportingFacts > 0 || lithelp > 0,
    // These large Owner-only populations deliberately do not join the Admin
    // global seed/clear toggle. Never expose private project counts here.
    migrationSimulation: {
      management: "owner_project_scoped",
      automaticSeed: false,
      clearRequiresProjectConfirmation: true,
    },
    areas: { alerts, kpiUsers, invoices, campaignTemplates, reportingFacts, lithelp },
  };
}

/** Owner authorization stays on the migration router, not the Admin demo API. */
export async function getProjectSimulationDemoStatus(projectId: string) {
  const { getMigrationSimulationStatus } = await import("./migration/simulation");
  return getMigrationSimulationStatus(projectId);
}

export async function clearProjectSimulationDemoData(
  input: Parameters<typeof import("./migration/simulation").clearSimulationAndStartReal>[0],
) {
  const { clearSimulationAndStartReal } = await import("./migration/simulation");
  return clearSimulationAndStartReal(input);
}
