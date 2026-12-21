import { Router } from "express";
import { db } from "@shared/db";
import { dataSources } from "@shared/schema";
import { eq } from "drizzle-orm";
import { storage } from "./storage";
import { getNetworkAlertRecurrenceBatch7Days, getApiHealthMetrics, deleteDemoNetworkAlerts, deleteAllNetworkAlerts, countDemoNetworkAlerts, countNetworkAlerts } from "./storage";
import {
  ingestAlertsFromOrchestrator,
  computeHealthScoreFromAlerts,
  computeThreatIntelligence,
  computeCapacityForecast,
  computeRecommendations,
  computeIntelligenceSummary,
  computePatternAnalysis,
  startPollingService,
  stopPollingService,
  startAlertNotificationService,
  seedIntelligenceData,
} from "./network-intelligence-ingestion";
import { requireAdmin } from "./middleware/auth";
import { isTransientDbError } from "./db-retry";
import { shouldSkipAutomaticJobs } from "./recovery-mode";

const router = Router();

async function ensureWorldMonitorDataSource(): Promise<boolean> {
  const existing = await db.select()
    .from(dataSources)
    .where(eq(dataSources.name, "World Monitor - Cloud Infrastructure"))
    .limit(1);

  if (existing.length === 0) {
    await db.insert(dataSources).values({
      name: "World Monitor - Cloud Infrastructure",
      description: "Live cloud provider status monitoring via public status APIs (Cloudflare, GitHub) and simulated data for AWS, GCP, Azure. Integrated with tech.worldmonitor.app for global infrastructure correlation.",
      sourceType: "api_poll",
      endpoint: "https://www.cloudflarestatus.com/api/v2/summary.json, https://www.githubstatus.com/api/v2/summary.json",
      authType: "none",
      dataFormat: "json",
      pollingInterval: 60,
      status: "active",
      isEnabled: true,
      tags: ["cloud-status", "infrastructure", "world-monitor", "live-data"],
      metadata: {
        providers: ["AWS", "GCP", "Azure", "Cloudflare", "GitHub"],
        liveApis: ["Cloudflare Statuspage", "GitHub Statuspage"],
        simulatedProviders: ["AWS", "GCP", "Azure"],
        cacheTtlSeconds: 60,
        refreshIntervalMs: 30000,
        worldMonitorUrl: "https://tech.worldmonitor.app",
      },
    });
    console.log("[WorldMonitor] Auto-registered data source: World Monitor - Cloud Infrastructure");
  } else {
    console.log("[WorldMonitor] Data source already registered.");
  }
  return true;
}

async function initWorldMonitorWithRetry(retries = 5) {
  let lastErr: any;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await ensureWorldMonitorDataSource();
      return;
    } catch (err: any) {
      lastErr = err;
      // Transient DB blips (e.g. "NeonDbError: fetch failed") retry quietly;
      // only genuine errors log per attempt.
      if (!isTransientDbError(err)) {
        console.log(`[WorldMonitor] Registration attempt ${attempt}/${retries} failed: ${err.message || err}`);
      }
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, attempt * 10000));
      }
    }
  }
  console.warn(`[WorldMonitor] All registration attempts failed (${lastErr?.message || lastErr}). Data source can be created manually via Data Sources tab.`);
}

// This module is imported while registering routes. Keep route registration
// side-effect free when startup jobs are paused; the data-source registration
// remains available through explicit admin operations.
if (!shouldSkipAutomaticJobs()) {
  setTimeout(() => {
    if (shouldSkipAutomaticJobs()) return;
    void initWorldMonitorWithRetry();
  }, 15000);
}

async function ensureSensorStreamDataSource(): Promise<void> {
  const allSources = await storage.getDataSources();
  const existing = allSources.find(s => s.name === "SensorStream - Network KPI Ingestion");

  if (!existing) {
    await storage.createDataSource({
      name: "SensorStream - Network KPI Ingestion",
      description: "Real-time network KPI ingestion via MCP HTTP Stream transport. Accepts sensor data from external network monitoring agents and populates the WNOC dashboard with live session metrics.",
      sourceType: "mcp_framework",
      endpoint: "/mcp/stream",
      authType: "api_key",
      dataFormat: "json",
      status: "active",
      isEnabled: true,
      tags: ["network-kpi", "real-time", "mcp", "sensor-stream", "hmac"],
      metadata: {
        transport: "HTTP Stream (SSE)",
        authScheme: "HMAC-SHA256",
        ingestEndpoint: "/mcp/stream",
        eventsEndpoint: "/mcp/stream/events",
        healthEndpoint: "/mcp/health",
        credentialsNote: "Uses shared WNOC_API_KEY + WNOC_API_SECRET environment variables",
      },
    });
    console.log("[SensorStream] Auto-registered data source: SensorStream - Network KPI Ingestion");
  } else if (existing.status === 'error' || !existing.isEnabled) {
    await storage.updateDataSource(existing.id, { status: 'active', isEnabled: true });
    console.log("[SensorStream] Restored data source to active state.");
  } else {
    console.log("[SensorStream] Data source already registered and active.");
  }
}

