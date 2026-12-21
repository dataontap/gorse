import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { Express, Request, Response } from "express";
import {
  getNetworkAlerts,
  getNetworkAlertByFingerprint,
  createNetworkAlert,
  updateNetworkAlert,
  createNetworkAlertOccurrence,
  updateNetworkAlertConfigSync,
  findLegacyUntitledAlerts,
  storage,
} from "./storage";
import {
  computeFingerprint,
  computeNoveltyScore,
  computeHealthScoreFromAlerts,
  resetShieldFailureCount,
  normalizeAlert,
  isSparseAlert,
} from "./network-intelligence-ingestion";
import type { InsertNetworkAlert, NetworkAlert } from "@shared/schema";

function mapSeverity(sev: string): string {
  const lower = (sev || "info").toLowerCase();
  if (lower === "p1" || lower === "critical") return "critical";
  if (lower === "p2" || lower === "high" || lower === "warning") return "warning";
  if (lower === "p3" || lower === "medium") return "warning";
  if (lower === "p4" || lower === "low") return "info";
  return lower || "info";
}

function scoreToSeverity(score: number): string {
  if (score >= 8) return "critical";
  if (score >= 5) return "warning";
  return "info";
}

function parseTimestamp(raw: any, ...fields: string[]): Date {
  for (const field of fields) {
    if (raw[field]) {
      const parsed = new Date(raw[field]);
      if (!isNaN(parsed.getTime())) return parsed;
    }
  }
  return new Date();
}

const MCP_KNOWN_FIELDS = new Set([
  "id", "channel", "source_channel", "channel_id", "channel_name",
  "severity", "type", "alert_type", "normalized_type",
  "title", "description", "message", "message_text",
  "region", "geography", "geo_scope",
  "metric", "system", "system_name",
  "vendor", "source",
  "baseline", "current", "current_value", "customer_impact", "intelligence_score",
  "unit", "root_cause", "rootCause", "root_cause_analysis",
  "recommendation", "recommendations",
  "status", "confidence", "score",
  "detected_at", "timestamp", "created_at", "started_at", "updated_at",
  "raw", "_sourceType", "systems", "summary", "posted_to_slack",
  "slack_channel", "incident_id", "correlation_count", "carrier",
]);

