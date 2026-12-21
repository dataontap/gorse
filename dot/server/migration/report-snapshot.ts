import { createHash, randomUUID } from "node:crypto";
import { sessionPool } from "@shared/db";
import {
  migrationEvidenceSnapshotSchema,
  migrationGatePolicySchema,
  type MigrationEvidenceSnapshot,
} from "@shared/migration";
import { evaluateEvidenceGate } from "./engine";
import { annotateSimulationReport, readSimulationReportSummary } from "./simulation-report";

/**
 * The PDF renderer deliberately receives this small, already-redacted model.
 * Keep this type free of database rows: adding a field here is an explicit
 * decision about what may leave the report boundary.
 */
export type MigrationProjectReport = {
  reportId: string;
  templateVersion: string;
  generatedAt: string;
  dataAsOf: string;
  projectName: string;
  projectId: string;
  sections: Array<{
    title: string;
    kicker: string;
    summary: string;
    bullets: string[];
    rows?: Array<[string, string]>;
    flow?: string[];
  }>;
};

export const MIGRATION_REPORT_TEMPLATE_VERSION = "migration-project-report-v1";

type HistoryCoverage = {
  total: number;
  detail: number;
  omitted: number;
};

type ReportHistoryCoverage = Record<string, HistoryCoverage>;

export const MIGRATION_REPORT_BOUNDS = {
  // Cohorts are retained as compact ordinal inventory rows. Rule details use
  // five bounded rows plus an explicit aggregate for additional definitions;
  // the report never drops cohort records because of page density.
  cohorts: 100,
  sources: 100,
  documents: 100,
  ingestions: 100,
  snapshots: 200,
  snapshotMembers: 200,
  waves: 100,
  exceptions: 200,
  approvals: 200,
  evidence: 200,
  observability: 200,
  governance: 200,
  workers: 200,
  audit: 200,
} as const;

export class MigrationReportSnapshotError extends Error {
  constructor(
    message: string,
    readonly status = 500,
    readonly code = "MIGRATION_REPORT_FAILED",
  ) {
    super(message);
    this.name = "MigrationReportSnapshotError";
  }
}

type QueryResult = { rows: Array<Record<string, any>>; rowCount?: number | null };
export interface MigrationReportReadClient {
  query(text: string, values?: readonly unknown[]): Promise<QueryResult>;
  release?: () => void;
}

export interface MigrationReportSnapshotDependencies {
  /** Supplying a client is useful for transaction-boundary tests. */
  client?: MigrationReportReadClient;
  connect?: () => Promise<MigrationReportReadClient>;
  now?: () => Date;
  statementTimeoutMs?: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const INITIAL_PROJECT_NAMES = new Set([
  "Legacy BrandVNO → BOSS + KV",
  "Melissa Mexico → BOSS + KV",
]);

const ALLOWED_STATUSES = new Set([
  "draft", "paused", "archived", "frozen", "queued", "running", "completed",
  "failed", "quarantined", "stopped", "scheduled", "registered", "under_review",
  "approved", "rejected", "retired", "missing", "expired", "dead_letter",
  "leased", "proposed", "unresolved", "verified", "blocked", "not_started",
  "in_progress", "complete", "eligible", "unknown", "identity_reconciled",
  "provisioning_pending", "provisioning_unknown", "provisioned",
  "verification_pending", "verified", "simulated", "exception", "deferred",
  "dead_letter",
]);

const ALLOWED_SOURCE_CONTRACTS = new Set([
  "existing", "disconnected", "proposed", "vendor_unverified", "blocked",
]);
const ALLOWED_JOINABILITY = new Set(["verified", "proposed", "unresolved", "blocked"]);
const ALLOWED_ENVIRONMENTS = new Set(["staging", "production"]);
const ALLOWED_MIGRATION_PATHS = new Set(["batch", "renewal_aligned", "event_triggered"]);
const ALLOWED_MODES = new Set(["dry_run", "live"]);
const ALLOWED_DECISIONS = new Set(["approved", "rejected", "expired"]);
const ALLOWED_GOVERNANCE_SECTIONS = new Set([
  "dependency", "open_decision", "lifecycle_ownership", "staged_runbook",
  "pre_cutover_cleanup", "post_cutover_compensation", "irreversible_boundary",
]);
const ALLOWED_AUDIT_EVENTS = new Set([
  "project_created", "project_updated", "source_registered", "cohort_created",
  "cohort_frozen", "approval_recorded", "wave_created", "wave_schedule",
  "wave_pause", "wave_resume", "wave_stop", "ingestion_queued",
  "synthetic_ingestion_chunk_accepted", "synthetic_rehearsal_queued",
  "reconciliation_queued", "evidence_circuit_breaker", "report_generated",
  "report_downloaded", "report_response_prepared",
]);
const ALLOWED_FILTER_ATTRIBUTES = new Set([
  "brandId", "geography", "productId", "accountId", "userId", "lineId",
  "expiryAt", "osVersion", "segment", "lifecycle", "lineType", "simType",
  "deviceType", "scenarioProgress", "accountStatus", "secondaryLineType", "hasSecondaryLine",
]);
const ALLOWED_FILTER_TYPES = new Set(["string", "number", "boolean", "date"]);
const ALLOWED_FILTER_OPERATORS = new Set([
  "equals", "not_equals", "in", "not_in", "greater_than",
  "greater_than_or_equal", "less_than", "less_than_or_equal", "exists",
]);
const ALLOWED_STAGES = ["profiling", "simulation", "staging", "canary", "wave"] as const;
const KNOWN_METRIC_IDS = new Set([
  "availability", "session_success_rate", "attach_success_rate", "policy_error_rate",
  "p95_latency_ms", "traffic_bytes", "capacity_utilization_pct",
  "routing_consistency_rate", "incident_count", "voice_call_success_rate",
  "voice_drop_rate", "sms_delivery_success_rate", "usage_bytes",
  "operational.event_count", "kafka.consumer_lag", "availability.rate",
  "attach.success_rate", "service.success_rate", "session.success_rate",
  "latency.p50_ms", "latency.p95_ms", "traffic.bytes", "capacity.utilization",
  "infrastructure.cpu_utilization", "charging.error_count", "policy.error_count",
  "routing.inconsistency_count",
]);

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function integer(value: unknown): number {
  const result = Number(value);
  return Number.isFinite(result) ? Math.max(0, Math.floor(result)) : 0;
}

function safeStatus(value: unknown): string {
  const candidate = typeof value === "string" ? value : "";
  return ALLOWED_STATUSES.has(candidate) ? candidate : "other";
}

function safeEnvironment(value: unknown): string {
  const candidate = typeof value === "string" ? value : "";
  return ALLOWED_ENVIRONMENTS.has(candidate) ? candidate : "unknown";
}

function safeDate(value: unknown, fallback: Date): string {
  const date = value instanceof Date ? value : new Date(String(value ?? ""));
  return Number.isNaN(date.getTime()) ? fallback.toISOString() : date.toISOString();
}

function optionalDate(value: unknown): Date | null {
  const date = value instanceof Date ? value : new Date(String(value ?? ""));
  return Number.isNaN(date.getTime()) ? null : date;
}

function dateLabel(value: unknown): string {
  const date = optionalDate(value);
  return date ? date.toISOString() : "not recorded";
}

function countLabel(value: unknown): string {
  return integer(value).toLocaleString("en-US");
}

function countBy(rows: Array<Record<string, any>>, key: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = String(row[key] ?? "unknown");
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function statusCount(rows: Array<Record<string, any>>, key: string): string {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = safeStatus(row[key]);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([status, count]) => `${status}: ${countLabel(count)}`)
    .join(", ") || "none recorded";
}

function safeProjectName(value: unknown): { name: string; custom: boolean } {
  const raw = typeof value === "string" ? value.trim() : "";
  if (INITIAL_PROJECT_NAMES.has(raw)) return { name: raw, custom: false };
  const suspicious = /https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|<[^>]{1,200}>|(?:api[-_ ]?key|secret|password|token|bearer)\s*[=: ]|(?:\+?\d[\d ()-]{7,}\d)|\b[A-F0-9]{32,}\b/i.test(raw);
  const sanitized = raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/https?:\/\/\S+/gi, "[redacted link]")
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, "[redacted contact]")
    .replace(/<[^>]{1,200}>/g, "[redacted markup]")
    .replace(new RegExp(UUID_RE.source, "gi"), "[redacted id]")
    .replace(/\b(?:api[-_ ]?key|secret|password|token|bearer)[=: ]+[A-Za-z0-9._~+/=-]{6,}\b/gi, "[redacted secret]")
    .replace(/\b(?:\+?\d[\d ()-]{7,}\d)\b/g, "[redacted number]")
    .replace(/\b[A-F0-9]{32,}\b/gi, "[redacted token]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  return {
    name: suspicious
      ? "Custom migration project (name withheld — verify before sharing)"
      : `${sanitized || "Migration project"} (custom name — verify before sharing)`,
    custom: true,
  };
}

function safeSourceContract(value: unknown): string {
  const candidate = typeof value === "string" ? value : "";
  return ALLOWED_SOURCE_CONTRACTS.has(candidate) ? candidate : "other";
}

function safeJoinability(value: unknown): string {
  const candidate = typeof value === "string" ? value : "";
  return ALLOWED_JOINABILITY.has(candidate) ? candidate : "other";
}

function safeMode(value: unknown): string {
  const candidate = typeof value === "string" ? value : "";
  return ALLOWED_MODES.has(candidate) ? candidate : "other";
}

function safeMigrationPath(value: unknown): string {
  const candidate = typeof value === "string" ? value : "";
  return ALLOWED_MIGRATION_PATHS.has(candidate) ? candidate : "other";
}

function safeDecision(value: unknown): string {
  const candidate = typeof value === "string" ? value : "";
  return ALLOWED_DECISIONS.has(candidate) ? candidate : "other";
}

function safeGovernanceSection(value: unknown): string {
  const candidate = typeof value === "string" ? value : "";
  return ALLOWED_GOVERNANCE_SECTIONS.has(candidate) ? candidate : "other";
}

function safeAuditEvent(value: unknown): string {
  const candidate = typeof value === "string" ? value : "";
  return ALLOWED_AUDIT_EVENTS.has(candidate) ? candidate : "other";
}

function safeContractValue(value: unknown): string {
  if (typeof value !== "string") return "not configured";
  const cleaned = value.replace(/[^A-Za-z0-9_.+/: -]/g, "").trim().slice(0, 60);
  if (!cleaned || /private|secret|token|password|email|owner|https?/i.test(cleaned)) return "configured";
  return cleaned || "not configured";
}

/**
 * Metric identifiers have two deliberately separate representations in this
 * module.  Gate comparisons use the original identifier and the canonical
 * evidence schema below; this display-only form is redacted for the report.
 * In particular, never use this function while constructing a gate input:
 * distinct unregistered IDs must not become the same comparison key.
 */
function displayMetricId(value: unknown, index = 0): string {
  if (typeof value !== "string") return `metric-${String(index + 1).padStart(2, "0")}`;
  const clean = value.trim();
  return KNOWN_METRIC_IDS.has(clean)
    ? clean
    : `metric-${String(index + 1).padStart(2, "0")}`;
}

function safeMetricUnit(value: unknown): string {
  if (typeof value !== "string") return "unknown";
  const clean = value.trim();
  return ["%", "percent", "ratio", "count", "ms", "s", "seconds", "minutes",
    "hours", "bytes", "KB", "MB", "GB", "bps", "kbps", "Mbps", "Gbps",
    "requests/s", "events", "subscribers", "lines", "accounts", "users"].includes(clean)
    ? clean : "unit withheld";
}

function safeMetricAvailability(value: unknown): string {
  return ["available", "unavailable", "unknown", "partial", "stale"].includes(String(value))
    ? String(value)
    : "unknown";
}

function safeMetricClassification(value: unknown): string {
  return ["measured", "derived", "demo", "unavailable"].includes(String(value))
    ? String(value)
    : "unknown";
}

function safeMetricCompleteness(value: unknown): string {
  if ((typeof value === "number" && Number.isFinite(value)) ||
      (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)))) {
    const numeric = Number(value);
    // Observability snapshots persist completeness as a ratio while the
    // migration evidence contract uses controlled labels.
    return numeric >= 1 ? "complete" : numeric > 0 ? "partial" : "unknown";
  }
  return ["complete", "partial", "unknown"].includes(String(value)) ? String(value) : "unknown";
}

function safeMetricCompletenessFraction(value: unknown): string {
  const numeric = typeof value === "number" ? value
    : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (Number.isFinite(numeric)) return String(Math.max(0, Math.min(1, numeric)));
  return ["complete", "partial", "unknown"].includes(String(value)) ? String(value) : "unknown";
}

function safeMetricProvenance(value: unknown): string {
  if (typeof value !== "string") return "unknown";
  const clean = value.trim().toLowerCase();
  return ["observability", "provider", "synthetic-fixture", "owner-authored", "unknown"].includes(clean)
    ? clean
    : "controlled-source";
}