async function initSensorStreamWithRetry(retries = 5) {
  let lastErr: any;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await ensureSensorStreamDataSource();
      return;
    } catch (err: any) {
      lastErr = err;
      // Transient DB blips retry quietly; only genuine errors log per attempt.
      if (!isTransientDbError(err)) {
        console.log(`[SensorStream] Registration attempt ${attempt}/${retries} failed: ${err.message || err}`);
        console.log(`[SensorStream] Stack:`, err.stack || '(no stack)');
      }
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, attempt * 10000));
      }
    }
  }
  console.warn(`[SensorStream] All registration attempts failed (${lastErr?.message || lastErr}). Create manually via Data Sources tab.`);
}

if (!shouldSkipAutomaticJobs()) {
  setTimeout(() => {
    if (shouldSkipAutomaticJobs()) return;
    void initSensorStreamWithRetry();
  }, 18000);
}

async function ensureOrchestratorDataSource(): Promise<void> {
  try {
    const allSources = await storage.getDataSources();
    const existing = allSources.find(s => s.name === "Network Intelligence Orchestrator");
    if (!existing) {
      await storage.createDataSource({
        name: "Network Intelligence Orchestrator",
        description: "External Network Intelligence Orchestrator integration. Ingests incidents, situation reports, alerts, and carrier status data via REST API. Provides AI-powered incident correlation, root cause analysis, and situation reports.",
        sourceType: "api_poll",
        endpoint: "/api/incidents, /api/reports, /api/alerts, /api/carrier-status, /api/health",
        authType: "api_key",
        dataFormat: "json",
        pollingInterval: 300,
        status: "active",
        isEnabled: true,
        tags: ["orchestrator", "intelligence", "incidents", "alerts", "carrier-status", "mcp"],
        metadata: {
          protocol: "REST API + MCP",
          mcpResources: ["oxio://network/incidents", "oxio://network/reports"],
          mcpTools: ["get_incident_details"],
          endpoints: ["/api/incidents", "/api/reports", "/api/alerts?hours=24", "/api/carrier-status/active?hours=4", "/api/health"],
          recommendedPollInterval: "300-600 seconds",
          authNote: "API key optional; Bearer token supported for REST endpoints",
        },
      });
      console.log("[Intelligence] Auto-registered data source: Network Intelligence Orchestrator");
    }
  } catch (err: any) {
    console.warn("[Intelligence] Failed to register orchestrator data source:", err.message);
  }
}

const RAW_ORCHESTRATOR_URL = process.env.ORCHESTRATOR_URL || "";
const IS_SHIELDED_ENV_URL = /\.replit\.app/i.test(RAW_ORCHESTRATOR_URL) || /\.repl\.co/i.test(RAW_ORCHESTRATOR_URL);
const DEFAULT_ORCHESTRATOR_URL = IS_SHIELDED_ENV_URL ? "" : RAW_ORCHESTRATOR_URL;

async function ensureDefaultOrchestratorConfig(): Promise<void> {
  try {
    const existing = await storage.getNetworkAlertConfig();
    if (!existing) {
      const hasUsableUrl = !!DEFAULT_ORCHESTRATOR_URL;
      await storage.upsertNetworkAlertConfig({
        baseUrl: DEFAULT_ORCHESTRATOR_URL || "mcp-push-only",
        pollingIntervalSeconds: 300,
        isEnabled: hasUsableUrl,
      });
      if (hasUsableUrl) {
        console.log(`[Intelligence] Auto-configured orchestrator: ${DEFAULT_ORCHESTRATOR_URL}`);
      } else if (IS_SHIELDED_ENV_URL) {
        console.log(`[Intelligence] ORCHESTRATOR_URL (${RAW_ORCHESTRATOR_URL}) is a shielded Replit domain. REST polling disabled. Data flows via REST push to /mcp/intelligence/push.`);
      } else {
        console.log("[Intelligence] No ORCHESTRATOR_URL set. REST polling disabled. Data flows via REST push to /mcp/intelligence/push.");
      }
    } else if (existing.baseUrl && (/\.replit\.app/i.test(existing.baseUrl) || /\.repl\.co/i.test(existing.baseUrl))) {
      await storage.upsertNetworkAlertConfig({
        baseUrl: "mcp-push-only",
        pollingIntervalSeconds: existing.pollingIntervalSeconds || 300,
        isEnabled: false,
      });
      console.log(`[Intelligence] Migrated config from shielded URL (${existing.baseUrl}) to MCP-push-only mode.`);
    }
  } catch (err: any) {
    console.warn("[Intelligence] Failed to auto-configure orchestrator:", err.message);
  }
}