async function processIngestBatch(
  batchType: "incidents" | "reports" | "alerts" | "carrier_status",
  items: any[],
  result: { ingested: number; updated: number; errors: string[] }
): Promise<void> {
  const unmappedLogged = new Set<string>();
  for (const raw of items) {
    try {
      if (typeof raw === "object" && raw !== null) {
        const unmapped: string[] = [];
        for (const key of Object.keys(raw)) {
          if (!MCP_KNOWN_FIELDS.has(key) && !unmappedLogged.has(key)) {
            unmapped.push(key);
            unmappedLogged.add(key);
          }
        }
        if (unmapped.length > 0) {
          console.log(`[MCP] Unmapped fields in ${batchType} payload: ${unmapped.join(", ")}. Consider adding mappings.`);
        }
      }

      let severity: string;
      let normalized: Partial<InsertNetworkAlert>;
      let fpInput: { type: string; sourceChannel: string; region?: string; metric?: string; externalId?: string };
      let originalTimestamp: Date;

      switch (batchType) {
        case "incidents": {
          severity = mapSeverity(raw.severity || (raw.score !== undefined ? scoreToSeverity(raw.score) : "warning"));
          originalTimestamp = parseTimestamp(raw, "created_at", "detected_at", "timestamp", "started_at", "updated_at");
          normalized = {
            externalId: raw.id,
            sourceChannel: "orchestrator-incidents",
            severity,
            type: "incident",
            title: raw.title,
            description: raw.description,
            region: raw.systems?.join(", "),
            status: raw.status === "resolved" ? "resolved" : "active",
            confidence: raw.score !== undefined ? raw.score * 10 : undefined,
            rawPayload: raw,
          };
          fpInput = { type: "incident", sourceChannel: "orchestrator-incidents", region: normalized.region ?? undefined, externalId: raw.id ?? undefined };
          break;
        }
        case "reports": {
          severity = mapSeverity(raw.score !== undefined ? scoreToSeverity(raw.score) : "info");
          originalTimestamp = parseTimestamp(raw, "created_at", "timestamp", "updated_at");
          normalized = {
            externalId: raw.id,
            sourceChannel: raw.slack_channel || "orchestrator-reports",
            severity,
            type: "situation_report",
            title: `Situation Report: ${raw.summary?.slice(0, 80) || raw.id}`,
            description: raw.summary,
            rootCause: raw.root_cause_analysis,
            recommendation: raw.recommendations?.join?.("; "),
            status: "active",
            confidence: raw.score !== undefined ? raw.score * 10 : undefined,
            rawPayload: raw,
          };
          fpInput = { type: "situation_report", sourceChannel: normalized.sourceChannel!, externalId: raw.id ?? undefined };
          break;
        }
        case "carrier_status": {
          severity = mapSeverity(raw.severity || "warning");
          originalTimestamp = parseTimestamp(raw, "started_at", "updated_at", "created_at", "timestamp");
          normalized = {
            externalId: raw.id,
            sourceChannel: "carrier-status",
            severity,
            type: "carrier_outage",
            title: `Carrier Outage: ${raw.carrier || "Unknown"} - ${raw.description || raw.status || "outage"}`,
            description: raw.description,
            region: raw.region,
            status: raw.status === "resolved" ? "resolved" : "active",
            rawPayload: raw,
          };
          fpInput = { type: "carrier_outage", sourceChannel: "carrier-status", region: raw.region, externalId: raw.id };
          break;
        }
        default: {
          severity = mapSeverity(raw.severity || (raw.score !== undefined ? scoreToSeverity(raw.score) : "info"));
          originalTimestamp = parseTimestamp(raw, "detected_at", "timestamp", "created_at", "started_at", "updated_at");

          normalized = normalizeAlert(raw);
          normalized.severity = severity;

          const sparse = isSparseAlert(raw);
          fpInput = {
            type: normalized.type!,
            sourceChannel: normalized.sourceChannel!,
            region: normalized.region ?? undefined,
            metric: normalized.metric ?? undefined,
            externalId: sparse ? undefined : (normalized.externalId ?? undefined),
          };
          break;
        }
      }

      const fingerprint = computeFingerprint(fpInput);
      let existing = await getNetworkAlertByFingerprint(fingerprint);

      const sparse = batchType === "alerts" && isSparseAlert(raw);
      if (!existing && sparse) {
        const legacyRecords = await findLegacyUntitledAlerts(
          normalized.sourceChannel!, normalized.type!, normalized.region, normalized.metric
        );
        if (legacyRecords.length > 0) {
          existing = legacyRecords[0];
          for (const legacy of legacyRecords.slice(1)) {
            await updateNetworkAlert(legacy.id, {
              ...normalized, fingerprint, status: "resolved",
              resolvedAt: originalTimestamp,
            });
          }
        }
      }

      if (existing) {
        const newCount = existing.recurrenceCount + 1;
        const daysSinceFirst = existing.firstSeenAt
          ? (Date.now() - new Date(existing.firstSeenAt).getTime()) / (24 * 3600000) : 0;
        await updateNetworkAlert(existing.id, {
          ...normalized, fingerprint, recurrenceCount: newCount,
          lastSeenAt: originalTimestamp, noveltyScore: computeNoveltyScore(newCount, daysSinceFirst),
        });
        await createNetworkAlertOccurrence({
          alertId: existing.id, fingerprint, severity, sourceChannel: normalized.sourceChannel!,
          type: normalized.type!, region: normalized.region || undefined, detectedAt: originalTimestamp, rawPayload: raw,
        });
        result.updated++;
      } else {
        const created = await createNetworkAlert({
          ...normalized, fingerprint, recurrenceCount: 1,
          firstSeenAt: originalTimestamp, lastSeenAt: originalTimestamp, noveltyScore: "new",
        } as InsertNetworkAlert);
        if (created) {
          await createNetworkAlertOccurrence({
            alertId: created.id, fingerprint, severity, sourceChannel: normalized.sourceChannel!,
            type: normalized.type!, region: normalized.region || undefined, detectedAt: originalTimestamp, rawPayload: raw,
          });
        }
        result.ingested++;
      }
    } catch (err: any) {
      result.errors.push(`${batchType} ${raw.id || "unknown"}: ${err.message}`);
    }
  }
}

