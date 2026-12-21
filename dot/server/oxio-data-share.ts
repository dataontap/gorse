/**
 * Dot Data Share usage collector.
 *
 * Data Share is deliberately kept separate from the line-usage client: query
 * and schedule creation are provider mutations, so this module never guesses
 * template IDs, follows a URL from the provider without validating it, or
 * treats a malformed report as an empty report.
 */
import crypto from "crypto";
import { OxioError, type OxioUsageRecord } from "./oxio-client";

const API_ROOT = "/v2/analytics";
const TEMPLATE_NAMES = ["Data Usage", "Voice Usage", "SMS Usage"] as const;
const MAX_POLLS = 30;
const MAX_PAGES = 100;
const POLL_DELAY_MS = 1_000;
const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

export interface DataShareTransport {
  request(method: string, path: string, body?: unknown): Promise<unknown>;
  /** Optional response metadata seam; production uses this to preserve x-next. */
  requestPage?: (method: string, path: string, body?: unknown) => Promise<{ body: unknown; next?: string }>;
  download(url: string): Promise<{ text: string; contentType?: string }>;
  sleep?: (ms: number) => Promise<void>;
}

export interface DataShareUsageOptions {
  lineId: string;
  start: Date;
  end: Date;
  transport?: DataShareTransport;
  maxPolls?: number;
  pollDelayMs?: number;
}

type Template = { templateId?: unknown; id?: unknown; name?: unknown; description?: unknown };
type Report = { reportId?: unknown; queryId?: unknown; scheduleId?: unknown; status?: unknown };

function fail(message: string): never {
  throw new OxioError(`Dot Data Share: ${message}`, 502, null);
}

function id(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value)) fail(`invalid ${label}`);
  return value;
}

export function discoverDataShareTemplates(payload: unknown): Record<typeof TEMPLATE_NAMES[number], string> {
  const root = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const rows = Array.isArray(root.templates) ? root.templates : Array.isArray(root.data) ? root.data : [];
  const result = {} as Record<typeof TEMPLATE_NAMES[number], string>;
  for (const name of TEMPLATE_NAMES) {
    const matches = rows.filter((row): row is Template => {
      if (!row || typeof row !== "object") return false;
      const r = row as Template;
      return r.name === name || r.description === name;
    });
    if (matches.length !== 1) fail(`expected exactly one "${name}" template`);
    result[name] = id(matches[0].templateId ?? matches[0].id, `${name} template ID`);
  }
  return result;
}

function nextPage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const value = (payload as Record<string, unknown>).next ?? (payload as Record<string, unknown>).xNext;
  return typeof value === "string" && value ? value : undefined;
}

function safeNextPath(value: string): string {
  const url = new URL(value, "https://api.brandvno.com");
  if (url.origin !== "https://api.brandvno.com" || url.username || url.password || url.hash) fail("pagination URL is cross-origin or invalid");
  return `${url.pathname}${url.search}`;
}

async function pageRequest(t: DataShareTransport, method: string, path: string): Promise<{ body: unknown; next?: string }> {
  if (t.requestPage) return t.requestPage(method, path);
  const body = await t.request(method, path);
  return { body, next: nextPage(body) };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value as object).sort().map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