if (!shouldSkipAutomaticJobs()) {
  setTimeout(async () => {
    if (shouldSkipAutomaticJobs()) return;
    await ensureDefaultOrchestratorConfig();
    await ensureOrchestratorDataSource();
  }, 8000);

  setTimeout(() => {
    if (shouldSkipAutomaticJobs()) return;
    startPollingService().catch(err => {
      console.warn("[Intelligence] Failed to start polling service:", err.message);
    });
    startAlertNotificationService();
  }, 15000);
}

async function getAlerts(includeDemo: boolean = false): Promise<{ alerts: NetworkAlert[]; demoFallback: boolean; noData: boolean }> {
  if (includeDemo) {
    const allAlerts = await storage.getNetworkAlerts({ limit: 200 });
    return { alerts: allAlerts, demoFallback: allAlerts.some(a => a.isDemo), noData: allAlerts.length === 0 };
  }
  const realAlerts = await storage.getNetworkAlerts({ limit: 200, excludeDemo: true });
  return { alerts: realAlerts, demoFallback: false, noData: realAlerts.length === 0 };
}

type NetworkAlert = Awaited<ReturnType<typeof storage.getNetworkAlerts>>[number];

router.get("/summary", async (req, res) => {
  try {
    const includeDemo = req.query.includeDemo === "true";
    const [alertResult, apiHealth] = await Promise.all([
      getAlerts(includeDemo),
      getApiHealthMetrics(24).catch(() => null),
    ]);
    const healthData = computeHealthScoreFromAlerts(alertResult.alerts, apiHealth);
    const summaryData = computeIntelligenceSummary(alertResult.alerts, healthData.overall);
    res.json({ ...summaryData, demoFallback: alertResult.demoFallback, noData: alertResult.noData });
  } catch (error) {
    console.error("Error fetching intelligence summary:", error);
    res.status(500).json({ error: "Failed to fetch intelligence summary" });
  }
});

router.post("/seed-demo", requireAdmin, async (req, res) => {
  try {
    // Task #622 — delegate to the unified demo data service so this button
    // and the Admin console toggle stay in sync (alerts + KPI dataset +
    // wholesale demo invoices + demo campaign templates).
    const { seedAllDemoData } = await import("./demo-data-service");
    const all = await seedAllDemoData((req.user as any)?.id ?? null);
    res.json({ success: true, seeded: all.alerts, kpi: all.kpi, invoices: all.invoices, campaignTemplates: all.campaignTemplates, reportingFacts: all.reportingFacts, lithelp: all.lithelp });
  } catch (error: any) {
    console.error("Error seeding demo data:", error);
    res.status(500).json({ error: "Failed to seed demo data" });
  }
});

router.post("/clear-demo", requireAdmin, async (req, res) => {
  try {
    const clearAll = req.query.clearAll === "true" || req.body?.clearAll === true;
    // Task #622 — delegate to the unified demo data service (KPI dataset,
    // wholesale demo invoices, demo campaign templates + demo alerts). The
    // clearAll option additionally wipes ALL network alerts (stale + demo).
    const { clearAllDemoData } = await import("./demo-data-service");
    const all = await clearAllDemoData();
    let deleted = all.alerts;
    if (clearAll) {
      deleted += await deleteAllNetworkAlerts();
      console.log(`[Intelligence] Admin cleared ALL ${deleted} alerts (clearAll=true)`);
    } else {
      console.log(`[Intelligence] Admin cleared ${deleted} demo alerts`);
    }
    res.json({ success: true, deleted, clearAll, kpi: all.kpi, invoices: all.invoices, campaignTemplates: all.campaignTemplates, reportingFacts: all.reportingFacts, lithelp: all.lithelp });
  } catch (error: any) {
    console.error("Error clearing data:", error);
    res.status(500).json({ error: "Failed to clear data" });
  }
});

