import crypto from "crypto";
import {
  getNetworkAlerts,
  getNetworkAlertByFingerprint,
  createNetworkAlert,
  updateNetworkAlert,
  createNetworkAlertOccurrence,
  getNetworkAlertConfig,
  updateNetworkAlertConfigSync,
  getNetworkAlertTrends,
  getNetworkAlertFatigueScores,
  getNetworkAlertRecurrenceBatch7Days,
  findLegacyUntitledAlerts,
  storage,
} from "./storage";
import { getOperationalRecipients } from "./notification-targeting";
import type { InsertNetworkAlert, NetworkAlert } from "@shared/schema";

export function computeFingerprint(alert: { type: string; sourceChannel: string; region?: string | null; metric?: string | null; externalId?: string | null }): string {
  const idPart = alert.externalId || "";
  const raw = `${alert.type}|${alert.sourceChannel}|${alert.region || ""}|${alert.metric || ""}|${idPart}`;
  return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

export function computeNoveltyScore(recurrenceCount: number, daysSinceFirstSeen: number): "new" | "changed" | "recurring" | "chronic" {
  if (recurrenceCount <= 1) return "new";
  if (recurrenceCount <= 3 && daysSinceFirstSeen <= 2) return "changed";
  if (recurrenceCount > 10 || daysSinceFirstSeen > 14) return "chronic";
  return "recurring";
}

interface OrchestratorAlert {
  id?: string | number;
  channel?: string;
  source_channel?: string;
  channel_id?: string;
  channel_name?: string;
  severity?: string;
  type?: string;
  alert_type?: string;
  normalized_type?: string;
  title?: string;
  description?: string;
  message?: string;
  message_text?: string;
  region?: string;
  geography?: string;
  geo_scope?: string;
  metric?: string;
  system?: string;
  system_name?: string;
  vendor?: string;
  source?: string;
  baseline?: number;
  current?: number;
  current_value?: number;
  customer_impact?: number;
  intelligence_score?: number;
  unit?: string;
  root_cause?: string;
  rootCause?: string;
  root_cause_analysis?: string;
  recommendation?: string;
  recommendations?: string[];
  status?: string;
  confidence?: number;
  score?: number;
  detected_at?: string;
  timestamp?: string;
  created_at?: string;
  updated_at?: string;
  raw?: any;
  _sourceType?: string;
}

interface OrchestratorIncident {
  id: string;
  title: string;
  description?: string;
  systems?: string[];
  score?: number;
  severity?: string;
  status?: string;
  created_at?: string;
  updated_at?: string;
  correlation_count?: number;
  customer_impact?: number;
  channel?: string;
  slack_channel?: string;
}

interface OrchestratorReport {
  id: string;
  incident_id?: string;
  summary?: string;
  root_cause_analysis?: string;
  recommendations?: string[];
  score?: number;
  posted_to_slack?: boolean;
  slack_channel?: string;
  created_at?: string;
}

interface OrchestratorCarrierStatus {
  id?: string;
  carrier?: string;
  status?: string;
  region?: string;
  description?: string;
  severity?: string;
  started_at?: string;
  updated_at?: string;
  channel?: string;
  slack_channel?: string;
}

export function buildSmartTitle(raw: OrchestratorAlert): string {
  if (raw.title && !/^untitled\s*alert$/i.test(raw.title.trim())) return raw.title;
  if (raw.message) return raw.message.slice(0, 200);
  if (raw.message_text) return raw.message_text.slice(0, 200);

  const parts: string[] = [];

  const alertType = raw.normalized_type || raw.type || raw.alert_type || raw._sourceType;
  const severity = raw.severity;
  if (severity) {
    parts.push(`${severity.toUpperCase()} Alert`);
  } else if (alertType && alertType !== "unknown") {
    parts.push(`${alertType.charAt(0).toUpperCase() + alertType.slice(1)} Alert`);
  } else {
    parts.push("Alert");
  }

  const channel = raw.channel || raw.source_channel || raw.channel_name || raw.channel_id;
  if (channel) parts.push(channel);

  const region = raw.geography || raw.region || raw.geo_scope;
  const system = raw.system_name || raw.system || raw.metric;
  if (system) parts.push(system);
  if (region) parts.push(region);

  if (raw.customer_impact && raw.customer_impact > 0) {
    const impactStr = raw.customer_impact >= 1000
      ? `${Math.round(raw.customer_impact / 1000)}K`
      : String(raw.customer_impact);
    parts.push(`${impactStr} customers impacted`);
  }

  return parts.join(" · ");
}

export function buildEnrichedDescription(raw: OrchestratorAlert, baseDescription?: string): string {
  const segments: string[] = [];
  if (baseDescription) segments.push(baseDescription);

  const details: string[] = [];
  if (raw.vendor) details.push(`Vendor: ${raw.vendor}`);
  if (raw.source) details.push(`Source: ${raw.source}`);
  const geography = raw.geography || raw.region || raw.geo_scope;
  if (geography) details.push(`Geography: ${geography}`);
  if (raw.geo_scope && raw.geo_scope !== geography) details.push(`Geo Scope: ${raw.geo_scope}`);
  const system = raw.system_name || raw.system || raw.metric;
  if (system) details.push(`System: ${system}`);
  if (raw.customer_impact !== undefined && raw.customer_impact > 0) {
    details.push(`Customer Impact: ${raw.customer_impact.toLocaleString()}`);
  }
  if (raw.intelligence_score !== undefined) {
    details.push(`Intelligence Score: ${raw.intelligence_score}`);
  }
  const alertType = raw.normalized_type || raw.type || raw.alert_type;
  if (alertType && alertType !== "unknown") details.push(`Type: ${alertType}`);

  if (details.length > 0) {
    segments.push(details.join(" | "));
  }

  return segments.length > 0 ? segments.join(" — ") : "";
}

export function isSparseAlert(raw: OrchestratorAlert): boolean {
  const title = raw.title?.trim();
  const hasUniqueTitle = title && !/^untitled\s*alert$/i.test(title);
  return !hasUniqueTitle && !raw.message && !raw.message_text && !raw.description;
}

const KNOWN_ALERT_FIELDS = new Set([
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
  "detected_at", "timestamp", "created_at", "updated_at",
  "raw", "_sourceType",
]);

function logUnmappedFields(raw: any, alreadyLogged: Set<string>): void {
  if (!raw || typeof raw !== "object") return;
  const unmapped: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!KNOWN_ALERT_FIELDS.has(key) && !alreadyLogged.has(key)) {
      unmapped.push(key);
      alreadyLogged.add(key);
    }
  }
  if (unmapped.length > 0) {
    console.log(`[Intelligence] Unmapped fields detected in incoming alert: ${unmapped.join(", ")}. Consider adding mappings for these fields.`);
  }
}

export function normalizeAlert(raw: OrchestratorAlert): Partial<InsertNetworkAlert> {
  const baseDescription = raw.description || raw.message || raw.message_text || undefined;
  const enrichedDescription = buildEnrichedDescription(raw, baseDescription);

  return {
    externalId: raw.id !== undefined ? String(raw.id) : undefined,
    sourceChannel: raw.channel || raw.source_channel || raw.channel_name || raw.channel_id || "unknown",
    severity: mapSeverity(raw.severity || (raw.score !== undefined ? scoreToSeverity(raw.score) : "info")),
    type: raw.normalized_type || raw.type || raw.alert_type || raw._sourceType || "unknown",
    title: buildSmartTitle(raw),
    description: enrichedDescription || undefined,
    region: raw.geography || raw.region || raw.geo_scope || undefined,
    metric: raw.system_name || raw.metric || raw.system || undefined,
    baseline: raw.baseline !== undefined ? String(raw.baseline) : undefined,
    current: raw.current !== undefined ? String(raw.current) : raw.current_value !== undefined ? String(raw.current_value) : undefined,
    unit: raw.unit || undefined,
    rootCause: raw.root_cause || raw.rootCause || raw.root_cause_analysis || undefined,
    recommendation: raw.recommendation || (raw.recommendations ? raw.recommendations.join("; ") : undefined),
    status: raw.status === "resolved" ? "resolved" : "active",
    confidence: raw.confidence || raw.intelligence_score || (raw.score !== undefined ? raw.score * 10 : undefined),
    rawPayload: raw.raw || raw,
  };
}