export function parseDataShareReport(text: string, kind: "Data Usage" | "Voice Usage" | "SMS Usage", lineId: string, bounds?: { start: Date; end: Date }): OxioUsageRecord[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (Buffer.byteLength(text, "utf8") > MAX_DOWNLOAD_BYTES) fail("report exceeds download size limit");
  let rows: unknown[];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch { fail("report is not valid JSON"); }
    const root = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
    const list = Array.isArray(parsed) ? parsed : Array.isArray(root.data) ? root.data : null;
    if (!list) fail("JSON report has no data array");
    rows = list;
  } else {
    // This parser intentionally rejects embedded newlines rather than risking
    // row/column confusion. JSON is the supported multiline report format.
    let quoteCount = 0;
    for (let i = 0; i < trimmed.length; i++) if (trimmed[i] === '"' && trimmed[i - 1] !== "\\") quoteCount++;
    if (quoteCount % 2 !== 0) fail("CSV contains an unterminated quoted field");
    const lines = trimmed.split(/\r?\n/);
    const parse = (line: string): string[] => {
      const out: string[] = []; let field = ""; let quoted = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"') { if (quoted && line[i + 1] === '"') { field += '"'; i++; } else quoted = !quoted; }
        else if (c === "," && !quoted) { out.push(field); field = ""; } else field += c;
      }
      if (quoted) fail("CSV has unterminated quoted field");
      out.push(field); return out;
    };
    const headers = parse(lines[0]).map((h) => h.trim());
    const required = ["lineId", "consumptionDate", "isBalanceDeducted"];
    if (!required.every((h) => headers.includes(h))) fail("CSV schema is missing required columns");
    rows = lines.slice(1).filter(Boolean).map((line) => {
      const values = parse(line);
      if (values.length !== headers.length) fail("CSV row does not match its header");
      return Object.fromEntries(headers.map((h, i) => [h, values[i]]));
    });
  }
  const records: OxioUsageRecord[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") fail("report row is not an object");
    const r = row as Record<string, unknown>;
    if (typeof r.lineId !== "string" || typeof r.consumptionDate !== "string" ||
      !("isBalanceDeducted" in r)) fail("report row is missing required fields");
    if (r.lineId !== lineId) continue; // exact, never substring/normalised matching
    const date = new Date(String(r.consumptionDate ?? ""));
    if (Number.isNaN(date.getTime()) || typeof r.isBalanceDeducted !== "boolean" && !["true", "false"].includes(String(r.isBalanceDeducted).toLowerCase())) {
      fail("report row has invalid date or charged flag");
    }
    if (bounds && (date < bounds.start || date > bounds.end)) fail("selected-line row is outside requested date range");
    const direction = String(r.direction ?? r.callDirection ?? r.messageDirection ?? "").toUpperCase();
    if ((kind === "Voice Usage" || kind === "SMS Usage") && !["MO", "MT"].includes(direction)) {
      fail(`report row has invalid ${kind} direction`);
    }
    const raw = kind === "Data Usage"
      ? (r.bytes ?? r.dataBytes)
      : kind === "Voice Usage" ? (r.seconds ?? r.durationSeconds) : (r.messageCount ?? r.count);
    if (raw === undefined) fail(`report row is missing the ${kind} amount field`);
    const charged = r.isBalanceDeducted === true || String(r.isBalanceDeducted).toLowerCase() === "true";
    if (!charged || ((kind === "Voice Usage" || kind === "SMS Usage") && direction !== "MO")) continue;
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) fail("report row has invalid amount");
    const type = kind === "Data Usage" ? "data" : kind === "Voice Usage" ? "voice" : "sms";
    const unit = type === "data" ? "MB" : type === "voice" ? "minutes" : "messages";
    const normalized = type === "data" ? amount / (1024 * 1024) : type === "voice" ? amount / 60 : amount;
    const end = new Date(date.getTime() + 24 * 60 * 60 * 1000);
    const eventKey = crypto.createHash("sha256").update(`${lineId}|${kind}|${stableJson(r)}`).digest("hex");
    records.push({ eventKey, recordType: type, amount: normalized, unit, periodStart: date.toISOString(), periodEnd: end.toISOString(), description: null, raw: r });
  }
  return records;
}