router.post("/trigger-ingest", requireAdmin, async (_req, res) => {
  try {
    const result = await ingestAlertsFromOrchestrator();
    res.json({
      success: true,
      ingested: result.ingested,
      updated: result.updated,
      errors: result.errors,
    });
  } catch (error: any) {
    console.error("Error triggering ingest:", error);
    res.status(500).json({ error: "Failed to trigger ingest", detail: error.message });
  }
});

router.get("/mcp-test", requireAdmin, async (_req, res) => {
  try {
    const mcpUrl = `http://127.0.0.1:${process.env.PORT || 5000}/mcp/intelligence`;
    const startMs = Date.now();
    const mcpRes = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "ping", id: 1 }),
    });
    const latencyMs = Date.now() - startMs;
    await mcpRes.text().catch(() => null);
    const reachable = mcpRes.ok || mcpRes.status === 401 || mcpRes.status === 403;
    res.json({
      reachable,
      status: mcpRes.status,
      latencyMs,
      endpoint: "/mcp/intelligence",
      detail: reachable && mcpRes.status === 401
        ? "Endpoint live — returned 401 (auth required for push)"
        : reachable
          ? "Endpoint responding"
          : `Endpoint returned ${mcpRes.status}`,
    });
  } catch (error: any) {
    res.json({
      reachable: false,
      error: error.message,
      endpoint: "/mcp/intelligence",
    });
  }
});

router.get("/demo-count", async (_req, res) => {
  try {
    const count = await countDemoNetworkAlerts();
    res.json({ count });
  } catch (error) {
    console.error("Error counting demo data:", error);
    res.status(500).json({ error: "Failed to count demo data" });
  }
});

router.get("/anomalies", async (req, res) => {
  try {
    const status = req.query.status as string || undefined;
    const severity = req.query.severity as string || undefined;
    const includeDemo = req.query.includeDemo === "true";
    let alerts;
    if (includeDemo) {
      alerts = await storage.getNetworkAlerts({ status, severity, limit: 50 });
    } else {
      alerts = await storage.getNetworkAlerts({ status, severity, limit: 50, excludeDemo: true });
    }
    const recurrence7d = await getNetworkAlertRecurrenceBatch7Days();
    const response = alerts.map(a => ({
      id: a.id,
      type: a.type,
      severity: a.severity,
      title: a.title,
      description: a.description,
      region: a.region,
      detectedAt: a.firstSeenAt?.toISOString() || a.createdAt?.toISOString(),
      metric: a.metric,
      baseline: a.baseline ? parseFloat(a.baseline) : 0,
      current: a.current ? parseFloat(a.current) : 0,
      unit: a.unit || "",
      rootCause: a.rootCause || "",
      recommendation: a.recommendation || "",
      status: a.status,
      confidence: a.confidence || 0,
      sourceChannel: a.sourceChannel,
      fingerprint: a.fingerprint,
      recurrenceCount: a.recurrenceCount,
      recurrenceIn7d: recurrence7d.get(a.fingerprint) || 0,
      noveltyScore: a.noveltyScore,
      firstSeenAt: a.firstSeenAt?.toISOString(),
      lastSeenAt: a.lastSeenAt?.toISOString(),
    }));
    res.json(response);
  } catch (error) {
    console.error("Error fetching anomalies:", error);
    res.status(500).json({ error: "Failed to fetch anomalies" });
  }
});