function mapSeverity(sev: string): string {
  const lower = sev.toLowerCase();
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

function normalizeIncident(inc: OrchestratorIncident): OrchestratorAlert {
  return {
    id: inc.id,
    title: inc.title,
    description: inc.description,
    severity: inc.severity || (inc.score !== undefined ? scoreToSeverity(inc.score) : "warning"),
    type: "incident",
    source_channel: inc.channel || inc.slack_channel || "orchestrator-incidents",
    region: inc.systems?.join(", "),
    status: inc.status === "resolved" ? "resolved" : "active",
    score: inc.score,
    customer_impact: inc.customer_impact,
    created_at: inc.created_at,
    _sourceType: "incident",
  };
}

function normalizeReport(rpt: OrchestratorReport): OrchestratorAlert {
  return {
    id: rpt.id,
    title: `Situation Report: ${rpt.summary?.slice(0, 80) || rpt.id}`,
    description: rpt.summary,
    root_cause_analysis: rpt.root_cause_analysis,
    recommendations: rpt.recommendations,
    severity: rpt.score !== undefined ? scoreToSeverity(rpt.score) : "info",
    type: "situation_report",
    source_channel: rpt.slack_channel || "orchestrator-reports",
    score: rpt.score,
    status: "active",
    created_at: rpt.created_at,
    _sourceType: "situation_report",
  };
}

function normalizeCarrierStatus(cs: OrchestratorCarrierStatus): OrchestratorAlert {
  return {
    id: cs.id,
    title: `Carrier Outage: ${cs.carrier || "Unknown Carrier"} - ${cs.description || cs.status || "outage"}`,
    description: cs.description,
    severity: cs.severity || "warning",
    type: "carrier_outage",
    source_channel: cs.channel || cs.slack_channel || "carrier-status",
    region: cs.region,
    status: cs.status === "resolved" ? "resolved" : "active",
    created_at: cs.started_at || cs.updated_at,
    _sourceType: "carrier_outage",
  };
}

let isSyncing = false;
let consecutiveShieldFailures = 0;
let pollCycleCount = 0;
let nextShieldRetryAtCycle = 0;

export function resetShieldFailureCount(): void {
  if (consecutiveShieldFailures > 0) {
    console.log(`[Intelligence] Shield failure counter reset (was ${consecutiveShieldFailures}). REST polling will resume on next cycle.`);
    consecutiveShieldFailures = 0;
    nextShieldRetryAtCycle = 0;
  }
}

export async function ingestAlertsFromOrchestrator(): Promise<{ ingested: number; updated: number; errors: string[] }> {
  pollCycleCount++;

  if (isSyncing) {
    return { ingested: 0, updated: 0, errors: ["Sync already in progress"] };
  }

  const config = await getNetworkAlertConfig();
  if (!config || !config.isEnabled) {
    return { ingested: 0, updated: 0, errors: ["No active orchestrator configuration found"] };
  }

  const baseUrl = config.baseUrl.replace(/\/$/, "");
  const isMcpPushOnly = !baseUrl || baseUrl === "mcp-push-only";
  const isShieldedUrl = /\.replit\.app/i.test(baseUrl) || /\.repl\.co/i.test(baseUrl);

  if (isMcpPushOnly || isShieldedUrl) {
    if (pollCycleCount <= 1) {
      const reason = isMcpPushOnly
        ? "no orchestrator URL configured"
        : `orchestrator URL (${baseUrl}) is a Replit domain blocked by shield`;
      console.log(`[Intelligence] REST polling disabled — ${reason}. Data ingestion flows via REST push to /mcp/intelligence/push.`);
    }
    return {
      ingested: 0,
      updated: 0,
      errors: [isMcpPushOnly
        ? "REST polling disabled — no orchestrator URL configured. Data flows via REST push to /mcp/intelligence/push."
        : `REST polling skipped — ${baseUrl} is a shielded Replit domain. Data flows via REST push to /mcp/intelligence/push.`],
    };
  }

  if (consecutiveShieldFailures >= 3 && pollCycleCount < nextShieldRetryAtCycle) {
    return {
      ingested: 0,
      updated: 0,
      errors: [`REST polling paused — shield active. Data flows via MCP push.`],
    };
  }

  isSyncing = true;
  const result = { ingested: 0, updated: 0, errors: [] as string[] };
  let hadSuccessfulEndpointFetch = false;

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Accept": "application/json",
      "User-Agent": "WNOC-Intelligence/1.0",
    };
    if (config.apiKey) {
      headers["Authorization"] = `Bearer ${config.apiKey}`;
      headers["X-API-Key"] = config.apiKey;
    }

    let allRawAlerts: OrchestratorAlert[] = [];

    async function fetchJSON(url: string, label: string, options?: { redirect?: RequestRedirect }): Promise<any | null> {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 20000);
        const fetchHeaders = {
          ...headers,
          "Accept": "application/json, text/json, */*;q=0.8",
          "User-Agent": "Mozilla/5.0 (compatible; WNOC-Intelligence/1.0; +https://replit.com)",
        };
        const response = await fetch(url, {
          headers: fetchHeaders,
          signal: controller.signal,
          redirect: options?.redirect ?? "follow",
        });
        clearTimeout(timeout);

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location") || "";
          if (location.includes("__replshield") || location.includes("replit.com")) {
            result.errors.push(`${label}: blocked by Replit shield`);
            return null;
          }
        }

        if (!response.ok) {
          if (response.status !== 404) {
            result.errors.push(`${label}: HTTP ${response.status}`);
          }
          return null;
        }

        const contentType = response.headers.get("content-type") || "";
        if (!contentType.includes("application/json") && !contentType.includes("text/json")) {
          const bodyPreview = await response.text();
          if (bodyPreview.includes("<!DOCTYPE") || bodyPreview.includes("<html") || bodyPreview.includes("__replshield")) {
            result.errors.push(`${label}: blocked by Replit shield`);
            return null;
          }
          try {
            const parsed = JSON.parse(bodyPreview);
            hadSuccessfulEndpointFetch = true;
            return parsed;
          } catch {
            result.errors.push(`${label}: non-JSON response`);
            return null;
          }
        }

        const jsonData = await response.json();
        hadSuccessfulEndpointFetch = true;
        return jsonData;
      } catch (err: any) {
        if (err.name === "AbortError") {
          result.errors.push(`${label}: request timed out`);
        } else {
          result.errors.push(`${label}: ${err.message}`);
        }
      }
      return null;
    }

    async function fetchEndpoint(url: string, label: string): Promise<any[] | null> {
      const data = await fetchJSON(url, label);
      if (data === null) return null;
      const items = Array.isArray(data) ? data : data.alerts || data.incidents || data.reports || data.anomalies || data.data || [];
      console.log(`[Intelligence] Fetched ${items.length} items from ${label}`);
      return items;
    }

    const healthData = await fetchJSON(`${baseUrl}/api/health`, "/api/health");
    if (healthData) {
      console.log(`[Intelligence] Orchestrator health: status=${healthData.status}, slack=${healthData.slack_configured}, polling=${healthData.polling_active}`);
    } else {
      console.log("[Intelligence] Health check failed — attempting data endpoints anyway");
    }

    const [rawAlerts, rawIncidents, rawReports, rawCarrierStatus] = await Promise.all([
      fetchEndpoint(`${baseUrl}/api/alerts?hours=24`, "/api/alerts"),
      fetchEndpoint(`${baseUrl}/api/incidents`, "/api/incidents"),
      fetchEndpoint(`${baseUrl}/api/reports`, "/api/reports"),
      fetchEndpoint(`${baseUrl}/api/carrier-status/active?hours=4`, "/api/carrier-status"),
    ]);

    if (rawAlerts) {
      allRawAlerts = allRawAlerts.concat(rawAlerts as OrchestratorAlert[]);
    }
    if (rawIncidents) {
      for (const inc of rawIncidents as OrchestratorIncident[]) {
        allRawAlerts.push(normalizeIncident(inc));
      }
    }
    if (rawReports) {
      for (const rpt of rawReports as OrchestratorReport[]) {
        allRawAlerts.push(normalizeReport(rpt));
      }
    }
    if (rawCarrierStatus) {
      for (const cs of rawCarrierStatus as OrchestratorCarrierStatus[]) {
        allRawAlerts.push(normalizeCarrierStatus(cs));
      }
    }

    if (healthData) {
      console.log(`[Intelligence] Orchestrator health: slack=${healthData.slack_configured}, polling=${healthData.polling_active}, channels=${healthData.channels_count}`);
    }

    const seenFingerprints = new Set<string>();
    const unmappedFieldsLogged = new Set<string>();
    for (const rawAlert of allRawAlerts) {
      try {
        logUnmappedFields(rawAlert, unmappedFieldsLogged);
        const normalized = normalizeAlert(rawAlert);
        const sparse = isSparseAlert(rawAlert);
        const fingerprint = computeFingerprint({
          type: normalized.type!,
          sourceChannel: normalized.sourceChannel!,
          region: normalized.region,
          metric: normalized.metric,
          externalId: sparse ? undefined : normalized.externalId,
        });

        if (seenFingerprints.has(fingerprint)) {
          const existingForOccurrence = await getNetworkAlertByFingerprint(fingerprint);
          if (existingForOccurrence) {
            const newCount = existingForOccurrence.recurrenceCount + 1;
            const daysSinceFirst = existingForOccurrence.firstSeenAt
              ? (Date.now() - new Date(existingForOccurrence.firstSeenAt).getTime()) / (24 * 3600000)
              : 0;
            await updateNetworkAlert(existingForOccurrence.id, {
              recurrenceCount: newCount,
              lastSeenAt: new Date(),
              noveltyScore: computeNoveltyScore(newCount, daysSinceFirst),
            });
            await createNetworkAlertOccurrence({
              alertId: existingForOccurrence.id,
              fingerprint,
              severity: normalized.severity || existingForOccurrence.severity,
              sourceChannel: normalized.sourceChannel || existingForOccurrence.sourceChannel,
              type: normalized.type || existingForOccurrence.type,
              region: normalized.region || existingForOccurrence.region || undefined,
              detectedAt: new Date(),
              rawPayload: rawAlert,
            });
            result.updated++;
          }
          continue;
        }
        seenFingerprints.add(fingerprint);

        let existing = await getNetworkAlertByFingerprint(fingerprint);

        if (!existing && sparse) {
          const legacyRecords = await findLegacyUntitledAlerts(
            normalized.sourceChannel!, normalized.type!, normalized.region, normalized.metric
          );
          if (legacyRecords.length > 0) {
            existing = legacyRecords[0];
            for (const legacy of legacyRecords.slice(1)) {
              await updateNetworkAlert(legacy.id, {
                ...normalized, fingerprint, status: "resolved",
                resolvedAt: new Date(),
              });
            }
          }
        }

        if (existing) {
          const newCount = existing.recurrenceCount + 1;
          const daysSinceFirst = existing.firstSeenAt
            ? (Date.now() - new Date(existing.firstSeenAt).getTime()) / (24 * 3600000)
            : 0;
          const noveltyScore = computeNoveltyScore(newCount, daysSinceFirst);

          await updateNetworkAlert(existing.id, {
            ...normalized,
            fingerprint,
            recurrenceCount: newCount,
            lastSeenAt: new Date(),
            noveltyScore,
          });
          await createNetworkAlertOccurrence({
            alertId: existing.id,
            fingerprint,
            severity: normalized.severity || existing.severity,
            sourceChannel: normalized.sourceChannel || existing.sourceChannel,
            type: normalized.type || existing.type,
            region: normalized.region || existing.region || undefined,
            detectedAt: new Date(),
            rawPayload: rawAlert,
          });
          result.updated++;
        } else {
          const created = await createNetworkAlert({
            ...normalized,
            fingerprint,
            recurrenceCount: 1,
            firstSeenAt: new Date(),
            lastSeenAt: new Date(),
            noveltyScore: "new",
          } as InsertNetworkAlert);
          if (created) {
            await createNetworkAlertOccurrence({
              alertId: created.id,
              fingerprint,
              severity: normalized.severity || "info",
              sourceChannel: normalized.sourceChannel || "unknown",
              type: normalized.type || "unknown",
              region: normalized.region || undefined,
              detectedAt: new Date(),
              rawPayload: rawAlert,
            });
          }
          result.ingested++;
        }
      } catch (err: any) {
        result.errors.push(`Alert processing error: ${err.message}`);
      }
    }

    let syncStatus: string | null = null;
    if (hadSuccessfulEndpointFetch) {
      if (consecutiveShieldFailures > 0) {
        console.log(`[Intelligence] Shield failure counter reset (was ${consecutiveShieldFailures}) — endpoint fetch succeeded.`);
      }
      consecutiveShieldFailures = 0;
      nextShieldRetryAtCycle = 0;
      if (result.errors.length > 0) {
        syncStatus = "partial";
      } else {
        syncStatus = "success";
      }
    } else if (result.errors.length > 0) {
      const shieldErrors = result.errors.filter(e => e.includes("shield") || e.includes("temporarily unreachable") || e.includes("blocked by") || e.includes("asleep") || e.includes("wake") || e.includes("HTML") || e.includes("redirect") || e.includes("polling paused"));
      if (shieldErrors.length === result.errors.length) {
        consecutiveShieldFailures++;
        const backoffCycles = Math.min(6, consecutiveShieldFailures <= 2 ? 1 : Math.pow(2, consecutiveShieldFailures - 3));
        nextShieldRetryAtCycle = pollCycleCount + backoffCycles;
        if (consecutiveShieldFailures <= 2) {
          const baseUrl = config.baseUrl.replace(/\/$/, "");
          console.log(`[Intelligence] REST poll to ${baseUrl} blocked by Replit shield (failure ${consecutiveShieldFailures}). Data can flow via REST push to /mcp/intelligence/push. Consider updating the orchestrator URL in WNOC Intelligence > Config if a non-shielded domain is available.`);
        }
      } else {
        consecutiveShieldFailures = 0;
        nextShieldRetryAtCycle = 0;
        syncStatus = "error";
      }
    } else {
      consecutiveShieldFailures = 0;
      nextShieldRetryAtCycle = 0;
      syncStatus = "success";
    }
    if (syncStatus) {
      await updateNetworkAlertConfigSync(syncStatus, result.ingested + result.updated);
    }
  } catch (err: any) {
    result.errors.push(`Sync failed: ${err.message}`);
    await updateNetworkAlertConfigSync("error", 0);
  } finally {
    isSyncing = false;
  }

  if (result.errors.length > 0 && consecutiveShieldFailures <= 1) {
    console.log(`[Intelligence] Sync errors: ${result.errors.slice(0, 3).join("; ")}`);
  }
  if (result.ingested > 0 || result.updated > 0 || consecutiveShieldFailures <= 1) {
    console.log(`[Intelligence] Sync complete: ${result.ingested} new, ${result.updated} updated, ${result.errors.length} errors`);
  }
  return result;
}

