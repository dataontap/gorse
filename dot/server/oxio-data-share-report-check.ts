/**
 * A bounded, single Data Usage report check. This is NOT the subscriber collector.
 *
 * The caller supplies a transport and the read-only live discovery helper.
 * There is deliberately no default transport, environment evidence, or assumed
 * report schema. Reviewed evidence is a trusted injection boundary: only a
 * reviewer/provider-confirmed artifact may populate it, never environment flags
 * or an operator's assertion that credentials are production-scoped.
 *
 * Only the unique run marker and analytics resource IDs may leave this
 * invocation; subscriber/brand IDs, provider payloads and URLs must not.
 * A pending cleanup result requires operator reconciliation; a bounded listing
 * cannot prove absence after an uncertain mutation or an in-flight report job.
 */
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { DataShareTransport } from "./oxio-data-share";

const ROOT = "/v2/analytics";
const PRODUCTION_ORIGIN = "https://api.brandvno.com";
const DAY_MS = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DataShareReportSchema {
  format: "json-array" | "json-data-array" | "csv";
  /** Complete provider-confirmed column set, including non-aggregated fields. */
  columns: readonly string[];
  brandField: string;
  dateField: string;
  dateEncoding: "utc-day" | "utc-timestamp";
  amountField: string;
  amountEncoding: "number" | "integer-string";
  /** Only integer byte volumes are supported; other units fail closed. */
  amountUnit: "bytes";
  amountSemantic: "data-volume";
}

export interface ReviewedDataShareEvidence {
  scope: {
    provenance: "independent-review";
    reviewReference: string;
    productionBrandId: string;
    credentialBrandIds: readonly string[];
    apiOrigin: string;
    /** Bind the reviewed credential scope to the very transport being used. */
    transport: DataShareTransport;
  };
  providerContract: {
    provenance: "provider-confirmation";
    confirmationReference: string;
    templateId: string;
    downloadOrigins: readonly string[];
    queryEndBoundary: "inclusive" | "exclusive";
    schema: DataShareReportSchema;
  };
}

export interface DataShareReportCheckLimits {
  maxPolls: number;
  maxPages: number;
  pollDelayMs: number;
  requestTimeoutMs: number;
  totalTimeoutMs: number;
  cleanupTimeoutMs: number;
  maxRows: number;
  maxDownloadBytes: number;
}

const DEFAULT_LIMITS: DataShareReportCheckLimits = {
  maxPolls: 5, maxPages: 5, pollDelayMs: 1_000,
  requestTimeoutMs: 10_000, totalTimeoutMs: 90_000, cleanupTimeoutMs: 20_000,
  maxRows: 10_000, maxDownloadBytes: 5 * 1024 * 1024,
};
const MAX_LIMITS: DataShareReportCheckLimits = {
  ...DEFAULT_LIMITS, maxPolls: 10, totalTimeoutMs: 120_000,
};

export interface DataShareReportCheckOptions {
  transport: DataShareTransport;
  discoverTemplates: (transport: DataShareTransport) => Promise<{
    templates: { templateId: string; description: string }[];
    pageCount: number;
  }>;
  configuredProductionBrandId?: string | null;
  configuredApiOrigin?: string;
  reviewedEvidence?: ReviewedDataShareEvidence | null;
  /** Optional YYYY-MM-DD; must be one of the last seven completed UTC days. */
  day?: string;
  now?: Date;
  limits?: Partial<DataShareReportCheckLimits>;
  /**
   * Optional durable ledger seam. The caller must durably flush an entry before
   * resolving. A failed pre-mutation entry prevents that mutation; later ledger
   * failures never suppress best-effort cleanup. Entries contain no private rows,
   * subscriber/brand identifiers, credential references, or download URLs.
   */
  recordLedger?: (entry: DataShareReportCheckLedgerEntry) => Promise<void>;
}

export interface DataShareReportRunMetadata {
  marker: string;
  templateId: string;
  queryStartTs: string;
  queryEndTs: string;
  queryIds: string[];
  scheduleIds: string[];
  reportIds: string[];
}