router.get("/alerts-paginated", async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 10));
    const hours = parseInt(req.query.hours as string) || 24;
    const offset = (page - 1) * limit;
    const includeDemo = req.query.includeDemo === "true";
    
    // Calculate the cutoff date based on hours parameter
    const now = new Date();
    const cutoffDate = new Date(now.getTime() - hours * 60 * 60 * 1000);
    
    const filters: { limit: number; offset: number; excludeDemo?: boolean } = { limit, offset };
    if (!includeDemo) filters.excludeDemo = true;
    
    let allAlerts = await storage.getNetworkAlerts({ limit: 10000, offset: 0, ...(filters.excludeDemo ? { excludeDemo: true } : {}) });
    
    // Filter alerts by time range
    const filteredAlerts = allAlerts.filter(a => {
      const alertTime = a.lastSeenAt || a.createdAt || new Date();
      return alertTime >= cutoffDate;
    });
    
    const total = filteredAlerts.length;
    const paginatedAlerts = filteredAlerts.slice(offset, offset + limit);
    
    let demoFallback = false;
    if (total === 0 && !includeDemo) {
      const demoAlerts = await storage.getNetworkAlerts({ limit: 10000, offset: 0 });
      const filteredDemoAlerts = demoAlerts.filter(a => {
        const alertTime = a.lastSeenAt || a.createdAt || new Date();
        return alertTime >= cutoffDate;
      });
      if (filteredDemoAlerts.length > 0) {
        const paginatedDemoAlerts = filteredDemoAlerts.slice(offset, offset + limit);
        demoFallback = true;
        const totalPages = Math.max(1, Math.ceil(filteredDemoAlerts.length / limit));
        return res.json({
          alerts: paginatedDemoAlerts.map(a => ({
            id: a.id,
            type: a.type,
            severity: a.severity,
            title: a.title,
            description: a.description,
            region: a.region,
            status: a.status,
            sourceChannel: a.sourceChannel,
            fingerprint: a.fingerprint,
            recurrenceCount: a.recurrenceCount,
            confidence: a.confidence || 0,
            isDemo: a.isDemo || false,
            firstSeenAt: a.firstSeenAt?.toISOString(),
            lastSeenAt: a.lastSeenAt?.toISOString(),
            createdAt: a.createdAt?.toISOString(),
          })),
          page,
          limit,
          total: filteredDemoAlerts.length,
          totalPages,
          demoFallback,
        });
      }
    }
    
    const totalPages = Math.max(1, Math.ceil(total / limit));
    res.json({
      alerts: paginatedAlerts.map(a => ({
        id: a.id,
        type: a.type,
        severity: a.severity,
        title: a.title,
        description: a.description,
        region: a.region,
        status: a.status,
        sourceChannel: a.sourceChannel,
        fingerprint: a.fingerprint,
        recurrenceCount: a.recurrenceCount,
        confidence: a.confidence || 0,
        isDemo: a.isDemo || false,
        firstSeenAt: a.firstSeenAt?.toISOString(),
        lastSeenAt: a.lastSeenAt?.toISOString(),
        createdAt: a.createdAt?.toISOString(),
      })),
      page,
      limit,
      total,
      totalPages,
      demoFallback,
    });
  } catch (error) {
    console.error("Error fetching paginated alerts:", error);
    res.status(500).json({ error: "Failed to fetch paginated alerts" });
  }
});

router.get("/health-score", async (req, res) => {
  try {
    const includeDemo = req.query.includeDemo === "true";
    const [alertResult, apiHealth] = await Promise.all([
      getAlerts(includeDemo),
      getApiHealthMetrics(24).catch(() => null),
    ]);
    const result = computeHealthScoreFromAlerts(alertResult.alerts, apiHealth);
    res.json({ ...result, demoFallback: alertResult.demoFallback, noData: alertResult.noData });
  } catch (error) {
    console.error("Error fetching health score:", error);
    res.status(500).json({ error: "Failed to fetch health score" });
  }
});

router.get("/situation-reports", async (_req, res) => {
  try {
    const alerts = await storage.getNetworkAlerts({ limit: 200, excludeDemo: true });
    const reports = alerts
      .filter(a => a.type === "situation_report")
      .sort((a, b) => {
        const ta = a.lastSeenAt?.getTime() || a.createdAt?.getTime() || 0;
        const tb = b.lastSeenAt?.getTime() || b.createdAt?.getTime() || 0;
        return tb - ta;
      })
      .slice(0, 20)
      .map(a => ({
        id: a.id,
        title: a.title,
        summary: a.description || "",
        rootCauseAnalysis: a.rootCause || "",
        recommendations: a.recommendation || "",
        severity: a.severity,
        status: a.status,
        sourceChannel: a.sourceChannel,
        confidence: a.confidence || 0,
        createdAt: a.createdAt?.toISOString(),
        firstSeenAt: a.firstSeenAt?.toISOString(),
        lastSeenAt: a.lastSeenAt?.toISOString(),
        recurrenceCount: a.recurrenceCount,
        noveltyScore: a.noveltyScore,
        fingerprint: a.fingerprint,
      }));
    res.json(reports);
  } catch (error) {
    console.error("Error fetching situation reports:", error);
    res.status(500).json({ error: "Failed to fetch situation reports" });
  }
});

