// Business Intelligence admin overview.
//
// Assembles a read-only, non-secret reference of the platform's data and
// intelligence backbone: the data-model domain catalog (curated from
// shared/schema.ts), the integrations powering intelligence (MCP server,
// Network Intelligence Orchestrator, sensor stream, Gemini, OpenAI, AWS
// Bedrock), a live view of the configured AI agents, the semantic/context
// layers, and a dashboard-to-data map.
//
// This module NEVER returns secret values — only names, endpoints, purposes,
// and configured/active status derived from the presence (not the value) of
// the relevant environment variables and stored configs.

import type { SelectAiConfiguration } from "@shared/schema";
import * as schema from "@shared/schema";
import { db } from "@shared/db";
import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";

export interface DataModelDomain {
  key: string;
  name: string;
  description: string;
  entities: string[];
  // Approximate row counts (pg catalog estimates) keyed by entity name.
  // Only present when counts were requested and available.
  entityCounts?: Record<string, number>;
  // Sum of the approximate entity counts for this domain.
  rowCount?: number;
}

export interface IntegrationCard {
  id: string;
  name: string;
  category: string;
  purpose: string;
  usedIn: string;
  authMethod: string;
  status: "configured" | "not_configured";
  statusLabel: string;
  details: Array<{ label: string; value: string }>;
}

export interface AiAgentSummary {
  id: string;
  name: string;
  provider: string;
  modelId: string;
  mcpEndpoint: string | null;
  mcpConnectionStatus: string;
  isActive: boolean;
  route?: string | null;
}

export interface SemanticLayer {
  title: string;
  description: string;
  points: string[];
  // Task #505: built-in entries are hardcoded here; custom entries are
  // admin/owner-created via the BI agent and carry an id + created metadata.
  builtIn?: boolean;
  id?: string;
  createdBy?: string | null;
  createdAt?: string | null;
}

export interface DashboardMapEntry {
  name: string;
  description: string;
  poweredBy: string[];
  builtIn?: boolean;
  id?: string;
  kind?: string;
  route?: string | null;
  createdBy?: string | null;
  createdAt?: string | null;
}

// Custom catalog entries persisted by admins/owners via the BI agent.
export interface CustomBiCatalog {
  semanticLayers?: SemanticLayer[];
  dashboards?: DashboardMapEntry[];
}

export interface BusinessIntelligenceOverview {
  dataModels: {
    domains: DataModelDomain[];
    domainCount: number;
    entityCount: number;
    // Total approximate rows across all counted entities. Present only when
    // row-count estimates were successfully gathered.
    totalRowCount?: number;
    // Whether the per-entity/domain counts are approximate estimates.
    countsAreApproximate?: boolean;
  };
  integrations: IntegrationCard[];
  aiAgents: AiAgentSummary[];
  semanticLayers: SemanticLayer[];
  dashboardMap: DashboardMapEntry[];
}