function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "WNOC Intelligence",
    version: "1.0.0",
  });

  server.resource(
    "active-alerts",
    "oxio://wnoc/alerts/active",
    { mimeType: "application/json" },
    async (uri) => {
      const alerts = await getNetworkAlerts({ limit: 100, excludeDemo: true });
      const active = alerts.filter((a: NetworkAlert) => a.status === "active");
      return {
        contents: [{
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(active.map((a: NetworkAlert) => ({
            id: a.id,
            externalId: a.externalId,
            type: a.type,
            severity: a.severity,
            title: a.title,
            description: a.description,
            region: a.region,
            sourceChannel: a.sourceChannel,
            fingerprint: a.fingerprint,
            recurrenceCount: a.recurrenceCount,
            noveltyScore: a.noveltyScore,
            status: a.status,
            detectedAt: a.firstSeenAt,
            firstSeenAt: a.firstSeenAt,
            lastSeenAt: a.lastSeenAt,
          })), null, 2),
        }],
      };
    }
  );

  server.resource(
    "health-score",
    "oxio://wnoc/health",
    { mimeType: "application/json" },
    async (uri) => {
      const alerts = await getNetworkAlerts({ limit: 200, excludeDemo: true });
      const health = computeHealthScoreFromAlerts(alerts);
      return {
        contents: [{
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(health, null, 2),
        }],
      };
    }
  );

  server.resource(
    "alerts-by-type",
    new ResourceTemplate("oxio://wnoc/alerts/{alertType}", { list: undefined }),
    { mimeType: "application/json" },
    async (uri, params) => {
      const alertType = params.alertType as string;
      const alerts = await getNetworkAlerts({ limit: 200, excludeDemo: true });
      const filtered = alerts.filter((a: NetworkAlert) => a.type === alertType);
      return {
        contents: [{
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(filtered.map((a: NetworkAlert) => ({
            id: a.id,
            externalId: a.externalId,
            type: a.type,
            severity: a.severity,
            title: a.title,
            description: a.description,
            region: a.region,
            status: a.status,
            recurrenceCount: a.recurrenceCount,
          })), null, 2),
        }],
      };
    }
  );

  server.tool(
    "ingest_incidents",
    "Push network incidents from the orchestrator into WNOC intelligence",
    {
      incidents: z.array(z.object({
        id: z.string(),
        title: z.string(),
        description: z.string().optional(),
        systems: z.array(z.string()).optional(),
        score: z.number().optional(),
        severity: z.string().optional(),
        status: z.string().optional(),
        created_at: z.string().optional(),
        correlation_count: z.number().optional(),
        customer_impact: z.number().optional(),
      })),
    },
    async ({ incidents }) => {
      const result = { ingested: 0, updated: 0, errors: [] as string[] };
      await processIngestBatch("incidents", incidents, result);

      await updateNetworkAlertConfigSync(
        result.errors.length > 0 ? "partial" : "success",
        result.ingested + result.updated
      );
      resetShieldFailureCount();
      console.log(`[MCP] Ingested incidents: ${result.ingested} new, ${result.updated} updated, ${result.errors.length} errors`);

      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify(result),
        }],
      };
    }
  );

  server.tool(
    "ingest_reports",
    "Push situation reports from the orchestrator into WNOC intelligence",
    {
      reports: z.array(z.object({
        id: z.string(),
        incident_id: z.string().optional(),
        summary: z.string().optional(),
        root_cause_analysis: z.string().optional(),
        recommendations: z.array(z.string()).optional(),
        score: z.number().optional(),
        posted_to_slack: z.boolean().optional(),
        slack_channel: z.string().optional(),
        created_at: z.string().optional(),
      })),
    },
    async ({ reports }) => {
      const result = { ingested: 0, updated: 0, errors: [] as string[] };
      await processIngestBatch("reports", reports, result);

      await updateNetworkAlertConfigSync(
        result.errors.length > 0 ? "partial" : "success",
        result.ingested + result.updated
      );
      resetShieldFailureCount();
      console.log(`[MCP] Ingested reports: ${result.ingested} new, ${result.updated} updated, ${result.errors.length} errors`);

      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify(result),
        }],
      };
    }
  );

  server.tool(
    "ingest_alerts",
    "Push raw alerts from the orchestrator into WNOC intelligence",
    {
      alerts: z.array(z.object({
        id: z.union([z.string(), z.number()]).optional(),
        channel: z.string().optional(),
        source_channel: z.string().optional(),
        channel_id: z.string().optional(),
        channel_name: z.string().optional(),
        severity: z.string().optional(),
        type: z.string().optional(),
        alert_type: z.string().optional(),
        normalized_type: z.string().optional(),
        _sourceType: z.string().optional(),
        title: z.string().optional(),
        message: z.string().optional(),
        message_text: z.string().optional(),
        description: z.string().optional(),
        region: z.string().optional(),
        geography: z.string().optional(),
        geo_scope: z.string().optional(),
        metric: z.string().optional(),
        system: z.string().optional(),
        system_name: z.string().optional(),
        vendor: z.string().optional(),
        source: z.string().optional(),
        baseline: z.number().optional(),
        current: z.number().optional(),
        current_value: z.number().optional(),
        customer_impact: z.number().optional(),
        intelligence_score: z.number().optional(),
        unit: z.string().optional(),
        root_cause: z.string().optional(),
        rootCause: z.string().optional(),
        root_cause_analysis: z.string().optional(),
        recommendation: z.string().optional(),
        recommendations: z.array(z.string()).optional(),
        status: z.string().optional(),
        confidence: z.number().optional(),
        score: z.number().optional(),
        detected_at: z.string().optional(),
        timestamp: z.string().optional(),
        created_at: z.string().optional(),
        updated_at: z.string().optional(),
        started_at: z.string().optional(),
      })),
    },
    async ({ alerts }) => {
      const result = { ingested: 0, updated: 0, errors: [] as string[] };
      await processIngestBatch("alerts", alerts, result);

      await updateNetworkAlertConfigSync(
        result.errors.length > 0 ? "partial" : "success",
        result.ingested + result.updated
      );
      resetShieldFailureCount();
      console.log(`[MCP] Ingested alerts: ${result.ingested} new, ${result.updated} updated, ${result.errors.length} errors`);

      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify(result),
        }],
      };
    }
  );

  server.tool(
    "ingest_carrier_status",
    "Push carrier outage status from the orchestrator into WNOC intelligence",
    {
      statuses: z.array(z.object({
        id: z.string().optional(),
        carrier: z.string().optional(),
        status: z.string().optional(),
        region: z.string().optional(),
        description: z.string().optional(),
        severity: z.string().optional(),
        started_at: z.string().optional(),
        updated_at: z.string().optional(),
      })),
    },
    async ({ statuses }) => {
      const result = { ingested: 0, updated: 0, errors: [] as string[] };
      await processIngestBatch("carrier_status", statuses, result);

      await updateNetworkAlertConfigSync(
        result.errors.length > 0 ? "partial" : "success",
        result.ingested + result.updated
      );
      resetShieldFailureCount();
      console.log(`[MCP] Ingested carrier status: ${result.ingested} new, ${result.updated} updated`);

      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify(result),
        }],
      };
    }
  );

  server.tool(
    "get_wnoc_status",
    "Get current WNOC intelligence status summary",
    {},
    async () => {
      const alerts = await getNetworkAlerts({ limit: 200, excludeDemo: true });
      const active = alerts.filter((a: NetworkAlert) => a.status === "active");
      const health = computeHealthScoreFromAlerts(alerts);

      const byType: Record<string, number> = {};
      const bySeverity: Record<string, number> = {};
      for (const a of active) {
        byType[a.type] = (byType[a.type] || 0) + 1;
        bySeverity[a.severity] = (bySeverity[a.severity] || 0) + 1;
      }

      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            totalAlerts: alerts.length,
            activeAlerts: active.length,
            healthScore: health.overall,
            byType,
            bySeverity,
            lastUpdated: new Date().toISOString(),
          }, null, 2),
        }],
      };
    }
  );

  return server;
}