router.get("/api-health", async (_req, res) => {
  try {
    const [health1h, health24h] = await Promise.all([
      getApiHealthMetrics(1).catch(() => null),
      getApiHealthMetrics(24).catch(() => null),
    ]);
    const format = (h: any) => {
      if (!h || !h.totalCalls || h.totalCalls === 0) return null;
      return {
        totalCalls: h.totalCalls,
        successCalls: h.successCalls,
        errorCalls: h.errorCalls,
        successRate: Math.round((h.successCalls / h.totalCalls) * 10000) / 100,
        avgDuration: h.avgDuration ? Math.round(Number(h.avgDuration)) : null,
        maxDuration: h.maxDuration ? Math.round(Number(h.maxDuration)) : null,
        minDuration: h.minDuration ? Math.round(Number(h.minDuration)) : null,
      };
    };
    res.json({
      lastHour: format(health1h),
      last24Hours: format(health24h),
    });
  } catch (error) {
    console.error("Error fetching API health:", error);
    res.status(500).json({ error: "Failed to fetch API health" });
  }
});

router.get("/capacity-forecast", async (req, res) => {
  try {
    const includeDemo = req.query.includeDemo === "true";
    const alertResult = await getAlerts(includeDemo);
    res.json({ ...computeCapacityForecast(alertResult.alerts), demoFallback: alertResult.demoFallback, noData: alertResult.noData });
  } catch (error) {
    console.error("Error fetching capacity forecast:", error);
    res.status(500).json({ error: "Failed to fetch capacity forecast" });
  }
});

router.get("/threats", async (req, res) => {
  try {
    const includeDemo = req.query.includeDemo === "true";
    const alertResult = await getAlerts(includeDemo);
    res.json({ ...computeThreatIntelligence(alertResult.alerts), demoFallback: alertResult.demoFallback, noData: alertResult.noData });
  } catch (error) {
    console.error("Error fetching threat intelligence:", error);
    res.status(500).json({ error: "Failed to fetch threat intelligence" });
  }
});

router.get("/recommendations", async (req, res) => {
  try {
    const includeDemo = req.query.includeDemo === "true";
    const alertResult = await getAlerts(includeDemo);
    res.json(computeRecommendations(alertResult.alerts));
  } catch (error) {
    console.error("Error fetching recommendations:", error);
    res.status(500).json({ error: "Failed to fetch recommendations" });
  }
});

router.get("/pattern-analysis", async (req, res) => {
  try {
    const includeDemo = req.query.includeDemo === "true";
    const alertResult = await getAlerts(includeDemo);
    res.json(await computePatternAnalysis(alertResult.alerts));
  } catch (error) {
    console.error("Error fetching pattern analysis:", error);
    res.status(500).json({ error: "Failed to fetch pattern analysis" });
  }
});

router.get("/trend-analysis", async (req, res) => {
  try {
    const days = parseInt(req.query.days as string) || 7;
    const filterChannel = req.query.channel as string || undefined;
    const filterType = req.query.type as string || undefined;
    const filterSeverity = req.query.severity as string || undefined;
    let trends = await storage.getNetworkAlertTrends(days);
    if (filterChannel) trends = trends.filter(t => t.channel === filterChannel);
    if (filterType) trends = trends.filter(t => t.type === filterType);
    if (filterSeverity) trends = trends.filter(t => t.severity === filterSeverity);
    res.json({ days, trends });
  } catch (error) {
    console.error("Error fetching trend analysis:", error);
    res.status(500).json({ error: "Failed to fetch trend analysis" });
  }
});

router.get("/fatigue-scores", async (_req, res) => {
  try {
    const scores = await storage.getNetworkAlertFatigueScores();
    res.json(scores);
  } catch (error) {
    console.error("Error fetching fatigue scores:", error);
    res.status(500).json({ error: "Failed to fetch fatigue scores" });
  }
});

router.get("/config", async (req, res) => {
  try {
    const config = await storage.getNetworkAlertConfig();
    let mcpHealthy = false;
    try {
      const protocol = req.protocol;
      const host = req.get("host");
      const healthRes = await fetch(`${protocol}://${host}/mcp/intelligence/health`);
      mcpHealthy = healthRes.ok;
    } catch {
      mcpHealthy = false;
    }
    if (!config) {
      return res.json({
        configured: mcpHealthy,
        mcpEnabled: mcpHealthy,
        mcpEndpoint: "/mcp/intelligence",
        restPushEndpoint: "/mcp/intelligence/push",
        baseUrl: null,
        pollingIntervalSeconds: 300,
        isEnabled: false,
      });
    }
    res.json({
      configured: true,
      mcpEnabled: mcpHealthy,
      mcpEndpoint: "/mcp/intelligence",
      restPushEndpoint: "/mcp/intelligence/push",
      id: config.id,
      baseUrl: config.baseUrl,
      hasApiKey: !!config.apiKey,
      pollingIntervalSeconds: config.pollingIntervalSeconds,
      isEnabled: config.isEnabled,
      lastSyncAt: config.lastSyncAt,
      lastSyncStatus: config.lastSyncStatus,
      lastSyncAlertCount: config.lastSyncAlertCount,
    });
  } catch (error) {
    console.error("Error fetching config:", error);
    res.status(500).json({ error: "Failed to fetch config" });
  }
});

function isValidOrchestratorUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "0.0.0.0") return false;
    if (hostname.startsWith("10.") || hostname.startsWith("192.168.") || hostname.startsWith("169.254.")) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(hostname)) return false;
    if (hostname === "[::1]" || hostname === "metadata.google.internal") return false;
    return true;
  } catch {
    return false;
  }
}

router.post("/config", requireAdmin, async (req, res) => {
  try {
    const { baseUrl, apiKey, pollingIntervalSeconds, isEnabled } = req.body;
    if (!baseUrl) {
      return res.status(400).json({ error: "baseUrl is required" });
    }
    if (!isValidOrchestratorUrl(baseUrl)) {
      return res.status(400).json({ error: "Invalid URL: must be a valid external HTTPS/HTTP URL" });
    }
    const validatedInterval = Math.max(30, Math.min(86400, pollingIntervalSeconds || 300));
    const existingConfig = await storage.getNetworkAlertConfig();
    const config = await storage.upsertNetworkAlertConfig({
      baseUrl,
      apiKey: apiKey || (existingConfig?.apiKey) || undefined,
      pollingIntervalSeconds: validatedInterval,
      isEnabled: isEnabled !== false,
    });

    if (config.isEnabled) {
      await startPollingService();
    } else {
      stopPollingService();
    }

    res.json({
      id: config.id,
      baseUrl: config.baseUrl,
      hasApiKey: !!config.apiKey,
      pollingIntervalSeconds: config.pollingIntervalSeconds,
      isEnabled: config.isEnabled,
      lastSyncAt: config.lastSyncAt,
      lastSyncStatus: config.lastSyncStatus,
      lastSyncAlertCount: config.lastSyncAlertCount,
    });
  } catch (error) {
    console.error("Error saving config:", error);
    res.status(500).json({ error: "Failed to save config" });
  }
});

router.post("/sync", requireAdmin, async (_req, res) => {
  try {
    const config = await storage.getNetworkAlertConfig();
    if (!config || !config.isEnabled) {
      return res.status(400).json({ error: "No active orchestrator configuration. Please configure the orchestrator URL first.", ingested: 0, updated: 0, errors: ["No active configuration"] });
    }
    const result = await ingestAlertsFromOrchestrator();
    res.json(result);
  } catch (error) {
    console.error("Error during sync:", error);
    res.status(500).json({ error: "Failed to sync" });
  }
});

interface WorldMonitorCache {
  data: any[] | null;
  fetchedAt: number;
  source: 'live' | 'fallback';
}

const worldMonitorCache: WorldMonitorCache = {
  data: null,
  fetchedAt: 0,
  source: 'fallback',
};

const CACHE_TTL_MS = 60_000;

const STATUS_PAGE_SOURCES = [
  {
    provider: "Cloudflare",
    url: "https://www.cloudflarestatus.com/api/v2/summary.json",
    region: "global",
  },
  {
    provider: "GitHub",
    url: "https://www.githubstatus.com/api/v2/summary.json",
    region: "global",
  },
];

function normalizeStatuspageStatus(status: string): string {
  const map: Record<string, string> = {
    operational: "operational",
    degraded_performance: "degraded",
    partial_outage: "partial_outage",
    major_outage: "major_outage",
    under_maintenance: "maintenance",
  };
  return map[status] || status;
}