// Curated grouping of the platform's database entities by domain. Derived from
// shared/schema.ts and organized into readable groups. This is a reference
// catalog (not a live schema introspection), so descriptions can add context
// that the raw table names cannot.
const DATA_MODEL_DOMAINS: DataModelDomain[] = [
  {
    key: "users_auth",
    name: "Users & Auth",
    description:
      "Accounts, profiles, groups, invitations, enterprise SSO (SAML/OIDC/SCIM), and privacy requests that define who can access the platform and how.",
    entities: [
      "users", "userProfiles", "userAddresses", "userPreferences", "groups",
      "invites", "accessRequests", "demoUsers", "enterpriseTenants",
      "tenantCertificates", "idpTemplates", "ssoAttributeMappings",
      "ssoUserSessions", "ssoAuditEvents", "privacyRequests",
    ],
  },
  {
    key: "plans_catalog",
    name: "Plans & Catalog",
    description:
      "Telecom plan definitions, service templates, promotions, and marketing campaigns — the sellable product surface of the MVNO.",
    entities: [
      "plans", "businessPlans", "templates", "planSimProfiles",
      "dataTrafficLabels", "dataSpeedTemplates", "qosProfiles",
      "matrixxServiceConfigs", "promotions", "promoCodes", "campaigns",
      "campaignAudiences", "campaignTemplates", "campaignDeliveries",
      "campaignAuditLog",
    ],
  },
  {
    key: "brands_suppliers",
    name: "Brands & Suppliers",
    description:
      "Brand/organization hierarchy, wholesale contracts, service profiles, payment methods, and carrier/supplier relationships.",
    entities: [
      "organizations", "organizationStats", "brands", "brandNetworkConfigs",
      "brandPaymentMethods", "brandServiceProfiles", "serviceProfiles",
      "contractServiceProfiles", "wholesaleContracts", "countryCarriers",
      "imsiProviders",
    ],
  },
  {
    key: "connectivity",
    name: "Connectivity, eSIM & Network",
    description:
      "The provisioning and network backbone: eSIM/SIM inventory, lines, phone numbers, network slices, coverage, OTA/cell broadcast, roaming, and eSIM authentication crypto.",
    entities: [
      "esimInventory", "esimOrders", "esimOrderItems", "physicalSimOrders",
      "simProfiles", "simConfigFiles", "imsiInventory", "oxioLines",
      "phoneNumbers", "portRequests", "networkSlices", "sliceApnBindings",
      "sliceGroupBindings", "apnCatalog", "networkSessions",
      "esimAuthConfig", "esimAuthKeys", "esimAuthNonces",
      "esimAuthTransactions", "esimAuthUsers", "otaLifecycleFlows",
      "otaPushes", "cellBroadcasts", "restrictedDestinations",
      "supportedRoamingCountries", "roamingCountriesLog", "deviceHistory",
      "deviceTermContracts", "imeiBlacklist", "imeiAuditLog",
      "coverageHexagons", "coverageDataSources", "coverageUpdateLog",
      "cellNodeBs", "ranExclusions", "exclusionRejectionEvents",
      "brandExclusionMcpConfigs", "tokenConfigs",
    ],
  },
  {
    key: "ai_media_cms",
    name: "AI, Media & CMS",
    description:
      "AI configurations/agents, the media & content studio library, the knowledge base (CMS), market research, and the code/knowledge index.",
    entities: [
      "aiConfigurations", "mediaAssets", "mediaBlobs", "cmsArticles",
      "cmsArticleVersions", "cmsAssets", "cmsAuditLog", "cmsWorkflows",
      "helpSearchLogs", "marketResearchArticles", "codexIndex",
      "gitInstructions",
    ],
  },
  {
    key: "billing_tax_usage",
    name: "Billing, Tax & Usage",
    description:
      "Wholesale billing engine, invoices, rate tables, payments/wallets, tax estimation, CDRs, revenue assurance, subscriptions, and metered usage.",
    entities: [
      "billingModels", "billingSpecs", "billingRuns", "billingRunJobs",
      "billingRoleAssignments", "billingAdjustments", "billingAnomalyFlags",
      "billingAuditEvents", "billingDeliveryLog", "billingDisputes",
      "billingInvoiceApprovals", "wholesaleInvoices",
      "wholesaleInvoiceLineItems", "invoices", "invoiceReminders",
      "rateTables", "payments", "paymentMethods", "wallets", "usageRecords",
      "userSpending", "taxEstimations", "stateTaxConfigurations",
      "cfoEstimates", "cdrs", "revenueAssuranceFindings",
      "revenueAssuranceFindingComments", "orders", "userSubscriptions",
      "subscriptionEvents", "subscriptionSnapshots",
    ],
  },
  {
    key: "operations_support",
    name: "Operations & Support",
    description:
      "Support tickets and agent tooling, incident investigations, maintenance operations, retrospectives, RFI/RFQ tenders, risk management, and lifecycle/decision logs.",
    entities: [
      "supportTickets", "ticketComments", "ticketEvents", "cannedReplies",
      "agentProfiles", "agentPresence", "agentActionEvents",
      "agentWorkSessions", "csatResponses", "npsResponses", "slaBreachEvents",
      "maintenanceOperations", "retrospectives", "investigations",
      "investigationActivity", "investigationAttachments",
      "investigationAttachmentBlobs", "investigationReproSteps",
      "investigationSnapshots", "investigationSlaConfigs", "decisionLog",
      "lifecycleConfigurations", "riskRules", "riskEvents", "riskEventNotes",
      "riskAlertConfigs", "riskAlertDispatches", "riskWatchlistEntries",
      "tenders", "tenderQuestions", "tenderAnswerVersions", "tenderApprovals",
      "tenderArtifacts", "tenderAuditLog", "tenderChatMessages",
      "tenderCustomerDefaults", "tenderDocuments", "tenderDocumentBlobs",
      "tenderKnowledgeSources", "tenderLinks", "tenderSurveys",
    ],
  },
  {
    key: "network_intelligence",
    name: "Network Intelligence & WNOC",
    description:
      "The WNOC network alerts (with fingerprinting/novelty scoring) and the canonical subscriber network telemetry that powers the dashboard and investigations.",
    entities: [
      "networkAlerts", "networkAlertConfig", "networkAlertOccurrences",
      "subscriberDataSessions", "subscriberNetworkEvents",
      "subscriberSignalingEvents",
    ],
  },
  {
    key: "logs_activity",
    name: "Logs & Activity",
    description:
      "Cross-cutting audit and telemetry: user activity with geolocation, API call history, external data sources, and in-app notifications.",
    entities: [
      "userActivityLogs", "userLogs", "apiCallLogs", "dataSources",
      "dataSourceLogs", "notifications",
    ],
  },
  {
    key: "broadband",
    name: "Broadband",
    description:
      "Fixed broadband availability checks, coverage areas, devices, and subscriptions — the wireline complement to mobility.",
    entities: [
      "broadbandAvailabilityChecks", "broadbandCoverageAreas",
      "broadbandDeviceConfigs", "broadbandDevices", "broadbandSubscriptions",
    ],
  },
  {
    key: "curp_mexico",
    name: "CURP (Mexico)",
    description:
      "Mexico-specific subscriber identity (CURP) records, lines, and deactivation requests for the self-service Mexican market.",
    entities: ["curpRecords", "curpLines", "curpDeactivationRequests"],
  },
  {
    key: "developer_roadmap",
    name: "Developer & Roadmap",
    description:
      "Developer API credentials and test tooling, ACP integration keys/logs, webhooks, and the product roadmap.",
    entities: [
      "developerApiCredentials", "developerTestCases",
      "developerTestChecklists", "acpApiKeys", "acpOrderLogs", "webhooks",
      "roadmapSections", "roadmapItems",
    ],
  },
];