export interface DataShareReportCheckLedgerEntry {
  phase: "before-query" | "query-known" | "before-schedule" | "schedule-known" | "reports-known" | "finished";
  run: DataShareReportRunMetadata;
  cleanupStatus: DataShareReportCheckResult["cleanup"]["status"];
  cleanupReasons: Code[];
}

type Code =
  | "discovery_failed" | "invalid_limits" | "data_usage_template_unavailable"
  | "scope_evidence_unavailable" | "provider_contract_unavailable"
  | "transport_metadata_unavailable" | "invalid_day"
  | "request_timeout" | "time_budget_exhausted" | "request_failed"
  | "invalid_envelope" | "page_limit" | "pagination_cycle" | "unsafe_pagination"
  | "query_outcome_unknown" | "schedule_outcome_unknown"
  | "invalid_report" | "multiple_reports" | "report_failed" | "poll_limit"
  | "unsafe_download" | "invalid_download" | "schema_mismatch"
  | "invalid_amount" | "date_boundary_violation" | "empty_download"
  | "row_limit" | "no_scoped_rows"
  | "mutation_outcome_unknown" | "reconciliation_failed"
  | "ownership_ambiguous" | "cleanup_failed" | "late_creation_possible" | "ledger_failed";

export interface DataShareReportCheckResult {
  /** Safe analytics-resource metadata for persisting actionable reconciliation. */
  run: DataShareReportRunMetadata | null;
  inventory: null | {
    pageCount: number;
    templateCount: number;
    dataUsageMatches: number;
  };
  scope: null | {
    environment: "production";
    brand: "configured-production";
    credentialScope: "exact-brand";
  };
  date: null | { day: string; startInclusive: string; endExclusive: string };
  report: {
    status: "unavailable" | "validated" | "empty";
    reason: Code | null;
    schema: null | { format: DataShareReportSchema["format"]; columnCount: number; amountUnit: "bytes" };
    counts: null | { matchedRows: number; excludedBrandRows: number };
    amount: null | { total: number; unit: "bytes" };
  };
  cleanup: {
    status: "not-needed" | "confirmed" | "pending-reconciliation";
    tracked: { queries: number; schedules: number; reports: number };
    reasons: Code[];
  };
}

class CheckFailure extends Error {
  constructor(readonly code: Code) { super(code); }
}
function fail(code: Code): never { throw new CheckFailure(code); }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("invalid_envelope");
  return value as Record<string, unknown>;
}
function validId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}
function errorCode(error: unknown): Code {
  return error instanceof CheckFailure ? error.code : "request_failed";
}
function limitsFor(input?: Partial<DataShareReportCheckLimits>): DataShareReportCheckLimits {
  const limits = { ...DEFAULT_LIMITS, ...input };
  for (const key of Object.keys(DEFAULT_LIMITS) as (keyof DataShareReportCheckLimits)[]) {
    const value = limits[key];
    if (!Number.isSafeInteger(value) || value < (key === "pollDelayMs" ? 0 : 1) || value > MAX_LIMITS[key]) {
      fail("invalid_limits");
    }
  }
  return limits;
}

/** Bounds waiting even for an injected transport that never settles. */
async function timed<T>(work: () => Promise<T>, timeoutMs: number, deadline: number): Promise<T> {
  const remaining = deadline - performance.now();
  if (remaining <= 0) fail("time_budget_exhausted");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new CheckFailure("request_timeout")), Math.min(timeoutMs, remaining));
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function parseDay(day: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) fail("invalid_day");
  const value = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(value) || new Date(value).toISOString().slice(0, 10) !== day) fail("invalid_day");
  return value;
}

function selectDay(now: Date, chosen?: string): NonNullable<DataShareReportCheckResult["date"]> {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) fail("invalid_day");
  const today = parseDay(now.toISOString().slice(0, 10));
  const start = chosen === undefined ? today - DAY_MS : parseDay(chosen);
  if (start >= today || start < today - 7 * DAY_MS) fail("invalid_day");
  return {
    day: new Date(start).toISOString().slice(0, 10),
    startInclusive: new Date(start).toISOString(),
    endExclusive: new Date(start + DAY_MS).toISOString(),
  };
}