async function fetchFromStatuspage(source: typeof STATUS_PAGE_SOURCES[0]) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(source.url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();

    const overallStatus = json.status?.indicator
      ? normalizeStatuspageStatus(json.status.indicator === "none" ? "operational" : json.status.indicator)
      : "operational";

    const components = (json.components || [])
      .filter((c: any) => c.showcase !== false && !c.group)
      .slice(0, 8);

    const activeIncidents = json.incidents?.filter((i: any) => i.status !== "resolved") || [];

    let latestIncidentUpdate: string | null = null;
    if (activeIncidents.length > 0) {
      const allUpdates = activeIncidents.flatMap((i: any) =>
        (i.incident_updates || []).map((u: any) => ({
          time: u.updated_at || u.created_at,
          status: u.status,
          body: u.body,
        }))
      );
      allUpdates.sort((a: any, b: any) => new Date(b.time).getTime() - new Date(a.time).getTime());
      if (allUpdates.length > 0) {
        latestIncidentUpdate = allUpdates[0].time;
      }
    }

    const lastUpdate = latestIncidentUpdate || json.page?.updated_at || new Date().toISOString();

    return {
      provider: source.provider,
      region: source.region,
      status: overallStatus,
      statusDescription: json.status?.description || "",
      uptime: overallStatus === "operational" ? 99.99 : overallStatus === "degraded" ? 99.5 : 98.0,
      latency: null,
      lastUpdate,
      incidents: activeIncidents.length,
      impact: activeIncidents.length > 0
        ? activeIncidents.map((i: any) => i.name).join("; ")
        : undefined,
      incidentDetails: activeIncidents.map((i: any) => ({
        name: i.name,
        status: i.status,
        impact: i.impact,
        created_at: i.created_at,
        updated_at: i.updated_at,
        latest_update: i.incident_updates?.[0]?.body || "",
        latest_update_at: i.incident_updates?.[0]?.updated_at || i.updated_at,
      })),
      components: components.map((c: any) => ({
        name: c.name,
        status: normalizeStatuspageStatus(c.status),
      })),
      source: "live",
      sourceUrl: source.url.replace("/api/v2/summary.json", ""),
    };
  } catch (err: any) {
    console.warn(`[WorldMonitor] Failed to fetch ${source.provider}: ${err.message}`);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function generateFallbackProvider(provider: string, region: string) {
  const now = new Date();
  const isDown = Math.random() < 0.05;
  return {
    provider,
    region,
    status: isDown ? "degraded" : "operational",
    statusDescription: isDown ? "Performance issues detected" : "All systems operational",
    uptime: isDown ? (97 + Math.random() * 2).toFixed(2) : (99.9 + Math.random() * 0.09).toFixed(2),
    latency: Math.round(8 + Math.random() * 30),
    lastUpdate: now.toISOString(),
    incidents: isDown ? 1 : 0,
    impact: isDown ? `Elevated error rates in ${region}` : undefined,
    components: [],
    source: "simulated",
    sourceUrl: null,
    history48h: Array.from({ length: 48 }, (_, hour) => ({
      timestamp: new Date(now.getTime() - (48 - hour) * 3600000).toISOString(),
      latency: (isDown ? 40 : 10) + Math.random() * 15,
      uptime: 100 - (Math.random() * (isDown ? 2 : 0.1)),
    })),
  };
}

async function fetchWorldMonitorData() {
  const now = Date.now();
  if (worldMonitorCache.data && (now - worldMonitorCache.fetchedAt) < CACHE_TTL_MS) {
    return worldMonitorCache.data;
  }

  console.log("[WorldMonitor] Fetching live cloud status data...");
  const results: any[] = [];

  const liveResults = await Promise.allSettled(
    STATUS_PAGE_SOURCES.map(source => fetchFromStatuspage(source))
  );

  for (const result of liveResults) {
    if (result.status === "fulfilled" && result.value) {
      results.push(result.value);
    }
  }

  const liveProviders = new Set(results.map(r => r.provider));

  const fallbackProviders = [
    { provider: "AWS", region: "us-east-1" },
    { provider: "GCP", region: "europe-west1" },
    { provider: "Azure", region: "eastus" },
  ];
  for (const fb of fallbackProviders) {
    if (!liveProviders.has(fb.provider)) {
      results.push(generateFallbackProvider(fb.provider, fb.region));
    }
  }

  if (!liveProviders.has("Cloudflare")) {
    results.push(generateFallbackProvider("Cloudflare", "global"));
  }

  const sortOrder = ["AWS", "GCP", "Azure", "Cloudflare", "GitHub"];
  results.sort((a, b) => {
    const ai = sortOrder.indexOf(a.provider);
    const bi = sortOrder.indexOf(b.provider);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });

  worldMonitorCache.data = results;
  worldMonitorCache.fetchedAt = now;
  worldMonitorCache.source = results.some(r => r.source === "live") ? "live" : "fallback";

  console.log(`[WorldMonitor] Fetched ${results.length} providers (${results.filter(r => r.source === 'live').length} live, ${results.filter(r => r.source !== 'live').length} simulated)`);
  return results;
}

router.get("/world-monitor", async (req, res) => {
  try {
    console.log(`[Intelligence] Fetching World Monitor data for user: ${req.user?.id}`);
    const data = await fetchWorldMonitorData();
    res.json(data);
  } catch (error) {
    console.error("[Intelligence] Error fetching world monitor data:", error);
    res.status(500).json({ error: "Failed to fetch world monitor data" });
  }
});

export default router;