function isConfigured(...values: Array<string | undefined>): boolean {
  return values.every((v) => !!v && v.trim().length > 0);
}

function statusFields(configured: boolean): {
  status: "configured" | "not_configured";
  statusLabel: string;
} {
  return {
    status: configured ? "configured" : "not_configured",
    statusLabel: configured ? "Configured" : "Not configured",
  };
}

// The semantic/context layers reference material. These describe the canonical
// schemas and scoring models rather than live rows.
const SEMANTIC_LAYERS: SemanticLayer[] = [
  {
    title: "Canonical WNOC subscriber data schema",
    description:
      "A single, typed subscriber network model shared by the staff UI, dashboards, and AI agents so every consumer sees the same shape of data. Built by the WNOC subscriber data builders and frozen into investigation snapshots on 'Re-check now'.",
    points: [
      "Network info: connection status, current/home network, location (MCC/MNC, cell ID, LAC/RAC), signal strength, roaming state.",
      "Connectivity events: registration, attach, handover, TAU, service request, and paging with cause codes.",
      "Data sessions: PGW/SGW addresses, APN, IPv4/IPv6, uplink/downlink volume, QCI, bearer and RAT type.",
      "Call & message events: direction, destination country, access type (VoLTE/WiFi/5G), status, and codec.",
      "CPNI-classified fields are gated behind an explicit acknowledgement before they render.",
    ],
  },
  {
    title: "Intelligence & novelty scoring",
    description:
      "Incoming network alerts are deduplicated by a stable fingerprint (type + source channel + region + metric + external id) and prioritized by a multi-factor score so operators see what matters first.",
    points: [
      "Fingerprinting collapses recurring alerts into a single record with a recurrence count.",
      "Novelty score classifies each alert as new, changed, recurring, or chronic based on recurrence and age.",
      "Severity is normalized across sources (P1–P4, critical/high/medium/low) into critical/warning/info.",
      "A health score is derived from the active alert mix to summarize overall network state.",
    ],
  },
  {
    title: "Subscribers & Revenues metrics",
    description:
      "The shared definitions behind the Subscribers & Revenues suite (WNOC tab, Admin Dashboard section, and monthly BI reports) so every surface reports the same numbers.",
    points: [
      "Gross adds: subscriptions activated in the selected window.",
      "Churn: subscriptions cancelled in the window PLUS completed outbound port-outs; churn rate divides by the active base at window start.",
      "Net adds: gross adds minus churn.",
      "Active base: currently-active subscriptions split by plan class (Base vs Booster) with add-on attach rate from accepted value offers.",
      "Churn cohorts: subscriptions grouped by activation month with per-cohort churn rate.",
      "ARPU: MRR (monthly-recurring plan prices of the active base) divided by active subscribers; trended across the window and broken down by activation cohort and by brand.",
      "Demo fallback: when no real subscription data exists, deterministic seeded demo data is served with demo:true and a 'Demo data' badge.",
    ],
  },
];