function validateSchema(schema: DataShareReportSchema): void {
  if (!schema || !["json-array", "json-data-array", "csv"].includes(schema.format) ||
    !Array.isArray(schema.columns) || schema.columns.length < 3 || schema.columns.length > 100 ||
    schema.columns.some((key) => typeof key !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(key)) ||
    new Set(schema.columns).size !== schema.columns.length ||
    new Set([schema.brandField, schema.dateField, schema.amountField]).size !== 3 ||
    ![schema.brandField, schema.dateField, schema.amountField].every((key) => schema.columns.includes(key)) ||
    !["utc-day", "utc-timestamp"].includes(schema.dateEncoding) ||
    !["number", "integer-string"].includes(schema.amountEncoding) ||
    (schema.format === "csv" && schema.amountEncoding !== "integer-string") ||
    schema.amountUnit !== "bytes" || schema.amountSemantic !== "data-volume") {
    fail("provider_contract_unavailable");
  }
}

function reviewedContract(
  options: DataShareReportCheckOptions, templateId: string,
): ReviewedDataShareEvidence["providerContract"] {
  const evidence = options.reviewedEvidence;
  const scope = evidence?.scope;
  const brand = options.configuredProductionBrandId;
  if (!brand || !brand.trim() || brand !== brand.trim() || brand === "*" ||
    options.configuredApiOrigin !== PRODUCTION_ORIGIN ||
    !scope || scope.provenance !== "independent-review" ||
    typeof scope.reviewReference !== "string" || !scope.reviewReference.trim() ||
    scope.transport !== options.transport || scope.apiOrigin !== PRODUCTION_ORIGIN ||
    scope.productionBrandId !== brand || !Array.isArray(scope.credentialBrandIds) ||
    scope.credentialBrandIds.length !== 1 || scope.credentialBrandIds[0] !== brand) {
    fail("scope_evidence_unavailable");
  }
  const contract = evidence?.providerContract;
  if (!contract || contract.provenance !== "provider-confirmation" ||
    typeof contract.confirmationReference !== "string" || !contract.confirmationReference.trim() ||
    contract.templateId !== templateId ||
    !["inclusive", "exclusive"].includes(contract.queryEndBoundary) ||
    !Array.isArray(contract.downloadOrigins) || !contract.downloadOrigins.length ||
    contract.downloadOrigins.length > 5) fail("provider_contract_unavailable");
  for (const origin of contract.downloadOrigins) {
    let url: URL;
    try { url = new URL(origin); } catch { fail("provider_contract_unavailable"); }
    if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password ||
      url.port || url.hostname === "localhost" || /^[\d.]+$/.test(url.hostname) ||
      url.hostname.startsWith("[")) fail("provider_contract_unavailable");
  }
  validateSchema(contract.schema);
  return contract;
}

function nextPath(next: string, endpoint: string): string {
  let url: URL;
  try { url = new URL(next, PRODUCTION_ORIGIN); } catch { fail("unsafe_pagination"); }
  if (url.origin !== PRODUCTION_ORIGIN || url.username || url.password || url.hash ||
    url.pathname !== endpoint) fail("unsafe_pagination");
  return `${url.pathname}${url.search}`;
}

/** Strict, bounded CSV parser: quoted newlines and escaped quotes are supported. */
function csvRows(text: string, maxRows: number): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let state: "start" | "plain" | "quoted" | "closed" = "start";
  const finishField = () => { row.push(field); field = ""; state = "start"; };
  const finishRow = () => {
    finishField(); rows.push(row); row = [];
    if (rows.length > maxRows + 1) fail("row_limit");
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (state === "quoted") {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else state = "closed";
      } else field += c;
    } else if (c === ",") finishField();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      finishRow();
    } else if (c === '"' && state === "start") state = "quoted";
    else {
      if (state === "closed" || c === '"') fail("schema_mismatch");
      field += c; state = "plain";
    }
  }
  if (state === "quoted") fail("schema_mismatch");
  if (field || row.length || state !== "start") finishRow();
  return rows;
}