function metricRows(input: unknown): Array<Record<string, any>> {
  return asArray(input).slice(0, 500).map((raw, index) => {
    const metric = asObject(raw);
    const originalMetricId = typeof (metric.metricId ?? metric.metric_id) === "string"
      ? String(metric.metricId ?? metric.metric_id).trim()
      : "";
    const originalUnit = typeof metric.unit === "string" ? metric.unit.trim() : "";
    const completeness = metric.completeness;
    return {
      // original_metric_id/original_unit are internal comparison keys. They
      // are never copied into report labels or values.
      original_metric_id: originalMetricId,
      original_unit: originalUnit,
      metric_id: displayMetricId(originalMetricId, index),
      value: finiteNumberOrNull(metric.value),
      unit: safeMetricUnit(metric.unit),
      denominator: finiteNumberOrNull(metric.denominator) === null
        ? null
        : Math.max(0, finiteNumberOrNull(metric.denominator)!),
      measured_at: dateLabel(metric.measuredAt ?? metric.measured_at),
      window_from: dateLabel(asObject(metric.window).from),
      window_to: dateLabel(asObject(metric.window).to),
      freshness_seconds: finiteNumberOrNull(metric.freshnessSeconds ?? metric.freshness_seconds) === null
        ? null
        : Math.max(0, Math.floor(finiteNumberOrNull(metric.freshnessSeconds ?? metric.freshness_seconds)!)),
      completeness: safeMetricCompleteness(completeness),
      completeness_fraction: safeMetricCompletenessFraction(completeness),
      availability: safeMetricAvailability(metric.availability),
      classification: safeMetricClassification(metric.classification),
      provenance: safeMetricProvenance(metric.provenance),
    };
  });
}

type GateEvaluation = { outcome: "pass" | "fail" | "unknown"; reasons: string[] };

function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function finiteNumberOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function canonicalDateOrNull(value: unknown): string | null {
  const parsed = optionalDate(value);
  return parsed ? parsed.toISOString() : null;
}

/**
 * Convert the intentionally narrow SQL projection back to the canonical
 * evidence contract.  This path retains raw metric IDs for comparison; the
 * report redaction path (`metricRows`) is never used for gate evaluation.
 */
function parseEvidenceSnapshot(input: unknown): {
  success: true;
  data: MigrationEvidenceSnapshot;
} | {
  success: false;
} {
  const row = asObject(input);
  const metrics = asArray(jsonValue(row.metrics)).map((raw) => {
    const metric = asObject(raw);
    return {
      metricId: typeof metric.metricId === "string"
        ? metric.metricId
        : typeof metric.metric_id === "string" ? metric.metric_id : "",
      value: finiteNumberOrNull(metric.value),
      unit: typeof metric.unit === "string" && metric.unit.trim() ? metric.unit : "unknown",
      denominator: finiteNumberOrNull(metric.denominator),
      measuredAt: canonicalDateOrNull(metric.measuredAt ?? metric.measured_at),
      provenance: typeof metric.provenance === "string" && metric.provenance.trim()
        ? metric.provenance
        : "unknown",
      completeness: safeMetricCompleteness(metric.completeness),
      freshnessSeconds: finiteNumberOrNull(metric.freshnessSeconds ?? metric.freshness_seconds) === null
        ? null
        : Math.max(0, Math.floor(finiteNumberOrNull(metric.freshnessSeconds ?? metric.freshness_seconds)!)),
      availability: ["available", "unavailable", "unknown"].includes(String(metric.availability))
        ? String(metric.availability)
        : "unknown",
    };
  });
  const candidate = {
    provider: typeof row.provider === "string" ? row.provider : "",
    version: typeof row.provider_version === "string"
      ? row.provider_version
      : typeof row.version === "string" ? row.version : "",
    scopeReference: typeof row.scope_reference === "string" ? row.scope_reference : "",
    baselineReference: typeof row.baseline_reference === "string" ? row.baseline_reference : null,
    observedAt: canonicalDateOrNull(row.observed_at),
    metrics,
  };
  const parsed = migrationEvidenceSnapshotSchema.safeParse(candidate);
  return parsed.success ? parsed : { success: false };
}

function evaluateCurrentGate(
  policyInput: unknown,
  evidenceInput: Record<string, any> | null,
  at: Date,
): GateEvaluation {
  const policy = migrationGatePolicySchema.safeParse(jsonValue(policyInput));
  if (!policy.success) {
    return { outcome: "unknown", reasons: ["approved policy is invalid or unavailable"] };
  }
  if (!evidenceInput) return { outcome: "unknown", reasons: ["evidence is not linked"] };
  const evidence = parseEvidenceSnapshot(evidenceInput);
  if (!evidence.success) {
    return { outcome: "unknown", reasons: ["linked evidence is invalid or unavailable"] };
  }
  // Keep the engine's canonical evaluator as the sole source of gate
  // semantics.  This intentionally compares exact metric IDs from the
  // validated payload rather than display aliases.
  return evaluateEvidenceGate(policy.data, evidence.data, at);
}

function gatePolicySummary(approvals: Array<Record<string, any>>): string {
  const requirements: string[] = [];
  const baselines = new Set<string>();
  let windows = 0;
  let requirementIndex = 0;
  for (const approval of approvals) {
    const policy = asObject(jsonValue(approval.policy));
    if (typeof policy.baselineReference === "string") baselines.add("configured");
    if (asObject(policy.evaluationWindow).start || asObject(policy.evaluationWindow).end) windows++;
    for (const raw of asArray(asObject(approval.policy).requiredMetrics)) {
      const rule = asObject(raw);
      const id = displayMetricId(rule.metricId, requirementIndex++);
      const bounds = [
        typeof rule.min === "number" ? `min ${rule.min}` : "",
        typeof rule.max === "number" ? `max ${rule.max}` : "",
        typeof rule.maxAgeSeconds === "number" ? `age ${rule.maxAgeSeconds}s` : "",
      ].filter(Boolean).join("/");
      if (bounds && !requirements.includes(`${id} ${bounds}`)) requirements.push(`${id} ${bounds}`);
    }
  }
  const metrics = requirements.slice(0, 8).join("; ") || "no persisted metric policy";
  const omitted = Math.max(0, requirements.length - 8);
  return `${metrics}; baselines ${baselines.size ? "configured" : "not configured"}; windows ${windows}` +
    (omitted ? `; ${countLabel(omitted)} additional policy limit${omitted === 1 ? "" : "s"} omitted` : "");
}

function safeGateReason(reason: string): string {
  const value = reason.trim();
  if (!value) return "no reason recorded";
  // Engine reasons may contain an owner-authored metric ID.  Keep the
  // controlled meaning while never copying that raw identifier into a
  // shareable report.
  if (/^.+:\s+(missing|stale|outside approved threshold)/i.test(value)) {
    return /outside approved threshold/i.test(value)
      ? "required metric is outside its approved threshold"
      : "required metric is missing, incomplete, or stale";
  }
  if (/provider/i.test(value)) return "evidence provider does not match policy";
  if (/scope/i.test(value)) return "evidence scope does not match policy";
  if (/baseline/i.test(value)) return "evidence baseline does not match policy";
  if (/window|observation/i.test(value)) return "evidence is outside the approved window";
  if (/policy/i.test(value)) return "approved policy is invalid or unavailable";
  if (/multiple evidence/i.test(value)) return "multiple evidence IDs require one exact binding";
  if (/snapshot/i.test(value) && /latest|frozen|bound|binding|available/i.test(value)) {
    return "evidence is not bound to the current frozen snapshot";
  }
  if (/brand/i.test(value)) return "snapshot brand does not match project brand";
  if (/environment/i.test(value)) return "snapshot environment does not match project environment";
  if (/synthetic/i.test(value)) return "evidence is not certified synthetic dry-run evidence";
  return "canonical gate re-evaluation returned an unknown result";
}

function gateDetailRows(assessments: GateEvaluation[], max = 4): Array<[string, string]> {
  if (!assessments.length) return [["Gate detail", "none recorded"]];
  const rows = assessments.slice(0, max).map((assessment, index): [string, string] => [
    `Gate ${String(index + 1).padStart(3, "0")}`,
    `${assessment.outcome}; ${
      assessment.reasons.length
        ? [...new Set(assessment.reasons)].slice(0, 2).map(safeGateReason).join(", ")
        : "canonical evidence passed"
    }`,
  ]);
  const omitted = Math.max(0, assessments.length - max);
  if (omitted) rows.push(["Additional gates", `${countLabel(omitted)} omitted from detail; totals include all`]);
  return rows;
}

function gateReasonSummary(assessments: GateEvaluation[]): string {
  const reasons = [...new Set(assessments.flatMap((assessment) => assessment.reasons).map(safeGateReason))];
  if (!reasons.length) return "no re-evaluation reasons recorded";
  const visible = reasons.slice(0, 2).join(", ");
  const omitted = Math.max(0, reasons.length - 2);
  return `${visible}${omitted ? `; ${countLabel(omitted)} additional reason${omitted === 1 ? "" : "s"} omitted` : ""}`;
}

function observabilityMetricRows(rows: Array<Record<string, any>>): Array<[string, string]> {
  const orderedRows = [...rows].sort((left, right) =>
    String(right.created_at ?? "").localeCompare(String(left.created_at ?? "")) ||
    String(right.id ?? "").localeCompare(String(left.id ?? "")));
  if (!orderedRows.length) return [];
  const rowsById = new Map(orderedRows.map((row) => [String(row.id ?? ""), row]));

  const baselineFor = (row: Record<string, any>, metric: Record<string, any>): string => {
    const baselineId = typeof row.baseline_evidence_id === "string"
      ? row.baseline_evidence_id.trim()
      : "";
    if (!baselineId) return "unavailable (not configured)";
    const baseline = rowsById.get(baselineId);
    if (!baseline || baseline === row) return "unavailable (not found)";
    const sameScope = baseline.exact_binding === true &&
      String(baseline.membership_snapshot_id ?? "") === String(row.membership_snapshot_id ?? "") &&
      String(baseline.brand_id ?? "") === String(row.brand_id ?? "") &&
      String(baseline.environment ?? "") === String(row.environment ?? "");
    if (!sameScope) return "unavailable (scope mismatch)";
    const baselineMetric = metricRows(baseline.metrics).find((candidate) =>
      candidate.original_metric_id === metric.original_metric_id &&
      candidate.original_unit !== "" &&
      candidate.original_unit === metric.original_unit);
    const usable = (candidate: Record<string, any>) =>
      candidate.value !== null && Number.isFinite(candidate.value) &&
      candidate.availability === "available" &&
      candidate.classification !== "demo" &&
      candidate.completeness === "complete";
    if (!baselineMetric || !usable(metric) || !usable(baselineMetric)) {
      return "unavailable (metric quality/binding)";
    }
    const delta = metric.value - baselineMetric.value;
    return `available ${baselineMetric.value} ${baselineMetric.unit}; delta ${Number.isFinite(delta) ? delta : "unknown"}`;
  };

  const seen = new Set<string>();
  const detailRows: Array<[string, string]> = [];
  let totalDetails = 0;
  for (const [rowIndex, row] of orderedRows.entries()) {
    const snapshotOrdinal = `S${String(rowIndex + 1).padStart(2, "0")}`;
    const metrics = metricRows(row.metrics);
    for (const metric of metrics) {
      // Original IDs are comparison-only keys. The report label uses the
      // safe display alias, prefixed by snapshot ordinal to prevent history
      // from being conflated across snapshots.
      const key = `${snapshotOrdinal}:${metric.original_metric_id || `missing-${metrics.indexOf(metric)}`}`;
      if (seen.has(key)) continue;
      seen.add(key);
      totalDetails++;
      if (detailRows.length >= 5) continue;
      const metricCount = integer(row.metric_count) || metrics.length;
      const omittedByBound = integer(row.metric_omitted_count);
      const countLabelText = omittedByBound
        ? `${metricCount} total/${omittedByBound} beyond read bound`
        : `${metricCount} total`;
      const value = [
        `${metric.value === null ? "unknown" : metric.value} ${metric.unit}`,
        `denom ${metric.denominator ?? "unknown"}`,
        `n ${countLabelText}`,
        `window ${metric.window_from}/${metric.window_to}`,
        `complete ${metric.completeness_fraction}`,
        `${metric.availability}/${metric.classification}`,
        `prov ${metric.provenance}`,
        `baseline ${baselineFor(row, metric)}`,
      ].join("; ");
      detailRows.push([`${snapshotOrdinal} / ${metric.metric_id}`, value]);
    }
  }
  if (!detailRows.length) return [];
  const omitted = Math.max(0, totalDetails - detailRows.length);
  if (omitted) {
    const final = detailRows.length - 1;
    detailRows[final] = [
      detailRows[final][0],
      `${detailRows[final][1]}; ${countLabel(omitted)} additional metric detail${omitted === 1 ? "" : "s"} omitted`,
    ];
  }
  return detailRows;
}

function sourceContractSummary(rows: Array<Record<string, any>>): string {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = safeSourceContract(row.contract_status);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([status, count]) => `${status}: ${countLabel(count)}`)
    .join(", ") || "none recorded";
}

function joinabilitySummary(rows: Array<Record<string, any>>): string {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = safeJoinability(row.identity_joinability);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([status, count]) => `${status}: ${countLabel(count)}`)
    .join(", ") || "none recorded";
}