export interface ApiHealthMetrics {
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  avgDuration: number | null;
  maxDuration: number | null;
  minDuration: number | null;
}

export function computeHealthScoreFromAlerts(alerts: NetworkAlert[], apiHealth?: ApiHealthMetrics | null): {
  overall: number;
  trend: string;
  factors: { name: string; score: number; weight: number; trend: string; detail: string }[];
  historicalScores: { date: string; score: number }[];
  apiHealth?: { successRate: number; avgResponseTime: number | null; totalCalls: number; errorCalls: number };
} {
  const activeAlerts = alerts.filter(a => a.status === "active");
  const criticalCount = activeAlerts.filter(a => a.severity === "critical").length;
  const warningCount = activeAlerts.filter(a => a.severity === "warning").length;
  const infoCount = activeAlerts.filter(a => a.severity === "info").length;

  const latencyAlerts = activeAlerts.filter(a => a.type.includes("latency"));
  const packetAlerts = activeAlerts.filter(a => a.type.includes("packet"));
  const authAlerts = activeAlerts.filter(a => a.type.includes("auth") || a.type.includes("credential"));
  const capacityAlerts = activeAlerts.filter(a => a.type.includes("capacity") || a.type.includes("throughput"));
  const securityAlerts = activeAlerts.filter(a => a.type.includes("ddos") || a.type.includes("attack") || a.type.includes("threat"));

  const latencyScore = Math.max(0, 100 - latencyAlerts.length * 15 - criticalCount * 10);
  const packetScore = Math.max(0, 100 - packetAlerts.length * 10);
  const uptimeScore = Math.max(0, criticalCount === 0 ? 99 : 99 - criticalCount * 3);
  const capacityScore = Math.max(0, 100 - capacityAlerts.length * 18);
  const securityScore = Math.max(0, 100 - securityAlerts.length * 20 - criticalCount * 5);

  let apiScore: number;
  let apiTrend: string;
  let apiDetail: string;
  let apiHealthResult: { successRate: number; avgResponseTime: number | null; totalCalls: number; errorCalls: number } | undefined;

  if (apiHealth && apiHealth.totalCalls > 0) {
    const successRate = (apiHealth.successCalls / apiHealth.totalCalls) * 100;
    const avgMs = apiHealth.avgDuration ? Number(apiHealth.avgDuration) : null;
    apiHealthResult = {
      successRate: Math.round(successRate * 100) / 100,
      avgResponseTime: avgMs ? Math.round(avgMs) : null,
      totalCalls: apiHealth.totalCalls,
      errorCalls: apiHealth.errorCalls,
    };
    apiScore = Math.round(successRate);
    if (avgMs && avgMs > 2000) apiScore = Math.max(0, apiScore - 10);
    if (avgMs && avgMs > 5000) apiScore = Math.max(0, apiScore - 15);
    apiScore = Math.max(0, apiScore - authAlerts.length * 5);
    apiTrend = successRate >= 99 ? "up" : successRate >= 95 ? "stable" : "down";
    apiDetail = `${successRate.toFixed(1)}% success rate (${apiHealth.totalCalls} calls, ${apiHealth.errorCalls} errors${avgMs ? `, ${Math.round(avgMs)}ms avg` : ""})`;
  } else {
    apiScore = Math.max(0, 100 - authAlerts.length * 12);
    apiTrend = authAlerts.length > 0 ? "down" : "stable";
    apiDetail = apiHealth && apiHealth.totalCalls === 0 ? "No API calls recorded" : authAlerts.length > 0 ? "Auth failures impacting score" : "All systems normal";
  }

  const factors = [
    { name: "Latency Performance", score: latencyScore, weight: 0.25, trend: latencyAlerts.length > 0 ? "down" : "stable", detail: latencyAlerts.length > 0 ? `${latencyAlerts.length} regions above threshold` : "All within range" },
    { name: "Packet Delivery", score: packetScore, weight: 0.20, trend: packetAlerts.length > 0 ? "down" : "stable", detail: packetAlerts.length > 0 ? `${packetAlerts.length} issues detected` : "Within acceptable range" },
    { name: "Uptime SLA", score: uptimeScore, weight: 0.20, trend: criticalCount > 0 ? "down" : "up", detail: criticalCount > 0 ? `${criticalCount} critical incidents` : "Exceeding 99.9% target" },
    { name: "API Reliability", score: apiScore, weight: 0.15, trend: apiTrend, detail: apiDetail },
    { name: "Capacity Utilization", score: capacityScore, weight: 0.10, trend: capacityAlerts.length > 0 ? "down" : "stable", detail: capacityAlerts.length > 0 ? `${capacityAlerts.length} regions at risk` : "Within capacity" },
    { name: "Security Posture", score: securityScore, weight: 0.10, trend: securityAlerts.length > 0 ? "down" : "up", detail: securityAlerts.length > 0 ? "Active threat detected" : "No threats" },
  ];

  const overall = Math.round(factors.reduce((sum, f) => sum + f.score * f.weight, 0));
  const trend = criticalCount > 0 ? "declining" : warningCount > 2 ? "declining" : overall >= 85 ? "improving" : "stable";

  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const now = new Date();
  const historicalScores = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now.getTime() - (6 - i) * 24 * 3600000);
    const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const dayEnd = new Date(dayStart.getTime() + 24 * 3600000);
    const dayAlerts = alerts.filter(a => {
      const alertDate = a.createdAt ? new Date(a.createdAt) : null;
      return alertDate && alertDate >= dayStart && alertDate < dayEnd && a.status === "active";
    });
    const dayCritical = dayAlerts.filter(a => a.severity === "critical").length;
    const dayWarning = dayAlerts.filter(a => a.severity === "warning").length;
    const dayScore = Math.max(0, Math.min(100, 100 - dayCritical * 15 - dayWarning * 5 - dayAlerts.length * 2));
    return {
      date: i === 6 ? "Today" : dayNames[d.getDay()],
      score: dayAlerts.length > 0 ? dayScore : overall,
    };
  });

  return { overall, trend, factors, historicalScores, apiHealth: apiHealthResult };
}