const DASHBOARD_MAP: DashboardMapEntry[] = [
  {
    name: "WNOC — Wireless Network Operations Center",
    description:
      "Real-time network monitoring: alerts, sensor data, subscriber telemetry, and performance benchmarks.",
    poweredBy: [
      "Network Intelligence & WNOC data models",
      "WNOC Intelligence MCP server",
      "Network Intelligence Orchestrator",
      "WNOC sensor stream",
    ],
  },
  {
    name: "BrandIQ Reporting",
    description:
      "Brand-level subscriber behavior, device mix, app/traffic usage, and location insights.",
    poweredBy: [
      "Brands & Suppliers data models",
      "Logs & Activity data models",
      "Connectivity, eSIM & Network data models",
    ],
  },
  {
    name: "CFO / Plan Viability",
    description:
      "ARPU and margin estimates for plan configurations, surfaced in the plan wizard.",
    poweredBy: ["Plans & Catalog data models", "Google Gemini"],
  },
  {
    name: "Subscribers & Revenues",
    description:
      "Subscriber growth and revenue analytics: gross/net adds, churn (cancellations + port-outs), active-base breakdown, churn cohorts, service-profile & add-on usage, and ARPU trends per brand.",
    poweredBy: [
      "Subscriptions & Plans data models",
      "Port requests (outbound)",
      "Value offers (add-on attach)",
      "Monthly report snapshots",
    ],
  },
  {
    name: "Marketing & Campaigns",
    description:
      "Campaign drafting, audience targeting, and market research intelligence.",
    poweredBy: [
      "Plans & Catalog data models",
      "AI, Media & CMS data models",
      "Google Gemini",
    ],
  },
];

// Approximate row counts per data-model entity, keyed by the entity name used
// in DATA_MODEL_DOMAINS. Uses PostgreSQL's planner statistics
// (pg_class.reltuples) rather than COUNT(*), so it never scans the tables and
// stays cheap even on very large tables. Estimates are refreshed by
// VACUUM/ANALYZE; freshly created or never-analyzed tables report as 0. Only
// aggregate totals are exposed — no row-level data is ever read.
export async function buildEntityRowCounts(): Promise<Record<string, number>> {
  // Map each entity name to its real Postgres table name via Drizzle metadata,
  // so we never depend on a camelCase→snake_case convention.
  const entityToTable = new Map<string, string>();
  for (const domain of DATA_MODEL_DOMAINS) {
    for (const entity of domain.entities) {
      const table = (schema as Record<string, unknown>)[entity];
      if (table && is(table, PgTable)) {
        entityToTable.set(entity, getTableName(table));
      }
    }
  }

  // One cheap catalog query returns estimates for every table at once.
  const result = await db.execute(
    sql`SELECT c.relname AS table_name, c.reltuples::bigint AS estimate
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'`,
  );
  const rows = ((result as any).rows ?? result) as Array<{
    table_name: string;
    estimate: number | string | null;
  }>;

  const tableEstimates = new Map<string, number>();
  for (const row of rows) {
    const raw = Number(row.estimate ?? 0);
    // reltuples is -1 for never-analyzed tables in PG14+; clamp to 0.
    tableEstimates.set(row.table_name, raw > 0 ? Math.round(raw) : 0);
  }

  const counts: Record<string, number> = {};
  for (const [entity, tableName] of entityToTable) {
    counts[entity] = tableEstimates.get(tableName) ?? 0;
  }
  return counts;
}

// Task #505: expose the built-in catalog to the BI agent's list tool.
export function getBuiltInSemanticLayers(): SemanticLayer[] {
  return SEMANTIC_LAYERS;
}