function aggregateStatusRows(
  rows: Array<Record<string, any>>,
  statusKey: string,
  countKey?: string,
): Array<[string, string]> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const status = safeStatus(row[statusKey]);
    const count = countKey ? integer(row[countKey]) : 1;
    counts.set(status, (counts.get(status) ?? 0) + count);
  }
  const ordered = [...counts.entries()].sort(([left], [right]) => left.localeCompare(right));
  if (ordered.length > 5) {
    return [[
      "All statuses",
      countLabel(ordered.reduce((sum, [, count]) => sum + count, 0)),
    ]];
  }
  return ordered.map(([status, count]) => [status, countLabel(count)]);
}

function snapshotRows(
  rows: Array<Record<string, any>>,
  project: Record<string, any>,
): Array<[string, string]> {
  if (rows.length <= 5) {
    const revision = (value: unknown) => typeof value === "string" && value.length
      ? createHash("sha256").update(value).digest("hex").slice(0, 8) : "none";
    return rows.map((row, index): [string, string] => [
      `Snapshot ${index + 1}`,
      `v${integer(row.version)} ${rows.some((other) => other.cohort_id === row.cohort_id && integer(other.version) > integer(row.version)) ? "historical" : "latest"} · ${countLabel(row.member_count)} members · policy#${revision(row.policy_version)} / catalog#${revision(row.catalog_version)}`,
    ]);
  }
  const memberCount = rows.reduce((sum, row) => sum + integer(row.member_count), 0);
  const bound = rows.filter((row) =>
    project.brand_id != null &&
    row.brand_id === project.brand_id &&
    safeEnvironment(row.environment) === safeEnvironment(project.environment),
  ).length;
  return [[
    "All frozen snapshots",
    `${countLabel(rows.length)} snapshots · ${countLabel(memberCount)} members · ${countLabel(bound)} exact project bindings`,
  ]];
}

function waveRows(
  rows: Array<Record<string, any>>,
  memberStates: Array<Record<string, any>>,
  cohorts: Array<Record<string, any>>,
): Array<[string, string]> {
  const statesByWave = new Map<string, string>();
  for (const row of memberStates) {
    const key = String(row.wave_id);
    const next = `${safeStatus(row.state)} ${countLabel(row.member_count)}`;
    statesByWave.set(key, statesByWave.has(key) ? `${statesByWave.get(key)}, ${next}` : next);
  }
  if (rows.length <= 5) {
    return rows.map((row, index): [string, string] => [
      `Wave ${index + 1}`,
      `${safeMode(row.mode)}/${safeStatus(row.state)} · ${countLabel(row.member_count)}m · states ${statesByWave.get(String(row.id)) ?? "not recorded"} · C${String(cohorts.findIndex((cohort) => cohort.id === row.cohort_id) + 1).padStart(3, "0")} v${integer(row.snapshot_version)}`,
    ]);
  }
  const memberCount = rows.reduce((sum, row) => sum + integer(row.member_count), 0);
  return [["All waves", `${countLabel(rows.length)} waves · ${countLabel(memberCount)} members · ${countLabel(memberStates.length)} member-state aggregates`]];
}

function governanceRows(rows: Array<Record<string, any>>): Array<[string, string]> {
  const groups: Array<[string, (section: string) => boolean]> = [
    ["Dependencies", (section) => section === "dependency"],
    ["Decisions / owners", (section) => section === "open_decision" || section === "lifecycle_ownership"],
    ["Staged runbook", (section) => section === "staged_runbook"],
    ["Cleanup / compensation", (section) => section === "pre_cutover_cleanup" || section === "post_cutover_compensation"],
    ["Irreversible limits", (section) => section === "irreversible_boundary"],
  ];
  return groups.map(([label, matches]): [string, string] => [
    label,
    countLabel(rows.filter((row) => matches(safeGovernanceSection(row.section))).length),
  ]);
}

function exceptionRows(rows: Array<Record<string, any>>, waves: Array<Record<string, any>>, cohorts: Array<Record<string, any>>): Array<[string, string]> {
  if (!rows.length) return [];
  if (rows.length <= 5) {
    return rows.map((row, index): [string, string] => [
      `Ex ${index + 1} · ${safeStatus(row.state)}`,
      `${countLabel(row.exception_count)} · Wave ${waves.findIndex((wave) => wave.id === row.wave_id) + 1} / C${String(cohorts.findIndex((cohort) => cohort.id === row.cohort_id) + 1).padStart(3, "0")}; 0 = reference outside detail`,
    ]);
  }
  const byState = new Map<string, number>();
  for (const row of rows) {
    const state = safeStatus(row.state);
    byState.set(state, (byState.get(state) ?? 0) + integer(row.exception_count));
  }
  return [["All exception states", [...byState.entries()].map(([state, count]) => `${state}:${countLabel(count)}`).join(", ")]];
}

function safeFilterPart(value: unknown, allowed: Set<string>): string | null {
  if (typeof value !== "string" || !allowed.has(value)) return null;
  return value;
}

function summarizeRules(rulesInput: unknown, groupingInput: unknown): string {
  const rules = asObject(rulesInput);
  const grouping = asObject(groupingInput);
  const requiredCount = asArray(rules.requiredAttributes).filter((item) => typeof item === "string").length;
  const exclusionCount = asArray(rules.exclusions).filter((item) => typeof item === "string").length;
  const rawFilters = asArray(rules.filters);
  const filters: string[] = [];
  let withheldFilterCount = 0;
  for (const rawFilter of rawFilters) {
    const filter = asObject(rawFilter);
    const attribute = safeFilterPart(filter.attribute, ALLOWED_FILTER_ATTRIBUTES);
    const type = safeFilterPart(filter.type, ALLOWED_FILTER_TYPES);
    const operator = safeFilterPart(filter.operator, ALLOWED_FILTER_OPERATORS);
    if (!attribute || !type || !operator) {
      withheldFilterCount++;
      continue;
    }
    // Values and exclusion members are intentionally never copied into the
    // report. Attribute/type/operator preserve the deterministic rule shape.
    filters.push(`${attribute} ${operator} (${type})`);
  }
  const age = typeof rules.maxAgeSeconds === "number" && Number.isFinite(rules.maxAgeSeconds)
    ? `${Math.max(0, Math.floor(rules.maxAgeSeconds))}s`
    : "not configured";
  const groupingBoundary = grouping.multiLineBoundary === "account" || grouping.multiLineBoundary === "line"
    ? grouping.multiLineBoundary
    : "unknown";
  return [
    `req ${requiredCount}`,
    `max ${age}`,
    filters.length
      ? `${filters.slice(0, 2).join(",")}${filters.length > 2 ? `; ${filters.length - 2} additional filter shapes omitted (${filters.length} total)` : ""}`
      : "no filters",
    `excl ${exclusionCount} withheld`,
    ...(withheldFilterCount ? [`unrecognized ${withheldFilterCount} withheld`] : []),
    `${grouping.wholeAccountRequired === true ? "whole-account" : "record"}/${groupingBoundary}`,
  ].join(", ");
}

function summarizeRuleRow(rulesInput: unknown, groupingInput: unknown): string {
  const rules = asObject(rulesInput);
  const grouping = asObject(groupingInput);
  const requiredCount = asArray(rules.requiredAttributes).filter((item) => typeof item === "string").length;
  const exclusionCount = asArray(rules.exclusions).filter((item) => typeof item === "string").length;
  const filterCount = asArray(rules.filters).length;
  const age = typeof rules.maxAgeSeconds === "number" && Number.isFinite(rules.maxAgeSeconds)
    ? `${Math.max(0, Math.floor(rules.maxAgeSeconds))}s`
    : "none";
  return `req ${requiredCount} · max ${age} · ${filterCount} operators · ${exclusionCount} exclusions withheld · ${grouping.wholeAccountRequired === true ? "account" : "record"} grouping`;
}

function cohortStatusCode(value: unknown): string {
  const status = safeStatus(value);
  return status === "frozen" ? "F"
    : status === "draft" ? "D"
      : status === "archived" ? "A"
        : "O";
}

function cohortInventoryRows(
  cohorts: Array<Record<string, any>>,
  snapshots: Array<Record<string, any>>,
): Array<[string, string]> {
  const snapshotFacts = new Map<string, { version: number; memberCount: number }>();
  for (const snapshot of snapshots) {
    const cohortId = String(snapshot.cohort_id ?? "");
    const existing = snapshotFacts.get(cohortId);
    if (!existing || integer(snapshot.version) > existing.version) {
      snapshotFacts.set(cohortId, {
        version: integer(snapshot.version),
        memberCount: integer(snapshot.member_count),
      });
    }
  }
  return cohorts.map((cohort, index): [string, string] => {
    const ordinal = String(index + 1).padStart(3, "0");
    const facts = snapshotFacts.get(String(cohort.id));
    // Keep one legible row per bounded cohort. The alias is intentionally
    // synthetic and non-identifying; status, frozen version, and member count
    // remain visible without copying arbitrary cohort names or payloads.
    return [
      `C${ordinal}`,
      `${cohortStatusCode(cohort.status)} · v${facts?.version ?? 0} · ${facts?.memberCount ?? 0} members`,
    ];
  });
}