export function computeThreatIntelligence(alerts: NetworkAlert[]) {
  const securityTypes = ["credential_stuffing", "ddos_attempt", "api_abuse", "attack", "threat", "intrusion", "brute_force"];
  const threats = alerts.filter(a =>
    a.status === "active" && securityTypes.some(t => a.type.toLowerCase().includes(t))
  );

  const criticalThreats = threats.filter(t => t.severity === "critical" || t.severity === "high");
  const threatLevel = criticalThreats.length > 0 ? "elevated" : threats.length > 0 ? "guarded" : "normal";

  const recentResolved = alerts.filter(a =>
    a.status === "resolved" && securityTypes.some(t => a.type.toLowerCase().includes(t)) &&
    a.resolvedAt && Date.now() - new Date(a.resolvedAt).getTime() < 24 * 3600000
  );

  return {
    threatLevel,
    activeThreats: threats.length,
    mitigatedLast24h: recentResolved.length,
    threats: threats.slice(0, 5).map(t => ({
      id: t.id,
      type: t.type,
      severity: t.severity,
      title: t.title,
      source: t.sourceChannel,
      target: t.region || "Unknown",
      startedAt: t.firstSeenAt?.toISOString() || new Date().toISOString(),
      requestsBlocked: t.recurrenceCount,
      status: t.status,
      action: t.recommendation || "Monitoring",
    })),
    recentMitigations: recentResolved.slice(0, 5).map(m => ({
      type: m.title,
      mitigatedAt: m.resolvedAt?.toISOString() || new Date().toISOString(),
      blocked: m.recurrenceCount,
    })),
  };
}

export function computeCapacityForecast(alerts: NetworkAlert[]) {
  const regionMap = new Map<string, { alerts: NetworkAlert[]; maxSeverity: string }>();

  for (const alert of alerts.filter(a => a.region && a.status === "active")) {
    const existing = regionMap.get(alert.region!) || { alerts: [], maxSeverity: "info" };
    existing.alerts.push(alert);
    if (alert.severity === "critical") existing.maxSeverity = "critical";
    else if (alert.severity === "warning" && existing.maxSeverity !== "critical") existing.maxSeverity = "warning";
    regionMap.set(alert.region!, existing);
  }

  const regionNames = Array.from(regionMap.keys());

  if (regionNames.length === 0) {
    return {
      regions: [],
      overallUtilization: null,
      projectedGrowthRate: 0,
    };
  }

  const capacityRegions = regionNames.map((name) => {
    const regionData = regionMap.get(name)!;
    const alertCount = regionData.alerts.length;
    const criticalInRegion = regionData.alerts.filter(a => a.severity === "critical").length;
    const warningInRegion = regionData.alerts.filter(a => a.severity === "warning").length;

    const capacityAlerts = regionData.alerts.filter(a =>
      a.type.includes("capacity") || a.type.includes("throughput")
    );
    let utilization: number | null = null;
    for (const ca of capacityAlerts) {
      const currentVal = ca.current ? parseFloat(ca.current) : 0;
      const baselineVal = ca.baseline ? parseFloat(ca.baseline) : 0;
      if (ca.unit === "%" && currentVal > 0) {
        utilization = Math.max(utilization ?? 0, currentVal);
      } else if (baselineVal > 0 && currentVal > 0) {
        utilization = Math.max(utilization ?? 0, Math.min(100, (currentVal / baselineVal) * 100));
      }
    }
    if (utilization !== null) {
      utilization = Math.min(98, utilization + (criticalInRegion * 3) + (warningInRegion * 1));
    }

    const projected = utilization !== null
      ? Math.min(100, utilization + alertCount * 3 + criticalInRegion * 5)
      : null;

    const util = utilization !== null ? Math.round(utilization) : null;
    const proj = projected !== null ? Math.round(projected) : null;

    return {
      name,
      currentUtilization: util,
      projectedPeak: proj,
      peakTime: util !== null ? "Peak hours" : "Unknown",
      daysUntilThreshold: util !== null
        ? (util > 85 ? Math.max(3, 15 - alertCount * 3) : util > 70 ? 30 - alertCount * 5 : 90)
        : null,
      recommendation: util !== null
        ? (util > 85
          ? "Provision additional capacity within 7 days"
          : util > 70
            ? "Schedule capacity review for next sprint"
            : "On track — no action needed")
        : "No capacity data available for this region",
      trend: regionData.maxSeverity === "critical" ? "critical" : regionData.maxSeverity === "warning" ? "warning" : "stable",
    };
  });

  const regionsWithData = capacityRegions.filter(r => r.currentUtilization !== null);
  const overallUtilization = regionsWithData.length > 0
    ? Math.round(regionsWithData.reduce((s, r) => s + (r.currentUtilization ?? 0), 0) / regionsWithData.length)
    : null;
  const totalAlerts = alerts.filter(a => a.status === "active").length;
  const growthRate = Math.round((totalAlerts > 0 ? totalAlerts * 0.3 : 0) * 10) / 10;

  return {
    regions: capacityRegions,
    overallUtilization,
    projectedGrowthRate: growthRate,
  };
}

export function computeRecommendations(alerts: NetworkAlert[]) {
  const active = alerts.filter(a => a.status === "active");
  const recommendations: any[] = [];
  let recId = 1;

  const criticals = active.filter(a => a.severity === "critical");
  for (const alert of criticals.slice(0, 3)) {
    recommendations.push({
      id: `rec-${String(recId++).padStart(3, "0")}`,
      priority: "critical",
      category: alert.type.includes("capacity") || alert.type.includes("throughput") ? "capacity" : alert.type.includes("auth") || alert.type.includes("ddos") ? "security" : "performance",
      title: `Address: ${alert.title}`,
      description: alert.description || alert.recommendation || "Immediate action required",
      impact: `Affects ${alert.region || "multiple regions"}`,
      effort: "medium",
      estimatedTime: "2-4 hours",
      status: "pending",
    });
  }

  const chronic = active.filter(a => a.noveltyScore === "chronic");
  if (chronic.length > 0) {
    recommendations.push({
      id: `rec-${String(recId++).padStart(3, "0")}`,
      priority: "high",
      category: "monitoring",
      title: `Investigate ${chronic.length} chronic recurring alerts`,
      description: `${chronic.length} alerts have been recurring for over 2 weeks. Consider root cause analysis and permanent fixes.`,
      impact: "Reduce alert fatigue and improve MTTR",
      effort: "high",
      estimatedTime: "1-2 days",
      status: "pending",
    });
  }

  const warnings = active.filter(a => a.severity === "warning" && a.noveltyScore !== "chronic");
  if (warnings.length > 0) {
    recommendations.push({
      id: `rec-${String(recId++).padStart(3, "0")}`,
      priority: "medium",
      category: "performance",
      title: `Review ${warnings.length} active warnings`,
      description: `${warnings.length} warning-level anomalies detected across ${new Set(warnings.map(w => w.region).filter(Boolean)).size} regions.`,
      impact: "Prevent escalation to critical",
      effort: "low",
      estimatedTime: "1-2 hours",
      status: "pending",
    });
  }

  if (recommendations.length === 0) {
    recommendations.push({
      id: "rec-001",
      priority: "low",
      category: "monitoring",
      title: "All Systems Nominal",
      description: "No active anomalies detected. Continue monitoring.",
      impact: "Maintain current service levels",
      effort: "low",
      estimatedTime: "N/A",
      status: "complete",
    });
  }

  return recommendations;
}

