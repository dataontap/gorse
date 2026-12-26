import { GLOBAL_PAYG_ID, isDefaultTemplate } from '@shared/global-templates';
import { portalRolloutReady } from './portal-rollout';
import { API_ERROR_COUNT_SQL, API_SUCCESS_COUNT_SQL, API_REAL_ERROR_SQL, API_HANDLED_COUNT_SQL } from "./api-outcome";
import { createHash } from "node:crypto";
import { defaultPlanSpeedTemplates } from "@shared/plan-speed-tiers";
import { db, transactionDb } from "@shared/db";
import { getBossConfig } from "./boss-config";
import { canonicalUsageLineKey } from "./oxio-usage-sync";
import { buildPendingPlanVersionValues } from "./plan-customization";
import {
  type OrderPaymentProvenance,
  TOPUP_ORDER_PROVENANCE,
  withOrderPaymentProvenance,
} from "./order-payment-provenance";
export {
  buildPendingPlanVersionValues,
  SUBSCRIBER_EDITABLE_PLAN_FIELDS,
  SUBSCRIBER_EDITABLE_ROAMING_FIELDS,
  SUBSCRIBER_EDITABLE_ROUTING_FIELDS,
} from "./plan-customization";
import {
  plans,
  templates,
  webhooks,
  supportedRoamingCountries,
  roamingCountriesLog,
  users,
  groups,
  matrixxServiceConfigs,
  demoUsers,
  organizations,
  brands,
  developerApiCredentials,
  serviceProfiles,
  brandServiceProfiles,
  contractServiceProfiles,
  broadbandAvailabilityChecks,
  broadbandSubscriptions,
  broadbandDevices,
  broadbandDeviceConfigs,
  broadbandCoverageAreas,
  apiCallLogs,
  userActivityLogs,
  networkSessions,
  organizationStats,
  dataSources,
  dataSourceLogs,
  cmsArticles,
  cmsArticleVersions,
  cmsAssets,
  cmsWorkflows,
  cmsAuditLog,
  restrictedDestinations,
  coverageHexagons,
  coverageDataSources,
  coverageUpdateLog,
  oxioLines,
  InsertTemplate,
  InsertPlan,
  UpdatePlan,
  Plan,
  Template,
  InsertWebhook,
  SelectWebhook,
  InsertSupportedRoamingCountry,
  SupportedRoamingCountry,
  InsertRoamingCountriesLog,
  RoamingCountriesLog,
  InsertUser,
  User,
  InsertGroup,
  Group,
  InsertMatrixxServiceConfig,
  MatrixxServiceConfig,
  InsertDemoUser,
  DemoUser,
  InsertOrganization,
  Organization,
  InsertBrand,
  Brand,
  wholesaleContracts,
  InsertWholesaleContract,
  WholesaleContract,
  brandPaymentMethods,
  InsertBrandPaymentMethod,
  BrandPaymentMethod,
  InsertServiceProfile,
  ServiceProfile,
  type BroadbandAvailabilityCheck,
  type InsertBroadbandAvailabilityCheck,
  type BroadbandSubscription,
  type InsertBroadbandSubscription,
  type BroadbandDevice,
  type InsertBroadbandDevice,
  type BroadbandDeviceConfig,
  type BroadbandCoverageArea,
  type InsertBroadbandCoverageArea,
  InsertApiCallLog,
  ApiCallLog,
  InsertUserActivityLog,
  UserActivityLog,
  InsertNetworkSession,
  NetworkSession,
  InsertOrganizationStats,
  OrganizationStats,
  InsertDataSource,
  DataSource,
  InsertDataSourceLog,
  DataSourceLog,
  CmsArticle,
  InsertCmsArticle,
  ValidatedCmsArticle,
  CmsArticleVersion,
  InsertCmsArticleVersion,
  CmsAsset,
  InsertCmsAsset,
  ValidatedCmsAsset,
  CmsWorkflow,
  InsertCmsWorkflow,
  ValidatedCmsWorkflow,
  CmsAuditLog,
  InsertCmsAuditLog,
  ValidatedCmsAuditLog,
  InsertRestrictedDestination,
  RestrictedDestination,
  CoverageHexagon,
  InsertCoverageHexagon,
  CoverageDataSource,
  InsertCoverageDataSource,
  BulkExclusionUpload,
  dataTrafficLabels,
  dataSpeedTemplates,
  DataTrafficLabel,
  InsertDataTrafficLabel,
  DataSpeedTemplate,
  InsertDataSpeedTemplate,
  notifications,
  Notification,
  InsertNotification,
  otaPushes,
  OtaPush,
  InsertOtaPush,
  otaLifecycleFlows,
  OtaLifecycleFlow,
  InsertOtaLifecycleFlow,
  cellBroadcasts,
  CellBroadcast,
  InsertCellBroadcast,
  userSpending,
  userProfiles,
  UserProfile,
  InsertUserProfile,
  userAddresses,
  UserAddress,
  InsertUserAddress,
  userPreferences,
  UserPreferences,
  InsertUserPreferences,
  supportTickets,
  SupportTicket,
  InsertSupportTicket,
  UpdateSupportTicket,
  ticketComments,
  TicketComment,
  InsertTicketComment,
  agentProfiles,
  AgentProfile,
  InsertAgentProfile,
  agentPresence,
  AgentPresence,
  ticketEvents,
  TicketEvent,
  InsertTicketEvent,
  agentWorkSessions,
  AgentWorkSession,
  userSubscriptions,
  userLogs,
  UserSubscription,
  InsertUserSubscription,
  usageRecords,
  usageSyncCheckpoints,
  UsageRecord,
  InsertUsageRecord,
  payments,
  Payment,
  InsertPayment,
  paymentMethods,
  PaymentMethod,
  InsertPaymentMethod,
  invoices,
  Invoice,
  InsertInvoice,
  privacyRequests,
  PrivacyRequest,
  InsertPrivacyRequest,
  deviceHistory,
  DeviceHistory,
  InsertDeviceHistory,
  deviceTermContracts,
  DeviceTermContract,
  InsertDeviceTermContract,
  portRequests,
  aiConfigurations,
  InsertAiConfiguration,
  SelectAiConfiguration,
  InsertPortRequest,
  helpSearchLogs,
  InsertHelpSearchLog,
  businessPlans,
  BusinessPlan,
  InsertBusinessPlan,
  networkAlerts,
  NetworkAlert,
  InsertNetworkAlert,
  networkAlertConfig,
  NetworkAlertConfig,
  InsertNetworkAlertConfig,
  campaigns,
  Campaign,
  InsertCampaign,
  campaignDeliveries,
  CampaignDelivery,
  InsertCampaignDelivery,
  campaignTemplates,
  CampaignTemplate,
  InsertCampaignTemplate,
  promotions,
  Promotion,
  InsertPromotion,
  promoCodes,
  PromoCode,
  InsertPromoCode,
  gitInstructions,
  InsertGitInstruction,
  GitInstruction,
  subscriptionEvents,
  SubscriptionEvent,
  InsertSubscriptionEvent,
  subscriptionSnapshots,
  SubscriptionSnapshot,
  InsertSubscriptionSnapshot,
  scheduledOutboundCalls,
  ScheduledOutboundCall,
  InsertScheduledOutboundCall,
  invoiceReminders,
  InvoiceReminder,
  InsertInvoiceReminder,
  VALID_STATE_TRANSITIONS,
  type SubscriptionState,
  orders,
  Order,
  InsertOrder,
  brandNetworkConfigs,
  BrandNetworkConfig,
  InsertBrandNetworkConfig,
  maintenanceOperations,
  MaintenanceOperation,
  InsertMaintenanceOperation,
  retrospectives,
  Retrospective,
  InsertRetrospective,
  lifecycleConfigurations,
  LifecycleConfiguration,
  InsertLifecycleConfiguration,
  mediaAssets,
  MediaAsset,
  InsertMediaAsset,
  networkSlices,
  NetworkSlice,
  InsertNetworkSlice,
  apnCatalog,
  ApnCatalogEntry,
  InsertApnCatalogEntry,
  qosProfiles,
  QosProfile,
  InsertQosProfile,
  sliceApnBindings,
  SliceApnBinding,
  InsertSliceApnBinding,
  sliceGroupBindings,
  SliceGroupBinding,
  InsertSliceGroupBinding,
  csatResponses,
  CsatResponse,
  InsertCsatResponse,
  npsResponses,
  NpsResponse,
  InsertNpsResponse,
  invites,
  catalogPlanLineage,
  catalogCommercialTemplates,
  catalogCommercialTemplateRevisions,
  catalogTechnicalTemplateRevisions,
  catalogCompatibilityMappings,
  subscriptionPlanChangeIntents,
} from "@shared/schema";
import { desc, eq, ne, sql, or, and, gt, gte, lte, lt, count, isNull, isNotNull, ilike, inArray, type SQL } from "drizzle-orm";
import * as exclusionMod from "./coverage-exclusions";
import { wsManager } from "./websocket";
import { stripUserSecrets } from "./password";
import { defaultTemplateFirst } from "@shared/global-templates";

// AI Configuration functions
export async function getAiConfigurations() {
  return await db.select().from(aiConfigurations)
    .where(or(eq(aiConfigurations.agentType, "generic"), isNull(aiConfigurations.agentType)))
    .orderBy(desc(aiConfigurations.createdAt));
}

export async function getAiConfiguration(id: string) {
  const [config] = await db.select().from(aiConfigurations).where(eq(aiConfigurations.id, id));
  return config;
}

export async function createAiConfiguration(configData: InsertAiConfiguration) {
  const [newConfig] = await db.insert(aiConfigurations).values(configData).returning();
  return newConfig;
}

export async function updateAiConfiguration(id: string, configData: Partial<InsertAiConfiguration>) {
  const [updatedConfig] = await db.update(aiConfigurations)
    .set({ ...configData, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(aiConfigurations.id, id))
    .returning();
  return updatedConfig;
}

export async function deleteAiConfiguration(id: string) {
  const result = await db.delete(aiConfigurations).where(eq(aiConfigurations.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function getAiAgents() {
  return await db.select().from(aiConfigurations)
    .where(eq(aiConfigurations.agentType, "ai_agent"))
    .orderBy(aiConfigurations.name);
}

export async function updateAiAgentMcpConfig(id: string, data: {
  mcpEndpoint?: string;
  mcpAuthType?: string;
  mcpAuthConfig?: any;
  mcpStreamFormat?: string;
  mcpPollingInterval?: number;
  mcpConnectionStatus?: string;
  isActive?: boolean;
}) {
  const [updated] = await db.update(aiConfigurations)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(and(eq(aiConfigurations.id, id), eq(aiConfigurations.agentType, "ai_agent")))
    .returning();
  return updated;
}

export async function toggleAiAgent(id: string, isActive: boolean) {
  const [updated] = await db.update(aiConfigurations)
    .set({ isActive, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(and(eq(aiConfigurations.id, id), eq(aiConfigurations.agentType, "ai_agent")))
    .returning();
  return updated;
}

// Native page-scoped agents (Task #508) are backed by our own /api/agents/*
// endpoints — not MCP. Their catalog rows advertise provider "native", are
// active by default, and carry no MCP connection state.
const NATIVE_AGENT_MODEL_IDS = new Set([
  "mop-agent",
  "l1-l2-l3-support",
  "network-360",
  "rules-of-engagement",
  "brand-onboarding",
  "my-network-360",
  "ai-harness",
]);

const AI_AGENT_DEFINITIONS = [
  { name: "Quadified AI Testing Agent", modelId: "quadified-testing" },
  { name: "SIGOS AI Testing Agent", modelId: "sigos-testing" },
  { name: "Pcap Vault AI Agent", modelId: "pcap-vault" },
  { name: "MOP AI Agent", modelId: "mop-agent" },
  { name: "Troubleshooting AI Agent", modelId: "troubleshooting" },
  { name: "L1-L2-L3 Support AI Agent", modelId: "l1-l2-l3-support" },
  { name: "Deployment AI Agent", modelId: "deployment" },
  { name: "Sequence Diagram AI Agent", modelId: "sequence-diagram" },
  { name: "Network 360 AI Agent", modelId: "network-360" },
  { name: "Baby Sitter AI Agent", modelId: "babysitter" },
  { name: "MW AI Agent", modelId: "mw-agent" },
  { name: "Rules of Engagement Agent", modelId: "rules-of-engagement" },
  { name: "Brand Onboarding AI Agent", modelId: "brand-onboarding" },
  { name: "My Network 360 Agent", modelId: "my-network-360" },
  { name: "AI Harness Agent", modelId: "ai-harness" },
];

export async function seedAiAgents() {
  try {
    const { sessionPool } = await import("@shared/db");
    const client = await sessionPool.connect();
    try {
      const result = await client.query(
        `SELECT name FROM ai_configurations WHERE agent_type = 'ai_agent'`
      );
      const existingNames = new Set(result.rows.map((r: any) => r.name));
      let inserted = 0;

      for (const agent of AI_AGENT_DEFINITIONS) {
        if (!existingNames.has(agent.name)) {
          const isNative = NATIVE_AGENT_MODEL_IDS.has(agent.modelId);
          await client.query(
            `INSERT INTO ai_configurations (name, provider, model_id, agent_type, is_active, mcp_endpoint, mcp_auth_type, mcp_auth_config, mcp_stream_format, mcp_polling_interval, mcp_connection_status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              agent.name,
              isNative ? "native" : "mcp",
              agent.modelId,
              "ai_agent",
              isNative,
              "",
              "none",
              "{}",
              "json",
              30,
              isNative ? "n/a" : "disconnected",
            ]
          );
          inserted++;
        }
      }

      // Idempotently flip any pre-existing placeholder rows for the four native
      // agents (older deploys seeded them as inactive MCP stubs). Only touches
      // rows still marked as MCP so we never clobber a manual override.
      const nativeModelIds = Array.from(NATIVE_AGENT_MODEL_IDS);
      const flip = await client.query(
        `UPDATE ai_configurations
            SET provider = 'native',
                is_active = true,
                mcp_endpoint = '',
                mcp_connection_status = 'n/a',
                updated_at = CURRENT_TIMESTAMP
          WHERE agent_type = 'ai_agent'
            AND model_id = ANY($1::text[])
            AND provider <> 'native'`,
        [nativeModelIds]
      );

      console.log(
        `[AI Agents Seed] Done. Inserted: ${inserted}. Flipped to native: ${flip.rowCount ?? 0}. Total agents: ${existingNames.size + inserted}`
      );
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("[AI Agents Seed] Error seeding AI agents:", err);
  }
}

// Plan functions
export async function getAllPlans(userId?: string) {
  if (!userId) {
    return await db.select().from(plans).orderBy(desc(plans.createdAt));
  }
  return await db.select()
    .from(plans)
    .where(or(eq(plans.userId, userId), eq(plans.isGlobal, true)))
    .orderBy(desc(plans.createdAt));
}

export async function getPlan(id: string) {
  const [plan] = await db.select().from(plans).where(eq(plans.id, id));
  return plan;
}

export async function createPlan(planData: InsertPlan, userId: string) {
  // Generate a UUID for the new plan ID
  const planId = crypto.randomUUID();

  // Check if a plan with the same sessionUid already exists (for the same user)
  let existingPlan = null;
  if (planData.sessionUid) {
    [existingPlan] = await db.select()
      .from(plans)
      .where(and(
        eq(plans.sessionUid, planData.sessionUid),
        eq(plans.userId, userId)
      ))
      .limit(1);
  }

  // Convert string numeric fields to numbers for database (decimal columns expect strings in Drizzle)
  const convertedData: any = {
    ...planData,
    country: Array.isArray(planData.country) ? planData.country : [planData.country],
    generalDataAmount: planData.generalDataAmount ? parseFloat(planData.generalDataAmount) : null,
    voiceMinutes: planData.voiceMinutes ? parseFloat(planData.voiceMinutes) : null,
    smsCount: planData.smsCount ? parseFloat(planData.smsCount) : null,
    // dailyDataLimit is stored as decimal (string) in DB, keep as-is
  };

  if (existingPlan) {
    if (existingPlan.id === GLOBAL_PAYG_ID) throw new Error('Cannot overwrite Global PAYG via a draft session');
    // Update the existing plan instead of creating a new one
    const updatedPlan = await transactionDb.transaction(async (tx) => {
      const [updated] = await tx.update(plans)
        .set({ ...convertedData, userId, updatedAt: new Date() })
        .where(eq(plans.id, existingPlan.id))
        .returning();
      await (await import("./canonical-catalog")).recordCanonicalPlanRevision(
        existingPlan.id,
        { database: tx },
      );
      return updated;
    });
    Object.defineProperty(updatedPlan, "__isNew", { value: false, enumerable: false });
    return updatedPlan;
  }

  const plan = await transactionDb.transaction(async (tx) => {
    const [created] = await tx.insert(plans).values({
      ...convertedData,
      id: planId,
      userId,
    }).returning();
    await (await import("./canonical-catalog")).recordCanonicalPlanRevision(
      planId,
      { database: tx },
    );
    return created;
  });

  Object.defineProperty(plan, "__isNew", { value: true, enumerable: false });
  return plan;
}

// Task #400 — Subscriber read-only plan customization.
// The only plan fields a subscriber is ever allowed to change when customizing
// their plan. Everything else (price, taxation, data, voice/SMS, lifecycle,
// distribution, etc.) is copied verbatim from the parent plan. The server is
// the source of truth: any client-sent override outside this list is ignored.
/**
 * Create a new PENDING version of an existing plan on behalf of a subscriber.
 * Copies ALL fields from the parent plan and applies ONLY the whitelisted
 * roaming / advanced-call-routing overrides. The resulting plan is owned by the
 * subscriber, marked `pending`, and linked to the parent via `parentPlanId`.
 * It never touches the parent plan or the subscriber's live subscription.
 */
export async function createPendingPlanVersionForSubscriber(
  parentPlanId: string,
  subscriberUserId: string,
  overrides: Record<string, any>,
  versionNotes?: string,
) {
  const parent = await getPlan(parentPlanId);
  if (!parent) throw new Error("Parent plan not found");

  const values: any = buildPendingPlanVersionValues(
    parent,
    subscriberUserId,
    overrides,
    versionNotes,
  );

  // Task #684: the parent plan can reference a brand that no longer exists
  // (stale dev data predating the recreated plans_brand_id_fkey). Copying that
  // brandId into the new plan row would violate the FK and 500 the customize
  // flow — verify the brand exists first and drop the attribution if not.
  if (values.brandId) {
    const [brandRow] = await db
      .select({ id: brands.id })
      .from(brands)
      .where(eq(brands.id, values.brandId))
      .limit(1);
    if (!brandRow) values.brandId = null;
  }

  const newId = values.id;
  // neon-http serializes an explicit JS `null` parameter for integer columns
  // as "" ("invalid input syntax for type integer"). Sending every null as a
  // literal SQL NULL avoids that; nulls must not be *mixed* with param-nulls
  // (mixing coerces text nulls to ""), so convert them all.
  for (const k of Object.keys(values)) {
    if (values[k] === null) values[k] = sql`NULL`;
  }
  try {
    await db.insert(plans).values(values);
  } catch (err: any) {
    if (isBrandFkViolation(err)) {
      // Brand row vanished between the existence check and the insert — keep
      // the customization, drop the brand attribution (true SQL NULL).
      values.brandId = sql`NULL`;
      await db.insert(plans).values(values);
    } else {
      throw err;
    }
  }

  // neon-http can return an empty RETURNING set even on a successful insert,
  // so re-fetch by the generated id rather than trusting the insert result.
  const created = await getPlan(newId);
  if (!created) throw new Error("Failed to create pending plan version");
  await (await import("./canonical-catalog")).recordCanonicalPlanRevision(newId);
  return created;
}

export async function updatePlan(id: string, planData: Partial<InsertPlan>) {
  // Convert string numeric fields to numbers for database
  const convertedData: any = { ...planData };
  if (planData.country !== undefined) {
    convertedData.country = Array.isArray(planData.country) ? planData.country : [planData.country];
  }
  if (planData.generalDataAmount !== undefined) {
    convertedData.generalDataAmount = planData.generalDataAmount ? parseFloat(planData.generalDataAmount) : null;
  }
  if (planData.voiceMinutes !== undefined) {
    convertedData.voiceMinutes = planData.voiceMinutes ? parseFloat(planData.voiceMinutes) : null;
  }
  if (planData.smsCount !== undefined) {
    convertedData.smsCount = planData.smsCount ? parseFloat(planData.smsCount) : null;
  }
  // dailyDataLimit stays as string for decimal column

  return transactionDb.transaction(async (tx) => {
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${"catalog-plan:" + id}::text, 0)
      )
    `);
    const [currentPlan] = await tx.select().from(plans)
      .where(eq(plans.id, id)).limit(1);
    if (id === GLOBAL_PAYG_ID) throw new Error('Global PAYG requires a staged revision');
    if (!currentPlan) return undefined as unknown as typeof plans.$inferSelect;
    if (planData.status === "active") {
      throw new Error("Plan activation is available only through the catalog readiness deploy gate");
    }
    if (currentPlan.status === "active" && planData.status === undefined) {
      throw new Error(
        "Active plans are immutable; explicitly unpublish to pending or draft before editing",
      );
    }
    const [updatedPlan] = await tx.update(plans)
      .set({ ...convertedData, updatedAt: new Date() })
      .where(eq(plans.id, id))
      .returning();
    if (updatedPlan) {
      await (await import("./canonical-catalog")).recordCanonicalPlanRevision(
        id,
        { database: tx },
      );
      if (currentPlan.status === "active" && updatedPlan.status !== "active") {
        // An explicit unpublish is a quarantine boundary. Keep the canonical
        // rows current for audit/republication, but make neither the
        // commercial revision nor its primary mapping orderable in this tx.
        await tx.execute(sql`
          UPDATE catalog_commercial_templates
             SET lifecycle_status='quarantined', updated_at=NOW()
           WHERE stable_key=${"legacy-plan:" + id}
        `);
        await tx.execute(sql`
          UPDATE catalog_commercial_template_revisions revision
             SET lifecycle_status='quarantined', orderable=false
            FROM catalog_commercial_templates commercial
           WHERE commercial.stable_key=${"legacy-plan:" + id}
             AND revision.template_id=commercial.id
             AND revision.effective_to IS NULL
        `);
        await tx.execute(sql`
          UPDATE catalog_compatibility_mappings mapping
             SET status='quarantined'
            FROM catalog_commercial_template_revisions revision
            JOIN catalog_commercial_templates commercial
              ON commercial.id=revision.template_id
           WHERE commercial.stable_key=${"legacy-plan:" + id}
             AND mapping.commercial_revision_id=revision.id
             AND mapping.is_primary=true
             AND mapping.effective_to IS NULL
        `);
      }
    }
    return updatedPlan as typeof plans.$inferSelect;
  });
}

export async function deployPlan(id: string, environment: "staging" | "production" = "staging") {
  const personalRouting = await db.execute(sql`SELECT id FROM communications_policy_history WHERE pending_plan_id = ${id}`);
  if (personalRouting.rows.length) {
    throw new Error("Personal communications review drafts are not deployable catalog plans");
  }
  // Keep the gate in the storage boundary as well as the HTTP routes so a
  // background/admin caller cannot accidentally bypass catalog readiness.
  // The plan lock, readiness query, status transition, and canonical write all
  // share one transaction. This also lets us restore an operator-selected
  // mapping if the legacy canonical writer would otherwise infer a different
  // technical revision from the plan row.
  const deployment = await transactionDb.transaction(async (tx) => {
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${"catalog-plan:" + id}::text, 0)
      )
    `);
    await tx.execute(sql`SELECT id FROM plans WHERE id=${id} FOR UPDATE`);
    const [currentPlan] = await tx.select().from(plans)
      .where(eq(plans.id, id)).limit(1);
    if (!currentPlan) return { plan: undefined, readiness: undefined };

    let [lineage] = await tx.select().from(catalogPlanLineage)
      .where(eq(catalogPlanLineage.planId, id)).limit(1);
    if (lineage) {
      // setCompatibilityMapping serializes on this same commercial-revision
      // advisory key and moves the plan lineage pointer in that transaction.
      // Acquire it before taking the snapshot, then re-read the pointer so a
      // deployment can never restore a superseded operator mapping.
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${"catalog-compat:" + lineage.commercialRevisionId}::text, 0)
        )
      `);
      [lineage] = await tx.select().from(catalogPlanLineage)
        .where(eq(catalogPlanLineage.planId, id)).limit(1);
    }
    const [explicitMapping] = lineage
      ? await tx.select().from(catalogCompatibilityMappings)
        .where(and(
          eq(catalogCompatibilityMappings.id, lineage.compatibilityMappingId),
          eq(catalogCompatibilityMappings.commercialRevisionId, lineage.commercialRevisionId),
          eq(catalogCompatibilityMappings.isPrimary, true),
          eq(catalogCompatibilityMappings.mappingKind, "PRIMARY"),
          inArray(catalogCompatibilityMappings.status, ["active", "blocked"]),
          isNull(catalogCompatibilityMappings.effectiveTo),
        ))
        .limit(1)
      : [];

    const catalogReadiness = await import("./catalog-readiness");
    const readinessBeforeWrite = await catalogReadiness.assertPlanPublishable(
      id,
      environment,
      {
        database: tx,
        // A pending subscriber version is being promoted by this operation;
        // it is allowed to validate its candidate commercial revision before
        // the status flips to active. The final check below is non-candidate.
        publicationCandidate: currentPlan.status !== "active",
      },
    );
    const [deployed] = await tx.update(plans)
      .set({ status: "active", updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(plans.id, id))
      .returning();
    if (!deployed) return { plan: undefined, readiness: undefined };

    await (await import("./canonical-catalog")).recordCanonicalPlanRevision(
      id,
      { database: tx, readinessVerified: readinessBeforeWrite.orderable },
    );

    if (lineage && explicitMapping) {
      // recordCanonicalPlanRevision derives a technical revision from the
      // legacy service-profile fields. An explicit PRIMARY mapping is stronger
      // operator intent than that inference, so retain the exact mapping and
      // lineage selected by the catalog operator.
      await tx.update(catalogCompatibilityMappings).set({
        isPrimary: false,
        status: "deprecated",
        effectiveTo: new Date(),
      }).where(and(
        eq(catalogCompatibilityMappings.commercialRevisionId, explicitMapping.commercialRevisionId),
        eq(catalogCompatibilityMappings.isPrimary, true),
        ne(catalogCompatibilityMappings.id, explicitMapping.id),
      ));
      await tx.update(catalogCompatibilityMappings).set({
        isPrimary: true,
        status: "active",
        effectiveTo: sql`NULL`,
      }).where(eq(catalogCompatibilityMappings.id, explicitMapping.id));
      await tx.update(catalogPlanLineage).set({
        commercialRevisionId: explicitMapping.commercialRevisionId,
        technicalRevisionId: explicitMapping.technicalRevisionId,
        compatibilityMappingId: explicitMapping.id,
      }).where(eq(catalogPlanLineage.planId, id));
    }

    // Re-read the gate against the now-active plan and the restored explicit
    // mapping. If canonical reconciliation changed any dependent row in a way
    // that is no longer orderable, the transaction rolls back the deployment.
    const readiness = await catalogReadiness.assertPlanPublishable(
      id,
      environment,
      { database: tx, publicationCandidate: false },
    );
    return { plan: deployed, readiness };
  });
  const deployedPlan = deployment.plan;
  const readiness = deployment.readiness;

  // Broadcast to WebSocket clients with full plan details including user info
  if (deployedPlan && readiness) {
    Object.defineProperty(deployedPlan, "__catalogReadiness", {
      value: readiness,
      enumerable: false,
    });
    const [planWithUser] = await db
      .select({
        id: plans.id,
        name: plans.name,
        description: plans.description,
        status: plans.status,
        generalDataAmount: sql<number>`
          CASE 
            WHEN ${plans.generalDataUnit} = 'KB' THEN COALESCE(${plans.generalDataAmount}, 0) / 1048576
            WHEN ${plans.generalDataUnit} = 'MB' THEN COALESCE(${plans.generalDataAmount}, 0) / 1024
            WHEN ${plans.generalDataUnit} = 'TB' THEN COALESCE(${plans.generalDataAmount}, 0) * 1024
            ELSE COALESCE(${plans.generalDataAmount}, 0)
          END +
          COALESCE(
            (
              SELECT SUM(
                CASE 
                  WHEN block->>'unit' = 'KB' THEN CAST(block->>'amount' AS NUMERIC) / 1048576
                  WHEN block->>'unit' = 'MB' THEN CAST(block->>'amount' AS NUMERIC) / 1024
                  WHEN block->>'unit' = 'GB' THEN CAST(block->>'amount' AS NUMERIC)
                  ELSE 0
                END
              )
              FROM jsonb_array_elements(COALESCE(${plans.dataBlocks}, '[]'::jsonb)) AS block
            ), 0
          )
        `,
        voiceMinutes: plans.voiceMinutes,
        smsCount: plans.smsCount,
        roamingCountries: plans.roamingCountries,
        price: plans.price,
        currency: plans.currency,
        createdAt: plans.createdAt,
        userId: plans.userId,
        userName: users.name,
        userEmail: users.email,
        profileImage: users.profileImage,
      })
      .from(plans)
      .innerJoin(users, eq(plans.userId, users.id))
      .where(eq(plans.id, id));

    if (planWithUser) {
      wsManager.broadcastPlanCreated(planWithUser);
    }
  }

  return deployedPlan;
}

export async function deletePlan(id: string) {
  const result = await db.delete(plans).where(eq(plans.id, id));
  return (result.rowCount ?? 0) > 0;
}

// Template functions
export async function getTemplates(userId?: string) {
  if (!userId) {
    return defaultTemplateFirst(await db.select().from(templates).orderBy(desc(templates.createdAt), templates.id));
  }
  return defaultTemplateFirst(await db.select()
    .from(templates)
    .where(or(eq(templates.userId, userId), eq(templates.isGlobal, true)))
    .orderBy(desc(templates.createdAt), templates.id));
}

export async function getSubscriberCatalogBrandIds(userId: string): Promise<string[]> {
  if (!await portalRolloutReady()) {
  const [user] = await transactionDb.select({ organizationId: users.organizationId })
    .from(users).where(eq(users.id, userId)).limit(1);
  if (user?.organizationId) {
    const rows = await transactionDb.select({ id: brands.id }).from(brands).where(and(
      eq(brands.organizationId, user.organizationId), eq(brands.status, "active"),
    ));
    return rows.map((row) => row.id);
  }
  const memberships = await transactionDb.selectDistinct({ id: brands.id })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .innerJoin(brands, eq(plans.brandId, brands.id))
    .where(and(eq(userSubscriptions.userId, userId),
      eq(userSubscriptions.status, "active"), eq(brands.status, "active")));
  return memberships.map((row) => row.id);
  }
  const {accountBrandId,portalBrand} = await import('./portal-policy');
  const id = await accountBrandId(userId);
  return id && (await portalBrand(id))?.launched ? [id] : [];
}
export async function getGlobalTemplates(options: {
  administrative?: boolean; brandIds?: string[]; environment?: "staging" | "production";
} = {}) {
  const rows = defaultTemplateFirst(await transactionDb.select().from(templates)
    .where(eq(templates.isGlobal, true)).orderBy(desc(templates.createdAt), templates.id));
  if (options.administrative) return rows;
  // Dot's built-in templates are visible to everyone. Visible does not mean
  // orderable: ordering still checks the catalog plan and the carrier.
  const { GLOBAL_TEMPLATE_UIDS } = await import("./plan-seed");
  const builtIn = (template: typeof rows[number]) => GLOBAL_TEMPLATE_UIDS.has(template.templateUid ?? "");
  const brandIds = [...new Set(options.brandIds ?? [])];
  if (!brandIds.length) return rows.filter(builtIn);
  const environment = options.environment ?? getRuntimeCatalogEnvironment();
  const { getCatalogReadiness } = await import("./catalog-readiness");
  const available = [];
  for (const template of rows) {
    if (builtIn(template)) {
      available.push(template);
      continue;
    }
    const [revision] = await transactionDb.select({ id: catalogCommercialTemplateRevisions.id })
      .from(catalogCommercialTemplates)
      .innerJoin(catalogCommercialTemplateRevisions,
        eq(catalogCommercialTemplateRevisions.templateId, catalogCommercialTemplates.id))
      .where(eq(catalogCommercialTemplates.legacyTemplateId, template.id))
      .orderBy(desc(catalogCommercialTemplateRevisions.revision)).limit(1);
    if (!revision) continue;
    for (const brandId of brandIds) {
      if ((await getCatalogReadiness(revision.id, brandId, environment)).orderable) {
        available.push(template);
        break;
      }
    }
  }
  return available;
}

export async function getTemplate(id: string) {
  const [template] = await db.select().from(templates).where(eq(templates.templateUid, id));
  if (template) return template;

  // Fallback to numeric ID for backward compatibility
  const templateId = parseInt(id);
  if (!isNaN(templateId)) {
    const [numTemplate] = await db.select().from(templates).where(eq(templates.id, templateId));
    return numTemplate;
  }
  return null;
}

export async function createTemplate(template: InsertTemplate, userId: string) {
  // Generate template UID if not provided using UUID format
  const templateUid = template.templateUid || crypto.randomUUID();
  const [newTemplate] = await db.insert(templates).values({ ...template, templateUid, userId }).returning();
  if (newTemplate) {
    await (await import("./canonical-catalog")).recordCanonicalLegacyTemplate(newTemplate.id);
  }
  return newTemplate;
}

export type TemplatePublicationOptions = {
  actorId?: string;
  publication?: {
    brandId: string;
    environment: "staging" | "production";
  };
};
/**
 * Update a legacy template and its canonical publication state as one
 * serialized operation. Publication readiness must be evaluated after the
 * candidate commercial revision is written, while still holding the same
 * template lock and transaction used to make it visible. Keeping the
 * readiness check outside this boundary creates a TOCTOU window in which a
 * concurrent commercial edit can be published against an older revision.
 */
export async function updateTemplate(
  id: string,
  template: Partial<InsertTemplate>,
  options: TemplatePublicationOptions = {},
) {
  return transactionDb.transaction(async (tx) => {
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${"catalog-template:" + id}::text, 0)
      )
    `);
    const numericId = Number.parseInt(id, 10);
    const identityWhere = Number.isInteger(numericId) && String(numericId) === id
      ? eq(templates.id, numericId)
      : eq(templates.templateUid, id);
    const [existing] = await tx.select().from(templates).where(identityWhere).limit(1);
    if (!existing) return undefined;

    if (isDefaultTemplate(existing)) throw new Error('Global PAYG requires a staged revision');
    // Also take the canonical writer's numeric-id lock when callers addressed
    // this row by template UID. This makes both legacy API forms serialize on
    // the same database lock.
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${"catalog-template:" + existing.id}::text, 0)
      )
    `);

    const publishing = options.publication !== undefined || template.isGlobal === true;
    const unpublishing = template.isGlobal === false;
    const contentKeys = Object.keys(template).filter((key) => key !== "isGlobal");
    if (publishing && !options.publication) {
      const { CatalogReadinessError } = await import("./catalog-readiness");
      throw new CatalogReadinessError(
        "Template publication requires an explicit, authorized target brand and runtime environment",
        409,
      );
    }
    if (publishing && contentKeys.length > 0) {
      const { CatalogReadinessError } = await import("./catalog-readiness");
      throw new CatalogReadinessError(
        "Publish the unchanged reviewed commercial definition separately from commercial edits",
        409,
      );
    }

    const [updatedTemplate] = await tx.update(templates)
      .set({ ...template, updatedAt: new Date() })
      .where(eq(templates.id, existing.id))
      .returning();
    if (!updatedTemplate) return undefined;

    // Canonicalize the exact post-update candidate before evaluating
    // publication. The writer intentionally quarantines legacy revisions;
    // the publication state transition below is what makes this revision
    // visible, and both happen in this transaction.
    await (await import("./canonical-catalog")).recordCanonicalLegacyTemplate(
      updatedTemplate.id,
      { database: tx },
    );

    let readiness: any;
    const catalogReadiness = await import("./catalog-readiness");
    if (options.publication) {
      readiness = await catalogReadiness.assertLegacyTemplatePublishable(
        updatedTemplate.id,
        options.publication.brandId,
        options.publication.environment,
        { database: tx },
      );
      await catalogReadiness.recordLegacyTemplatePublicationState(
        updatedTemplate.id,
        true,
        {
          database: tx,
          brandId: options.publication.brandId,
          environment: options.publication.environment,
          actorId: options.actorId,
        },
      );
    } else if (unpublishing) {
      await catalogReadiness.recordLegacyTemplatePublicationState(
        updatedTemplate.id,
        false,
        { database: tx, actorId: options.actorId },
      );
    }

    if (readiness) {
      Object.defineProperty(updatedTemplate, "__catalogReadiness", {
        value: readiness,
        enumerable: false,
      });
    }
    return updatedTemplate;
  });
}

export async function deleteTemplate(id: string) {
  const templateId = parseInt(id);
  const result = await db.delete(templates).where(eq(templates.id, templateId));
  return (result.rowCount ?? 0) > 0;
}

// Get child templates of a parent
export async function getChildTemplates(parentTemplateId: number) {
  return await db.select()
    .from(templates)
    .where(eq(templates.parentTemplateId, parentTemplateId))
    .orderBy(desc(templates.createdAt));
}

// Get template with all its children
export async function getTemplateWithChildren(templateId: number) {
  const [parent] = await db.select().from(templates).where(eq(templates.id, templateId));
  if (!parent) return null;

  const children = await getChildTemplates(templateId);
  return {
    ...parent,
    children
  };
}

// Webhook functions
export async function getWebhooks() {
  return await db.select().from(webhooks).orderBy(desc(webhooks.createdAt));
}

export async function getWebhooksByPlan(planId: string) {
  return await db.select().from(webhooks).where(eq(webhooks.planId, planId)).orderBy(desc(webhooks.createdAt));
}

export async function getWebhook(id: string) {
  const [webhook] = await db.select().from(webhooks).where(eq(webhooks.id, id));
  return webhook;
}

export async function createWebhook(webhookData: InsertWebhook) {
  const [newWebhook] = await db.insert(webhooks).values(webhookData).returning();
  return newWebhook;
}

export async function updateWebhook(id: string, webhookData: Partial<InsertWebhook>) {
  const [updatedWebhook] = await db.update(webhooks)
    .set({ ...webhookData, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(webhooks.id, id))
    .returning();
  return updatedWebhook;
}

export async function deleteWebhook(id: string) {
  const result = await db.delete(webhooks).where(eq(webhooks.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function deleteWebhooksByPlan(planId: string) {
  const result = await db.delete(webhooks).where(eq(webhooks.planId, planId));
  return (result.rowCount ?? 0) > 0;
}

// Supported Roaming Countries functions
export async function getSupportedRoamingCountries() {
  return await db.select().from(supportedRoamingCountries)
    .orderBy(supportedRoamingCountries.countryName);
}

export async function getActiveSupportedRoamingCountries() {
  return await db.select().from(supportedRoamingCountries)
    .where(eq(supportedRoamingCountries.isActive, true))
    .orderBy(supportedRoamingCountries.countryName);
}

export async function getSupportedRoamingCountry(id: string) {
  const [country] = await db.select().from(supportedRoamingCountries)
    .where(eq(supportedRoamingCountries.id, id));
  return country;
}

export async function createSupportedRoamingCountry(countryData: InsertSupportedRoamingCountry) {
  const [newCountry] = await db.insert(supportedRoamingCountries)
    .values(countryData)
    .returning();
  return newCountry;
}

export async function bulkCreateSupportedRoamingCountries(countriesData: InsertSupportedRoamingCountry[]) {
  const newCountries = await db.insert(supportedRoamingCountries)
    .values(countriesData)
    .returning();
  return newCountries;
}

export async function updateSupportedRoamingCountry(id: string, countryData: Partial<InsertSupportedRoamingCountry>) {
  const [updatedCountry] = await db.update(supportedRoamingCountries)
    .set({ ...countryData, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(supportedRoamingCountries.id, id))
    .returning();
  return updatedCountry;
}

export async function deleteSupportedRoamingCountry(id: string) {
  const result = await db.delete(supportedRoamingCountries)
    .where(eq(supportedRoamingCountries.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function deactivateSupportedRoamingCountry(id: string) {
  const [deactivatedCountry] = await db.update(supportedRoamingCountries)
    .set({ isActive: false, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(supportedRoamingCountries.id, id))
    .returning();
  return deactivatedCountry;
}

// Roaming Countries Log functions
export async function getRoamingCountriesLogs(limit: number = 100) {
  return await db.select().from(roamingCountriesLog)
    .orderBy(desc(roamingCountriesLog.timestamp))
    .limit(limit);
}

export async function createRoamingCountriesLog(logData: InsertRoamingCountriesLog) {
  const [newLog] = await db.insert(roamingCountriesLog)
    .values(logData)
    .returning();
  return newLog;
}

export async function bulkCreateRoamingCountriesLogs(logsData: InsertRoamingCountriesLog[]) {
  const newLogs = await db.insert(roamingCountriesLog)
    .values(logsData)
    .returning();
  return newLogs;
}

// User functions
export async function getUser(id: string) {
  const [user] = await db.select().from(users).where(eq(users.id, id));
  return stripUserSecrets(user);
}

export async function getUserByEmail(email: string) {
  // Case-insensitive lookup so legacy rows with mixed-case emails still match.
  // Critical for the invite-only auth flow (Task #122) — without this an
  // existing user with a non-lowercased stored email would be misclassified
  // as a brand-new sign-in and rejected for missing an invite.
  const [user] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`);
  if (!user) return stripUserSecrets(user);

  // neon-http misparses boolean values (every boolean reads back `false` —
  // see .agents/memory/neon-http-value-parsing.md). The Google OAuth flow
  // gates existing-user sign-in on `enabled === false`, so trusting the raw
  // value would reject every returning user as "account disabled". Recover
  // the real value via a SQL cast (per-query convention, same as
  // getUserAuthByEmail below — do NOT add a global type parser).
  const enabledResult: any = await db.execute(
    sql`SELECT (enabled)::int AS enabled_int FROM users WHERE lower(email) = lower(${email}) LIMIT 1`,
  );
  const enabledRows: any[] = Array.isArray(enabledResult)
    ? enabledResult
    : (enabledResult?.rows ?? []);
  user.enabled = Number(enabledRows[0]?.enabled_int) === 1;

  return stripUserSecrets(user);
}

// Auth-only lookup that DOES include the password hash. Never expose the
// returned row directly to a client — it is used solely by the local
// email+password login strategy to verify a supplied password.
export async function getUserAuthByEmail(email: string) {
  const [user] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`);
  if (!user) return user;

  // neon-http misparses boolean column values, returning `false` for every
  // boolean read into JS (see .agents/memory/neon-http-value-parsing.md). The
  // local password-login strategy gates on `enabled`, so trusting the raw value
  // would reject every login with "account disabled". Recover the real value via
  // a SQL cast (per-query convention — do NOT add a global type parser).
  const enabledResult: any = await db.execute(
    sql`SELECT (enabled)::int AS enabled_int FROM users WHERE lower(email) = lower(${email}) LIMIT 1`,
  );
  const enabledRows: any[] = Array.isArray(enabledResult)
    ? enabledResult
    : (enabledResult?.rows ?? []);
  user.enabled = Number(enabledRows[0]?.enabled_int) === 1;

  return user;
}

// Set (or clear) a user's password hash. Pass null to remove password login
// for the user. `mustChangePassword` lets an admin-created/shared password be
// flagged for rotation on first login.
export async function setUserPassword(
  id: string,
  passwordHash: string | null,
  mustChangePassword = false,
): Promise<void> {
  await db
    .update(users)
    .set({
      passwordHash,
      mustChangePassword,
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(eq(users.id, id));
}

export async function createUser(userData: InsertUser) {
  // Derive first/last name on insert if name is provided but the split fields are not.
  const insertData: InsertUser = { ...userData };
  if (!insertData.firstName && !insertData.lastName && insertData.name) {
    const parts = String(insertData.name).trim().split(/\s+/);
    insertData.firstName = parts[0] || null;
    insertData.lastName = parts.slice(1).join(" ") || null;
  }
  const [newUser] = await db.insert(users).values(insertData).returning();
  // Asynchronously provision an Dot end-user. Failure must NEVER block local user creation.
  if (newUser?.id) {
    try {
      const { provisionUserAsync } = await import("./oxio-provisioning");
      provisionUserAsync(newUser.id);
    } catch (err) {
      console.error("[Dot] Failed to schedule provisioning:", err);
    }
  }
  return newUser;
}

export async function updateUser(id: string, userData: Partial<InsertUser>) {
  const safeUserData =
    Object.prototype.hasOwnProperty.call(userData, "role") &&
    userData.role !== "partner" &&
    userData.role !== "agent"
      ? { ...userData, organizationId: sql`NULL` }
      : userData;
  const [updatedUser] = await db.update(users)
    .set({ ...safeUserData, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(users.id, id))
    .returning();
  // neon-http can return an EMPTY .returning() set even when the UPDATE
  // actually persisted (see .agents/memory/neon-http-empty-returning.md).
  // Without this re-read, a successful change (e.g. a role change from admin
  // to owner) would surface to the caller as `undefined`, and the role-change
  // routes would reply with a false 404 even though the DB was updated. Re-read
  // the row by id so callers always get the persisted, secret-stripped record.
  return updatedUser ? stripUserSecrets(updatedUser) : await getUser(id);
}

export async function updateUserGeoInfo(userId: string, geoData: {
  lastIp: string | null;
  lastCountry: string | null;
  lastCity: string | null;
  lastIsp: string | null;
  lastSeenAt: Date;
}) {
  await db.update(users)
    .set({
      ...geoData,
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(eq(users.id, userId));
}

export async function getAllUsers() {
  const rows = await db.select().from(users).orderBy(desc(users.createdAt));
  return rows.map((u) => stripUserSecrets(u));
}

export async function getUsers(): Promise<User[]> {
  const rows = await db.select().from(users).orderBy(desc(users.createdAt));
  return rows.map((u) => stripUserSecrets(u)) as User[];
}

export async function getGroups() {
  return await db.select().from(groups).orderBy(desc(groups.createdAt));
}

export async function getGroup(id: string) {
  const [group] = await db.select().from(groups).where(eq(groups.id, id));
  return group;
}

export async function createGroup(groupData: InsertGroup) {
  const [group] = await db.insert(groups).values(groupData).returning();
  return group;
}

export async function updateGroup(id: string, groupData: Partial<InsertGroup>) {
  const [updated] = await db.update(groups)
    .set({ ...groupData, updatedAt: new Date() })
    .where(eq(groups.id, id))
    .returning();
  return updated;
}

export async function deleteGroup(id: string) {
  const result = await db.delete(groups).where(eq(groups.id, id)).returning();
  return result.length > 0;
}

export async function getGroupMembers(groupId: string) {
  return await db.select().from(users).where(eq(users.groupId, groupId)).orderBy(desc(users.createdAt));
}

export async function assignUserToGroup(userId: string, groupId: string | null) {
  const [updated] = await db.update(users)
    .set({ groupId, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(users.id, userId))
    .returning();
  return updated;
}

export async function updateUserRole(id: string, role: string): Promise<User | undefined> {
  const [updatedUser] = await db.update(users)
    .set({
      role,
      ...(role === "partner" || role === "agent" ? {} : { organizationId: sql`NULL` }),
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(eq(users.id, id))
    .returning();
  // See updateUser: neon-http may return an empty .returning() set on a
  // successful UPDATE, so re-read the persisted row by id. Returns undefined
  // only for a genuinely non-existent id.
  return updatedUser ? stripUserSecrets(updatedUser) : await getUser(id);
}

export async function getUserApiCallLogsPage(userId: string, opts: { limit: number; offset: number; hours: number | null }) {
  const cutoff = opts.hours ? new Date(Date.now() - opts.hours * 3600_000).toISOString() : null;
  const where = cutoff
    ? sql`user_id = ${userId} AND created_at >= ${cutoff}::timestamptz`
    : sql`user_id = ${userId}`;
  const totalRes: any = await db.execute(sql`SELECT COUNT(*)::int AS total FROM api_call_logs WHERE ${where}`);
  // Timestamps are cast to text: neon-http misreads raw timestamp values.
  const rowsRes: any = await db.execute(sql`SELECT id, method, path AS endpoint, status_code AS "statusCode", duration,
      created_at::text AS "createdAt", ip_address AS "ipAddress", error_type AS "errorType", error_message AS "errorMessage"
    FROM api_call_logs WHERE ${where} ORDER BY created_at DESC LIMIT ${opts.limit} OFFSET ${opts.offset}`);
  const totalRows = totalRes.rows ?? totalRes;
  const rows = rowsRes.rows ?? rowsRes;
  return { logs: rows, total: Number(totalRows?.[0]?.total ?? 0), limit: opts.limit, offset: opts.offset };
}

export async function getUserApiCallLogs(userId: string) {
  return await db
    .select()
    .from(apiCallLogs)
    .where(eq(apiCallLogs.userId, userId))
    .orderBy(desc(apiCallLogs.createdAt));
}

// User Logs functions
export async function getUserLogs(userId: string) {
  const logs = await db
    .select()
    .from(userLogs)
    .where(eq(userLogs.userId, userId))
    .orderBy(desc(userLogs.timestamp));

  return logs;
}

export async function createUserLog(logData: any) {
  const [newLog] = await db.insert(userLogs).values(logData).returning();
  return newLog;
}

export async function getRecentPlans(minutes: number = 60) {
  const cutoffTime = new Date(Date.now() - minutes * 60 * 1000);

  return await db
    .select({
      id: plans.id,
      name: plans.name,
      description: plans.description,
      status: plans.status,
      generalDataAmount: sql<number>`
        CASE 
          WHEN ${plans.generalDataUnit} = 'KB' THEN COALESCE(${plans.generalDataAmount}, 0) / 1048576
          WHEN ${plans.generalDataUnit} = 'MB' THEN COALESCE(${plans.generalDataAmount}, 0) / 1024
          WHEN ${plans.generalDataUnit} = 'TB' THEN COALESCE(${plans.generalDataAmount}, 0) * 1024
          ELSE COALESCE(${plans.generalDataAmount}, 0)
        END +
        COALESCE(
          (
            SELECT SUM(
              CASE 
                WHEN block->>'unit' = 'KB' THEN CAST(block->>'amount' AS NUMERIC) / 1048576
                WHEN block->>'unit' = 'MB' THEN CAST(block->>'amount' AS NUMERIC) / 1024
                WHEN block->>'unit' = 'GB' THEN CAST(block->>'amount' AS NUMERIC)
                ELSE 0
              END
            )
            FROM jsonb_array_elements(COALESCE(${plans.dataBlocks}, '[]'::jsonb)) AS block
          ), 0
        )
      `,
      voiceMinutes: plans.voiceMinutes,
      smsCount: plans.smsCount,
      roamingCountries: plans.roamingCountries,
      price: plans.price,
      currency: plans.currency,
      createdAt: plans.createdAt,
      userId: plans.userId,
      userName: users.name,
      userEmail: users.email,
      profileImage: users.profileImage,
    })
    .from(plans)
    .leftJoin(users, eq(plans.userId, users.id))
    .where(sql`${plans.createdAt} >= ${cutoffTime} AND ${plans.status} IN ('active', 'deployed')`)
    .orderBy(plans.createdAt);
}

export async function getUserStats(minutes: number = 60) {
  const cutoffTime = new Date(Date.now() - minutes * 60 * 1000);

  return await db
    .select({
      userId: users.id,
      userName: users.name,
      userEmail: users.email,
      profileImage: users.profileImage,
      planCount: sql<number>`COUNT(${plans.id})`,
      totalDataGB: sql<number>`
        COALESCE(SUM(
          COALESCE(${plans.generalDataAmount}, 0) +
          COALESCE(
            (
              SELECT SUM(
                CASE 
                  WHEN block->>'unit' = 'KB' THEN CAST(block->>'amount' AS NUMERIC) / 1048576
                  WHEN block->>'unit' = 'MB' THEN CAST(block->>'amount' AS NUMERIC) / 1024
                  WHEN block->>'unit' = 'GB' THEN CAST(block->>'amount' AS NUMERIC)
                  ELSE 0
                END
              )
              FROM jsonb_array_elements(COALESCE(${plans.dataBlocks}, '[]'::jsonb)) AS block
            ), 0
          )
        ), 0)
      `,
    })
    .from(users)
    .leftJoin(plans, and(
      eq(plans.userId, users.id), 
      sql`${plans.createdAt} >= ${cutoffTime}`,
      sql`${plans.status} IN ('active', 'deployed')`
    ))
    .groupBy(users.id, users.name, users.email, users.profileImage)
    .having(sql`COUNT(${plans.id}) > 0`)
    .orderBy(desc(sql`COUNT(${plans.id})`));
}

// Matrixx Service Config functions
export async function getMatrixxConfigs() {
  return await db.select().from(matrixxServiceConfigs).orderBy(desc(matrixxServiceConfigs.createdAt));
}

export async function getMatrixxConfigsByTemplate(templateId: number) {
  return await db.select().from(matrixxServiceConfigs).where(eq(matrixxServiceConfigs.templateId, templateId)).orderBy(desc(matrixxServiceConfigs.createdAt));
}

export async function getMatrixxConfig(id: string) {
  const [config] = await db.select().from(matrixxServiceConfigs).where(eq(matrixxServiceConfigs.id, id));
  return config;
}

export async function createMatrixxConfig(configData: InsertMatrixxServiceConfig) {
  return transactionDb.transaction(async (tx) => {
    const [config] = await tx.insert(matrixxServiceConfigs).values(configData).returning();
    if (config) {
      await (await import("./canonical-catalog")).recordCanonicalMatrixxRevision(
        config.id,
        { database: tx },
      );
    }
    return config;
  });
}

export async function updateMatrixxConfig(id: string, configData: Partial<InsertMatrixxServiceConfig>) {
  return transactionDb.transaction(async (tx) => {
    const [updatedConfig] = await tx.update(matrixxServiceConfigs)
      .set({ ...configData, updatedAt: new Date() })
      .where(eq(matrixxServiceConfigs.id, id))
      .returning();
    if (updatedConfig) {
      await (await import("./canonical-catalog")).recordCanonicalMatrixxRevision(
        id,
        { database: tx },
      );
    }
    return updatedConfig;
  });
}

export async function updateMatrixxConfigStatus(id: string, status: string, deployedBy?: string) {
  const updateData: any = { status, updatedAt: new Date() };
  if (status === 'deployed') {
    updateData.deployedAt = new Date();
    if (deployedBy) {
      updateData.deployedBy = deployedBy;
    }
  }
  return transactionDb.transaction(async (tx) => {
    const [updatedConfig] = await tx.update(matrixxServiceConfigs)
      .set(updateData)
      .where(eq(matrixxServiceConfigs.id, id))
      .returning();
    if (updatedConfig) {
      await (await import("./canonical-catalog")).recordCanonicalMatrixxRevision(
        id,
        { database: tx },
      );
    }
    return updatedConfig;
  });
}

export async function deleteMatrixxConfig(id: string) {
  const remaining = await transactionDb.transaction(async (tx) => {
    const [config] = await tx.select().from(matrixxServiceConfigs)
      .where(eq(matrixxServiceConfigs.id, id)).limit(1);
    if (!config) return [];
    await tx.delete(matrixxServiceConfigs).where(eq(matrixxServiceConfigs.id, id));
    return (await import("./canonical-catalog")).retireCanonicalMatrixxConfig(
      id,
      config.templateId,
      { database: tx },
    );
  });
  if (remaining.length === 1) {
    await (await import("./canonical-catalog")).recordCanonicalMatrixxRevision(
      remaining[0].id,
    );
  }
}

// Demo User functions
export async function getDemoUsers() {
  return await db.select().from(demoUsers).orderBy(desc(demoUsers.createdAt));
}

export async function getDemoUsersByTemplate(templateId: number) {
  return await db.select().from(demoUsers).where(eq(demoUsers.templateId, templateId)).orderBy(desc(demoUsers.createdAt));
}

export async function getDemoUser(id: string) {
  const [demoUser] = await db.select().from(demoUsers).where(eq(demoUsers.id, id));
  return demoUser;
}

export async function createDemoUser(demoUserData: InsertDemoUser) {
  const [demoUser] = await db.insert(demoUsers).values(demoUserData).returning();
  return demoUser;
}

export async function updateDemoUser(id: string, demoUserData: Partial<InsertDemoUser>) {
  const [updatedDemoUser] = await db.update(demoUsers)
    .set({ ...demoUserData, updatedAt: new Date() })
    .where(eq(demoUsers.id, id))
    .returning();
  return updatedDemoUser;
}

export async function deleteDemoUser(id: string) {
  await db.delete(demoUsers).where(eq(demoUsers.id, id));
}

// =======================================
// WNOC Functions
// =======================================

// Organization functions
export async function getOrganizations() {
  return await db.select().from(organizations).orderBy(desc(organizations.createdAt));
}

export async function getOrganization(id: string) {
  const [organization] = await db.select().from(organizations).where(eq(organizations.id, id));
  return organization;
}

export async function createOrganization(orgData: InsertOrganization) {
  const [organization] = await db.insert(organizations).values(orgData).returning();
  return organization;
}

export async function updateOrganization(id: string, orgData: Partial<InsertOrganization>) {
  const [updated] = await db.update(organizations)
    .set({ ...orgData, updatedAt: new Date() })
    .where(eq(organizations.id, id))
    .returning();
  return updated;
}

export async function deleteOrganization(id: string) {
  await db.delete(organizations).where(eq(organizations.id, id));
}

// Brand functions
export async function getBrands() {
  return await db.select().from(brands).where(await portalRolloutReady() ? sql`NOT EXISTS (SELECT 1 FROM subscriber_portal_aliases a WHERE a.brand_id=${brands.id})` : undefined).orderBy(desc(brands.createdAt));
}

export async function getBrandsByOrganization(organizationId: string) {
  return await db.select().from(brands).where(and(eq(brands.organizationId, organizationId),await portalRolloutReady() ? sql`NOT EXISTS (SELECT 1 FROM subscriber_portal_aliases a WHERE a.brand_id=${brands.id})` : undefined)).orderBy(desc(brands.createdAt));
}

export async function getBrand(id: string) {
  const [brand] = await db.select().from(brands).where(eq(brands.id, id));
  return brand;
}

export async function createBrand(brandData: InsertBrand) {
  const [brand] = await db.insert(brands).values(brandData).returning();
  if (brand) {
    try {
      const { startReportingCoverageForBrand } = await import("./brandiq-report-service");
      await startReportingCoverageForBrand(brand.id, brand.createdAt ?? new Date());
    } catch (err) {
      console.error("[reporting] brand coverage capture failed:", err);
    }
  }
  return brand;
}

export async function updateBrand(id: string, brandData: Partial<InsertBrand>) {
  const [updated] = await db.update(brands)
    .set({ ...brandData, updatedAt: new Date() })
    .where(eq(brands.id, id))
    .returning();
  return updated;
}

export async function deleteBrand(id: string) {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    // Coverage markers are control-plane metadata rather than lifecycle facts.
    // Removing them lets an otherwise unused brand retain its existing deletion
    // lifecycle while real append-only facts continue to block deletion.
    await client.query(
      `DELETE FROM reporting_facts WHERE brand_id = $1 AND event_type = 'coverage_started'`,
      [id],
    );
    await client.query(`DELETE FROM brands WHERE id = $1`, [id]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Wholesale Contract functions
export async function getWholesaleContracts() {
  return await db.select().from(wholesaleContracts).orderBy(desc(wholesaleContracts.createdAt));
}

export async function getWholesaleContractsByBrand(brandId: string) {
  return await db.select().from(wholesaleContracts).where(eq(wholesaleContracts.brandId, brandId)).orderBy(desc(wholesaleContracts.createdAt));
}

export async function getWholesaleContract(id: string) {
  const [contract] = await db.select().from(wholesaleContracts).where(eq(wholesaleContracts.id, id));
  return contract;
}

export async function createWholesaleContract(data: InsertWholesaleContract) {
  const [contract] = await db.insert(wholesaleContracts).values(data).returning();
  return contract;
}

export async function updateWholesaleContract(id: string, data: Partial<InsertWholesaleContract>) {
  const [updated] = await db.update(wholesaleContracts)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(wholesaleContracts.id, id))
    .returning();
  return updated;
}

export async function deleteWholesaleContract(id: string) {
  await db.delete(wholesaleContracts).where(eq(wholesaleContracts.id, id));
}

// Set/clear an uploaded contract document. Pass null URL to clear.
export async function setWholesaleContractDocument(
  id: string,
  doc: { documentUrl: string; documentFilename: string } | null,
) {
  const [updated] = await db
    .update(wholesaleContracts)
    .set({
      documentUrl: doc?.documentUrl ?? null,
      documentFilename: doc?.documentFilename ?? null,
      documentUploadedAt: doc ? new Date() : null,
      updatedAt: new Date(),
    })
    .where(eq(wholesaleContracts.id, id))
    .returning();
  return updated;
}

// ============================================================================
// Brand Payment Methods
// ============================================================================
export async function getBrandPaymentMethods() {
  return await db
    .select()
    .from(brandPaymentMethods)
    .orderBy(desc(brandPaymentMethods.isDefault), desc(brandPaymentMethods.createdAt));
}

export async function getBrandPaymentMethodsByBrand(brandId: string) {
  return await db
    .select()
    .from(brandPaymentMethods)
    .where(eq(brandPaymentMethods.brandId, brandId))
    .orderBy(desc(brandPaymentMethods.isDefault), desc(brandPaymentMethods.createdAt));
}

export async function getBrandPaymentMethod(id: string) {
  const [pm] = await db.select().from(brandPaymentMethods).where(eq(brandPaymentMethods.id, id));
  return pm;
}

export async function createBrandPaymentMethod(data: InsertBrandPaymentMethod) {
  // Demote siblings + insert in a single transaction so we never end up with
  // zero or two "default" rows for the same brand if either statement fails.
  return await db.transaction(async (tx) => {
    if (data.isDefault) {
      await tx
        .update(brandPaymentMethods)
        .set({ isDefault: false, updatedAt: new Date() })
        .where(eq(brandPaymentMethods.brandId, data.brandId));
    }
    const [pm] = await tx.insert(brandPaymentMethods).values(data).returning();
    return pm;
  });
}

export async function updateBrandPaymentMethod(
  id: string,
  data: Partial<InsertBrandPaymentMethod>,
) {
  return await db.transaction(async (tx) => {
    if (data.isDefault) {
      const [existing] = await tx
        .select()
        .from(brandPaymentMethods)
        .where(eq(brandPaymentMethods.id, id));
      if (existing) {
        await tx
          .update(brandPaymentMethods)
          .set({ isDefault: false, updatedAt: new Date() })
          .where(eq(brandPaymentMethods.brandId, existing.brandId));
      }
    }
    const [updated] = await tx
      .update(brandPaymentMethods)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(brandPaymentMethods.id, id))
      .returning();
    return updated;
  });
}

export async function deleteBrandPaymentMethod(id: string) {
  await db.delete(brandPaymentMethods).where(eq(brandPaymentMethods.id, id));
}

// ============================================================================
// Service Profile functions (Task #131)
// ============================================================================
export async function getServiceProfiles() {
  return await db.select().from(serviceProfiles).orderBy(desc(serviceProfiles.createdAt));
}

export async function getActiveServiceProfiles() {
  return await db.select().from(serviceProfiles)
    .where(eq(serviceProfiles.isActive, true))
    .orderBy(serviceProfiles.country, serviceProfiles.name);
}

export async function getServiceProfile(id: string) {
  const [profile] = await db.select().from(serviceProfiles).where(eq(serviceProfiles.id, id));
  return profile;
}

export async function getServiceProfileByCode(code: string) {
  const [profile] = await db.select().from(serviceProfiles).where(eq(serviceProfiles.code, code));
  return profile;
}

export async function createServiceProfile(data: InsertServiceProfile) {
  const [profile] = await db.insert(serviceProfiles).values(data).returning();
  return profile;
}

export async function updateServiceProfile(id: string, data: Partial<InsertServiceProfile>) {
  const [updated] = await db.update(serviceProfiles)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(serviceProfiles.id, id))
    .returning();
  return updated;
}

export async function deleteServiceProfile(id: string) {
  await db.delete(serviceProfiles).where(eq(serviceProfiles.id, id));
}

// Brand <-> Service Profile (allowed profiles for the brand)
export async function getBrandServiceProfileIds(brandId: string): Promise<string[]> {
  const rows = await db.select().from(brandServiceProfiles).where(eq(brandServiceProfiles.brandId, brandId));
  return rows.map(r => r.serviceProfileId);
}

export async function setBrandServiceProfiles(brandId: string, serviceProfileIds: string[]) {
  await db.delete(brandServiceProfiles).where(eq(brandServiceProfiles.brandId, brandId));
  if (serviceProfileIds.length === 0) return [];
  const rows = serviceProfileIds.map(id => ({ brandId, serviceProfileId: id }));
  return await db.insert(brandServiceProfiles).values(rows).returning();
}

// Contract <-> Service Profile (profiles permitted by the contract)
export async function getContractServiceProfileIds(contractId: string): Promise<string[]> {
  const rows = await db.select().from(contractServiceProfiles).where(eq(contractServiceProfiles.contractId, contractId));
  return rows.map(r => r.serviceProfileId);
}

export async function setContractServiceProfiles(contractId: string, serviceProfileIds: string[]) {
  await db.delete(contractServiceProfiles).where(eq(contractServiceProfiles.contractId, contractId));
  if (serviceProfileIds.length === 0) return [];
  const rows = serviceProfileIds.map(id => ({ contractId, serviceProfileId: id }));
  return await db.insert(contractServiceProfiles).values(rows).returning();
}

// Returns the union of service profile IDs allowed by all of a brand's contracts.
// Used as the upper-bound constraint when an Owner picks brand-allowed profiles.
export async function getProfileIdsAllowedByBrandContracts(brandId: string): Promise<string[]> {
  const contracts = await db.select({ id: wholesaleContracts.id })
    .from(wholesaleContracts)
    .where(eq(wholesaleContracts.brandId, brandId));
  if (contracts.length === 0) return [];
  const rows = await db.select({ profileId: contractServiceProfiles.serviceProfileId })
    .from(contractServiceProfiles)
    .where(inArray(contractServiceProfiles.contractId, contracts.map(c => c.id)));
  return Array.from(new Set(rows.map(r => r.profileId)));
}

// Lightweight helper to compare service profiles between two plans for Dot
// reprovision skip logic.
export async function getPlanServiceProfileId(
  planId: string,
  options: { database?: any } = {},
): Promise<string | null> {
  const database = options.database ?? db;
  const [plan] = await database.select({ profile: plans.serviceProfileId }).from(plans).where(eq(plans.id, planId));
  return plan?.profile ?? null;
}

// Returns true iff both plans exist, both have a non-null Service Profile, and
// the two Service Profile IDs match. Used by callers (subscription change /
// upgrade flows) to decide whether Dot reprovisioning can be skipped.
export async function arePlansSameServiceProfile(
  planAId: string | null | undefined,
  planBId: string | null | undefined,
  options: { database?: any } = {},
): Promise<boolean> {
  if (!planAId || !planBId) return false;
  if (planAId === planBId) {
    const sole = await getPlanServiceProfileId(planAId, options);
    return sole !== null;
  }
  const [a, b] = await Promise.all([
    getPlanServiceProfileId(planAId, options),
    getPlanServiceProfileId(planBId, options),
  ]);
  return a !== null && a === b;
}

// API Call Log functions
export async function createApiCallLog(logData: any) {
  // The @neondatabase/serverless HTTP driver serializes JS `null` parameters
  // as the empty string `''` on the wire. Postgres accepts that for plain
  // text columns, but rejects it for numeric columns ("invalid input syntax
  // for type numeric") and for FK columns ('' is not a valid FK target). To
  // keep this nullable-only insert clean, drop any null/undefined keys so
  // Drizzle leaves them out of the INSERT entirely and the columns simply
  // default to NULL.
  const sanitized: Record<string, any> = {};
  const numericFields = new Set(['duration', 'latitude', 'longitude', 'statusCode']);

  for (const [field, raw] of Object.entries(logData ?? {})) {
    if (raw === null || raw === undefined) continue;

    if (numericFields.has(field)) {
      // Coerce numeric fields and drop anything that isn't a real number.
      if (raw === "") continue;
      if (typeof raw === 'number') {
        if (!Number.isFinite(raw)) continue;
        sanitized[field] = raw;
        continue;
      }
      if (typeof raw === 'string') {
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) continue;
        sanitized[field] = raw;
        continue;
      }
      continue;
    }

    sanitized[field] = raw;
  }

  try {
    const [log] = await db.insert(apiCallLogs).values(sanitized as Partial<InsertApiCallLog> as InsertApiCallLog).returning();
    return log;
  } catch (error) {
    // If an FK or other constraint fails, we still want to proceed without
    // crashing the main request.
    console.error("Failed to log API call in storage:", error);
    return null;
  }
}

export async function getApiCallLogs(hours: number = 24, limit: number = 1000) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  return await db.select()
    .from(apiCallLogs)
    .where(gte(apiCallLogs.createdAt, cutoffTime))
    .orderBy(desc(apiCallLogs.createdAt))
    .limit(limit);
}

// Get API health metrics (success/failure rates, response times, etc.)
export async function getApiHealthMetrics(hours: number = 1) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const metrics = await db
    .select({
      totalCalls: count(),
      successCalls: API_SUCCESS_COUNT_SQL,
      errorCalls: API_ERROR_COUNT_SQL,
      avgDuration: sql<number>`AVG(${apiCallLogs.duration})`,
      maxDuration: sql<number>`MAX(${apiCallLogs.duration})`,
      minDuration: sql<number>`MIN(${apiCallLogs.duration})`,
    })
    .from(apiCallLogs)
    .where(gte(apiCallLogs.createdAt, cutoffTime));

  return metrics[0];
}

// Get top errors
export async function getTopErrors(hours: number = 24, limit: number = 10) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const topErrors = await db
    .select({
      errorType: apiCallLogs.errorType,
      errorMessage: apiCallLogs.errorMessage,
      count: sql<number>`COUNT(*)`,
      statusCode: apiCallLogs.statusCode,
    })
    .from(apiCallLogs)
    .where(and(
      gte(apiCallLogs.createdAt, cutoffTime),
      API_REAL_ERROR_SQL,
      isNotNull(apiCallLogs.errorType)
    ))
    .groupBy(apiCallLogs.errorType, apiCallLogs.errorMessage, apiCallLogs.statusCode)
    .orderBy(desc(sql`COUNT(*)`))
    .limit(limit);

  return topErrors;
}

// Get API calls by location (for geo map)
export async function getApiCallsByLocation(hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  try {
    const locations = await db
      .select({
        country: apiCallLogs.country,
        countryCode: apiCallLogs.countryCode,
        city: apiCallLogs.city,
        latitude: apiCallLogs.latitude,
        longitude: apiCallLogs.longitude,
        totalCalls: sql<number>`COUNT(*)`,
        successCalls: API_SUCCESS_COUNT_SQL,
        errorCalls: API_ERROR_COUNT_SQL,
      })
      .from(apiCallLogs)
      .where(and(
        gte(apiCallLogs.createdAt, cutoffTime),
        isNotNull(apiCallLogs.country)
      ))
      .groupBy(
        apiCallLogs.country,
        apiCallLogs.countryCode,
        apiCallLogs.city,
        apiCallLogs.latitude,
        apiCallLogs.longitude
      )
      .orderBy(desc(sql`COUNT(*)`));

    return locations;
  } catch (error) {
    console.error("Error in getApiCallsByLocation:", error);
    return [];
  }
}

// Get API call trends (hourly breakdown)
export async function getApiCallTrends(hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const trends = await db
    .select({
      hour: sql<string>`DATE_TRUNC('hour', ${apiCallLogs.createdAt})`,
      totalCalls: count(),
      successCalls: API_SUCCESS_COUNT_SQL,
      errorCalls: API_ERROR_COUNT_SQL,
      avgDuration: sql<number>`AVG(${apiCallLogs.duration})`,
    })
    .from(apiCallLogs)
    .where(gte(apiCallLogs.createdAt, cutoffTime))
    .groupBy(sql`DATE_TRUNC('hour', ${apiCallLogs.createdAt})`)
    .orderBy(sql`DATE_TRUNC('hour', ${apiCallLogs.createdAt})`);

  return trends;
}

// Get API insights by organization/brand/user
export async function getApiCallInsights(hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  // By User
  const userInsights = await db
    .select({
      userId: apiCallLogs.userId,
      userName: users.name,
      userEmail: users.email,
      totalCalls: count(),
      successCalls: API_SUCCESS_COUNT_SQL,
      errorCalls: API_ERROR_COUNT_SQL,
      avgDuration: sql<number>`AVG(${apiCallLogs.duration})`,
    })
    .from(apiCallLogs)
    .leftJoin(users, eq(apiCallLogs.userId, users.id))
    .where(and(
      gte(apiCallLogs.createdAt, cutoffTime),
      isNotNull(apiCallLogs.userId)
    ))
    .groupBy(apiCallLogs.userId, users.name, users.email)
    .orderBy(desc(count()));

  // By Organization
  const orgInsights = await db
    .select({
      organizationId: apiCallLogs.organizationId,
      organizationName: organizations.name,
      totalCalls: count(),
      successCalls: API_SUCCESS_COUNT_SQL,
      errorCalls: API_ERROR_COUNT_SQL,
    })
    .from(apiCallLogs)
    .leftJoin(organizations, eq(apiCallLogs.organizationId, organizations.id))
    .where(and(
      gte(apiCallLogs.createdAt, cutoffTime),
      isNotNull(apiCallLogs.organizationId)
    ))
    .groupBy(apiCallLogs.organizationId, organizations.name)
    .orderBy(desc(count()));

  // By Brand
  const brandInsights = await db
    .select({
      brandId: apiCallLogs.brandId,
      brandName: brands.name,
      totalCalls: count(),
      successCalls: API_SUCCESS_COUNT_SQL,
      errorCalls: API_ERROR_COUNT_SQL,
    })
    .from(apiCallLogs)
    .leftJoin(brands, eq(apiCallLogs.brandId, brands.id))
    .where(and(
      gte(apiCallLogs.createdAt, cutoffTime),
      isNotNull(apiCallLogs.brandId)
    ))
    .groupBy(apiCallLogs.brandId, brands.name)
    .orderBy(desc(count()));

  // Overall totals across every logged call (signed-in or not), so the
  // dashboard's headline KPIs match the per-user table.
  const [totalsRow] = await db
    .select({
      totalCalls: count(),
      successCalls: API_SUCCESS_COUNT_SQL,
      errorCalls: API_ERROR_COUNT_SQL,
      handledCalls: API_HANDLED_COUNT_SQL,
      avgDuration: sql<number>`COALESCE(AVG(${apiCallLogs.duration}), 0)`,
      activeUsers: sql<number>`COUNT(DISTINCT ${apiCallLogs.userId})`,
    })
    .from(apiCallLogs)
    .where(gte(apiCallLogs.createdAt, cutoffTime));
  const totalCalls = Number(totalsRow?.totalCalls ?? 0);
  const errorCalls = Number(totalsRow?.errorCalls ?? 0);
  const totals = {
    totalCalls,
    successCalls: Number(totalsRow?.successCalls ?? 0),
    errorCalls,
    handledCalls: Number(totalsRow?.handledCalls ?? 0),
    avgDuration: Math.round(Number(totalsRow?.avgDuration ?? 0)),
    activeUsers: Number(totalsRow?.activeUsers ?? 0),
    successRate: totalCalls > 0 ? Math.round(((totalCalls - errorCalls) / totalCalls) * 1000) / 10 : null,
  };

  return {
    totals,
    byUser: userInsights,
    byOrganization: orgInsights,
    byBrand: brandInsights,
  };
}

// User Activity Log functions
export async function createUserActivityLog(logData: InsertUserActivityLog) {
  // neon-http serializes an explicitly bound JS null for jsonb as an empty
  // string, which Postgres rejects as invalid JSON. Activity callers commonly
  // use null to mean "no metadata", so omit only that nullable field and let
  // Postgres store SQL NULL. Non-null metadata is preserved unchanged.
  const values: Record<string, unknown> = { ...logData };
  if (values.metadata == null) delete values.metadata;
  const [log] = await db.insert(userActivityLogs).values(values as InsertUserActivityLog).returning();
  return log;
}

export async function getUserActivityLogs(hours: number = 24, limit: number = 1000) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  return await db
    .select({
      id: userActivityLogs.id,
      userId: userActivityLogs.userId,
      userName: users.name,
      userEmail: users.email,
      action: userActivityLogs.action,
      actionCategory: userActivityLogs.actionCategory,
      description: userActivityLogs.description,
      entityType: userActivityLogs.entityType,
      entityId: userActivityLogs.entityId,
      metadata: userActivityLogs.metadata,
      ipAddress: userActivityLogs.ipAddress,
      country: userActivityLogs.country,
      city: userActivityLogs.city,
      isp: userActivityLogs.isp,
      connectionType: userActivityLogs.connectionType,
      createdAt: userActivityLogs.createdAt,
    })
    .from(userActivityLogs)
    .leftJoin(users, eq(userActivityLogs.userId, users.id))
    .where(gte(userActivityLogs.createdAt, cutoffTime))
    .orderBy(desc(userActivityLogs.createdAt))
    .limit(limit);
}

export async function getUserActivityByCategory(hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  return await db
    .select({
      actionCategory: userActivityLogs.actionCategory,
      count: count(),
    })
    .from(userActivityLogs)
    .where(gte(userActivityLogs.createdAt, cutoffTime))
    .groupBy(userActivityLogs.actionCategory)
    .orderBy(desc(count()));
}

// =======================================
// Real-Time Activity Dashboard helpers
// =======================================

const ACTIVITY_DASHBOARD_ACTIONS = ["create_plan", "create_template"] as const;
// Actions surfaced in the activity feed list. Broader than the KPI/leaderboard
// set above so non-create plan actions (e.g. FCC label downloads) appear in the
// feed without inflating the "Plans Created" / "Templates Created" stats.
const ACTIVITY_FEED_ACTIONS = ["create_plan", "create_template", "download_fcc_label"] as const;
const ACTIVITY_FEED_PLAN_ACTIONS = ["create_plan", "download_fcc_label"] as const;

function buildActivityWindow(window: string): { start: Date; previousStart: Date; durationMs: number } {
  const now = Date.now();
  let durationMs: number;
  switch (window) {
    case "today":
      durationMs = 24 * 60 * 60 * 1000;
      break;
    case "7d":
      durationMs = 7 * 24 * 60 * 60 * 1000;
      break;
    case "30d":
      durationMs = 30 * 24 * 60 * 60 * 1000;
      break;
    case "all":
    default:
      durationMs = 0;
      break;
  }
  const start = durationMs > 0 ? new Date(now - durationMs) : new Date(0);
  const previousStart = durationMs > 0 ? new Date(now - 2 * durationMs) : new Date(0);
  return { start, previousStart, durationMs };
}

export interface ActivityFeedFilters {
  type?: "plan" | "template" | "both";
  userId?: string;
  limit?: number;
  cursor?: string; // ISO timestamp; return rows strictly older than this
}

export interface ActivityFeedItem {
  id: string;
  userId: string;
  userName: string | null;
  userEmail: string | null;
  profileImage: string | null;
  action: string;
  actionCategory: string;
  description: string | null;
  entityType: string | null;
  entityId: string | null;
  metadata: unknown;
  createdAt: Date | null;
  type: "plan" | "template";
  title: string | null;
}

export interface ActivityFeedPage {
  items: ActivityFeedItem[];
  nextCursor: string | null;
  limit: number;
}

export async function getActivityFeed(filters: ActivityFeedFilters = {}): Promise<ActivityFeedPage> {
  const { type = "both", userId, cursor } = filters;
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const actions: string[] =
    type === "plan" ? [...ACTIVITY_FEED_PLAN_ACTIONS] : type === "template" ? ["create_template"] : [...ACTIVITY_FEED_ACTIONS];

  const conditions: SQL[] = [inArray(userActivityLogs.action, actions)];
  if (userId) conditions.push(eq(userActivityLogs.userId, userId));
  if (cursor) {
    const cursorDate = new Date(cursor);
    if (!isNaN(cursorDate.getTime())) {
      conditions.push(lt(userActivityLogs.createdAt, cursorDate));
    }
  }

  const rows = await db
    .select({
      id: userActivityLogs.id,
      userId: userActivityLogs.userId,
      userName: users.name,
      userEmail: users.email,
      profileImage: users.profileImage,
      action: userActivityLogs.action,
      actionCategory: userActivityLogs.actionCategory,
      description: userActivityLogs.description,
      entityType: userActivityLogs.entityType,
      entityId: userActivityLogs.entityId,
      metadata: userActivityLogs.metadata,
      createdAt: userActivityLogs.createdAt,
    })
    .from(userActivityLogs)
    .leftJoin(users, eq(userActivityLogs.userId, users.id))
    .where(and(...conditions))
    .orderBy(desc(userActivityLogs.createdAt))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items: ActivityFeedItem[] = pageRows.map((row) => {
    const itemType: "plan" | "template" = row.action === "create_template" ? "template" : "plan";
    let title: string | null = null;
    const desc = row.description || "";
    const match = desc.match(/^(?:Created|Updated|Deleted) (?:plan|template) "(.+)"$/)
      || desc.match(/label for plan "(.+)"$/);
    if (match) title = match[1];
    return { ...row, type: itemType, title };
  });

  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last?.createdAt ? new Date(last.createdAt).toISOString() : null;

  return { items, nextCursor, limit };
}

export async function getActivityLeaderboard(window: string = "7d", limit: number = 10) {
  const { start } = buildActivityWindow(window);

  const rows = await db
    .select({
      userId: userActivityLogs.userId,
      userName: users.name,
      userEmail: users.email,
      profileImage: users.profileImage,
      planCount: sql<number>`COUNT(*) FILTER (WHERE ${userActivityLogs.action} = 'create_plan')::int`,
      templateCount: sql<number>`COUNT(*) FILTER (WHERE ${userActivityLogs.action} = 'create_template')::int`,
      totalCount: sql<number>`COUNT(*)::int`,
    })
    .from(userActivityLogs)
    .leftJoin(users, eq(userActivityLogs.userId, users.id))
    .where(
      and(
        inArray(userActivityLogs.action, [...ACTIVITY_DASHBOARD_ACTIONS]),
        gte(userActivityLogs.createdAt, start),
      ),
    )
    .groupBy(userActivityLogs.userId, users.name, users.email, users.profileImage)
    .orderBy(desc(sql`COUNT(*)`))
    .limit(Math.min(Math.max(limit, 1), 100));

  return rows;
}

export async function getActivityStats(window: string = "7d") {
  const { start, previousStart, durationMs } = buildActivityWindow(window);

  const currentRows = await db
    .select({
      action: userActivityLogs.action,
      count: sql<number>`COUNT(*)::int`,
      uniqueUsers: sql<number>`COUNT(DISTINCT ${userActivityLogs.userId})::int`,
    })
    .from(userActivityLogs)
    .where(
      and(
        inArray(userActivityLogs.action, [...ACTIVITY_DASHBOARD_ACTIONS]),
        gte(userActivityLogs.createdAt, start),
      ),
    )
    .groupBy(userActivityLogs.action);

  const [{ uniqueCreators } = { uniqueCreators: 0 }] = await db
    .select({
      uniqueCreators: sql<number>`COUNT(DISTINCT ${userActivityLogs.userId})::int`,
    })
    .from(userActivityLogs)
    .where(
      and(
        inArray(userActivityLogs.action, [...ACTIVITY_DASHBOARD_ACTIONS]),
        gte(userActivityLogs.createdAt, start),
      ),
    );

  const planCount = Number(currentRows.find((r) => r.action === "create_plan")?.count || 0);
  const templateCount = Number(currentRows.find((r) => r.action === "create_template")?.count || 0);

  let priorPlanCount = 0;
  let priorTemplateCount = 0;
  if (durationMs > 0) {
    const priorRows = await db
      .select({
        action: userActivityLogs.action,
        count: sql<number>`COUNT(*)::int`,
      })
      .from(userActivityLogs)
      .where(
        and(
          inArray(userActivityLogs.action, [...ACTIVITY_DASHBOARD_ACTIONS]),
          gte(userActivityLogs.createdAt, previousStart),
          lt(userActivityLogs.createdAt, start),
        ),
      )
      .groupBy(userActivityLogs.action);
    priorPlanCount = Number(priorRows.find((r) => r.action === "create_plan")?.count || 0);
    priorTemplateCount = Number(priorRows.find((r) => r.action === "create_template")?.count || 0);
  }

  const trend = (current: number, prior: number) => {
    if (prior === 0) return current > 0 ? 100 : 0;
    return Math.round(((current - prior) / prior) * 100);
  };

  return {
    window,
    planCount,
    templateCount,
    totalCount: planCount + templateCount,
    uniqueCreators: Number(uniqueCreators || 0),
    planTrendPct: trend(planCount, priorPlanCount),
    templateTrendPct: trend(templateCount, priorTemplateCount),
    totalTrendPct: trend(planCount + templateCount, priorPlanCount + priorTemplateCount),
    priorPlanCount,
    priorTemplateCount,
  };
}

export async function getActivityCreators() {
  const rows = await db
    .selectDistinct({
      userId: userActivityLogs.userId,
      userName: users.name,
      userEmail: users.email,
    })
    .from(userActivityLogs)
    .leftJoin(users, eq(userActivityLogs.userId, users.id))
    .where(inArray(userActivityLogs.action, [...ACTIVITY_DASHBOARD_ACTIONS]))
    .orderBy(users.name);
  return rows;
}

// =======================================
// Business KPIs (Task #211 — Activity Dashboard)
// =======================================
// Translates a UI period token ("1h" / "24h" / "7d" / "30d") into the
// current window and an equally-sized previous window for delta math.
export type BusinessKpiPeriod = "1h" | "6h" | "12h" | "24h" | "48h" | "7d" | "30d";
export function buildBusinessKpiWindow(period: BusinessKpiPeriod): {
  start: Date;
  end: Date;
  previousStart: Date;
  previousEnd: Date;
  durationMs: number;
} {
  const now = Date.now();
  const map: Record<BusinessKpiPeriod, number> = {
    "1h": 60 * 60 * 1000,
    "6h": 6 * 60 * 60 * 1000,
    "12h": 12 * 60 * 60 * 1000,
    "24h": 24 * 60 * 60 * 1000,
    "48h": 48 * 60 * 60 * 1000,
    "7d": 7 * 24 * 60 * 60 * 1000,
    "30d": 30 * 24 * 60 * 60 * 1000,
  };
  const durationMs = map[period] ?? map["24h"];
  const end = new Date(now);
  const start = new Date(now - durationMs);
  const previousEnd = start;
  const previousStart = new Date(now - 2 * durationMs);
  return { start, end, previousStart, previousEnd, durationMs };
}

export interface BusinessKpiCard {
  current: number;
  previous: number;
  delta: number;
  deltaPct: number | null; // null when previous is 0 (divide-by-zero)
}

export interface BusinessKpiSeriesBucket {
  start: string;
  end: string;
  mrr: number;
  churn: number;
  churnRate: number;
  planChanges: number;
  arpu: number;
  csat: number | null;
  nps: number | null;
}

export interface BusinessKpisResult {
  period: BusinessKpiPeriod;
  brandId: string | null;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  mrr: BusinessKpiCard & { currency: string };
  churn: BusinessKpiCard & { rate: number; previousRate: number };
  planChanges: BusinessKpiCard & { upgrades: number; downgrades: number; net: number };
  arpu: BusinessKpiCard & { activeSubscribers: number };
  csat: BusinessKpiCard & { responseCount: number; previousResponseCount: number };
  nps: BusinessKpiCard & {
    promoters: number;
    passives: number;
    detractors: number;
    responseCount: number;
    previousResponseCount: number;
  };
  // Sales KPIs group. Gross additions = new subscribers activated in the
  // window; net additions = gross additions − churn (both period-over-period).
  grossAdditions: BusinessKpiCard;
  netAdditions: BusinessKpiCard;
  series: BusinessKpiSeriesBucket[];
  demo?: boolean;
}

// Number of buckets to render in each KPI sparkline. Picked at 14 so the
// chart reads as a trend line for any of the 1h / 24h / 7d / 30d windows
// without needing per-period tuning.
export const BUSINESS_KPI_SERIES_BUCKETS = 14;

function buildKpiCard(current: number, previous: number): BusinessKpiCard {
  const delta = current - previous;
  const deltaPct = previous === 0 ? null : Math.round((delta / previous) * 1000) / 10;
  return { current, previous, delta, deltaPct };
}

// Sum of monthly recurring revenue from currently-active subscriptions, evaluated
// "as of" a given timestamp. Uses each subscription's plan price scaled by the
// plan's recurrence so booster / one-time plans don't inflate MRR.
async function computeMrrAsOf(asOf: Date, brandId: string | null): Promise<number> {
  const rows = await db
    .select({
      price: plans.price,
      recurrence: plans.recurrence,
      duration: plans.duration,
    })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(
      and(
        lte(userSubscriptions.activatedAt, asOf),
        or(
          isNull(userSubscriptions.cancelledAt),
          gt(userSubscriptions.cancelledAt, asOf),
        ),
        inArray(userSubscriptions.status, ["active", "grace_period", "suspended"]),
        brandId ? eq(plans.brandId, brandId) : sql`TRUE`,
      ),
    );

  let mrr = 0;
  for (const r of rows) {
    const price = parseFloat(r.price as unknown as string) || 0;
    if (r.recurrence !== "Subscription") continue;
    // Normalize 7Days / 30Days / CalendarMonth to a per-month figure.
    let monthly = price;
    if (r.duration === "7Days") monthly = price * (30 / 7);
    // 30Days / CalendarMonth / Custom -> treat as monthly already
    mrr += monthly;
  }
  return Math.round(mrr * 100) / 100;
}

async function countActiveSubscribersAsOf(asOf: Date, brandId: string | null): Promise<number> {
  const rows = await db
    .select({ id: userSubscriptions.id })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(
      and(
        lte(userSubscriptions.activatedAt, asOf),
        or(
          isNull(userSubscriptions.cancelledAt),
          gt(userSubscriptions.cancelledAt, asOf),
        ),
        inArray(userSubscriptions.status, ["active", "grace_period", "suspended"]),
        brandId ? eq(plans.brandId, brandId) : sql`TRUE`,
      ),
    );
  return rows.length;
}

async function countChurnedInWindow(start: Date, end: Date, brandId: string | null): Promise<number> {
  const rows = await db
    .select({ id: userSubscriptions.id })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(
      and(
        isNotNull(userSubscriptions.cancelledAt),
        gte(userSubscriptions.cancelledAt, start),
        lt(userSubscriptions.cancelledAt, end),
        brandId ? eq(plans.brandId, brandId) : sql`TRUE`,
      ),
    );
  return rows.length;
}

async function countNewSubscribersInWindow(start: Date, end: Date, brandId: string | null): Promise<number> {
  // Gross additions = subscriptions whose activation timestamp falls in the
  // window, optionally scoped to a brand.
  const rows = await db
    .select({ id: userSubscriptions.id })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(
      and(
        isNotNull(userSubscriptions.activatedAt),
        gte(userSubscriptions.activatedAt, start),
        lt(userSubscriptions.activatedAt, end),
        brandId ? eq(plans.brandId, brandId) : sql`TRUE`,
      ),
    );
  return rows.length;
}

async function countPlanChangesInWindow(
  start: Date,
  end: Date,
  brandId: string | null,
): Promise<{ upgrades: number; downgrades: number; total: number }> {
  // Pull all plan_changed events in the window and classify by comparing the
  // before/after plan price recorded in the metadata snapshot.
  const rows = await db
    .select({
      metadata: subscriptionEvents.metadata,
      planId: userSubscriptions.planId,
      brandId: plans.brandId,
    })
    .from(subscriptionEvents)
    .innerJoin(userSubscriptions, eq(subscriptionEvents.subscriptionId, userSubscriptions.id))
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(
      and(
        eq(subscriptionEvents.eventType, "plan_changed"),
        gte(subscriptionEvents.createdAt, start),
        lt(subscriptionEvents.createdAt, end),
        brandId ? eq(plans.brandId, brandId) : sql`TRUE`,
      ),
    );

  let upgrades = 0;
  let downgrades = 0;
  for (const r of rows) {
    const meta: any = r.metadata || {};
    const before = parseFloat(meta?.beforeSnapshot?.price ?? meta?.before?.price ?? "");
    const after = parseFloat(meta?.afterSnapshot?.price ?? meta?.after?.price ?? "");
    if (!isFinite(before) || !isFinite(after)) {
      // Unknown direction — count as upgrade by default to keep totals honest.
      upgrades += 1;
      continue;
    }
    if (after > before) upgrades += 1;
    else if (after < before) downgrades += 1;
  }
  return { upgrades, downgrades, total: upgrades + downgrades };
}

async function sumPaymentsInWindow(start: Date, end: Date, brandId: string | null): Promise<number> {
  // Successful payments in the window. When brandId is set we restrict to
  // payments tied to a subscription whose plan belongs to that brand.
  const baseConds = [
    eq(payments.status, "completed"),
    eq(payments.paymentMode, "live"),
    eq(payments.settlementStatus, "settled"),
    gte(payments.paidAt, start),
    lt(payments.paidAt, end),
  ];
  if (brandId) {
    const rows = await db
      .select({ amount: payments.amount })
      .from(payments)
      .innerJoin(userSubscriptions, eq(payments.subscriptionId, userSubscriptions.id))
      .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
      .where(and(...baseConds, eq(plans.brandId, brandId)));
    return rows.reduce((acc, r) => acc + (parseFloat(r.amount as unknown as string) || 0), 0);
  }
  const rows = await db
    .select({ amount: payments.amount })
    .from(payments)
    .where(and(...baseConds));
  return rows.reduce((acc, r) => acc + (parseFloat(r.amount as unknown as string) || 0), 0);
}

async function getCsatAggregate(
  start: Date,
  end: Date,
  brandId: string | null,
): Promise<{ avg100: number; count: number }> {
  let rows: { score: number | null }[];
  try {
    rows = await db
      .select({ score: csatResponses.score })
      .from(csatResponses)
      .where(
        and(
          gte(csatResponses.createdAt, start),
          lt(csatResponses.createdAt, end),
          brandId ? eq(csatResponses.brandId, brandId) : sql`TRUE`,
        ),
      );
  } catch (err: any) {
    // The csat_responses table may not exist yet in every environment.
    // Treat an absent survey table as "no responses" rather than crashing
    // the whole Business KPIs computation.
    if (err?.code === "42P01") return { avg100: 0, count: 0 };
    throw err;
  }
  if (rows.length === 0) return { avg100: 0, count: 0 };
  const sum = rows.reduce((a, r) => a + (Number(r.score) || 0), 0);
  // Convert 1..5 average to a 0..100 scale for display.
  const avg = sum / rows.length;
  const avg100 = Math.round(((avg - 1) / 4) * 1000) / 10;
  return { avg100, count: rows.length };
}

async function getNpsAggregate(
  start: Date,
  end: Date,
  brandId: string | null,
): Promise<{ score: number; promoters: number; passives: number; detractors: number; count: number }> {
  let rows: { score: number | null }[];
  try {
    rows = await db
      .select({ score: npsResponses.score })
      .from(npsResponses)
      .where(
        and(
          gte(npsResponses.createdAt, start),
          lt(npsResponses.createdAt, end),
          brandId ? eq(npsResponses.brandId, brandId) : sql`TRUE`,
        ),
      );
  } catch (err: any) {
    // The nps_responses table may not exist yet in every environment.
    // Treat an absent survey table as "no responses" rather than crashing
    // the whole Business KPIs computation.
    if (err?.code === "42P01") return { score: 0, promoters: 0, passives: 0, detractors: 0, count: 0 };
    throw err;
  }
  if (rows.length === 0) return { score: 0, promoters: 0, passives: 0, detractors: 0, count: 0 };
  let promoters = 0;
  let passives = 0;
  let detractors = 0;
  for (const r of rows) {
    const s = Number(r.score) || 0;
    if (s >= 9) promoters += 1;
    else if (s >= 7) passives += 1;
    else detractors += 1;
  }
  const score = Math.round(((promoters - detractors) / rows.length) * 1000) / 10;
  return { score, promoters, passives, detractors, count: rows.length };
}

// Build a per-bucket time series across the selected window so each KPI
// card can show a sparkline. The window is sliced into
// BUSINESS_KPI_SERIES_BUCKETS equal-width buckets; for each bucket we
// reuse the same point-in-time / windowed helpers as the summary view so
// the series is internally consistent with the headline numbers.
async function computeBusinessKpiSeries(
  start: Date,
  end: Date,
  brandId: string | null,
): Promise<BusinessKpiSeriesBucket[]> {
  const totalMs = Math.max(1, end.getTime() - start.getTime());
  const bucketMs = totalMs / BUSINESS_KPI_SERIES_BUCKETS;
  const ranges: { start: Date; end: Date }[] = [];
  for (let i = 0; i < BUSINESS_KPI_SERIES_BUCKETS; i++) {
    ranges.push({
      start: new Date(start.getTime() + i * bucketMs),
      end: new Date(start.getTime() + (i + 1) * bucketMs),
    });
  }

  const buckets = await Promise.all(
    ranges.map(async (r) => {
      const [
        mrr,
        activeAtStart,
        activeAtEnd,
        churn,
        planChanges,
        revenue,
        csat,
        nps,
      ] = await Promise.all([
        computeMrrAsOf(r.end, brandId),
        countActiveSubscribersAsOf(r.start, brandId),
        countActiveSubscribersAsOf(r.end, brandId),
        countChurnedInWindow(r.start, r.end, brandId),
        countPlanChangesInWindow(r.start, r.end, brandId),
        sumPaymentsInWindow(r.start, r.end, brandId),
        getCsatAggregate(r.start, r.end, brandId),
        getNpsAggregate(r.start, r.end, brandId),
      ]);
      const arpu = activeAtEnd > 0 ? Math.round((revenue / activeAtEnd) * 100) / 100 : 0;
      const churnRate = activeAtStart > 0
        ? Math.round((churn / activeAtStart) * 1000) / 10
        : 0;
      return {
        start: r.start.toISOString(),
        end: r.end.toISOString(),
        mrr,
        churn,
        churnRate,
        planChanges: planChanges.total,
        arpu,
        csat: csat.count > 0 ? csat.avg100 : null,
        nps: nps.count > 0 ? nps.score : null,
      };
    }),
  );
  return buckets;
}

export async function getBusinessKpis(
  period: BusinessKpiPeriod,
  brandId: string | null = null,
): Promise<BusinessKpisResult> {
  const win = buildBusinessKpiWindow(period);

  const [
    mrrCurrent,
    mrrPrevious,
    activeNow,
    activePrev,
    churnCurrent,
    churnPrevious,
    planChCurrent,
    planChPrevious,
    revCurrent,
    revPrevious,
    csatCurrent,
    csatPrevious,
    npsCurrent,
    npsPrevious,
    grossCurrent,
    grossPrevious,
  ] = await Promise.all([
    computeMrrAsOf(win.end, brandId),
    computeMrrAsOf(win.previousEnd, brandId),
    countActiveSubscribersAsOf(win.end, brandId),
    countActiveSubscribersAsOf(win.previousEnd, brandId),
    countChurnedInWindow(win.start, win.end, brandId),
    countChurnedInWindow(win.previousStart, win.previousEnd, brandId),
    countPlanChangesInWindow(win.start, win.end, brandId),
    countPlanChangesInWindow(win.previousStart, win.previousEnd, brandId),
    sumPaymentsInWindow(win.start, win.end, brandId),
    sumPaymentsInWindow(win.previousStart, win.previousEnd, brandId),
    getCsatAggregate(win.start, win.end, brandId),
    getCsatAggregate(win.previousStart, win.previousEnd, brandId),
    getNpsAggregate(win.start, win.end, brandId),
    getNpsAggregate(win.previousStart, win.previousEnd, brandId),
    countNewSubscribersInWindow(win.start, win.end, brandId),
    countNewSubscribersInWindow(win.previousStart, win.previousEnd, brandId),
  ]);

  // Net additions = gross additions − churn, computed per window.
  const netCurrent = grossCurrent - churnCurrent;
  const netPrevious = grossPrevious - churnPrevious;

  // ARPU = revenue in window / active subscribers at end of window. No
  // annualization — the period selector already controls the timescale.
  const arpuCurrent = activeNow > 0 ? Math.round((revCurrent / activeNow) * 100) / 100 : 0;
  const arpuPrevious = activePrev > 0 ? Math.round((revPrevious / activePrev) * 100) / 100 : 0;

  // Active subscribers at the start of the window are the divisor for churn
  // rate. Use the count at "previousEnd" (== window start).
  const activeAtStart = activePrev;
  const activeAtPrevStart = await countActiveSubscribersAsOf(win.previousStart, brandId);
  const churnRate = activeAtStart > 0 ? Math.round((churnCurrent / activeAtStart) * 1000) / 10 : 0;
  const previousChurnRate = activeAtPrevStart > 0
    ? Math.round((churnPrevious / activeAtPrevStart) * 1000) / 10
    : 0;

  const series = await computeBusinessKpiSeries(win.start, win.end, brandId);

  return {
    period,
    brandId,
    window: {
      start: win.start.toISOString(),
      end: win.end.toISOString(),
      previousStart: win.previousStart.toISOString(),
      previousEnd: win.previousEnd.toISOString(),
    },
    series,
    mrr: { ...buildKpiCard(mrrCurrent, mrrPrevious), currency: "USD" },
    churn: {
      ...buildKpiCard(churnCurrent, churnPrevious),
      rate: churnRate,
      previousRate: previousChurnRate,
    },
    planChanges: {
      ...buildKpiCard(planChCurrent.total, planChPrevious.total),
      upgrades: planChCurrent.upgrades,
      downgrades: planChCurrent.downgrades,
      net: planChCurrent.upgrades - planChCurrent.downgrades,
    },
    arpu: { ...buildKpiCard(arpuCurrent, arpuPrevious), activeSubscribers: activeNow },
    csat: {
      ...buildKpiCard(csatCurrent.avg100, csatPrevious.avg100),
      responseCount: csatCurrent.count,
      previousResponseCount: csatPrevious.count,
    },
    nps: {
      ...buildKpiCard(npsCurrent.score, npsPrevious.score),
      promoters: npsCurrent.promoters,
      passives: npsCurrent.passives,
      detractors: npsCurrent.detractors,
      responseCount: npsCurrent.count,
      previousResponseCount: npsPrevious.count,
    },
    grossAdditions: buildKpiCard(grossCurrent, grossPrevious),
    netAdditions: buildKpiCard(netCurrent, netPrevious),
  };
}

// Task #680: never lose feedback over a stale brand reference. If the insert
// hits the brand FK (brand row deleted between resolution and insert, or a
// caller passed an unverified id), retry once with brandId NULL.
function isBrandFkViolation(err: any): boolean {
  const named = /brand_id_fkey/.test(err?.constraint || "") || /brand_id_fkey/.test(err?.message || "");
  return err?.code === "23503" && named;
}

// neon-http coerces a param-null varchar to "" — an explicit `brandId: null`
// (or a param-null respondentId) would still hit the FK as ''. Omit any
// null/undefined nullable-FK key so the column gets a true SQL NULL default.
function stripNullFeedbackKeys<T extends { brandId?: string | null; respondentId?: string | null }>(
  data: T,
): T {
  const out: any = { ...data };
  if (out.brandId == null) delete out.brandId;
  if (out.respondentId == null) delete out.respondentId;
  return out;
}

export async function createCsatResponse(data: InsertCsatResponse): Promise<CsatResponse> {
  const values = stripNullFeedbackKeys(data);
  const reportingOccurredAt = new Date();
  let row!: CsatResponse;
  try {
    [row] = await db.insert(csatResponses).values(values).returning();
  } catch (err: any) {
    if (isBrandFkViolation(err)) {
      // Brand row vanished between resolution and insert — keep the feedback,
      // drop the brand attribution (omit the key; see coercion note above).
      const { brandId: _drop, ...rest } = values;
      [row] = await db.insert(csatResponses).values(rest).returning();
    } else {
      throw err;
    }
  }
  try {
    const { captureFeedbackResponse } = await import("./reporting-capture");
    await captureFeedbackResponse(
      { ...row, createdAt: row.createdAt ?? reportingOccurredAt },
      "csat",
    );
  } catch (err) {
    console.error("[reporting] CSAT capture failed:", err);
  }
  return row;
}

export async function createNpsResponse(data: InsertNpsResponse): Promise<NpsResponse> {
  const values = stripNullFeedbackKeys(data);
  const reportingOccurredAt = new Date();
  let row!: NpsResponse;
  try {
    [row] = await db.insert(npsResponses).values(values).returning();
  } catch (err: any) {
    if (isBrandFkViolation(err)) {
      // Brand row vanished between resolution and insert — keep the feedback,
      // drop the brand attribution (omit the key; see coercion note above).
      const { brandId: _drop, ...rest } = values;
      [row] = await db.insert(npsResponses).values(rest).returning();
    } else {
      throw err;
    }
  }
  try {
    const { captureFeedbackResponse } = await import("./reporting-capture");
    await captureFeedbackResponse(
      { ...row, createdAt: row.createdAt ?? reportingOccurredAt },
      "nps",
    );
  } catch (err) {
    console.error("[reporting] NPS capture failed:", err);
  }
  return row;
}

// Resolve the brand a customer is associated with for feedback attribution.
// Picks the most recent active subscription's plan brandId; falls back to the
// most recent subscription of any status. Returns null when the user has no
// subscription or the plan has no brand assigned.
export async function resolveUserBrandId(userId: string): Promise<string | null> {
  const rows = await db
    .select({ brandId: plans.brandId, status: userSubscriptions.status, createdAt: userSubscriptions.createdAt })
    .from(userSubscriptions)
    .leftJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(eq(userSubscriptions.userId, userId))
    .orderBy(desc(userSubscriptions.createdAt));
  if (rows.length === 0) return null;
  const active = rows.find((r) => r.status === "active" && r.brandId);
  const candidate = active?.brandId ?? rows.find((r) => !!r.brandId)?.brandId ?? null;
  if (!candidate) return null;
  // Task #680: a plan can reference a brand that no longer exists in the
  // brands table (stale dev data). Inserting that id into nps/csat responses
  // violates the FK and 500s the feedback submission — verify it first and
  // fall back to NULL so the feedback is never lost.
  const [brand] = await db.select({ id: brands.id }).from(brands).where(eq(brands.id, candidate)).limit(1);
  return brand ? candidate : null;
}

// Returns the most recent CSAT/NPS response timestamp for the user, used
// for per-user throttling (one CSAT per ticket window, one NPS per quarter).
export async function getLastCsatResponseAt(userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ createdAt: csatResponses.createdAt })
    .from(csatResponses)
    .where(eq(csatResponses.respondentId, userId))
    .orderBy(desc(csatResponses.createdAt))
    .limit(1);
  return row?.createdAt ?? null;
}

export async function getLastNpsResponseAt(userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ createdAt: npsResponses.createdAt })
    .from(npsResponses)
    .where(eq(npsResponses.respondentId, userId))
    .orderBy(desc(npsResponses.createdAt))
    .limit(1);
  return row?.createdAt ?? null;
}

// Cleanup old logs (30-day retention)
export async function cleanupOldLogs() {
  const cutoffTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000); // 30 days
  
  const apiLogsDeleted = await db.delete(apiCallLogs).where(lte(apiCallLogs.createdAt, cutoffTime));
  const activityLogsDeleted = await db.delete(userActivityLogs).where(lte(userActivityLogs.createdAt, cutoffTime));
  
  return {
    apiLogsDeleted: apiLogsDeleted.rowCount,
    activityLogsDeleted: activityLogsDeleted.rowCount,
  };
}

// =======================================
// Network Sessions Functions
// =======================================

export async function createNetworkSession(sessionData: InsertNetworkSession) {
  const [session] = await db.insert(networkSessions).values(sessionData).returning();
  // Task #246 — fire-and-forget rejection-event tagging when the ingested
  // session's reported cell matches an active RAN exclusion for the brand.
  // Errors are swallowed so telemetry ingest is never blocked.
  if (session?.brandId && session.location) {
    void (async () => {
      try {
        const cell = (await import("./wnoc-telemetry-source")).parseCellPublic(
          session.location ?? null,
        );
        // 1) RAN identifier match (LAC / Cell ID).
        if (cell.cellId || cell.lac) {
          const mcc = cell.mcc ?? "000";
          const mnc = cell.mnc ?? "00";
          const match = await exclusionMod.findRanExclusionMatch(
            session.brandId!,
            mcc,
            mnc,
            cell.cellId,
            cell.lac,
          );
          if (match) {
            await exclusionMod.recordRejectionEvent({
              ranExclusionId: match.id,
              brandId: session.brandId!,
              subscriberId: session.userId ?? null,
              cellId: cell.cellId ?? null,
              lac: cell.lac ?? null,
              reasonCode: match.exclusionCategory,
              occurredAt: new Date(),
            });
          }
        }
        // 2) H3 geofence match — try to extract lat/lng from the location
        // string (raw JSON, "lat,lng", or a structured payload). A hit logs
        // a hex-side rejection event so the reporting view aggregates both
        // channels.
        const coords = _extractLatLngFromLocation(session.location);
        if (coords) {
          const hex = await exclusionMod.findCoverageHexExclusionMatch(
            session.brandId!,
            coords.lat,
            coords.lng,
          );
          if (hex) {
            await exclusionMod.recordRejectionEvent({
              coverageHexagonId: hex.id,
              brandId: session.brandId!,
              subscriberId: session.userId ?? null,
              reasonCode:
                hex.exclusionCategory ??
                exclusionMod.deriveCategoryFromStatus(hex.coverageStatus) ??
                "no_coverage",
              occurredAt: new Date(),
            });
          }
        }
      } catch (err) {
        console.error("[exclusions] rejection-tag failed:", err);
      }
    })();
  }
  return session;
}

// Best-effort lat/lng extraction from the network_sessions.location string.
// Accepts: JSON object {lat,lng} or {latitude,longitude}; "lat,lng" pair.
function _extractLatLngFromLocation(raw: string | null): { lat: number; lng: number } | null {
  if (!raw) return null;
  // JSON path
  if (raw.trim().startsWith("{")) {
    try {
      const o = JSON.parse(raw);
      const lat = typeof o.latitude === "number" ? o.latitude : typeof o.lat === "number" ? o.lat : null;
      const lng = typeof o.longitude === "number" ? o.longitude : typeof o.lng === "number" ? o.lng : null;
      if (lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        return { lat, lng };
      }
    } catch {}
  }
  // "lat,lng" path
  const m = raw.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) {
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
  }
  return null;
}

// Used by the canonical WNOC telemetry source (server/wnoc-telemetry-source.ts)
// to project the most recent persisted network sessions for a subscriber into
// the live network-info / data-sessions payload that staff and the
// investigation snapshot service consume. Reads only — write side is
// `createNetworkSession` above (called by /api/data-sources/:id/ingest).
export async function getRecentNetworkSessionsForUser(
  userId: string,
  limit: number = 10,
): Promise<NetworkSession[]> {
  return db
    .select()
    .from(networkSessions)
    .where(eq(networkSessions.userId, userId))
    .orderBy(desc(networkSessions.createdAt))
    .limit(limit);
}

export async function getNetworkSessions(organizationId?: string, hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const whereConditions = [gte(networkSessions.createdAt, cutoffTime)];
  if (organizationId) {
    whereConditions.push(eq(networkSessions.organizationId, organizationId));
  }
  
  return await db
    .select()
    .from(networkSessions)
    .where(and(...whereConditions))
    .orderBy(desc(networkSessions.createdAt));
}

export async function getNetworkSessionStats(organizationId?: string, hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const whereConditions = [gte(networkSessions.createdAt, cutoffTime)];
  if (organizationId) {
    whereConditions.push(eq(networkSessions.organizationId, organizationId));
  }
  
  const stats = await db
    .select({
      networkType: networkSessions.networkType,
      totalSessions: count(),
      totalDuration: sql<number>`COALESCE(SUM(${networkSessions.duration}), 0)`,
      totalDataUsed: sql<number>`COALESCE(SUM(${networkSessions.dataUsed}), 0)`,
      avgSpeed: sql<number>`COALESCE(AVG(${networkSessions.averageSpeed}), 0)`,
      avgLatency: sql<number>`COALESCE(AVG(${networkSessions.averageLatency}), 0)`,
      availableCount: sql<number>`SUM(CASE WHEN ${networkSessions.isAvailable} = true THEN 1 ELSE 0 END)`,
    })
    .from(networkSessions)
    .where(and(...whereConditions))
    .groupBy(networkSessions.networkType);
  
  return stats;
}

// ---------------------------------------------------------------------------
// Core-network observability suite (WNOC Network tab).
//
// Provides a structured, extensible view of network health as traffic flows
// through every layer of the core network: per-layer performance, a
// node-to-protocol observability matrix, an anomaly-correlation RCA series, a
// capacity/change validation before/after, and a synthesis roll-up.
//
// Following the pattern the Slice SLA card uses: the global aggregate is
// derived from real network-session data where available, and the rest is
// synthesised deterministically (seeded so LIVE refreshes show gentle
// movement) until a real telemetry / intelligence feed is swapped in. Every
// response shape is intentionally ready for that real data path — the seed
// node/protocol/entity lists live here and are easy to extend.
// ---------------------------------------------------------------------------

type ObservabilityStatus = "healthy" | "watch" | "degraded";

function seededUnit(seed: string): number {
  // Deterministic 0..1 pseudo-random from a string seed (djb2-ish hash).
  let h = 5381;
  for (let i = 0; i < seed.length; i++) {
    h = ((h << 5) + h + seed.charCodeAt(i)) & 0x7fffffff;
  }
  return (h % 100000) / 100000;
}

function classifyObservability(
  packetLossPct: number,
  successRatePct: number,
): ObservabilityStatus {
  if (packetLossPct >= 2.5 || successRatePct < 98) return "degraded";
  if (packetLossPct >= 1.0 || successRatePct < 99.3) return "watch";
  return "healthy";
}

// Deterministic metric synthesis for a named entity in a given range/time
// bucket. Shared by the summary suite and the per-entity drill-down so the two
// views stay consistent (same seed key + baselines => same values).
function synthMetrics(
  entityKey: string,
  rangeKey: string,
  bucket: number,
  baseLatency: number,
  baseThroughput: number,
  stress = 0,
  scopePrefix = "",
) {
  // When a scope is selected, prefix the seed so each org/brand/user produces
  // distinct-but-stable numbers. An empty prefix (Global) leaves the seed —
  // and therefore the numbers — exactly as they were before scoping existed.
  const seedBase = scopePrefix ? `${scopePrefix}:${entityKey}` : entityKey;
  const u1 = seededUnit(`${seedBase}:${rangeKey}:lat:${bucket}`);
  const u2 = seededUnit(`${seedBase}:${rangeKey}:thr:${bucket}`);
  const u3 = seededUnit(`${seedBase}:${rangeKey}:loss:${bucket}`);
  const latencyMs = Math.round((baseLatency + u1 * 12 + stress * 30) * 10) / 10;
  const throughputGbps =
    Math.round(baseThroughput * (0.85 + u2 * 0.3) * 100) / 100;
  const packetLossPct = Math.round((u3 * 0.9 + stress * 3.2) * 100) / 100;
  const successRatePct =
    Math.round((100 - packetLossPct * 1.4 - stress * 1.8) * 100) / 100;
  return {
    latencyMs,
    throughputGbps,
    packetLossPct,
    successRatePct,
    status: classifyObservability(packetLossPct, successRatePct),
  };
}

// Seed registry for every drillable layer entity. The `key` is both the synth
// seed and the identifier the drill-down endpoint accepts. Extend here when a
// real telemetry feed is wired in.
interface ObservabilityLayerSeed {
  key: string;
  layer: string;
  layerTitle: string;
  name: string;
  code?: string;
  baseLatency: number;
  baseThroughput: number;
  stress?: number;
}

const OBSERVABILITY_LAYER_SEEDS: ObservabilityLayerSeed[] = [
  { key: "global", layer: "global", layerTitle: "Global", name: "Global Aggregate", baseLatency: 22, baseThroughput: 42 },
  { key: "country:us", layer: "country", layerTitle: "Country", name: "USA", code: "US", baseLatency: 20, baseThroughput: 38 },
  { key: "country:mx", layer: "country", layerTitle: "Country", name: "Mexico", code: "MX", baseLatency: 28, baseThroughput: 24, stress: 0.35 },
  { key: "pop:ewr", layer: "pop", layerTitle: "Point of Presence", name: "New Jersey", code: "EWR", baseLatency: 18, baseThroughput: 30 },
  { key: "pop:sjc", layer: "pop", layerTitle: "Point of Presence", name: "California", code: "SJC", baseLatency: 24, baseThroughput: 26, stress: 0.2 },
  { key: "service:data", layer: "service", layerTitle: "Service", name: "Data", code: "data", baseLatency: 21, baseThroughput: 40 },
  { key: "service:voice", layer: "service", layerTitle: "Service", name: "Voice", code: "voice", baseLatency: 32, baseThroughput: 8, stress: 0.4 },
  { key: "service:sms", layer: "service", layerTitle: "Service", name: "SMS", code: "sms", baseLatency: 15, baseThroughput: 2 },
  { key: "node:upf", layer: "node", layerTitle: "Node", name: "UPF", code: "upf", baseLatency: 19, baseThroughput: 44 },
  { key: "node:sbc", layer: "node", layerTitle: "Node", name: "SBC", code: "sbc", baseLatency: 30, baseThroughput: 9, stress: 0.45 },
  { key: "protocol:gtpc", layer: "protocol", layerTitle: "Protocol", name: "GTP-C", code: "gtpc", baseLatency: 12, baseThroughput: 0 },
];

interface ObservabilityMatrixSeed {
  node: string;
  serviceRelation: string;
  dashboardMinimums: string;
  linkedProtocols: string[];
  stress: number;
}

const OBSERVABILITY_MATRIX_SEEDS: ObservabilityMatrixSeed[] = [
  { node: "UPF", serviceRelation: "Data", dashboardMinimums: "Utilization / State", linkedProtocols: ["GTP-C"], stress: 0.1 },
  { node: "SBC", serviceRelation: "Voice", dashboardMinimums: "Error Counters", linkedProtocols: ["SIP", "Diameter"], stress: 0.45 },
  { node: "TAS", serviceRelation: "Voice", dashboardMinimums: "Error Counters", linkedProtocols: ["SIP", "Diameter"], stress: 0.3 },
  { node: "DRA", serviceRelation: "All (Control)", dashboardMinimums: "Routing / Latency", linkedProtocols: ["Diameter"], stress: 0.5 },
  { node: "OCS", serviceRelation: "Charging", dashboardMinimums: "Transactions", linkedProtocols: ["Diameter", "GTP-C"], stress: 0.55 },
];

export interface ObservabilityScope {
  organizationId?: string;
  brandId?: string;
  userId?: string;
}

// Build a deterministic seed prefix from the selected scope. Global (nothing
// selected) yields "" so the numbers match the pre-scoping behaviour exactly.
function buildObservabilityScopeKey(scope?: ObservabilityScope): string {
  if (!scope) return "";
  const parts: string[] = [];
  if (scope.organizationId) parts.push(`org:${scope.organizationId}`);
  if (scope.brandId) parts.push(`brand:${scope.brandId}`);
  if (scope.userId) parts.push(`user:${scope.userId}`);
  return parts.join("|");
}

export async function getCoreNetworkObservability(
  scope: ObservabilityScope | undefined,
  hours: number = 24,
) {
  const organizationId = scope?.organizationId;
  const scopeKey = buildObservabilityScopeKey(scope);
  // Real global aggregate from network sessions where present.
  let realAvgLatency = 0;
  let realAvgUptime = 0;
  let realTotalSessions = 0;
  try {
    const statsArr = (await getNetworkSessionStats(organizationId, hours)) as any[];
    realTotalSessions = statsArr.reduce(
      (sum, s) => sum + (Number(s.totalSessions) || 0),
      0,
    );
    if (statsArr.length > 0) {
      realAvgLatency =
        statsArr.reduce((sum, s) => sum + (Number(s.avgLatency) || 0), 0) /
        statsArr.length;
    }
    const availableTotal = statsArr.reduce(
      (sum, s) => sum + (Number(s.availableCount) || 0),
      0,
    );
    realAvgUptime =
      realTotalSessions > 0 ? (availableTotal / realTotalSessions) * 100 : 0;
  } catch {
    // fall through to synthesis
  }

  // Time bucket lets LIVE refreshes show gentle movement without random churn.
  const bucket = Math.floor(Date.now() / 30000);
  const rangeKey = `${hours}h`;

  // Metric synthesis for a named entity, biased around a healthy baseline that
  // varies slightly with the entity, the range, and the live time bucket.
  const synth = (
    entityKey: string,
    baseLatency: number,
    baseThroughput: number,
    opts?: { stress?: number },
  ) =>
    synthMetrics(
      entityKey,
      rangeKey,
      bucket,
      baseLatency,
      baseThroughput,
      opts?.stress ?? 0,
      scopeKey,
    );

  const entitiesForLayer = (layerKey: string) =>
    OBSERVABILITY_LAYER_SEEDS.filter((s) => s.layer === layerKey).map((s) => ({
      key: s.key,
      name: s.name,
      code: s.code,
      ...synth(s.key, s.baseLatency, s.baseThroughput, { stress: s.stress }),
    }));

  const summarize = (
    entities: { name: string; status: ObservabilityStatus }[],
  ) => {
    const degraded = entities.filter((e) => e.status === "degraded");
    const watch = entities.filter((e) => e.status === "watch");
    if (degraded.length)
      return `${degraded.length} degraded — ${degraded
        .map((e) => e.name)
        .join(", ")} need attention`;
    if (watch.length)
      return `${watch.length} on watch — ${watch
        .map((e) => e.name)
        .join(", ")} trending`;
    return `All ${entities.length} healthy`;
  };

  // --- Layer 1: Global (real aggregate when available) --------------------
  const globalSeed = OBSERVABILITY_LAYER_SEEDS.find((s) => s.key === "global")!;
  const globalSynth = synth("global", globalSeed.baseLatency, globalSeed.baseThroughput);
  const globalLatency =
    realAvgLatency > 0
      ? Math.round(realAvgLatency * 10) / 10
      : globalSynth.latencyMs;
  const globalSuccess =
    realAvgUptime > 0
      ? Math.round(realAvgUptime * 100) / 100
      : globalSynth.successRatePct;
  const globalEntity = {
    key: "global",
    name: "Global Aggregate",
    latencyMs: globalLatency,
    throughputGbps: globalSynth.throughputGbps,
    packetLossPct: globalSynth.packetLossPct,
    successRatePct: globalSuccess,
    status: classifyObservability(globalSynth.packetLossPct, globalSuccess),
    meta: realTotalSessions > 0 ? `${realTotalSessions} sessions` : "synthesised",
  };

  // --- Layers 2-6: derived from the shared entity registry ----------------
  const countryEntities = entitiesForLayer("country");
  const popEntities = entitiesForLayer("pop");
  const serviceEntities = entitiesForLayer("service");
  const nodeEntities = entitiesForLayer("node");
  const protocolEntities = entitiesForLayer("protocol");

  const layers = [
    {
      key: "global",
      title: "Global",
      description: "Overall network aggregate",
      entities: [globalEntity],
      summary: summarize([globalEntity]),
    },
    {
      key: "country",
      title: "Country",
      description: "Per-country performance",
      entities: countryEntities,
      summary: summarize(countryEntities),
    },
    {
      key: "pop",
      title: "Point of Presence",
      description: "Edge PoP performance",
      entities: popEntities,
      summary: summarize(popEntities),
    },
    {
      key: "service",
      title: "Service",
      description: "Per-service performance",
      entities: serviceEntities,
      summary: summarize(serviceEntities),
    },
    {
      key: "node",
      title: "Node",
      description: "Core network functions",
      entities: nodeEntities,
      summary: summarize(nodeEntities),
    },
    {
      key: "protocol",
      title: "Protocol",
      description: "Signalling protocols",
      entities: protocolEntities,
      summary: summarize(protocolEntities),
    },
  ];

  // --- Node-to-Protocol Observability Matrix (Layers 5 & 6) ---------------
  const matrix = OBSERVABILITY_MATRIX_SEEDS.map((row) => {
    const m = synth(`matrix:${row.node}`, 20, 10, { stress: row.stress });
    return {
      key: `matrix:${row.node}`,
      node: row.node,
      serviceRelation: row.serviceRelation,
      dashboardMinimums: row.dashboardMinimums,
      linkedProtocols: row.linkedProtocols,
      latencyMs: m.latencyMs,
      packetLossPct: m.packetLossPct,
      successRatePct: m.successRatePct,
      status: m.status,
    };
  });

  // --- RCA: Anomaly Correlation Graph -------------------------------------
  // Multi-series alert counts over a 12-point window per key protocol, with a
  // correlated surge mid-window and layer-tagged markers around the peak.
  const rcaProtocols = ["GTP-C", "Diameter", "S1-AP"] as const;
  const rcaSeries = Array.from({ length: 12 }, (_, t) => {
    // Surge centred at t=5..6 to mimic a correlated incident.
    const surge = Math.max(0, 1 - Math.abs(t - 5.5) / 3);
    const point: Record<string, number> = { t };
    for (const p of rcaProtocols) {
      const base =
        p === "GTP-C" ? 1.6 : p === "Diameter" ? 0.9 : 0.6;
      const peak = p === "GTP-C" ? 10 : p === "Diameter" ? 8 : 4;
      const jitter = seededUnit(`${scopeKey}:rca:${p}:${t}:${bucket}`) * 0.8;
      point[p] =
        Math.round((base + surge * (peak - base) + jitter) * 10) / 10;
    }
    return point;
  });
  const rcaMarkers = [
    { t: 5, label: "T-2: Spike in Diameter timeouts", level: "Protocol Level", protocol: "Diameter" },
    { t: 6, label: "T-1: Resource exhaustion on DRA / OCS", level: "Node Level", protocol: "GTP-C" },
    { t: 8, label: "T-0: Voice SLA degradation", level: "Service Level", protocol: "S1-AP" },
  ];
  const rca = {
    protocols: [...rcaProtocols],
    series: rcaSeries,
    markers: rcaMarkers,
    hint: {
      summary: "Charging / control-plane issue affecting service layers.",
      nextCheck: "DRA peer status.",
    },
  };

  // --- Capacity & Change Impact Validation --------------------------------
  const capRow = (
    key: string,
    label: string,
    unit: string,
    baseline: number,
    forecastDelta: number,
    actualStress: number,
  ) => {
    const clamp = (v: number) =>
      unit === "%" ? Math.max(0, Math.min(100, v)) : Math.max(0, v);
    const forecast = Math.round(clamp(baseline + forecastDelta) * 10) / 10;
    const noise = (seededUnit(`${scopeKey}:cap:${key}:${bucket}`) - 0.5) * 2;
    const actual = Math.round(clamp(forecast + noise + actualStress) * 10) / 10;
    const tolerance = Math.max(1, Math.abs(forecast) * 0.08);
    const diverged = Math.abs(actual - forecast) > tolerance;
    return { key, label, unit, baseline: clamp(baseline), forecast, actual, diverged };
  };
  const capacity = {
    changeLabel: "Network / Vendor / Routing Change",
    rows: [
      capRow("pop-health", "POP Health", "%", 99.2, -0.3, 1.6),
      capRow("node-capacity", "Node Capacity", "%", 62, 8, 14),
      capRow("protocol-errors", "Protocol Errors", "/min", 4.2, 1.5, 6.4),
    ],
    keyInsight:
      "Observability is not just reactive troubleshooting; it is proactive validation of every infrastructure change.",
  };

  // --- The Synthesis (Data Science Intelligence Layer) --------------------
  const degradedLayers = layers.filter((l) =>
    l.entities.some((e: any) => e.status === "degraded"),
  );
  const divergedRows = capacity.rows.filter((r) => r.diverged);
  const synthesis = {
    layers: layers.map((l) => ({ key: l.key, title: l.title })),
    engineLabel: "Data Science Intelligence Engine",
    outputs: [
      {
        key: "baselines",
        title: "Country Baselines",
        subtitle: "Dynamic thresholding",
        summary: `Baselines calibrated across ${countryEntities.length} countries; USA nominal, Mexico latency drifting.`,
      },
      {
        key: "anomaly",
        title: "Anomaly Detection",
        subtitle: "Cross-country",
        summary: degradedLayers.length
          ? `${degradedLayers.length} layer(s) flagged: ${degradedLayers
              .map((l) => l.title)
              .join(", ")}.`
          : "No cross-country anomalies detected in window.",
      },
      {
        key: "forecast",
        title: "Capacity Forecasting",
        subtitle: "Predictive",
        summary: divergedRows.length
          ? `${divergedRows.length} metric(s) diverging from forecast: ${divergedRows
              .map((r) => r.label)
              .join(", ")}.`
          : "Actuals tracking forecast within tolerance.",
      },
      {
        key: "rca",
        title: "Cross-Layer RCA Hints",
        subtitle: "Automated correlation",
        summary: `${rca.hint.summary} Next: ${rca.hint.nextCheck}`,
      },
    ],
    caption:
      "We are not just building isolated monitoring dashboards. We are building the structural data model required for automated AI intelligence.",
  };

  return {
    timeRange: rangeKey,
    generatedAt: new Date().toISOString(),
    // True when even the global layer had no real session telemetry to
    // aggregate, so the entire payload (all layers) is seeded synthesis.
    // The client uses this to switch metric popovers to their demo wording.
    demoFallback: realTotalSessions === 0,
    layers,
    matrix,
    rca,
    capacity,
    synthesis,
  };
}

// ---------------------------------------------------------------------------
// Per-entity drill-down: metric history for a single layer entity or matrix
// node over the selected time range. Returns null when the key is unknown so
// the route can respond with 404. Points are synthesised deterministically
// (seeded per time bucket) matching the summary suite, so LIVE refreshes show
// gentle movement and the shape is stable across reloads.
// ---------------------------------------------------------------------------
export async function getEntityMetricHistory(
  entityKey: string,
  hours: number = 24,
  scope?: ObservabilityScope,
) {
  const scopeKey = buildObservabilityScopeKey(scope);
  const layerSeed = OBSERVABILITY_LAYER_SEEDS.find((s) => s.key === entityKey);
  const matrixSeed = OBSERVABILITY_MATRIX_SEEDS.find(
    (s) => `matrix:${s.node}` === entityKey,
  );

  let resolved:
    | {
        key: string;
        name: string;
        code?: string;
        kind: "layer" | "matrix";
        layer: string;
        layerTitle: string;
        baseLatency: number;
        baseThroughput: number;
        stress: number;
        meta?: string;
      }
    | null = null;

  if (layerSeed) {
    resolved = {
      key: layerSeed.key,
      name: layerSeed.name,
      code: layerSeed.code,
      kind: "layer",
      layer: layerSeed.layer,
      layerTitle: layerSeed.layerTitle,
      baseLatency: layerSeed.baseLatency,
      baseThroughput: layerSeed.baseThroughput,
      stress: layerSeed.stress ?? 0,
    };
  } else if (matrixSeed) {
    resolved = {
      key: `matrix:${matrixSeed.node}`,
      name: matrixSeed.node,
      code: matrixSeed.node.toLowerCase(),
      kind: "matrix",
      layer: "node",
      layerTitle: "Node ↔ Protocol Matrix",
      baseLatency: 20,
      baseThroughput: 10,
      stress: matrixSeed.stress,
      meta: `${matrixSeed.serviceRelation} · ${matrixSeed.linkedProtocols.join(", ")}`,
    };
  }

  if (!resolved) return null;

  const rangeKey = `${hours}h`;
  const POINTS = 24;
  const now = Date.now();
  const stepMs = (hours * 60 * 60 * 1000) / POINTS;

  const fmtLabel = (ts: number) => {
    const d = new Date(ts);
    if (hours <= 48) {
      return d.toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      });
    }
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  };

  const points = Array.from({ length: POINTS }, (_, i) => {
    const ts = now - (POINTS - 1 - i) * stepMs;
    // Distinct bucket per point => a shaped series; the trailing bucket only
    // advances at step boundaries so LIVE refreshes drift gently. The djb2 seed
    // hash distributes poorly for consecutive integers (only the last char
    // changes), so mix the bucket first to spread adjacent points apart.
    const rawBucket = Math.floor(ts / stepMs);
    const bucket = ((rawBucket * 2654435761) >>> 0) % 2147483647;
    const m = synthMetrics(
      resolved!.key,
      rangeKey,
      bucket,
      resolved!.baseLatency,
      resolved!.baseThroughput,
      resolved!.stress,
      scopeKey,
    );
    return {
      ts,
      label: fmtLabel(ts),
      latencyMs: m.latencyMs,
      throughputGbps: m.throughputGbps,
      packetLossPct: m.packetLossPct,
      successRatePct: m.successRatePct,
      status: m.status,
    };
  });

  const latest = points[points.length - 1];
  const latencies = points.map((p) => p.latencyMs);
  const successRates = points.map((p) => p.successRatePct);
  const lossRates = points.map((p) => p.packetLossPct);
  const avg = (arr: number[]) =>
    arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0;
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const r2 = (v: number) => Math.round(v * 100) / 100;

  return {
    entity: {
      key: resolved.key,
      name: resolved.name,
      code: resolved.code,
      kind: resolved.kind,
      layer: resolved.layer,
      layerTitle: resolved.layerTitle,
      meta: resolved.meta,
    },
    timeRange: rangeKey,
    generatedAt: new Date().toISOString(),
    current: {
      latencyMs: latest.latencyMs,
      throughputGbps: latest.throughputGbps,
      packetLossPct: latest.packetLossPct,
      successRatePct: latest.successRatePct,
      status: latest.status,
    },
    summary: {
      avgLatencyMs: r1(avg(latencies)),
      minLatencyMs: r1(Math.min(...latencies)),
      maxLatencyMs: r1(Math.max(...latencies)),
      avgSuccessRatePct: r2(avg(successRates)),
      avgPacketLossPct: r2(avg(lossRates)),
      maxPacketLossPct: r2(Math.max(...lossRates)),
    },
    points,
  };
}

export async function getLocationInsights(organizationId?: string, hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const whereConditions = [gte(networkSessions.createdAt, cutoffTime)];
  if (organizationId) {
    whereConditions.push(eq(networkSessions.organizationId, organizationId));
  }
  
  const insights = await db
    .select({
      location: networkSessions.location,
      totalSessions: count(),
      totalDuration: sql<number>`COALESCE(SUM(${networkSessions.duration}), 0)`,
      totalDataUsed: sql<number>`COALESCE(SUM(${networkSessions.dataUsed}), 0)`,
      avgSpeed: sql<number>`COALESCE(AVG(${networkSessions.averageSpeed}), 0)`,
      avgLatency: sql<number>`COALESCE(AVG(${networkSessions.averageLatency}), 0)`,
      peakSpeed: sql<number>`COALESCE(MAX(${networkSessions.peakSpeed}), 0)`,
      avgPacketLoss: sql<number>`COALESCE(AVG(${networkSessions.packetLoss}), 0)`,
      avgSignalStrength: sql<number>`COALESCE(AVG(${networkSessions.signalStrength}), 0)`,
      uptime: sql<number>`COALESCE(AVG(CASE WHEN ${networkSessions.isAvailable} THEN 100.0 ELSE 0 END), 0)`,
    })
    .from(networkSessions)
    .where(and(...whereConditions))
    .groupBy(networkSessions.location)
    .orderBy(desc(count()));
  
  return insights.filter(i => i.location); // Filter out null locations
}

export async function getConnectionTypeInsights(organizationId?: string, hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const whereConditions = [gte(networkSessions.createdAt, cutoffTime)];
  if (organizationId) {
    whereConditions.push(eq(networkSessions.organizationId, organizationId));
  }
  
  const insights = await db
    .select({
      connectionType: sql<string>`CASE 
        WHEN LOWER(${networkSessions.networkType}) LIKE '%wifi%' OR LOWER(${networkSessions.networkType}) = 'wifi' THEN 'WiFi'
        WHEN LOWER(${networkSessions.networkType}) IN ('4g', '5g', '3g', 'lte', '4g lte') THEN 'Mobile'
        ELSE 'Other'
      END`,
      networkType: networkSessions.networkType,
      totalSessions: count(),
      totalDuration: sql<number>`COALESCE(SUM(${networkSessions.duration}), 0)`,
      totalDataUsed: sql<number>`COALESCE(SUM(${networkSessions.dataUsed}), 0)`,
      avgSpeed: sql<number>`COALESCE(AVG(${networkSessions.averageSpeed}), 0)`,
      avgLatency: sql<number>`COALESCE(AVG(${networkSessions.averageLatency}), 0)`,
      peakSpeed: sql<number>`COALESCE(MAX(${networkSessions.peakSpeed}), 0)`,
      avgSignalStrength: sql<number>`COALESCE(AVG(${networkSessions.signalStrength}), 0)`,
    })
    .from(networkSessions)
    .where(and(...whereConditions))
    .groupBy(sql`CASE 
      WHEN LOWER(${networkSessions.networkType}) LIKE '%wifi%' OR LOWER(${networkSessions.networkType}) = 'wifi' THEN 'WiFi'
      WHEN LOWER(${networkSessions.networkType}) IN ('4g', '5g', '3g', 'lte', '4g lte') THEN 'Mobile'
      ELSE 'Other'
    END`, networkSessions.networkType)
    .orderBy(desc(count()));
  
  return insights;
}

// Get Network Type insights (WiFi, 4G, 5G, LTE breakdown)
export async function getNetworkTypeInsights(organizationId?: string, hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const whereConditions = [gte(networkSessions.createdAt, cutoffTime)];
  if (organizationId) {
    whereConditions.push(eq(networkSessions.organizationId, organizationId));
  }
  
  const insights = await db
    .select({
      networkType: networkSessions.networkType,
      totalSessions: count(),
      totalDuration: sql<number>`COALESCE(SUM(${networkSessions.duration}), 0)`,
      totalDataUsed: sql<number>`COALESCE(SUM(${networkSessions.dataUsed}), 0)`,
      avgSpeed: sql<number>`COALESCE(AVG(${networkSessions.averageSpeed}), 0)`,
      peakSpeed: sql<number>`COALESCE(MAX(${networkSessions.peakSpeed}), 0)`,
      avgLatency: sql<number>`COALESCE(AVG(${networkSessions.averageLatency}), 0)`,
      avgSignalStrength: sql<number>`COALESCE(AVG(${networkSessions.signalStrength}), 0)`,
    })
    .from(networkSessions)
    .where(and(...whereConditions))
    .groupBy(networkSessions.networkType)
    .orderBy(desc(count()));
  
  return insights.filter(i => i.networkType); // Filter out null network types
}

// Get Network Operator insights (ISP/Carrier breakdown)
export async function getNetworkOperatorInsights(organizationId?: string, hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const whereConditions = [
    gte(networkSessions.createdAt, cutoffTime),
    sql`${networkSessions.networkOperator} IS NOT NULL`,
  ];
  if (organizationId) {
    whereConditions.push(eq(networkSessions.organizationId, organizationId));
  }
  
  const sessionInsights = await db
    .select({
      networkOperator: networkSessions.networkOperator,
      totalSessions: count(),
      totalDuration: sql<number>`COALESCE(SUM(${networkSessions.duration}), 0)`,
      totalDataUsed: sql<number>`COALESCE(SUM(${networkSessions.dataUsed}), 0)`,
      avgSpeed: sql<number>`COALESCE(AVG(${networkSessions.averageSpeed}), 0)`,
      peakSpeed: sql<number>`COALESCE(MAX(${networkSessions.peakSpeed}), 0)`,
      avgLatency: sql<number>`COALESCE(AVG(${networkSessions.averageLatency}), 0)`,
      avgSignalStrength: sql<number>`COALESCE(AVG(${networkSessions.signalStrength}), 0)`,
    })
    .from(networkSessions)
    .where(and(...whereConditions))
    .groupBy(networkSessions.networkOperator)
    .orderBy(desc(count()));
  
  const activityConditions = [
    gte(userActivityLogs.createdAt, cutoffTime),
    sql`${userActivityLogs.isp} IS NOT NULL`,
    sql`${userActivityLogs.isp} != ''`,
  ];
  if (organizationId) {
    activityConditions.push(eq(userActivityLogs.organizationId, organizationId));
  }

  const activityInsights = await db
    .select({
      isp: userActivityLogs.isp,
      totalSessions: count(),
      totalDuration: sql<number>`COALESCE(SUM(EXTRACT(EPOCH FROM COALESCE(${userActivityLogs.createdAt}, NOW()))), 0)`,
      totalDataUsed: sql<number>`0`,
      avgSpeed: sql<number>`0`,
      peakSpeed: sql<number>`0`,
      avgLatency: sql<number>`0`,
      avgSignalStrength: sql<number>`0`,
    })
    .from(userActivityLogs)
    .where(and(...activityConditions))
    .groupBy(userActivityLogs.isp)
    .orderBy(desc(count()));

  const merged = new Map<string, any>();
  for (const s of sessionInsights) {
    const key = s.networkOperator?.trim();
    if (!key) continue;
    merged.set(key, s);
  }
  for (const a of activityInsights) {
    const key = a.isp?.trim();
    if (!key) continue;
    if (merged.has(key)) {
      const existing = merged.get(key);
      existing.totalSessions = Number(existing.totalSessions) + Number(a.totalSessions);
    } else {
      merged.set(key, {
        networkOperator: key,
        totalSessions: a.totalSessions,
        totalDuration: 0,
        totalDataUsed: 0,
        avgSpeed: 0,
        peakSpeed: 0,
        avgLatency: 0,
        avgSignalStrength: 0,
      });
    }
  }
  
  const results = Array.from(merged.values());
  results.sort((a: any, b: any) => Number(b.totalSessions) - Number(a.totalSessions));
  return results;
}

export async function getDeviceInsights(hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);

  try {
    const devices = await db
      .select({
        userAgent: apiCallLogs.userAgent,
        totalCalls: count(),
      })
      .from(apiCallLogs)
      .where(and(
        gte(apiCallLogs.createdAt, cutoffTime),
        isNotNull(apiCallLogs.userAgent)
      ))
      .groupBy(apiCallLogs.userAgent)
      .orderBy(desc(count()));

    const categories: Record<string, number> = {};
    for (const row of devices) {
      const ua = (row.userAgent || '').toLowerCase();
      let category = 'Other';
      if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ios')) {
        category = 'iOS';
      } else if (ua.includes('android')) {
        category = 'Android';
      } else if (ua.includes('windows')) {
        category = 'Windows';
      } else if (ua.includes('macintosh') || ua.includes('mac os')) {
        category = 'macOS';
      } else if (ua.includes('linux') && !ua.includes('android')) {
        category = 'Linux';
      }
      categories[category] = (categories[category] || 0) + Number(row.totalCalls);
    }

    const total = Object.values(categories).reduce((a, b) => a + b, 0);
    return Object.entries(categories)
      .map(([device, count]) => ({
        device,
        count,
        percentage: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.count - a.count);
  } catch (error) {
    console.error("Error in getDeviceInsights:", error);
    return [];
  }
}

// =======================================
// Network Performance Benchmarks
// =======================================

export async function getNetworkPerformanceBenchmarks(hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  const historicalCutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

  const currentStats = await db
    .select({
      networkType: networkSessions.networkType,
      avgSpeed: sql<number>`COALESCE(AVG(${networkSessions.averageSpeed}), 0)`,
      avgLatency: sql<number>`COALESCE(AVG(${networkSessions.averageLatency}), 0)`,
      avgPacketLoss: sql<number>`COALESCE(AVG(${networkSessions.packetLoss}), 0)`,
      avgSignalStrength: sql<number>`COALESCE(AVG(${networkSessions.signalStrength}), 0)`,
      peakSpeed: sql<number>`COALESCE(MAX(${networkSessions.peakSpeed}), 0)`,
      totalSessions: count(),
      avgDataUsed: sql<number>`COALESCE(AVG(${networkSessions.dataUsed}), 0)`,
      availabilityRate: sql<number>`COALESCE(AVG(CASE WHEN ${networkSessions.isAvailable} = true THEN 100.0 ELSE 0.0 END), 0)`,
      avgDisconnections: sql<number>`COALESCE(AVG(${networkSessions.disconnectionCount}), 0)`,
    })
    .from(networkSessions)
    .where(and(
      gte(networkSessions.createdAt, cutoffTime),
      sql`${networkSessions.networkType} IS NOT NULL AND ${networkSessions.networkType} != ''`
    ))
    .groupBy(networkSessions.networkType);

  const historicalStats = await db
    .select({
      networkType: networkSessions.networkType,
      avgSpeed: sql<number>`COALESCE(AVG(${networkSessions.averageSpeed}), 0)`,
      avgLatency: sql<number>`COALESCE(AVG(${networkSessions.averageLatency}), 0)`,
      avgPacketLoss: sql<number>`COALESCE(AVG(${networkSessions.packetLoss}), 0)`,
      avgSignalStrength: sql<number>`COALESCE(AVG(${networkSessions.signalStrength}), 0)`,
      peakSpeed: sql<number>`COALESCE(MAX(${networkSessions.peakSpeed}), 0)`,
      totalSessions: count(),
      avgDataUsed: sql<number>`COALESCE(AVG(${networkSessions.dataUsed}), 0)`,
      availabilityRate: sql<number>`COALESCE(AVG(CASE WHEN ${networkSessions.isAvailable} = true THEN 100.0 ELSE 0.0 END), 0)`,
      avgDisconnections: sql<number>`COALESCE(AVG(${networkSessions.disconnectionCount}), 0)`,
    })
    .from(networkSessions)
    .where(and(
      gte(networkSessions.createdAt, historicalCutoff),
      sql`${networkSessions.createdAt} < ${cutoffTime}`,
      sql`${networkSessions.networkType} IS NOT NULL AND ${networkSessions.networkType} != ''`
    ))
    .groupBy(networkSessions.networkType);

  const industryBenchmarks: Record<string, any> = {
    "5G": {
      avgSpeed: 150,
      avgLatency: 15,
      avgPacketLoss: 0.5,
      avgSignalStrength: -75,
      peakSpeed: 1000,
      availabilityRate: 99.5,
      avgDisconnections: 0.2,
    },
    "4G": {
      avgSpeed: 35,
      avgLatency: 40,
      avgPacketLoss: 1.0,
      avgSignalStrength: -85,
      peakSpeed: 150,
      availabilityRate: 99.0,
      avgDisconnections: 0.5,
    },
    "WiFi": {
      avgSpeed: 75,
      avgLatency: 20,
      avgPacketLoss: 0.8,
      avgSignalStrength: -60,
      peakSpeed: 500,
      availabilityRate: 99.2,
      avgDisconnections: 0.3,
    },
    "3G": {
      avgSpeed: 5,
      avgLatency: 100,
      avgPacketLoss: 2.0,
      avgSignalStrength: -90,
      peakSpeed: 42,
      availabilityRate: 97.0,
      avgDisconnections: 1.5,
    },
    "LTE": {
      avgSpeed: 30,
      avgLatency: 45,
      avgPacketLoss: 1.2,
      avgSignalStrength: -82,
      peakSpeed: 100,
      availabilityRate: 98.5,
      avgDisconnections: 0.6,
    },
  };

  const historicalMap = new Map(historicalStats.map(s => [s.networkType, s]));

  return currentStats.map(current => {
    const networkKey = current.networkType?.toUpperCase?.() === "4G LTE" ? "4G" : current.networkType;
    const benchmarkKey = Object.keys(industryBenchmarks).find(
      k => k.toLowerCase() === (networkKey || "").toLowerCase()
    ) || "4G";
    const industry = industryBenchmarks[benchmarkKey];
    const historical = historicalMap.get(current.networkType);

    return {
      networkType: current.networkType,
      current: {
        avgSpeed: Number(current.avgSpeed),
        avgLatency: Number(current.avgLatency),
        avgPacketLoss: Number(current.avgPacketLoss),
        avgSignalStrength: Number(current.avgSignalStrength),
        peakSpeed: Number(current.peakSpeed),
        totalSessions: Number(current.totalSessions),
        avgDataUsed: Number(current.avgDataUsed),
        availabilityRate: Number(current.availabilityRate),
        avgDisconnections: Number(current.avgDisconnections),
      },
      historical: historical ? {
        avgSpeed: Number(historical.avgSpeed),
        avgLatency: Number(historical.avgLatency),
        avgPacketLoss: Number(historical.avgPacketLoss),
        avgSignalStrength: Number(historical.avgSignalStrength),
        peakSpeed: Number(historical.peakSpeed),
        totalSessions: Number(historical.totalSessions),
        avgDataUsed: Number(historical.avgDataUsed),
        availabilityRate: Number(historical.availabilityRate),
        avgDisconnections: Number(historical.avgDisconnections),
      } : null,
      industryBenchmark: industry,
    };
  });
}

// =======================================
// Metered Usage Functions (for Stripe)
// =======================================

// Get total GB usage for different time periods (1h, 24h, 30d)
export async function getMeteredUsage(organizationId?: string, hours: number = 24) {
  const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
  
  const whereConditions = [
    gte(networkSessions.createdAt, cutoffTime),
  ];
  if (organizationId) {
    whereConditions.push(eq(networkSessions.organizationId, organizationId));
  }
  
  const result = await db
    .select({
      totalDataGB: sql<number>`COALESCE(SUM(${networkSessions.dataUsed}) / 1024.0, 0)`,
      totalSessions: count(),
      periodStart: sql<Date>`MIN(${networkSessions.createdAt})`,
      periodEnd: sql<Date>`MAX(${networkSessions.createdAt})`,
    })
    .from(networkSessions)
    .where(and(...whereConditions));
  
  return result[0];
}

// Get metered usage breakdown by time period
export async function getAllMeteredUsage(organizationId?: string) {
  const [usage1h, usage24h, usage30d] = await Promise.all([
    getMeteredUsage(organizationId, 1),
    getMeteredUsage(organizationId, 24),
    getMeteredUsage(organizationId, 720), // 30 days
  ]);
  
  return {
    oneHour: usage1h,
    twentyFourHours: usage24h,
    thirtyDays: usage30d,
  };
}

// =======================================
// Organization Stats Functions
// =======================================

export async function createOrganizationStats(statsData: InsertOrganizationStats) {
  const [stats] = await db.insert(organizationStats).values(statsData).returning();
  return stats;
}

export async function getOrganizationStats(organizationId: string, limit: number = 10) {
  return await db
    .select()
    .from(organizationStats)
    .where(eq(organizationStats.organizationId, organizationId))
    .orderBy(desc(organizationStats.periodEnd))
    .limit(limit);
}

export async function getLatestOrganizationStats(organizationId?: string) {
  const query = db
    .select({
      organizationId: organizationStats.organizationId,
      organizationName: organizations.name,
      totalActiveUsers: organizationStats.totalActiveUsers,
      newUsers: organizationStats.newUsers,
      churnedUsers: organizationStats.churnedUsers,
      churnRate: organizationStats.churnRate,
      averageNetworkSpeed: organizationStats.averageNetworkSpeed,
      averageLatency: organizationStats.averageLatency,
      networkAvailability: organizationStats.networkAvailability,
      time4G: organizationStats.time4G,
      time5G: organizationStats.time5G,
      data4G: organizationStats.data4G,
      data5G: organizationStats.data5G,
      totalSessions: organizationStats.totalSessions,
      successfulSessions: organizationStats.successfulSessions,
      failedSessions: organizationStats.failedSessions,
      averageSessionDuration: organizationStats.averageSessionDuration,
      totalDataUsage: organizationStats.totalDataUsage,
      totalVoiceMinutes: organizationStats.totalVoiceMinutes,
      totalSmsCount: organizationStats.totalSmsCount,
      esimActivated: organizationStats.esimActivated,
      esimDeactivated: organizationStats.esimDeactivated,
      periodStart: organizationStats.periodStart,
      periodEnd: organizationStats.periodEnd,
    })
    .from(organizationStats)
    .leftJoin(organizations, eq(organizationStats.organizationId, organizations.id));
  
  if (organizationId) {
    const result = await query
      .where(eq(organizationStats.organizationId, organizationId))
      .orderBy(desc(organizationStats.periodEnd))
      .limit(1);
    return result;
  }
  
  return await query.orderBy(desc(organizationStats.periodEnd)).limit(1);
}

export async function getAllOrganizationStats() {
  const latestStats = await db
    .select({
      organizationId: organizationStats.organizationId,
      organizationName: organizations.name,
      totalActiveUsers: organizationStats.totalActiveUsers,
      newUsers: organizationStats.newUsers,
      churnedUsers: organizationStats.churnedUsers,
      churnRate: organizationStats.churnRate,
      averageNetworkSpeed: organizationStats.averageNetworkSpeed,
      averageLatency: organizationStats.averageLatency,
      networkAvailability: organizationStats.networkAvailability,
      time4G: organizationStats.time4G,
      time5G: organizationStats.time5G,
      data4G: organizationStats.data4G,
      data5G: organizationStats.data5G,
      totalSessions: organizationStats.totalSessions,
      successfulSessions: organizationStats.successfulSessions,
      failedSessions: organizationStats.failedSessions,
      averageSessionDuration: organizationStats.averageSessionDuration,
      totalDataUsage: organizationStats.totalDataUsage,
      totalVoiceMinutes: organizationStats.totalVoiceMinutes,
      totalSmsCount: organizationStats.totalSmsCount,
      esimActivated: organizationStats.esimActivated,
      esimDeactivated: organizationStats.esimDeactivated,
      periodStart: organizationStats.periodStart,
      periodEnd: organizationStats.periodEnd,
    })
    .from(organizationStats)
    .leftJoin(organizations, eq(organizationStats.organizationId, organizations.id))
    .orderBy(desc(organizationStats.periodEnd));
  
  const grouped = latestStats.reduce((acc: any, stat: any) => {
    if (!acc[stat.organizationId]) {
      acc[stat.organizationId] = stat;
    }
    return acc;
  }, {});
  
  return Object.values(grouped);
}

// =======================================
// Data Sources Functions
// =======================================

export async function getDataSources(organizationId?: string, legacyOnly = false) {
  // API credentials managed via environment secrets (WNOC_API_KEY, WNOC_API_SECRET)
  const query = db
    .select({
      id: dataSources.id,
      name: dataSources.name,
      description: dataSources.description,
      sourceType: dataSources.sourceType,
      organizationId: dataSources.organizationId,
      endpoint: dataSources.endpoint,
      authType: dataSources.authType,
      // Never project secure connection material into registry list reads.
      dataFormat: dataSources.dataFormat,
      dataMapping: dataSources.dataMapping,
      pollingInterval: dataSources.pollingInterval,
      lastPolledAt: dataSources.lastPolledAt,
      status: dataSources.status,
      isEnabled: dataSources.isEnabled,
      lastSyncAt: dataSources.lastSyncAt,
      lastError: dataSources.lastError,
      errorCount: dataSources.errorCount,
      successCount: dataSources.successCount,
      tags: dataSources.tags,
      createdBy: dataSources.createdBy,
      createdAt: dataSources.createdAt,
      updatedAt: dataSources.updatedAt,
    })
    .from(dataSources);
  
  const legacyGuard = sql`COALESCE(observability_managed, false) = false`;
  if (organizationId) {
    return await query
      .where(legacyOnly ? and(eq(dataSources.organizationId, organizationId), legacyGuard) : eq(dataSources.organizationId, organizationId))
      .orderBy(desc(dataSources.createdAt));
  }
  return await (legacyOnly ? query.where(legacyGuard) : query).orderBy(desc(dataSources.createdAt));
}

export async function getDataSource(id: string, legacyOnly = false) {
  const [source] = await db.select().from(dataSources).where(and(
    eq(dataSources.id, id),
    legacyOnly ? sql`COALESCE(observability_managed, false) = false` : undefined,
  ));
  return source;
}

// REMOVED: getDataSourceByApiKey() - API keys now managed via environment secrets

export async function createDataSource(sourceData: InsertDataSource) {
  // API credentials managed via environment secrets (WNOC_API_KEY, WNOC_API_SECRET)
  // Database only stores metadata
  const [source] = await db.insert(dataSources).values({
    ...sourceData,
  }).returning();
  return source;
}

export async function updateDataSource(id: string, sourceData: Partial<InsertDataSource>, legacyOrganizationId?: string) {
  const [updatedSource] = await db
    .update(dataSources)
    .set({ ...sourceData, updatedAt: new Date() })
    .where(and(eq(dataSources.id, id), sql`COALESCE(observability_managed, false) = false`, legacyOrganizationId ? eq(dataSources.organizationId, legacyOrganizationId) : undefined))
    .returning();
  return updatedSource;
}

export async function deleteDataSource(id: string, legacyOrganizationId?: string) {
  const [deleted] = await db.delete(dataSources)
    .where(and(eq(dataSources.id, id), sql`COALESCE(observability_managed, false) = false`, legacyOrganizationId ? eq(dataSources.organizationId, legacyOrganizationId) : undefined))
    .returning({ id: dataSources.id });
  return deleted;
}

export async function toggleDataSource(id: string, isEnabled: boolean, legacyOrganizationId?: string) {
  const [toggled] = await db
    .update(dataSources)
    .set({ isEnabled, updatedAt: new Date() })
    .where(and(eq(dataSources.id, id), sql`COALESCE(observability_managed, false) = false`, legacyOrganizationId ? eq(dataSources.organizationId, legacyOrganizationId) : undefined))
    .returning();
  return toggled;
}

export async function updateDataSourceSync(id: string, success: boolean, error?: string) {
  const updateData: any = {
    lastSyncAt: new Date(),
    updatedAt: new Date(),
  };

  if (success) {
    updateData.successCount = sql`${dataSources.successCount} + 1`;
    updateData.errorCount = 0;
    updateData.lastError = null;
    updateData.status = 'active';
  } else {
    updateData.errorCount = sql`${dataSources.errorCount} + 1`;
    updateData.lastError = error;
    updateData.status = 'error';
  }

  const [updated] = await db
    .update(dataSources)
    .set(updateData)
    .where(eq(dataSources.id, id))
    .returning();
  return updated;
}

// Data Source Logs functions
export async function createDataSourceLog(logData: InsertDataSourceLog) {
  const [log] = await db.insert(dataSourceLogs).values(logData).returning();
  return log;
}

export async function getDataSourceLogs(dataSourceId: string, limit: number = 100) {
  return await db
    .select()
    .from(dataSourceLogs)
    .where(eq(dataSourceLogs.dataSourceId, dataSourceId))
    .orderBy(desc(dataSourceLogs.createdAt))
    .limit(limit);
}

// ==================================================================
// CMS - Knowledge Base System
// ==================================================================

// CMS Article Functions
export async function getCmsArticles(filters?: {
  status?: string;
  audienceRole?: string;
  category?: string;
  createdBy?: string;
  market?: string;
}) {
  const conditions = [];
  if (filters?.status) {
    conditions.push(eq(cmsArticles.status, filters.status));
  }
  if (filters?.audienceRole) {
    conditions.push(or(
      eq(cmsArticles.audienceRole, filters.audienceRole),
      eq(cmsArticles.audienceRole, "all")
    ));
  }
  if (filters?.category) {
    conditions.push(eq(cmsArticles.category, filters.category));
  }
  if (filters?.createdBy) {
    conditions.push(eq(cmsArticles.createdBy, filters.createdBy));
  }
  if (filters?.market && filters.market !== 'all') {
    conditions.push(or(
      eq(cmsArticles.market, filters.market),
      eq(cmsArticles.market, "all")
    ));
  }
  
  if (conditions.length > 0) {
    return await db.select()
      .from(cmsArticles)
      .where(and(...conditions))
      .orderBy(desc(cmsArticles.updatedAt));
  }
  
  return await db.select()
    .from(cmsArticles)
    .orderBy(desc(cmsArticles.updatedAt));
}

export async function getCmsArticle(id: string) {
  const [article] = await db.select().from(cmsArticles).where(eq(cmsArticles.id, id));
  return article;
}

export async function getCmsArticlesByRole(role: string) {
  return await db.select()
    .from(cmsArticles)
    .where(and(
      or(
        eq(cmsArticles.audienceRole, role),
        eq(cmsArticles.audienceRole, "all")
      ),
      eq(cmsArticles.status, "published")
    ))
    .orderBy(desc(cmsArticles.publishedAt));
}

export async function createCmsArticle(articleData: ValidatedCmsArticle, userId: string) {
  const [article] = await db.insert(cmsArticles)
    .values({ 
      ...articleData, 
      createdBy: userId,
      updatedBy: userId
    })
    .returning();
  
  // Create initial version
  if (article) {
    await createCmsArticleVersion({
      articleId: article.id,
      versionNumber: 1,
      title: article.title,
      summary: article.summary,
      content: article.content,
      audienceRole: article.audienceRole,
      category: article.category,
      tags: article.tags,
      createdBy: userId,
      changeSummary: "Initial version"
    });
  }
  
  return article;
}

export async function updateCmsArticle(id: string, articleData: Partial<ValidatedCmsArticle>, userId: string) {
  const currentArticle = await getCmsArticle(id);
  if (!currentArticle) return null;
  
  const [updatedArticle] = await db.update(cmsArticles)
    .set({ 
      ...articleData, 
      updatedBy: userId,
      updatedAt: new Date(),
      currentVersion: (currentArticle.currentVersion || 1) + 1
    })
    .where(eq(cmsArticles.id, id))
    .returning();
  
  // Create new version
  if (updatedArticle) {
    await createCmsArticleVersion({
      articleId: updatedArticle.id,
      versionNumber: updatedArticle.currentVersion || 1,
      title: updatedArticle.title,
      summary: updatedArticle.summary,
      content: updatedArticle.content,
      audienceRole: updatedArticle.audienceRole,
      category: updatedArticle.category,
      tags: updatedArticle.tags,
      createdBy: userId
    });
  }
  
  return updatedArticle;
}

export async function deleteCmsArticle(id: string) {
  const result = await db.delete(cmsArticles).where(eq(cmsArticles.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function publishCmsArticle(id: string, userId: string) {
  const currentArticle = await getCmsArticle(id);
  if (!currentArticle) return null;

  const [published] = await db.update(cmsArticles)
    .set({ 
      status: "published", 
      publishedAt: new Date(),
      publishedBy: userId,
      updatedBy: userId,
      updatedAt: new Date()
    })
    .where(eq(cmsArticles.id, id))
    .returning();
  
  if (published) {
    await createCmsArticleVersion({
      articleId: published.id,
      versionNumber: (currentArticle.currentVersion || 1) + 1,
      title: published.title,
      summary: published.summary,
      content: published.content,
      audienceRole: published.audienceRole,
      category: published.category,
      tags: published.tags,
      createdBy: userId
    });
    
    await db.update(cmsArticles)
      .set({ currentVersion: (currentArticle.currentVersion || 1) + 1 })
      .where(eq(cmsArticles.id, id));
  }

  return published;
}

export async function archiveCmsArticle(id: string, userId: string) {
  const [archived] = await db.update(cmsArticles)
    .set({ 
      status: "archived",
      updatedBy: userId,
      updatedAt: new Date()
    })
    .where(eq(cmsArticles.id, id))
    .returning();
  return archived;
}

export async function searchCmsArticles(searchTerm: string, filters?: {
  audienceRole?: string;
  category?: string;
  status?: string;
}) {
  const conditions = [
    or(
      sql`${cmsArticles.title} ILIKE ${`%${searchTerm}%`}`,
      sql`${cmsArticles.content} ILIKE ${`%${searchTerm}%`}`,
      sql`${cmsArticles.summary} ILIKE ${`%${searchTerm}%`}`
    )
  ];
  
  if (filters?.audienceRole) {
    conditions.push(or(
      eq(cmsArticles.audienceRole, filters.audienceRole),
      eq(cmsArticles.audienceRole, "all")
    ));
  }
  if (filters?.category) {
    conditions.push(eq(cmsArticles.category, filters.category));
  }
  if (filters?.status) {
    conditions.push(eq(cmsArticles.status, filters.status));
  }
  
  return await db.select()
    .from(cmsArticles)
    .where(and(...conditions))
    .orderBy(desc(cmsArticles.updatedAt));
}

// CMS Article Version Functions
export async function getCmsArticleVersions(articleId: string) {
  return await db.select()
    .from(cmsArticleVersions)
    .where(eq(cmsArticleVersions.articleId, articleId))
    .orderBy(desc(cmsArticleVersions.versionNumber));
}

export async function getCmsArticleVersion(id: string) {
  const [version] = await db.select()
    .from(cmsArticleVersions)
    .where(eq(cmsArticleVersions.id, id));
  return version;
}

export async function createCmsArticleVersion(versionData: InsertCmsArticleVersion) {
  const [version] = await db.insert(cmsArticleVersions)
    .values(versionData)
    .returning();
  return version;
}

// CMS Asset Functions
export async function getCmsAssets(filters?: {
  articleId?: string;
  type?: string;
  status?: string;
}) {
  const conditions = [];
  if (filters?.articleId) {
    conditions.push(eq(cmsAssets.articleId, filters.articleId));
  }
  if (filters?.type) {
    conditions.push(eq(cmsAssets.type, filters.type));
  }
  if (filters?.status) {
    conditions.push(eq(cmsAssets.status, filters.status));
  }
  
  if (conditions.length > 0) {
    return await db.select()
      .from(cmsAssets)
      .where(and(...conditions))
      .orderBy(desc(cmsAssets.createdAt));
  }
  
  return await db.select()
    .from(cmsAssets)
    .orderBy(desc(cmsAssets.createdAt));
}

export async function getCmsAsset(id: string) {
  const [asset] = await db.select().from(cmsAssets).where(eq(cmsAssets.id, id));
  return asset;
}

export async function getCmsAssetsByArticle(articleId: string) {
  return await db.select()
    .from(cmsAssets)
    .where(eq(cmsAssets.articleId, articleId))
    .orderBy(desc(cmsAssets.createdAt));
}

export async function createCmsAsset(assetData: ValidatedCmsAsset, userId: string) {
  const [asset] = await db.insert(cmsAssets)
    .values({ 
      ...assetData, 
      uploadedBy: userId
    })
    .returning();
  return asset;
}

export async function updateCmsAsset(id: string, assetData: Partial<ValidatedCmsAsset>) {
  const [updated] = await db.update(cmsAssets)
    .set({ 
      ...assetData,
      updatedAt: new Date()
    })
    .where(eq(cmsAssets.id, id))
    .returning();
  return updated;
}

export async function deleteCmsAsset(id: string) {
  const result = await db.delete(cmsAssets).where(eq(cmsAssets.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function approveCmsAsset(id: string, userId: string) {
  const [approved] = await db.update(cmsAssets)
    .set({ 
      status: "approved",
      approvedBy: userId,
      approvedAt: new Date(),
      updatedAt: new Date()
    })
    .where(eq(cmsAssets.id, id))
    .returning();
  return approved;
}

// CMS Workflow Functions
export async function getCmsWorkflows(filters?: {
  state?: string;
  assignedTo?: string;
}) {
  const conditions = [];
  if (filters?.state) {
    conditions.push(eq(cmsWorkflows.state, filters.state));
  }
  if (filters?.assignedTo) {
    conditions.push(eq(cmsWorkflows.assignedTo, filters.assignedTo));
  }
  
  if (conditions.length > 0) {
    return await db.select()
      .from(cmsWorkflows)
      .where(and(...conditions))
      .orderBy(desc(cmsWorkflows.updatedAt));
  }
  
  return await db.select()
    .from(cmsWorkflows)
    .orderBy(desc(cmsWorkflows.updatedAt));
}

export async function getCmsWorkflow(id: string) {
  const [workflow] = await db.select().from(cmsWorkflows).where(eq(cmsWorkflows.id, id));
  return workflow;
}

export async function getCmsWorkflowByArticle(articleId: string) {
  const [workflow] = await db.select()
    .from(cmsWorkflows)
    .where(eq(cmsWorkflows.articleId, articleId))
    .orderBy(desc(cmsWorkflows.updatedAt))
    .limit(1);
  return workflow;
}

export async function createCmsWorkflow(workflowData: InsertCmsWorkflow) {
  const [workflow] = await db.insert(cmsWorkflows)
    .values(workflowData)
    .returning();
  return workflow;
}

export async function updateCmsWorkflow(id: string, workflowData: Partial<InsertCmsWorkflow>) {
  const [updated] = await db.update(cmsWorkflows)
    .set({ 
      ...workflowData,
      updatedAt: new Date()
    })
    .where(eq(cmsWorkflows.id, id))
    .returning();
  return updated;
}

export async function submitCmsArticleForReview(articleId: string, assignedTo?: string, submissionNotes?: string) {
  // Update article status
  await db.update(cmsArticles)
    .set({ status: "in_review", updatedAt: new Date() })
    .where(eq(cmsArticles.id, articleId));
  
  // Create or update workflow
  const existingWorkflow = await getCmsWorkflowByArticle(articleId);
  if (existingWorkflow) {
    return await updateCmsWorkflow(existingWorkflow.id, {
      state: "in_review",
      submittedAt: new Date(),
      assignedTo,
      submissionNotes
    });
  } else {
    return await createCmsWorkflow({
      articleId,
      state: "in_review",
      submittedAt: new Date(),
      assignedTo,
      submissionNotes
    });
  }
}

export async function approveCmsArticle(articleId: string, reviewerId: string, reviewNotes?: string) {
  // Update article status
  await db.update(cmsArticles)
    .set({ status: "approved", updatedAt: new Date() })
    .where(eq(cmsArticles.id, articleId));
  
  // Update workflow
  const workflow = await getCmsWorkflowByArticle(articleId);
  if (workflow) {
    return await updateCmsWorkflow(workflow.id, {
      state: "approved",
      reviewedAt: new Date(),
      reviewNotes
    });
  }
  return null;
}

export async function rejectCmsArticle(articleId: string, reviewerId: string, reviewNotes?: string) {
  // Update article status
  await db.update(cmsArticles)
    .set({ status: "draft", updatedAt: new Date() })
    .where(eq(cmsArticles.id, articleId));
  
  // Update workflow
  const workflow = await getCmsWorkflowByArticle(articleId);
  if (workflow) {
    return await updateCmsWorkflow(workflow.id, {
      state: "rejected",
      reviewedAt: new Date(),
      reviewNotes
    });
  }
  return null;
}

// CMS Audit Log Functions
export async function createCmsAuditLog(logData: ValidatedCmsAuditLog) {
  const [log] = await db.insert(cmsAuditLog)
    .values(logData)
    .returning();
  return log;
}

export async function getCmsAuditLogs(limit: number = 100) {
  return await db.select()
    .from(cmsAuditLog)
    .orderBy(desc(cmsAuditLog.createdAt))
    .limit(limit);
}

export async function getCmsAuditLogsByEntity(entityType: string, entityId: string, limit: number = 50) {
  return await db.select()
    .from(cmsAuditLog)
    .where(and(
      eq(cmsAuditLog.entityType, entityType),
      eq(cmsAuditLog.entityId, entityId)
    ))
    .orderBy(desc(cmsAuditLog.createdAt))
    .limit(limit);
}

// Restricted Destinations Functions
export async function getRestrictedDestinations() {
  return await db.select()
    .from(restrictedDestinations)
    .orderBy(desc(restrictedDestinations.createdAt));
}

export async function getRestrictedDestination(id: string) {
  const [destination] = await db.select()
    .from(restrictedDestinations)
    .where(eq(restrictedDestinations.id, id));
  return destination;
}

export async function createRestrictedDestination(data: InsertRestrictedDestination) {
  const [destination] = await db.insert(restrictedDestinations)
    .values(data)
    .returning();
  return destination;
}

export async function updateRestrictedDestination(id: string, data: Partial<InsertRestrictedDestination>) {
  const [destination] = await db.update(restrictedDestinations)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(restrictedDestinations.id, id))
    .returning();
  return destination;
}

export async function deleteRestrictedDestination(id: string) {
  await db.delete(restrictedDestinations)
    .where(eq(restrictedDestinations.id, id));
  return true;
}

export async function toggleRestrictedDestination(id: string, isActive: boolean) {
  const [destination] = await db.update(restrictedDestinations)
    .set({ isActive, updatedAt: new Date() })
    .where(eq(restrictedDestinations.id, id))
    .returning();
  return destination;
}

// Coverage Map functions
export async function getCoverageHexagons(
  countryCode: string,
  neLat: number,
  neLng: number,
  swLat: number,
  swLng: number
): Promise<CoverageHexagon[]> {
  try {
    const hexagons = await db.select()
      .from(coverageHexagons)
      .where(eq(coverageHexagons.countryCode, countryCode))
      .limit(1000);
    return hexagons;
  } catch (error) {
    console.error(`Error fetching coverage hexagons for ${countryCode}:`, error);
    return [];
  }
}

export async function getDeadZones(
  countryCode?: string,
  opts?: { brandId?: string | null; category?: string },
): Promise<CoverageHexagon[]> {
  try {
    const now = new Date();
    
    const conditions = [
      or(
        eq(coverageHexagons.coverageStatus, "dead_zone"),
        eq(coverageHexagons.coverageStatus, "partial"),
        eq(coverageHexagons.coverageStatus, "unverified")
      ),
      or(
        eq(coverageHexagons.isPermanent, true),
        isNull(coverageHexagons.expiresAt),
        gt(coverageHexagons.expiresAt, now)
      )
    ];
    
    if (countryCode) {
      const normalizedCode = countryCode === "United States" || countryCode === "USA" ? "US" : 
                            countryCode === "Mexico" ? "MX" : countryCode;
      conditions.push(eq(coverageHexagons.countryCode, normalizedCode));
    }
    if (opts?.brandId) {
      conditions.push(eq(coverageHexagons.brandId, opts.brandId));
    }
    if (opts?.category) {
      conditions.push(eq(coverageHexagons.exclusionCategory, opts.category));
    }
    
    const zones = await db.select()
      .from(coverageHexagons)
      .where(and(...conditions))
      .orderBy(desc(coverageHexagons.createdAt))
      .limit(500);
      
    return zones;
  } catch (error) {
    console.error(`Error fetching dead zones for ${countryCode || 'all'}:`, error);
    return [];
  }
}

export async function createCoverageHexagon(data: InsertCoverageHexagon): Promise<CoverageHexagon> {
  // Task #246 — h3_index is no longer single-column UNIQUE (it's now scoped
  // by brand_id), so we do a manual upsert against the (h3_index, brand_id)
  // pair. brand_id IS NULL counts as a distinct slot from any branded row.
  const brandId = (data as any).brandId ?? null;
  const whereExpr = brandId
    ? and(eq(coverageHexagons.h3Index, data.h3Index), eq(coverageHexagons.brandId, brandId))
    : and(eq(coverageHexagons.h3Index, data.h3Index), isNull(coverageHexagons.brandId));
  const [existing] = await db.select().from(coverageHexagons).where(whereExpr).limit(1);
  if (existing) {
    const [updated] = await db
      .update(coverageHexagons)
      .set({
        coverageStatus: data.coverageStatus,
        signalStrength: data.signalStrength,
        networkType: data.networkType,
        verificationStatus: data.verificationStatus,
        updatedAt: new Date(),
      })
      .where(eq(coverageHexagons.id, existing.id))
      .returning();
    return updated;
  }
  const [inserted] = await db.insert(coverageHexagons).values(data).returning();
  return inserted;
}

// Task #246 — delegates to the dedicated exclusion module so we get category +
// time-context handling and per-row results in one place.
export async function bulkImportExclusions(
  data: BulkExclusionUpload,
  userId?: string,
) {
  const mod = await import("./coverage-exclusions");
  return mod.bulkImportExclusions(data, userId);
}

export async function getCoverageDataSources(): Promise<CoverageDataSource[]> {
  return await db.select().from(coverageDataSources).orderBy(desc(coverageDataSources.createdAt));
}

export async function createCoverageDataSource(data: InsertCoverageDataSource): Promise<CoverageDataSource> {
  const [source] = await db.insert(coverageDataSources).values(data).returning();
  return source;
}

export async function getCoverageUpdateLogs() {
  return await db.select()
    .from(coverageUpdateLog)
    .orderBy(desc(coverageUpdateLog.createdAt))
    .limit(100);
}

export async function getCoverageDataSourceById(id: string): Promise<CoverageDataSource | undefined> {
  const [source] = await db.select().from(coverageDataSources).where(eq(coverageDataSources.id, id));
  return source;
}

export async function updateCoverageDataSource(id: string, data: Partial<InsertCoverageDataSource>): Promise<CoverageDataSource> {
  const [source] = await db.update(coverageDataSources)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(coverageDataSources.id, id))
    .returning();
  return source;
}

export async function deleteCoverageDataSource(id: string): Promise<void> {
  await db.delete(coverageDataSources).where(eq(coverageDataSources.id, id));
}

export async function createCoverageUpdateLog(data: {
  dataSourceId?: string;
  action: string;
  hexagonsAffected: number;
  summary?: any;
}) {
  const [log] = await db.insert(coverageUpdateLog).values(data).returning();
  return log;
}

// Data Traffic Labels
export async function getDataTrafficLabels() {
  return await db.select().from(dataTrafficLabels).orderBy(dataTrafficLabels.sortOrder, desc(dataTrafficLabels.updatedAt));
}

export async function getActiveDataTrafficLabels() {
  return await db.select().from(dataTrafficLabels).where(eq(dataTrafficLabels.isActive, true)).orderBy(dataTrafficLabels.sortOrder, desc(dataTrafficLabels.updatedAt));
}

export async function createDataTrafficLabel(data: InsertDataTrafficLabel) {
  const [label] = await db.insert(dataTrafficLabels).values(data).returning();
  return label;
}

export async function updateDataTrafficLabel(id: number, data: Partial<InsertDataTrafficLabel>) {
  const [label] = await db.update(dataTrafficLabels)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(dataTrafficLabels.id, id))
    .returning();
  return label;
}

export async function deleteDataTrafficLabel(id: number) {
  await db.delete(dataTrafficLabels).where(eq(dataTrafficLabels.id, id));
}

// Data Speed Templates
export async function getDataSpeedTemplates() {
  return await db.select().from(dataSpeedTemplates).orderBy(dataSpeedTemplates.sortOrder, desc(dataSpeedTemplates.updatedAt));
}

export async function getActiveDataSpeedTemplates() {
  return await db.select().from(dataSpeedTemplates).where(eq(dataSpeedTemplates.isActive, true)).orderBy(dataSpeedTemplates.sortOrder, desc(dataSpeedTemplates.updatedAt));
}

export async function createDataSpeedTemplate(data: InsertDataSpeedTemplate) {
  const [template] = await db.insert(dataSpeedTemplates).values(data).returning();
  return template;
}

export async function updateDataSpeedTemplate(id: number, data: Partial<InsertDataSpeedTemplate>) {
  const [template] = await db.update(dataSpeedTemplates)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(dataSpeedTemplates.id, id))
    .returning();
  return template;
}

export async function deleteDataSpeedTemplate(id: number) {
  await db.delete(dataSpeedTemplates).where(eq(dataSpeedTemplates.id, id));
}

// Dot Lines
export async function getOxioLines(filter?: { userId?: string }) {
  if (filter?.userId) {
    return await db.select().from(oxioLines).where(eq(oxioLines.userId, filter.userId)).orderBy(desc(oxioLines.createdAt));
  }
  return await db.select().from(oxioLines).orderBy(desc(oxioLines.createdAt));
}

export async function getOxioLine(id: string) {
  const [line] = await db.select().from(oxioLines).where(eq(oxioLines.id, id));
  return line;
}

export async function getOxioLineByUserId(userId: string) {
  const [line] = await db.select().from(oxioLines).where(eq(oxioLines.userId, userId));
  return line;
}

// Task #673: newest ACTIVE (non-archived, current-environment) oxio_lines row
// for a user, used as the "eSIM just activated" trigger for the NPS prompt.
// Timestamps are read via ::text casts (neon-http parses them as null).
// Fails soft (null) — a lookup problem must never break feedback eligibility.
export async function getLatestActiveOxioLineCreatedAt(userId: string): Promise<string | null> {
  try {
    const { getOxioConfig } = await import("./oxio-client");
    const cfg = getOxioConfig();
    // Same policy as oxio-line-fields: only non-archived rows explicitly
    // tagged with the current environment count as activations. Filtering in
    // the WHERE clause (not post-hoc on the newest row) ensures an older
    // still-active line is found even when a newer row is archived/stale.
    const [row] = await db
      .select({
        createdAtText: sql<string | null>`${oxioLines.createdAt}::text`,
      })
      .from(oxioLines)
      .where(
        and(
          eq(oxioLines.userId, userId),
          isNull(oxioLines.archivedAt),
          eq(oxioLines.oxioEnvironment, cfg.environment),
          // Only lines Dot reports as activated count — provisioning persists
          // upstream statuses like INITIATING for pending, not-yet-activated
          // lines, and those must not trigger the survey (see OxioLineStatus
          // in oxio-client.ts; routes elsewhere match ACTIVATED/ACTIVE).
          sql`upper(coalesce(${oxioLines.status}, '')) IN ('ACTIVATED', 'ACTIVE')`,
        ),
      )
      .orderBy(desc(oxioLines.createdAt))
      .limit(1);
    return row?.createdAtText ?? null;
  } catch (err) {
    console.warn("[feedback] getLatestActiveOxioLineCreatedAt failed; ignoring trigger:", err);
    return null;
  }
}

export async function createOxioLine(data: any) {
  const [line] = await db.insert(oxioLines).values(data).returning();
  return line;
}

export async function seedDataTrafficLabels() {
  const existing = await db.select().from(dataTrafficLabels);
  if (existing.length > 0) return existing;

  const defaults = [
    { name: "General Data", description: "Default general internet traffic", sortOrder: 0 },
    { name: "Video Streaming", description: "Video streaming services (Netflix, YouTube, etc.)", sortOrder: 1 },
    { name: "Social Media", description: "Social media platforms", sortOrder: 2 },
    { name: "Gaming", description: "Online gaming traffic", sortOrder: 3 },
    { name: "Music Streaming", description: "Music streaming services (Spotify, Apple Music, etc.)", sortOrder: 4 },
    { name: "File Downloads", description: "File download traffic", sortOrder: 5 },
    { name: "Web Browsing", description: "General web browsing", sortOrder: 6 },
    { name: "Email & Messaging", description: "Email and messaging apps", sortOrder: 7 },
    { name: "Business Apps", description: "Business and productivity applications", sortOrder: 8 },
  ];

  const results = await db.insert(dataTrafficLabels).values(defaults).returning();
  return results;
}

export async function seedDataSpeedTemplates() {
  const existing = await db.select().from(dataSpeedTemplates);
  if (existing.length > 0) return existing;

  const results = await db.insert(dataSpeedTemplates).values(defaultPlanSpeedTemplates).returning();
  return results;
}

// Port Requests
async function getPortRequests(direction?: string) {
  if (direction) {
    return await db.select().from(portRequests).where(eq(portRequests.direction, direction)).orderBy(desc(portRequests.createdAt));
  }
  return await db.select().from(portRequests).orderBy(desc(portRequests.createdAt));
}

async function getPortRequest(id: string) {
  const [request] = await db.select().from(portRequests).where(eq(portRequests.id, id));
  return request;
}

async function getPortTargetScope(subscriptionId: number) {
  const [scope] = await db.select({
    subscriptionId: userSubscriptions.id,
    organizationId: brands.organizationId,
    brandId: brands.id,
  })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .innerJoin(brands, eq(plans.brandId, brands.id))
    .where(eq(userSubscriptions.id, subscriptionId))
    .limit(1);
  return scope?.organizationId ? scope : undefined;
}

async function createPortRequest(data: InsertPortRequest) {
  const [request] = await db.insert(portRequests).values(data).returning();
  if (request) {
    try {
      const { capturePortRequest } = await import("./reporting-capture");
      await capturePortRequest(request);
    } catch (err) {
      console.error("[reporting] port request capture failed:", err);
    }
  }
  return request;
}

async function updatePortRequest(id: string, data: Partial<InsertPortRequest>) {
  const reportingOccurredAt = new Date();
  const [request] = await db.update(portRequests)
    .set({ ...data, updatedAt: reportingOccurredAt })
    .where(eq(portRequests.id, id))
    .returning();
  if (request) {
    try {
      const { capturePortRequest } = await import("./reporting-capture");
      await capturePortRequest(
        { ...request, updatedAt: request.updatedAt ?? reportingOccurredAt },
      );
    } catch (err) {
      console.error("[reporting] port request capture failed:", err);
    }
  }
  return request;
}

async function updatePortRequestStatus(id: string, status: string, errorReason?: string) {
  const reportingOccurredAt = new Date();
  const updateData: any = { status, updatedAt: reportingOccurredAt };
  if (errorReason !== undefined) updateData.errorReason = errorReason;
  const [request] = await db.update(portRequests)
    .set(updateData)
    .where(eq(portRequests.id, id))
    .returning();
  if (request) {
    try {
      const { capturePortRequest } = await import("./reporting-capture");
      await capturePortRequest(
        { ...request, updatedAt: request.updatedAt ?? reportingOccurredAt },
      );
    } catch (err) {
      console.error("[reporting] port request capture failed:", err);
    }
  }
  return request;
}

async function getPortRequestStats() {
  const allRequests = await db.select().from(portRequests);
  const inbound = allRequests.filter(r => r.direction === 'inbound');
  const outbound = allRequests.filter(r => r.direction === 'outbound');
  
  const countByStatus = (requests: any[]) => ({
    requested: requests.filter(r => r.status === 'requested').length,
    in_progress: requests.filter(r => r.status === 'in_progress').length,
    retry: requests.filter(r => r.status === 'retry').length,
    error: requests.filter(r => r.status === 'error').length,
    completed: requests.filter(r => r.status === 'completed').length,
    cancelled: requests.filter(r => r.status === 'cancelled').length,
  });

  return {
    total: allRequests.length,
    inbound: { total: inbound.length, ...countByStatus(inbound) },
    outbound: { total: outbound.length, ...countByStatus(outbound) },
    byStatus: countByStatus(allRequests),
  };
}

// ==================== Media Assets ====================

export async function createMediaAsset(data: InsertMediaAsset): Promise<MediaAsset> {
  const [row] = await db.insert(mediaAssets).values(data).returning();
  return row;
}

export async function getMediaAsset(id: string): Promise<MediaAsset | undefined> {
  // Use the regular pg Pool with an explicit column list. The neon-http
  // drizzle client returns null/empty rows intermittently for single-row
  // selects against the helium-proxied DATABASE_URL in this dev environment,
  // which silently breaks every per-asset GET endpoint. The list endpoints
  // happen to work because their result sets are non-empty, but
  // `getMediaAsset` is the one path that must be robust for single rows.
  const r = await sessionPool.query(
    `SELECT id, title, description, prompt, media_type AS "mediaType",
            provider, storage_key AS "storageKey", mime_type AS "mimeType",
            thumbnail_key AS "thumbnailKey",
            duration_seconds AS "durationSeconds",
            size_bytes AS "sizeBytes", status, error_message AS "errorMessage",
            job_id AS "jobId", generation_params AS "generationParams",
            is_published AS "isPublished",
            created_by_user_id AS "createdByUserId",
            created_at AS "createdAt", published_at AS "publishedAt",
            expires_at AS "expiresAt"
       FROM media_assets WHERE id = $1 LIMIT 1`,
    [id],
  );
  return r.rows[0] as MediaAsset | undefined;
}

export async function updateMediaAsset(id: string, data: Partial<InsertMediaAsset> & { publishedAt?: Date | null }): Promise<MediaAsset | undefined> {
  const [row] = await db.update(mediaAssets).set(data as any).where(eq(mediaAssets.id, id)).returning();
  return row;
}

export async function deleteMediaAsset(id: string): Promise<void> {
  await db.delete(mediaAssets).where(eq(mediaAssets.id, id));
}

export async function listMediaAssetsAdmin(options: { mediaType?: string; status?: string; search?: string } = {}): Promise<MediaAsset[]> {
  const conditions: SQL[] = [];
  if (options.mediaType) conditions.push(eq(mediaAssets.mediaType, options.mediaType));
  if (options.status) conditions.push(eq(mediaAssets.status, options.status));
  if (options.search) conditions.push(ilike(mediaAssets.title, `%${options.search}%`));
  const query = db.select().from(mediaAssets);
  const rows = conditions.length
    ? await query.where(and(...conditions)).orderBy(desc(mediaAssets.createdAt))
    : await query.orderBy(desc(mediaAssets.createdAt));
  return rows;
}

export async function listPublishedMediaAssets(options: { mediaType?: string; search?: string } = {}): Promise<MediaAsset[]> {
  const now = new Date();
  const conditions: SQL[] = [
    eq(mediaAssets.isPublished, true),
    eq(mediaAssets.status, "ready"),
    sql`(${mediaAssets.expiresAt} IS NULL OR ${mediaAssets.expiresAt} > ${now})`,
  ];
  if (options.mediaType) conditions.push(eq(mediaAssets.mediaType, options.mediaType));
  if (options.search) conditions.push(ilike(mediaAssets.title, `%${options.search}%`));
  return db.select().from(mediaAssets).where(and(...conditions)).orderBy(desc(mediaAssets.publishedAt));
}

export async function findExpiredMediaAssets(): Promise<MediaAsset[]> {
  // First check if any rows exist; neon-http parser crashes on empty result sets for this table.
  let total = 0;
  try {
    const c: any = await db.execute(sql`SELECT count(*)::int AS c FROM media_assets WHERE expires_at <= NOW() AND status = ANY(ARRAY['ready','generating','failed'])`);
    const cRows: any[] = Array.isArray(c) ? c : (c?.rows ?? []);
    total = Number(cRows[0]?.c ?? 0);
  } catch { total = 0; }
  if (total === 0) return [];
  const result: any = await db.execute(sql`SELECT * FROM media_assets WHERE expires_at <= NOW() AND status = ANY(ARRAY['ready','generating','failed'])`);
  const rows: any[] = Array.isArray(result) ? result : (result?.rows ?? []);
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    description: r.description,
    prompt: r.prompt,
    mediaType: r.media_type,
    provider: r.provider,
    storageKey: r.storage_key,
    mimeType: r.mime_type,
    thumbnailKey: r.thumbnail_key,
    durationSeconds: r.duration_seconds,
    sizeBytes: r.size_bytes,
    status: r.status,
    errorMessage: r.error_message,
    jobId: r.job_id,
    generationParams: r.generation_params,
    isPublished: r.is_published,
    createdByUserId: r.created_by_user_id,
    createdAt: r.created_at ? new Date(r.created_at) : null,
    publishedAt: r.published_at ? new Date(r.published_at) : null,
    expiresAt: r.expires_at ? new Date(r.expires_at) : null,
  })) as MediaAsset[];
}

// Storage interface for routes
export const storage = {
  getAllPlans,
  getPlan,
  getRuntimeCatalogEnvironment,
  createPlan,
  updatePlan,
  deployPlan,
  deletePlan,
  getTemplates,
  getSubscriberCatalogBrandIds,
  getGlobalTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  getChildTemplates,
  getTemplateWithChildren,
  getWebhooks,
  getWebhooksByPlan,
  getWebhook,
  createWebhook,
  updateWebhook,
  deleteWebhook,
  deleteWebhooksByPlan,
  // Supported Roaming Countries
  getSupportedRoamingCountries,
  getActiveSupportedRoamingCountries,
  getSupportedRoamingCountry,
  createSupportedRoamingCountry,
  bulkCreateSupportedRoamingCountries,
  updateSupportedRoamingCountry,
  deleteSupportedRoamingCountry,
  deactivateSupportedRoamingCountry,
  // Roaming Countries Logs
  getRoamingCountriesLogs,
  createRoamingCountriesLog,
  bulkCreateRoamingCountriesLogs,
  // Users
  getUser,
  getUserByEmail,
  getUserAuthByEmail,
  setUserPassword,
  createUser,
  updateUser,
  updateUserGeoInfo,
  getAllUsers,
  getUsers: getAllUsers,
  updateUserRole,
  // Groups
  getGroups,
  getGroup,
  createGroup,
  updateGroup,
  deleteGroup,
  getGroupMembers,
  assignUserToGroup,
  getUserLogs,
  createUserLog,
  getUserApiCallLogs,
  getUserApiCallLogsPage,
  getOxioLines,
  getOxioLine,
  getOxioLineByUserId,
  createOxioLine,
  // Templates (single)
  getTemplate,
  // Activity Dashboard
  getRecentPlans,
  getUserStats,
  // Matrixx Service Configs
  getMatrixxConfigs,
  getMatrixxConfigsByTemplate,
  getMatrixxConfig,
  createMatrixxConfig,
  updateMatrixxConfig,
  updateMatrixxConfigStatus,
  deleteMatrixxConfig,
  // Demo Users
  getDemoUsers,
  getDemoUsersByTemplate,
  getDemoUser,
  createDemoUser,
  updateDemoUser,
  deleteDemoUser,
  // WNOC - Organizations
  getOrganizations,
  getOrganization,
  createOrganization,
  updateOrganization,
  deleteOrganization,
  // WNOC - Brands
  getBrands,
  getBrandsByOrganization,
  getBrand,
  createBrand,
  updateBrand,
  deleteBrand,
  // WNOC - API Call Logs & Analytics
  createApiCallLog,
  getApiCallLogs,
  getApiHealthMetrics,
  getTopErrors,
  getApiCallsByLocation,
  getApiCallTrends,
  getApiCallInsights,
  // WNOC - User Activity Logs
  createUserActivityLog,
  getUserActivityLogs,
  getUserActivityByCategory,
  // Real-Time Activity Dashboard
  getActivityFeed,
  getActivityLeaderboard,
  getActivityStats,
  getActivityCreators,
  // Business KPIs (Task #211)
  getBusinessKpis,
  createCsatResponse,
  createNpsResponse,
  resolveUserBrandId,
  getLastCsatResponseAt,
  getLastNpsResponseAt,
  // WNOC - Network Sessions
  createNetworkSession,
  getNetworkSessions,
  getNetworkSessionStats,
  getLocationInsights,
  getConnectionTypeInsights,
  getNetworkTypeInsights,
  getNetworkOperatorInsights,
  getNetworkPerformanceBenchmarks,
  // WNOC - Metered Usage (for Stripe)
  getMeteredUsage,
  getAllMeteredUsage,
  // WNOC - Organization Stats
  createOrganizationStats,
  getOrganizationStats,
  getLatestOrganizationStats,
  getAllOrganizationStats,
  // WNOC - Data Sources
  getDataSources,
  getDataSource,
  // getDataSourceByApiKey removed - API keys now managed via environment secrets
  createDataSource,
  updateDataSource,
  deleteDataSource,
  toggleDataSource,
  updateDataSourceSync,
  createDataSourceLog,
  getDataSourceLogs,
  // WNOC - Cleanup
  cleanupOldLogs,
  // CMS - Articles
  getCmsArticles,
  getCmsArticle,
  getCmsArticlesByRole,
  createCmsArticle,
  updateCmsArticle,
  deleteCmsArticle,
  publishCmsArticle,
  archiveCmsArticle,
  searchCmsArticles,
  // CMS - Article Versions
  getCmsArticleVersions,
  getCmsArticleVersion,
  createCmsArticleVersion,
  // CMS - Assets
  getCmsAssets,
  getCmsAsset,
  getCmsAssetsByArticle,
  createCmsAsset,
  updateCmsAsset,
  deleteCmsAsset,
  approveCmsAsset,
  // CMS - Workflows
  getCmsWorkflows,
  getCmsWorkflow,
  getCmsWorkflowByArticle,
  createCmsWorkflow,
  updateCmsWorkflow,
  submitCmsArticleForReview,
  approveCmsArticle,
  rejectCmsArticle,
  // CMS - Audit Log
  createCmsAuditLog,
  getCmsAuditLogs,
  getCmsAuditLogsByEntity,
  // Restricted Destinations
  getRestrictedDestinations,
  getRestrictedDestination,
  createRestrictedDestination,
  updateRestrictedDestination,
  deleteRestrictedDestination,
  toggleRestrictedDestination,
  // Coverage Map
  getCoverageHexagons,
  getDeadZones,
  createCoverageHexagon,
  getCoverageDataSources,
  getCoverageDataSourceById,
  createCoverageDataSource,
  updateCoverageDataSource,
  deleteCoverageDataSource,
  getCoverageUpdateLogs,
  createCoverageUpdateLog,
  // Task #246 — Exclusion Zones (categories, RAN, MCP) — implemented in
  // server/coverage-exclusions.ts. Spread so handlers can use storage.foo()
  // without caring where the implementation lives.
  ...exclusionMod,
  // Data Configurations
  getDataTrafficLabels,
  getActiveDataTrafficLabels,
  createDataTrafficLabel,
  updateDataTrafficLabel,
  deleteDataTrafficLabel,
  getDataSpeedTemplates,
  getActiveDataSpeedTemplates,
  createDataSpeedTemplate,
  updateDataSpeedTemplate,
  deleteDataSpeedTemplate,
  seedDataTrafficLabels,
  seedDataSpeedTemplates,
  getNotifications,
  getAllNotificationsForUser,
  getUnreadNotificationCount,
  createNotification,
  markNotificationRead,
  markAllNotificationsRead,
  dismissNotification,
  deleteNotification,
  ensureNotificationsForUser,
  // Privacy Requests
  getPrivacyRequests,
  getPrivacyRequest,
  createPrivacyRequest,
  updatePrivacyRequest,
  getPrivacyRequestStats,
  processAccountDeletion,
  processOptOut,
  // Device Intelligence
  getDeviceHistoryByUser,
  getDeviceHistory,
  getActiveDevicesByUser,
  createDeviceHistory,
  updateDeviceHistory,
  deactivateDevice,
  swapDevice,
  getAllDeviceHistory,
  getDeviceByImei,
  getDeviceTermContractsByUser,
  getDeviceTermContract,
  getActiveTermContracts,
  createDeviceTermContract,
  updateDeviceTermContract,
  terminateTermContract,
  getDeviceAnalytics,
  getDevicesByPlan,
  getPopularDevicesForPlan,
  getTermContractStats,
  // Port Requests
  getPortRequests,
  getPortRequest,
  getPortTargetScope,
  createPortRequest,
  updatePortRequest,
  updatePortRequestStatus,
  getPortRequestStats,
  // Help Search Analytics
  logHelpSearch,
  rateHelpSearch,
  getHelpSearchAnalytics,
  // Network Intelligence
  getNetworkAlerts,
  getNetworkAlert,
  getNetworkAlertByFingerprint,
  createNetworkAlert,
  updateNetworkAlert,
  getNetworkAlertRecurrenceStats,
  getNetworkAlertRecurrenceIn7Days,
  getNetworkAlertRecurrenceBatch7Days,
  createNetworkAlertOccurrence,
  getNetworkAlertTrends,
  getNetworkAlertFatigueScores,
  getNetworkAlertConfig,
  upsertNetworkAlertConfig,
  updateNetworkAlertConfigSync,
  deleteDemoNetworkAlerts,
  countDemoNetworkAlerts,
  createSupportTicket,
  // Campaigns & Promos
  getCampaigns,
  getCampaign,
  createCampaign,
  updateCampaign,
  deleteCampaign,
  getCampaignTemplatesList,
  getCampaignTemplate,
  seedCampaignTemplates,
  // Campaign Deliveries
  getCampaignDeliveries,
  getCampaignDelivery,
  createCampaignDelivery,
  createCampaignDeliveries,
  updateCampaignDelivery,
  getCampaignDeliveryStats,
  getCampaignAnalytics,
  // OTA & Cell Broadcast
  getOtaPushes,
  getOtaPush,
  createOtaPush,
  updateOtaPush,
  deleteOtaPush,
  getOtaLifecycleFlows,
  getOtaLifecycleFlow,
  createOtaLifecycleFlow,
  updateOtaLifecycleFlow,
  deleteOtaLifecycleFlow,
  getCellBroadcasts,
  getCellBroadcast,
  createCellBroadcast,
  updateCellBroadcast,
  deleteCellBroadcast,
  seedOtaAndCellBroadcastData,
  // Promotions
  getPromotions,
  getPromotion,
  getPromotionsByCampaign,
  createPromotion,
  updatePromotion,
  deletePromotion,
  // Promo Codes
  getPromoCodes,
  getPromoCodesByPromotion,
  getPromoCodeByCode,
  createPromoCode,
  bulkCreatePromoCodes,
  updatePromoCode,
  deletePromoCode,
  validatePromoCode,
  redeemPromoCode,
  getPromoCodeStats,
  // Git Instructions (Skills)
  getGitInstructions,
  getGitInstruction,
  createGitInstruction,
  updateGitInstruction,
  deleteGitInstruction,
  // User Subscriptions
  getUserSubscriptions,
  getUserSubscriptionsWithPlans,
  getUserSubscription,
  createUserSubscription,
  createUserSubscriptionWithOrder,
  updateUserSubscription,
  cancelUserSubscription,
  changeSubscriptionPlan,
  // AI Configurations
  getAiConfigurations,
  getAiConfiguration,
  createAiConfiguration,
  updateAiConfiguration,
  deleteAiConfiguration,
  // AI Agents
  getAiAgents,
  updateAiAgentMcpConfig,
  toggleAiAgent,
  seedAiAgents,
  // Lifecycle Configurations
  getLifecycleConfigurations,
  getLifecycleConfiguration,
  createLifecycleConfiguration,
  updateLifecycleConfiguration,
  deleteLifecycleConfiguration,
  getSubscriberLifecycleOverview,
  getSubscribersByState,
  getLifecycleEvents,
  getLifecycleStats,
  // Media assets
  createMediaAsset,
  getMediaAsset,
  updateMediaAsset,
  deleteMediaAsset,
  listMediaAssetsAdmin,
  listPublishedMediaAssets,
  findExpiredMediaAssets,
  // Service Profiles
  getServiceProfile,
  getServiceProfiles,
  getActiveServiceProfiles,
  getServiceProfileByCode,
  createServiceProfile,
  updateServiceProfile,
  setBrandServiceProfiles,
  getBrandServiceProfileIds,
  setContractServiceProfiles,
  getContractServiceProfileIds,
  getProfileIdsAllowedByBrandContracts,
  getPlanServiceProfileId,
  arePlansSameServiceProfile,
  getUserPreferencesData,
};

// ===== Help Search Analytics =====

async function logHelpSearch(data: InsertHelpSearchLog) {
  const [log] = await db.insert(helpSearchLogs).values(data).returning();
  return log;
}

async function rateHelpSearch(id: number, rating: number, aiAnswer?: string) {
  const [log] = await db.update(helpSearchLogs)
    .set({ rating, ...(aiAnswer !== undefined ? { aiAnswer } : {}) })
    .where(eq(helpSearchLogs.id, id))
    .returning();
  return log;
}

async function getHelpSearchAnalytics(days: number = 30) {
  const since = new Date();
  since.setDate(since.getDate() - days);

  const allLogs = await db.select()
    .from(helpSearchLogs)
    .where(gte(helpSearchLogs.createdAt, since))
    .orderBy(desc(helpSearchLogs.createdAt));

  const totalSearches = allLogs.length;
  const aiAnsweredCount = allLogs.filter(l => l.aiAnswered).length;

  // Top queries
  const queryCounts: Record<string, number> = {};
  for (const log of allLogs) {
    const normalized = log.query.toLowerCase().trim();
    queryCounts[normalized] = (queryCounts[normalized] || 0) + 1;
  }
  const topQueries = Object.entries(queryCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([query, count]) => ({ query, count }));

  // Zero-result searches
  const zeroResults = allLogs
    .filter(l => l.resultsCount === 0)
    .reduce((acc: Record<string, number>, l) => {
      const q = l.query.toLowerCase().trim();
      acc[q] = (acc[q] || 0) + 1;
      return acc;
    }, {});
  const zeroResultQueries = Object.entries(zeroResults)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([query, count]) => ({ query, count }));

  // Daily volume
  const dailyMap: Record<string, number> = {};
  for (const log of allLogs) {
    const day = log.createdAt!.toISOString().slice(0, 10);
    dailyMap[day] = (dailyMap[day] || 0) + 1;
  }
  const dailyVolume = Object.entries(dailyMap)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, count]) => ({ date, count }));

  // Language breakdown
  const langMap: Record<string, number> = {};
  for (const log of allLogs) {
    langMap[log.lang] = (langMap[log.lang] || 0) + 1;
  }

  // Rating stats
  const ratedLogs = allLogs.filter(l => l.rating !== null && l.rating !== undefined);
  const ratingCounts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let ratingSum = 0;
  for (const log of ratedLogs) {
    const r = log.rating!;
    ratingCounts[r] = (ratingCounts[r] || 0) + 1;
    ratingSum += r;
  }
  const avgRating = ratedLogs.length > 0 ? Math.round((ratingSum / ratedLogs.length) * 10) / 10 : null;
  const ratingResponseRate = totalSearches > 0 ? Math.round((ratedLogs.length / totalSearches) * 100) : 0;

  // Recent rated searches with AI answers (last 30 rated)
  const recentRated = allLogs
    .filter(l => l.rating !== null && l.rating !== undefined)
    .slice(0, 30)
    .map(l => ({
      id: l.id,
      query: l.query,
      lang: l.lang,
      rating: l.rating,
      aiAnswer: l.aiAnswer,
      aiAnswered: l.aiAnswered,
      resultsCount: l.resultsCount,
      createdAt: l.createdAt,
    }));

  // Recent searches (last 50)
  const recentSearches = allLogs.slice(0, 50).map(l => ({
    id: l.id,
    query: l.query,
    lang: l.lang,
    resultsCount: l.resultsCount,
    aiAnswered: l.aiAnswered,
    rating: l.rating,
    createdAt: l.createdAt,
  }));

  return {
    totalSearches,
    aiAnsweredCount,
    aiUsageRate: totalSearches > 0 ? Math.round((aiAnsweredCount / totalSearches) * 100) : 0,
    topQueries,
    zeroResultQueries,
    dailyVolume,
    langBreakdown: langMap,
    recentSearches,
    ratings: {
      totalRated: ratedLogs.length,
      avgRating,
      ratingResponseRate,
      distribution: ratingCounts,
    },
    recentRated,
  };
}

// ===== Notifications =====

async function getNotifications(userId: string) {
  return await db.select()
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.dismissedAt)))
    .orderBy(desc(notifications.createdAt));
}

export async function getAllNotificationsForUser(userId: string) {
  return await db.select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt));
}

async function getUnreadNotificationCount(userId: string): Promise<number> {
  const [result] = await db.select({ count: count() })
    .from(notifications)
    .where(and(
      eq(notifications.userId, userId),
      eq(notifications.isRead, false),
      isNull(notifications.dismissedAt)
    ));
  return result?.count || 0;
}

async function createNotification(data: InsertNotification): Promise<Notification> {
  const [notification] = await db.insert(notifications).values(data).returning();
  return notification;
}

async function markNotificationRead(id: string, userId: string) {
  const [notification] = await db.update(notifications)
    .set({ isRead: true })
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
    .returning();
  return notification;
}

async function markAllNotificationsRead(userId: string) {
  await db.update(notifications)
    .set({ isRead: true })
    .where(and(eq(notifications.userId, userId), isNull(notifications.dismissedAt)));
}

async function dismissNotification(id: string, userId: string) {
  const [notification] = await db.update(notifications)
    .set({ dismissedAt: new Date() })
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
    .returning();
  return notification;
}

async function deleteNotification(id: string, userId: string) {
  await db.delete(notifications)
    .where(and(eq(notifications.id, id), eq(notifications.userId, userId)));
}

async function ensureNotificationsForUser(userId: string) {
  const activeNotifs = await db.select({id:notifications.id}).from(notifications)
    .where(eq(notifications.userId, userId)).limit(1);

  if (activeNotifs.length > 0) return;

  const userPlans = await db.select()
    .from(plans)
    .where(eq(plans.userId, userId))
    .orderBy(desc(plans.createdAt))
    .limit(10);

  const notificationsToCreate: InsertNotification[] = [];

  for (const plan of userPlans) {
    if (plan.recurrence === "Subscription") {
      notificationsToCreate.push({
        userId,
        category: "bill_reminder",
        title: "Upcoming Bill Reminder",
        message: `Your "${plan.name}" plan renewal is coming up. Review your plan details and ensure your payment method is up to date.`,
        icon: "CreditCard",
        metadata: { planId: plan.id, planName: plan.name },
        isRead: false,
      });
    }

    const price = parseFloat(plan.price || "0");
    if (price > 0) {
      notificationsToCreate.push({
        userId,
        category: "financial_tip",
        title: "Plan Cost Optimization",
        message: `Your "${plan.name}" plan is $${price.toFixed(2)}/${plan.duration === "CalendarMonth" ? "mo" : plan.duration}. Consider reviewing usage patterns to ensure you're on the best plan.`,
        icon: "TrendingUp",
        metadata: { planId: plan.id, planName: plan.name, price },
        isRead: false,
      });
    }
  }

  const [spendingRecord] = await db.select()
    .from(userSpending)
    .where(eq(userSpending.userId, userId))
    .limit(1);

  if (spendingRecord) {
    const spent = parseFloat(spendingRecord.totalSpent || "0");
    const limit = parseFloat(spendingRecord.spendingLimit || "1000");
    const pct = (spent / limit) * 100;

    if (pct >= 75) {
      notificationsToCreate.push({
        userId,
        category: "usage_alert",
        title: "Spending Alert",
        message: `You've used ${pct.toFixed(0)}% of your $${limit.toLocaleString()} spending limit ($${spent.toLocaleString()} spent). Monitor your usage to avoid service interruptions.`,
        icon: "AlertTriangle",
        metadata: { spent, limit, percentUsed: pct },
        isRead: false,
      });
    }
  }

  if (userPlans.length === 0) {
    notificationsToCreate.push({
      userId,
      category: "financial_tip",
      title: "Get Started",
      message: "Welcome! Create your first telecom plan to start managing your wireless services. Our wizard makes it easy to configure data, voice, and SMS.",
      icon: "Lightbulb",
      metadata: { type: "onboarding" },
      isRead: false,
    });
  }

  notificationsToCreate.push({
    userId,
    category: "financial_tip",
    title: "Tax Optimization Tip",
    message: "Did you know telecom taxes vary by state? Use our Tax Management tool to estimate taxes before deploying plans, and factor them into your pricing strategy.",
    icon: "DollarSign",
    metadata: { type: "tax_tip" },
    isRead: false,
  });

  if (notificationsToCreate.length > 0) {
    await db.insert(notifications).values(notificationsToCreate);
  }
}

// ======================================
// User Profiles (CRM)
// ======================================
export async function deleteUser(id: string): Promise<boolean> {
  const [user] = await db.delete(users).where(eq(users.id, id)).returning();
  return !!user;
}

export async function getUserProfile(userId: string): Promise<UserProfile | undefined> {
  const [profile] = await db.select().from(userProfiles).where(eq(userProfiles.userId, userId));
  return profile;
}

export async function upsertUserProfile(data: InsertUserProfile): Promise<UserProfile> {
  const existing = await getUserProfile(data.userId);
  if (existing) {
    const [updated] = await db.update(userProfiles)
      .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(userProfiles.userId, data.userId))
      .returning();
    return updated;
  }
  const [created] = await db.insert(userProfiles).values(data).returning();
  return created;
}

// ======================================
// User Addresses
// ======================================
export async function getUserAddresses(userId: string): Promise<UserAddress[]> {
  return await db.select().from(userAddresses)
    .where(eq(userAddresses.userId, userId))
    .orderBy(desc(userAddresses.createdAt));
}

export async function createUserAddress(data: InsertUserAddress): Promise<UserAddress> {
  if (data.isPrimary) {
    await db.update(userAddresses)
      .set({ isPrimary: false })
      .where(and(eq(userAddresses.userId, data.userId), eq(userAddresses.addressType, data.addressType)));
  }
  const [created] = await db.insert(userAddresses).values(data).returning();
  return created;
}

export async function updateUserAddress(id: number, data: Partial<InsertUserAddress>): Promise<UserAddress> {
  if (data.isPrimary && data.userId && data.addressType) {
    await db.update(userAddresses)
      .set({ isPrimary: false })
      .where(and(eq(userAddresses.userId, data.userId), eq(userAddresses.addressType, data.addressType)));
  }
  const [updated] = await db.update(userAddresses)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(userAddresses.id, id))
    .returning();
  return updated;
}

export async function deleteUserAddress(id: number): Promise<void> {
  await db.delete(userAddresses).where(eq(userAddresses.id, id));
}

// ======================================
// User Preferences
// ======================================
export async function getUserPreferencesData(userId: string): Promise<UserPreferences | undefined> {
  const [prefs] = await db.select().from(userPreferences).where(eq(userPreferences.userId, userId));
  return prefs;
}

export async function upsertUserPreferences(data: InsertUserPreferences): Promise<UserPreferences> {
  const existing = await getUserPreferencesData(data.userId);
  if (existing) {
    const custom = data.customPreferences && typeof data.customPreferences === "object"
      ? { ...(data.customPreferences as Record<string, unknown>) } : undefined;
    if (custom) for (const key of ["communications", "voiceClone", "voiceAssistant", "acrCallHandlingRules"]) delete custom[key];
    const [updated] = await db.update(userPreferences)
      .set({ ...data,
        ...(custom ? { customPreferences: sql`
          ${JSON.stringify(custom)}::jsonb ||
          (SELECT COALESCE(jsonb_object_agg(key,value),'{}'::jsonb)
            FROM jsonb_each(COALESCE(${userPreferences.customPreferences},'{}'::jsonb))
            WHERE key IN ('communications','voiceClone','voiceAssistant','acrCallHandlingRules'))
        ` } : data.customPreferences !== undefined ? { customPreferences: sql`
          (SELECT COALESCE(jsonb_object_agg(key,value),'{}'::jsonb)
            FROM jsonb_each(COALESCE(${userPreferences.customPreferences},'{}'::jsonb))
            WHERE key IN ('communications','voiceClone','voiceAssistant','acrCallHandlingRules'))
        ` } : {}),
        updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(userPreferences.userId, data.userId))
      .returning();
    return updated;
  }
  const custom = data.customPreferences && typeof data.customPreferences === "object"
    ? { ...(data.customPreferences as Record<string, unknown>) } : undefined;
  if (custom) for (const key of ["communications", "voiceClone", "voiceAssistant", "acrCallHandlingRules"]) delete custom[key];
  const [created] = await db.insert(userPreferences).values({ ...data, ...(custom ? { customPreferences: custom } : {}) }).returning();
  return created;
}

// ======================================
// Support Tickets
// ======================================
function generateTicketNumber(): string {
  const prefix = "TKT";
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `${prefix}-${timestamp}-${random}`;
}

export async function getAllSupportTickets(filters?: {
  status?: string;
  priority?: string;
  category?: string;
  userId?: string;
  assignedTo?: string;
}): Promise<SupportTicket[]> {
  let query = db.select().from(supportTickets);
  const conditions = [];
  if (filters?.status) conditions.push(eq(supportTickets.status, filters.status));
  if (filters?.priority) conditions.push(eq(supportTickets.priority, filters.priority));
  if (filters?.category) conditions.push(eq(supportTickets.category, filters.category));
  if (filters?.userId) conditions.push(eq(supportTickets.userId, filters.userId));
  if (filters?.assignedTo) conditions.push(eq(supportTickets.assignedTo, filters.assignedTo));

  if (conditions.length > 0) {
    return await query.where(and(...conditions)).orderBy(desc(supportTickets.createdAt));
  }
  return await query.orderBy(desc(supportTickets.createdAt));
}

export async function getSupportTicket(id: number): Promise<SupportTicket | undefined> {
  const [ticket] = await db.select().from(supportTickets).where(eq(supportTickets.id, id));
  return ticket;
}

export async function getUserSupportTickets(userId: string): Promise<SupportTicket[]> {
  return await db.select().from(supportTickets)
    .where(eq(supportTickets.userId, userId))
    .orderBy(desc(supportTickets.createdAt));
}

export async function createSupportTicket(data: InsertSupportTicket): Promise<SupportTicket> {
  const ticketNumber = generateTicketNumber();
  const [ticket] = await db.insert(supportTickets)
    .values({ ...data, ticketNumber })
    .returning();
  if (ticket) return ticket;
  // neon-http can return an empty array from .returning() even though the
  // row was inserted — re-fetch by the unique ticket number.
  const [refetched] = await db.select().from(supportTickets)
    .where(eq(supportTickets.ticketNumber, ticketNumber))
    .limit(1);
  return refetched;
}

export async function updateSupportTicket(id: number, data: UpdateSupportTicket): Promise<SupportTicket> {
  const updateData: Record<string, any> = { ...data, updatedAt: sql`CURRENT_TIMESTAMP` };

  if (data.status === "resolved" || data.status === "closed") {
    const ticket = await getSupportTicket(id);
    if (ticket && !ticket.resolvedAt && data.status === "resolved") {
      updateData.resolvedAt = sql`CURRENT_TIMESTAMP`;
    }
    if (data.status === "closed") {
      updateData.closedAt = sql`CURRENT_TIMESTAMP`;
    }
  }

  const [updated] = await db.update(supportTickets)
    .set(updateData)
    .where(eq(supportTickets.id, id))
    .returning();
  return updated;
}

// ======================================
// Ticket Comments
// ======================================
export async function getTicketComments(ticketId: number): Promise<TicketComment[]> {
  return await db.select().from(ticketComments)
    .where(eq(ticketComments.ticketId, ticketId))
    .orderBy(ticketComments.createdAt);
}

export async function createTicketComment(data: InsertTicketComment): Promise<TicketComment> {
  const [comment] = await db.insert(ticketComments).values(data).returning();

  const ticket = await getSupportTicket(data.ticketId);
  if (ticket && !ticket.firstResponseAt) {
    await db.update(supportTickets)
      .set({ firstResponseAt: sql`CURRENT_TIMESTAMP`, updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(supportTickets.id, data.ticketId));
  }

  return comment;
}

// ======================================
// Support Ticket KPIs / Stats
// ======================================
export async function getSupportTicketStats() {
  const allTickets = await db.select().from(supportTickets);

  const total = allTickets.length;
  const open = allTickets.filter(t => t.status === "open").length;
  const inProgress = allTickets.filter(t => t.status === "in_progress").length;
  const waitingOnCustomer = allTickets.filter(t => t.status === "waiting_on_customer").length;
  const resolved = allTickets.filter(t => t.status === "resolved").length;
  const closed = allTickets.filter(t => t.status === "closed").length;

  const byPriority = {
    low: allTickets.filter(t => t.priority === "low").length,
    medium: allTickets.filter(t => t.priority === "medium").length,
    high: allTickets.filter(t => t.priority === "high").length,
    urgent: allTickets.filter(t => t.priority === "urgent").length,
  };

  const byCategory: Record<string, number> = {};
  allTickets.forEach(t => {
    byCategory[t.category] = (byCategory[t.category] || 0) + 1;
  });

  const resolvedTickets = allTickets.filter(t => t.resolvedAt && t.createdAt);
  let avgResolutionTimeHours = 0;
  if (resolvedTickets.length > 0) {
    const totalMs = resolvedTickets.reduce((sum, t) => {
      return sum + (new Date(t.resolvedAt!).getTime() - new Date(t.createdAt!).getTime());
    }, 0);
    avgResolutionTimeHours = Math.round(totalMs / resolvedTickets.length / (1000 * 60 * 60) * 10) / 10;
  }

  const now = new Date();
  const slaBreached = allTickets.filter(t =>
    t.slaDeadline && new Date(t.slaDeadline) < now && t.status !== "resolved" && t.status !== "closed"
  ).length;

  const last7Days = allTickets.filter(t =>
    t.createdAt && new Date(t.createdAt) > new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
  ).length;
  const last30Days = allTickets.filter(t =>
    t.createdAt && new Date(t.createdAt) > new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
  ).length;

  const recentTickets = allTickets
    .sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime())
    .slice(0, 10);

  return {
    total,
    open,
    inProgress,
    waitingOnCustomer,
    resolved,
    closed,
    byPriority,
    byCategory,
    avgResolutionTimeHours,
    slaBreached,
    last7Days,
    last30Days,
    recentTickets,
  };
}

// ======================================
// Scheduled Outbound Calls (subscriber Advanced Routing)
// ======================================
// neon-http misparses timestamp columns (reads them as null) through the
// drizzle select path, so scheduled-call reads go through raw SQL with
// ::text casts and are mapped back to ISO strings manually.
function mapScheduledCallRow(r: any): ScheduledOutboundCall {
  return {
    id: Number(r.id),
    userId: r.user_id,
    recipient: r.recipient,
    scheduledAt: r.scheduled_at ? new Date(r.scheduled_at.replace(" ", "T") + "Z") : null,
    purpose: r.purpose ?? null,
    recurrence: r.recurrence,
    status: r.status,
    createdAt: r.created_at ? new Date(r.created_at.replace(" ", "T") + "Z") : null,
  } as ScheduledOutboundCall;
}

export async function getScheduledOutboundCalls(userId: string): Promise<ScheduledOutboundCall[]> {
  const result = await db.execute(sql`
    SELECT id, user_id, recipient, scheduled_at::text AS scheduled_at, purpose,
           recurrence, status, created_at::text AS created_at
    FROM scheduled_outbound_calls
    WHERE user_id = ${userId}
    ORDER BY scheduled_at DESC
  `);
  return (result.rows as any[]).map(mapScheduledCallRow);
}

export async function createScheduledOutboundCall(
  data: InsertScheduledOutboundCall,
): Promise<ScheduledOutboundCall> {
  const result = await db.execute(sql`
    INSERT INTO scheduled_outbound_calls (user_id, recipient, scheduled_at, purpose, recurrence, status)
    VALUES (${data.userId}, ${data.recipient}, ${data.scheduledAt instanceof Date ? data.scheduledAt.toISOString() : data.scheduledAt},
            ${data.purpose ?? sql`NULL`}, ${data.recurrence ?? "none"}, ${data.status ?? "scheduled"})
    RETURNING id, user_id, recipient, scheduled_at::text AS scheduled_at, purpose,
              recurrence, status, created_at::text AS created_at
  `);
  const row = (result.rows as any[])[0];
  if (row) return mapScheduledCallRow(row);
  // neon-http can return an empty RETURNING set even on a successful insert;
  // re-fetch the newest row for this user instead of trusting the result.
  const rows = await getScheduledOutboundCalls(data.userId);
  const newest = rows.sort((a, b) => b.id - a.id)[0];
  if (!newest) throw new Error("Failed to create scheduled call");
  return newest;
}

export async function cancelScheduledOutboundCall(
  userId: string,
  id: number,
): Promise<ScheduledOutboundCall | undefined> {
  await db
    .update(scheduledOutboundCalls)
    .set({ status: "cancelled" })
    .where(and(eq(scheduledOutboundCalls.id, id), eq(scheduledOutboundCalls.userId, userId)));
  const result = await db.execute(sql`
    SELECT id, user_id, recipient, scheduled_at::text AS scheduled_at, purpose,
           recurrence, status, created_at::text AS created_at
    FROM scheduled_outbound_calls
    WHERE id = ${id} AND user_id = ${userId}
  `);
  const row = (result.rows as any[])[0];
  return row ? mapScheduledCallRow(row) : undefined;
}

// ======================================
// User Subscriptions
// ======================================
export async function getUserSubscriptions(
  userId: string,
  options: { database?: any } = {},
): Promise<UserSubscription[]> {
  const database = options.database ?? db;
  return database.select().from(userSubscriptions).where(eq(userSubscriptions.userId, userId));
}

export type EnrichedUserSubscription = UserSubscription & {
  effectiveExpiresAt: string | null;
  planName: string | null;
  planPrice: string | null;
  planCurrency: string | null;
  planClass: string | null;
  recurrence: string | null;
  duration: string | null;
  hasCurrentOxioLine: boolean;
  generalDataAmount: number | null;
  generalDataUnit: string | null;
};

export async function getUserSubscriptionsWithPlans(userId: string): Promise<EnrichedUserSubscription[]> {
  const rows = await db
    .select({
      subscription: userSubscriptions,
      // neon-http misparses timestamp VALUES on read (Invalid Date); recover
      // the ones the subscriber UI displays via ::text casts (Task #689).
      activatedAtText: sql<string | null>`${userSubscriptions.activatedAt}::text`,
      expiresAtText: sql<string | null>`${userSubscriptions.expiresAt}::text`,
      billingCycleEndText: sql<string | null>`${userSubscriptions.billingCycleEnd}::text`,
      plan: {
        name: plans.name,
        price: plans.price,
        currency: plans.currency,
        planClass: plans.planClass,
        recurrence: plans.recurrence,
        duration: plans.duration,
        generalDataAmount: plans.generalDataAmount,
        generalDataUnit: plans.generalDataUnit,
      },
    })
    .from(userSubscriptions)
    .leftJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(eq(userSubscriptions.userId, userId));

  // EMBEDDED eSIM lines are provisioned per user (one user = one line) and the
  // phone number / ICCID are denormalized onto the user record by the Dot line
  // create/refresh flow. Fall back to those when a subscription row has not had
  // its own msisdn/iccid populated, so the home page shows the live eSIM info.
  const user = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, userId) });
  // Task #655: only fall back to the user's denormalized line fields when they
  // belong to the current Dot environment (never archived/stale-env values).
  const { getEnvSafeUserLineFields } = await import("./oxio-line-fields");
  const safeLine = user ? await getEnvSafeUserLineFields(user) : null;
  const currentLineSubscriptionIds = new Set(
    (
      await db
        .select({ subscriptionId: oxioLines.subscriptionId })
        .from(oxioLines)
        .where(and(
          eq(oxioLines.userId, userId),
          isNull(oxioLines.archivedAt),
          eq(oxioLines.oxioEnvironment, (await import("./oxio-client")).getOxioConfig().environment),
        ))
    ).flatMap((line) => line.subscriptionId == null ? [] : [line.subscriptionId]),
  );

  const parseTs = (t: string | null): Date | null =>
    t ? new Date(t.replace(" ", "T") + (/(Z|[+-]\d\d(:?\d\d)?)$/.test(t) ? "" : "Z")) : null;

  const { getTopUpDisplayValidity } = await import("./subscription-display-validity");
  const topUpValidity = rows.length
    ? await getTopUpDisplayValidity(userId, (await import("./oxio-client")).getOxioConfig().environment)
    : new Map<number, string>();

  return rows.map((row) => ({
    ...row.subscription,
    effectiveExpiresAt: topUpValidity.get(row.subscription.id) ?? null,
    activatedAt: parseTs(row.activatedAtText),
    expiresAt: parseTs(row.expiresAtText),
    billingCycleEnd: parseTs(row.billingCycleEndText),
    msisdn: row.subscription.msisdn || safeLine?.phoneNumber || null,
    iccid: row.subscription.iccid || safeLine?.iccid || null,
    planName: row.plan?.name ?? null,
    planPrice: row.plan?.price ?? null,
    planCurrency: row.plan?.currency ?? null,
    planClass: row.plan?.planClass ?? null,
    recurrence: row.plan?.recurrence ?? null,
    duration: row.plan?.duration ?? null,
    hasCurrentOxioLine: currentLineSubscriptionIds.has(row.subscription.id),
    generalDataAmount: row.plan?.generalDataAmount ?? null,
    generalDataUnit: row.plan?.generalDataUnit ?? null,
  }));
}

export async function getUserSubscription(id: number): Promise<UserSubscription | undefined> {
  const [sub] = await db.select().from(userSubscriptions).where(eq(userSubscriptions.id, id));
  return sub;
}

async function insertUserSubscriptionWithReadinessTx(
  tx: any,
  data: InsertUserSubscription,
  environment: "staging" | "production",
): Promise<UserSubscription> {
  // Keep the plan row and all catalog policy rows stable through the
  // readiness decision and subscription write. The order created by the
  // caller must never be based on a stale preflight read.
  await tx.execute(sql`SELECT id FROM plans WHERE id=${data.planId} FOR SHARE`);
  const { assertPlanPublishable } = await import("./catalog-readiness");
  await assertPlanPublishable(
    data.planId,
    environment,
    { database: tx, publicationCandidate: false },
  );
  // Task #659 — activated_at has a defaultNow() in the schema, but a
  // subscription in "created" state must persist activatedAt = SQL NULL so
  // transitionSubscriptionState(..., "active") can stamp the REAL activation
  // time later. We cannot bind a parameterized null timestamp on neon-http
  // (it is coerced to "" → `invalid input syntax for type timestamp`), so:
  // strip the null from the insert values, then explicitly null the column
  // with raw SQL right after the insert.
  const wantsNullActivatedAt = "activatedAt" in data && data.activatedAt == null;
  const values = { ...data };
  if (wantsNullActivatedAt) delete (values as Record<string, unknown>).activatedAt;
  const inserted = await tx.insert(userSubscriptions).values(values).returning();
  let created = inserted[0];
  if (!created) {
    // neon-http can return [] from RETURNING even though the row WAS inserted
    // (driver swallows null `fields`). Re-fetch by the active-plan unique key
    // (user_id, plan_id, status <> 'cancelled') instead of trusting [0].
    const refetched = await tx
      .select()
      .from(userSubscriptions)
      .where(
        and(
          eq(userSubscriptions.userId, data.userId),
          eq(userSubscriptions.planId, data.planId),
          ne(userSubscriptions.status, "cancelled"),
        ),
      )
      .orderBy(desc(userSubscriptions.id))
      .limit(1);
    created = refetched[0];
  }
  if (!created) throw new Error("Subscription insert did not return a row");
  if (wantsNullActivatedAt) {
    await tx.execute(sql`UPDATE user_subscriptions SET activated_at = NULL WHERE id = ${created.id}`);
    created = { ...created, activatedAt: null };
  }
  return created;
}
export async function createUserSubscription(
  data: InsertUserSubscription,
  environment: "staging" | "production" = getRuntimeCatalogEnvironment(),
): Promise<UserSubscription> {
  const reportingOccurredAt = new Date();
  if (data.status === "active") {
    throw new Error("Subscriptions must activate through transitionSubscriptionState");
  }
  // Network slice group binding enforcement (Task #184).
  // If the plan has a slice with group bindings, the subscriber must be in
  // one of the permitted groups. Throws SLICE_GROUP_NOT_ALLOWED on violation.
  if (data.userId && data.planId) {
    await assertUserAllowedOnPlanSlice(data.userId, data.planId);
  }
  const sub = await transactionDb.transaction((tx) =>
    insertUserSubscriptionWithReadinessTx(tx, data, environment));
  // Capture after the canonical write but before returning. Reporting failures
  // are isolated, while a successful request cannot exit with capture pending.
  try {
    const { captureSubscriptionCreated } = await import("./reporting-capture");
    await captureSubscriptionCreated({
      ...sub,
      createdAt: sub.createdAt ?? reportingOccurredAt,
    });
  } catch (err) {
    console.error("[reporting] subscription capture failed:", err);
  }
  return sub;
}

export async function createUserSubscriptionWithOrder(
  data: InsertUserSubscription,
  options: {
    /**
     * Lets the subscription/order/event writer participate in the caller's
     * durable fulfillment transaction.  A caller that supplies this handle
     * owns the commit boundary and therefore also owns after-commit effects.
     */
    database?: any;
    environment?: "staging" | "production";
    actorId: string;
    actorRole: string;
    source: string;
    orderType?: string;
    /** A fulfillment-backed order is acknowledged, never locally completed. */
    orderStatus?: string;
    orderMetadata?: Record<string, any>;
    orderProvenance?: OrderPaymentProvenance;
  },
): Promise<{
  subscription: UserSubscription;
  event: SubscriptionEvent;
  order: Order;
}> {
  if (data.status === "active") {
    throw new Error("Subscriptions must activate through transitionSubscriptionState");
  }
  if (data.userId && data.planId) {
    await assertUserAllowedOnPlanSlice(data.userId, data.planId, {
      database: options.database,
    });
  }
  const environment = options.environment ?? getRuntimeCatalogEnvironment();
  const reportingOccurredAt = new Date();
  const write = async (tx: any) => {
    const subscription = await insertUserSubscriptionWithReadinessTx(tx, data, environment);
    const [event] = await tx.insert(subscriptionEvents).values({
      subscriptionId: subscription.id,
      userId: subscription.userId,
      eventType: "subscription_created",
      fromState: null,
      toState: subscription.status,
      actorId: options.actorId,
      actorRole: options.actorRole,
      metadata: options.orderMetadata ?? {},
    }).returning();
    if (!event) throw new Error("Subscription event insert did not return a row");
    const orderNumber = await generateOrderNumber({ database: tx });
    const orderData = withOrderPaymentProvenance(
      {
        orderNumber,
        userId: subscription.userId,
        subscriptionId: subscription.id,
        planId: subscription.planId,
        orderType: options.orderType ?? "subscription_created",
        status: options.orderStatus ?? "completed",
        source: options.source,
        actorId: options.actorId,
        actorRole: options.actorRole,
        newState: subscription.status,
        metadata: options.orderMetadata ?? {},
        completedAt: options.orderStatus && options.orderStatus !== "completed" ? null : new Date(),
      },
      options.orderProvenance,
    );
    const [order] = await tx.insert(orders).values(orderData).returning();
    if (!order) throw new Error("Order insert did not return a row");
    return { subscription, event, order };
  };
  const result = options.database
    ? await write(options.database)
    : await transactionDb.transaction(write);
  // Do not emit an externally visible reporting side effect before a caller's
  // supplied transaction commits.  The atomic subscription-create boundary
  // invokes this explicitly after its commit instead.
  if (!options.database) await captureSubscriptionCreatedAfterCommit(
    result.subscription,
    reportingOccurredAt,
  );
  return result;
}

/**
 * Reporting is deliberately an after-commit effect.  It remains best-effort,
 * but keeping it here makes callers that share a transaction explicit about
 * when the durable subscription/order boundary has actually committed.
 */
export async function captureSubscriptionCreatedAfterCommit(
  subscription: UserSubscription,
  reportingOccurredAt = new Date(),
): Promise<void> {
  try {
    const { captureSubscriptionCreated } = await import("./reporting-capture");
    await captureSubscriptionCreated({
      ...subscription,
      createdAt: subscription.createdAt ?? reportingOccurredAt,
    });
  } catch (err) {
    console.error("[reporting] subscription capture failed:", err);
  }
}

/** Finds the local lifecycle order linked to a pre-existing subscription. */
export async function getSubscriptionCreatedOrder(
  subscriptionId: number,
  options: { database?: any } = {},
): Promise<Order | undefined> {
  const database = options.database ?? db;
  const [order] = await database.select().from(orders).where(and(
    eq(orders.subscriptionId, subscriptionId),
    eq(orders.orderType, "subscription_created"),
  )).orderBy(desc(orders.id)).limit(1);
  return order;
}
export async function updateUserSubscription(id: number, data: Partial<InsertUserSubscription>): Promise<UserSubscription> {
  const lifecycleFields = ["status", "planId", "userId"] as const;
  const attemptedLifecycleChange = lifecycleFields.find((field) => data[field] !== undefined);
  if (attemptedLifecycleChange) {
    throw new Error(
      `Direct subscription ${attemptedLifecycleChange} updates are not supported; use the dedicated lifecycle or plan transition API`,
    );
  }
  const updates: any = { ...data, updatedAt: sql`CURRENT_TIMESTAMP` };
  if (data.status === "cancelled" && data.cancelledAt === undefined) {
    updates.cancelledAt = sql`CURRENT_TIMESTAMP`;
  }
  const [sub] = await db.update(userSubscriptions)
    .set(updates)
    .where(eq(userSubscriptions.id, id))
    .returning();
  return sub;
}

export async function cancelUserSubscription(id: number): Promise<UserSubscription> {
  const [sub] = await db.update(userSubscriptions)
    .set({ status: "cancelled", cancelledAt: sql`CURRENT_TIMESTAMP`, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(userSubscriptions.id, id))
    .returning();
  return sub;
}

/**
 * Usage imported from the carrier is scoped to the canonical line, not the
 * subscription's mutable phone number.  A replacement line therefore starts
 * with an isolated history, while legacy application-created rows (provider
 * NULL) remain available and are not deleted.
 */
interface CanonicalUsageLine {
  lineId: string;
  lineKey: string;
}
export async function getUserUsageRecords(userId: string, subscriptionId?: number): Promise<UsageRecord[]> {
  const { environment } = (await import("./oxio-client")).getOxioConfig();
  if (subscriptionId) {
    const line = await getCanonicalUsageLine(userId, subscriptionId, environment);
    return db.select().from(usageRecords)
      .where(and(
        eq(usageRecords.userId, userId),
        eq(usageRecords.subscriptionId, subscriptionId),
        canonicalUsageRecordScope(environment, line?.lineKey ?? null),
      ))
      .orderBy(desc(usageRecords.createdAt));
  }
  return db.select().from(usageRecords)
    .where(and(
      eq(usageRecords.userId, userId),
      or(
        isNull(usageRecords.provider),
        and(
          eq(usageRecords.provider, "oxio"),
          eq(usageRecords.providerEnvironment, environment),
          sql`NOT ${retiredReportPayloadPredicate()}`,
        ),
      ),
    ))
    .orderBy(desc(usageRecords.createdAt));
}

export async function createUsageRecord(data: InsertUsageRecord): Promise<UsageRecord> {
  const [record] = await db.insert(usageRecords).values(data).returning();
  return record;
}

export async function getUsageSummary(userId: string, subscriptionId: number) {
  const { environment } = (await import("./oxio-client")).getOxioConfig();
  const subscription = await getUserSubscription(subscriptionId);
  const plan = subscription ? await getPlan(subscription.planId) : undefined;
  const dataUnit = plan?.generalDataUnit || "GB";
  const { convertDataUsageAmount } = await import("./usage-units");
  const line = await getCanonicalUsageLine(userId, subscriptionId, environment);
  // A successful direct response can legitimately contain no rows. In that
  // case direct_success_at is the observation that data usage was zero;
  // legacy/import last_success_at is audit evidence only and cannot imply a
  // direct zero. Scope the checkpoint to the exact line selected above so a
  // replacement line cannot leak its observation into the new line's history.
  const checkpointRows = line
    ? await db
      .select({ directSuccessAt: sql<string | null>`${usageSyncCheckpoints.directSuccessAt}::text` })
      .from(usageSyncCheckpoints)
      .where(and(
        eq(usageSyncCheckpoints.provider, "oxio"),
        eq(usageSyncCheckpoints.providerEnvironment, environment),
        eq(usageSyncCheckpoints.userId, userId),
        eq(usageSyncCheckpoints.subscriptionId, subscriptionId),
        eq(usageSyncCheckpoints.providerLineId, line.lineId),
      ))
      .limit(1)
    : [];
  const records = await db.select().from(usageRecords)
    .where(and(
      eq(usageRecords.userId, userId),
      eq(usageRecords.subscriptionId, subscriptionId),
      canonicalUsageRecordScope(environment, line?.lineKey ?? null),
    ));

  const dataUsed = records
    .filter(r => r.recordType === "data")
    .reduce((sum, r) => sum + convertDataUsageAmount(parseFloat(r.amount), r.unit, dataUnit), 0);
  const dataRecords = records.filter(r => r.recordType === "data");
  const voiceRecords = records.filter(r => r.recordType === "voice");
  const smsRecords = records.filter(r => r.recordType === "sms");
  const dataObserved = dataRecords.length > 0 || checkpointRows[0]?.directSuccessAt != null;
  const voiceObserved = voiceRecords.length > 0;
  const smsObserved = smsRecords.length > 0;
  // A local allowance (including zero) is not carrier consumption evidence.
  const dataAvailable = dataObserved;
  const voiceAvailable = voiceObserved;
  const smsAvailable = smsObserved;
  const voiceUsed = voiceRecords.reduce((sum, r) => sum + parseFloat(r.amount), 0);
  const smsUsed = smsRecords.reduce((sum, r) => sum + parseFloat(r.amount), 0);

  return {
    dataUsed,
    dataUnit,
    voiceUsed,
    smsUsed,
    totalRecords: records.length,
    dataObserved,
    voiceObserved,
    smsObserved,
    dataAvailable,
    voiceAvailable,
    smsAvailable,
  };
}

// ======================================
// Payments
// ======================================
export async function getUserPayments(userId: string): Promise<Payment[]> {
  return db.select().from(payments)
    .where(eq(payments.userId, userId))
    .orderBy(desc(payments.createdAt));
}

export async function createPayment(data: InsertPayment): Promise<Payment> {
  const reportingOccurredAt = new Date();
  const [payment] = await db.insert(payments).values(data).returning();
  if (payment) {
    try {
      const { captureCompletedPayment } = await import("./reporting-capture");
      await captureCompletedPayment({
        ...payment,
        paidAt: payment.paidAt ?? data.paidAt ?? reportingOccurredAt,
        createdAt: payment.createdAt ?? reportingOccurredAt,
      });
    } catch (err) {
      console.error("[reporting] completed-payment capture failed:", err);
    }
  }
  return payment;
}

export async function getPayment(id: number): Promise<Payment | undefined> {
  const [payment] = await db.select().from(payments).where(eq(payments.id, id));
  return payment;
}

// ======================================
// Payment Methods
// ======================================
export async function getUserPaymentMethods(userId: string): Promise<PaymentMethod[]> {
  return db.select().from(paymentMethods)
    .where(eq(paymentMethods.userId, userId))
    .orderBy(desc(paymentMethods.createdAt));
}

export async function getPaymentMethod(id: number): Promise<PaymentMethod | undefined> {
  const [method] = await db.select().from(paymentMethods).where(eq(paymentMethods.id, id));
  return method;
}

export async function createPaymentMethod(data: InsertPaymentMethod): Promise<PaymentMethod> {
  if (data.isDefault) {
    await db.update(paymentMethods)
      .set({ isDefault: false })
      .where(eq(paymentMethods.userId, data.userId));
  }
  const [method] = await db.insert(paymentMethods).values(data).returning();
  return method;
}

export async function updatePaymentMethod(id: number, userId: string, data: Partial<InsertPaymentMethod>): Promise<PaymentMethod | undefined> {
  const existing = await getPaymentMethod(id);
  if (!existing || existing.userId !== userId) return undefined;

  const { userId: _ignore, ...safeData } = data;

  if (safeData.isDefault) {
    await db.update(paymentMethods)
      .set({ isDefault: false })
      .where(eq(paymentMethods.userId, userId));
  }
  const [method] = await db.update(paymentMethods).set(safeData).where(eq(paymentMethods.id, id)).returning();
  return method;
}

export async function deletePaymentMethod(id: number, userId: string): Promise<boolean> {
  const existing = await getPaymentMethod(id);
  if (!existing || existing.userId !== userId) return false;
  await db.delete(paymentMethods).where(eq(paymentMethods.id, id));
  return true;
}

// ======================================
// Invoices & Statements
// ======================================
export async function getUserInvoices(userId: string, type?: string): Promise<Invoice[]> {
  if (type) {
    return db.select().from(invoices)
      .where(and(eq(invoices.userId, userId), eq(invoices.type, type)))
      .orderBy(desc(invoices.createdAt));
  }
  return db.select().from(invoices)
    .where(eq(invoices.userId, userId))
    .orderBy(desc(invoices.createdAt));
}

export async function getInvoice(id: number): Promise<Invoice | undefined> {
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, id));
  return invoice;
}

export async function createInvoice(data: InsertInvoice): Promise<Invoice> {
  const [invoice] = await db.insert(invoices).values(data).returning();
  return invoice;
}

export async function updateInvoice(id: number, data: Partial<InsertInvoice>): Promise<Invoice> {
  const [invoice] = await db.update(invoices)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(invoices.id, id))
    .returning();
  return invoice;
}

export async function sendInvoice(id: number): Promise<Invoice> {
  const [invoice] = await db.update(invoices)
    .set({ status: "sent", sentAt: sql`CURRENT_TIMESTAMP`, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(invoices.id, id))
    .returning();
  return invoice;
}

export async function generateInvoiceNumber(): Promise<string> {
  const date = new Date();
  const prefix = `INV-${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}`;
  const existing = await db.select().from(invoices)
    .where(sql`invoice_number LIKE ${prefix + '%'}`);
  const num = existing.length + 1;
  return `${prefix}-${String(num).padStart(4, '0')}`;
}

export async function generateStatementNumber(): Promise<string> {
  const date = new Date();
  const prefix = `STM-${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}`;
  const existing = await db.select().from(invoices)
    .where(sql`invoice_number LIKE ${prefix + '%'}`);
  const num = existing.length + 1;
  return `${prefix}-${String(num).padStart(4, '0')}`;
}

// ======================================
// Privacy Requests (Leave & Privacy Manager)
// ======================================
export async function getPrivacyRequests(filters?: { status?: string; requestType?: string }): Promise<PrivacyRequest[]> {
  const conditions = [];
  if (filters?.status) conditions.push(eq(privacyRequests.status, filters.status));
  if (filters?.requestType) conditions.push(eq(privacyRequests.requestType, filters.requestType));

  if (conditions.length > 0) {
    return await db.select().from(privacyRequests)
      .where(and(...conditions))
      .orderBy(desc(privacyRequests.createdAt));
  }
  return await db.select().from(privacyRequests).orderBy(desc(privacyRequests.createdAt));
}

export async function getPrivacyRequest(id: number): Promise<PrivacyRequest | undefined> {
  const [request] = await db.select().from(privacyRequests).where(eq(privacyRequests.id, id));
  return request;
}

export async function createPrivacyRequest(data: InsertPrivacyRequest): Promise<PrivacyRequest> {
  const [request] = await db.insert(privacyRequests).values(data).returning();
  return request;
}

export async function updatePrivacyRequest(id: number, data: Partial<PrivacyRequest>): Promise<PrivacyRequest> {
  const [request] = await db.update(privacyRequests)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(privacyRequests.id, id))
    .returning();
  return request;
}

export async function getPrivacyRequestStats() {
  const allRequests = await db.select().from(privacyRequests);
  const pending = allRequests.filter(r => r.status === 'pending').length;
  const approved = allRequests.filter(r => r.status === 'approved').length;
  const processing = allRequests.filter(r => r.status === 'processing').length;
  const completed = allRequests.filter(r => r.status === 'completed').length;
  const rejected = allRequests.filter(r => r.status === 'rejected').length;

  const deletionRequests = allRequests.filter(r => r.requestType === 'account_deletion').length;
  const optOutRequests = allRequests.filter(r => r.requestType === 'data_opt_out' || r.requestType === 'marketing_opt_out').length;

  const completedRequests = allRequests.filter(r => r.completedAt && r.createdAt);
  let avgProcessingDays = 0;
  if (completedRequests.length > 0) {
    const totalDays = completedRequests.reduce((sum, r) => {
      const created = new Date(r.createdAt!).getTime();
      const completed = new Date(r.completedAt!).getTime();
      return sum + (completed - created) / (1000 * 60 * 60 * 24);
    }, 0);
    avgProcessingDays = Math.round((totalDays / completedRequests.length) * 10) / 10;
  }

  return { total: allRequests.length, pending, approved, processing, completed, rejected, deletionRequests, optOutRequests, avgProcessingDays };
}

export async function processAccountDeletion(userId: string, processedById: string, retentionPolicy: string = 'minimal'): Promise<{
  anonymized: boolean;
  subscriptionsCancelled: number;
  logsDeleted: { apiLogs: number; activityLogs: number };
  dataRetained: object;
}> {
  const anonymizedEmail = `departed-${Date.now()}@anonymized.local`;
  const anonymizedName = `Departed User`;

  const [updatedUser] = await db.update(users)
    .set({
      email: anonymizedEmail,
      name: anonymizedName,
      profileImage: null,
      role: 'departed',
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(eq(users.id, userId))
    .returning();

  const profile = await getUserProfile(userId);
  if (profile) {
    await db.update(userProfiles)
      .set({
        phone: null,
        secondaryEmail: null,
        dateOfBirth: null,
        company: null,
        jobTitle: null,
        notes: 'Account departed - data anonymized',
        externalCrmId: null,
        externalSource: null,
        tags: ['departed'],
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(eq(userProfiles.userId, userId));
  }

  await db.delete(userAddresses).where(eq(userAddresses.userId, userId));

  const subResult = await db.update(userSubscriptions)
    .set({ status: 'cancelled', cancelledAt: sql`CURRENT_TIMESTAMP`, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(and(eq(userSubscriptions.userId, userId), sql`${userSubscriptions.status} != 'cancelled'`));

  const apiLogResult = await db.delete(apiCallLogs).where(eq(apiCallLogs.userId, userId));
  const activityLogResult = await db.delete(userActivityLogs).where(eq(userActivityLogs.userId, userId));

  return {
    anonymized: true,
    subscriptionsCancelled: subResult.rowCount || 0,
    logsDeleted: {
      apiLogs: apiLogResult.rowCount || 0,
      activityLogs: activityLogResult.rowCount || 0,
    },
    dataRetained: {
      userId: updatedUser.id,
      email: anonymizedEmail,
      role: 'departed',
      createdAt: updatedUser.createdAt,
      retentionPolicy,
    },
  };
}

export async function processOptOut(userId: string, optOutType: string): Promise<{ updated: boolean }> {
  const existing = await getUserPreferencesData(userId);
  if (existing) {
    const updates: any = { updatedAt: sql`CURRENT_TIMESTAMP` };
    if (optOutType === 'marketing_opt_out') {
      updates.emailNotifications = false;
      updates.smsNotifications = false;
      updates.pushNotifications = false;
    }
    if (optOutType === 'data_opt_out') {
      updates.emailNotifications = false;
      updates.smsNotifications = false;
      updates.pushNotifications = false;
    }
    await db.update(userPreferences).set(updates).where(eq(userPreferences.userId, userId));
  } else {
    await db.insert(userPreferences).values({
      userId,
      emailNotifications: false,
      smsNotifications: false,
      pushNotifications: false,
    });
  }
  return { updated: true };
}

// ===== Device Intelligence - Device History =====

async function getDeviceHistoryByUser(userId: string): Promise<DeviceHistory[]> {
  return await db.select().from(deviceHistory)
    .where(eq(deviceHistory.userId, userId))
    .orderBy(desc(deviceHistory.firstSeenAt));
}

async function getDeviceHistory(id: number): Promise<DeviceHistory | undefined> {
  const [record] = await db.select().from(deviceHistory).where(eq(deviceHistory.id, id));
  return record;
}

async function getActiveDevicesByUser(userId: string): Promise<DeviceHistory[]> {
  return await db.select().from(deviceHistory)
    .where(and(eq(deviceHistory.userId, userId), eq(deviceHistory.status, 'active')))
    .orderBy(desc(deviceHistory.firstSeenAt));
}

function normalizeDeviceMake(make?: string | null, model?: string | null): string | null | undefined {
  const raw = (make ?? "").trim();
  const modelText = (model ?? "").trim();
  if (!raw && /^pixel\s*\d+/i.test(modelText)) return "Google";
  return raw || (make === null ? null : undefined);
}

function normalizeDeviceModel(make?: string | null, model?: string | null): string | null | undefined {
  const raw = (model ?? "").trim();
  const makeText = (make ?? "").trim().toLowerCase();
  if (/^pixel\s*10(\s|$)/i.test(raw)) return "Pixel 10";
  if (makeText === "google" && /^pixel\s*10(\s|$)/i.test(raw)) return "Pixel 10";
  return raw || (model === null ? null : undefined);
}

async function createDeviceHistory(data: InsertDeviceHistory): Promise<DeviceHistory> {
  const reportingOccurredAt = new Date();
  const [record] = await db.insert(deviceHistory).values({
    ...data,
    firstSeenAt: data.firstSeenAt ?? reportingOccurredAt,
    make: normalizeDeviceMake(data.make, data.model),
    model: normalizeDeviceModel(data.make, data.model),
  }).returning();
  if (record) {
    try {
      const { captureDeviceRecord } = await import("./reporting-capture");
      await captureDeviceRecord(
        {
          ...record,
          firstSeenAt: record.firstSeenAt ?? data.firstSeenAt ?? reportingOccurredAt,
        },
        "device_line_pair",
      );
    } catch (err) {
      console.error("[reporting] device pairing capture failed:", err);
    }
  }
  return record;
}

function normalizeSubscriptionId(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return parseInt(value, 10);
  return undefined;
}

async function updateDeviceHistory(id: number, data: Partial<InsertDeviceHistory>): Promise<DeviceHistory | undefined> {
  // neon-http quirk: a param-null mixed with raw SQL (CURRENT_TIMESTAMP below)
  // gets coerced to "" which is invalid for the integer subscription_id column.
  // Send raw NULL when clearing, and only send numbers otherwise.
  const normalizedSub = normalizeSubscriptionId(data.subscriptionId);
  const before = (data.imei !== undefined || data.subscriptionId !== undefined)
    ? await db.select({ imei: deviceHistory.imei, subscriptionId: deviceHistory.subscriptionId }).from(deviceHistory).where(eq(deviceHistory.id, id)).limit(1)
    : [];
  const reportingOccurredAt = new Date();
  const [record] = await db.update(deviceHistory)
    .set({
      ...data,
      ...(data.subscriptionId !== undefined
        ? { subscriptionId: normalizedSub !== undefined ? normalizedSub : sql`NULL` }
        : {}),
      ...(data.make !== undefined ? { make: normalizeDeviceMake(data.make, data.model) } : {}),
      ...(data.model !== undefined ? { model: normalizeDeviceModel(data.make, data.model) } : {}),
      updatedAt: reportingOccurredAt,
    })
    .where(eq(deviceHistory.id, id))
    .returning();
  if (record && data.imei !== undefined && before[0]?.imei !== record.imei) {
    try {
      const { captureDeviceRecord } = await import("./reporting-capture");
      await captureDeviceRecord(record, "imei_change", "live", reportingOccurredAt);
    } catch (err) {
      console.error("[reporting] IMEI change capture failed:", err);
    }
  }
  if (record && data.subscriptionId !== undefined && before[0]?.subscriptionId !== record.subscriptionId && record.subscriptionId) {
    try {
      const { captureDeviceRecord } = await import("./reporting-capture");
      await captureDeviceRecord(
        record,
        "device_line_pair",
        "live",
        reportingOccurredAt,
        before[0]?.subscriptionId ? "changed" : "paired",
      );
    } catch (err) {
      console.error("[reporting] device pairing capture failed:", err);
    }
  }
  if (record && data.subscriptionId !== undefined && before[0]?.subscriptionId && !record.subscriptionId) {
    try {
      const { captureDeviceRecord } = await import("./reporting-capture");
      await captureDeviceRecord(
        { ...record, subscriptionId: before[0].subscriptionId },
        "device_line_pair",
        "live",
        reportingOccurredAt,
        "unpaired",
      );
    } catch (err) {
      console.error("[reporting] device unpairing capture failed:", err);
    }
  }
  return record;
}

async function deactivateDevice(id: number, reason?: string): Promise<DeviceHistory | undefined> {
  const updates: any = {
    status: 'inactive',
    deactivatedAt: sql`CURRENT_TIMESTAMP`,
    updatedAt: sql`CURRENT_TIMESTAMP`,
  };
  if (reason) updates.notes = reason;
  const [record] = await db.update(deviceHistory)
    .set(updates)
    .where(eq(deviceHistory.id, id))
    .returning();
  return record;
}

async function swapDevice(id: number, reason?: string): Promise<DeviceHistory | undefined> {
  const updates: any = {
    status: 'swapped',
    deactivatedAt: sql`CURRENT_TIMESTAMP`,
    updatedAt: sql`CURRENT_TIMESTAMP`,
  };
  if (reason) updates.swapReason = reason;
  const [record] = await db.update(deviceHistory)
    .set(updates)
    .where(eq(deviceHistory.id, id))
    .returning();
  return record;
}

async function getAllDeviceHistory(): Promise<DeviceHistory[]> {
  return await db.select().from(deviceHistory).orderBy(desc(deviceHistory.createdAt));
}

async function getDeviceByImei(imei: string): Promise<DeviceHistory[]> {
  return await db.select().from(deviceHistory).where(eq(deviceHistory.imei, imei));
}

// ===== Device Intelligence - Device Term Contracts =====

async function getDeviceTermContractsByUser(userId: string): Promise<DeviceTermContract[]> {
  return await db.select().from(deviceTermContracts)
    .where(eq(deviceTermContracts.userId, userId))
    .orderBy(desc(deviceTermContracts.createdAt));
}

async function getDeviceTermContract(id: number): Promise<DeviceTermContract | undefined> {
  const [record] = await db.select().from(deviceTermContracts).where(eq(deviceTermContracts.id, id));
  return record;
}

async function getActiveTermContracts(): Promise<DeviceTermContract[]> {
  return await db.select().from(deviceTermContracts)
    .where(eq(deviceTermContracts.status, 'active'))
    .orderBy(desc(deviceTermContracts.createdAt));
}

async function createDeviceTermContract(data: InsertDeviceTermContract): Promise<DeviceTermContract> {
  const [record] = await db.insert(deviceTermContracts).values(data).returning();
  return record;
}

async function updateDeviceTermContract(id: number, data: Partial<InsertDeviceTermContract>): Promise<DeviceTermContract | undefined> {
  const [record] = await db.update(deviceTermContracts)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(deviceTermContracts.id, id))
    .returning();
  return record;
}

async function terminateTermContract(id: number, reason: string, fee?: string): Promise<DeviceTermContract | undefined> {
  const updates: any = {
    status: 'early_terminated',
    earlyTerminationDate: sql`CURRENT_TIMESTAMP`,
    earlyTerminationReason: reason,
    updatedAt: sql`CURRENT_TIMESTAMP`,
  };
  if (fee) updates.earlyTerminationFee = fee;
  const [record] = await db.update(deviceTermContracts)
    .set(updates)
    .where(eq(deviceTermContracts.id, id))
    .returning();
  return record;
}

// ===== Device Intelligence - Analytics =====

async function getDeviceAnalytics() {
  const [totalResult] = await db.select({ count: count() }).from(deviceHistory);
  const [activeResult] = await db.select({ count: count() }).from(deviceHistory).where(eq(deviceHistory.status, 'active'));

  const popularMakes = await db.select({ make: deviceHistory.make, count: count() })
    .from(deviceHistory)
    .where(isNotNull(deviceHistory.make))
    .groupBy(deviceHistory.make)
    .orderBy(desc(count()))
    .limit(10);

  const popularModels = await db.select({ model: deviceHistory.model, count: count() })
    .from(deviceHistory)
    .where(isNotNull(deviceHistory.model))
    .groupBy(deviceHistory.model)
    .orderBy(desc(count()))
    .limit(10);

  return {
    totalDevices: totalResult?.count || 0,
    activeDevices: activeResult?.count || 0,
    popularMakes,
    popularModels,
  };
}

async function getDevicesByPlan(planId: string): Promise<DeviceHistory[]> {
  return await db.select({
    id: deviceHistory.id,
    userId: deviceHistory.userId,
    subscriptionId: deviceHistory.subscriptionId,
    imei: deviceHistory.imei,
    make: deviceHistory.make,
    model: deviceHistory.model,
    deviceType: deviceHistory.deviceType,
    osType: deviceHistory.osType,
    osVersion: deviceHistory.osVersion,
    iccid: deviceHistory.iccid,
    msisdn: deviceHistory.msisdn,
    status: deviceHistory.status,
    firstSeenAt: deviceHistory.firstSeenAt,
    lastSeenAt: deviceHistory.lastSeenAt,
    deactivatedAt: deviceHistory.deactivatedAt,
    swapReason: deviceHistory.swapReason,
    notes: deviceHistory.notes,
    metadata: deviceHistory.metadata,
    createdAt: deviceHistory.createdAt,
    updatedAt: deviceHistory.updatedAt,
  })
    .from(deviceHistory)
    .innerJoin(userSubscriptions, eq(deviceHistory.subscriptionId, userSubscriptions.id))
    .where(eq(userSubscriptions.planId, planId))
    .orderBy(desc(deviceHistory.createdAt));
}

async function getPopularDevicesForPlan(planId: string) {
  return await db.select({
    make: deviceHistory.make,
    model: deviceHistory.model,
    count: count(),
  })
    .from(deviceHistory)
    .innerJoin(userSubscriptions, eq(deviceHistory.subscriptionId, userSubscriptions.id))
    .where(and(eq(userSubscriptions.planId, planId), isNotNull(deviceHistory.make)))
    .groupBy(deviceHistory.make, deviceHistory.model)
    .orderBy(desc(count()))
    .limit(10);
}

async function getTermContractStats() {
  const [activeResult] = await db.select({ count: count() }).from(deviceTermContracts).where(eq(deviceTermContracts.status, 'active'));
  const [completedResult] = await db.select({ count: count() }).from(deviceTermContracts).where(eq(deviceTermContracts.status, 'completed'));
  const [terminatedResult] = await db.select({ count: count() }).from(deviceTermContracts).where(eq(deviceTermContracts.status, 'early_terminated'));

  return {
    active: activeResult?.count || 0,
    completed: completedResult?.count || 0,
    earlyTerminated: terminatedResult?.count || 0,
  };
}

export async function getBusinessPlans(organizationId?: string): Promise<BusinessPlan[]> {
  if (organizationId) {
    return await db.select().from(businessPlans)
      .where(eq(businessPlans.organizationId, organizationId))
      .orderBy(desc(businessPlans.createdAt));
  }
  return await db.select().from(businessPlans).orderBy(desc(businessPlans.createdAt));
}

export async function getBusinessPlan(id: number): Promise<BusinessPlan | undefined> {
  const [plan] = await db.select().from(businessPlans).where(eq(businessPlans.id, id));
  return plan;
}

export async function createBusinessPlan(data: InsertBusinessPlan): Promise<BusinessPlan> {
  const [plan] = await db.insert(businessPlans).values(data).returning();
  return plan;
}

export async function updateBusinessPlan(id: number, data: Partial<InsertBusinessPlan>): Promise<BusinessPlan | undefined> {
  const [plan] = await db.update(businessPlans)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(businessPlans.id, id))
    .returning();
  return plan;
}

export async function deleteBusinessPlan(id: number): Promise<boolean> {
  const result = await db.delete(businessPlans).where(eq(businessPlans.id, id));
  return (result.rowCount ?? 0) > 0;
}

function mapRowToNetworkAlert(r: any): NetworkAlert {
  return {
    id: r.id,
    externalId: r.external_id,
    sourceChannel: r.source_channel,
    severity: r.severity,
    type: r.type,
    title: r.title,
    description: r.description,
    region: r.region,
    metric: r.metric,
    baseline: r.baseline,
    current: r.current,
    unit: r.unit,
    rootCause: r.root_cause,
    recommendation: r.recommendation,
    status: r.status,
    confidence: r.confidence,
    fingerprint: r.fingerprint,
    recurrenceCount: r.recurrence_count ?? 1,
    firstSeenAt: r.first_seen_at ? new Date(r.first_seen_at) : null,
    lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at) : null,
    noveltyScore: r.novelty_score ?? "new",
    rawPayload: r.raw_payload,
    resolvedAt: r.resolved_at ? new Date(r.resolved_at) : null,
    isDemo: r.is_demo ?? false,
    createdAt: r.created_at ? new Date(r.created_at) : null,
  } as NetworkAlert;
}

function mapRowToConfig(r: any): NetworkAlertConfig {
  return {
    id: r.id,
    baseUrl: r.base_url,
    apiKey: r.api_key,
    pollingIntervalSeconds: r.polling_interval_seconds ?? 300,
    isEnabled: r.is_enabled ?? true,
    lastSyncAt: r.last_sync_at ? new Date(r.last_sync_at) : null,
    lastSyncStatus: r.last_sync_status,
    lastSyncAlertCount: r.last_sync_alert_count,
    createdAt: r.created_at ? new Date(r.created_at) : null,
    updatedAt: r.updated_at ? new Date(r.updated_at) : null,
  } as NetworkAlertConfig;
}

import { sessionPool } from "@shared/db";

async function rawQuery(query: string, params: any[] = []): Promise<any[]> {
  const result = await sessionPool.query(query, params);
  return result.rows || [];
}

export async function getNetworkAlerts(filters?: { status?: string; severity?: string; sourceChannel?: string; since?: Date; limit?: number; offset?: number; excludeDemo?: boolean }): Promise<NetworkAlert[]> {
  let query = "SELECT * FROM network_alerts";
  const conditions: string[] = [];
  const params: any[] = [];
  let paramIdx = 1;
  if (filters?.excludeDemo) { conditions.push(`(is_demo = false OR is_demo IS NULL) AND (source_channel NOT LIKE 'demo-%') AND (title NOT LIKE '%[DEMO]%')`); }
  if (filters?.status) { conditions.push(`status = $${paramIdx++}`); params.push(filters.status); }
  if (filters?.severity) { conditions.push(`severity = $${paramIdx++}`); params.push(filters.severity); }
  if (filters?.sourceChannel) { conditions.push(`source_channel = $${paramIdx++}`); params.push(filters.sourceChannel); }
  if (filters?.since) { conditions.push(`last_seen_at >= $${paramIdx++}`); params.push(filters.since.toISOString()); }
  if (conditions.length > 0) query += ` WHERE ${conditions.join(" AND ")}`;
  query += " ORDER BY last_seen_at DESC";
  if (filters?.limit) { query += ` LIMIT $${paramIdx++}`; params.push(filters.limit); }
  if (filters?.offset) { query += ` OFFSET $${paramIdx++}`; params.push(filters.offset); }
  const rows = await rawQuery(query, params);
  return rows.map(mapRowToNetworkAlert);
}

export async function countNetworkAlerts(filters?: { excludeDemo?: boolean }): Promise<number> {
  let query = "SELECT COUNT(*)::int as count FROM network_alerts";
  if (filters?.excludeDemo) {
    query += " WHERE (is_demo = false OR is_demo IS NULL) AND (source_channel NOT LIKE 'demo-%') AND (title NOT LIKE '%[DEMO]%')";
  }
  const rows = await rawQuery(query);
  return rows[0]?.count || 0;
}

export async function deleteDemoNetworkAlerts(): Promise<number> {
  const result = await sessionPool.query("DELETE FROM network_alerts WHERE is_demo = true OR source_channel LIKE 'demo-%' OR title LIKE '%[DEMO]%'");
  return result.rowCount || 0;
}

export async function deleteAllNetworkAlerts(): Promise<number> {
  const result = await sessionPool.query("DELETE FROM network_alerts");
  return result.rowCount || 0;
}

export async function countDemoNetworkAlerts(): Promise<number> {
  const rows = await rawQuery("SELECT COUNT(*)::int as count FROM network_alerts WHERE is_demo = true OR source_channel LIKE 'demo-%' OR title LIKE '%[DEMO]%'");
  return rows[0]?.count || 0;
}

export async function getNetworkAlert(id: string): Promise<NetworkAlert | undefined> {
  const rows = await rawQuery("SELECT * FROM network_alerts WHERE id = $1 LIMIT 1", [id]);
  return rows[0] ? mapRowToNetworkAlert(rows[0]) : undefined;
}

export async function getNetworkAlertByFingerprint(fingerprint: string): Promise<NetworkAlert | undefined> {
  const rows = await rawQuery("SELECT * FROM network_alerts WHERE fingerprint = $1 AND status = 'active' ORDER BY last_seen_at DESC LIMIT 1", [fingerprint]);
  return rows[0] ? mapRowToNetworkAlert(rows[0]) : undefined;
}

export async function findLegacyUntitledAlerts(sourceChannel: string, type: string, region?: string | null, metric?: string | null): Promise<NetworkAlert[]> {
  const params: any[] = [sourceChannel, type];
  let sql = `SELECT * FROM network_alerts WHERE source_channel = $1 AND type = $2 AND status = 'active' AND (title LIKE 'Untitled Alert%' OR title = 'Untitled Alert')`;
  if (region) {
    params.push(region);
    sql += ` AND region = $${params.length}`;
  } else {
    sql += ` AND region IS NULL`;
  }
  if (metric) {
    params.push(metric);
    sql += ` AND metric = $${params.length}`;
  } else {
    sql += ` AND metric IS NULL`;
  }
  sql += ` ORDER BY last_seen_at DESC LIMIT 1000`;
  const rows = await rawQuery(sql, params);
  return rows.map(mapRowToNetworkAlert);
}

export async function createNetworkAlert(data: InsertNetworkAlert): Promise<NetworkAlert> {
  const rows = await rawQuery(
    `INSERT INTO network_alerts (source_channel, severity, type, title, description, region, metric, baseline, current, unit, root_cause, recommendation, status, confidence, fingerprint, recurrence_count, first_seen_at, last_seen_at, novelty_score, raw_payload, external_id, resolved_at, is_demo) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23) RETURNING *`,
    [
      data.sourceChannel, data.severity || 'info', data.type, data.title,
      data.description || null, data.region || null, data.metric || null,
      data.baseline ? Number(data.baseline) : null, data.current ? Number(data.current) : null,
      data.unit || null, data.rootCause || null, data.recommendation || null,
      data.status || 'active', data.confidence || null, data.fingerprint,
      data.recurrenceCount || 1,
      data.firstSeenAt instanceof Date ? data.firstSeenAt.toISOString() : new Date().toISOString(),
      data.lastSeenAt instanceof Date ? data.lastSeenAt.toISOString() : new Date().toISOString(),
      data.noveltyScore || 'new',
      data.rawPayload ? JSON.stringify(data.rawPayload) : null,
      data.externalId || null, data.resolvedAt || null,
      data.isDemo ?? false,
    ]
  );
  return mapRowToNetworkAlert(rows[0]);
}

export async function updateNetworkAlert(id: string, data: Partial<InsertNetworkAlert>): Promise<NetworkAlert | undefined> {
  const sets: string[] = [];
  const params: any[] = [];
  let idx = 1;
  if (data.status !== undefined) { sets.push(`status = $${idx++}`); params.push(data.status); }
  if (data.recurrenceCount !== undefined) { sets.push(`recurrence_count = $${idx++}`); params.push(data.recurrenceCount); }
  if (data.noveltyScore !== undefined) { sets.push(`novelty_score = $${idx++}`); params.push(data.noveltyScore); }
  if (data.lastSeenAt !== undefined) { sets.push(`last_seen_at = $${idx++}`); params.push(data.lastSeenAt instanceof Date ? data.lastSeenAt.toISOString() : data.lastSeenAt); }
  if (data.resolvedAt !== undefined) { sets.push(`resolved_at = $${idx++}`); params.push(data.resolvedAt instanceof Date ? data.resolvedAt.toISOString() : data.resolvedAt); }
  if (data.description !== undefined) { sets.push(`description = $${idx++}`); params.push(data.description); }
  if (data.severity !== undefined) { sets.push(`severity = $${idx++}`); params.push(data.severity); }
  if (data.title !== undefined) { sets.push(`title = $${idx++}`); params.push(data.title); }
  if (data.fingerprint !== undefined) { sets.push(`fingerprint = $${idx++}`); params.push(data.fingerprint); }
  if (data.type !== undefined) { sets.push(`type = $${idx++}`); params.push(data.type); }
  if (data.region !== undefined) { sets.push(`region = $${idx++}`); params.push(data.region); }
  if (data.metric !== undefined) { sets.push(`metric = $${idx++}`); params.push(data.metric); }
  if (data.confidence !== undefined) { sets.push(`confidence = $${idx++}`); params.push(data.confidence); }
  if (data.rawPayload !== undefined) { sets.push(`raw_payload = $${idx++}`); params.push(JSON.stringify(data.rawPayload)); }
  if (data.externalId !== undefined) { sets.push(`external_id = $${idx++}`); params.push(data.externalId); }
  if (data.rootCause !== undefined) { sets.push(`root_cause = $${idx++}`); params.push(data.rootCause); }
  if (data.recommendation !== undefined) { sets.push(`recommendation = $${idx++}`); params.push(data.recommendation); }
  if (data.sourceChannel !== undefined) { sets.push(`source_channel = $${idx++}`); params.push(data.sourceChannel); }
  if (sets.length === 0) return await getNetworkAlert(id);
  params.push(id);
  const rows = await rawQuery(`UPDATE network_alerts SET ${sets.join(", ")} WHERE id = $${idx} RETURNING *`, params);
  return rows[0] ? mapRowToNetworkAlert(rows[0]) : undefined;
}

export async function getNetworkAlertRecurrenceStats(fingerprint: string, days: number = 30): Promise<{ count: number; firstSeen: Date | null; lastSeen: Date | null }> {
  const since = new Date(Date.now() - days * 24 * 3600000);
  const rows = await rawQuery("SELECT COUNT(*)::int as count, MIN(first_seen_at) as first_seen, MAX(last_seen_at) as last_seen FROM network_alerts WHERE fingerprint = $1 AND created_at >= $2", [fingerprint, since.toISOString()]);
  const r = rows[0];
  return { count: r?.count || 0, firstSeen: r?.first_seen || null, lastSeen: r?.last_seen || null };
}

export async function getNetworkAlertTrends(days: number = 7): Promise<{ date: string; severity: string; channel: string; type: string; count: number }[]> {
  const since = new Date(Date.now() - days * 24 * 3600000);
  const rows = await rawQuery("SELECT TO_CHAR(created_at, 'YYYY-MM-DD') as date, severity, source_channel as channel, type, COUNT(*)::int as count FROM network_alert_occurrences WHERE created_at >= $1 GROUP BY TO_CHAR(created_at, 'YYYY-MM-DD'), severity, source_channel, type ORDER BY date", [since.toISOString()]);
  if (rows.length > 0) {
    return rows.map(r => ({ date: r.date, severity: r.severity, channel: r.channel, type: r.type, count: Number(r.count) }));
  }
  const fallbackRows = await rawQuery("SELECT TO_CHAR(created_at, 'YYYY-MM-DD') as date, severity, source_channel as channel, type, COUNT(*)::int as count FROM network_alerts WHERE created_at >= $1 GROUP BY TO_CHAR(created_at, 'YYYY-MM-DD'), severity, source_channel, type ORDER BY date", [since.toISOString()]);
  return fallbackRows.map(r => ({ date: r.date, severity: r.severity, channel: r.channel, type: r.type, count: Number(r.count) }));
}

export async function createNetworkAlertOccurrence(data: {
  alertId: string;
  fingerprint: string;
  severity: string;
  sourceChannel: string;
  type: string;
  region?: string;
  detectedAt?: Date;
  rawPayload?: any;
}): Promise<void> {
  await rawQuery(
    "INSERT INTO network_alert_occurrences (alert_id, fingerprint, severity, source_channel, type, region, detected_at, raw_payload) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    [data.alertId, data.fingerprint, data.severity, data.sourceChannel, data.type, data.region || null, data.detectedAt?.toISOString() || new Date().toISOString(), data.rawPayload ? JSON.stringify(data.rawPayload) : null]
  );
}

export async function getNetworkAlertRecurrenceIn7Days(fingerprint: string): Promise<number> {
  const since = new Date(Date.now() - 7 * 24 * 3600000);
  const rows = await rawQuery("SELECT COUNT(*)::int as count FROM network_alert_occurrences WHERE fingerprint = $1 AND created_at >= $2", [fingerprint, since.toISOString()]);
  return rows[0]?.count || 0;
}

export async function getNetworkAlertRecurrenceBatch7Days(): Promise<Map<string, number>> {
  const since = new Date(Date.now() - 7 * 24 * 3600000);
  const rows = await rawQuery("SELECT fingerprint, COUNT(*)::int as count FROM network_alert_occurrences WHERE created_at >= $1 GROUP BY fingerprint", [since.toISOString()]);
  const map = new Map<string, number>();
  for (const r of rows) {
    map.set(r.fingerprint, Number(r.count));
  }
  return map;
}

export async function getNetworkAlertFatigueScores(): Promise<{ channel: string; total: number; critical: number; recurring: number; fatigueScore: number }[]> {
  const since = new Date(Date.now() - 7 * 24 * 3600000);
  let rows = await rawQuery(`
    SELECT o.source_channel as channel,
      COUNT(*)::int as total,
      COUNT(*) FILTER (WHERE o.severity = 'critical')::int as critical,
      COUNT(*) FILTER (WHERE o.fingerprint IN (
        SELECT fingerprint FROM network_alert_occurrences WHERE created_at >= $1 GROUP BY fingerprint HAVING COUNT(*) > 3
      ))::int as recurring
    FROM network_alert_occurrences o
    WHERE o.created_at >= $1
    GROUP BY o.source_channel`, [since.toISOString()]);
  if (rows.length === 0) {
    rows = await rawQuery("SELECT source_channel as channel, COUNT(*)::int as total, COUNT(*) FILTER (WHERE severity = 'critical')::int as critical, COUNT(*) FILTER (WHERE recurrence_count > 3)::int as recurring FROM network_alerts WHERE created_at >= $1 GROUP BY source_channel", [since.toISOString()]);
  }
  return rows.map(r => ({
    channel: r.channel,
    total: Number(r.total),
    critical: Number(r.critical),
    recurring: Number(r.recurring),
    fatigueScore: Number(r.total) > 0 ? Math.round((Number(r.recurring) / Number(r.total)) * 100) : 0,
  }));
}

export async function getNetworkAlertConfig(): Promise<NetworkAlertConfig | undefined> {
  try {
    const rows = await rawQuery("SELECT * FROM network_alert_config LIMIT 1");
    return rows[0] ? mapRowToConfig(rows[0]) : undefined;
  } catch (err: any) {
    console.warn("[Storage] getNetworkAlertConfig error:", err.message);
    return undefined;
  }
}

export async function upsertNetworkAlertConfig(data: Partial<InsertNetworkAlertConfig> & { baseUrl: string }): Promise<NetworkAlertConfig> {
  const existing = await getNetworkAlertConfig();
  if (existing) {
    const rows = await rawQuery(
      "UPDATE network_alert_config SET base_url = $1, api_key = $2, polling_interval_seconds = $3, is_enabled = $4, updated_at = CURRENT_TIMESTAMP WHERE id = $5 RETURNING *",
      [data.baseUrl, data.apiKey || null, data.pollingIntervalSeconds || 300, data.isEnabled !== false, existing.id]
    );
    return mapRowToConfig(rows[0]);
  }
  const rows = await rawQuery(
    "INSERT INTO network_alert_config (base_url, api_key, polling_interval_seconds, is_enabled) VALUES ($1, $2, $3, $4) RETURNING *",
    [data.baseUrl, data.apiKey || null, data.pollingIntervalSeconds || 300, data.isEnabled !== false]
  );
  return mapRowToConfig(rows[0]);
}

export async function updateNetworkAlertConfigSync(status: string, alertCount: number): Promise<void> {
  const existing = await getNetworkAlertConfig();
  if (existing) {
    await rawQuery(
      "UPDATE network_alert_config SET last_sync_at = CURRENT_TIMESTAMP, last_sync_status = $1, last_sync_alert_count = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3",
      [status, alertCount, existing.id]
    );
  }
}

import {
  roadmapSections,
  roadmapItems,
  InsertRoadmapSection,
  RoadmapSection,
  InsertRoadmapItem,
  RoadmapItem,
} from "@shared/schema";

export async function getRoadmapSections(): Promise<RoadmapSection[]> {
  return await db.select().from(roadmapSections).orderBy(roadmapSections.sectionNumber);
}

export async function getRoadmapSection(id: number): Promise<RoadmapSection | undefined> {
  const [section] = await db.select().from(roadmapSections).where(eq(roadmapSections.id, id));
  return section;
}

export async function createRoadmapSection(data: InsertRoadmapSection): Promise<RoadmapSection> {
  const [section] = await db.insert(roadmapSections).values(data).returning();
  return section;
}

export async function updateRoadmapSection(id: number, data: Partial<InsertRoadmapSection>): Promise<RoadmapSection | undefined> {
  const [section] = await db.update(roadmapSections)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(roadmapSections.id, id))
    .returning();
  return section;
}

export async function deleteRoadmapSection(id: number): Promise<boolean> {
  const result = await db.delete(roadmapSections).where(eq(roadmapSections.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function getRoadmapItems(sectionId?: number): Promise<RoadmapItem[]> {
  if (sectionId) {
    return await db.select().from(roadmapItems).where(eq(roadmapItems.sectionId, sectionId)).orderBy(roadmapItems.taskNumber);
  }
  return await db.select().from(roadmapItems).orderBy(roadmapItems.taskNumber);
}

export async function getRoadmapItem(id: number): Promise<RoadmapItem | undefined> {
  const [item] = await db.select().from(roadmapItems).where(eq(roadmapItems.id, id));
  return item;
}

export async function createRoadmapItem(data: InsertRoadmapItem): Promise<RoadmapItem> {
  const [item] = await db.insert(roadmapItems).values(data).returning();
  return item;
}

export async function updateRoadmapItem(id: number, data: Partial<InsertRoadmapItem>): Promise<RoadmapItem | undefined> {
  const [item] = await db.update(roadmapItems)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(roadmapItems.id, id))
    .returning();
  return item;
}

export async function deleteRoadmapItem(id: number): Promise<boolean> {
  const result = await db.delete(roadmapItems).where(eq(roadmapItems.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function getRoadmapSectionsWithItems(): Promise<(RoadmapSection & { items: RoadmapItem[] })[]> {
  const sections = await getRoadmapSections();
  const allItems = await getRoadmapItems();
  return sections.map(section => ({
    ...section,
    items: allItems.filter(item => item.sectionId === section.id).sort((a, b) => a.taskNumber.localeCompare(b.taskNumber, undefined, { numeric: true })),
  }));
}

// ===== Campaigns & Promos =====

export async function getCampaigns(filters?: { type?: string; status?: string; search?: string }): Promise<Campaign[]> {
  const conditions: SQL[] = [];

  if (filters?.type && filters.type !== "all") {
    conditions.push(eq(campaigns.type, filters.type));
  }
  if (filters?.status && filters.status !== "all") {
    conditions.push(eq(campaigns.status, filters.status));
  }
  if (filters?.search) {
    const searchCondition = or(
      ilike(campaigns.name, `%${filters.search}%`),
      ilike(campaigns.description, `%${filters.search}%`)
    );
    if (searchCondition) {
      conditions.push(searchCondition);
    }
  }

  if (conditions.length > 0) {
    return await db.select().from(campaigns).where(and(...conditions)).orderBy(desc(campaigns.createdAt));
  }
  return await db.select().from(campaigns).orderBy(desc(campaigns.createdAt));
}

export async function getCampaign(id: string): Promise<Campaign | undefined> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, id));
  return campaign;
}

export async function createCampaign(data: Partial<InsertCampaign> & { name: string; type: string }, userId: string): Promise<Campaign> {
  const [campaign] = await db.insert(campaigns).values({ ...data, createdBy: userId }).returning();
  return campaign;
}

export async function updateCampaign(id: string, data: Partial<InsertCampaign>): Promise<Campaign | undefined> {
  const [campaign] = await db.update(campaigns)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(campaigns.id, id))
    .returning();
  return campaign;
}

export async function deleteCampaign(id: string): Promise<boolean> {
  const result = await db.delete(campaigns).where(eq(campaigns.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function getCampaignTemplatesList(): Promise<CampaignTemplate[]> {
  return await db.select().from(campaignTemplates).orderBy(campaignTemplates.type, campaignTemplates.category);
}

export async function getCampaignTemplate(id: string): Promise<CampaignTemplate | undefined> {
  const [template] = await db.select().from(campaignTemplates).where(eq(campaignTemplates.id, id));
  return template;
}

export async function seedCampaignTemplates(seedData: InsertCampaignTemplate[]): Promise<CampaignTemplate[]> {
  return await db.insert(campaignTemplates).values(seedData).returning();
}

// ==================== Campaign Delivery Functions ====================

export async function getCampaignDeliveries(campaignId: string, filters?: { status?: string; limit?: number; offset?: number }): Promise<{ deliveries: CampaignDelivery[]; total: number }> {
  const conditions: SQL[] = [eq(campaignDeliveries.campaignId, campaignId)];
  if (filters?.status && filters.status !== "all") {
    conditions.push(eq(campaignDeliveries.status, filters.status));
  }
  const [totalResult] = await db.select({ count: count() }).from(campaignDeliveries).where(and(...conditions));
  const total = totalResult?.count || 0;
  let query = db.select().from(campaignDeliveries).where(and(...conditions)).orderBy(desc(campaignDeliveries.createdAt));
  if (filters?.limit) {
    query = query.limit(filters.limit) as any;
  }
  if (filters?.offset) {
    query = (query as any).offset(filters.offset);
  }
  const deliveries = await query;
  return { deliveries, total };
}

export async function getCampaignDelivery(id: string): Promise<CampaignDelivery | undefined> {
  const [delivery] = await db.select().from(campaignDeliveries).where(eq(campaignDeliveries.id, id));
  return delivery;
}

export async function createCampaignDelivery(data: InsertCampaignDelivery): Promise<CampaignDelivery> {
  const [delivery] = await db.insert(campaignDeliveries).values(data).returning();
  return delivery;
}

export async function createCampaignDeliveries(deliveriesData: InsertCampaignDelivery[]): Promise<CampaignDelivery[]> {
  if (deliveriesData.length === 0) return [];
  return await db.insert(campaignDeliveries).values(deliveriesData).returning();
}

export async function updateCampaignDelivery(id: string, data: Partial<InsertCampaignDelivery>): Promise<CampaignDelivery | undefined> {
  const [delivery] = await db.update(campaignDeliveries)
    .set(data)
    .where(eq(campaignDeliveries.id, id))
    .returning();
  return delivery;
}

export async function getCampaignDeliveryStats(campaignId: string) {
  const [stats] = await db.select({
    total: count(),
    sent: sql<number>`count(*) filter (where ${campaignDeliveries.status} = 'sent')`,
    delivered: sql<number>`count(*) filter (where ${campaignDeliveries.status} = 'delivered')`,
    failed: sql<number>`count(*) filter (where ${campaignDeliveries.status} = 'failed')`,
    pending: sql<number>`count(*) filter (where ${campaignDeliveries.status} = 'pending')`,
    opened: sql<number>`count(*) filter (where ${campaignDeliveries.openedAt} is not null)`,
    clicked: sql<number>`count(*) filter (where ${campaignDeliveries.clickedAt} is not null)`,
  }).from(campaignDeliveries).where(eq(campaignDeliveries.campaignId, campaignId));
  return stats;
}

export async function getCampaignAnalytics(campaignId: string) {
  const stats = await getCampaignDeliveryStats(campaignId);
  const timeline = await db.select({
    date: sql<string>`date_trunc('hour', ${campaignDeliveries.createdAt})::text`,
    sent: sql<number>`count(*) filter (where ${campaignDeliveries.status} in ('sent', 'delivered'))`,
    delivered: sql<number>`count(*) filter (where ${campaignDeliveries.status} = 'delivered')`,
    failed: sql<number>`count(*) filter (where ${campaignDeliveries.status} = 'failed')`,
    opened: sql<number>`count(*) filter (where ${campaignDeliveries.openedAt} is not null)`,
  }).from(campaignDeliveries)
    .where(eq(campaignDeliveries.campaignId, campaignId))
    .groupBy(sql`date_trunc('hour', ${campaignDeliveries.createdAt})`)
    .orderBy(sql`date_trunc('hour', ${campaignDeliveries.createdAt})`);

  const channelBreakdown = await db.select({
    channel: campaignDeliveries.channel,
    total: count(),
    delivered: sql<number>`count(*) filter (where ${campaignDeliveries.status} = 'delivered')`,
    failed: sql<number>`count(*) filter (where ${campaignDeliveries.status} = 'failed')`,
    opened: sql<number>`count(*) filter (where ${campaignDeliveries.openedAt} is not null)`,
  }).from(campaignDeliveries)
    .where(eq(campaignDeliveries.campaignId, campaignId))
    .groupBy(campaignDeliveries.channel);

  return { stats, timeline, channelBreakdown };
}

// ==================== OTA Push Functions ====================

export async function getOtaPushes(): Promise<OtaPush[]> {
  return await db.select().from(otaPushes).orderBy(desc(otaPushes.createdAt));
}

export async function getOtaPush(id: string): Promise<OtaPush | undefined> {
  const [push] = await db.select().from(otaPushes).where(eq(otaPushes.id, id));
  return push;
}

export async function createOtaPush(data: InsertOtaPush): Promise<OtaPush> {
  const [push] = await db.insert(otaPushes).values(data).returning();
  return push;
}

export async function updateOtaPush(id: string, data: Partial<InsertOtaPush>): Promise<OtaPush | undefined> {
  const [push] = await db.update(otaPushes)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(otaPushes.id, id))
    .returning();
  return push;
}

export async function deleteOtaPush(id: string): Promise<boolean> {
  const result = await db.delete(otaPushes).where(eq(otaPushes.id, id));
  return (result.rowCount ?? 0) > 0;
}

// ==================== OTA Lifecycle Flow Functions ====================

export async function getOtaLifecycleFlows(): Promise<OtaLifecycleFlow[]> {
  return await db.select().from(otaLifecycleFlows).orderBy(desc(otaLifecycleFlows.createdAt));
}

export async function getOtaLifecycleFlow(id: string): Promise<OtaLifecycleFlow | undefined> {
  const [flow] = await db.select().from(otaLifecycleFlows).where(eq(otaLifecycleFlows.id, id));
  return flow;
}

export async function createOtaLifecycleFlow(data: InsertOtaLifecycleFlow): Promise<OtaLifecycleFlow> {
  const [flow] = await db.insert(otaLifecycleFlows).values(data).returning();
  return flow;
}

export async function updateOtaLifecycleFlow(id: string, data: Partial<InsertOtaLifecycleFlow>): Promise<OtaLifecycleFlow | undefined> {
  const [flow] = await db.update(otaLifecycleFlows)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(otaLifecycleFlows.id, id))
    .returning();
  return flow;
}

export async function deleteOtaLifecycleFlow(id: string): Promise<boolean> {
  const result = await db.delete(otaLifecycleFlows).where(eq(otaLifecycleFlows.id, id));
  return (result.rowCount ?? 0) > 0;
}

// ==================== Cell Broadcast Functions ====================

export async function getCellBroadcasts(): Promise<CellBroadcast[]> {
  return await db.select().from(cellBroadcasts).orderBy(desc(cellBroadcasts.createdAt));
}

export async function getCellBroadcast(id: string): Promise<CellBroadcast | undefined> {
  const [broadcast] = await db.select().from(cellBroadcasts).where(eq(cellBroadcasts.id, id));
  return broadcast;
}

export async function createCellBroadcast(data: InsertCellBroadcast): Promise<CellBroadcast> {
  const [broadcast] = await db.insert(cellBroadcasts).values(data).returning();
  return broadcast;
}

export async function updateCellBroadcast(id: string, data: Partial<InsertCellBroadcast>): Promise<CellBroadcast | undefined> {
  const [broadcast] = await db.update(cellBroadcasts)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(cellBroadcasts.id, id))
    .returning();
  return broadcast;
}

export async function deleteCellBroadcast(id: string): Promise<boolean> {
  const result = await db.delete(cellBroadcasts).where(eq(cellBroadcasts.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function seedOtaAndCellBroadcastData(): Promise<void> {
  const existingPushes = await db.select().from(otaPushes).limit(1);
  if (existingPushes.length > 0) return;

  const now = new Date();
  const hourAgo = new Date(now.getTime() - 3600000);
  const dayAgo = new Date(now.getTime() - 86400000);
  const weekAgo = new Date(now.getTime() - 604800000);

  await db.insert(otaPushes).values([
    {
      mode: "single",
      status: "delivered",
      targetMsisdn: "+1234567890",
      simProfileBuild: "OXIO-US-LTE-v2.3",
      deliveredCount: 1,
      totalCount: 1,
      triggeredBy: "admin@oxio.io",
      metadata: { reason: "Profile migration for VoLTE activation" },
      createdAt: dayAgo,
      updatedAt: dayAgo,
    },
    {
      mode: "single",
      status: "failed",
      targetMsisdn: "+1987654321",
      simProfileBuild: "OXIO-US-5G-v1.0",
      failedCount: 1,
      totalCount: 1,
      triggeredBy: "admin@oxio.io",
      metadata: { reason: "5G upgrade push", error: "Device unreachable" },
      createdAt: hourAgo,
      updatedAt: hourAgo,
    },
    {
      mode: "scheduled_batch",
      status: "in_progress",
      targetAudience: { segment: "LTE users", currentProfile: "OXIO-US-LTE-v2.2", planType: "Premium" },
      simProfileBuild: "OXIO-US-LTE-v2.3",
      deliveredCount: 847,
      failedCount: 12,
      totalCount: 1200,
      scheduledAt: hourAgo,
      triggeredBy: "system",
      metadata: { batchId: "BATCH-2024-001", description: "LTE profile upgrade for Premium users" },
      createdAt: dayAgo,
      updatedAt: now,
    },
    {
      mode: "scheduled_batch",
      status: "delivered",
      targetAudience: { segment: "All Mexico users", currentProfile: "OXIO-MX-LTE-v1.1" },
      simProfileBuild: "OXIO-MX-LTE-v1.2",
      deliveredCount: 3500,
      totalCount: 3500,
      scheduledAt: weekAgo,
      triggeredBy: "system",
      metadata: { batchId: "BATCH-2024-002", description: "Mexico regulatory compliance update" },
      createdAt: weekAgo,
      updatedAt: weekAgo,
    },
    {
      mode: "lifecycle",
      status: "delivered",
      targetMsisdn: "+1555123456",
      simProfileBuild: "OXIO-ROAM-EU-v1.0",
      deliveredCount: 1,
      totalCount: 1,
      triggeredBy: "webhook:roaming_entry",
      lifecycleFlowId: "flow-roaming-eu",
      metadata: { event: "roaming_entry", country: "France", network: "Orange FR" },
      createdAt: hourAgo,
      updatedAt: hourAgo,
    },
  ]);

  await db.insert(otaLifecycleFlows).values([
    {
      id: "flow-roaming-eu",
      name: "EU Roaming Profile Push",
      triggerEvent: "roaming_entry",
      conditions: { roamingRegion: "EU", planType: ["Premium", "Business"] },
      simProfileBuild: "OXIO-ROAM-EU-v1.0",
      isActive: true,
    },
    {
      name: "5G Activation Profile",
      triggerEvent: "activation",
      conditions: { deviceCapability: "5G", planType: ["5G Unlimited"] },
      simProfileBuild: "OXIO-US-5G-v1.0",
      isActive: true,
    },
    {
      name: "Plan Change Profile Swap",
      triggerEvent: "plan_change",
      conditions: { fromPlanClass: "Base", toPlanClass: "Premium" },
      simProfileBuild: "OXIO-US-LTE-v2.3",
      isActive: true,
    },
    {
      name: "Suspension Lockdown",
      triggerEvent: "suspension",
      conditions: {},
      simProfileBuild: "OXIO-SUSPENDED-v1.0",
      isActive: false,
    },
  ]);

  const twoDaysAgo = new Date(now.getTime() - 172800000);
  const threeWeeksAgo = new Date(now.getTime() - 1814400000);

  await db.insert(cellBroadcasts).values([
    {
      type: "regulatory",
      title: "AMBER Alert - Missing Child",
      message: "AMBER Alert: 8-year-old female, last seen wearing blue jacket near Main St & 5th Ave. White Honda Civic, plate ABC-1234. Call 911 with info.",
      cellIds: ["LAC-1001-CID-2001", "LAC-1001-CID-2002", "LAC-1001-CID-2003", "LAC-1002-CID-3001"],
      geographicArea: "Los Angeles Metro Area",
      priority: "emergency",
      scheduleType: "one_time",
      status: "sent",
      regulatoryType: "amber_alert",
      deliveredCells: 4,
      totalCells: 4,
      sentAt: dayAgo,
      createdAt: dayAgo,
      updatedAt: dayAgo,
    },
    {
      type: "regulatory",
      title: "Extreme Weather Warning",
      message: "NWS: Tornado Warning for Dallas County until 8:45 PM CDT. Take shelter immediately in an interior room on the lowest floor.",
      cellIds: ["LAC-2001-CID-4001", "LAC-2001-CID-4002", "LAC-2001-CID-4003", "LAC-2001-CID-4004", "LAC-2001-CID-4005"],
      geographicArea: "Dallas County, TX",
      priority: "emergency",
      scheduleType: "one_time",
      status: "sent",
      regulatoryType: "extreme_weather",
      deliveredCells: 5,
      totalCells: 5,
      sentAt: twoDaysAgo,
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
    {
      type: "regulatory",
      title: "Public Safety Alert",
      message: "Public Safety: Boil water advisory in effect for ZIP codes 77001-77005. Do not drink tap water until further notice.",
      cellIds: ["LAC-3001-CID-5001", "LAC-3001-CID-5002"],
      geographicArea: "Houston Downtown, TX",
      priority: "high",
      scheduleType: "one_time",
      status: "sent",
      regulatoryType: "public_safety",
      deliveredCells: 2,
      totalCells: 2,
      sentAt: threeWeeksAgo,
      createdAt: threeWeeksAgo,
      updatedAt: threeWeeksAgo,
    },
    {
      type: "custom",
      title: "Network Maintenance Notice",
      message: "Scheduled network maintenance on Dec 15, 2AM-5AM CST. You may experience brief service interruptions. We apologize for any inconvenience.",
      cellIds: ["LAC-1001-CID-2001", "LAC-1001-CID-2002"],
      geographicArea: "Los Angeles - Downtown",
      priority: "normal",
      scheduleType: "one_time",
      status: "sent",
      deliveredCells: 2,
      totalCells: 2,
      sentAt: weekAgo,
      createdAt: weekAgo,
      updatedAt: weekAgo,
    },
    {
      type: "custom",
      title: "Service Promotion",
      message: "Upgrade to our 5G plan today and get 50% off for the first 3 months! Visit oxio.io/5g or call 611.",
      cellIds: ["LAC-4001-CID-6001", "LAC-4001-CID-6002", "LAC-4001-CID-6003"],
      geographicArea: "Miami Metro Area",
      priority: "low",
      scheduleType: "recurring",
      recurrenceConfig: { frequency: "weekly", dayOfWeek: "monday", time: "10:00" },
      status: "active",
      isRecurringActive: true,
      totalCells: 3,
    },
  ]);
}

// ===== Promotions =====

async function getPromotions(): Promise<Promotion[]> {
  return await db.select().from(promotions).orderBy(desc(promotions.createdAt));
}

async function getPromotion(id: string): Promise<Promotion | undefined> {
  const [promotion] = await db.select().from(promotions).where(eq(promotions.id, id));
  return promotion;
}

async function getPromotionsByCampaign(campaignId: string): Promise<Promotion[]> {
  return await db.select().from(promotions).where(eq(promotions.campaignId, campaignId)).orderBy(desc(promotions.createdAt));
}

async function createPromotion(data: InsertPromotion): Promise<Promotion> {
  const [promotion] = await db.insert(promotions).values(data).returning();
  return promotion;
}

async function updatePromotion(id: string, data: Partial<InsertPromotion>): Promise<Promotion | undefined> {
  const [promotion] = await db.update(promotions)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(promotions.id, id))
    .returning();
  return promotion;
}

async function deletePromotion(id: string): Promise<boolean> {
  const result = await db.delete(promotions).where(eq(promotions.id, id));
  return (result.rowCount ?? 0) > 0;
}

// ===== Promo Codes =====

async function getPromoCodes(filters?: { status?: string; promotionId?: string }): Promise<PromoCode[]> {
  let query = db.select().from(promoCodes);
  const conditions = [];
  if (filters?.status) conditions.push(eq(promoCodes.status, filters.status));
  if (filters?.promotionId) conditions.push(eq(promoCodes.promotionId, filters.promotionId));
  if (conditions.length > 0) {
    query = query.where(and(...conditions)) as any;
  }
  return await (query as any).orderBy(desc(promoCodes.createdAt));
}

async function getPromoCodesByPromotion(promotionId: string): Promise<PromoCode[]> {
  return await db.select().from(promoCodes).where(eq(promoCodes.promotionId, promotionId)).orderBy(desc(promoCodes.createdAt));
}

async function getPromoCodeByCode(code: string): Promise<PromoCode | undefined> {
  const [promoCode] = await db.select().from(promoCodes).where(eq(promoCodes.code, code));
  return promoCode;
}

async function createPromoCode(data: InsertPromoCode): Promise<PromoCode> {
  const [promoCode] = await db.insert(promoCodes).values(data).returning();
  return promoCode;
}

async function bulkCreatePromoCodes(codes: InsertPromoCode[]): Promise<PromoCode[]> {
  if (codes.length === 0) return [];
  const result = await db.insert(promoCodes).values(codes).returning();
  return result;
}

async function updatePromoCode(id: string, data: Partial<InsertPromoCode>): Promise<PromoCode | undefined> {
  const [promoCode] = await db.update(promoCodes)
    .set(data)
    .where(eq(promoCodes.id, id))
    .returning();
  return promoCode;
}

async function deletePromoCode(id: string): Promise<boolean> {
  const result = await db.delete(promoCodes).where(eq(promoCodes.id, id));
  return (result.rowCount ?? 0) > 0;
}

async function validatePromoCode(code: string): Promise<{ valid: boolean; reason?: string; promoCode?: PromoCode; promotion?: Promotion }> {
  const promoCode = await getPromoCodeByCode(code);
  if (!promoCode) return { valid: false, reason: "Code not found" };
  if (promoCode.status === "expired") return { valid: false, reason: "Code has expired", promoCode };
  if (promoCode.status === "inactive") return { valid: false, reason: "Code is inactive", promoCode };
  if (promoCode.expiresAt && new Date(promoCode.expiresAt) < new Date()) return { valid: false, reason: "Code has expired", promoCode };
  if (promoCode.maxRedemptions && (promoCode.currentRedemptions ?? 0) >= promoCode.maxRedemptions) {
    return { valid: false, reason: "Code has reached max redemptions", promoCode };
  }
  const promotion = await getPromotion(promoCode.promotionId);
  if (!promotion) return { valid: false, reason: "Associated promotion not found", promoCode };
  if (promotion.status !== "active") return { valid: false, reason: "Promotion is not active", promoCode, promotion };
  if (promotion.validTo && new Date(promotion.validTo) < new Date()) return { valid: false, reason: "Promotion has expired", promoCode, promotion };
  return { valid: true, promoCode, promotion };
}

async function redeemPromoCode(code: string, redeemedById: string): Promise<{ success: boolean; reason?: string; promoCode?: PromoCode }> {
  const validation = await validatePromoCode(code);
  if (!validation.valid) return { success: false, reason: validation.reason };
  const pc = validation.promoCode!;
  const existingRedemptions = (pc.redeemedBy as any[] || []);
  const newRedemptions = [...existingRedemptions, { userId: redeemedById, redeemedAt: new Date().toISOString() }];
  const newCount = (pc.currentRedemptions ?? 0) + 1;
  const newStatus = pc.maxRedemptions && newCount >= pc.maxRedemptions ? "redeemed" : pc.status;
  const [updated] = await db.update(promoCodes)
    .set({ currentRedemptions: newCount, redeemedBy: newRedemptions, status: newStatus })
    .where(eq(promoCodes.id, pc.id))
    .returning();
  return { success: true, promoCode: updated };
}

async function getPromoCodeStats(promotionId?: string): Promise<{ total: number; active: number; redeemed: number; expired: number; totalRedemptions: number }> {
  let query = db.select().from(promoCodes);
  if (promotionId) query = query.where(eq(promoCodes.promotionId, promotionId)) as any;
  const codes = await query;
  const total = codes.length;
  const active = codes.filter(c => c.status === "active").length;
  const redeemed = codes.filter(c => c.status === "redeemed").length;
  const expired = codes.filter(c => c.status === "expired").length;
  const totalRedemptions = codes.reduce((sum, c) => sum + (c.currentRedemptions ?? 0), 0);
  return { total, active, redeemed, expired, totalRedemptions };
}

// ==================== Git Instructions (Skills) ====================

export async function getGitInstructions(): Promise<GitInstruction[]> {
  return await db.select().from(gitInstructions).orderBy(gitInstructions.sortOrder);
}

export async function getGitInstruction(id: string): Promise<GitInstruction | undefined> {
  const [instruction] = await db.select().from(gitInstructions).where(eq(gitInstructions.id, id));
  return instruction;
}

export async function createGitInstruction(data: InsertGitInstruction): Promise<GitInstruction> {
  const [instruction] = await db.insert(gitInstructions).values(data).returning();
  return instruction;
}

export async function updateGitInstruction(id: string, data: Partial<InsertGitInstruction>): Promise<GitInstruction | undefined> {
  // Task #304: bump `version` on every edit so downstream prompts can
  // stamp "Guided by: <name> v<n>" and audits can reference the exact
  // revision that produced an answer.
  const [updated] = await db.update(gitInstructions)
    .set({
      ...data,
      version: sql`${gitInstructions.version} + 1` as any,
      updatedAt: sql`CURRENT_TIMESTAMP`,
    })
    .where(eq(gitInstructions.id, id))
    .returning();
  return updated;
}

export async function deleteGitInstruction(id: string): Promise<boolean> {
  const result = await db.delete(gitInstructions).where(eq(gitInstructions.id, id));
  return (result.rowCount ?? 0) > 0;
}

// Task #304: resolver used by the RFI/RFQ workspace prompts. Returns the
// canonical RFI/RFQ skill row (kind='rfi_rfq'). Falls back to the named
// row for legacy installs where the seed inserted a row without `kind`.
export async function getActiveRfiRfqSkill(): Promise<GitInstruction | undefined> {
  const [byKind] = await db.select().from(gitInstructions).where(eq(gitInstructions.kind, "rfi_rfq"));
  if (byKind) return byKind;
  const [byName] = await db.select().from(gitInstructions).where(eq(gitInstructions.name, "RFI/RFQ Response Strategy"));
  return byName;
}

export function getRuntimeCatalogEnvironment(): "staging" | "production" {
  return getBossConfig().environment;
}
export async function getCatalogPlans(options?: { limit?: number; offset?: number; country?: string; environment?: "staging" | "production" }): Promise<Plan[]> {
  const active = await db.select().from(plans)
    .where(eq(plans.status, "active"))
    .orderBy(desc(plans.createdAt));
  const countryFiltered = options?.country
    ? active.filter((plan) => plan.country?.includes(options.country!))
    : active;
  const environment = options?.environment ?? getRuntimeCatalogEnvironment();
  const orderable: Plan[] = [];
  const { assertPlanPublishable, CatalogReadinessError } = await import("./catalog-readiness");
  for (const plan of countryFiltered) {
    try {
      await assertPlanPublishable(plan.id, environment);
      orderable.push(plan);
    } catch (error) {
      if (!(error instanceof CatalogReadinessError)) throw error;
    }
  }
  const start = options?.offset ?? 0;
  return orderable.slice(start, start + (options?.limit ?? 100));
}

export async function getCatalogPlan(id: string, environment = getRuntimeCatalogEnvironment()): Promise<Plan | undefined> {
  const [plan] = await db.select().from(plans).where(and(eq(plans.id, id), eq(plans.status, "active")));
  if (!plan) return undefined;
  const { assertPlanPublishable, CatalogReadinessError } = await import("./catalog-readiness");
  try {
    await assertPlanPublishable(id, environment);
    return plan;
  } catch (error) {
    if (error instanceof CatalogReadinessError) return undefined;
    throw error;
  }
}

/**
 * Ordering gate for canonical consumers. Read APIs intentionally continue to
 * use getCatalogPlan as a legacy compatibility projection, but no new
 * subscription may be created from a quarantined or incomplete migration.
 */
export async function getOrderableCatalogPlan(
  id: string,
  environment = getRuntimeCatalogEnvironment(),
  options: { database?: any } = {},
): Promise<Plan | undefined> {
  const database = options.database ?? db;
  const [row] = await database.select({ plan: plans }).from(plans)
    .innerJoin(catalogPlanLineage, eq(catalogPlanLineage.planId, plans.id))
    .innerJoin(
      catalogCommercialTemplateRevisions,
      eq(catalogCommercialTemplateRevisions.id, catalogPlanLineage.commercialRevisionId),
    )
    .innerJoin(
      catalogCompatibilityMappings,
      eq(catalogCompatibilityMappings.id, catalogPlanLineage.compatibilityMappingId),
    )
    .innerJoin(
      catalogTechnicalTemplateRevisions,
      eq(catalogTechnicalTemplateRevisions.id, catalogPlanLineage.technicalRevisionId),
    )
    .where(and(
      eq(plans.id, id),
      eq(plans.status, "active"),
      eq(catalogCommercialTemplateRevisions.orderable, true),
      eq(catalogCommercialTemplateRevisions.lifecycleStatus, "active"),
      eq(catalogCompatibilityMappings.status, "active"),
      eq(catalogCompatibilityMappings.mappingKind, "PRIMARY"),
      eq(catalogCompatibilityMappings.isPrimary, true),
      eq(catalogCompatibilityMappings.commercialRevisionId, catalogCommercialTemplateRevisions.id),
      eq(catalogCompatibilityMappings.technicalRevisionId, catalogPlanLineage.technicalRevisionId),
      eq(catalogTechnicalTemplateRevisions.lifecycleStatus, "active"),
      sql`NOT EXISTS (
        SELECT 1
          FROM catalog_migration_reviews review
         WHERE review.source_table = 'plans'
           AND review.source_id = ${plans.id}
           AND review.status = 'pending'
           AND review.orderable = false
      )`,
      sql`${catalogCommercialTemplateRevisions.effectiveFrom} <= NOW()`,
      sql`${catalogCommercialTemplateRevisions.effectiveTo} IS NULL OR ${catalogCommercialTemplateRevisions.effectiveTo} > NOW()`,
      sql`${catalogCompatibilityMappings.effectiveFrom} <= NOW()`,
      sql`${catalogCompatibilityMappings.effectiveTo} IS NULL OR ${catalogCompatibilityMappings.effectiveTo} > NOW()`,
      sql`${catalogTechnicalTemplateRevisions.effectiveFrom} <= NOW()`,
      sql`${catalogTechnicalTemplateRevisions.effectiveTo} IS NULL OR ${catalogTechnicalTemplateRevisions.effectiveTo} > NOW()`,
    ))
    .limit(1);
  if (!row?.plan) return undefined;
  const { assertPlanPublishable, CatalogReadinessError } = await import("./catalog-readiness");
  try {
    await assertPlanPublishable(id, environment);
    return row.plan;
  } catch (error) {
    if (error instanceof CatalogReadinessError) return undefined;
    throw error;
  }
}
export function validateStateTransition(currentState: string, targetState: string): { valid: boolean; allowedStates: string[] } {
  const allowed = VALID_STATE_TRANSITIONS[currentState as SubscriptionState] || [];
  return {
    valid: allowed.includes(targetState as SubscriptionState),
    allowedStates: allowed,
  };
}

// Task #689: subscriptions activate with a 30-day validity window.
export const SUBSCRIPTION_VALIDITY_DAYS = 30;

export async function transitionSubscriptionState(
  subscriptionId: number,
  targetState: SubscriptionState,
  actor: { userId: string; role: string },
  eventType: string,
  metadata?: Record<string, any>,
  orderProvenance?: OrderPaymentProvenance,
): Promise<{ subscription: UserSubscription; event: SubscriptionEvent; order: Order }> {
  const transition = await transactionDb.transaction(async (tx) => {
    // Serialize competing lifecycle transitions. The row lock is deliberately
    // acquired before reading the state or evaluating catalog readiness.
    await tx.execute(sql`SELECT id FROM user_subscriptions WHERE id=${subscriptionId} FOR UPDATE`);
    const [sub] = await tx.select().from(userSubscriptions)
      .where(eq(userSubscriptions.id, subscriptionId)).limit(1);
    if (!sub) throw new Error("Subscription not found");
    // Test-funded top-ups retain their provenance on later lifecycle orders
    // too (cancel/expire/resume), not only the initial topup_activated order.
    const subMetadata = sub.metadata as Record<string, unknown> | null;
    if (!orderProvenance && subMetadata?.topUp === true &&
        subMetadata?.paymentMode === "test" && subMetadata?.paymentExecution === "simulated") {
      orderProvenance = {
        ...TOPUP_ORDER_PROVENANCE,
        source: typeof subMetadata.source === "string" ? subMetadata.source : undefined,
      };
    }

    // Broadband rows predate the shared lifecycle enum and use `pending`.
    // Treat that legacy spelling as pending_activation while retaining the
    // persisted fromState for audit compatibility.
    const validationState = sub.status === "pending" ? "pending_activation" : sub.status;
    const { valid, allowedStates } = validateStateTransition(validationState, targetState);
    if (!valid) {
      throw new Error(
        `Invalid state transition from '${sub.status}' to '${targetState}'. Allowed: ${allowedStates.join(", ") || "none"}`
      );
    }

    // Activation is an order-creating lifecycle transition. It must validate
    // the current, already-published catalog state in this same transaction,
    // with publicationCandidate=false, immediately before the write/order.
    if (targetState === "active") {
      // Prevent a concurrent plan edit/deployment from changing the source
      // commercial definition after the gate read but before the order insert.
      await tx.execute(sql`SELECT id FROM plans WHERE id=${sub.planId} FOR SHARE`);
      const nativeManual = subMetadata?.fulfillmentPath === "oxio_native_manual";
      if (nativeManual) {
        const { canActivateNativeManualTopUp } = await import("./native-manual-topup");
        const { isVerifiedOxioPlanId } = await import("./oxio-plan-attach");
        const automaticFence = subMetadata?.source === "auto_reload" ? await tx.execute(sql`
          SELECT 1 FROM auto_reload_live_attempts a JOIN auto_reload_live_items i ON i.id=a.item_id
          WHERE a.intent_id=${String(subMetadata.topUpIntentId)} AND i.user_id=${sub.userId}
            AND i.carrier_line_id=${String(subMetadata.lineId)} AND i.snapshot->>'planId'=${sub.planId}
            AND a.state IN ('helper_started','pending_reconciliation','completed')
        `) : null;
        if (!canActivateNativeManualTopUp({
          automaticFenceVerified: !!automaticFence?.rows.length,
          status: sub.status, eventType, verifiedPlan: isVerifiedOxioPlanId(sub.planId),
          metadata: subMetadata,
        })) throw new Error("Manual top-up activation requires a confirmed Dot purchase");
      } else {
        const { assertPlanPublishable } = await import("./catalog-readiness");
        await assertPlanPublishable(
          sub.planId,
          getRuntimeCatalogEnvironment(),
          { database: tx, publicationCandidate: false },
        );
      }
    }

    const fromState = sub.status;
    const beforeSnapshot = { ...sub };
    let transitionMetadata = {
      ...metadata,
      ...(orderProvenance?.metadata ?? {}),
    };
    const updateData: Partial<InsertUserSubscription> = { status: targetState };
    // Task #689: first-time activation stamps a real 30-day validity window
    // (expires_at + billing cycle) alongside activated_at, and surfaces it in
    // the event/order metadata so the completed activation order reflects it.
    if (targetState === "active" && !sub.activatedAt) {
      const activatedAt = new Date();
      const validUntil = new Date(activatedAt.getTime() + SUBSCRIPTION_VALIDITY_DAYS * 24 * 60 * 60 * 1000);
      updateData.activatedAt = activatedAt;
      updateData.expiresAt = validUntil;
      updateData.billingCycleStart = activatedAt;
      updateData.billingCycleEnd = validUntil;
      transitionMetadata = {
        ...transitionMetadata,
        activatedAt: activatedAt.toISOString(),
        validUntil: validUntil.toISOString(),
        validityDays: SUBSCRIPTION_VALIDITY_DAYS,
      };
    }
    if (targetState === "cancelled") updateData.cancelledAt = new Date();

    const [written] = await tx.update(userSubscriptions)
      .set({ ...updateData, updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(userSubscriptions.id, subscriptionId))
      .returning();
    // neon-http can return [] from RETURNING even though the UPDATE applied.
    const updated = {
      ...(written ?? sub),
      ...updateData,
    } as UserSubscription;

    const reportingOccurredAt = new Date();
    const [eventRow] = await tx.insert(subscriptionEvents).values({
      subscriptionId,
      userId: sub.userId,
      eventType,
      fromState,
      toState: targetState,
      actorId: actor.userId,
      actorRole: actor.role,
      metadata: { ...transitionMetadata, beforeSnapshot, afterSnapshot: updated },
    }).returning();
    const event = eventRow as SubscriptionEvent;
    if (!event) throw new Error("Subscription event insert did not return a row");

    const orderNumber = await generateOrderNumber({ database: tx });
    const orderData = withOrderPaymentProvenance(
      {
        orderNumber,
        userId: sub.userId,
        subscriptionId,
        planId: sub.planId,
        orderType: eventType,
        status: "completed",
        source:
          actor.role === "user" || actor.role === "tester"
            ? "self_service"
            : "staff",
        actorId: actor.userId,
        actorRole: actor.role,
        previousState: fromState,
        newState: targetState,
        // Never bind a JS null to the jsonb column — the neon-http driver
        // turns a parameterized null into "".
        metadata: transitionMetadata ?? {},
        completedAt: new Date(),
      },
      orderProvenance,
    );
    const [order] = await tx.insert(orders).values(orderData).returning();
    if (!order) throw new Error("Order insert did not return a row");
    return { subscription: updated, event, order, reportingOccurredAt };
  });
  const { subscription: updated, event, order, reportingOccurredAt } = transition;
  try {
    const { captureSubscriptionTransition } = await import("./reporting-capture");
    await captureSubscriptionTransition(updated, {
      ...event,
      createdAt: event.createdAt ?? reportingOccurredAt,
    });
  } catch (err) {
    console.error("[reporting] subscription transition capture failed:", err);
  }
  try {
    const { captureCompletedOrder } = await import("./reporting-capture");
    await captureCompletedOrder({
      ...order,
      completedAt: order.completedAt ?? new Date(),
      createdAt: order.createdAt ?? reportingOccurredAt,
    });
  } catch (err) {
    console.error("[reporting] completed-order capture failed:", err);
  }

  return { subscription: updated, event, order };
}

// ======================================
// Subscription Events
// ======================================
export async function getSubscriptionEvents(subscriptionId: number): Promise<SubscriptionEvent[]> {
  return db.select().from(subscriptionEvents)
    .where(eq(subscriptionEvents.subscriptionId, subscriptionId))
    .orderBy(desc(subscriptionEvents.createdAt));
}

export async function getSubscriptionEventsByUserId(userId: string): Promise<SubscriptionEvent[]> {
  return db.select().from(subscriptionEvents)
    .where(eq(subscriptionEvents.userId, userId))
    .orderBy(desc(subscriptionEvents.createdAt));
}

export async function createSubscriptionEvent(data: InsertSubscriptionEvent): Promise<SubscriptionEvent> {
  const [event] = await db.insert(subscriptionEvents).values(data).returning();
  return event;
}

// ======================================
// Subscription Snapshots
// ======================================
export async function getSubscriptionSnapshots(subscriptionId: number): Promise<SubscriptionSnapshot[]> {
  return db.select().from(subscriptionSnapshots)
    .where(eq(subscriptionSnapshots.subscriptionId, subscriptionId))
    .orderBy(desc(subscriptionSnapshots.createdAt));
}

export async function getSubscriptionSnapshot(id: number): Promise<SubscriptionSnapshot | undefined> {
  const [snap] = await db.select().from(subscriptionSnapshots).where(eq(subscriptionSnapshots.id, id));
  return snap;
}

export async function createSubscriptionSnapshot(data: InsertSubscriptionSnapshot): Promise<SubscriptionSnapshot> {
  const [snap] = await db.insert(subscriptionSnapshots).values(data).returning();
  return snap;
}

export async function restoreSubscriptionSnapshot(
  snapshotId: number,
  actor: { userId: string; role: string }
): Promise<{ subscription: UserSubscription; event: SubscriptionEvent }> {
  const snapshot = await getSubscriptionSnapshot(snapshotId);
  if (!snapshot) throw new Error("Snapshot not found");

  const sub = await getUserSubscription(snapshot.subscriptionId);
  if (!sub) throw new Error("Subscription not found");
  const beforeSnapshot = { ...sub };

  const snapshotData = snapshot.snapshotData as Record<string, any>;
  const {
    id: _id, createdAt: _c, updatedAt: _u,
    status: _status, userId: _uid, cancelledAt: _ca, activatedAt: _aa,
    ...restoreFields
  } = snapshotData;

  const updated = await updateUserSubscription(snapshot.subscriptionId, restoreFields);

  const [event] = await db.insert(subscriptionEvents).values({
    subscriptionId: snapshot.subscriptionId,
    userId: snapshot.userId,
    eventType: "snapshot_restored",
    fromState: sub.status,
    toState: sub.status,
    actorId: actor.userId,
    actorRole: actor.role,
    metadata: { snapshotId, snapshotName: snapshot.name, beforeSnapshot, afterSnapshot: updated },
  }).returning();

  const orderNumber = await generateOrderNumber();
  await createOrder({
    orderNumber,
    userId: snapshot.userId,
    subscriptionId: snapshot.subscriptionId,
    planId: sub.planId,
    orderType: "snapshot_restored",
    status: "completed",
    source: actor.role === "user" || actor.role === "tester" ? "self_service" : "staff",
    actorId: actor.userId,
    actorRole: actor.role,
    previousState: sub.status,
    newState: sub.status,
    metadata: { snapshotId, snapshotName: snapshot.name },
    completedAt: new Date(),
  });

  return { subscription: updated, event };
}

// ======================================
// Invoice Reminders
// ======================================
export async function getInvoiceReminders(userId: string): Promise<InvoiceReminder | undefined> {
  const [reminder] = await db.select().from(invoiceReminders).where(eq(invoiceReminders.userId, userId));
  return reminder;
}

export async function upsertInvoiceReminders(data: InsertInvoiceReminder): Promise<InvoiceReminder> {
  const existing = await getInvoiceReminders(data.userId);
  if (existing) {
    const [updated] = await db.update(invoiceReminders)
      .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(invoiceReminders.userId, data.userId))
      .returning();
    return updated;
  }
  const [created] = await db.insert(invoiceReminders).values(data).returning();
  return created;
}

// ======================================
// Usage Remaining (calculates remaining balance)
// ======================================
export async function getUsageRemaining(userId: string, subscriptionId: number) {
  const sub = await getUserSubscription(subscriptionId);
  if (!sub) throw new Error("Subscription not found");

  const plan = await getPlan(sub.planId);
  if (!plan) throw new Error("Plan not found");

  const summary = await getUsageSummary(userId, subscriptionId);
  const { calculateDataRemaining } = await import("./usage-units");

  const dataLimit = plan.generalDataAmount ?? 0;
  const voiceLimit = plan.voiceMinutes ?? 0;
  const smsLimit = plan.smsCount ?? 0;
  const voiceUnlimited = plan.voiceType === "Unlimited" || plan.markVoiceUnlimited;
  const smsUnlimited = plan.smsType === "Unlimited" || plan.markSmsUnlimited;
  const dataUnlimited = plan.generalDataAmount === null;

  return {
    hasSavedUsage: summary.totalRecords > 0,
    data: {
      used: summary.dataUsed,
      limit: dataLimit,
      remaining: calculateDataRemaining(summary.dataUsed, dataLimit),
      unit: plan.generalDataUnit || "GB",
      unlimited: dataUnlimited,
      observed: summary.dataObserved,
      available: summary.dataAvailable,
    },
    voice: {
      used: voiceLimit === 0 && !voiceUnlimited ? 0 : summary.voiceUsed,
      limit: voiceLimit,
      remaining: Math.max(0, voiceLimit - summary.voiceUsed),
      unit: "minutes",
      unlimited: voiceUnlimited,
      observed: summary.voiceObserved,
      available: summary.voiceAvailable,
    },
    sms: {
      used: smsLimit === 0 && !smsUnlimited ? 0 : summary.smsUsed,
      limit: smsLimit,
      remaining: Math.max(0, smsLimit - summary.smsUsed),
      unit: "messages",
      unlimited: smsUnlimited,
      observed: summary.smsObserved,
      available: summary.smsAvailable,
    },
    dataObserved: summary.dataObserved,
    voiceObserved: summary.voiceObserved,
    smsObserved: summary.smsObserved,
    dataAvailable: summary.dataAvailable,
    voiceAvailable: summary.voiceAvailable,
    smsAvailable: summary.smsAvailable,
  };
}

// ======================================
// Change Plan (upgrade/downgrade)
// ======================================
export async function changeSubscriptionPlan(
  subscriptionId: number,
  newPlanId: string,
  actor: { userId: string; role: string; environment?: "staging" | "production" }
): Promise<{ subscription: UserSubscription; event: SubscriptionEvent }> {
  const environment = actor.environment ?? getRuntimeCatalogEnvironment();
  const result = await transactionDb.transaction(async (tx) => {
    // Keep transition and plan-change lock ordering identical: subscription,
    // target plan, catalog policy tables, then local writes/order.
    await tx.execute(sql`
      SELECT id FROM user_subscriptions WHERE id=${subscriptionId} FOR UPDATE
    `);
    const [sub] = await tx.select().from(userSubscriptions)
      .where(eq(userSubscriptions.id, subscriptionId)).limit(1);
    if (!sub) throw new Error("Subscription not found");
    if (sub.status !== "active") {
      throw new Error("Can only change plan on an active subscription");
    }
    await tx.execute(sql`SELECT id FROM plans WHERE id=${newPlanId} FOR SHARE`);
    const { assertPlanPublishable } = await import("./catalog-readiness");
    await assertPlanPublishable(
      newPlanId,
      environment,
      { database: tx, publicationCandidate: false },
    );
    // Validate the executable graph against this same transactional catalog
    // snapshot. No local plan change can commit if its pinned fulfillment
    // acknowledgement cannot be written.
    const {
      acknowledgeSubscriptionFulfillment,
      resolvePlanFulfillmentPlan,
    } = await import("./service-order-orchestrator");
    const fulfillmentPlan = await resolvePlanFulfillmentPlan(newPlanId, tx);

    // Network slice group binding enforcement (Task #184).
    await assertUserAllowedOnPlanSlice(sub.userId, newPlanId, { database: tx });

    const oldPlanId = sub.planId;
    const beforeSnapshot = { ...sub };
    const { planChangeFulfillmentOwner } = await import("./service-order-orchestrator");
    const owner = planChangeFulfillmentOwner();
    const hasOtherCarrierOperation = fulfillmentPlan.operations.some((operation) =>
      operation.target !== "oxio");
    if (owner === "oxio" && hasOtherCarrierOperation) {
      throw new Error("Dot cannot own a plan change while another carrier owns an operation");
    }
    const oxioLine = owner === "oxio"
      ? (await tx.select({ id: oxioLines.id, lineId: oxioLines.lineId })
        .from(oxioLines)
        .where(and(
          eq(oxioLines.subscriptionId, subscriptionId),
          isNull(oxioLines.archivedAt),
          eq(oxioLines.oxioEnvironment, environment),
        )).limit(1))[0]
      : null;
    if (owner === "oxio" && !oxioLine) {
      throw new Error("Dot-owned plan change requires an active Dot line");
    }
    // A request event is intentionally distinct from plan_changed: the
    // subscription remains on oldPlanId until the outcome transaction below.
    const [event] = await tx.insert(subscriptionEvents).values({
      subscriptionId,
      userId: sub.userId,
      eventType: "plan_change_requested",
      fromState: sub.status,
      toState: sub.status,
      actorId: actor.userId,
      actorRole: actor.role,
      metadata: {
        oldPlanId,
        newPlanId,
        beforeSnapshot,
        status: "pending",
      },
    }).returning();
    if (!event) throw new Error("Subscription plan-change event could not be verified");

    const orderNumber = await generateOrderNumber({ database: tx });
    const [order] = await tx.insert(orders).values({
      orderNumber,
      userId: sub.userId,
      subscriptionId,
      planId: newPlanId,
      orderType: "plan_changed",
      status: "acknowledged",
      source: actor.role === "user" || actor.role === "tester" ? "self_service" : "staff",
      actorId: actor.userId,
      actorRole: actor.role,
      previousState: sub.status,
      newState: sub.status,
      previousPlanId: oldPlanId,
      newPlanId,
      metadata: { oldPlanId, newPlanId, status: "pending", fulfillmentOwner: owner },
      completedAt: null,
    }).returning();
    if (!order) throw new Error("Subscription plan-change order could not be verified");
    // Use this immutable local order identity, not the plan id, so A→B→A→B
    // creates four independently durable fulfillment intents. The former
    // subscription/target-plan key incorrectly replayed the first A→B order.
    const planChangeIntent = {
      version: 1,
      kind: "plan_change",
      subscriptionId,
      localOrderId: order.id,
      previousPlanId: oldPlanId,
      newPlanId,
    };
    const requestIntentHash = createHash("sha256")
      .update(JSON.stringify(planChangeIntent))
      .digest("hex");
    const [intent] = await tx.insert(subscriptionPlanChangeIntents).values({
      subscriptionId,
      localOrderId: order.id,
      previousPlanId: oldPlanId,
      newPlanId,
      requestIntentHash,
      actorId: actor.userId,
      actorRole: actor.role,
      status: "pending",
    }).returning();
    if (!intent) throw new Error("Subscription plan-change intent could not be verified");
    const additionalOperations = owner === "oxio" && oxioLine
      ? [{
        key: "oxio-plan-change",
        target: "oxio" as const,
        request: {
          operation: "attach_topup_plan" as const,
          lineId: oxioLine.lineId,
          planId: newPlanId,
        },
        contractVersion: "oxio-user-plan-v1",
      }]
      : undefined;
    const fulfillment = await acknowledgeSubscriptionFulfillment({
      userId: sub.userId,
      subscriptionId,
      localOrderId: order.id,
      planId: newPlanId,
      idempotencyKey: `subscription:${subscriptionId}:plan_change:order:${order.id}`,
      orderKind: "plan_change",
      requestedResources: {
        requestIntentHash,
        planChange: planChangeIntent,
      },
      additionalOperations,
    }, { database: tx });
    await tx.update(subscriptionPlanChangeIntents).set({
      fulfillmentOrderId: fulfillment.fulfillment.id,
      updatedAt: new Date(),
    }).where(eq(subscriptionPlanChangeIntents.id, intent.id));
    return { subscription: sub, event, order, fulfillment };
  });

  // The acknowledgement is durable now. Kicking the worker is deliberately
  // post-commit: a crash here is recoverable from the acknowledgement, while
  // dispatching in the transaction could provision a rolled-back plan change.
  if (!result.fulfillment.replayed && result.fulfillment.fulfillment.status === "acknowledged") {
    void import("./service-fulfillment-worker")
      .then(({ dispatchFulfillmentOrder }) =>
        dispatchFulfillmentOrder(result.fulfillment.fulfillment.id))
      .catch((error) => console.error(
        "[fulfillment-dispatch] plan-change dispatch failed:",
        error instanceof Error ? error.message : "unknown",
      ));
  }
  return { subscription: result.subscription, event: result.event };
}

// ======================================
// Get user's group info
// ======================================
export async function getUserGroup(userId: string): Promise<Group | undefined> {
  const user = await getUser(userId);
  if (!user?.groupId) return undefined;
  return getGroup(user.groupId);
}

// ======================================
// Orders
// ======================================
export async function generateOrderNumber(options: { database?: any } = {}): Promise<string> {
  const database = options.database ?? db;
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, "");
  // Task #659 — the sequence is created by startup migrations, but self-heal
  // here too (create-on-demand) so an order can never fail with
  // `relation "order_number_seq" does not exist` in any environment.
  const next = async () =>
    database.execute(sql`SELECT nextval('order_number_seq') as seq`);
  let result;
  try {
    result = await next();
  } catch (err: any) {
    const msg = String(err?.message || "");
    if (err?.code === "42P01" || /order_number_seq.*does not exist|does not exist.*order_number_seq/i.test(msg)) {
      await database.execute(sql`CREATE SEQUENCE IF NOT EXISTS order_number_seq`);
      // Task #660 — a freshly (re)created sequence restarts at 1 and collides
      // with orders_order_number_key when orders already exist for the day.
      // Align it past the highest existing numeric suffix before use.
      await database.execute(sql`
        DO $$
        DECLARE mx BIGINT;
        BEGIN
          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'orders') THEN
            SELECT COALESCE(MAX(split_part(order_number, '-', 3)::BIGINT), 0) INTO mx
              FROM orders WHERE order_number ~ '^ORD-\\d{8}-\\d+$';
            IF mx > 0 THEN
              PERFORM setval('order_number_seq',
                GREATEST(mx, (SELECT COALESCE(last_value, 0) FROM order_number_seq)));
            END IF;
          END IF;
        END $$;
      `);
      result = await next();
    } else {
      throw err;
    }
  }
  const row = result.rows[0];
  const seq = String(row.seq).padStart(6, "0");
  return `ORD-${dateStr}-${seq}`;
}

export async function createOrder(data: InsertOrder): Promise<Order> {
  const reportingOccurredAt = new Date();
  const [order] = await db.insert(orders).values(data).returning();
  if (order?.status === "completed") {
    try {
      const { captureCompletedOrder } = await import("./reporting-capture");
      await captureCompletedOrder({
        ...order,
        completedAt: order.completedAt ?? data.completedAt ?? reportingOccurredAt,
        createdAt: order.createdAt ?? reportingOccurredAt,
      });
    } catch (err) {
      console.error("[reporting] completed-order capture failed:", err);
    }
  }
  return order;
}

export async function getOrder(id: number): Promise<Order | undefined> {
  const [order] = await db.select().from(orders).where(eq(orders.id, id));
  return order;
}

export async function updateOrder(id: number, data: Partial<InsertOrder>): Promise<Order> {
  const [order] = await db.update(orders)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(orders.id, id))
    .returning();
  return order;
}

export async function completeOrder(id: number): Promise<Order> {
  const reportingOccurredAt = new Date();
  const [order] = await db.update(orders)
    .set({ status: "completed", completedAt: reportingOccurredAt, updatedAt: reportingOccurredAt })
    .where(eq(orders.id, id))
    .returning();
  if (order) {
    try {
      const { captureCompletedOrder } = await import("./reporting-capture");
      await captureCompletedOrder({
        ...order,
        completedAt: order.completedAt ?? reportingOccurredAt,
      });
    } catch (err) {
      console.error("[reporting] completed-order capture failed:", err);
    }
  }
  return order;
}

export async function failOrder(id: number, reason: string): Promise<Order> {
  const [order] = await db.update(orders)
    .set({ status: "failed", failedAt: sql`CURRENT_TIMESTAMP`, failureReason: reason, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(orders.id, id))
    .returning();
  return order;
}

export async function getOrders(options?: {
  limit?: number;
  offset?: number;
  status?: string;
  orderType?: string;
  source?: string;
  userId?: string;
  search?: string;
  sortBy?: string;
  sortDirection?: string;
}): Promise<{ orders: Order[]; total: number }> {
  const conditions: SQL[] = [];

  if (options?.status && options.status !== "all") {
    conditions.push(eq(orders.status, options.status));
  }
  if (options?.orderType && options.orderType !== "all") {
    conditions.push(eq(orders.orderType, options.orderType));
  }
  if (options?.source && options.source !== "all") {
    conditions.push(eq(orders.source, options.source));
  }
  if (options?.userId) {
    conditions.push(eq(orders.userId, options.userId));
  }
  if (options?.search) {
    conditions.push(
      or(
        ilike(orders.orderNumber, `%${options.search}%`),
        ilike(orders.userId, `%${options.search}%`),
        ilike(orders.notes || "", `%${options.search}%`)
      )!
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [totalResult] = await db.select({ count: count() }).from(orders).where(whereClause);
  const total = totalResult?.count ?? 0;

  let sortColumn: any = orders.createdAt;
  if (options?.sortBy === "orderNumber") sortColumn = orders.orderNumber;
  else if (options?.sortBy === "status") sortColumn = orders.status;
  else if (options?.sortBy === "orderType") sortColumn = orders.orderType;
  else if (options?.sortBy === "updatedAt") sortColumn = orders.updatedAt;

  const sortDir = options?.sortDirection === "asc" ? sortColumn : desc(sortColumn);

  const results = await db.select().from(orders)
    .where(whereClause)
    .orderBy(sortDir)
    .limit(options?.limit ?? 25)
    .offset(options?.offset ?? 0);

  return { orders: results, total };
}

export async function getOrderStats(): Promise<{
  total: number;
  pending: number;
  processing: number;
  completed: number;
  failed: number;
}> {
  const all = await db.select({ count: count() }).from(orders);
  const pending = await db.select({ count: count() }).from(orders).where(eq(orders.status, "pending"));
  const processing = await db.select({ count: count() }).from(orders).where(eq(orders.status, "processing"));
  const completed = await db.select({ count: count() }).from(orders).where(eq(orders.status, "completed"));
  const failed = await db.select({ count: count() }).from(orders).where(eq(orders.status, "failed"));

  return {
    total: all[0]?.count ?? 0,
    pending: pending[0]?.count ?? 0,
    processing: processing[0]?.count ?? 0,
    completed: completed[0]?.count ?? 0,
    failed: failed[0]?.count ?? 0,
  };
}

// Brand Network Configurations
export async function getBrandNetworkConfigs(brandId?: string) {
  if (brandId) {
    return await db.select().from(brandNetworkConfigs).where(eq(brandNetworkConfigs.brandId, brandId)).orderBy(desc(brandNetworkConfigs.createdAt));
  }
  return await db.select().from(brandNetworkConfigs).orderBy(desc(brandNetworkConfigs.createdAt));
}

export async function getBrandNetworkConfigsByType(brandId: string, configType: string) {
  return await db.select().from(brandNetworkConfigs)
    .where(and(eq(brandNetworkConfigs.brandId, brandId), eq(brandNetworkConfigs.configType, configType)))
    .orderBy(desc(brandNetworkConfigs.createdAt));
}

export async function createBrandNetworkConfig(data: InsertBrandNetworkConfig) {
  const [config] = await db.insert(brandNetworkConfigs).values(data).returning();
  return config;
}

export async function updateBrandNetworkConfig(id: number, data: Partial<InsertBrandNetworkConfig>) {
  const [updated] = await db.update(brandNetworkConfigs)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(brandNetworkConfigs.id, id))
    .returning();
  return updated;
}

export async function deleteBrandNetworkConfig(id: number) {
  await db.delete(brandNetworkConfigs).where(eq(brandNetworkConfigs.id, id));
}

// Maintenance Operations (MOPs)
export async function getMaintenanceOperations(filters?: { brandId?: string; status?: string; changeType?: string }) {
  let query = db.select().from(maintenanceOperations);
  const conditions = [];
  if (filters?.brandId) conditions.push(eq(maintenanceOperations.brandId, filters.brandId));
  if (filters?.status) conditions.push(eq(maintenanceOperations.status, filters.status));
  if (filters?.changeType) conditions.push(eq(maintenanceOperations.changeType, filters.changeType));
  if (conditions.length > 0) {
    query = query.where(and(...conditions)) as any;
  }
  return await query.orderBy(desc(maintenanceOperations.createdAt));
}

export async function getMaintenanceOperation(id: number) {
  const [mop] = await db.select().from(maintenanceOperations).where(eq(maintenanceOperations.id, id));
  return mop;
}

export async function createMaintenanceOperation(data: InsertMaintenanceOperation) {
  const [mop] = await db.insert(maintenanceOperations).values(data).returning();
  return mop;
}

export async function updateMaintenanceOperation(id: number, data: Partial<InsertMaintenanceOperation>) {
  const [updated] = await db.update(maintenanceOperations)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(maintenanceOperations.id, id))
    .returning();
  return updated;
}

export async function getNextMopNumber(): Promise<string> {
  const result = await db.execute(sql`SELECT nextval('mop_number_seq') as val`);
  const seq = (result as any).rows?.[0]?.val || (result as any)[0]?.val || 1;
  return `MOP-${String(seq).padStart(5, '0')}`;
}

// ===== Retrospectives (Operations Eureka Log) =====

export interface RetrospectiveFilters {
  sourceType?: string;
  sourceId?: string;
  brandId?: string;
  tag?: string;
  search?: string;
  dateFrom?: Date;
  dateTo?: Date;
  limit?: number;
  offset?: number;
}

export async function getRetrospectives(filters?: RetrospectiveFilters): Promise<Retrospective[]> {
  const conditions: SQL[] = [];
  if (filters?.sourceType) conditions.push(eq(retrospectives.sourceType, filters.sourceType));
  if (filters?.sourceId) conditions.push(eq(retrospectives.sourceId, filters.sourceId));
  if (filters?.brandId) conditions.push(eq(retrospectives.brandId, filters.brandId));
  if (filters?.tag) {
    conditions.push(sql`${retrospectives.tags} && ARRAY[${filters.tag}]::text[]`);
  }
  if (filters?.dateFrom) {
    conditions.push(sql`COALESCE(${retrospectives.occurredAt}, ${retrospectives.createdAt}) >= ${filters.dateFrom}`);
  }
  if (filters?.dateTo) {
    conditions.push(sql`COALESCE(${retrospectives.occurredAt}, ${retrospectives.createdAt}) <= ${filters.dateTo}`);
  }
  if (filters?.search) {
    const term = `%${filters.search}%`;
    conditions.push(
      or(
        ilike(retrospectives.title, term),
        ilike(retrospectives.whatHappened, term),
        ilike(retrospectives.rootCause, term),
        ilike(retrospectives.eureka, term),
        ilike(retrospectives.eli10, term),
      ) as SQL,
    );
  }
  const limitVal = filters?.limit ?? 200;
  const offsetVal = filters?.offset ?? 0;
  const base = db.select().from(retrospectives);
  const q = conditions.length > 0 ? base.where(and(...conditions)) : base;
  return await q.orderBy(desc(retrospectives.createdAt)).limit(limitVal).offset(offsetVal);
}

export interface MissingRetroItem {
  sourceType: "ticket" | "network_alert";
  sourceId: string;
  sourceLabel: string;
  title: string;
  occurredAt: Date | null;
  severity?: string;
  priority?: string;
  brandId?: string | null;
  tags?: string[];
}

export async function getMissingRetrospectives(opts?: { limit?: number }): Promise<MissingRetroItem[]> {
  const limit = opts?.limit ?? 25;
  const items: MissingRetroItem[] = [];

  try {
    const ticketRows = await db
      .select({
        id: supportTickets.id,
        ticketNumber: supportTickets.ticketNumber,
        subject: supportTickets.subject,
        priority: supportTickets.priority,
        resolvedAt: supportTickets.resolvedAt,
        tags: supportTickets.tags,
      })
      .from(supportTickets)
      .where(
        and(
          or(eq(supportTickets.priority, "urgent"), eq(supportTickets.priority, "high")) as SQL,
          or(eq(supportTickets.status, "resolved"), eq(supportTickets.status, "closed")) as SQL,
        ),
      )
      .orderBy(desc(supportTickets.resolvedAt))
      .limit(limit);

    if (ticketRows.length > 0) {
      const ids = ticketRows.map((t) => String(t.id));
      const existing = await db
        .select({ sourceId: retrospectives.sourceId })
        .from(retrospectives)
        .where(and(eq(retrospectives.sourceType, "ticket"), inArray(retrospectives.sourceId, ids)));
      const have = new Set(existing.map((r) => r.sourceId));
      for (const t of ticketRows) {
        if (!have.has(String(t.id))) {
          items.push({
            sourceType: "ticket",
            sourceId: String(t.id),
            sourceLabel: t.ticketNumber,
            title: t.subject,
            occurredAt: t.resolvedAt,
            priority: t.priority,
            tags: t.tags ?? [],
          });
        }
      }
    }
  } catch (err) {
    console.error("[retrospectives] missing tickets lookup failed:", err);
  }

  try {
    const alertRows = await db
      .select({
        id: networkAlerts.id,
        title: networkAlerts.title,
        severity: networkAlerts.severity,
        type: networkAlerts.type,
        region: networkAlerts.region,
        status: networkAlerts.status,
        resolvedAt: networkAlerts.resolvedAt,
        lastSeenAt: networkAlerts.lastSeenAt,
      })
      .from(networkAlerts)
      .where(
        and(
          or(eq(networkAlerts.severity, "critical"), eq(networkAlerts.severity, "high")) as SQL,
          or(eq(networkAlerts.status, "acknowledged"), eq(networkAlerts.status, "resolved")) as SQL,
        ),
      )
      .orderBy(desc(networkAlerts.lastSeenAt))
      .limit(limit);

    if (alertRows.length > 0) {
      const ids = alertRows.map((a) => String(a.id));
      const existing = await db
        .select({ sourceId: retrospectives.sourceId })
        .from(retrospectives)
        .where(and(eq(retrospectives.sourceType, "network_alert"), inArray(retrospectives.sourceId, ids)));
      const have = new Set(existing.map((r) => r.sourceId));
      for (const a of alertRows) {
        if (!have.has(String(a.id))) {
          const tags = [a.type, a.severity, a.region].filter(Boolean) as string[];
          items.push({
            sourceType: "network_alert",
            sourceId: String(a.id),
            sourceLabel: `Alert ${String(a.id).slice(0, 8)}`,
            title: a.title,
            occurredAt: a.resolvedAt ?? a.lastSeenAt,
            severity: a.severity,
            tags,
          });
        }
      }
    }
  } catch (err) {
    console.error("[retrospectives] missing alerts lookup failed:", err);
  }

  return items.slice(0, limit);
}

export async function getRetrospective(id: string): Promise<Retrospective | undefined> {
  const [row] = await db.select().from(retrospectives).where(eq(retrospectives.id, id));
  return row;
}

export async function getRetrospectivesBySource(sourceType: string, sourceId: string): Promise<Retrospective[]> {
  return await db
    .select()
    .from(retrospectives)
    .where(and(eq(retrospectives.sourceType, sourceType), eq(retrospectives.sourceId, sourceId)))
    .orderBy(desc(retrospectives.createdAt));
}

export async function getRelatedRetrospectives(opts: {
  brandId?: string | null;
  tags?: string[];
  keywords?: string[];
  excludeSourceType?: string;
  excludeSourceId?: string;
  limit?: number;
}): Promise<Retrospective[]> {
  const limit = opts.limit ?? 5;
  const matchClauses: SQL[] = [];
  if (opts.brandId) matchClauses.push(eq(retrospectives.brandId, opts.brandId));
  if (opts.tags && opts.tags.length > 0) {
    matchClauses.push(
      sql`${retrospectives.tags} && ARRAY[${sql.join(opts.tags.map((t) => sql`${t}`), sql`, `)}]::text[]`,
    );
  }
  if (opts.keywords && opts.keywords.length > 0) {
    for (const kw of opts.keywords) {
      const term = `%${kw}%`;
      matchClauses.push(
        or(
          ilike(retrospectives.title, term),
          ilike(retrospectives.eureka, term),
          ilike(retrospectives.rootCause, term),
          ilike(retrospectives.whatHappened, term),
        ) as SQL,
      );
    }
  }

  const whereClauses: SQL[] = [];
  if (matchClauses.length > 0) {
    whereClauses.push(matchClauses.length === 1 ? matchClauses[0] : (or(...matchClauses) as SQL));
  }
  if (opts.excludeSourceType && opts.excludeSourceId) {
    whereClauses.push(
      sql`NOT (${retrospectives.sourceType} = ${opts.excludeSourceType} AND ${retrospectives.sourceId} = ${opts.excludeSourceId})`,
    );
  }

  const base = db.select().from(retrospectives);
  if (whereClauses.length === 0) {
    return await base.orderBy(desc(retrospectives.createdAt)).limit(limit);
  }
  return await base.where(and(...whereClauses)).orderBy(desc(retrospectives.createdAt)).limit(limit);
}

export async function createRetrospective(data: InsertRetrospective): Promise<Retrospective> {
  const [row] = await db.insert(retrospectives).values(data).returning();
  return row;
}

export async function updateRetrospective(id: string, data: Partial<InsertRetrospective>): Promise<Retrospective | undefined> {
  const [row] = await db
    .update(retrospectives)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(retrospectives.id, id))
    .returning();
  return row;
}

export async function deleteRetrospective(id: string): Promise<boolean> {
  const result: any = await db.delete(retrospectives).where(eq(retrospectives.id, id));
  return (result?.rowCount ?? 0) > 0;
}

// ===== Incident Investigations (Task #169) =====
import {
  investigations,
  investigationSnapshots,
  investigationReproSteps,
  investigationActivity,
  investigationAttachments,
  investigationAttachmentBlobs,
  type Investigation,
  type InsertInvestigation,
  type InvestigationSnapshot,
  type InsertInvestigationSnapshot,
  type InvestigationReproStep,
  type InsertInvestigationReproStep,
  type InvestigationActivity,
  type InsertInvestigationActivity,
  type InvestigationAttachment,
  type InsertInvestigationAttachment,
} from "@shared/schema";

export interface InvestigationFilters {
  status?: string;
  severity?: string;
  subscriberId?: string;
  ticketId?: number;
  brandId?: string;
  ownerUserId?: string;
  tag?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export async function getInvestigations(filters?: InvestigationFilters): Promise<Investigation[]> {
  const conds: SQL[] = [];
  if (filters?.status) conds.push(eq(investigations.status, filters.status));
  if (filters?.severity) conds.push(eq(investigations.severity, filters.severity));
  if (filters?.subscriberId) conds.push(eq(investigations.subscriberId, filters.subscriberId));
  if (typeof filters?.ticketId === "number") conds.push(eq(investigations.ticketId, filters.ticketId));
  if (filters?.brandId) conds.push(eq(investigations.brandId, filters.brandId));
  if (filters?.ownerUserId) conds.push(eq(investigations.ownerUserId, filters.ownerUserId));
  if (filters?.tag) {
    conds.push(sql`${investigations.tags} && ARRAY[${filters.tag}]::text[]`);
  }
  if (filters?.search) {
    const term = `%${filters.search}%`;
    conds.push(
      or(
        ilike(investigations.title, term),
        ilike(investigations.summary, term),
        ilike(investigations.subscriberLabel, term),
        ilike(investigations.ticketLabel, term),
        ilike(investigations.subscriberId, term),
      ) as SQL,
    );
  }
  const limitVal = filters?.limit ?? 200;
  const offsetVal = filters?.offset ?? 0;
  const base = db.select().from(investigations);
  const q = conds.length > 0 ? base.where(and(...conds)) : base;
  return await q.orderBy(desc(investigations.lastActivityAt)).limit(limitVal).offset(offsetVal);
}

export async function touchInvestigationActivity(id: string): Promise<void> {
  await db
    .update(investigations)
    .set({ lastActivityAt: new Date(), updatedAt: new Date() })
    .where(eq(investigations.id, id));
}

export async function getInvestigation(id: string): Promise<Investigation | undefined> {
  const [row] = await db.select().from(investigations).where(eq(investigations.id, id));
  return row;
}

export async function createInvestigation(data: InsertInvestigation): Promise<Investigation> {
  const [row] = await db.insert(investigations).values(data).returning();
  return row;
}

export async function updateInvestigation(
  id: string,
  data: Partial<InsertInvestigation> & { closedAt?: Date | null; closedByUserId?: string | null },
): Promise<Investigation | undefined> {
  const [row] = await db
    .update(investigations)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(investigations.id, id))
    .returning();
  return row;
}

export async function deleteInvestigation(id: string): Promise<boolean> {
  const result = await db.delete(investigations).where(eq(investigations.id, id));
  return ((result as { rowCount?: number }).rowCount ?? 0) > 0;
}

export async function getInvestigationSnapshots(investigationId: string): Promise<InvestigationSnapshot[]> {
  return await db
    .select()
    .from(investigationSnapshots)
    .where(eq(investigationSnapshots.investigationId, investigationId))
    .orderBy(desc(investigationSnapshots.capturedAt));
}

export async function createInvestigationSnapshot(data: InsertInvestigationSnapshot): Promise<InvestigationSnapshot> {
  const [row] = await db.insert(investigationSnapshots).values(data).returning();
  return row;
}

export async function getInvestigationReproSteps(investigationId: string): Promise<InvestigationReproStep[]> {
  return await db
    .select()
    .from(investigationReproSteps)
    .where(eq(investigationReproSteps.investigationId, investigationId))
    .orderBy(investigationReproSteps.position);
}

export async function createInvestigationReproStep(data: InsertInvestigationReproStep): Promise<InvestigationReproStep> {
  const [row] = await db.insert(investigationReproSteps).values(data).returning();
  return row;
}

export async function deleteInvestigationReproStep(id: string): Promise<boolean> {
  const result = await db.delete(investigationReproSteps).where(eq(investigationReproSteps.id, id));
  return ((result as { rowCount?: number }).rowCount ?? 0) > 0;
}

export async function replaceInvestigationReproSteps(
  investigationId: string,
  steps: { description: string; expectedResult?: string | null; actualResult?: string | null }[],
): Promise<InvestigationReproStep[]> {
  await db.delete(investigationReproSteps).where(eq(investigationReproSteps.investigationId, investigationId));
  if (steps.length === 0) return [];
  const rows = steps.map((s, i) => ({
    investigationId,
    position: i,
    description: s.description,
    expectedResult: s.expectedResult ?? null,
    actualResult: s.actualResult ?? null,
  }));
  return await db.insert(investigationReproSteps).values(rows).returning();
}

export async function getInvestigationActivity(investigationId: string): Promise<InvestigationActivity[]> {
  return await db
    .select()
    .from(investigationActivity)
    .where(eq(investigationActivity.investigationId, investigationId))
    .orderBy(desc(investigationActivity.createdAt));
}

export async function createInvestigationActivity(data: InsertInvestigationActivity): Promise<InvestigationActivity> {
  const [row] = await db.insert(investigationActivity).values(data).returning();
  return row;
}

export async function getInvestigationAttachments(investigationId: string): Promise<InvestigationAttachment[]> {
  return await db
    .select()
    .from(investigationAttachments)
    .where(eq(investigationAttachments.investigationId, investigationId))
    .orderBy(desc(investigationAttachments.createdAt));
}

export async function getInvestigationAttachment(id: string): Promise<InvestigationAttachment | undefined> {
  const [row] = await db.select().from(investigationAttachments).where(eq(investigationAttachments.id, id));
  return row;
}

export async function createInvestigationAttachment(
  data: InsertInvestigationAttachment,
): Promise<InvestigationAttachment> {
  const [row] = await db.insert(investigationAttachments).values(data).returning();
  return row;
}

export async function updateInvestigationAttachmentActivity(
  id: string,
  activityId: string | null,
): Promise<void> {
  await db
    .update(investigationAttachments)
    .set({ activityId })
    .where(eq(investigationAttachments.id, id));
}

export async function updateInvestigationAttachmentUrl(
  id: string,
  url: string,
): Promise<void> {
  await db
    .update(investigationAttachments)
    .set({ url })
    .where(eq(investigationAttachments.id, id));
}

export async function deleteInvestigationAttachment(id: string): Promise<boolean> {
  const result = await db.delete(investigationAttachments).where(eq(investigationAttachments.id, id));
  return ((result as { rowCount?: number }).rowCount ?? 0) > 0;
}

export async function persistInvestigationAttachmentBlob(
  attachmentId: string,
  mimeType: string,
  buffer: Buffer,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO investigation_attachment_blobs (attachment_id, mime_type, size_bytes, content)
    VALUES (${attachmentId}, ${mimeType}, ${buffer.length}, ${buffer})
    ON CONFLICT (attachment_id) DO UPDATE
      SET mime_type = EXCLUDED.mime_type,
          size_bytes = EXCLUDED.size_bytes,
          content = EXCLUDED.content,
          created_at = now()
  `);
}

export async function getInvestigationAttachmentBlob(
  attachmentId: string,
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  try {
    const exists: any = await db.execute(sql`
      SELECT 1 AS hit
      WHERE EXISTS (
        SELECT 1 FROM investigation_attachment_blobs WHERE attachment_id = ${attachmentId}
      )
    `);
    const existsRows: any[] = Array.isArray(exists) ? exists : (exists?.rows ?? []);
    if (existsRows.length === 0) return null;
    const result: any = await db.execute(sql`
      SELECT content, mime_type FROM investigation_attachment_blobs
      WHERE attachment_id = ${attachmentId} LIMIT 1
    `);
    const rows: any[] = Array.isArray(result) ? result : (result?.rows ?? []);
    const row = rows[0];
    if (!row) return null;
    const raw = row.content;
    const buffer = Buffer.isBuffer(raw)
      ? raw
      : typeof raw === "string"
        ? Buffer.from(raw.startsWith("\\x") ? raw.slice(2) : raw, "hex")
        : Buffer.from(raw);
    return { buffer, mimeType: (row.mime_type as string) || "application/octet-stream" };
  } catch (err) {
    console.error(`[investigation-attachments] blob read failed for ${attachmentId}:`, err);
    return null;
  }
}

// ===== Lifecycle Configurations =====

export async function getLifecycleConfigurations() {
  return await db.select().from(lifecycleConfigurations).orderBy(desc(lifecycleConfigurations.createdAt));
}

export async function getLifecycleConfiguration(id: string) {
  const [config] = await db.select().from(lifecycleConfigurations).where(eq(lifecycleConfigurations.id, id));
  return config;
}

export async function createLifecycleConfiguration(data: InsertLifecycleConfiguration) {
  const [config] = await db.insert(lifecycleConfigurations).values(data).returning();
  return config;
}

export async function updateLifecycleConfiguration(id: string, data: Partial<InsertLifecycleConfiguration>) {
  const [updated] = await db.update(lifecycleConfigurations)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(lifecycleConfigurations.id, id))
    .returning();
  return updated;
}

export async function deleteLifecycleConfiguration(id: string) {
  const result = await db.delete(lifecycleConfigurations).where(eq(lifecycleConfigurations.id, id));
  return (result.rowCount ?? 0) > 0;
}

export async function getSubscriberLifecycleOverview() {
  const result = await db
    .select({
      status: userSubscriptions.status,
      count: count(),
    })
    .from(userSubscriptions)
    .groupBy(userSubscriptions.status);
  return result;
}

export async function getSubscribersByState(state: string, limit_val: number = 50, offset_val: number = 0) {
  const baseQuery = db
    .select({
      id: userSubscriptions.id,
      userId: userSubscriptions.userId,
      planId: userSubscriptions.planId,
      status: userSubscriptions.status,
      msisdn: userSubscriptions.msisdn,
      activatedAt: userSubscriptions.activatedAt,
      expiresAt: userSubscriptions.expiresAt,
      createdAt: userSubscriptions.createdAt,
      userName: users.name,
      userEmail: users.email,
      planName: plans.name,
    })
    .from(userSubscriptions)
    .leftJoin(users, eq(userSubscriptions.userId, users.id))
    .leftJoin(plans, eq(userSubscriptions.planId, plans.id));

  const finalQuery = state && state !== "all"
    ? baseQuery.where(eq(userSubscriptions.status, state))
    : baseQuery;

  return await finalQuery.orderBy(desc(userSubscriptions.createdAt)).limit(limit_val).offset(offset_val);
}

export async function getLifecycleEvents(filters?: { eventType?: string; subscriberId?: number; dateFrom?: Date; dateTo?: Date; limit?: number; offset?: number }) {
  const conditions: SQL[] = [];
  if (filters?.eventType) {
    conditions.push(eq(subscriptionEvents.eventType, filters.eventType));
  }
  if (filters?.subscriberId) {
    conditions.push(eq(subscriptionEvents.subscriptionId, filters.subscriberId));
  }
  if (filters?.dateFrom) {
    conditions.push(gte(subscriptionEvents.createdAt, filters.dateFrom));
  }
  if (filters?.dateTo) {
    conditions.push(lte(subscriptionEvents.createdAt, filters.dateTo));
  }

  const limit_val = filters?.limit || 50;
  const offset_val = filters?.offset || 0;

  const baseQuery = db
    .select({
      id: subscriptionEvents.id,
      subscriptionId: subscriptionEvents.subscriptionId,
      userId: subscriptionEvents.userId,
      eventType: subscriptionEvents.eventType,
      fromState: subscriptionEvents.fromState,
      toState: subscriptionEvents.toState,
      actorId: subscriptionEvents.actorId,
      actorRole: subscriptionEvents.actorRole,
      metadata: subscriptionEvents.metadata,
      createdAt: subscriptionEvents.createdAt,
      userName: users.name,
      userEmail: users.email,
    })
    .from(subscriptionEvents)
    .leftJoin(users, eq(subscriptionEvents.userId, users.id));

  const finalQuery = conditions.length > 0
    ? baseQuery.where(and(...conditions))
    : baseQuery;

  return await finalQuery.orderBy(desc(subscriptionEvents.createdAt)).limit(limit_val).offset(offset_val);
}

export async function getLifecycleStats() {
  const now = new Date();
  const twentyFourHoursAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  const [activeCount] = await db
    .select({ count: count() })
    .from(userSubscriptions)
    .where(eq(userSubscriptions.status, "active"));

  const [graceCount] = await db
    .select({ count: count() })
    .from(userSubscriptions)
    .where(eq(userSubscriptions.status, "grace_period"));

  const [suspendedCount] = await db
    .select({ count: count() })
    .from(userSubscriptions)
    .where(eq(userSubscriptions.status, "suspended"));

  const [recentEventsCount] = await db
    .select({ count: count() })
    .from(subscriptionEvents)
    .where(gte(subscriptionEvents.createdAt, twentyFourHoursAgo));

  const [activeRulesCount] = await db
    .select({ count: count() })
    .from(lifecycleConfigurations)
    .where(eq(lifecycleConfigurations.isActive, true));

  return {
    totalActive: activeCount?.count || 0,
    inGracePeriod: graceCount?.count || 0,
    suspended: suspendedCount?.count || 0,
    recentEvents: recentEventsCount?.count || 0,
    activeRules: activeRulesCount?.count || 0,
  };
}
// ============================================================================
// Network Slices, APN Catalog, QoS Profiles & Bindings (Task #184)
// All CRUD here is brand-scoped: when callerBrandId is provided we filter
// rows to that brand OR catalog-wide rows (brand_id IS NULL). Admin/Owner
// callers should pass `null` to read across all brands.
// ============================================================================

function brandScopeWhere(column: any, brandId: string | null | undefined) {
  if (brandId === null || brandId === undefined) return undefined;
  return or(eq(column, brandId), isNull(column));
}

// --- QoS Profiles ----------------------------------------------------------
export async function listQosProfiles(brandId: string | null = null): Promise<QosProfile[]> {
  const where = brandScopeWhere(qosProfiles.brandId, brandId);
  const q = where
    ? db.select().from(qosProfiles).where(where)
    : db.select().from(qosProfiles);
  return await q.orderBy(desc(qosProfiles.createdAt));
}
export async function getQosProfile(id: string): Promise<QosProfile | undefined> {
  const [row] = await db.select().from(qosProfiles).where(eq(qosProfiles.id, id));
  return row;
}
export async function createQosProfile(data: InsertQosProfile): Promise<QosProfile> {
  const [row] = await db.insert(qosProfiles).values(data).returning();
  return row;
}
export async function updateQosProfile(id: string, data: Partial<InsertQosProfile>): Promise<QosProfile | undefined> {
  const [row] = await db.update(qosProfiles)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(qosProfiles.id, id))
    .returning();
  return row;
}
export async function deleteQosProfile(id: string): Promise<boolean> {
  const rows = await db.delete(qosProfiles).where(eq(qosProfiles.id, id)).returning();
  return rows.length > 0;
}

// --- APN Catalog -----------------------------------------------------------
export async function listApnCatalog(brandId: string | null = null): Promise<ApnCatalogEntry[]> {
  const where = brandScopeWhere(apnCatalog.brandId, brandId);
  const q = where
    ? db.select().from(apnCatalog).where(where)
    : db.select().from(apnCatalog);
  return await q.orderBy(desc(apnCatalog.createdAt));
}
export async function getApnCatalogEntry(id: string): Promise<ApnCatalogEntry | undefined> {
  const [row] = await db.select().from(apnCatalog).where(eq(apnCatalog.id, id));
  return row;
}
export async function createApnCatalogEntry(data: InsertApnCatalogEntry): Promise<ApnCatalogEntry> {
  const [row] = await db.insert(apnCatalog).values(data).returning();
  return row;
}
export async function updateApnCatalogEntry(id: string, data: Partial<InsertApnCatalogEntry>): Promise<ApnCatalogEntry | undefined> {
  const [row] = await db.update(apnCatalog)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(apnCatalog.id, id))
    .returning();
  return row;
}
export async function deleteApnCatalogEntry(id: string): Promise<boolean> {
  const rows = await db.delete(apnCatalog).where(eq(apnCatalog.id, id)).returning();
  return rows.length > 0;
}

// --- Network Slices --------------------------------------------------------
export async function listNetworkSlices(brandId: string | null = null): Promise<NetworkSlice[]> {
  const where = brandScopeWhere(networkSlices.brandId, brandId);
  const q = where
    ? db.select().from(networkSlices).where(where)
    : db.select().from(networkSlices);
  return await q.orderBy(desc(networkSlices.createdAt));
}
export async function getNetworkSlice(
  id: string,
  options: { database?: any } = {},
): Promise<NetworkSlice | undefined> {
  const database = options.database ?? db;
  const [row] = await database.select().from(networkSlices).where(eq(networkSlices.id, id));
  return row;
}
export async function getNetworkSliceBySlug(
  slug: string,
  brandId: string | null = null,
  options: { database?: any } = {},
): Promise<NetworkSlice | undefined> {
  const database = options.database ?? db;
  const conditions = [eq(networkSlices.slug, slug)];
  if (brandId === null) {
    conditions.push(isNull(networkSlices.brandId));
  } else {
    conditions.push(eq(networkSlices.brandId, brandId));
  }
  const [row] = await database.select().from(networkSlices).where(and(...conditions));
  return row;
}
export async function createNetworkSlice(data: InsertNetworkSlice): Promise<NetworkSlice> {
  const [row] = await db.insert(networkSlices).values(data).returning();
  return row;
}
export async function updateNetworkSlice(id: string, data: Partial<InsertNetworkSlice>): Promise<NetworkSlice | undefined> {
  const [row] = await db.update(networkSlices)
    .set({ ...data, updatedAt: new Date() })
    .where(eq(networkSlices.id, id))
    .returning();
  return row;
}
export async function deleteNetworkSlice(id: string): Promise<boolean> {
  const rows = await db.delete(networkSlices).where(eq(networkSlices.id, id)).returning();
  return rows.length > 0;
}

// --- Slice ↔ APN bindings --------------------------------------------------
export async function listSliceApnBindings(sliceId?: string): Promise<SliceApnBinding[]> {
  const q = sliceId
    ? db.select().from(sliceApnBindings).where(eq(sliceApnBindings.sliceId, sliceId))
    : db.select().from(sliceApnBindings);
  return await q.orderBy(desc(sliceApnBindings.createdAt));
}
export async function createSliceApnBinding(data: InsertSliceApnBinding): Promise<SliceApnBinding> {
  const [row] = await db.insert(sliceApnBindings).values(data).returning();
  return row;
}
export async function deleteSliceApnBinding(id: string): Promise<boolean> {
  const rows = await db.delete(sliceApnBindings).where(eq(sliceApnBindings.id, id)).returning();
  return rows.length > 0;
}

// --- Slice ↔ Group bindings ------------------------------------------------
export async function listSliceGroupBindings(sliceId?: string): Promise<SliceGroupBinding[]> {
  const q = sliceId
    ? db.select().from(sliceGroupBindings).where(eq(sliceGroupBindings.sliceId, sliceId))
    : db.select().from(sliceGroupBindings);
  return await q.orderBy(desc(sliceGroupBindings.createdAt));
}
export async function createSliceGroupBinding(data: InsertSliceGroupBinding): Promise<SliceGroupBinding> {
  const [row] = await db.insert(sliceGroupBindings).values(data).returning();
  return row;
}
export async function deleteSliceGroupBinding(id: string): Promise<boolean> {
  const rows = await db.delete(sliceGroupBindings).where(eq(sliceGroupBindings.id, id)).returning();
  return rows.length > 0;
}

// --- Group binding enforcement ---------------------------------------------
// Returns the group IDs that are required for a slice. Empty array means the
// slice is open to all groups (no restriction).
export async function getSliceRequiredGroupIds(
  sliceId: string,
  options: { database?: any } = {},
): Promise<string[]> {
  const database = options.database ?? db;
  const rows = await database
    .select({ groupId: sliceGroupBindings.groupId })
    .from(sliceGroupBindings)
    .where(eq(sliceGroupBindings.sliceId, sliceId));
  return rows.map((r: {groupId:string}) => r.groupId);
}

// Resolves the slice (by FK or by slug fallback on legacy text column) for a plan.
export async function getPlanNetworkSlice(
  planId: string,
  options: { database?: any } = {},
): Promise<NetworkSlice | undefined> {
  const database = options.database ?? db;
  const [row] = await database.select({
    networkSlice: plans.networkSlice,
    networkSliceId: plans.networkSliceId,
    brandId: plans.brandId,
  }).from(plans).where(eq(plans.id, planId));
  if (!row) return undefined;
  if (row.networkSliceId) {
    return await getNetworkSlice(row.networkSliceId, options);
  }
  if (row.networkSlice) {
    // Try resolving legacy text value as a slug — first brand-scoped, then catalog.
    if (row.brandId) {
      const brandHit = await getNetworkSliceBySlug(row.networkSlice, row.brandId, options);
      if (brandHit) return brandHit;
    }
    return await getNetworkSliceBySlug(row.networkSlice, null, options);
  }
  return undefined;
}

// Validates that the given user is allowed onto the plan's slice (if any
// group restrictions apply). Throws when blocked. No-op when the plan has
// no slice or the slice has no group bindings.
export async function assertUserAllowedOnPlanSlice(
  userId: string,
  planId: string,
  options: { database?: any } = {},
): Promise<void> {
  const database = options.database ?? db;
  const slice = await getPlanNetworkSlice(planId, { database });
  if (!slice) return;
  const requiredGroupIds = await getSliceRequiredGroupIds(slice.id, { database });
  if (requiredGroupIds.length === 0) return;
  const [user] = await database.select({ groupId: users.groupId }).from(users).where(eq(users.id, userId));
  if (!user || !user.groupId || !requiredGroupIds.includes(user.groupId)) {
    const err: any = new Error(
      `User is not in any group permitted by network slice "${slice.name}"`,
    );
    err.code = "SLICE_GROUP_NOT_ALLOWED";
    err.statusCode = 403;
    throw err;
  }
}

// ===========================================================================
// Agent Support Console
// ===========================================================================

const AGENT_PRESENCE_FRESH_MS = 90 * 1000;

export async function getAgentProfile(userId: string): Promise<AgentProfile | undefined> {
  const { sessionPool } = await import("@shared/db");
  const r = await sessionPool.query(
    `SELECT user_id, skills, tier, max_concurrent, active, created_at, updated_at
     FROM agent_profiles WHERE user_id = $1`,
    [userId],
  );
  const row: any = r.rows?.[0];
  if (!row) return undefined;
  return {
    userId: row.user_id,
    skills: row.skills ?? [],
    tier: row.tier,
    maxConcurrent: row.max_concurrent,
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  } as AgentProfile;
}

export async function listAgentProfiles(): Promise<AgentProfile[]> {
  const { sessionPool } = await import("@shared/db");
  const r = await sessionPool.query(
    `SELECT user_id, skills, tier, max_concurrent, active, created_at, updated_at
     FROM agent_profiles ORDER BY tier, user_id`,
  );
  return (r.rows ?? []).map((row: any) => ({
    userId: row.user_id,
    skills: row.skills ?? [],
    tier: row.tier,
    maxConcurrent: row.max_concurrent,
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  })) as AgentProfile[];
}

// Lazily provision a default profile for any agent/admin/owner who arrives at
// the support console without one, so they immediately appear in the roster
// and are routable. Idempotent.
export async function ensureAgentProfile(userId: string): Promise<AgentProfile> {
  const existing = await getAgentProfile(userId);
  if (existing) return existing;
  const { sessionPool } = await import("@shared/db");
  await sessionPool.query(
    `INSERT INTO agent_profiles (user_id, skills, tier, max_concurrent, active)
     VALUES ($1, $2::text[], 1, 10, true)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId, []],
  );
  const created = await getAgentProfile(userId);
  if (!created) throw new Error("Failed to create agent profile");
  return created;
}

export async function upsertAgentProfile(data: InsertAgentProfile): Promise<AgentProfile> {
  const { sessionPool } = await import("@shared/db");
  const r = await sessionPool.query(
    `INSERT INTO agent_profiles (user_id, skills, tier, max_concurrent, active, updated_at)
     VALUES ($1, $2::text[], $3, $4, $5, NOW())
     ON CONFLICT (user_id) DO UPDATE
     SET skills = EXCLUDED.skills, tier = EXCLUDED.tier,
         max_concurrent = EXCLUDED.max_concurrent, active = EXCLUDED.active,
         updated_at = NOW()
     RETURNING user_id, skills, tier, max_concurrent, active, created_at, updated_at`,
    [
      data.userId,
      data.skills ?? [],
      data.tier ?? 1,
      data.maxConcurrent ?? 10,
      data.active ?? true,
    ],
  );
  const row: any = r.rows![0];
  return {
    userId: row.user_id,
    skills: row.skills ?? [],
    tier: row.tier,
    maxConcurrent: row.max_concurrent,
    active: row.active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  } as AgentProfile;
}

export async function deleteAgentProfile(userId: string): Promise<void> {
  const { sessionPool } = await import("@shared/db");
  await sessionPool.query(`DELETE FROM agent_profiles WHERE user_id = $1`, [userId]);
}

function presenceFromRow(row: any): AgentPresence {
  return {
    userId: row.user_id,
    status: row.status,
    lastHeartbeatAt: row.last_heartbeat_at,
    updatedAt: row.updated_at,
  } as AgentPresence;
}

export async function upsertAgentPresence(
  userId: string,
  status: "available" | "busy" | "away" | "offline",
): Promise<AgentPresence> {
  const { sessionPool } = await import("@shared/db");
  const r = await sessionPool.query(
    `INSERT INTO agent_presence (user_id, status, last_heartbeat_at, updated_at)
     VALUES ($1, $2, NOW(), NOW())
     ON CONFLICT (user_id) DO UPDATE
     SET status = EXCLUDED.status, last_heartbeat_at = NOW(), updated_at = NOW()
     RETURNING user_id, status, last_heartbeat_at, updated_at`,
    [userId, status],
  );
  return presenceFromRow(r.rows![0]);
}

export async function getAgentPresence(userId: string): Promise<AgentPresence | undefined> {
  const { sessionPool } = await import("@shared/db");
  const r = await sessionPool.query(
    `SELECT user_id, status, last_heartbeat_at, updated_at FROM agent_presence WHERE user_id = $1`,
    [userId],
  );
  return r.rows?.[0] ? presenceFromRow(r.rows[0]) : undefined;
}

export async function listAgentPresence(): Promise<AgentPresence[]> {
  const { sessionPool } = await import("@shared/db");
  const r = await sessionPool.query(
    `SELECT user_id, status, last_heartbeat_at, updated_at FROM agent_presence
     ORDER BY last_heartbeat_at DESC NULLS LAST`,
  );
  return (r.rows ?? []).map(presenceFromRow);
}

// Returns agents joined with their presence and current open-ticket counts.
export async function listAgentRoster(): Promise<
  Array<{
    profile: AgentProfile;
    user: { id: string; email: string | null; firstName: string | null; lastName: string | null; role: string | null } | null;
    presence: AgentPresence | null;
    openTickets: number;
    isOnline: boolean;
  }>
> {
  const profiles = await listAgentProfiles();
  if (profiles.length === 0) return [];
  const userIds = profiles.map((p) => p.userId);
  const { sessionPool } = await import("@shared/db");
  // The neon-http driver returns null rowsets for these `inArray` selects,
  // so route the multi-row reads through sessionPool with raw SQL.
  const userRowsRes = await sessionPool.query(
    `SELECT id, email, first_name, last_name, role FROM users WHERE id = ANY($1::varchar[])`,
    [userIds],
  );
  const userById = new Map(
    (userRowsRes.rows ?? []).map((u: any) => [
      u.id,
      { id: u.id, email: u.email, firstName: u.first_name, lastName: u.last_name, role: u.role ?? null },
    ]),
  );
  const presenceRowsRes = await sessionPool.query(
    `SELECT user_id, status, last_heartbeat_at, updated_at FROM agent_presence WHERE user_id = ANY($1::varchar[])`,
    [userIds],
  );
  const presenceByUser = new Map(
    (presenceRowsRes.rows ?? []).map((p: any) => [p.user_id, presenceFromRow(p)]),
  );
  const openCountRes = await sessionPool.query(
    `SELECT assigned_to, COUNT(*)::int AS count FROM support_tickets
     WHERE assigned_to = ANY($1::varchar[]) AND status NOT IN ('resolved','closed')
     GROUP BY assigned_to`,
    [userIds],
  );
  const openByUser = new Map(
    (openCountRes.rows ?? []).map((r: any) => [r.assigned_to as string, Number(r.count)]),
  );
  const cutoff = Date.now() - AGENT_PRESENCE_FRESH_MS;
  return profiles.map((profile) => {
    const presence = presenceByUser.get(profile.userId) ?? null;
    const heartbeatTs = presence?.lastHeartbeatAt ? new Date(presence.lastHeartbeatAt).getTime() : 0;
    const isOnline = !!presence && presence.status !== "offline" && heartbeatTs >= cutoff;
    return {
      profile,
      user: userById.get(profile.userId) ?? null,
      presence,
      openTickets: openByUser.get(profile.userId) ?? 0,
      isOnline,
    };
  });
}

// Skill-based auto-routing: pick the agent whose `skills` contains the
// ticket category, with the lowest sufficient tier (1 first), the lightest
// open load, and current presence available. Returns null if nobody is
// eligible — caller leaves the ticket unassigned for the queue.
export async function selectAgentForTicket(category: string): Promise<string | null> {
  const roster = await listAgentRoster();
  const eligible = roster.filter((r) => {
    if (!r.profile.active) return false;
    if (!r.isOnline) return false;
    if (r.presence?.status !== "available") return false;
    if (r.openTickets >= r.profile.maxConcurrent) return false;
    const skills = r.profile.skills ?? [];
    return skills.includes(category);
  });
  if (eligible.length === 0) return null;
  eligible.sort((a, b) => {
    if (a.profile.tier !== b.profile.tier) return a.profile.tier - b.profile.tier;
    if (a.openTickets !== b.openTickets) return a.openTickets - b.openTickets;
    return a.profile.userId.localeCompare(b.profile.userId);
  });
  return eligible[0].profile.userId;
}

// Ticket events
export async function createTicketEvent(data: InsertTicketEvent): Promise<TicketEvent> {
  // neon-http rejects an explicit null parameter for jsonb columns
  // ("invalid input syntax for type json") — omit the key and let the
  // column default to NULL instead.
  const values: Record<string, unknown> = { ...data };
  if (values.payload == null) delete values.payload;
  const [row] = await db.insert(ticketEvents).values(values as InsertTicketEvent).returning();
  return row;
}

export async function getTicketEvents(ticketId: number): Promise<TicketEvent[]> {
  return await db
    .select()
    .from(ticketEvents)
    .where(eq(ticketEvents.ticketId, ticketId))
    .orderBy(desc(ticketEvents.createdAt));
}

// Routing health: counts of open tickets by status/priority/category and
// unassigned-too-long.
export async function getRoutingHealth(): Promise<{
  unassignedOpen: number;
  unassignedOver1h: number;
  openByPriority: Record<string, number>;
  openByCategory: Record<string, number>;
  agentsAvailable: number;
  agentsBusy: number;
  agentsAway: number;
  agentsOffline: number;
  avgClaimSeconds: number | null;
  onlineBySkill: Record<string, number>;
}> {
  const { sessionPool } = await import("@shared/db");
  const openRes = await sessionPool.query(
    `SELECT assigned_to, priority, category, created_at FROM support_tickets
     WHERE status NOT IN ('resolved','closed')`,
  );
  const open = (openRes.rows ?? []).map((r: any) => ({
    assignedTo: r.assigned_to as string | null,
    priority: r.priority as string,
    category: r.category as string,
    createdAt: r.created_at as string | Date | null,
  }));
  const now = Date.now();
  const unassignedOpen = open.filter((t) => !t.assignedTo).length;
  const unassignedOver1h = open.filter(
    (t) => !t.assignedTo && t.createdAt && now - new Date(t.createdAt).getTime() > 60 * 60 * 1000,
  ).length;
  const openByPriority: Record<string, number> = {};
  const openByCategory: Record<string, number> = {};
  for (const t of open) {
    openByPriority[t.priority] = (openByPriority[t.priority] ?? 0) + 1;
    openByCategory[t.category] = (openByCategory[t.category] ?? 0) + 1;
  }
  const roster = await listAgentRoster();
  const cutoff = now - AGENT_PRESENCE_FRESH_MS;
  let agentsAvailable = 0,
    agentsBusy = 0,
    agentsAway = 0,
    agentsOffline = 0;
  const onlineBySkill: Record<string, number> = {};
  for (const r of roster) {
    const heartbeat = r.presence?.lastHeartbeatAt ? new Date(r.presence.lastHeartbeatAt).getTime() : 0;
    const fresh = heartbeat >= cutoff;
    const status = fresh ? r.presence?.status ?? "offline" : "offline";
    if (status === "available") agentsAvailable++;
    else if (status === "busy") agentsBusy++;
    else if (status === "away") agentsAway++;
    else agentsOffline++;
    if (status !== "offline" && r.profile.active) {
      for (const skill of r.profile.skills ?? []) {
        onlineBySkill[skill] = (onlineBySkill[skill] ?? 0) + 1;
      }
    }
  }
  // Average time-to-claim over the last 7 days, derived from the first
  // `assigned` event for each ticket vs the ticket's created_at.
  const claimRes = await sessionPool.query(
    `SELECT AVG(EXTRACT(EPOCH FROM (e.created_at - t.created_at)))::float AS avg_secs
     FROM support_tickets t
     JOIN LATERAL (
       SELECT created_at FROM ticket_events
       WHERE ticket_id = t.id AND event_type = 'assigned'
       ORDER BY created_at ASC LIMIT 1
     ) e ON TRUE
     WHERE t.created_at > NOW() - INTERVAL '7 days'`,
  );
  const avgRaw = claimRes.rows?.[0]?.avg_secs;
  const avgClaimSeconds = avgRaw == null ? null : Math.round(Number(avgRaw));
  return {
    unassignedOpen,
    unassignedOver1h,
    openByPriority,
    openByCategory,
    agentsAvailable,
    agentsBusy,
    agentsAway,
    agentsOffline,
    avgClaimSeconds,
    onlineBySkill,
  };
}

// ===========================================================================
// Agent KPI tracking — work sessions, leaderboard
// ===========================================================================

// Heartbeats arrive every ~30s; if we miss three in a row (90s) the browser
// is almost certainly gone. Closing earlier means a crash loses ≤90s of
// credited work-time instead of the previous 5 minutes.
const WORK_SESSION_STALE_MS = 90 * 1000;

// All work-session reads/writes go through sessionPool because Drizzle's
// neon-http driver returns null rowsets for these particular selects.
async function pool() {
  const { sessionPool } = await import("@shared/db");
  return sessionPool;
}

export async function openAgentWorkSessionIfMissing(userId: string): Promise<void> {
  const p = await pool();
  const existing = await p.query(
    `SELECT id FROM agent_work_sessions WHERE user_id = $1 AND ended_at IS NULL LIMIT 1`,
    [userId],
  );
  if ((existing.rows?.length ?? 0) === 0) {
    await p.query(`INSERT INTO agent_work_sessions (user_id) VALUES ($1)`, [userId]);
  }
}

export async function closeAgentWorkSession(
  userId: string,
  endTimestamp: Date = new Date(),
  reason: string = "manual",
): Promise<void> {
  const p = await pool();
  const open = await p.query(
    `SELECT id, started_at FROM agent_work_sessions WHERE user_id = $1 AND ended_at IS NULL LIMIT 1`,
    [userId],
  );
  const row = open.rows?.[0];
  if (!row) return;
  const durationSeconds = Math.max(
    0,
    Math.floor((endTimestamp.getTime() - new Date(row.started_at).getTime()) / 1000),
  );
  await p.query(
    `UPDATE agent_work_sessions SET ended_at = $1, duration_seconds = $2, end_reason = $3 WHERE id = $4`,
    [endTimestamp.toISOString(), durationSeconds, reason, row.id],
  );
}

export async function sweepStaleAgentWorkSessions(): Promise<number> {
  const p = await pool();
  const open = await p.query(`SELECT user_id FROM agent_work_sessions WHERE ended_at IS NULL`);
  const rows = open.rows ?? [];
  if (rows.length === 0) return 0;
  const cutoffIso = new Date(Date.now() - WORK_SESSION_STALE_MS).toISOString();
  let closed = 0;
  for (const r of rows) {
    const presence = await p.query(
      `SELECT status, last_heartbeat_at FROM agent_presence WHERE user_id = $1`,
      [r.user_id],
    );
    const pr = presence.rows?.[0];
    const lastBeat = pr?.last_heartbeat_at ? new Date(pr.last_heartbeat_at).getTime() : 0;
    const cutoffMs = new Date(cutoffIso).getTime();
    if (!pr || lastBeat < cutoffMs || pr.status === "offline") {
      const endAt = pr?.last_heartbeat_at ? new Date(pr.last_heartbeat_at) : new Date();
      await closeAgentWorkSession(r.user_id, endAt, pr?.status === "offline" ? "logout" : "stale");
      closed++;
    }
  }
  return closed;
}

export interface AgentWorkSessionRow {
  id: number;
  userId: string;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  endReason: string | null;
}

function rowToWorkSession(r: any): AgentWorkSessionRow {
  return {
    id: r.id,
    userId: r.user_id,
    startedAt: new Date(r.started_at).toISOString(),
    endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
    durationSeconds: r.duration_seconds ?? null,
    endReason: r.end_reason ?? null,
  };
}

// Admin: list a user's work sessions overlapping the given calendar day in UTC.
export async function listAgentWorkSessionsForDay(
  userId: string,
  dayStartMs: number,
): Promise<AgentWorkSessionRow[]> {
  const startIso = new Date(dayStartMs).toISOString();
  const endIso = new Date(dayStartMs + 24 * 60 * 60 * 1000).toISOString();
  const p = await pool();
  const qr = await p.query(
    `SELECT id, user_id, started_at, ended_at, duration_seconds, end_reason
     FROM agent_work_sessions
     WHERE user_id = $1
       AND started_at < $3
       AND (ended_at IS NULL OR ended_at >= $2)
     ORDER BY started_at ASC`,
    [userId, startIso, endIso],
  );
  return (qr.rows ?? []).map(rowToWorkSession);
}

// Admin: create a manual work-session entry (for backfilling missed time).
export async function createAgentWorkSessionManual(
  userId: string,
  startedAt: Date,
  endedAt: Date,
  reason: string = "admin_create",
): Promise<AgentWorkSessionRow> {
  if (endedAt.getTime() <= startedAt.getTime()) {
    throw new Error("endedAt must be after startedAt");
  }
  const duration = Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000);
  const p = await pool();
  const qr = await p.query(
    `INSERT INTO agent_work_sessions (user_id, started_at, ended_at, duration_seconds, end_reason)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, user_id, started_at, ended_at, duration_seconds, end_reason`,
    [userId, startedAt.toISOString(), endedAt.toISOString(), duration, reason],
  );
  return rowToWorkSession(qr.rows[0]);
}

// Admin: edit an existing work session's start/end timestamps.
export async function updateAgentWorkSessionTimes(
  id: number,
  startedAt: Date,
  endedAt: Date | null,
  reason?: string,
): Promise<AgentWorkSessionRow | null> {
  if (endedAt && endedAt.getTime() <= startedAt.getTime()) {
    throw new Error("endedAt must be after startedAt");
  }
  const duration = endedAt
    ? Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000)
    : null;
  const p = await pool();
  const qr = await p.query(
    `UPDATE agent_work_sessions
       SET started_at = $1,
           ended_at = $2,
           duration_seconds = $3,
           end_reason = COALESCE($4, end_reason)
     WHERE id = $5
     RETURNING id, user_id, started_at, ended_at, duration_seconds, end_reason`,
    [
      startedAt.toISOString(),
      endedAt ? endedAt.toISOString() : null,
      duration,
      reason ?? "admin_edit",
      id,
    ],
  );
  const row = qr.rows?.[0];
  return row ? rowToWorkSession(row) : null;
}

// Admin: delete a mis-tracked work session entirely.
export async function deleteAgentWorkSession(id: number): Promise<boolean> {
  const p = await pool();
  const qr = await p.query(`DELETE FROM agent_work_sessions WHERE id = $1`, [id]);
  return (qr.rowCount ?? 0) > 0;
}

export async function getAgentWorkedSeconds(
  userId: string,
  sinceMs: number,
): Promise<number> {
  // Raw SQL: any session that overlaps the [sinceMs, now] window
  // contributes max(0, min(now,end) - max(since,start)) seconds.
  const sinceIso = new Date(sinceMs).toISOString();
  const p = await pool();
  const qr = await p.query(
    `SELECT started_at, ended_at FROM agent_work_sessions
     WHERE user_id = $1 AND (ended_at IS NULL OR ended_at >= $2)`,
    [userId, sinceIso],
  );
  const rows: any[] = qr.rows ?? [];
  const now = Date.now();
  let total = 0;
  for (const r of rows) {
    const start = new Date(r.started_at).getTime();
    const end = r.ended_at ? new Date(r.ended_at).getTime() : now;
    total += Math.max(0, Math.floor((Math.min(end, now) - Math.max(start, sinceMs)) / 1000));
  }
  return total;
}

export interface AgentKpiTrendBucket {
  // ISO date (YYYY-MM-DD) for the start of the bucket in server-local time.
  day: string;
  ticketsClosed: number;
  avgTimeToCloseMinutes: number | null;
  // Share of tickets resolved that day that did NOT get reopened. null if no
  // resolutions that day so the chart can leave a gap instead of plotting 0.
  firstContactResolutionRate: number | null;
  csatAverage: number | null;
}

export interface AgentKpiTrendSummary {
  // Slope of ticketsClosed across the window (units: tickets per day, via
  // ordinary least-squares). Useful for sort-by-trend in admin views.
  ticketsClosedSlope: number;
  // Coarse direction derived from comparing the 2nd half of the window to
  // the 1st half. "flat" when the difference is within ±10%.
  direction: "up" | "down" | "flat";
}

export interface AgentKpis {
  userId: string;
  workedSecondsToday: number;
  workedSecondsWeek: number;
  ticketsAssigned: number;
  ticketsClosed: number;
  ticketsClosedToday: number;
  firstContactResolutionRate: number; // 0..1, of resolved tickets in window
  reopenRate: number; // 0..1
  avgTimeToFirstResponseMinutes: number | null;
  avgTimeToCloseMinutes: number | null;
  csatAverage: number | null; // 1..5
  csatResponses: number;
  trends: AgentKpiTrendBucket[];
  trendSummary: AgentKpiTrendSummary;
}

function computeAgentKpiTrends(
  tickets: Array<{
    resolved_at: Date | string | null;
    reopened_at: Date | string | null;
    csat_rating: number | null;
    created_at: Date | string;
  }>,
  windowDays: number,
  now: number,
): { trends: AgentKpiTrendBucket[]; trendSummary: AgentKpiTrendSummary } {
  // Build day buckets ending today (inclusive), going back windowDays-1 days.
  const dayMs = 24 * 60 * 60 * 1000;
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);
  const buckets: Array<{
    start: number;
    end: number;
    day: string;
    closed: number;
    closeMinutes: number[];
    fcrTotal: number;
    fcrHits: number;
    csatVals: number[];
  }> = [];
  for (let i = windowDays - 1; i >= 0; i--) {
    const start = todayStart.getTime() - i * dayMs;
    const d = new Date(start);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    buckets.push({
      start,
      end: start + dayMs,
      day,
      closed: 0,
      closeMinutes: [],
      fcrTotal: 0,
      fcrHits: 0,
      csatVals: [],
    });
  }

  for (const t of tickets) {
    if (!t.resolved_at) continue;
    const resolvedMs = new Date(t.resolved_at).getTime();
    const idx = Math.floor((resolvedMs - buckets[0].start) / dayMs);
    if (idx < 0 || idx >= buckets.length) continue;
    const b = buckets[idx];
    b.closed += 1;
    if (t.created_at) {
      b.closeMinutes.push((resolvedMs - new Date(t.created_at).getTime()) / 60000);
    }
    b.fcrTotal += 1;
    if (!t.reopened_at) b.fcrHits += 1;
    if (t.csat_rating != null) b.csatVals.push(t.csat_rating);
  }

  const trends: AgentKpiTrendBucket[] = buckets.map((b) => ({
    day: b.day,
    ticketsClosed: b.closed,
    avgTimeToCloseMinutes:
      b.closeMinutes.length === 0
        ? null
        : Math.round(b.closeMinutes.reduce((a, c) => a + c, 0) / b.closeMinutes.length),
    firstContactResolutionRate: b.fcrTotal === 0 ? null : b.fcrHits / b.fcrTotal,
    csatAverage:
      b.csatVals.length === 0
        ? null
        : Math.round((b.csatVals.reduce((a, c) => a + c, 0) / b.csatVals.length) * 10) / 10,
  }));

  // Linear regression slope of ticketsClosed against day index.
  const n = trends.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    const y = trends[i].ticketsClosed;
    sumX += i;
    sumY += y;
    sumXY += i * y;
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  const slope = denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom;

  // Direction: compare halves' totals.
  const mid = Math.floor(n / 2);
  let firstHalf = 0;
  let secondHalf = 0;
  for (let i = 0; i < mid; i++) firstHalf += trends[i].ticketsClosed;
  for (let i = mid; i < n; i++) secondHalf += trends[i].ticketsClosed;
  let direction: "up" | "down" | "flat" = "flat";
  const baseline = Math.max(firstHalf, 1);
  const ratio = (secondHalf - firstHalf) / baseline;
  if (ratio > 0.1) direction = "up";
  else if (ratio < -0.1) direction = "down";

  return {
    trends,
    trendSummary: { ticketsClosedSlope: Math.round(slope * 1000) / 1000, direction },
  };
}

// Compute KPIs for a single agent across the last `windowDays` (default 30).
export async function getAgentKpis(userId: string, windowDays = 30): Promise<AgentKpis> {
  const now = Date.now();
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const windowStart = new Date(now - windowDays * 24 * 60 * 60 * 1000);
  const weekStart = new Date(now - 7 * 24 * 60 * 60 * 1000);

  const [workedSecondsToday, workedSecondsWeek] = await Promise.all([
    getAgentWorkedSeconds(userId, dayStart.getTime()),
    getAgentWorkedSeconds(userId, weekStart.getTime()),
  ]);

  const p = await pool();
  const ticketsRes = await p.query(
    `SELECT status, created_at, resolved_at, reopened_at, first_agent_response_at,
            first_resolved_at, csat_rating
     FROM support_tickets WHERE assigned_to = $1 AND created_at >= $2`,
    [userId, windowStart.toISOString()],
  );
  const tickets: any[] = ticketsRes.rows ?? [];

  const ticketsAssigned = tickets.length;
  const closed = tickets.filter((t) => t.status === "resolved" || t.status === "closed");
  const ticketsClosed = closed.length;
  const ticketsClosedToday = closed.filter(
    (t) => t.resolved_at && new Date(t.resolved_at).getTime() >= dayStart.getTime(),
  ).length;
  const fcrEligible = closed.length;
  const fcrCount = closed.filter((t) => !t.reopened_at && t.first_resolved_at).length;
  const reopenedCount = closed.filter((t) => !!t.reopened_at).length;
  const firstContactResolutionRate = fcrEligible === 0 ? 0 : fcrCount / fcrEligible;
  const reopenRate = fcrEligible === 0 ? 0 : reopenedCount / fcrEligible;

  const firstRespDeltas = tickets
    .filter((t) => t.first_agent_response_at && t.created_at)
    .map(
      (t) =>
        (new Date(t.first_agent_response_at).getTime() - new Date(t.created_at).getTime()) / 60000,
    );
  const avgTimeToFirstResponseMinutes =
    firstRespDeltas.length === 0
      ? null
      : Math.round(firstRespDeltas.reduce((a, b) => a + b, 0) / firstRespDeltas.length);

  const closeDeltas = closed
    .filter((t) => t.resolved_at && t.created_at)
    .map(
      (t) =>
        (new Date(t.resolved_at).getTime() - new Date(t.created_at).getTime()) / 60000,
    );
  const avgTimeToCloseMinutes =
    closeDeltas.length === 0
      ? null
      : Math.round(closeDeltas.reduce((a, b) => a + b, 0) / closeDeltas.length);

  const csatRows = tickets.filter((t) => t.csat_rating != null);
  const csatAverage =
    csatRows.length === 0
      ? null
      : Math.round((csatRows.reduce((a, b) => a + (b.csat_rating ?? 0), 0) / csatRows.length) * 10) / 10;

  const { trends, trendSummary } = computeAgentKpiTrends(tickets, windowDays, now);

  return {
    userId,
    workedSecondsToday,
    workedSecondsWeek,
    ticketsAssigned,
    ticketsClosed,
    ticketsClosedToday,
    firstContactResolutionRate,
    reopenRate,
    avgTimeToFirstResponseMinutes,
    avgTimeToCloseMinutes,
    csatAverage,
    csatResponses: csatRows.length,
    trends,
    trendSummary,
  };
}

// Compute KPIs for every agent profile and return them. Used by the admin
// leaderboard and the agent's own "rank vs team" view.
export async function getAllAgentKpis(windowDays = 30): Promise<AgentKpis[]> {
  const profiles = await listAgentProfiles();
  return Promise.all(profiles.map((p) => getAgentKpis(p.userId, windowDays)));
}

// ======================================
// Home Internet (Broadband) — Task #230
// (Schema imports hoisted to the top of the file alongside other
//  @shared/schema imports.)
// ======================================
export async function recordBroadbandAvailabilityCheck(
  data: InsertBroadbandAvailabilityCheck,
): Promise<BroadbandAvailabilityCheck> {
  const [row] = await db.insert(broadbandAvailabilityChecks).values(data).returning();
  return row;
}

export async function getLatestBroadbandAvailabilityCheck(
  userId: string,
  addressId: number,
): Promise<BroadbandAvailabilityCheck | undefined> {
  const [row] = await db
    .select()
    .from(broadbandAvailabilityChecks)
    .where(
      and(
        eq(broadbandAvailabilityChecks.userId, userId),
        eq(broadbandAvailabilityChecks.addressId, addressId),
      ),
    )
    .orderBy(desc(broadbandAvailabilityChecks.checkedAt))
    .limit(1);
  return row;
}

export async function createBroadbandSubscription(
  data: InsertBroadbandSubscription,
): Promise<BroadbandSubscription> {
  const [row] = await db.insert(broadbandSubscriptions).values(data).returning();
  return row;
}

export async function getBroadbandSubscriptionBySubscriptionId(
  subscriptionId: number,
): Promise<BroadbandSubscription | undefined> {
  const [row] = await db
    .select()
    .from(broadbandSubscriptions)
    .where(eq(broadbandSubscriptions.subscriptionId, subscriptionId));
  return row;
}

export async function getBroadbandSubscriptionsForUser(
  userId: string,
): Promise<Array<BroadbandSubscription & { wirelessSubscriptionStatus: string | null; planName: string | null; planPrice: string | null }>> {
  const rows = await db
    .select({
      bb: broadbandSubscriptions,
      sub: userSubscriptions,
      planName: plans.name,
      planPrice: plans.price,
    })
    .from(broadbandSubscriptions)
    .innerJoin(userSubscriptions, eq(broadbandSubscriptions.subscriptionId, userSubscriptions.id))
    .leftJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(eq(userSubscriptions.userId, userId));
  return rows.map((r) => ({
    ...r.bb,
    wirelessSubscriptionStatus: r.sub.status ?? null,
    planName: r.planName ?? null,
    planPrice: r.planPrice ?? null,
  }));
}

export async function updateBroadbandSubscription(
  id: number,
  data: Partial<InsertBroadbandSubscription>,
): Promise<BroadbandSubscription | undefined> {
  const [row] = await db
    .update(broadbandSubscriptions)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(broadbandSubscriptions.id, id))
    .returning();
  return row;
}

export async function createBroadbandDevice(data: InsertBroadbandDevice): Promise<BroadbandDevice> {
  const [row] = await db.insert(broadbandDevices).values(data).returning();
  return row;
}

export async function getBroadbandDevice(id: string): Promise<BroadbandDevice | undefined> {
  const [row] = await db.select().from(broadbandDevices).where(eq(broadbandDevices.id, id));
  return row;
}

export async function getBroadbandDeviceForSubscription(
  subscriptionId: number,
): Promise<BroadbandDevice | undefined> {
  const [row] = await db
    .select()
    .from(broadbandDevices)
    .where(eq(broadbandDevices.subscriptionId, subscriptionId))
    .limit(1);
  return row;
}

export async function updateBroadbandDevice(
  id: string,
  data: Partial<InsertBroadbandDevice>,
): Promise<BroadbandDevice | undefined> {
  const [row] = await db
    .update(broadbandDevices)
    .set({ ...data, updatedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(broadbandDevices.id, id))
    .returning();
  return row;
}

export async function getBroadbandDeviceConfig(
  deviceId: string,
): Promise<BroadbandDeviceConfig | undefined> {
  const [row] = await db
    .select()
    .from(broadbandDeviceConfigs)
    .where(eq(broadbandDeviceConfigs.deviceId, deviceId));
  return row;
}

export async function upsertBroadbandDeviceConfig(
  deviceId: string,
  patch: Partial<{
    ssid: string;
    encryptedWifiPassword: string;
    guestNetworkEnabled: boolean;
    parentalControls: any;
    qosProfile: string;
  }>,
): Promise<BroadbandDeviceConfig> {
  const existing = await getBroadbandDeviceConfig(deviceId);
  if (existing) {
    const [row] = await db
      .update(broadbandDeviceConfigs)
      .set({ ...patch, updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(eq(broadbandDeviceConfigs.deviceId, deviceId))
      .returning();
    return row;
  }
  const [row] = await db
    .insert(broadbandDeviceConfigs)
    .values({ deviceId, ...patch })
    .returning();
  return row;
}

// Task #230: list all broadband subscriptions joined with the wireless
// user_subscriptions row + plan + user for the admin view.
export async function listAllBroadbandSubscriptionsForAdmin(): Promise<any[]> {
  const { sessionPool } = await import("@shared/db");
  const result = await sessionPool.query(`
    SELECT
      bs.*,
      us.user_id AS user_id,
      us.status AS wireless_subscription_status,
      p.id AS plan_id,
      p.name AS plan_name,
      p.price AS plan_price,
      u.email AS user_email
    FROM broadband_subscriptions bs
    JOIN user_subscriptions us ON us.id = bs.subscription_id
    JOIN plans p ON p.id = us.plan_id
    LEFT JOIN users u ON u.id = us.user_id
    ORDER BY bs.created_at DESC
  `);
  return result.rows;
}

// ======================================
// Broadband Coverage Areas — Task #231
// Admin-managed table of postal codes / cities that have served
// broadband. Used by StubBroadbandProvider.checkAvailability so
// availability stops being purely deterministic once admins start
// uploading their actual served footprint.
// ======================================
export async function listBroadbandCoverageAreas(): Promise<BroadbandCoverageArea[]> {
  return db
    .select()
    .from(broadbandCoverageAreas)
    .orderBy(desc(broadbandCoverageAreas.createdAt));
}

export async function getBroadbandCoverageMatch(
  country: string,
  postalCode: string,
): Promise<BroadbandCoverageArea | undefined> {
  const normalized = postalCode.trim();
  const [row] = await db
    .select()
    .from(broadbandCoverageAreas)
    .where(
      and(
        eq(broadbandCoverageAreas.country, country),
        eq(broadbandCoverageAreas.postalCode, normalized),
        eq(broadbandCoverageAreas.isActive, true),
      ),
    )
    .limit(1);
  return row;
}

export async function countBroadbandCoverageAreas(): Promise<number> {
  const rows = await db.select().from(broadbandCoverageAreas).limit(1);
  return rows.length;
}

export async function createBroadbandCoverageArea(
  data: InsertBroadbandCoverageArea,
): Promise<BroadbandCoverageArea> {
  const [row] = await db
    .insert(broadbandCoverageAreas)
    .values({ ...data, postalCode: data.postalCode.trim() })
    .returning();
  return row;
}

export async function updateBroadbandCoverageArea(
  id: string,
  data: Partial<InsertBroadbandCoverageArea>,
): Promise<BroadbandCoverageArea | undefined> {
  const patch: any = { ...data, updatedAt: new Date() };
  if (typeof patch.postalCode === "string") patch.postalCode = patch.postalCode.trim();
  const [row] = await db
    .update(broadbandCoverageAreas)
    .set(patch)
    .where(eq(broadbandCoverageAreas.id, id))
    .returning();
  return row;
}

export async function deleteBroadbandCoverageArea(id: string): Promise<boolean> {
  const result = await db
    .delete(broadbandCoverageAreas)
    .where(eq(broadbandCoverageAreas.id, id))
    .returning({ id: broadbandCoverageAreas.id });
  return result.length > 0;
}

export async function bulkCreateBroadbandCoverageAreas(
  rows: InsertBroadbandCoverageArea[],
): Promise<{ inserted: number }> {
  if (rows.length === 0) return { inserted: 0 };
  const cleaned = rows.map((r) => ({ ...r, postalCode: r.postalCode.trim() }));
  const inserted = await db
    .insert(broadbandCoverageAreas)
    .values(cleaned)
    .returning({ id: broadbandCoverageAreas.id });
  return { inserted: inserted.length };
}

async function getCanonicalUsageLine(
  userId: string,
  subscriptionId: number,
  environment: "staging" | "production",
): Promise<CanonicalUsageLine | null> {
  // Resolve the line ID and its reporting key together. This is deliberately
  // one SQL selection so records, checkpoints, and replacement lines cannot
  // each choose a different candidate.
  const [line] = await db
    .select({ lineId: oxioLines.lineId })
    .from(userSubscriptions)
    .innerJoin(users, eq(users.id, userSubscriptions.userId))
    .innerJoin(oxioLines, and(
      eq(oxioLines.userId, userSubscriptions.userId),
      or(
        and(
          eq(oxioLines.lineId, users.oxioLineId),
          or(eq(oxioLines.subscriptionId, userSubscriptions.id), isNull(oxioLines.subscriptionId)),
        ),
        eq(oxioLines.subscriptionId, userSubscriptions.id),
      ),
      isNull(oxioLines.archivedAt),
      eq(oxioLines.oxioEnvironment, environment),
    ))
    .where(and(
      eq(userSubscriptions.id, subscriptionId),
      eq(userSubscriptions.userId, userId),
      sql`COALESCE(${userSubscriptions.serviceType}, 'wireless') = 'wireless'`,
    ))
    .orderBy(
      sql`CASE WHEN ${oxioLines.lineId} = ${users.oxioLineId} THEN 0 ELSE 1 END`,
      sql`CASE WHEN UPPER(COALESCE(${oxioLines.status}, '')) IN ('ACTIVE', 'ACTIVATED') THEN 0 ELSE 1 END`,
      sql`${oxioLines.updatedAt} DESC NULLS LAST`,
    )
    .limit(1);
  return line ? { lineId: line.lineId, lineKey: canonicalUsageLineKey(line.lineId) } : null;
}

/**
 * Keep legacy application/demo rows visible only when no canonical carrier
 * line exists for this subscription. Once a line exists, including after a
 * replacement, provider-null rows are not allowed to contaminate direct
 * carrier totals.
 */
function canonicalUsageRecordScope(environment: "staging" | "production", lineKey: string | null) {
  return lineKey ? directUsageScope(environment, lineKey) : isNull(usageRecords.provider);
}

function directUsageScope(environment: "staging" | "production", lineKey: string | null) {
  // Rows emitted by the retired report importer are retained for audit/history
  // but must not be mixed into the line-endpoint subscriber meters.
  const notRetiredReportRow = sql`NOT ${retiredReportPayloadPredicate()}`;
  if (!lineKey) return sql`FALSE`;
  return and(
    eq(usageRecords.provider, "oxio"),
    eq(usageRecords.providerEnvironment, environment),
    eq(usageRecords.providerLineKey, lineKey),
    notRetiredReportRow,
  );
}

function retiredReportPayloadPredicate() {
  return sql`(
    ${usageRecords.providerPayload} IS NOT NULL
    AND ${usageRecords.providerPayload} ?& ARRAY['lineId', 'consumptionDate', 'isBalanceDeducted']
    AND jsonb_typeof(${usageRecords.providerPayload}->'lineId') = 'string'
    AND jsonb_typeof(${usageRecords.providerPayload}->'consumptionDate') = 'string'
    AND jsonb_typeof(${usageRecords.providerPayload}->'isBalanceDeducted') IN ('boolean', 'string')
    AND NULLIF(BTRIM(${usageRecords.providerPayload}->>'lineId'), '') IS NOT NULL
    AND NULLIF(BTRIM(${usageRecords.providerPayload}->>'consumptionDate'), '') IS NOT NULL
    AND (
      jsonb_typeof(${usageRecords.providerPayload}->'isBalanceDeducted') = 'boolean'
      OR LOWER(${usageRecords.providerPayload}->>'isBalanceDeducted') IN ('true', 'false')
    )
  )`;
}