export async function collectOxioDataShareUsage(options: DataShareUsageOptions): Promise<OxioUsageRecord[]> {
  if (!options.lineId || options.start >= options.end) fail("invalid line or date range");
  // Retained for historical fixture tests only. Live reporting must use the
  // dedicated, scope-gated single-report check, never this subscriber collector.
  if (!options.transport) fail("legacy subscriber collector is disabled; use the scope-gated reporting check");
  const t = options.transport;
  const queryIds: string[] = []; const scheduleIds: string[] = []; const reportIds: string[] = [];
  let queryId: string | undefined; let scheduleId: string | undefined; let reportId: string | undefined;
  let primaryError: unknown;
  try {
    let templatePage = await pageRequest(t, "GET", `${API_ROOT}/templates`);
    let templatePayload = templatePage.body;
    const templateRows: unknown[] = [];
    const templatePages = new Set<string>();
    while (true) {
      const page = templatePayload as Record<string, unknown>;
      const rows = Array.isArray(page?.templates) ? page.templates : Array.isArray(page?.data) ? page.data : [];
      templateRows.push(...rows);
      const next = templatePage.next ?? nextPage(templatePayload);
      if (!next) break;
      const nextPath = safeNextPath(next);
      if (templatePages.size >= MAX_PAGES || templatePages.has(nextPath)) fail("template pagination limit or cycle detected");
      templatePages.add(nextPath);
      templatePage = await pageRequest(t, "GET", nextPath);
      templatePayload = templatePage.body;
    }
    const templates = discoverDataShareTemplates({ templates: templateRows });
    const all: OxioUsageRecord[] = [];
    for (const kind of TEMPLATE_NAMES) {
      const query = await t.request("POST", `${API_ROOT}/queries`, { query: {
        name: kind, description: `${kind} for usage sync`, dateRangeType: "ABSOLUTE",
        templateId: templates[kind], startTs: options.start.toISOString(), endTs: options.end.toISOString(),
      }});
      const q = (query as Record<string, unknown>)?.data as Record<string, unknown> | undefined;
      queryId = id(q?.queryId, "query ID");
      queryIds.push(queryId);
      const schedule = await t.request("POST", `${API_ROOT}/schedules`, { schedule: {
        queryId, scheduleType: "ONCE", frequency: "DAILY", startTs: new Date().toISOString(), status: "ACTIVE",
      }});
      const scheduleObj = (schedule as Record<string, unknown>)?.data ?? schedule;
      const s = scheduleObj as Record<string, unknown>;
      scheduleId = id(s?.scheduleId, "schedule ID");
      scheduleIds.push(scheduleId);
      for (let poll = 0; poll < (options.maxPolls ?? MAX_POLLS); poll++) {
        let reportPage = await pageRequest(t, "GET", `${API_ROOT}/reports`);
        let reports = reportPage.body;
        let reportPages: unknown[] = [];
        const reportPagePaths = new Set<string>();
        while (true) {
          const list = (reports as Record<string, unknown>)?.data;
          if (Array.isArray(list)) reportPages.push(...list);
          const next = reportPage.next ?? nextPage(reports);
          if (!next) break;
          const nextPath = safeNextPath(next);
          if (reportPagePaths.size >= MAX_PAGES || reportPagePaths.has(nextPath)) fail("report pagination limit or cycle detected");
          reportPagePaths.add(nextPath);
          reportPage = await pageRequest(t, "GET", nextPath);
          reports = reportPage.body;
        }
        const report = reportPages.find((x) => (x as Report)?.queryId === queryId && (x as Report)?.scheduleId === scheduleId) as Report | undefined;
        if (report) {
          if (typeof report.reportId === "string") reportIds.push(report.reportId);
          const status = report.status;
          if (status === "FAILED") fail("report generation failed");
          if (status === "COMPLETED") { reportId = id(report.reportId, "report ID"); break; }
        }
        if (poll + 1 < (options.maxPolls ?? MAX_POLLS)) {
          const base = options.pollDelayMs ?? POLL_DELAY_MS;
          await (t.sleep ?? (async () => {}))(Math.min(30_000, base * 2 ** Math.min(poll, 5)));
        }
      }
      if (!reportId) fail("report polling timed out");
      const download = await t.request("GET", `${API_ROOT}/reports/${reportId}/download`);
      const data = (download as Record<string, unknown>)?.data;
      const url = Array.isArray(data) ? (data[0] as Record<string, unknown>)?.url : undefined;
      if (typeof url !== "string") fail("download response has no URL");
      const parsedUrl = new URL(url);
      const origins = (process.env.OXIO_DATA_SHARE_DOWNLOAD_ORIGINS || "").split(",").map((x) => x.trim()).filter(Boolean);
      if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password || parsedUrl.port || !origins.includes(parsedUrl.origin)) {
        fail("report download URL is not an allowlisted HTTPS origin");
      }
      if (parsedUrl.username || parsedUrl.password) fail("report download URL contains credentials");
      const body = await t.download(parsedUrl.toString());
      if (body.contentType && !/^(text\/csv|text\/plain|application\/csv|application\/json)(?:;|$)/i.test(body.contentType)) {
        fail("report download has an unsupported content type");
      }
      all.push(...parseDataShareReport(body.text, kind, options.lineId, { start: options.start, end: options.end }));
      reportIds.push(reportId);
      reportId = undefined;
    }
    return all;
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    if (reportId) reportIds.push(reportId);
    const cleanupErrors: unknown[] = [];
    for (const idValue of new Set(reportIds)) await t.request("DELETE", `${API_ROOT}/reports/${idValue}`).catch((error) => cleanupErrors.push(error));
    for (const idValue of new Set(scheduleIds)) await t.request("DELETE", `${API_ROOT}/schedules/${idValue}`).catch((error) => cleanupErrors.push(error));
    for (const idValue of new Set(queryIds)) await t.request("DELETE", `${API_ROOT}/queries/${idValue}`).catch((error) => cleanupErrors.push(error));
    if (cleanupErrors.length) {
      if (primaryError && primaryError instanceof Error) {
        Object.defineProperty(primaryError, "cleanupErrors", { value: cleanupErrors, enumerable: false });
      } else {
        throw new AggregateError(cleanupErrors, "Dot Data Share cleanup failed");
      }
    }
  }
}