function computeAvgTimeToDetect(alerts: NetworkAlert[]): string {
  const withDetection = alerts.filter(a => a.firstSeenAt && a.createdAt);
  if (withDetection.length === 0) return "N/A";
  const totalMs = withDetection.reduce((sum, a) => {
    const first = new Date(a.firstSeenAt!).getTime();
    const created = new Date(a.createdAt!).getTime();
    return sum + Math.abs(created - first);
  }, 0);
  const avgMs = totalMs / withDetection.length;
  const avgMin = Math.round(avgMs / 60000);
  if (avgMin < 1) return "< 1 min";
  if (avgMin < 60) return `${avgMin} min`;
  return `${Math.round(avgMin / 60 * 10) / 10} hr`;
}

function computeAvgTimeToResolve(alerts: NetworkAlert[]): string {
  const resolved = alerts.filter(a => a.status === "resolved" && a.resolvedAt && a.firstSeenAt);
  if (resolved.length === 0) return "N/A";
  const totalMs = resolved.reduce((sum, a) => {
    const first = new Date(a.firstSeenAt!).getTime();
    const resolvedAt = new Date(a.resolvedAt!).getTime();
    return sum + Math.max(0, resolvedAt - first);
  }, 0);
  const avgMs = totalMs / resolved.length;
  const avgMin = Math.round(avgMs / 60000);
  if (avgMin < 1) return "< 1 min";
  if (avgMin < 60) return `${avgMin} min`;
  return `${Math.round(avgMin / 60 * 10) / 10} hr`;
}

export function computeIntelligenceSummary(alerts: NetworkAlert[], healthScore: number) {
  const active = alerts.filter(a => a.status === "active");
  const criticals = active.filter(a => a.severity === "critical");
  const newAlerts = active.filter(a => a.noveltyScore === "new");
  const chronicAlerts = active.filter(a => a.noveltyScore === "chronic");
  const regions = new Set(active.map(a => a.region).filter(Boolean));

  let summary: string;
  if (active.length === 0) {
    summary = "Network health is optimal. No active anomalies detected. All regions operating within normal parameters.";
  } else if (criticals.length > 0) {
    summary = `Network health requires attention with ${criticals.length} critical and ${active.length - criticals.length} non-critical anomalies across ${regions.size} regions. ` +
      (newAlerts.length > 0 ? `${newAlerts.length} new alerts detected. ` : "") +
      (chronicAlerts.length > 0 ? `${chronicAlerts.length} chronic recurring issues may need root cause investigation. ` : "") +
      `Priority: ${criticals[0].title}.`;
  } else {
    summary = `${active.length} active anomalies detected across ${regions.size} regions, all non-critical. ` +
      (chronicAlerts.length > 0 ? `${chronicAlerts.length} are recurring patterns that may warrant investigation. ` : "") +
      "No immediate action required but monitoring recommended.";
  }

  const topPriority = criticals.length > 0 ? {
    title: criticals[0].title,
    description: criticals[0].description || "",
    actionRequired: criticals[0].recommendation || "Investigate immediately",
  } : null;

  return {
    generatedAt: new Date().toISOString(),
    summary,
    keyMetrics: {
      activeAnomalies: active.length,
      criticalAnomalies: criticals.length,
      healthScore,
      healthTrend: healthScore >= 85 ? "improving" : healthScore >= 70 ? "stable" : "declining",
      regionsAtRisk: [...regions].length,
      avgTimeToDetect: computeAvgTimeToDetect(alerts),
      avgTimeToResolve: computeAvgTimeToResolve(alerts),
      predictedIncidents24h: Math.max(0, Math.ceil(criticals.length * 0.5 + active.length * 0.1)),
    },
    topPriority,
  };
}

export async function computePatternAnalysis(alerts: NetworkAlert[]) {
  const active = alerts.filter(a => a.status === "active");

  const fingerprintGroups = new Map<string, NetworkAlert[]>();
  for (const alert of active) {
    const group = fingerprintGroups.get(alert.fingerprint) || [];
    group.push(alert);
    fingerprintGroups.set(alert.fingerprint, group);
  }

  const clusters: { clusterId: string; alerts: { id: string; title: string; severity: string }[]; commonType: string; commonRegion: string | null; commonChannel: string | null; timeWindowMinutes: number | null }[] = [];

  const TIME_WINDOW_MS = 60 * 60 * 1000;

  const correlationGroups = new Map<string, NetworkAlert[]>();
  for (const alert of active) {
    const key = `${alert.type}|${alert.region || "global"}|${alert.sourceChannel}`;
    const group = correlationGroups.get(key) || [];
    group.push(alert);
    correlationGroups.set(key, group);
  }

  let clusterIdx = 1;
  for (const [key, groupAlerts] of correlationGroups) {
    if (groupAlerts.length < 2) continue;
    const sorted = groupAlerts.sort((a, b) => {
      const ta = a.lastSeenAt?.getTime() || a.createdAt?.getTime() || 0;
      const tb = b.lastSeenAt?.getTime() || b.createdAt?.getTime() || 0;
      return ta - tb;
    });
    const timeCorrelated: NetworkAlert[][] = [];
    let currentBucket: NetworkAlert[] = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const prevTime = sorted[i - 1].lastSeenAt?.getTime() || sorted[i - 1].createdAt?.getTime() || 0;
      const currTime = sorted[i].lastSeenAt?.getTime() || sorted[i].createdAt?.getTime() || 0;
      if (currTime - prevTime <= TIME_WINDOW_MS) {
        currentBucket.push(sorted[i]);
      } else {
        if (currentBucket.length >= 2) timeCorrelated.push(currentBucket);
        currentBucket = [sorted[i]];
      }
    }
    if (currentBucket.length >= 2) timeCorrelated.push(currentBucket);

    for (const bucket of timeCorrelated) {
      const firstTime = bucket[0].lastSeenAt?.getTime() || bucket[0].createdAt?.getTime() || 0;
      const lastTime = bucket[bucket.length - 1].lastSeenAt?.getTime() || bucket[bucket.length - 1].createdAt?.getTime() || 0;
      const windowMinutes = Math.round((lastTime - firstTime) / 60000);
      clusters.push({
        clusterId: `cluster-${clusterIdx++}`,
        alerts: bucket.map(a => ({ id: a.id, title: a.title, severity: a.severity })),
        commonType: bucket[0].type,
        commonRegion: bucket[0].region || null,
        commonChannel: bucket[0].sourceChannel,
        timeWindowMinutes: windowMinutes,
      });
    }
  }

  if (clusters.length === 0) {
    const regionGroups = new Map<string, NetworkAlert[]>();
    for (const alert of active) {
      if (alert.region) {
        const group = regionGroups.get(alert.region) || [];
        group.push(alert);
        regionGroups.set(alert.region, group);
      }
    }
    for (const [region, regionAlerts] of regionGroups) {
      if (regionAlerts.length >= 2) {
        clusters.push({
          clusterId: `cluster-${clusterIdx++}`,
          alerts: regionAlerts.map(a => ({ id: a.id, title: a.title, severity: a.severity })),
          commonType: regionAlerts[0].type,
          commonRegion: region,
          commonChannel: null,
          timeWindowMinutes: null,
        });
      }
    }
  }

  const noveltyBreakdown = {
    new: active.filter(a => a.noveltyScore === "new").length,
    changed: active.filter(a => a.noveltyScore === "changed").length,
    recurring: active.filter(a => a.noveltyScore === "recurring").length,
    chronic: active.filter(a => a.noveltyScore === "chronic").length,
  };

  const recurrence7d = await getNetworkAlertRecurrenceBatch7Days();

  return {
    totalActive: active.length,
    clusters,
    noveltyBreakdown,
    topRecurring: active
      .filter(a => a.recurrenceCount > 1)
      .sort((a, b) => b.recurrenceCount - a.recurrenceCount)
      .slice(0, 5)
      .map(a => ({
        id: a.id,
        title: a.title,
        fingerprint: a.fingerprint,
        recurrenceCount: a.recurrenceCount,
        recurrenceIn7d: recurrence7d.get(a.fingerprint) || 0,
        noveltyScore: a.noveltyScore,
        firstSeenAt: a.firstSeenAt?.toISOString(),
        lastSeenAt: a.lastSeenAt?.toISOString(),
      })),
  };
}