function aggregateRuleSummary(cohorts: Array<Record<string, any>>): string {
  let required = 0;
  let maxAge = 0;
  let maxAgeConfigured = 0;
  let exclusions = 0;
  let filterDefinitions = 0;
  let wholeAccount = 0;
  let invalidFilters = 0;
  const operators = new Map<string, number>();
  for (const cohort of cohorts) {
    const rules = asObject(cohort.rules);
    const grouping = asObject(cohort.grouping_policy);
    if (asArray(rules.requiredAttributes).some((item) => typeof item === "string")) required++;
    if (typeof rules.maxAgeSeconds === "number" && Number.isFinite(rules.maxAgeSeconds)) {
      maxAgeConfigured++;
      maxAge += Math.max(0, Math.floor(rules.maxAgeSeconds));
    }
    if (asArray(rules.exclusions).some((item) => typeof item === "string")) exclusions++;
    if (grouping.wholeAccountRequired === true) wholeAccount++;
    for (const rawFilter of asArray(rules.filters)) {
      const filter = asObject(rawFilter);
      const attribute = safeFilterPart(filter.attribute, ALLOWED_FILTER_ATTRIBUTES);
      const type = safeFilterPart(filter.type, ALLOWED_FILTER_TYPES);
      const operator = safeFilterPart(filter.operator, ALLOWED_FILTER_OPERATORS);
      if (!attribute || !type || !operator) {
        invalidFilters++;
        continue;
      }
      filterDefinitions++;
      const key = `${operator}/${type}`;
      operators.set(key, (operators.get(key) ?? 0) + 1);
    }
  }
  const operatorSummary = [...operators.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .slice(0, 3)
    .map(([operator, count]) => `${operator}x${count}`)
    .join(",");
  return [
    `${cohorts.length} cohorts`,
    `required rules ${required}`,
    maxAgeConfigured ? `max-age total ${maxAge}s` : "max-age none",
    `operators ${filterDefinitions}${operatorSummary ? ` (${operatorSummary})` : ""}`,
    operators.size > 3 ? `${operators.size - 3} further operator/type groups omitted` : "",
    `exclusions ${exclusions} withheld`,
    `whole-account ${wholeAccount}`,
    invalidFilters ? `unrecognized ${invalidFilters} withheld` : "",
  ].filter(Boolean).join("; ");
}

function cohortRuleDetailRows(cohorts: Array<Record<string, any>>): Array<[string, string]> {
  if (cohorts.length <= 5) {
    return cohorts.map((cohort, index): [string, string] => [
      `C${String(index + 1).padStart(3, "0")}`,
      summarizeRuleRow(cohort.rules, cohort.grouping_policy),
    ]);
  }
  const detailRows = cohorts.slice(0, 4).map((cohort, index): [string, string] => [
    `C${String(index + 1).padStart(3, "0")}`,
    summarizeRuleRow(cohort.rules, cohort.grouping_policy),
  ]);
  detailRows.push([
    `C005-C${String(cohorts.length).padStart(3, "0")}`,
    aggregateRuleSummary(cohorts.slice(4)),
  ]);
  return detailRows;
}

function section(
  title: string,
  kicker: string,
  summary: string,
  bullets: string[],
  rows?: Array<[string, string]>,
  flow?: string[],
): MigrationProjectReport["sections"][number] {
  return { title, kicker, summary, bullets, ...(rows ? { rows } : {}), ...(flow ? { flow } : {}) };
}

function assertReportModelCapacity(sections: MigrationProjectReport["sections"]): void {
  for (const [index, current] of sections.entries()) {
    const inventorySection = /inventory/i.test(current.title);
    const maxRows = inventorySection ? 100 : 5;
    if (current.bullets.length > 5 || (current.rows?.length ?? 0) > maxRows || (current.flow?.length ?? 0) > 8) {
      throw new MigrationReportSnapshotError(
        `Migration report section ${index + 1} exceeds the fixed layout capacity`,
        413,
        "MIGRATION_REPORT_TOO_LARGE",
      );
    }
    const tooLong = current.title.length > 180 ||
      current.kicker.length > 120 ||
      current.summary.length > 900 ||
      current.bullets.some((value) => value.length > 360) ||
      (current.rows ?? []).some(([label, value]) => label.length > 140 || value.length > 640) ||
      (current.flow ?? []).some((value) => value.length > 120);
    if (tooLong) {
      throw new MigrationReportSnapshotError(
        `Migration report section ${index + 1} contains an unrenderable value`,
        413,
        "MIGRATION_REPORT_TOO_LARGE",
      );
    }
  }
}

function historySummary(
  coverage: ReportHistoryCoverage,
  key: string,
  label: string,
): string {
  const value = coverage[key] ?? { total: 0, detail: 0, omitted: 0 };
  return `${countLabel(value.total)} ${label} total; ${countLabel(value.detail)} detail shown` +
    (value.omitted ? `; ${countLabel(value.omitted)} omitted from this report window` : "");
}

function historyDisclosure(coverage: ReportHistoryCoverage): string {
  const entries = Object.entries(coverage)
    .filter(([, value]) => value.omitted > 0)
    .map(([key, value]) =>
      `${key} ${countLabel(value.total)} total/${countLabel(value.detail)} shown/${countLabel(value.omitted)} omitted`);
  if (!entries.length) return "Historical detail windows are bounded; all selected history is shown.";
  const visible = entries.slice(0, 6);
  const additional = entries.length - visible.length;
  return `Historical detail windows are bounded; totals are authoritative and omitted detail is explicit: ` +
    `${visible.join("; ")}${additional > 0 ? `; ${countLabel(additional)} additional history category summaries appear on their sections` : ""}.`;
}

async function boundedQuery(
  client: MigrationReportReadClient,
  text: string,
  values: readonly unknown[],
  max: number,
  label: string,
): Promise<Array<Record<string, any>>> {
  const result = await client.query(text, values);
  if (result.rows.length > max) {
    throw new MigrationReportSnapshotError(
      `Migration report ${label} exceeds the bounded report limit`,
      413,
      "MIGRATION_REPORT_TOO_LARGE",
    );
  }
  return result.rows;
}

/**
 * Historical collections are deliberately different from complete cohort
 * inventory. SQL supplies an authoritative total while returning only a
 * deterministic recent/relevant detail window. A missing window row is still
 * treated as an empty history, which keeps SQL-shaped test clients compatible.
 */
async function boundedHistoryQuery(
  client: MigrationReportReadClient,
  text: string,
  values: readonly unknown[],
  max: number,
  label: string,
): Promise<{ rows: Array<Record<string, any>>; coverage: HistoryCoverage }> {
  const result = await client.query(text, values);
  if (result.rows.length > max) {
    throw new MigrationReportSnapshotError(
      `Migration report ${label} returned more detail rows than its bounded window`,
      413,
      "MIGRATION_REPORT_TOO_LARGE",
    );
  }
  const total = Math.max(
    result.rows.reduce((largest, row) => Math.max(largest, integer(row.report_total_count)), 0),
    result.rows.length,
  );
  return {
    rows: result.rows,
    coverage: { total, detail: result.rows.length, omitted: Math.max(0, total - result.rows.length) },
  };
}

/**
 * JSONB is deliberately budgeted before any report model receives rules,
 * policies, or metric arrays. The preflight measures serialized JSON bytes
 * (rather than compressed TOAST storage) and array lengths; it never expands
 * a user-controlled JSON array into SQL rows.
 */
const MIGRATION_REPORT_JSON_BUDGET = {
  cohortRowBytes: 256 * 1024,
  cohortTotalBytes: 4 * 1024 * 1024,
  approvalRowBytes: 256 * 1024,
  approvalTotalBytes: 4 * 1024 * 1024,
  evidenceRowBytes: 512 * 1024,
  evidenceTotalBytes: 8 * 1024 * 1024,
  observabilityRowBytes: 512 * 1024,
  observabilityTotalBytes: 8 * 1024 * 1024,
  metricRowBytes: 64 * 1024,
  metricsPerSnapshot: 500,
} as const;

/**
 * Approval/evidence selection is shared by JSON preflight and detail reads.
 * Current candidates are first-class report data: one approved, unexpired,
 * policy-matching approval for each latest in-scope frozen cohort, followed by
 * approvals referenced by an active/draft wave, then recent history.
 */
const REPORT_APPROVAL_SELECTION_CTES = `
ranked_report_snapshots AS (
  SELECT s.id,s.cohort_id,s.version,s.policy_version,s.brand_id,s.environment,
         row_number() OVER (
           PARTITION BY s.cohort_id
           ORDER BY s.version DESC,s.created_at DESC,s.id
         ) AS cohort_version_rank
    FROM migration_cohort_snapshots s
    JOIN migration_cohorts c ON c.id=s.cohort_id
   WHERE c.project_id=$1
), latest_report_snapshots AS (
  SELECT rs.id,rs.cohort_id,rs.version,rs.policy_version,rs.brand_id,rs.environment,
         p.brand_id AS project_brand_id,p.environment AS project_environment
    FROM ranked_report_snapshots rs
    JOIN migration_cohorts c ON c.id=rs.cohort_id
    JOIN migration_projects p ON p.id=c.project_id
   WHERE rs.cohort_version_rank=1
), ranked_report_approvals AS (
  SELECT a.*,
         CASE
           WHEN latest.id IS NOT NULL
            AND a.decision='approved'
            AND a.expires_at>$2
            AND a.policy_version=latest.policy_version
            AND a.policy->>'version'=latest.policy_version
             THEN 0
           WHEN EXISTS (
             SELECT 1
               FROM migration_waves w
              WHERE w.project_id=$1
                AND w.approval_id=a.id
                AND w.state IN ('draft','scheduled','running','paused')
           )
             THEN 1
           ELSE 2
         END AS relevance_rank
    FROM migration_approvals a
    LEFT JOIN latest_report_snapshots latest
      ON latest.id=a.snapshot_id
     AND latest.project_brand_id IS NOT NULL
     AND latest.brand_id IS NOT DISTINCT FROM latest.project_brand_id
     AND latest.environment=latest.project_environment
   WHERE a.project_id=$1
), selected_report_approvals AS (
  SELECT ra.*,
         count(*) OVER() AS report_total_count,
         (SELECT count(*) FROM ranked_report_approvals WHERE relevance_rank<2)::bigint
           AS report_relevant_count
    FROM ranked_report_approvals ra
   ORDER BY ra.relevance_rank,ra.created_at DESC,ra.id
   LIMIT ${MIGRATION_REPORT_BOUNDS.approvals}
)`;

/**
 * Referenced evidence is selected before recent history. The final limit is
 * safe because the caller rejects a referenced/current set larger than the
 * detail bound using the scalar counts emitted by this CTE.
 */
const REPORT_EVIDENCE_SELECTION_CTES = `
report_evidence_references AS (
  SELECT DISTINCT jsonb_array_elements_text(a.evidence_snapshot_ids) AS evidence_id
    FROM selected_report_approvals a
   WHERE a.relevance_rank<2
), report_referenced_evidence AS (
  SELECT e.*,0 AS evidence_priority
    FROM migration_evidence_snapshots e
    JOIN report_evidence_references r ON r.evidence_id=e.id
   WHERE e.project_id=$1
), report_recent_evidence AS (
  SELECT e.*,1 AS evidence_priority
    FROM migration_evidence_snapshots e
   WHERE e.project_id=$1
     AND NOT EXISTS (
       SELECT 1 FROM report_evidence_references r WHERE r.evidence_id=e.id
     )
   ORDER BY e.created_at DESC,e.id
   LIMIT ${MIGRATION_REPORT_BOUNDS.evidence}
), report_evidence_candidates AS (
  SELECT * FROM report_referenced_evidence
  UNION ALL
  SELECT * FROM report_recent_evidence
), report_evidence_total AS (
  SELECT count(*)::bigint AS total_count
    FROM migration_evidence_snapshots e
   WHERE e.project_id=$1
), selected_report_evidence AS (
  SELECT e.*,
         (SELECT total_count FROM report_evidence_total) AS report_total_count,
         (SELECT count(*) FROM report_evidence_references)::bigint
           AS report_referenced_count
    FROM report_evidence_candidates e
   ORDER BY e.evidence_priority,e.created_at DESC,e.id
   LIMIT ${MIGRATION_REPORT_BOUNDS.evidence}
)`;

const REPORT_OBSERVABILITY_SELECTION_CTE = `
selected_report_observability AS (
  SELECT o.*,count(*) OVER() AS report_total_count
    FROM observability_evidence_snapshots o
    JOIN migration_cohort_snapshots s ON s.id=o.membership_snapshot_id
    JOIN migration_cohorts c ON c.id=s.cohort_id
    JOIN migration_projects p ON p.id=c.project_id
   WHERE p.id=$1
     AND o.membership_snapshot_id=s.id
     AND p.brand_id IS NOT NULL
     AND o.brand_id IS NOT DISTINCT FROM p.brand_id
     AND o.payload->'scope'->>'brandId'=p.brand_id
     AND o.payload->'scope'->>'environment'=p.environment
     AND o.payload->'membershipSnapshot'->>'snapshotId'=s.id
     AND o.payload->'membershipSnapshot'->>'attribution'='verified'
     AND (o.payload->'canonicalScope' IS NULL OR o.payload->'canonicalScope'='null'::jsonb)
   ORDER BY o.created_at DESC,o.id
   LIMIT ${MIGRATION_REPORT_BOUNDS.observability}
)`;

function enforceJsonBudget(row: Record<string, any>, label: string, limits: {
  rowBytes: number;
  totalBytes: number;
}): void {
  const recordCount = integer(row[`${label}_record_count`]);
  const totalBytes = integer(row[`${label}_json_bytes`]);
  const oversized = integer(row[`${label}_oversized_count`]);
  if (totalBytes <= limits.totalBytes && oversized === 0) return;
  // Include the count that could not safely be materialized.  This is
  // intentionally an explicit hard stop rather than silently dropping JSON.
  const omitted = Math.max(1, oversized, recordCount);
  throw new MigrationReportSnapshotError(
    `Migration report ${label} JSON budget exceeded; ${countLabel(omitted)} record${omitted === 1 ? "" : "s"} withheld`,
    413,
    "MIGRATION_REPORT_TOO_LARGE",
  );
}

function observedEvidenceDate(row: Record<string, any>): Date | null {
  return optionalDate(row.observed_at) ?? optionalDate(row.created_at);
}

function evidenceSnapshotIds(value: unknown): {
  ids: string[];
  invalid: number;
} {
  const raw = jsonValue(value);
  if (!Array.isArray(raw)) return { ids: [], invalid: 1 };
  const ids = raw.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
  return { ids, invalid: raw.length - ids.length };
}

/**
 * A report is allowed to describe historical approvals, but it must not
 * promote one into a current approval claim unless it satisfies the same
 * immutable chain checked by the dry-run dispatch fence:
 * project -> latest frozen snapshot -> policy version -> exact evidence scope.
 */
function evaluateCurrentApproval(
  approval: Record<string, any>,
  project: Record<string, any>,
  snapshotsById: Map<string, Record<string, any>>,
  latestSnapshotByCohort: Map<string, Record<string, any>>,
  evidenceById: Map<string, Record<string, any>>,
  at: Date,
): GateEvaluation {
  const reasons: string[] = [];
  if (project.status !== "draft") reasons.push("project status blocks dispatch");
  const policy = migrationGatePolicySchema.safeParse(jsonValue(approval.policy));
  if (!policy.success) reasons.push("approved policy is invalid or unavailable");

  const snapshotId = typeof approval.snapshot_id === "string" ? approval.snapshot_id : "";
  const snapshot = snapshotId ? snapshotsById.get(snapshotId) : undefined;
  if (!snapshot) {
    reasons.push("approval is not bound to a known frozen snapshot");
  } else {
    const latest = latestSnapshotByCohort.get(String(snapshot.cohort_id));
    if (!latest || String(latest.id) !== snapshotId ||
      integer(latest.version) !== integer(snapshot.version)) {
      reasons.push("approval is not bound to the latest snapshot version");
    }
    if (project.brand_id == null || snapshot.brand_id == null || snapshot.brand_id !== project.brand_id) {
      reasons.push("snapshot brand does not match the current project brand");
    }
    if (String(snapshot.environment ?? "") !== String(project.environment ?? "")) {
      reasons.push("snapshot environment does not match the current project environment");
    }
    if (!policy.success || String(snapshot.policy_version ?? "") !== policy.data.version ||
      String(approval.policy_version ?? "") !== policy.data.version) {
      reasons.push("approval policy version does not match the frozen snapshot");
    }
  }

  const references = evidenceSnapshotIds(approval.evidence_snapshot_ids);
  if (references.invalid || !references.ids.length) {
    reasons.push("approval evidence binding is missing or malformed");
  }
  const linkedEvidence = references.ids.map((id) => evidenceById.get(id) ?? null);
  const missingEvidence = linkedEvidence.filter((candidate): candidate is null => !candidate).length;
  if (missingEvidence) reasons.push("one or more approved evidence snapshots are unavailable");

  // Evaluate every referenced ID before failing closed.  createApproval emits
  // exactly one ID; accepting only the first here would let a second,
  // conflicting reference be silently ignored.
  const linkedEvaluations = linkedEvidence.map((candidate) =>
    candidate ? evaluateCurrentGate(approval.policy, candidate, at) :
      { outcome: "unknown" as const, reasons: ["linked evidence is unavailable"] },
  );
  if (references.ids.length !== 1) {
    reasons.push("multiple evidence snapshot IDs require an exact single-snapshot binding");
  }
  if (linkedEvaluations.some((gate) => gate.outcome !== "pass")) {
    reasons.push(...linkedEvaluations.flatMap((gate) => gate.reasons).slice(0, 4));
  }

  const candidate = linkedEvidence[0];
  if (snapshot && candidate) {
    if (candidate.provider !== "synthetic-fixture") {
      reasons.push("current report accepts only the certified synthetic dry-run provider");
    }
    if (candidate.scope_reference !== `synthetic:${snapshot.id}`) {
      reasons.push("evidence scope is not the exact frozen snapshot scope");
    }
  }
  const gate = linkedEvaluations[0] ?? { outcome: "unknown" as const, reasons: [] };
  if (reasons.length) return { outcome: "unknown", reasons: [...new Set(reasons)] };
  return gate;
}

function reportSections(input: {
  project: Record<string, any>;
  projectName: { name: string; custom: boolean };
  cohorts: Array<Record<string, any>>;
  sources: Array<Record<string, any>>;
  documents: Array<Record<string, any>>;
  ingestions: Array<Record<string, any>>;
  snapshots: Array<Record<string, any>>;
  snapshotMembers: Array<Record<string, any>>;
  waves: Array<Record<string, any>>;
  waveMemberStates: Array<Record<string, any>>;
  exceptions: Array<Record<string, any>>;
  approvals: Array<Record<string, any>>;
  evidence: Array<Record<string, any>>;
  observability: Array<Record<string, any>>;
  governance: Array<Record<string, any>>;
  workers: Array<Record<string, any>>;
  audit: Array<Record<string, any>>;
  history: ReportHistoryCoverage;
  at: Date;
}): MigrationProjectReport["sections"] {
  const {
    project, projectName, cohorts, sources, documents, ingestions, snapshots,
    snapshotMembers, waves, waveMemberStates, exceptions, approvals, evidence, observability,
    governance, workers, audit, history, at,
  } = input;
  const memberStates = new Map<string, number>();
  for (const row of snapshotMembers) {
    const state = safeStatus(row.eligibility_state);
    memberStates.set(state, (memberStates.get(state) ?? 0) + integer(row.count));
  }
  const exactSnapshotCount = snapshots.filter((row) =>
    project.brand_id != null &&
    safeEnvironment(row.environment) === safeEnvironment(project.environment) &&
    row.brand_id === project.brand_id,
  ).length;
  const latestSnapshotByCohort = new Map<string, Record<string, any>>();
  for (const snapshot of [...snapshots].sort((left, right) =>
    integer(right.version) - integer(left.version) ||
    String(right.created_at ?? "").localeCompare(String(left.created_at ?? "")))) {
    const cohortId = String(snapshot.cohort_id);
    if (!latestSnapshotByCohort.has(cohortId)) latestSnapshotByCohort.set(cohortId, snapshot);
  }
  const snapshotsById = new Map(snapshots.map((snapshot) => [String(snapshot.id), snapshot]));
  const evidenceById = new Map(evidence.map((row) => [String(row.id), row]));
  const gateAssessments = approvals.map((row) => evaluateCurrentApproval(
    row, project, snapshotsById, latestSnapshotByCohort, evidenceById, at,
  ));
  const currentApprovals = approvals.filter((row, index) => {
    const expiry = optionalDate(row.expires_at);
    return safeDecision(row.decision) === "approved" && !!expiry && expiry.getTime() > at.getTime() &&
      gateAssessments[index].outcome === "pass";
  }).length;
  const expiredApprovals = approvals.filter((row) => {
    const expiry = optionalDate(row.expires_at);
    return safeDecision(row.decision) === "approved" && !!expiry && expiry.getTime() <= at.getTime();
  }).length;
  const evidenceWithObservation = evidence.filter((row) => !!observedEvidenceDate(row)).length;
  const baselineEvidence = evidence.filter((row) => typeof row.baseline_reference === "string" && row.baseline_reference.length > 0).length;
  const freshEvidence = evidence.filter((row) => {
    const date = observedEvidenceDate(row);
    return !!date && date.getTime() <= at.getTime() && date.getTime() > 0;
  }).length;
  const historicalPasses = evidence.filter((row) => ["pass", "fail", "unknown"].includes(String(row.outcome)) && row.outcome === "pass").length;
  const historicalFails = evidence.filter((row) => row.outcome === "fail").length;
  const historicalUnknown = evidence.filter((row) => row.outcome === "unknown").length;
  const linkedEvidenceIds = new Set(
    approvals.flatMap((row) => asArray(row.evidence_snapshot_ids).filter((id): id is string => typeof id === "string")),
  );
  const linkedEvidence = evidence.filter((row) => linkedEvidenceIds.has(String(row.id)));
  const scopeBoundEvidence = linkedEvidence.filter((row) => {
    const scope = typeof row.scope_reference === "string" ? row.scope_reference : "";
    return scope.startsWith("synthetic:") || scope === `migration:${project.id}`;
  });
  const approvalLinkedScopeCount = scopeBoundEvidence.length;
  const ownerAuthoredEvidence = evidence.length - scopeBoundEvidence.length;
  const gateOutcomes = gateAssessments.map((assessment) => assessment.outcome);
  const currentGatePasses = gateOutcomes.filter((outcome) => outcome === "pass").length;
  const currentGateFails = gateOutcomes.filter((outcome) => outcome === "fail").length;
  const currentGateUnknown = gateOutcomes.filter((outcome) => outcome === "unknown").length;
  const latestMemberCount = [...latestSnapshotByCohort.values()]
    .reduce((sum, snapshot) => sum + integer(snapshot.member_count), 0);
  const historicalMemberAppearances = [...memberStates.values()].reduce((sum, value) => sum + value, 0);
  const governanceStages = new Map<string, string>();
  for (const row of governance) {
    if (safeGovernanceSection(row.section) !== "staged_runbook") continue;
    const stage = typeof row.stage === "string" ? row.stage : "";
    if (ALLOWED_STAGES.includes(stage as (typeof ALLOWED_STAGES)[number])) {
      governanceStages.set(stage, safeStatus(row.status));
    }
  }
  const sourceContracts = sourceContractSummary(sources);
  const sourceJoinability = joinabilitySummary(sources);
  const ingestionStates = ingestions.length ? statusCount(ingestions, "state") : "none recorded";
  const waveStates = waves.length ? statusCount(waves, "state") : "none recorded";
  const sourceContract = `${safeContractValue(project.source_contract_system)} / ${safeContractValue(project.source_contract_status)}`;
  const targetContract = `${safeContractValue(project.target_contract_system)} / ${safeContractValue(project.target_contract_status)} / adapter ${safeContractValue(project.target_contract_adapter)}`;
  const configuredStages = asArray(project.stages)
    .map((stage) => typeof stage === "string" && ALLOWED_STAGES.includes(stage as (typeof ALLOWED_STAGES)[number]) ? stage : null)
    .filter((stage): stage is string => !!stage);
  const gatePolicy = gatePolicySummary(approvals);
  // Approvals reserves one row for the decision status; retain three gate
  // details plus an explicit aggregate omission row within the five-row page.
  const gateDetails = gateDetailRows(gateAssessments, 3);
  const gateReasons = gateReasonSummary(gateAssessments);
  const monitoringSources = asArray(project.monitoring_sources).map(asObject);
  const monitoringSourceCount = integer(project.monitoring_source_count);
  const connectionStatus = (value: unknown) => ["connected", "disconnected", "unverified", "error", "pending", "degraded"].includes(String(value)) ? String(value) : "unknown";

  return [
    section(
      "Executive readout",
      "OWNER-ONLY / ON-DEMAND",
      `${cohorts.length ? `${countLabel(cohorts.length)} cohorts configured` : "No configured cohorts"}; ` +
        `${history.waves?.total ? `${countLabel(history.waves.total)} runs recorded` : "no runs recorded"}. ` +
        `Live migration is blocked in this release. ${historyDisclosure(history)}`,
      [
        `${countLabel(currentGateFails)} failing and ${countLabel(currentGateUnknown)} unknown gate checks; ${approvals.length ? `${countLabel(currentApprovals)} current approval candidates` : "no approvals recorded"}.`,
        `${countLabel(exceptions.reduce((sum, row) => sum + integer(row.exception_count), 0))} exceptions; ${countLabel(workers.filter((row) => ["failed", "dead_letter"].includes(safeStatus(row.state))).length)} failed/dead-letter workers require review.`,
        `${observability.length ? `${countLabel(observability.length)} stored scope-bound observations` : "No exact cohort-scoped telemetry"}. Missing evidence is not a healthy result.`,
      ],
      [
        ["Project status", safeStatus(project.status)],
        ["Environment", safeEnvironment(project.environment)],
        ["Latest cohort members", countLabel(latestMemberCount)],
        ["Historical appearances", countLabel(historicalMemberAppearances)],
      ],
      ["Project", "Cohorts", "Frozen snapshots", "Readiness gates"],
    ),
    section(
      "Security and decision authority",
      "OWNER-ONLY / LEAST PRIVILEGE",
      projectName.custom
        ? "A custom project name was sanitized for this document and must be verified before sharing."
        : "The project name is a known initial workspace label; report contents remain owner-only.",
      [
        "Owner access is enforced on the server, then rechecked before download. Reports stay in memory and use private no-store responses.",
        "Subscriber identities, credentials, raw logs and private source documents are withheld; architecture review is not provider certification.",
        "AI may explain observations, but cannot approve a cohort, resume a wave or issue network changes. Owners retain decision authority.",
        "The PDF renderer uses plain text and local vector graphics: no executable HTML, external images or outbound network requests.",
      ],
      [
        ["Project label", projectName.custom ? "custom name — verify before sharing" : projectName.name],
        ["Project id", project.id],
       ["Documents", historySummary(history, "documents", "controlled document")],
      ],
    ),
    section(
      "Project binding",
      "PINNED SCOPE",
      "The read uses one repeatable-read, read-only transaction and keeps source, target, brand, environment, and stage boundaries visible without exposing private contract prose.",
      [
        `Configured environment: ${safeEnvironment(project.environment)}.`,
        project.brand_id ? "A configured project brand binding is present." : "No project brand binding is configured; provider proof cannot be inferred.",
        `${countLabel(exactSnapshotCount)} selected frozen snapshot${exactSnapshotCount === 1 ? "" : "s"} match the current project scope; history may be omitted.`,
        `Configured stages: ${configuredStages.length ? configuredStages.join(", ") : "not recorded"}.`,
      ],
      [
        ["Source contract", sourceContract],
        ["Target contract", targetContract],
        ["Brand binding", project.brand_id ? "configured" : "not configured"],
        ["Live writes", project.live_writes_enabled === true ? "blocked by report boundary" : "disabled"],
      ],
      ["Project", "Brand + environment", "Frozen cohort reference", "Report model"],
    ),
    section(
      "Source inventory",
      "SOURCE CONTRACTS",
      `${historySummary(history, "sources", "project-bound source registration")}; source payloads are withheld.`,
      [
        `Contract status: ${sourceContracts}.`,
        `Identity joinability is shown only as a controlled status: ${sourceJoinability}.`,
        "Source and target lifecycle controls are reported as known contract fields; names, metadata, credentials, and unrestricted descriptions are not included.",
      ],
      [
         ["Registered sources", historySummary(history, "sources", "source registration")],
        ["Contracts", sourceContracts],
        ["Sanitized docs", countLabel(documents.filter((row) => row.approved_sanitized_at).length)],
      ],
    ),
    section(
      "Cohort inventory",
      "POPULATION DESIGN",
      `${countLabel(cohorts.length)} cohort definition${cohorts.length === 1 ? "" : "s"} are represented by status and deterministic rule shape.`,
      [
        `Cohort statuses: ${cohorts.length ? statusCount(cohorts, "status") : "none recorded"}.`,
        "All cohort records are retained in compact ordinal:status:member-count inventory rows.",
        "Custom cohort names, source keys, member identities, and raw cohort payloads are omitted.",
      ],
      cohortInventoryRows(cohorts, snapshots),
    ),
    section(
      "Cohort rule summaries",
      "DETERMINISTIC RULES",
      "Rule summaries preserve operators, declared types, grouping controls, and counts while withholding sensitive comparison values and exclusions.",
      cohorts.length <= 5
        ? cohorts.map((row, index) => `C${String(index + 1).padStart(3, "0")}: ${summarizeRules(row.rules, row.grouping_policy)}.`)
        : [
          ...cohorts.slice(0, 4).map((row, index) => `C${String(index + 1).padStart(3, "0")}: ${summarizeRules(row.rules, row.grouping_policy)}.`),
          `C005-C${String(cohorts.length).padStart(3, "0")}: compact aggregate; individual rule details are omitted by layout, not dropped.`,
        ],
      cohortRuleDetailRows(cohorts),
    ),
    section(
      "Observability sources and collection",
      "CONFIGURATION IS NOT CERTIFICATION",
      `${countLabel(monitoringSourceCount)} monitoring sources share this project's exact brand/environment. Registration and stored connection state do not prove live service health.`,
      [
        "No upstream source is refreshed. Last successful collection is a stored observation time, not this report's generation time.",
        "Monitoring segments may inform a decision but never alter frozen execution membership. Global telemetry is not substituted.",
        `${countLabel(Math.max(0, monitoringSourceCount - monitoringSources.length))} additional source details omitted; full source count retained.`,
      ],
      monitoringSources.map((row, index): [string, string] => [
        `Source ${index + 1}`,
        `${connectionStatus(row.connection_status)}; ${row.is_enabled === true ? "enabled" : "disabled"}; last collection ${dateLabel(row.last_successful_collection_at)}`,
      ]),
      ["Collect independently", "Normalize", "Scoped evidence", "Freshness gate", "Owner decision"],
    ),
    section(
      "Ingestion and identity",
      "SOURCE TO CANONICAL / NO IMPLIED MERGE",
      `${historySummary(history, "ingestions", "ingestion job")}; ` +
        `${historySummary(history, "snapshots", "frozen snapshot")}; selected jobs contain ` +
        `${countLabel(ingestions.reduce((n, r) => n + integer(r.accepted_count), 0))} accepted and ` +
        `${countLabel(ingestions.reduce((n, r) => n + integer(r.quarantined_count), 0))} quarantined rows. ` +
        "Imports do not create logins or provision service.",
      [
        "A matching identifier does not authorize merging accounts. Source, canonical and target identities require separate verified linkage.",
        `Selected historical member appearances (${countLabel(historicalMemberAppearances)}) are not a unique-user count across cohorts or snapshot versions.`,
        "Latest cohort member counts are shown separately from historical appearances.",
        `${countLabel(exactSnapshotCount)} selected snapshot${exactSnapshotCount === 1 ? "" : "s"} carry the current project brand/environment binding.`,
        "Browser OS is not verified service-device identity. Missing provenance, unknown expiry and unresolved account boundaries block eligibility.",
      ],
      snapshotRows(snapshots, project),
      ["Synthetic import", "Validate", "Deduplicate", "Quarantine unknowns", "Freeze eligible"],
    ),
    section(
      "Membership outcomes",
      "AGGREGATED MEMBERS",
      `${historySummary(history, "snapshotMembers", "membership aggregate row")}; frozen membership is represented only as counts by controlled eligibility state; no member payload is materialized and no cross-cohort deduplication is claimed.`,
      [
        `Eligible: ${countLabel(memberStates.get("eligible") ?? 0)}.`,
        `Blocked: ${countLabel(memberStates.get("blocked") ?? 0)}.`,
        `Unknown: ${countLabel(memberStates.get("unknown") ?? 0)}.`,
        `Other controlled outcomes: ${countLabel([...memberStates.entries()].filter(([state]) => !["eligible", "blocked", "unknown"].includes(state)).reduce((sum, [, count]) => sum + count, 0))}.`,
      ],
      aggregateStatusRows(snapshotMembers, "eligibility_state", "count"),
    ),
    section(
      "Wave inventory",
      "DRY-RUN CONTROL",
      `${historySummary(history, "waves", "project-bound wave")}; ${historySummary(history, "waveMemberStates", "wave member-state aggregate")}; selected rows are summarized by state and member count.`,
      [
        `Wave states: ${waveStates}.`,
        "Dry-run state does not authorize a carrier, network, fulfillment, or subscriber write; live mode remains blocked.",
        "Wave members are associated to their frozen snapshot/cohort; operation keys and identities are omitted.",
      ],
      waveRows(waves, waveMemberStates, cohorts),
    ),
    section(
      "Exceptions",
      "DEFERRED WORK",
      `${historySummary(history, "exceptions", "exception aggregate")}; selected rows contain ` +
        `${countLabel(exceptions.reduce((sum, row) => sum + integer(row.exception_count), 0))} exception${exceptions.reduce((sum, row) => sum + integer(row.exception_count), 0) === 1 ? "" : "s"}.`,
      [
        "Exception labels are not copied because an unrestricted code can contain private prose.",
        "Counts identify deferred work by wave/snapshot/cohort and member state without exposing member identity or provider payload.",
        exceptions.length ? `${countLabel(exceptions.length)} bounded exception aggregate row${exceptions.length === 1 ? "" : "s"} returned.` : "No exception aggregate was recorded.",
      ],
      exceptions.length
        ? exceptionRows(exceptions, waves, cohorts)
        : [],
    ),
    section(
      "Approvals",
      "OWNER DECISIONS",
      `${historySummary(history, "approvals", "immutable approval record")}; selected rows are historical decisions.`,
      [
        `Decisions: ${approvals.length ? statusCount(approvals, "decision") : "none recorded"}.`,
        `${countLabel(currentApprovals)} approved decision${currentApprovals === 1 ? "" : "s"} are currently valid only after a passing linked gate evaluation.`,
        `${countLabel(expiredApprovals)} approved decision${expiredApprovals === 1 ? "" : "s"} are expired at report time.`,
        "An unexpired approval label alone is not a current gate pass.",
      ],
      [
        ["Decisions", approvals.length ? statusCount(approvals, "decision") : "none recorded"],
        ...gateDetails.slice(0, 4),
      ],
    ),
    section(
      "Evidence ledger",
      "HISTORICAL EVIDENCE",
      `${historySummary(history, "evidence", "project-bound evidence decision")}; raw payloads and rationales are withheld.`,
      [
          `Selected historical outcomes: ${countLabel(historicalPasses)} pass, ${countLabel(historicalFails)} fail, ${countLabel(historicalUnknown)} unknown.`,
        `${countLabel(approvalLinkedScopeCount)} evidence record${approvalLinkedScopeCount === 1 ? "" : "s"} are individually approval-linked with a scope reference; linkage is not certification.`,
        `${countLabel(ownerAuthoredEvidence)} evidence record${ownerAuthoredEvidence === 1 ? "" : "s"} remain Owner-supplied or unverified unless separately certified.`,
      ],
      [
        ["Pass", countLabel(historicalPasses)],
        ["Fail", countLabel(historicalFails)],
        ["Unknown", countLabel(historicalUnknown)],
      ],
    ),
    section(
      "Observability binding",
      "EXACT STORED SNAPSHOTS",
      `${historySummary(history, "observability", "stored observability snapshot")} match the exact frozen cohort, project brand, project environment, and verified membership attribution; they are not automatic provider certification.`,
      [
        "No global observability aggregate or fallback is used; only exact project/brand/environment/frozen-cohort attribution is included.",
        "Metric value, unit, denominator, measured time, observation window, freshness, completeness, availability, and classification are retained in safe form.",
        "Scope binding and approval linkage are not provider certification. Missing measurements remain unavailable, not zero or healthy.",
      ],
      observabilityMetricRows(observability),
    ),
    section(
      "Dispatch safeguards and recovery",
      "PAUSE / RECONCILE / OWNER DECISION",
      `${historySummary(history, "governance", "controlled governance entry")} frame recovery, security, rollback, and decision boundaries without copying private prose.`,
      [
        "Frozen membership and policy versions prevent silent cohort expansion. Changed eligibility must be reviewed before dispatch.",
        "Workers use bounded batches, leases and checkpoints; pause/stop fence new work. Stopping does not cancel accepted provider operations.",
        "Unknown provider outcomes require reconciliation, not blind retry. In this release, live migration adapters and provider reconciliation are unavailable.",
        "Pre-cutover cleanup and post-cutover compensation are separate. Owners must verify vendor-supported recovery and irreversible boundaries.",
      ],
      governanceRows(governance),
      ["Freeze", "Approve", "Revalidate", "Dry-run", "Pause", "Reconcile"],
    ),
    section(
      "Worker and stage limits",
      "CONTROL-PLANE HEALTH",
      `${historySummary(history, "workers", "persisted worker job")} with retry limits and staged controls are shown as actual bounded metadata, not inferred health.`,
      [
        "Workers are read-only inventory here; this report does not lease, retry, cancel, or repair a job.",
        "A queued, dead-lettered, or exhausted job is a blocker requiring control-plane review.",
      ],
      [
        ["Current activity", workers.some((row) => ["leased", "running"].includes(safeStatus(row.state)))
          ? [...new Set(workers.filter((row) => ["leased", "running"].includes(safeStatus(row.state))).map((row) =>
            ["synthetic_rehearsal", "ingestion", "reconciliation", "wave_dry_run"].includes(row.kind) ? row.kind : "unknown job"))].join(", ")
          : "No leased/running worker recorded"],
        ["Worker states", workers.length ? statusCount(workers, "state") : "none recorded"],
        ["Retry limits", workers.length ? `${countLabel(workers.reduce((sum, row) => sum + integer(row.max_attempts), 0))} configured attempts across jobs` : "not recorded"],
        ["Dead-letter jobs", countLabel(workers.filter((row) => safeStatus(row.state) === "dead_letter").length)],
        ["Runbook entries", countLabel(governance.filter((row) => safeGovernanceSection(row.section) === "staged_runbook").length)],
      ],
      configuredStages,
    ),
    section(
      "Freshness now",
      "CURRENT AS-OF CHECK",
      approvals.length
        ? `Freshness and persisted gate policies are evaluated at ${at.toISOString()} separately from historical gate outcomes.`
        : `Not evaluated: no approval policy is recorded. Report time ${at.toISOString()} does not refresh missing or old evidence.`,
      [
        `Current gate evaluation: ${countLabel(currentGatePasses)} pass, ${countLabel(currentGateFails)} fail, ${countLabel(currentGateUnknown)} unknown; unexpired approval alone is not valid.`,
        `Persisted policy requirements: ${gatePolicy}; evidence baseline references ${countLabel(baselineEvidence)}.`,
        `${countLabel(freshEvidence)} selected evidence record${freshEvidence === 1 ? "" : "s"} are timestamped no later than report time; future timestamps remain unknown. ${historySummary(history, "evidence", "evidence record")}.`,
      ],
      [
        ["Report as-of", at.toISOString()],
        ["Current gate", `${countLabel(currentGatePasses)} pass / ${countLabel(currentGateFails)} fail / ${countLabel(currentGateUnknown)} unknown; ${gateReasons}`],
        ["Timestamped evidence", `${countLabel(evidenceWithObservation)} recorded / ${countLabel(freshEvidence)} not future`],
      ],
    ),
    section(
      "Independent software rollback",
      "PRESERVE OBSERVABILITY AND HISTORY",
      "Migration code can be disabled independently of observability. Reverting software is not the same as reversing a subscriber migration or an accepted provider operation.",
      [
        "Disable migration first, quiesce dispatch and reconcile or fence in-flight leases before reverting to a compatible release.",
        "Retain additive migration tables, frozen snapshots, approvals, checkpoints and audit records. Never drop history as part of rollback.",
        "Confirm observability ingestion, dashboards and evidence reporting independently. Migration consumes evidence; it does not own those measurements.",
        "Resume only with compatible recovery access and a fresh Owner decision. Automated isolation tests do not certify a live network reversal.",
      ],
      [
        ["Software rollback", "Disable migration; preserve observability and history"],
        ["Subscriber recovery", "Separate vendor-supported, Owner-approved action"],
        ["Project approvals", `${countLabel(expiredApprovals)} expired; review before any resumption`],
      ],
      ["Disable", "Quiesce", "Retain history", "Verify monitoring", "Owner review"],
    ),
    section(
      "Audit trail",
      "METADATA ONLY",
      `${historySummary(history, "audit", "project audit category")}; selected categories contain ` +
        `${countLabel(audit.reduce((sum, row) => sum + integer(row.event_count), 0))} event${audit.reduce((sum, row) => sum + integer(row.event_count), 0) === 1 ? "" : "s"}.`,
      [
        "Recent event categories, counts and last occurrence times are shown; actor identities and private event details are withheld.",
        "Report generation and download audit records contain metadata only.",
        `${countLabel(Math.max(0, audit.length - 5))} older event categories omitted from detail; all categories contribute to the total above.`,
      ],
      audit.slice(0, 5).map((row): [string, string] => [
        safeAuditEvent(row.event_type),
        `${countLabel(row.event_count)} events; latest ${dateLabel(row.latest_at)}`,
      ]),
    ),
    section(
      "Owner next actions",
      "DECISION CHECKLIST",
      "Use this report to identify bounded follow-up work, not to bypass the migration control plane.",
      [
        "Confirm withheld cohort values and exclusions in the controlled Owner workspace.",
        "Reconfirm frozen cohort, project brand, environment, and provider evidence binding.",
        "Resolve blocked, unknown, stale, worker, and exception counts; document rollback/recovery before fresh approval.",
      ],
      [
        ["Cohorts to review", countLabel(cohorts.filter((row) => safeStatus(row.status) !== "frozen").length)],
        ["Exceptions", countLabel(exceptions.reduce((sum, row) => sum + integer(row.exception_count), 0))],
        ["Expired approvals", countLabel(expiredApprovals)],
        ["Unknown members", countLabel(memberStates.get("unknown") ?? 0)],
      ],
    ),
  ];
}

/**
 * Collect and redact one report in a pinned transaction. This function never
 * calls the normal project repository (and therefore never runs its
 * initializer or document audit side effects).
 */
export async function collectMigrationProjectReport(
  projectId: string,
  dependencies: MigrationReportSnapshotDependencies = {},
): Promise<MigrationProjectReport> {
  if (!UUID_RE.test(projectId)) {
    throw new MigrationReportSnapshotError("Migration project not found", 404, "PROJECT_NOT_FOUND");
  }
  const now = dependencies.now ?? (() => new Date());
  const at = now();
  const statementTimeoutMs = Number.isInteger(dependencies.statementTimeoutMs) &&
    Number(dependencies.statementTimeoutMs) >= 250
    ? Math.min(Number(dependencies.statementTimeoutMs), 15_000)
    : 5_000;
  const client = dependencies.client ?? await (dependencies.connect ?? (() => sessionPool.connect()))();
  const ownsClient = !dependencies.client;
  let committed = false;
  try {
    await client.query("BEGIN");
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await client.query(`SET LOCAL statement_timeout = '${statementTimeoutMs}ms'`);
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '15000ms'");

    const projectRows = await boundedQuery(
      client,
      `SELECT p.id,p.name,p.status,p.brand_id,p.environment,p.live_writes_enabled,
              (SELECT count(*) FROM data_sources d WHERE d.observability_managed=true
                AND d.brand_id=p.brand_id AND d.environment_scope=p.environment) AS monitoring_source_count,
              (SELECT COALESCE(jsonb_agg(to_jsonb(src)), '[]'::jsonb) FROM (
                SELECT d.connection_status,d.is_enabled,d.last_successful_collection_at
                  FROM data_sources d WHERE d.observability_managed=true
                    AND d.brand_id=p.brand_id AND d.environment_scope=p.environment
                  ORDER BY d.last_successful_collection_at DESC NULLS LAST,d.id LIMIT 5
              ) src) AS monitoring_sources,
              p.source_contract->>'system' AS source_contract_system,
              p.source_contract->>'status' AS source_contract_status,
              p.target_contract->>'system' AS target_contract_system,
              p.target_contract->>'status' AS target_contract_status,
              p.target_contract->>'adapter' AS target_contract_adapter,
              p.stages,p.created_at,p.updated_at,
              now() AS data_as_of
         FROM migration_projects p
        WHERE p.id=$1
        LIMIT 2`,
      [projectId],
      1,
      "project",
    );
    if (!projectRows[0]) {
      throw new MigrationReportSnapshotError("Migration project not found", 404, "PROJECT_NOT_FOUND");
    }
    const project = projectRows[0];
     const jsonBudgetRows = await boundedQuery(
      client,
       `WITH cohort_json_budget AS (
              SELECT count(*)::bigint AS cohort_record_count,
                     COALESCE(sum(octet_length(selected.rules::text) + octet_length(selected.grouping_policy::text)),0)::bigint AS cohort_json_bytes,
                     count(*) FILTER (
                       WHERE octet_length(selected.rules::text) > ${MIGRATION_REPORT_JSON_BUDGET.cohortRowBytes}
                          OR octet_length(selected.grouping_policy::text) > ${MIGRATION_REPORT_JSON_BUDGET.cohortRowBytes}
                     )::bigint AS cohort_oversized_count
                FROM (
                  SELECT c.rules,c.grouping_policy
                    FROM migration_cohorts c
                   WHERE c.project_id=$1
                   ORDER BY c.created_at,c.id
                   LIMIT ${MIGRATION_REPORT_BOUNDS.cohorts}
                ) selected
            ), ${REPORT_APPROVAL_SELECTION_CTES}, approval_json_budget AS (
              SELECT count(*)::bigint AS approval_record_count,
                     COALESCE(max(selected.report_relevant_count),0)::bigint AS approval_relevant_count,
                     COALESCE(sum(octet_length(selected.policy::text) + octet_length(selected.evidence_snapshot_ids::text)),0)::bigint AS approval_json_bytes,
                     count(*) FILTER (
                       WHERE octet_length(selected.policy::text) > ${MIGRATION_REPORT_JSON_BUDGET.approvalRowBytes}
                          OR octet_length(selected.evidence_snapshot_ids::text) > ${MIGRATION_REPORT_JSON_BUDGET.approvalRowBytes}
                     )::bigint AS approval_oversized_count
                FROM selected_report_approvals selected
            ), ${REPORT_EVIDENCE_SELECTION_CTES}, evidence_json_budget AS (
              SELECT count(*)::bigint AS evidence_record_count,
                     COALESCE(max(selected.report_referenced_count),0)::bigint AS evidence_referenced_count,
                     COALESCE(sum(octet_length(selected.payload::text)),0)::bigint AS evidence_json_bytes,
                     count(*) FILTER (
                       WHERE octet_length(selected.payload::text) > ${MIGRATION_REPORT_JSON_BUDGET.evidenceRowBytes}
                     )::bigint AS evidence_oversized_count,
                     count(*) FILTER (
                       WHERE jsonb_typeof(selected.payload->'metrics')='array'
                         AND jsonb_array_length(selected.payload->'metrics') > ${MIGRATION_REPORT_JSON_BUDGET.metricsPerSnapshot}
                     )::bigint AS evidence_metrics_oversized_count
                FROM selected_report_evidence selected
            ), ${REPORT_OBSERVABILITY_SELECTION_CTE}, observability_json_budget AS (
              SELECT count(*)::bigint AS observability_record_count,
                     COALESCE(sum(octet_length(selected.payload::text)),0)::bigint AS observability_json_bytes,
                     count(*) FILTER (
                       WHERE octet_length(selected.payload::text) > ${MIGRATION_REPORT_JSON_BUDGET.observabilityRowBytes}
                     )::bigint AS observability_oversized_count,
                     count(*) FILTER (
                       WHERE jsonb_typeof(selected.payload->'metrics')='array'
                         AND jsonb_array_length(selected.payload->'metrics') > ${MIGRATION_REPORT_JSON_BUDGET.metricsPerSnapshot}
                     )::bigint AS observability_metrics_oversized_count,
                     count(*) FILTER (
                       WHERE jsonb_typeof(selected.payload->'metrics')='array'
                         AND EXISTS (
                           SELECT 1
                             FROM jsonb_array_elements(
                               jsonb_path_query_array(
                                 CASE WHEN jsonb_typeof(selected.payload->'metrics')='array'
                                   THEN selected.payload->'metrics' ELSE '[]'::jsonb END,
                                 '$[0 to ${MIGRATION_REPORT_JSON_BUDGET.metricsPerSnapshot - 1}]'
                               )
                             ) metric
                            WHERE octet_length(metric::text) > ${MIGRATION_REPORT_JSON_BUDGET.metricRowBytes}
                         )
                     )::bigint AS observability_metric_oversized_count
                FROM selected_report_observability selected
            )
           SELECT c.*,a.*,e.*,o.*
             FROM cohort_json_budget c
            CROSS JOIN approval_json_budget a
             CROSS JOIN evidence_json_budget e
             CROSS JOIN observability_json_budget o`,
      [projectId, at],
      1,
      "JSON budget preflight",
    );
    const jsonBudget = jsonBudgetRows[0] ?? {};
    const relevantApprovalCount = integer(jsonBudget.approval_relevant_count);
    if (relevantApprovalCount > MIGRATION_REPORT_BOUNDS.approvals) {
      throw new MigrationReportSnapshotError(
        `Migration report current approval coverage exceeds its bounded detail window; ` +
        `${countLabel(relevantApprovalCount)} current/relevant approvals require review`,
        413,
        "MIGRATION_REPORT_TOO_LARGE",
      );
    }
    const referencedEvidenceCount = integer(jsonBudget.evidence_referenced_count);
    if (referencedEvidenceCount > MIGRATION_REPORT_BOUNDS.evidence) {
      throw new MigrationReportSnapshotError(
        `Migration report referenced evidence coverage exceeds its bounded detail window; ` +
        `${countLabel(referencedEvidenceCount)} referenced evidence snapshots require review`,
        413,
        "MIGRATION_REPORT_TOO_LARGE",
      );
    }
    enforceJsonBudget(jsonBudget, "cohort", {
      rowBytes: MIGRATION_REPORT_JSON_BUDGET.cohortRowBytes,
      totalBytes: MIGRATION_REPORT_JSON_BUDGET.cohortTotalBytes,
    });
    enforceJsonBudget(jsonBudget, "approval", {
      rowBytes: MIGRATION_REPORT_JSON_BUDGET.approvalRowBytes,
      totalBytes: MIGRATION_REPORT_JSON_BUDGET.approvalTotalBytes,
    });
    enforceJsonBudget(jsonBudget, "evidence", {
      rowBytes: MIGRATION_REPORT_JSON_BUDGET.evidenceRowBytes,
      totalBytes: MIGRATION_REPORT_JSON_BUDGET.evidenceTotalBytes,
    });
    enforceJsonBudget(jsonBudget, "observability", {
      rowBytes: MIGRATION_REPORT_JSON_BUDGET.observabilityRowBytes,
      totalBytes: MIGRATION_REPORT_JSON_BUDGET.observabilityTotalBytes,
    });
    if (integer(jsonBudget.evidence_metrics_oversized_count) > 0) {
      throw new MigrationReportSnapshotError(
        `Migration report evidence metrics exceed ${MIGRATION_REPORT_JSON_BUDGET.metricsPerSnapshot}; ` +
        `${countLabel(integer(jsonBudget.evidence_metrics_oversized_count))} snapshot(s) withheld`,
        413,
        "MIGRATION_REPORT_TOO_LARGE",
      );
    }
    if (
      integer(jsonBudget.observability_oversized_count) > 0 ||
      integer(jsonBudget.observability_metrics_oversized_count) > 0
    ) {
      const omitted = integer(jsonBudget.observability_oversized_count) +
        integer(jsonBudget.observability_metric_oversized_count);
      throw new MigrationReportSnapshotError(
        `Migration report observability JSON budget exceeded; ${countLabel(Math.max(1, omitted))} selected snapshot(s) withheld`,
        413,
        "MIGRATION_REPORT_TOO_LARGE",
      );
    }
    const cohorts = await boundedQuery(
      client,
      `SELECT c.id,c.status,c.rules,c.grouping_policy,c.created_at,c.updated_at
         FROM migration_cohorts c
        WHERE c.project_id=$1
        ORDER BY c.created_at,c.id
        LIMIT ${MIGRATION_REPORT_BOUNDS.cohorts + 1}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.cohorts,
      "cohorts",
    );
    const history: ReportHistoryCoverage = {};
    const sourcesResult = await boundedHistoryQuery(
      client,
      `SELECT s.id,s.source_type,s.contract_status,s.identity_joinability,s.created_at,s.updated_at,
              count(*) OVER() AS report_total_count
         FROM migration_sources s
        WHERE s.project_id=$1
         ORDER BY s.created_at DESC,s.id
         LIMIT ${MIGRATION_REPORT_BOUNDS.sources}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.sources,
      "sources",
    );
    const sources = sourcesResult.rows;
    history.sources = sourcesResult.coverage;
    const documentsResult = await boundedHistoryQuery(
      client,
      `SELECT d.kind,d.classification,d.lifecycle_status,d.approved_sanitized_at,d.created_at,
              count(*) OVER() AS report_total_count
         FROM migration_controlled_documents d
        WHERE d.project_id=$1
         ORDER BY d.created_at DESC,d.id
         LIMIT ${MIGRATION_REPORT_BOUNDS.documents}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.documents,
      "controlled documents",
    );
    const documents = documentsResult.rows;
    history.documents = documentsResult.coverage;
    const ingestionsResult = await boundedHistoryQuery(
      client,
      `SELECT j.id,j.state,j.row_count,j.accepted_count,j.quarantined_count,j.updated_at,
              count(c.id)::int AS chunk_count,
              count(*) OVER() AS report_total_count
         FROM migration_ingestion_jobs j
         LEFT JOIN migration_ingestion_chunks c ON c.ingestion_job_id=j.id
        WHERE j.project_id=$1
        GROUP BY j.id
        ORDER BY j.updated_at DESC,j.id
         LIMIT ${MIGRATION_REPORT_BOUNDS.ingestions}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.ingestions,
      "ingestion jobs",
    );
    const ingestions = ingestionsResult.rows;
    history.ingestions = ingestionsResult.coverage;
    const snapshotsResult = await boundedHistoryQuery(
      client,
      `WITH ranked_snapshots AS (
             SELECT s.id,s.cohort_id,s.version,s.policy_version,s.catalog_version,s.brand_id,s.environment,
                    s.migration_path,s.member_count,s.created_at,
                    row_number() OVER (
                      PARTITION BY s.cohort_id
                      ORDER BY s.version DESC,s.created_at DESC,s.id
                    ) AS cohort_version_rank,
                    count(*) OVER() AS report_total_count
               FROM migration_cohort_snapshots s
               JOIN migration_cohorts c ON c.id=s.cohort_id
              WHERE c.project_id=$1
           ), latest AS (
             SELECT *
               FROM ranked_snapshots
              WHERE cohort_version_rank=1
              ORDER BY created_at DESC,id
              LIMIT ${MIGRATION_REPORT_BOUNDS.cohorts}
           ), historical AS (
             SELECT *
               FROM ranked_snapshots
              WHERE cohort_version_rank>1
              ORDER BY created_at DESC,id
              LIMIT ${Math.max(0, MIGRATION_REPORT_BOUNDS.snapshots - MIGRATION_REPORT_BOUNDS.cohorts)}
           )
           SELECT selected.id,selected.cohort_id,selected.version,selected.policy_version,
                  selected.catalog_version,selected.brand_id,selected.environment,
                  selected.migration_path,selected.member_count,selected.created_at,
                  selected.report_total_count
             FROM (
               SELECT * FROM latest
               UNION ALL
               SELECT * FROM historical
             ) selected
            ORDER BY selected.cohort_version_rank,selected.created_at DESC,selected.id
            LIMIT ${MIGRATION_REPORT_BOUNDS.snapshots}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.snapshots,
      "frozen snapshots",
    );
    const snapshots = snapshotsResult.rows;
    history.snapshots = snapshotsResult.coverage;
    const snapshotMembersResult = await boundedHistoryQuery(
      client,
      `SELECT cm.snapshot_id,s.cohort_id,s.version,cm.eligibility_state,count(*)::bigint AS count,
              count(*) OVER() AS report_total_count
         FROM migration_cohort_members cm
         JOIN migration_cohort_snapshots s ON s.id=cm.snapshot_id
         JOIN migration_cohorts c ON c.id=s.cohort_id
        WHERE c.project_id=$1
         GROUP BY cm.snapshot_id,s.cohort_id,s.version,cm.eligibility_state
         ORDER BY cm.snapshot_id DESC,cm.eligibility_state
         LIMIT ${MIGRATION_REPORT_BOUNDS.snapshotMembers}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.snapshotMembers,
      "snapshot member aggregates",
    );
    const snapshotMembers = snapshotMembersResult.rows;
    history.snapshotMembers = snapshotMembersResult.coverage;
    const wavesResult = await boundedHistoryQuery(
      client,
      `SELECT w.id,w.snapshot_id,s.cohort_id,s.version AS snapshot_version,
              w.mode,w.state,w.created_at,w.updated_at,count(wm.id)::bigint AS member_count,
              count(*) OVER() AS report_total_count
         FROM migration_waves w
          JOIN migration_cohort_snapshots s ON s.id=w.snapshot_id
          JOIN migration_cohorts c ON c.id=s.cohort_id
         LEFT JOIN migration_wave_members wm ON wm.wave_id=w.id
        WHERE w.project_id=$1
         GROUP BY w.id,s.id,s.cohort_id,s.version
        ORDER BY w.created_at DESC,w.id
         LIMIT ${MIGRATION_REPORT_BOUNDS.waves}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.waves,
      "waves",
    );
    const waves = wavesResult.rows;
    history.waves = wavesResult.coverage;
    const waveMemberStatesResult = await boundedHistoryQuery(
      client,
      `SELECT wm.wave_id,wm.state,count(*)::bigint AS member_count,
              count(*) OVER() AS report_total_count
         FROM migration_wave_members wm
         JOIN migration_waves w ON w.id=wm.wave_id
         JOIN migration_cohort_snapshots s ON s.id=w.snapshot_id
         JOIN migration_cohorts c ON c.id=s.cohort_id
        WHERE w.project_id=$1
        GROUP BY wm.wave_id,wm.state
        ORDER BY wm.wave_id,wm.state
         LIMIT ${MIGRATION_REPORT_BOUNDS.snapshotMembers}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.snapshotMembers,
      "wave member states",
    );
    const waveMemberStates = waveMemberStatesResult.rows;
    history.waveMemberStates = waveMemberStatesResult.coverage;
    const exceptionsResult = await boundedHistoryQuery(
      client,
      `SELECT w.id AS wave_id,w.snapshot_id,s.cohort_id,wm.state,count(*)::bigint AS exception_count,
              count(*) OVER() AS report_total_count
         FROM migration_wave_members wm
         JOIN migration_waves w ON w.id=wm.wave_id
          JOIN migration_cohort_snapshots s ON s.id=w.snapshot_id
          JOIN migration_cohorts c ON c.id=s.cohort_id
        WHERE w.project_id=$1 AND wm.exception_code IS NOT NULL
         GROUP BY w.id,w.snapshot_id,s.cohort_id,wm.state
          ORDER BY w.id DESC,wm.state
         LIMIT ${MIGRATION_REPORT_BOUNDS.exceptions}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.exceptions,
      "exceptions",
    );
    const exceptions = exceptionsResult.rows;
    history.exceptions = exceptionsResult.coverage;
    const approvalsResult = await boundedHistoryQuery(
      client,
      `WITH ${REPORT_APPROVAL_SELECTION_CTES}
       SELECT selected.id,selected.snapshot_id,selected.decision,selected.policy_version,
              selected.policy,selected.evidence_snapshot_ids,selected.expires_at,selected.created_at,
              selected.report_total_count,selected.report_relevant_count
         FROM selected_report_approvals selected`,
      [projectId, at],
      MIGRATION_REPORT_BOUNDS.approvals,
      "approvals",
    );
    const approvals = approvalsResult.rows;
    const selectedRelevantApprovals = Math.max(
      ...approvals.map((row) => integer(row.report_relevant_count)),
      0,
    );
    if (selectedRelevantApprovals > MIGRATION_REPORT_BOUNDS.approvals) {
      throw new MigrationReportSnapshotError(
        `Migration report current approval coverage exceeds its bounded detail window; ` +
        `${countLabel(selectedRelevantApprovals)} current/relevant approvals require review`,
        413,
        "MIGRATION_REPORT_TOO_LARGE",
      );
    }
    history.approvals = approvalsResult.coverage;
    const evidenceResult = await boundedHistoryQuery(
      client,
      `WITH ${REPORT_APPROVAL_SELECTION_CTES}, ${REPORT_EVIDENCE_SELECTION_CTES}
       SELECT e.id,e.provider,e.provider_version,e.scope_reference,e.outcome,e.created_at,
              e.report_total_count,e.report_referenced_count,
              e.payload->>'observedAt' AS observed_at,
              e.payload->>'baselineReference' AS baseline_reference,
              e.payload->'window'->>'from' AS window_from,
              e.payload->'window'->>'to' AS window_to,
               CASE WHEN jsonb_typeof(e.payload->'metrics')='array'
                    THEN jsonb_array_length(e.payload->'metrics') ELSE 0 END AS metric_count,
               CASE WHEN jsonb_typeof(e.payload->'metrics')='array'
                    THEN greatest(jsonb_array_length(e.payload->'metrics') - ${MIGRATION_REPORT_JSON_BUDGET.metricsPerSnapshot},0)
                    ELSE 0 END AS metric_omitted_count,
                /* bounded metric projection preserves metricId/value/unit/denominator/
                   measuredAt/freshnessSeconds/completeness/availability */
                (
                   SELECT COALESCE(jsonb_path_query_array(
                   CASE WHEN jsonb_typeof(e.payload->'metrics')='array'
                     THEN e.payload->'metrics' ELSE '[]'::jsonb END,
                   '$[0 to ${MIGRATION_REPORT_JSON_BUDGET.metricsPerSnapshot - 1}]'
                 ), '[]'::jsonb)
              ) AS metrics
         FROM selected_report_evidence e
        ORDER BY e.evidence_priority,e.created_at DESC,e.id`,
      [projectId, at],
      MIGRATION_REPORT_BOUNDS.evidence,
      "evidence snapshots",
    );
    const evidence = evidenceResult.rows;
    const selectedReferencedEvidence = Math.max(
      ...evidence.map((row) => integer(row.report_referenced_count)),
      0,
    );
    if (selectedReferencedEvidence > MIGRATION_REPORT_BOUNDS.evidence) {
      throw new MigrationReportSnapshotError(
        `Migration report referenced evidence coverage exceeds its bounded detail window; ` +
        `${countLabel(selectedReferencedEvidence)} referenced evidence snapshots require review`,
        413,
        "MIGRATION_REPORT_TOO_LARGE",
      );
    }
    history.evidence = evidenceResult.coverage;
    // This query is intentionally anchored through the project's immutable
    // snapshot and exact membership_snapshot_id. There is no global fallback.
    const observabilityResult = await boundedHistoryQuery(
      client,
      `WITH ${REPORT_OBSERVABILITY_SELECTION_CTE}
       SELECT o.id,o.evidence_version,o.membership_snapshot_id,o.brand_id,o.created_at,
               o.report_total_count,
               o.payload->'scope'->>'environment' AS environment,
               o.payload->>'baselineEvidenceId' AS baseline_evidence_id,
               o.payload->>'sourceWatermark' AS source_watermark,
               true AS exact_binding,
               CASE WHEN jsonb_typeof(o.payload->'metrics')='array'
                    THEN jsonb_array_length(o.payload->'metrics') ELSE 0 END AS metric_count,
                CASE WHEN jsonb_typeof(o.payload->'metrics')='array'
                     THEN greatest(jsonb_array_length(o.payload->'metrics') - ${MIGRATION_REPORT_JSON_BUDGET.metricsPerSnapshot},0)
                     ELSE 0 END AS metric_omitted_count,
               /* bounded metric projection preserves metricId/value/unit/denominator/
                  measuredAt/freshnessSeconds/completeness/availability */
               (
                  SELECT COALESCE(jsonb_path_query_array(
                    CASE WHEN jsonb_typeof(o.payload->'metrics')='array'
                      THEN o.payload->'metrics' ELSE '[]'::jsonb END,
                    '$[0 to ${MIGRATION_REPORT_JSON_BUDGET.metricsPerSnapshot - 1}]'
                  ), '[]'::jsonb)
               ) AS metrics,
               o.payload->'window'->>'from' AS window_from,
               o.payload->'window'->>'to' AS window_to
          FROM selected_report_observability o`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.observability,
      "observability snapshots",
    );
    const observability = observabilityResult.rows;
    history.observability = observabilityResult.coverage;
    const governanceResult = await boundedHistoryQuery(
      client,
      `SELECT g.section,g.status,
              count(*) OVER() AS report_total_count,
              CASE WHEN g.section='staged_runbook'
                   THEN g.payload->>'stage' ELSE NULL END AS stage
         FROM migration_governance_entries g
         WHERE g.project_id=$1
         ORDER BY g.created_at DESC,g.id
         LIMIT ${MIGRATION_REPORT_BOUNDS.governance}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.governance,
      "governance entries",
    );
    const governance = governanceResult.rows;
    history.governance = governanceResult.coverage;
    const workersResult = await boundedHistoryQuery(
      client,
      `SELECT j.kind,j.state,j.attempts,j.max_attempts,
              count(*) OVER() AS report_total_count
         FROM migration_worker_jobs j
        WHERE j.project_id=$1
        ORDER BY j.updated_at DESC,j.id
         LIMIT ${MIGRATION_REPORT_BOUNDS.workers}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.workers,
      "worker jobs",
    );
    const workers = workersResult.rows;
    history.workers = workersResult.coverage;
    const auditResult = await boundedHistoryQuery(
      client,
      `SELECT a.event_type,count(*)::bigint AS event_count,max(a.created_at) AS latest_at,
              count(*) OVER() AS report_total_count
         FROM migration_audit_events a
        WHERE a.project_id=$1
          AND NOT EXISTS (
            SELECT 1 FROM migration_simulation_project_state ps
            WHERE ps.project_id=a.project_id AND ps.execution_mode='real'
              AND (
                a.details->>'synthetic'='true'
                OR a.event_type LIKE 'simulation\\_%' ESCAPE '\\'
                OR EXISTS (
                  SELECT 1 FROM migration_simulation_archives ar
                  WHERE ar.project_id=a.project_id
                    AND (ar.run_id=a.details->>'runId' OR ar.run_id=a.details->>'canonicalSimulationRunId')
                )
              )
          )
        GROUP BY a.event_type
        ORDER BY latest_at DESC,a.event_type
         LIMIT ${MIGRATION_REPORT_BOUNDS.audit}`,
      [projectId],
      MIGRATION_REPORT_BOUNDS.audit,
      "audit events",
    );
    const audit = auditResult.rows;
    history.audit = auditResult.coverage;
    const simulationSummary = await readSimulationReportSummary(client, projectId);
    await client.query("COMMIT");
    committed = true;

    const projectName = safeProjectName(project.name);
    const generatedAt = at.toISOString();
    const dataAsOf = safeDate(project.data_as_of, at);
    const report: MigrationProjectReport = {
      reportId: randomUUID(),
      templateVersion: MIGRATION_REPORT_TEMPLATE_VERSION,
      generatedAt,
      dataAsOf,
      projectName: projectName.name,
      projectId,
      sections: reportSections({
        project,
        projectName,
        cohorts,
        sources,
        documents,
        ingestions,
        snapshots,
        snapshotMembers,
        waves,
        waveMemberStates,
        exceptions,
        approvals,
        evidence,
        observability,
        governance,
        workers,
        audit,
        history,
        at,
      }),
    };
    annotateSimulationReport(report, simulationSummary);
    if (report.sections.length !== 20) {
      throw new MigrationReportSnapshotError("Migration report template must contain exactly twenty sections");
    }
    assertReportModelCapacity(report.sections);
    return report;
  } catch (error) {
    if (!committed) await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof MigrationReportSnapshotError) throw error;
    const pgCode = (error as { code?: string } | null)?.code;
    if (pgCode === "57014") {
      throw new MigrationReportSnapshotError("Migration report read timed out", 503, "MIGRATION_REPORT_TIMEOUT");
    }
    throw new MigrationReportSnapshotError("Migration report data could not be read", 503, "MIGRATION_REPORT_READ_FAILED");
  } finally {
    if (ownsClient) client.release?.();
  }
}

/** Explicit alias used by route and focused route-contract tests. */
export const buildMigrationProjectReport = collectMigrationProjectReport;