function aggregate(
  text: string, schema: DataShareReportSchema, brand: string,
  date: NonNullable<DataShareReportCheckResult["date"]>, limits: DataShareReportCheckLimits,
): Pick<DataShareReportCheckResult["report"], "status" | "reason" | "schema" | "counts" | "amount"> {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > limits.maxDownloadBytes) fail("invalid_download");
  if (!text.trim()) fail("empty_download");
  let rows: unknown[];
  if (schema.format === "csv") {
    const parsed = csvRows(text, limits.maxRows);
    const headers = parsed.shift();
    if (!headers || headers.length !== schema.columns.length ||
      !headers.every((key, index) => key === schema.columns[index])) fail("schema_mismatch");
    rows = parsed.map((values) => {
      if (values.length !== headers.length) fail("schema_mismatch");
      return Object.fromEntries(headers.map((key, index) => [key, values[index]]));
    });
  } else {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { fail("schema_mismatch"); }
    if (schema.format === "json-data-array") {
      const root = object(parsed);
      if (Object.keys(root).length !== 1 || !("data" in root)) fail("schema_mismatch");
      parsed = root.data;
    }
    if (!Array.isArray(parsed)) fail("schema_mismatch");
    rows = parsed;
  }
  if (rows.length > limits.maxRows) fail("row_limit");
  let matchedRows = 0;
  let excludedBrandRows = 0;
  let total = 0;
  const start = Date.parse(date.startInclusive);
  const end = Date.parse(date.endExclusive);
  for (const value of rows) {
    if (!value || typeof value !== "object" || Array.isArray(value)) fail("schema_mismatch");
    const row = value as Record<string, unknown>;
    const keys = Object.keys(row);
    if (keys.length !== schema.columns.length || !keys.every((key) => schema.columns.includes(key))) fail("schema_mismatch");
    const rowBrand = row[schema.brandField];
    if (typeof rowBrand !== "string" || !rowBrand) fail("schema_mismatch");
    // Never normalize brand IDs or aggregate foreign-brand dates/amounts.
    if (rowBrand !== brand) { excludedBrandRows++; continue; }
    const rawDate = row[schema.dateField];
    if (typeof rawDate !== "string") fail("schema_mismatch");
    let timestamp: number;
    if (schema.dateEncoding === "utc-day") {
      try { timestamp = parseDay(rawDate); } catch { fail("date_boundary_violation"); }
    } else {
      if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?Z$/.test(rawDate)) {
        fail("date_boundary_violation");
      }
      try { parseDay(rawDate.slice(0, 10)); } catch { fail("date_boundary_violation"); }
      timestamp = Date.parse(rawDate);
    }
    if (!Number.isFinite(timestamp) || timestamp < start || timestamp >= end) fail("date_boundary_violation");
    const rawAmount = row[schema.amountField];
    if (schema.amountEncoding === "number" ? typeof rawAmount !== "number" :
      typeof rawAmount !== "string" || !/^(0|[1-9]\d*)$/.test(rawAmount)) fail("invalid_amount");
    const amount = Number(rawAmount);
    if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isSafeInteger(total + amount)) fail("invalid_amount");
    total += amount; matchedRows++;
  }
  return {
    status: matchedRows ? "validated" : "empty",
    reason: matchedRows ? null : "no_scoped_rows",
    schema: { format: schema.format, columnCount: schema.columns.length, amountUnit: "bytes" },
    counts: { matchedRows, excludedBrandRows },
    // An empty report is not a measured zero.
    amount: matchedRows ? { total, unit: "bytes" } : null,
  };
}