export async function gatherWnocIntelligenceContext(): Promise<string> {
  try {
    const alerts = await getNetworkAlerts({ limit: 50, excludeDemo: true });
    if (alerts.length === 0) {
      return "\n--- WNOC Intelligence Context ---\nNo network alerts currently tracked. System monitoring is active but no anomalies detected.\n--- End WNOC Context ---";
    }

    const active = alerts.filter(a => a.status === "active");
    const resolved = alerts.filter(a => a.status === "resolved");
    const criticals = active.filter(a => a.severity === "critical");
    const warnings = active.filter(a => a.severity === "warning");
    const newAlerts = active.filter(a => a.noveltyScore === "new");
    const chronicAlerts = active.filter(a => a.noveltyScore === "chronic");
    const recurringAlerts = active.filter(a => a.noveltyScore === "recurring");

    let apiHealthData = null;
    try {
      const { getApiHealthMetrics } = await import("./storage");
      apiHealthData = await getApiHealthMetrics(24);
    } catch {}

    const healthData = computeHealthScoreFromAlerts(alerts, apiHealthData);
    const threatData = computeThreatIntelligence(alerts);
    const capacityData = computeCapacityForecast(alerts);

    let trendSummary = "";
    try {
      const trends = await getNetworkAlertTrends(7);
      if (trends.length > 0) {
        const byDate = new Map<string, number>();
        for (const t of trends) byDate.set(t.date, (byDate.get(t.date) || 0) + t.count);
        const dates = Array.from(byDate.entries()).sort(([a], [b]) => a.localeCompare(b));
        trendSummary = `\n7-Day Trend: ${dates.map(([d, c]) => `${d}: ${c} alerts`).join(", ")}`;
      }
    } catch {}

    let fatigueSummary = "";
    try {
      const fatigue = await getNetworkAlertFatigueScores();
      if (fatigue.length > 0) {
        const highFatigue = fatigue.filter(f => f.fatigueScore > 50);
        if (highFatigue.length > 0) {
          fatigueSummary = `\nHigh Alert Fatigue Channels: ${highFatigue.map(f => `${f.channel} (score: ${f.fatigueScore}%, ${f.total} alerts)`).join(", ")}`;
        }
      }
    } catch {}

    const regions = new Set(active.map(a => a.region).filter(Boolean));
    const channels = new Set(active.map(a => a.sourceChannel).filter(Boolean));

    const situationReports = active.filter(a => a.type === "situation_report");

    let context = `\n--- WNOC Intelligence Context (Real-Time) ---`;
    context += `\nTimestamp: ${new Date().toISOString()}`;
    context += `\n\nNETWORK HEALTH:`;
    context += `\n- Overall Health Score: ${healthData.overall}/100 (${healthData.trend})`;
    context += `\n- Health Factors: ${healthData.factors.map(f => `${f.name}: ${f.score}/100`).join(", ")}`;

    if (healthData.apiHealth) {
      context += `\n\nAPI HEALTH (24h):`;
      context += `\n- Success Rate: ${healthData.apiHealth.successRate}% (${healthData.apiHealth.totalCalls} calls, ${healthData.apiHealth.errorCalls} errors)`;
      if (healthData.apiHealth.avgResponseTime) {
        context += `\n- Avg Response Time: ${healthData.apiHealth.avgResponseTime}ms`;
      }
    }

    context += `\n\nACTIVE ALERTS SUMMARY:`;
    context += `\n- Total Active: ${active.length} | Critical: ${criticals.length} | Warning: ${warnings.length}`;
    context += `\n- New: ${newAlerts.length} | Recurring: ${recurringAlerts.length} | Chronic: ${chronicAlerts.length}`;
    context += `\n- Recently Resolved: ${resolved.length}`;
    context += `\n- Affected Regions: ${regions.size > 0 ? [...regions].join(", ") : "None"}`;
    context += `\n- Source Channels: ${channels.size > 0 ? [...channels].join(", ") : "None"}`;

    if (criticals.length > 0) {
      context += `\n\nCRITICAL ALERTS (Highest Priority):`;
      for (const alert of criticals.slice(0, 5)) {
        context += `\n- [CRITICAL] ${alert.title} | Region: ${alert.region || "N/A"} | Channel: ${alert.sourceChannel}`;
        if (alert.metric) context += ` | System: ${alert.metric}`;
        const rawP = alert.rawPayload as any;
        if (rawP?.customer_impact) context += ` | Customer Impact: ${Number(rawP.customer_impact).toLocaleString()}`;
        if (rawP?.vendor) context += ` | Vendor: ${rawP.vendor}`;
        if (alert.description) context += ` | Details: ${alert.description}`;
        if (alert.recommendation) context += ` | Action: ${alert.recommendation}`;
        context += ` | Seen ${alert.recurrenceCount}x (${alert.noveltyScore})`;
      }
    }

    if (warnings.length > 0) {
      context += `\n\nWARNING ALERTS:`;
      for (const alert of warnings.slice(0, 5)) {
        context += `\n- [WARNING] ${alert.title} | Region: ${alert.region || "N/A"} | ${alert.noveltyScore}`;
        if (alert.metric) context += ` | System: ${alert.metric}`;
        const rawP = alert.rawPayload as any;
        if (rawP?.customer_impact) context += ` | Customer Impact: ${Number(rawP.customer_impact).toLocaleString()}`;
        if (alert.description) context += ` | ${alert.description}`;
      }
    }

    context += `\n\nTHREAT INTELLIGENCE:`;
    context += `\n- Threat Level: ${threatData.threatLevel}`;
    context += `\n- Active Threats: ${threatData.activeThreats}`;
    if (threatData.threats.length > 0) {
      for (const t of threatData.threats.slice(0, 3)) {
        context += `\n  - ${t.title} targeting ${t.target} (${t.status})`;
      }
    }

    context += `\n\nCAPACITY STATUS:`;
    context += `\n- Overall Utilization: ${capacityData.overallUtilization}%`;
    const highUtilRegions = capacityData.regions.filter((r: any) => r.currentUtilization > 80);
    if (highUtilRegions.length > 0) {
      context += `\n- High Utilization Regions: ${highUtilRegions.map((r: any) => `${r.name} (${r.currentUtilization}%)`).join(", ")}`;
    }

    if (situationReports.length > 0) {
      context += `\n\nSITUATION REPORTS (from Orchestrator):`;
      for (const rpt of situationReports.slice(0, 3)) {
        context += `\n- ${rpt.title}`;
        if (rpt.description) context += ` | Summary: ${rpt.description}`;
        if (rpt.rootCause) context += ` | Root Cause: ${rpt.rootCause}`;
        if (rpt.recommendation) context += ` | Recommendations: ${rpt.recommendation}`;
      }
    }

    if (trendSummary) context += trendSummary;
    if (fatigueSummary) context += fatigueSummary;

    if (chronicAlerts.length > 0) {
      context += `\n\nCHRONIC ISSUES (Long-standing):`;
      for (const alert of chronicAlerts.slice(0, 3)) {
        context += `\n- ${alert.title} (recurring ${alert.recurrenceCount}x since ${alert.firstSeenAt?.toISOString()?.split("T")[0] || "unknown"})`;
      }
    }

    context += `\n--- End WNOC Context ---`;
    return context;
  } catch (err: any) {
    console.error("[Intelligence] Failed to gather WNOC context:", err.message);
    return "\n--- WNOC Intelligence Context ---\nUnable to retrieve current network intelligence data.\n--- End WNOC Context ---";
  }
}

let pollingInterval: ReturnType<typeof setInterval> | null = null;

export async function startPollingService() {
  let config;
  try {
    config = await getNetworkAlertConfig();
  } catch (err: any) {
    console.log("[Intelligence] Polling not started: config query failed:", err.message);
    return;
  }
  if (!config || !config.isEnabled) {
    console.log("[Intelligence] Polling not started: no active configuration");
    return;
  }

  stopPollingService();

  const intervalMs = (config.pollingIntervalSeconds || 300) * 1000;
  console.log(`[Intelligence] Starting polling service (interval: ${intervalMs / 1000}s)`);

  setTimeout(async () => {
    try {
      console.log("[Intelligence] Running initial ingest on poll start");
      await ingestAlertsFromOrchestrator();
    } catch (err: any) {
      console.error("[Intelligence] Initial ingest error:", err.message);
    }
  }, 5000);

  pollingInterval = setInterval(async () => {
    try {
      await ingestAlertsFromOrchestrator();
    } catch (err: any) {
      console.error("[Intelligence] Polling error:", err.message);
    }
  }, intervalMs);
}

export function stopPollingService() {
  if (pollingInterval) {
    clearInterval(pollingInterval);
    pollingInterval = null;
    console.log("[Intelligence] Polling service stopped");
  }
}