interface McpSession {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastActivity: number;
}

const activeSessions = new Map<string, McpSession>();

setInterval(() => {
  const now = Date.now();
  for (const [sid, session] of activeSessions.entries()) {
    if (now - session.lastActivity > 30 * 60 * 1000) {
      activeSessions.delete(sid);
      console.log(`[MCP Intelligence] Cleaned up idle session: ${sid}`);
    }
  }
}, 5 * 60 * 1000);

function validateMcpApiKey(req: Request): boolean {
  const apiKey = req.headers["x-api-key"] as string
    || req.headers["authorization"]?.replace(/^Bearer\s+/i, "");
  const validKey = process.env.WNOC_API_KEY;
  if (!validKey) return false;
  return apiKey === validKey;
}

export function setupMcpIntelligenceServer(app: Express) {
  app.post("/mcp/intelligence", async (req: Request, res: Response) => {
    try {
      if (!validateMcpApiKey(req)) {
        res.status(401).json({ error: "Unauthorized", message: "Valid X-API-Key or Bearer token required" });
        return;
      }

      const sessionId = req.headers["mcp-session-id"] as string | undefined;

      if (sessionId) {
        if (activeSessions.has(sessionId)) {
          const session = activeSessions.get(sessionId)!;
          session.lastActivity = Date.now();
          await session.transport.handleRequest(req, res, req.body);
          return;
        }
        res.status(404).json({ error: "Session not found", message: "The provided mcp-session-id is invalid or expired" });
        return;
      }

      const server = createMcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => `wnoc-mcp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        onsessioninitialized: (sid) => {
          activeSessions.set(sid, { transport, server, lastActivity: Date.now() });
          console.log(`[MCP Intelligence] Session initialized: ${sid}`);
        },
      });

      transport.onclose = () => {
        const sid = Array.from(activeSessions.entries()).find(([_, s]) => s.transport === transport)?.[0];
        if (sid) {
          activeSessions.delete(sid);
          console.log(`[MCP Intelligence] Session closed: ${sid}`);
        }
      };

      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err: any) {
      console.error("[MCP Intelligence] Error:", err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: "MCP server error", message: err.message });
      }
    }
  });

  app.get("/mcp/intelligence", async (req: Request, res: Response) => {
    if (!validateMcpApiKey(req)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (!sessionId || !activeSessions.has(sessionId)) {
      res.status(400).json({ error: "Missing or invalid session ID" });
      return;
    }
    const session = activeSessions.get(sessionId)!;
    session.lastActivity = Date.now();
    await session.transport.handleRequest(req, res);
  });

  app.delete("/mcp/intelligence", async (req: Request, res: Response) => {
    if (!validateMcpApiKey(req)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const sessionId = req.headers["mcp-session-id"] as string | undefined;
    if (sessionId && activeSessions.has(sessionId)) {
      const { transport } = activeSessions.get(sessionId)!;
      await transport.handleRequest(req, res);
      activeSessions.delete(sessionId);
    } else {
      res.status(404).json({ error: "Session not found" });
    }
  });

  app.post("/mcp/intelligence/push", async (req: Request, res: Response) => {
    try {
      if (!validateMcpApiKey(req)) {
        console.log("[MCP REST] Push rejected: invalid API key");
        res.status(401).json({ error: "Unauthorized", message: "Valid X-API-Key or Bearer token required" });
        return;
      }

      const body = req.body;
      if (!body || typeof body !== "object") {
        res.status(400).json({ error: "Bad request", message: "JSON body required" });
        return;
      }

      console.log(`[MCP REST] Push received: ${JSON.stringify(Object.keys(body))}`);

      const totalResult = { ingested: 0, updated: 0, errors: [] as string[] };

      if (body.incidents && Array.isArray(body.incidents)) {
        await processIngestBatch("incidents", body.incidents, totalResult);
      }
      if (body.reports && Array.isArray(body.reports)) {
        await processIngestBatch("reports", body.reports, totalResult);
      }
      if (body.alerts && Array.isArray(body.alerts)) {
        await processIngestBatch("alerts", body.alerts, totalResult);
      }
      if (body.statuses && Array.isArray(body.statuses)) {
        await processIngestBatch("carrier_status", body.statuses, totalResult);
      }
      if (body.carrier_statuses && Array.isArray(body.carrier_statuses)) {
        await processIngestBatch("carrier_status", body.carrier_statuses, totalResult);
      }
      if (body.carrier_status && Array.isArray(body.carrier_status)) {
        await processIngestBatch("carrier_status", body.carrier_status, totalResult);
      }

      if (totalResult.ingested + totalResult.updated === 0 && totalResult.errors.length === 0) {
        const dataKeys = Object.keys(body).filter(k => Array.isArray(body[k]));
        if (dataKeys.length === 0) {
          await processIngestBatch("alerts", [body], totalResult);
        } else {
          for (const key of dataKeys) {
            await processIngestBatch("alerts", body[key], totalResult);
          }
        }
      }

      await updateNetworkAlertConfigSync(
        totalResult.errors.length > 0 ? "partial" : "success",
        totalResult.ingested + totalResult.updated
      );
      resetShieldFailureCount();

      console.log(`[MCP REST] Push complete: ${totalResult.ingested} new, ${totalResult.updated} updated, ${totalResult.errors.length} errors`);
      res.json({
        success: true,
        ingested: totalResult.ingested,
        updated: totalResult.updated,
        errors: totalResult.errors,
      });
    } catch (err: any) {
      console.error("[MCP REST] Push error:", err.message);
      res.status(500).json({ error: "Push failed", message: err.message });
    }
  });

  app.get("/mcp/intelligence/health", (_req: Request, res: Response) => {
    res.json({
      status: "healthy",
      transport: "streamable-http",
      protocol: "MCP 1.0",
      server: "WNOC Intelligence",
      activeSessions: activeSessions.size,
      capabilities: {
        resources: [
          "oxio://wnoc/alerts/active",
          "oxio://wnoc/health",
          "oxio://wnoc/alerts/{alertType}",
        ],
        tools: [
          "ingest_incidents",
          "ingest_reports",
          "ingest_alerts",
          "ingest_carrier_status",
          "get_wnoc_status",
        ],
      },
      restPushEndpoint: "/mcp/intelligence/push",
      timestamp: new Date().toISOString(),
    });
  });

  console.log("[MCP Intelligence] Streamable HTTP server initialized at /mcp/intelligence");
  console.log("[MCP Intelligence] REST push endpoint available at /mcp/intelligence/push");
}