export async function runOxioDataShareReportCheck(options: DataShareReportCheckOptions): Promise<DataShareReportCheckResult> {
  const result: DataShareReportCheckResult = {
    run: null, inventory: null, scope: null, date: null,
    report: { status: "unavailable", reason: null, schema: null, counts: null, amount: null },
    cleanup: { status: "not-needed", tracked: { queries: 0, schedules: 0, reports: 0 }, reasons: [] },
  };
  let limits: DataShareReportCheckLimits;
  try { limits = limitsFor(options.limits); } catch (error) {
    result.report.reason = errorCode(error); return result;
  }
  const t = options.transport;
  const deadline = performance.now() + limits.totalTimeoutMs;
  let templateId: string;
  // Discovery is always the first carrier operation. Even partial discovery
  // results are discarded on failure; there is no mutation/cleanup on this path.
  try {
    const discovery = await timed(() => options.discoverTemplates(t), limits.requestTimeoutMs, deadline);
    if (!discovery || !Array.isArray(discovery.templates) ||
      !Number.isSafeInteger(discovery.pageCount) || discovery.pageCount < 1 ||
      discovery.pageCount > limits.maxPages || discovery.templates.length > limits.maxRows ||
      discovery.templates.some((row) => !row || !validId(row.templateId) || typeof row.description !== "string") ||
      new Set(discovery.templates.map((row) => row.templateId)).size !== discovery.templates.length) {
      fail("discovery_failed");
    }
    const data = discovery.templates.filter((row) => row.description === "Data Usage");
    result.inventory = { pageCount: discovery.pageCount, templateCount: discovery.templates.length, dataUsageMatches: data.length };
    if (data.length !== 1) fail("data_usage_template_unavailable");
    templateId = data[0].templateId;
  } catch (error) {
    // Template selection failure has a valid inventory; discovery failure does not.
    result.report.reason = error instanceof CheckFailure && error.code === "data_usage_template_unavailable"
      ? error.code : "discovery_failed";
    return result;
  }
  let contract: ReviewedDataShareEvidence["providerContract"];
  const now = options.now ?? new Date();
  try {
    result.date = selectDay(now, options.day);
    contract = reviewedContract(options, templateId);
    result.scope = { environment: "production", brand: "configured-production", credentialScope: "exact-brand" };
    if (!t.requestPage) fail("transport_metadata_unavailable");
  } catch (error) {
    result.report.reason = errorCode(error); return result;
  }
  const date = result.date!;
  const name = `one-data-usage-${randomUUID()}`;
  const query = {
    name, description: "One completed UTC day Data Usage check",
    dateRangeType: "ABSOLUTE", templateId, startTs: date.startInclusive,
    endTs: contract.queryEndBoundary === "exclusive" ? date.endExclusive
      : new Date(Date.parse(date.endExclusive) - 1).toISOString(),
  };
  const scheduleStart = now.toISOString();
  let queryId: string | undefined;
  const queryIds = new Set<string>();
  const scheduleIds = new Set<string>();
  const reportIds = new Set<string>();
  const inFlightReportIds = new Set<string>();
  let queryAttempted = false;
  let scheduleAttempted = false;
  let uncertainQuery = false;
  let uncertainSchedule = false;
  let phaseDeadline = deadline;
  const syncRun = () => {
    result.run = {
      marker: name, templateId, queryStartTs: query.startTs, queryEndTs: query.endTs,
      queryIds: [...queryIds], scheduleIds: [...scheduleIds], reportIds: [...reportIds],
    };
  };
  const record = async (phase: DataShareReportCheckLedgerEntry["phase"]) => {
    syncRun();
    if (!options.recordLedger) return;
    const entry: DataShareReportCheckLedgerEntry = {
      phase,
      run: {
        ...result.run!,
        queryIds: [...queryIds], scheduleIds: [...scheduleIds], reportIds: [...reportIds],
      },
      cleanupStatus: result.cleanup.status, cleanupReasons: [...result.cleanup.reasons],
    };
    try {
      await timed(() => options.recordLedger!(entry), limits.requestTimeoutMs, phaseDeadline);
    } catch { fail("ledger_failed"); }
  };
  const request = (method: string, path: string, body?: unknown) =>
    timed(() => t.request(method, path, body), limits.requestTimeoutMs, phaseDeadline);
  const list = async (collection: "queries" | "schedules" | "reports"): Promise<Record<string, unknown>[]> => {
    const endpoint = `${ROOT}/${collection}`;
    let path = endpoint;
    const visited = new Set<string>();
    const rows: Record<string, unknown>[] = [];
    for (let page = 0; page < limits.maxPages; page++) {
      if (visited.has(path)) fail("pagination_cycle");
      visited.add(path);
      const response = await timed(() => t.requestPage!("GET", path), limits.requestTimeoutMs, phaseDeadline);
      const root = object(response.body);
      if (!Array.isArray(root.data)) fail("invalid_envelope");
      rows.push(...root.data.map(object));
      if (rows.length > limits.maxRows) fail("row_limit");
      if (response.next === undefined || response.next === "") return rows;
      if (typeof response.next !== "string") fail("unsafe_pagination");
      path = nextPath(response.next, endpoint);
    }
    fail("page_limit");
  };
  const ownQuery = (row: Record<string, unknown>) =>
    row.name === name && row.templateId === templateId && row.dateRangeType === "ABSOLUTE" &&
    row.startTs === query.startTs && row.endTs === query.endTs;
  const ownSchedule = (row: Record<string, unknown>) =>
    row.queryId === queryId && row.scheduleType === "ONCE" &&
    row.frequency === "DAILY" && row.startTs === scheduleStart;
  const rememberReport = (row: Record<string, unknown>): boolean => {
    if (row.queryId !== queryId || typeof row.scheduleId !== "string" || !scheduleIds.has(row.scheduleId)) return false;
    if (!validId(row.reportId)) fail("invalid_report");
    reportIds.add(row.reportId);
    if (!["NEW", "COMPLETED", "FAILED"].includes(String(row.status))) fail("invalid_report");
    if (row.status === "NEW") inFlightReportIds.add(row.reportId);
    else inFlightReportIds.delete(row.reportId);
    return true;
  };
  const pending = (code: Code) => {
    result.cleanup.status = "pending-reconciliation";
    if (!result.cleanup.reasons.includes(code)) result.cleanup.reasons.push(code);
  };
  try {
    await record("before-query");
    // Set attempted/uncertain BEFORE dispatch: timeouts cannot cancel a POST.
    queryAttempted = true; uncertainQuery = true;
    const created = object(object(await request("POST", `${ROOT}/queries`, { query })).data);
    if (!validId(created.queryId) || !ownQuery(created)) fail("query_outcome_unknown");
    queryId = created.queryId; queryIds.add(queryId); uncertainQuery = false;
    await record("query-known");
    const schedule = {
      queryId, scheduleType: "ONCE", frequency: "DAILY", startTs: scheduleStart, status: "ACTIVE",
    };
    await record("before-schedule");
    scheduleAttempted = true; uncertainSchedule = true;
    // POST /schedules returns a bare schedule, not a { data: ... } envelope.
    const createdSchedule = object(await request("POST", `${ROOT}/schedules`, { schedule }));
    if (!validId(createdSchedule.scheduleId) || !ownSchedule(createdSchedule) ||
      createdSchedule.status !== "ACTIVE") fail("schedule_outcome_unknown");
    scheduleIds.add(createdSchedule.scheduleId); uncertainSchedule = false;
    await record("schedule-known");
    let ready: Record<string, unknown> | undefined;
    for (let poll = 0; poll < limits.maxPolls; poll++) {
      const previousCount = reportIds.size;
      const own = (await list("reports")).filter(rememberReport);
      if (reportIds.size !== previousCount) await record("reports-known");
      const unique = new Map(own.map((row) => [row.reportId, row]));
      if (unique.size !== own.length || unique.size > 1) fail("multiple_reports");
      const report = own[0];
      if (report?.status === "FAILED") fail("report_failed");
      if (report?.status === "COMPLETED") { ready = report; break; }
      if (poll + 1 < limits.maxPolls && limits.pollDelayMs) {
        await timed(() => t.sleep ? t.sleep(limits.pollDelayMs) :
          new Promise<void>((resolve) => setTimeout(resolve, limits.pollDelayMs)), limits.requestTimeoutMs, phaseDeadline);
      }
    }
    if (!ready) fail("poll_limit");
    const download = object(await request("GET", `${ROOT}/reports/${ready.reportId}/download`));
    if (!Array.isArray(download.data) || download.data.length !== 1) fail("invalid_download");
    const entry = object(download.data[0]);
    if (entry.id !== ready.reportId || typeof entry.url !== "string") fail("invalid_download");
    let url: URL;
    try { url = new URL(entry.url); } catch { fail("unsafe_download"); }
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
      !contract.downloadOrigins.includes(url.origin)) fail("unsafe_download");
    const body = await timed(() => t.download(url.toString()), limits.requestTimeoutMs, phaseDeadline);
    const mediaType = body.contentType?.split(";")[0].trim().toLowerCase();
    const allowed = contract.schema.format === "csv" ? ["text/csv", "application/csv"] : ["application/json"];
    if (!mediaType || !allowed.includes(mediaType)) fail("invalid_download");
    Object.assign(result.report, aggregate(body.text, contract.schema, options.configuredProductionBrandId!, date, limits));
  } catch (error) {
    result.report.reason = uncertainQuery ? "query_outcome_unknown" :
      uncertainSchedule ? "schedule_outcome_unknown" : errorCode(error);
  } finally {
    if (queryAttempted) {
      result.cleanup.status = "confirmed";
      phaseDeadline = performance.now() + limits.cleanupTimeoutMs;
      if (uncertainQuery || uncertainSchedule) pending("mutation_outcome_unknown");
      let inventoryComplete = true;
      let schedulesStopped = true;
      // No retry of either POST. Reconcile only our random name + exact query.
      if (uncertainQuery) {
        try {
          const matches = (await list("queries")).filter(ownQuery);
          if (matches.length === 1 && validId(matches[0].queryId)) {
            queryId = matches[0].queryId; queryIds.add(queryId);
            await record("query-known");
          } else { pending("ownership_ambiguous"); inventoryComplete = false; }
        } catch (error) {
          if (errorCode(error) === "ledger_failed") pending("ledger_failed");
          pending("reconciliation_failed"); inventoryComplete = false;
        }
      }
      if (queryId && scheduleAttempted) {
        try {
          const related = (await list("schedules")).filter((row) => row.queryId === queryId);
          for (const row of related) {
            if (!ownSchedule(row) || !validId(row.scheduleId)) {
              pending("ownership_ambiguous"); inventoryComplete = false; schedulesStopped = false;
            } else scheduleIds.add(row.scheduleId);
          }
          if (uncertainSchedule && !scheduleIds.size) schedulesStopped = false;
          if (scheduleIds.size) await record("schedule-known");
        } catch (error) {
          if (errorCode(error) === "ledger_failed") pending("ledger_failed");
          pending("reconciliation_failed"); inventoryComplete = false;
        }
      }
      const remove = async (collection: string, resourceId: string): Promise<boolean> => {
        try {
          const response = object(await request("DELETE", `${ROOT}/${collection}/${resourceId}`));
          if (response.success !== true && response.success !== "true") fail("cleanup_failed");
          return true;
        } catch { pending("cleanup_failed"); return false; }
      };
      // Stop schedules BEFORE enumerating/deleting reports or deleting the query.
      for (const scheduleId of scheduleIds) {
        if (!await remove("schedules", scheduleId)) schedulesStopped = false;
      }
      if (queryId && scheduleAttempted) {
        try {
          for (const row of await list("reports")) {
            if (row.queryId !== queryId) continue;
            if (!rememberReport(row)) { pending("ownership_ambiguous"); inventoryComplete = false; }
            else if (row.status === "NEW") pending("late_creation_possible");
          }
          if (reportIds.size) await record("reports-known");
        } catch (error) {
          if (errorCode(error) === "ledger_failed") pending("ledger_failed");
          pending("reconciliation_failed"); inventoryComplete = false;
        }
      }
      // Deleting a schedule does not prove that its already-dispatched job
      // cannot create a report later. Empty bounded listings are not evidence
      // of clean state when no report has ever been observed for this run.
      if (scheduleAttempted && (!reportIds.size || inFlightReportIds.size)) pending("late_creation_possible");
      if (schedulesStopped) {
        let reportsRemoved = true;
        for (const reportId of reportIds) {
          if (!await remove("reports", reportId)) reportsRemoved = false;
        }
        // Keep the query relationship available if enumeration/stop was incomplete.
        if (inventoryComplete && reportsRemoved) {
          for (const ownedQueryId of queryIds) await remove("queries", ownedQueryId);
        }
      } else pending("late_creation_possible");
      result.cleanup.tracked = { queries: queryIds.size, schedules: scheduleIds.size, reports: reportIds.size };
    }
    syncRun();
    try { await record("finished"); } catch {
      if (queryAttempted) pending("ledger_failed");
      else result.report.reason = "ledger_failed";
    }
  }
  return result;
}