const notifiedAlertFingerprints = new Set<string>();
let alertNotificationInterval: ReturnType<typeof setInterval> | null = null;
let alertNotificationTimeout: ReturnType<typeof setTimeout> | null = null;
let alertEvaluationInFlight = false;

function computeAlertImportanceScore(alert: NetworkAlert): number {
  let score = 0;

  if (alert.severity === "critical") score += 40;
  else if (alert.severity === "warning") score += 20;
  else score += 5;

  if (alert.recurrenceCount >= 10) score += 25;
  else if (alert.recurrenceCount >= 5) score += 15;
  else if (alert.recurrenceCount >= 2) score += 8;

  if (alert.noveltyScore === "new") score += 15;
  else if (alert.noveltyScore === "chronic") score += 10;
  else if (alert.noveltyScore === "recurring") score += 5;

  const type = (alert.type || "").toLowerCase();
  if (type.includes("outage") || type.includes("down")) score += 20;
  if (type.includes("ddos") || type.includes("security") || type.includes("auth")) score += 15;
  if (type.includes("capacity") || type.includes("throughput")) score += 10;
  if (type.includes("latency")) score += 8;

  const rawPayload = alert.rawPayload as any;
  if (rawPayload?.customer_impact) {
    const impact = Number(rawPayload.customer_impact);
    if (impact >= 50000) score += 25;
    else if (impact >= 10000) score += 15;
    else if (impact >= 1000) score += 10;
    else if (impact > 0) score += 5;
  }

  return Math.min(score, 100);
}

async function hasRecentAlertNotification(fingerprint: string): Promise<boolean> {
  try {
    const { sessionPool } = await import("@shared/db");
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const result = await sessionPool.query(
      `SELECT COUNT(*)::int as cnt FROM notifications WHERE category = 'network_alert' AND metadata->>'fingerprint' = $1 AND created_at >= $2`,
      [fingerprint, todayStart.toISOString()]
    );
    return (result.rows[0]?.cnt || 0) > 0;
  } catch {
    return false;
  }
}

export async function evaluateAndNotifyAlerts(): Promise<{ notified: number; skipped: number }> {
  if (alertEvaluationInFlight) return { notified: 0, skipped: 0 };
  alertEvaluationInFlight = true;
  let notified = 0;
  let skipped = 0;

  try {
    const alerts = await getNetworkAlerts({ limit: 50, excludeDemo: true });
    const active = alerts.filter(a => a.status === "active");

    const importantAlerts = active
      .map(a => ({ alert: a, score: computeAlertImportanceScore(a) }))
      .filter(({ score }) => score >= 40)
      .sort((a, b) => b.score - a.score);

    if (importantAlerts.length === 0) return { notified: 0, skipped: 0 };

    const adminUsers = await getOperationalRecipients();
    if (adminUsers.length === 0) {
      console.log("[AlertNotify] No admin users found for notifications");
      return { notified: 0, skipped: active.length };
    }

    for (const { alert, score } of importantAlerts.slice(0, 5)) {
      const notifKey = `${alert.fingerprint}-${new Date().toISOString().split("T")[0]}`;
      if (notifiedAlertFingerprints.has(notifKey)) {
        skipped++;
        continue;
      }

      const alreadyNotified = await hasRecentAlertNotification(alert.fingerprint);
      if (alreadyNotified) {
        notifiedAlertFingerprints.add(notifKey);
        skipped++;
        continue;
      }

      const severityIcon = alert.severity === "critical" ? "AlertTriangle" : "Radio";
      const severityLabel = alert.severity === "critical" ? "CRITICAL" : "WARNING";

      for (const admin of adminUsers) {
        try {
          await storage.createNotification({
            userId: admin.id,
            category: "network_alert",
            title: `[${severityLabel}] ${alert.title}`,
            message: `${alert.description || alert.recommendation || "Network anomaly detected"}. Region: ${alert.region || "N/A"}. Source: ${alert.sourceChannel}. Seen ${alert.recurrenceCount}x. Importance: ${score}/100.`,
            icon: severityIcon,
            metadata: {
              alertId: alert.id,
              fingerprint: alert.fingerprint,
              severity: alert.severity,
              region: alert.region,
              type: alert.type,
              importanceScore: score,
              recurrenceCount: alert.recurrenceCount,
              redirectUrl: "/wnoc?tab=intelligence",
            },
            isRead: false,
          });
          notified++;
        } catch (err: any) {
          console.error(`[AlertNotify] Failed to create notification for user ${admin.id}:`, err.message);
        }
      }

      notifiedAlertFingerprints.add(notifKey);
    }

    if (notifiedAlertFingerprints.size > 500) {
      const entries = Array.from(notifiedAlertFingerprints);
      entries.slice(0, entries.length - 200).forEach(k => notifiedAlertFingerprints.delete(k));
    }
  } catch (err: any) {
    console.error("[AlertNotify] Evaluation error:", err.message);
  } finally {
    alertEvaluationInFlight = false;
  }

  return { notified, skipped };
}

export function startAlertNotificationService() {
  if (alertNotificationInterval) return;
  console.log("[AlertNotify] Starting alert notification service (interval: 5min)");

  alertNotificationTimeout = setTimeout(async () => {
    alertNotificationTimeout = null;
    try {
      const result = await evaluateAndNotifyAlerts();
      if (result.notified > 0) {
        console.log(`[AlertNotify] Initial run: ${result.notified} notifications sent`);
      }
    } catch (err: any) {
      console.error("[AlertNotify] Initial run error:", err.message);
    }
  }, 15000);

  alertNotificationInterval = setInterval(async () => {
    try {
      await evaluateAndNotifyAlerts();
    } catch (err: any) {
      console.error("[AlertNotify] Interval error:", err.message);
    }
  }, 5 * 60 * 1000);
}

export function stopAlertNotificationService() {
  if (alertNotificationTimeout) {
    clearTimeout(alertNotificationTimeout);
    alertNotificationTimeout = null;
  }
  if (alertNotificationInterval) {
    clearInterval(alertNotificationInterval);
    alertNotificationInterval = null;
  }
  console.log("[AlertNotify] Alert notification service stopped");
}