export function getBuiltInDashboards(): DashboardMapEntry[] {
  return DASHBOARD_MAP;
}

export function buildBusinessIntelligenceOverview(
  aiAgents: SelectAiConfiguration[],
  aiConfigs: SelectAiConfiguration[],
  entityCounts?: Record<string, number>,
  custom?: CustomBiCatalog,
): BusinessIntelligenceOverview {
  const entityCount = DATA_MODEL_DOMAINS.reduce(
    (sum, d) => sum + d.entities.length,
    0,
  );

  const hasCounts = !!entityCounts;
  let totalRowCount = 0;
  const domains: DataModelDomain[] = DATA_MODEL_DOMAINS.map((domain) => {
    if (!hasCounts) return domain;
    const domainEntityCounts: Record<string, number> = {};
    let domainRowCount = 0;
    for (const entity of domain.entities) {
      const c = entityCounts![entity] ?? 0;
      domainEntityCounts[entity] = c;
      domainRowCount += c;
    }
    totalRowCount += domainRowCount;
    return { ...domain, entityCounts: domainEntityCounts, rowCount: domainRowCount };
  });

  const geminiConfigured = isConfigured(
    process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
    process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  );
  const openaiConfigured =
    isConfigured(
      process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
      process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
    ) || isConfigured(process.env.TAAS_GPT_API_KEY);
  const mcpConfigured = isConfigured(process.env.MCP_SECRET);
  const sensorConfigured = isConfigured(process.env.WNOC_API_KEY);

  const rawOrchestratorUrl = process.env.ORCHESTRATOR_URL || "";
  const orchestratorShielded =
    /\.replit\.app/i.test(rawOrchestratorUrl) ||
    /\.repl\.co/i.test(rawOrchestratorUrl);
  const orchestratorPollingActive = !!rawOrchestratorUrl && !orchestratorShielded;

  // AWS Bedrock has no dedicated env var; it is configured through an AI
  // configuration row that references an AWS Secrets Manager ARN.
  const bedrockConfig = aiConfigs.find(
    (c) =>
      (c.provider || "").toLowerCase().includes("bedrock") &&
      !!c.awsSecretArn,
  );
  const bedrockConfigured = !!bedrockConfig;

  const integrations: IntegrationCard[] = [
    {
      id: "wnoc-mcp",
      name: "WNOC Intelligence MCP Server",
      category: "Model Context Protocol",
      purpose:
        "In-process MCP server that exposes live WNOC network intelligence (alerts, health) as resources and accepts orchestrator pushes as tools.",
      usedIn: "WNOC dashboard, network alert ingestion, AI agents",
      authMethod: "Shared secret (MCP_SECRET) on the push endpoint",
      ...statusFields(mcpConfigured),
      details: [
        { label: "Endpoint", value: "/mcp/intelligence" },
        { label: "Push endpoint", value: "/mcp/intelligence/push" },
        { label: "Health endpoint", value: "/mcp/intelligence/health" },
        {
          label: "Resources",
          value: "active-alerts, health-score, alerts-by-type",
        },
        {
          label: "Tools",
          value:
            "ingest_incidents, ingest_reports, ingest_alerts, ingest_carrier_status, get_wnoc_status",
        },
      ],
    },
    {
      id: "orchestrator",
      name: "Network Intelligence Orchestrator",
      category: "External data source",
      purpose:
        "External orchestrator feeding network incidents, situation reports, raw alerts, and carrier status. Dual-mode: REST polling plus MCP/REST push for redundancy.",
      usedIn: "WNOC intelligence, network alerts",
      authMethod: "Bearer / X-API-Key on REST polling; MCP secret on push",
      ...statusFields(orchestratorPollingActive || mcpConfigured),
      details: [
        {
          label: "Data streams",
          value:
            "/api/alerts, /api/incidents, /api/reports, /api/carrier-status",
        },
        {
          label: "REST polling",
          value: orchestratorPollingActive
            ? "Active (orchestrator URL configured)"
            : orchestratorShielded
              ? "Disabled — orchestrator URL is a shielded domain; data flows via push"
              : "Disabled — no orchestrator URL; data flows via push",
        },
        { label: "Push path", value: "/mcp/intelligence/push" },
      ],
    },
    {
      id: "sensor-stream",
      name: "WNOC Sensor Stream",
      category: "Real-time ingestion",
      purpose:
        "Real-time device sensor ingestion with WebSocket broadcast and deduplication. Supports REST, MCP, local device, and simulation paths.",
      usedIn: "WNOC sensor stream dashboard",
      authMethod: "Shared API key (X-API-Key from WNOC_API_KEY)",
      ...statusFields(sensorConfigured),
      details: [
        { label: "Endpoint", value: "/mcp/sensor-stream" },
        { label: "Transport", value: "HTTP POST + WebSocket broadcast" },
      ],
    },
    {
      id: "gemini",
      name: "Google Gemini",
      category: "AI provider",
      purpose:
        "Primary generative model (via Replit AI Integrations) for plan generation, CFO estimates, campaign drafting, market research, and help answers.",
      usedIn:
        "Plan wizard, CFO estimate, campaigns, market research, help articles, AI assistant, media studio",
      authMethod: "Replit AI Integrations (server-side key)",
      ...statusFields(geminiConfigured),
      details: [{ label: "Default model", value: "gemini-2.5-flash" }],
    },
    {
      id: "openai",
      name: "OpenAI",
      category: "AI provider",
      purpose:
        "Powers the TaaS Help & Support Assistant and select media-content generation.",
      usedIn: "TaaS Help Pill, Help Center search, Support page AI, media studio",
      authMethod: "Replit AI Integrations key or dedicated TaaS assistant key",
      ...statusFields(openaiConfigured),
      details: [
        {
          label: "TaaS assistant",
          value: isConfigured(process.env.TAAS_ASSISTANT_ID)
            ? "Assistant ID configured"
            : "No dedicated assistant ID (falls back to platform AI)",
        },
      ],
    },
    {
      id: "bedrock",
      name: "AWS Bedrock",
      category: "AI provider",
      purpose:
        "Optional enterprise model backend configured per AI configuration via an AWS Secrets Manager ARN.",
      usedIn: "AI configurations (aws-bedrock provider)",
      authMethod: "AWS Secrets Manager ARN (referenced, not stored inline)",
      ...statusFields(bedrockConfigured),
      details: [
        {
          label: "Region",
          value: bedrockConfig?.awsRegion || "Not set",
        },
        {
          label: "Configured models",
          value: String(
            aiConfigs.filter((c) =>
              (c.provider || "").toLowerCase().includes("bedrock"),
            ).length,
          ),
        },
      ],
    },
  ];

  const AGENT_ROUTE_MAP: Record<string, string | null> = {
    "mop-agent": "/admin/maintenance-operations",
    "troubleshooting": "/admin/support-ops",
    "l1-l2-l3-support": "/admin/support-ops",
    "deployment": "/admin/activity-monitor",
    "sequence-diagram": "/admin/activity-monitor",
    "network-360": "/wnoc",
    "babysitter": "/admin/maintenance-operations",
    "rules-of-engagement": "/admin/role-management",
    "brand-onboarding": "/admin/brand-management",
    // External / utility agents without a dedicated page surface here as null
    "quadified-testing": null,
    "sigos-testing": null,
    "pcap-vault": null,
    "mw-agent": null,
  };

  const agentSummaries: AiAgentSummary[] = aiAgents.map((a) => ({
    id: a.id,
    name: a.name,
    provider: a.provider,
    modelId: a.modelId,
    mcpEndpoint: a.mcpEndpoint ?? null,
    mcpConnectionStatus: a.mcpConnectionStatus || "disconnected",
    isActive: !!a.isActive,
    route: AGENT_ROUTE_MAP[a.modelId] ?? null,
  }));

  return {
    dataModels: {
      domains,
      domainCount: DATA_MODEL_DOMAINS.length,
      entityCount,
      ...(hasCounts
        ? { totalRowCount, countsAreApproximate: true }
        : {}),
    },
    integrations,
    aiAgents: agentSummaries,
    semanticLayers: [
      ...SEMANTIC_LAYERS.map((l) => ({ ...l, builtIn: true })),
      ...(custom?.semanticLayers ?? []).map((l) => ({ ...l, builtIn: false })),
    ],
    dashboardMap: [
      ...DASHBOARD_MAP.map((d) => ({ ...d, builtIn: true })),
      ...(custom?.dashboards ?? []).map((d) => ({ ...d, builtIn: false })),
    ],
  };
}