export async function seedIntelligenceData(): Promise<number> {
  try {
    console.log("[Intelligence Seed] Manually seeding demo network intelligence data...");

    const now = new Date();
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600000);
    const minsAgo = (m: number) => new Date(now.getTime() - m * 60000);

    const seedAlerts: Array<{
      sourceChannel: string; severity: string; type: string; title: string;
      description: string; region: string; metric?: string; baseline?: number;
      current?: number; unit?: string; rootCause?: string; recommendation?: string;
      status: string; confidence?: number; recurrenceCount: number;
      firstSeenAt: Date; lastSeenAt: Date; noveltyScore: string; externalId: string;
    }> = [
      {
        sourceChannel: "demo-orchestrator-alerts", severity: "critical", type: "latency_spike",
        title: "[DEMO] High Latency Detected - US-East Region",
        description: "Average latency exceeded 120ms threshold in US-East-1 cluster. Affecting voice and data services across 3 cell towers.",
        region: "US-East-1", metric: "avg_latency_ms", baseline: 45, current: 138, unit: "ms",
        rootCause: "BGP route oscillation causing suboptimal path selection",
        recommendation: "Implement BGP dampening and failover to secondary path",
        status: "active", confidence: 90, recurrenceCount: 4,
        firstSeenAt: hoursAgo(6), lastSeenAt: minsAgo(12), noveltyScore: "recurring",
        externalId: "orch-lat-001",
      },
      {
        sourceChannel: "demo-carrier-status", severity: "warning", type: "packet_loss",
        title: "[DEMO] Elevated Packet Loss - T-Mobile Interconnect",
        description: "Packet loss rate increased to 2.3% on T-Mobile peering point. Threshold is 1.5%. Impact on VoLTE quality observed.",
        region: "US-West-2", metric: "packet_loss_pct", baseline: 0.5, current: 2.3, unit: "%",
        rootCause: "Congestion on peering link during peak hours",
        recommendation: "Request capacity upgrade on peering interconnect",
        status: "active", confidence: 72, recurrenceCount: 7,
        firstSeenAt: hoursAgo(48), lastSeenAt: minsAgo(35), noveltyScore: "recurring",
        externalId: "carrier-pl-002",
      },
      {
        sourceChannel: "demo-orchestrator-incidents", severity: "critical", type: "outage",
        title: "[DEMO] Cell Tower Outage - Downtown Chicago Cluster",
        description: "Three cell towers in downtown Chicago reporting complete service disruption. Affecting approximately 12,000 subscribers.",
        region: "US-Central-1", metric: "tower_availability", baseline: 99.9, current: 0, unit: "%",
        rootCause: "Fiber cut on primary backhaul link",
        recommendation: "Dispatch field crew for emergency fiber repair. Activate mobile cell unit for coverage.",
        status: "active", confidence: 95, recurrenceCount: 1,
        firstSeenAt: minsAgo(45), lastSeenAt: minsAgo(5), noveltyScore: "new",
        externalId: "inc-outage-003",
      },
      {
        sourceChannel: "demo-orchestrator-alerts", severity: "warning", type: "capacity_threshold",
        title: "[DEMO] Capacity Warning - San Francisco Bay Area",
        description: "Network capacity utilization at 87% in SF Bay Area. Projected to exceed 95% within 2 weeks at current growth rate.",
        region: "US-West-1", metric: "capacity_utilization", baseline: 75, current: 87, unit: "%",
        rootCause: "Organic subscriber growth exceeding forecasted rate",
        recommendation: "Accelerate planned capacity expansion. Consider temporary spectrum refarming.",
        status: "active", confidence: 88, recurrenceCount: 12,
        firstSeenAt: hoursAgo(168), lastSeenAt: hoursAgo(2), noveltyScore: "chronic",
        externalId: "orch-cap-004",
      },
      {
        sourceChannel: "demo-orchestrator-alerts", severity: "info", type: "throughput_optimization",
        title: "[DEMO] Throughput Below Target - EU-West Region",
        description: "Average throughput 18% below target during evening peak hours. MIMO optimization opportunity identified.",
        region: "EU-West-1", metric: "avg_throughput_mbps", baseline: 150, current: 123, unit: "Mbps",
        recommendation: "Enable 4x4 MIMO on affected sectors during peak hours",
        status: "active", confidence: 68, recurrenceCount: 3,
        firstSeenAt: hoursAgo(72), lastSeenAt: hoursAgo(4), noveltyScore: "changed",
        externalId: "orch-tp-005",
      },
      {
        sourceChannel: "demo-carrier-status", severity: "warning", type: "authentication_failure",
        title: "[DEMO] Elevated Auth Failures - Verizon Roaming",
        description: "Authentication failure rate at 4.2% for Verizon roaming subscribers. Normal baseline is under 1%.",
        region: "US-East-2", metric: "auth_failure_rate", baseline: 0.8, current: 4.2, unit: "%",
        rootCause: "HLR synchronization delay after planned maintenance window",
        recommendation: "Force HLR resync for affected subscriber profiles",
        status: "active", confidence: 85, recurrenceCount: 2,
        firstSeenAt: hoursAgo(3), lastSeenAt: minsAgo(20), noveltyScore: "changed",
        externalId: "carrier-auth-006",
      },
      {
        sourceChannel: "demo-orchestrator-alerts", severity: "info", type: "latency",
        title: "[DEMO] Latency Improvement - APAC Region",
        description: "Average latency decreased from 85ms to 42ms after CDN edge deployment in Singapore.",
        region: "APAC-1", metric: "avg_latency_ms", baseline: 85, current: 42, unit: "ms",
        status: "resolved", confidence: 92, recurrenceCount: 1,
        firstSeenAt: hoursAgo(24), lastSeenAt: hoursAgo(12), noveltyScore: "new",
        externalId: "orch-lat-007",
      },
      {
        sourceChannel: "demo-orchestrator-incidents", severity: "warning", type: "ddos_mitigation",
        title: "[DEMO] DDoS Attack Mitigated - DNS Infrastructure",
        description: "Volumetric DDoS attack (45 Gbps) targeted DNS resolvers. Auto-mitigation activated, no service impact.",
        region: "Global", metric: "attack_volume_gbps", baseline: 0, current: 45, unit: "Gbps",
        rootCause: "Botnet targeting public DNS infrastructure",
        recommendation: "Review scrubbing center capacity. Update threat intelligence feeds.",
        status: "resolved", confidence: 94, recurrenceCount: 1,
        firstSeenAt: hoursAgo(18), lastSeenAt: hoursAgo(16), noveltyScore: "new",
        externalId: "inc-ddos-008",
      },
      {
        sourceChannel: "demo-carrier-status", severity: "critical", type: "carrier_outage",
        title: "[DEMO] AT&T Regional Outage - Southeast US",
        description: "AT&T reporting service degradation in Southeast US. Affecting mutual roaming and interconnect traffic.",
        region: "US-Southeast", metric: "interconnect_availability", baseline: 99.99, current: 94.5, unit: "%",
        rootCause: "AT&T internal network event - details pending",
        recommendation: "Route affected traffic through alternative peering points. Monitor AT&T status updates.",
        status: "active", confidence: 65, recurrenceCount: 3,
        firstSeenAt: hoursAgo(2), lastSeenAt: minsAgo(8), noveltyScore: "changed",
        externalId: "carrier-out-009",
      },
      {
        sourceChannel: "demo-orchestrator-alerts", severity: "warning", type: "jitter",
        title: "[DEMO] High Jitter on Voice Services - US-Central",
        description: "Jitter averaging 35ms on VoLTE bearer paths. QoS threshold is 20ms. Affecting call quality scores.",
        region: "US-Central-2", metric: "jitter_ms", baseline: 8, current: 35, unit: "ms",
        rootCause: "Buffer congestion on aggregation switches",
        recommendation: "Adjust QoS marking and increase priority queue allocation for voice traffic",
        status: "active", confidence: 87, recurrenceCount: 5,
        firstSeenAt: hoursAgo(12), lastSeenAt: minsAgo(25), noveltyScore: "recurring",
        externalId: "orch-jit-010",
      },
      {
        sourceChannel: "demo-orchestrator-reports", severity: "info", type: "spectrum_analysis",
        title: "[DEMO] 5G mmWave Performance Report - NYC Metro",
        description: "Weekly spectrum analysis shows 5G mmWave coverage gaps in 3 NYC subway stations. Indoor DAS recommended.",
        region: "US-Northeast", metric: "coverage_gap_count", baseline: 0, current: 3, unit: "gaps",
        recommendation: "Deploy indoor DAS units in identified subway stations",
        status: "active", confidence: 83, recurrenceCount: 4,
        firstSeenAt: hoursAgo(168), lastSeenAt: hoursAgo(1), noveltyScore: "recurring",
        externalId: "rpt-spec-011",
      },
      {
        sourceChannel: "demo-orchestrator-alerts", severity: "warning", type: "handover_failure",
        title: "[DEMO] Handover Failure Rate Elevated - Highway I-95 Corridor",
        description: "Inter-cell handover failure rate at 8.5% along I-95 corridor. Target is under 3%.",
        region: "US-East-1", metric: "handover_failure_pct", baseline: 2.1, current: 8.5, unit: "%",
        rootCause: "Antenna tilt misconfiguration after recent maintenance",
        recommendation: "Schedule antenna optimization sweep for affected sector chain",
        status: "active", confidence: 70, recurrenceCount: 2,
        firstSeenAt: hoursAgo(8), lastSeenAt: minsAgo(45), noveltyScore: "changed",
        externalId: "orch-ho-012",
      },
    ];

    let ingested = 0;
    for (const alert of seedAlerts) {
      try {
        const fingerprint = computeFingerprint({
          type: alert.type,
          sourceChannel: alert.sourceChannel,
          region: alert.region,
          metric: alert.metric,
          externalId: alert.externalId,
        });

        const created = await createNetworkAlert({
          sourceChannel: alert.sourceChannel,
          severity: alert.severity,
          type: alert.type,
          title: alert.title,
          description: alert.description,
          region: alert.region,
          metric: alert.metric || null,
          baseline: alert.baseline?.toString() || null,
          current: alert.current?.toString() || null,
          unit: alert.unit || null,
          rootCause: alert.rootCause || null,
          recommendation: alert.recommendation || null,
          status: alert.status,
          confidence: alert.confidence || null,
          fingerprint,
          recurrenceCount: alert.recurrenceCount,
          firstSeenAt: alert.firstSeenAt,
          lastSeenAt: alert.lastSeenAt,
          noveltyScore: alert.noveltyScore as any,
          rawPayload: alert,
          externalId: alert.externalId,
          isDemo: true,
        } as InsertNetworkAlert);

        if (created) {
          const occurrenceCount = Math.min(alert.recurrenceCount, 3);
          for (let i = 0; i < occurrenceCount; i++) {
            const detectedAt = new Date(alert.firstSeenAt.getTime() +
              (alert.lastSeenAt.getTime() - alert.firstSeenAt.getTime()) * (i / Math.max(occurrenceCount - 1, 1)));
            await createNetworkAlertOccurrence({
              alertId: created.id,
              fingerprint,
              severity: alert.severity,
              sourceChannel: alert.sourceChannel,
              type: alert.type,
              region: alert.region,
              detectedAt,
              rawPayload: { ...alert, occurrence: i + 1 },
            });
          }
          ingested++;
        }
      } catch (err: any) {
        console.warn(`[Intelligence Seed] Failed to seed alert "${alert.title}": ${err.message}`);
      }
    }

    await updateNetworkAlertConfigSync("success", ingested);
    console.log(`[Intelligence Seed] Seeded ${ingested} demo network intelligence alerts with occurrences.`);
    return ingested;
  } catch (err: any) {
    console.error("[Intelligence Seed] Failed to seed intelligence data:", err.message);
    return 0;
  }
}
