/**
 * Dot BrandVNO API client.
 * Authentication: HTTP Basic Auth using OXIO_KEY (username) and OXIO_AUTH_TOKEN (password).
 * Base URL precedence: explicit OXIO_BASE_URL env > production (when OXIO_ENV=production) > staging (default).
 */

import crypto from "crypto";
import { GLOBAL_PAYG_ID, GLOBAL_PAYG_SECONDS } from '@shared/global-templates';

const STAGING_BASE_URL = "https://api-staging.brandvno.com";
const PRODUCTION_BASE_URL = "https://api.brandvno.com";

export interface OxioConfig {
  apiKey: string | null;
  authToken: string | null;
  baseUrl: string;
  environment: "staging" | "production";
  configured: boolean;
  /** True when production-specific OXIO_PROD_* secrets are being used. */
  usingProductionSecrets: boolean;
  /** Human-readable misconfiguration warning (deploy/OXIO env mismatch), or null. */
  warning: string | null;
}

/**
 * Resolve the active Dot environment and credentials.
 *
 * Environment selection is EXPLICIT: production is only used when
 * `OXIO_ENV=production` is set (intended for the production deployment's
 * environment secrets) or when `OXIO_BASE_URL` points at the production API.
 * The dev workspace, where neither is set, stays pinned to staging.
 *
 * In production, `OXIO_PROD_KEY` / `OXIO_PROD_AUTH_TOKEN` / `OXIO_PROD_BASE_URL`
 * take precedence when present, so production credentials can coexist with the
 * staging OXIO_KEY / OXIO_AUTH_TOKEN without ever being picked up in staging.
 */
/**
 * Normalize an Dot base URL: repair missing/extra slashes after the scheme
 * (e.g. "https:api.brandvno.com" → "https://api.brandvno.com") and strip any
 * trailing slash. Env secrets have shipped with a mangled scheme before; the
 * normalized form keeps request URLs valid AND keeps `oxioLastSyncEnv`
 * comparisons stable across restarts.
 */
export function normalizeOxioBaseUrl(raw: string): string {
  let u = raw.trim();
  u = u.replace(/^(https?):\/*/i, (_m, scheme: string) => `${scheme.toLowerCase()}://`);
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  return u.replace(/\/+$/, "");
}

export function getOxioConfig(): OxioConfig {
  const rawExplicit = process.env.OXIO_BASE_URL?.trim() || null;
  const explicitBase = rawExplicit ? normalizeOxioBaseUrl(rawExplicit) : null;
  const isProd =
    (process.env.OXIO_ENV || "").toLowerCase() === "production" ||
    !!(explicitBase && explicitBase.includes("api.brandvno.com") && !explicitBase.includes("staging"));

  const prodKey = isProd ? process.env.OXIO_PROD_KEY?.trim() || null : null;
  const prodToken = isProd ? process.env.OXIO_PROD_AUTH_TOKEN?.trim() || null : null;
  const rawProdBase = isProd ? process.env.OXIO_PROD_BASE_URL?.trim() || null : null;
  const prodBase = rawProdBase ? normalizeOxioBaseUrl(rawProdBase) : null;

  const apiKey = prodKey || process.env.OXIO_KEY || null;
  const authToken = prodToken || process.env.OXIO_AUTH_TOKEN || null;
  const baseUrl = isProd
    ? prodBase || (explicitBase && !explicitBase.includes("staging") ? explicitBase : PRODUCTION_BASE_URL)
    : explicitBase || STAGING_BASE_URL;

  let warning: string | null = null;
  const deployedProd = process.env.NODE_ENV === "production";
  if (deployedProd && !isProd) {
    warning =
      "Production deployment is talking to Dot STAGING. Set OXIO_ENV=production (with production credentials) in the deployment secrets for live activations.";
  } else if (!deployedProd && isProd) {
    warning =
      "This non-production environment is pointed at the Dot PRODUCTION API. Real lines and eSIMs will be provisioned.";
  } else if (isProd && baseUrl.includes("staging")) {
    warning = "OXIO_ENV=production but the base URL points at staging — check OXIO_BASE_URL / OXIO_PROD_BASE_URL.";
  }

  return {
    apiKey,
    authToken,
    baseUrl,
    environment: isProd ? "production" : "staging",
    configured: !!(apiKey && authToken),
    usingProductionSecrets: !!(prodKey && prodToken),
    warning,
  };
}

function authHeader(cfg: OxioConfig): string {
  const creds = `${cfg.apiKey}:${cfg.authToken}`;
  return "Basic " + Buffer.from(creds, "utf-8").toString("base64");
}

export interface OxioEndUser {
  endUserId: string;
  brandId?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  status?: string;
  createdAt?: string;
}

export type OxioErrorBody =
  | null
  | { raw: string }
  | { message?: string; error?: string; errors?: Array<{ message?: string; field?: string }>; validation_errors?: Array<{ message?: string; field?: string }>; [k: string]: unknown };

export class OxioError extends Error {
  status: number;
  body: OxioErrorBody;
  correlationId: string;
  constructor(message: string, status: number, body: OxioErrorBody, correlationId?: string) {
    super(message);
    this.name = "OxioError";
    this.status = status;
    this.body = body;
    this.correlationId = correlationId || crypto.randomUUID();
  }
}

function safeOxioErrorPreview(body: OxioErrorBody): string {
  if (!body || typeof body !== "object") return "{}";
  const obj = body as Record<string, unknown>;
  const safe: Record<string, unknown> = {};
  for (const key of ["code", "error", "message"]) {
    const value = obj[key];
    if (typeof value === "number" || typeof value === "boolean") safe[key] = value;
    if (typeof value === "string") safe[key] = value.slice(0, 300);
  }
  const fields = [...(Array.isArray(obj.errors) ? obj.errors : []), ...(Array.isArray(obj.validation_errors) ? obj.validation_errors : [])]
    .map((item) => item && typeof item === "object" ? String((item as Record<string, unknown>).field || "") : "")
    .filter(Boolean)
    .slice(0, 10);
  if (fields.length) safe.fields = fields;
  return JSON.stringify(safe);
}

function safeOxioLogPath(path: string): string {
  try {
    return new URL(path, "https://redacted.invalid").pathname;
  } catch {
    return path.split("?")[0];
  }
}

type OxioJsonValue =
  | string
  | number
  | boolean
  | null
  | OxioJsonValue[]
  | { [k: string]: OxioJsonValue };

async function oxioFetch<T = OxioJsonValue>(
  cfg: OxioConfig,
  method: string,
  path: string,
  body?: Record<string, unknown>,
  opts?: { silentErrorLog?: boolean; onResponse?: (response: Response) => void },
): Promise<T> {
  const correlationId = crypto.randomUUID();
  if (!cfg.configured) {
    throw new OxioError("Dot carrier credentials are not configured", 0, null, correlationId);
  }
  const url = `${cfg.baseUrl}${path}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: authHeader(cfg),
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    opts?.onResponse?.(response);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new OxioError(`Network error contacting Dot: ${msg}`, 0, null, correlationId);
  }

  let parsed: OxioErrorBody = null;
  const text = await response.text();
  if (text) {
    try {
      parsed = JSON.parse(text) as OxioErrorBody;
    } catch {
      parsed = { raw: text };
    }
  }

  if (!response.ok) {
    const errBody = (parsed ?? {}) as { message?: string; error?: string; errors?: Array<{ message?: string; field?: string }>; validation_errors?: Array<{ message?: string; field?: string }> };
    const firstValidation =
      errBody.validation_errors?.[0]?.message ||
      errBody.errors?.[0]?.message ||
      null;
    const msg =
      errBody.message ||
      errBody.error ||
      firstValidation ||
      `Dot request failed (${response.status})`;
    if (!opts?.silentErrorLog) {
      try {
        console.error(
          `[oxio] request=${correlationId} stage=upstream ${method} ${safeOxioLogPath(path)} -> ${response.status} ${response.statusText} body=${safeOxioErrorPreview(parsed)}`,
        );
      } catch {}
    }
    throw new OxioError(msg, response.status, parsed, correlationId);
  }
  return parsed as unknown as T;
}

export type OxioUsageType = "data" | "voice" | "sms";

/**
 * Candidate fields from the workspace's imported BrandVNO Product API
 * `usageObject` schema (`attached_assets/brandvno-product-api_(6)_*.yaml`,
 * components/schemas/usageObject). The direct usage operation is not present
 * in that export, and docs/oxio-usage-investigation.md records the provider
 * contract as unverified. Keep this closed and fail-closed: these names are
 * not permission to accept alternate response shapes or claim live support.
 */
export type OxioUsageUnit = "DAY" | "WEEK" | "MONTH";
export type OxioUsageWeekStart = "SUNDAY" | "MONDAY";

export type OxioUsageContractStatus = "unverified" | "verified";

/**
 * The provider has not yet verified the direct line-usage response contract.
 * Keep this release gate independent of deployment configuration: a
 * successful HTTP response is not evidence that its envelope or units are
 * safe to import.
 */
export const OXIO_USAGE_CONTRACT_STATUS: OxioUsageContractStatus = "unverified";

export function isOxioUsageContractVerified(): boolean {
  return OXIO_USAGE_CONTRACT_STATUS === "verified";
}

/**
 * Runtime release gate for the direct line-usage collector. The candidate
 * parser remains available for standalone contract-validation tests, but a
 * 2xx response must not become a carrier observation until Dot verifies the
 * operation envelope and measurement units.
 */
export function assertOxioUsageContractVerified(): void {
  if (!isOxioUsageContractVerified()) {
    throw new OxioError("Dot line usage response contract is unverified", 502, null);
  }
}

export type OxioUsageObservation =
  | "actual"
  | "empty"
  | "missing-metrics"
  | "predictions";

export interface OxioUsageRecord {
  eventKey: string;
  recordType: OxioUsageType;
  amount: number;
  unit: "MB" | "minutes" | "messages";
  periodStart: string;
  periodEnd: string;
  description: string | null;
  raw: Record<string, unknown>;
}

export interface OxioUsagePage {
  records: OxioUsageRecord[];
  next: string | null;
  latestPeriodStart: string | null;
  /**
   * A candidate parse can contain no actual records for several different
   * reasons. The distinction is important to callers once the release gate is
   * removed: only `empty` is a genuine empty historical observation; missing
   * metrics and predictions must not be rendered or persisted as zero
   * consumption.
   */
  observation?: OxioUsageObservation;
}

export interface OxioLineUsageParams {
  lineId: string;
  /** Required by the public endpoint. */
  unit: OxioUsageUnit;
  /** UTC timestamp of the earliest sample to return. */
  startTime?: string;
  /** Requested samples, not guaranteed days. Locally capped at 1000; not a provider-verified limit. */
  maxCount?: number;
  /** Applicable only when unit is WEEK. */
  startWeekOn?: OxioUsageWeekStart;
  /** Provider-supplied same-line pagination URL. */
  next?: string;
}

const USAGE_PAGE_PATH = "/v2/lines";
const MAX_USAGE_NEXT_LENGTH = 4096;

function usageError(message: string, body: OxioErrorBody = null): OxioError {
  return new OxioError(`Dot usage response: ${message}`, 502, body);
}

function isUsageUnit(value: unknown): value is OxioUsageUnit {
  return value === "DAY" || value === "WEEK" || value === "MONTH";
}

function isUsageWeekStart(value: unknown): value is OxioUsageWeekStart {
  return value === "SUNDAY" || value === "MONDAY";
}

function usageObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw usageError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function utcDate(value: unknown, label: string): Date {
  if (typeof value !== "string" || !value.trim() || !/Z$/i.test(value.trim())) {
    throw usageError(`${label} must be a UTC timestamp`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw usageError(`${label} is not a valid timestamp`);
  return date;
}

function serializeUtcStartTime(value: string): string {
  // The candidate contract describes a UTC date-time. Reject
  // offsets/local timestamps instead of silently changing the requested bound.
  try {
    return utcDate(value, "startTime").toISOString();
  } catch {
    throw new OxioError("Dot usage startTime must be a valid UTC timestamp", 400, null);
  }
}

function validateLineId(lineId: unknown): string {
  if (typeof lineId !== "string" || !lineId.trim()) {
    throw new OxioError("Dot usage requires a non-empty lineId", 400, null);
  }
  // This endpoint is intentionally line-ID-only.  In particular, do not
  // accept an object or a phone number fallback and then interpolate it into
  // another endpoint.
  if (lineId.length > 512) {
    throw new OxioError("Dot usage lineId is too long", 400, null);
  }
  return lineId;
}

function validateMaxCount(maxCount: unknown): number | undefined {
  if (maxCount === undefined) return undefined;
  if (typeof maxCount !== "number" || !Number.isSafeInteger(maxCount) || maxCount < 1 || maxCount > 1000) {
    throw new OxioError("Dot usage maxCount must be an integer from 1 through 1000 (local safety bound)", 400, null);
  }
  return maxCount;
}

function lineUsagePath(lineId: string): string {
  return `${USAGE_PAGE_PATH}/${encodeURIComponent(lineId)}/usage`;
}

function safeUsageNext(
  next: string,
  lineId: string,
  unit: OxioUsageUnit,
  baseUrl: string,
): string {
  if (typeof next !== "string" || !next.trim() || next.length > MAX_USAGE_NEXT_LENGTH) {
    throw new OxioError("Dot returned an invalid usage pagination URL", 502, null);
  }
  let nextUrl: URL;
  try {
    nextUrl = new URL(next, baseUrl);
  } catch {
    throw new OxioError("Dot returned an invalid usage pagination URL", 502, null);
  }
  const base = new URL(baseUrl);
  if (
    nextUrl.origin !== base.origin ||
    nextUrl.username ||
    nextUrl.password ||
    nextUrl.hash ||
    nextUrl.pathname !== lineUsagePath(lineId)
  ) {
    throw new OxioError("Dot returned an invalid usage pagination URL", 502, null);
  }
  const nextUnits = nextUrl.searchParams.getAll("unit");
  if (nextUnits.length !== 1 || nextUnits[0] !== unit) {
    throw new OxioError("Dot returned a usage pagination URL for a different unit", 502, null);
  }
  // Preserve the provider's opaque query exactly; only the path and origin
  // are validated.  Rebuilding it from the first request could discard a
  // provider cursor.
  return `${nextUrl.pathname}${nextUrl.search}`;
}

function periodEnd(start: Date, unit: OxioUsageUnit): Date {
  if (unit === "DAY") return new Date(start.getTime() + 24 * 60 * 60 * 1000);
  if (unit === "WEEK") return new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
}

function strictNumberString(value: unknown, label: string): number {
  if (typeof value !== "string" || !value.trim()) throw usageError(`${label} is missing`);
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw usageError(`${label} is malformed`);
  return number;
}

interface NormalizedOxioUsage {
  records: OxioUsageRecord[];
  observation: OxioUsageObservation;
}

function normalizeOxioUsagePayloadStrict(
  payload: unknown,
  expectedUnit?: OxioUsageUnit,
): NormalizedOxioUsage {
  const root = usageObject(payload, "payload");
  const responseUnit = root.unit;
  let unit: OxioUsageUnit;
  if (responseUnit === undefined && expectedUnit) {
    unit = expectedUnit;
  } else if (isUsageUnit(responseUnit)) {
    unit = responseUnit;
  } else {
    throw usageError("payload has an unsupported or missing unit");
  }
  if (expectedUnit && unit !== expectedUnit) {
    throw usageError(`payload unit ${unit} does not match requested unit ${expectedUnit}`);
  }
  if (!Array.isArray(root.usage)) {
    // A predictions response is deliberately not accepted by this historical
    // client.  Predictions have a separate provider endpoint and must never
    // be persisted as actual consumption.
    if (Array.isArray(root.usagePredictions)) {
      return { records: [], observation: "predictions" };
    }
    throw usageError("payload has no usage array");
  }

  const records: OxioUsageRecord[] = [];
  let sawMissingMetric = false;
  let sawPrediction = false;
  for (const sampleValue of root.usage) {
    const sample = usageObject(sampleValue, "usage sample");
    const start = utcDate(sample.startTime, "usage sample startTime");
    const balances = sample.dataBalance;
    if (balances === undefined) {
      sawMissingMetric = true;
      continue;
    }
    if (!Array.isArray(balances)) throw usageError("dataBalance must be an array");
    for (const itemValue of balances) {
      const item = usageObject(itemValue, "dataBalance item");
      if (item.prediction !== undefined) sawPrediction = true;
      if (item.consumed === undefined) {
        // A prediction-only or metric-less item is not an actual observation.
        // Do not turn it into a zero.
        sawMissingMetric = true;
        continue;
      }
      const consumed = strictNumberString(item.consumed, "consumed");
      const labelId = typeof item.trafficLabelId === "string" ? item.trafficLabelId.trim() : "";
      const labelName = typeof item.trafficLabelName === "string" ? item.trafficLabelName.trim() : "";
      if (!labelId && !labelName) throw usageError("dataBalance item has no traffic label");
      const label = labelId || labelName;
      const end = periodEnd(start, unit);
      // Keep DAY event identity byte-for-byte compatible with the original
      // client (`data|...`). Existing rows use that hash as their provider
      // event key; changing it would duplicate every historical DAY sample.
      const eventIdentityPrefix = unit === "DAY" ? "data" : `data:${unit}`;
      const eventKey = crypto
        .createHash("sha256")
        .update(`${eventIdentityPrefix}|${start.toISOString()}|${end.toISOString()}|${label}`)
        .digest("hex");
      records.push({
        eventKey,
        recordType: "data",
        // The candidate schema describes consumed as KB. Since the direct
        // operation remains unverified, accept no other raw unit or field;
        // this is the sole candidate conversion and any shape mismatch fails.
        amount: consumed / 1024,
        unit: "MB",
        periodStart: start.toISOString(),
        periodEnd: end.toISOString(),
        description: labelName || null,
        raw: item,
      });
    }
  }

  // Never advance a checkpoint past a page that contains both usable actual
  // samples and a missing actual metric. A partial page cannot establish that
  // the omitted sample was empty rather than unavailable.
  if (sawMissingMetric && records.length) {
    throw usageError("payload contains partial actual metrics");
  }
  if (records.length) return { records, observation: "actual" };
  if (sawPrediction) return { records, observation: "predictions" };
  if (sawMissingMetric) return { records, observation: "missing-metrics" };
  return { records, observation: "empty" };
}

/**
 * Normalize only the exact candidate historical `usage` shape. This convenience
 * function remains total for callers that inspect a body before deciding how
 * to report it: malformed/unsupported bodies produce no records, never a
 * synthetic zero record.  The HTTP client uses the strict parser below so a
 * malformed provider response is still a failed refresh rather than a
 * successful empty observation. The runtime client currently gates every 2xx
 * response before reaching this parser while the operation contract remains
 * unverified.
 */
export function normalizeOxioUsagePayload(
  payload: unknown,
  options?: { unit?: OxioUsageUnit },
): OxioUsageRecord[] {
  try {
    return normalizeOxioUsagePayloadStrict(payload, options?.unit).records;
  } catch {
    return [];
  }
}

export async function getLineUsagePage(params: OxioLineUsageParams): Promise<OxioUsagePage> {
  const lineId = validateLineId(params.lineId);
  if (!isUsageUnit(params.unit)) {
    throw new OxioError("Dot usage unit must be DAY, WEEK, or MONTH", 400, null);
  }
  const maxCount = validateMaxCount(params.maxCount);
  if (params.startWeekOn !== undefined && (!isUsageWeekStart(params.startWeekOn) || params.unit !== "WEEK")) {
    throw new OxioError("Dot startWeekOn is only valid as SUNDAY or MONDAY for WEEK usage", 400, null);
  }
  const cfg = getOxioConfig();
  const query = new URLSearchParams({ unit: params.unit });
  if (params.startTime !== undefined) query.set("startTime", serializeUtcStartTime(params.startTime));
  if (maxCount !== undefined) query.set("maxCount", String(maxCount));
  if (params.startWeekOn !== undefined) query.set("startWeekOn", params.startWeekOn);
  let nextHeader: string | null = null;
  const path = params.next
    ? safeUsageNext(params.next, lineId, params.unit, cfg.baseUrl)
    : `/v2/lines/${encodeURIComponent(params.lineId)}/usage?${query}`;
  const payload = await oxioFetch<unknown>(cfg, "GET", path, undefined, {
    // Usage paths contain subscriber line identities; upstream messages may
    // also echo them. The sync layer records only a sanitized failure.
    silentErrorLog: true,
    onResponse: (response) => {
      nextHeader = response.headers.get("x-next");
    },
  });
  // A 2xx transport result does not verify the operation envelope or units.
  // Keep successful-but-unverified bodies out of carrier observations.
  assertOxioUsageContractVerified();
  const normalized = normalizeOxioUsagePayloadStrict(payload, params.unit);
  const records = normalized.records;
  const latestPeriodStart = records.reduce<string | null>(
    (latest, record) => (!latest || record.periodStart > latest ? record.periodStart : latest),
    null,
  );
  return { records, next: nextHeader, latestPeriodStart, observation: normalized.observation };
}

export function deriveFirstLastName(input: {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  email: string;
}): { firstName: string; lastName: string } {
  let first = (input.firstName || "").trim();
  let last = (input.lastName || "").trim();
  if (!first && !last && input.name) {
    const parts = input.name.trim().split(/\s+/);
    first = parts[0] || "";
    last = parts.slice(1).join(" ") || "";
  }
  if (!first) {
    first = (input.email.split("@")[0] || "User").replace(/[._-]+/g, " ").trim() || "User";
  }
  if (!last) last = "User";
  return { firstName: first, lastName: last };
}

/**
 * Dot end-user endpoints return the record either bare or wrapped in an
 * `{ endUser: {...} }` envelope (the by-email/by-id lookups wrap it). Unwrap
 * so callers always see the flat OxioEndUser shape — the previous top-level
 * read made every email lookup miss, so backfills 400'd with
 * "A user already exists with the same email".
 */
function unwrapEndUser(data: unknown): OxioEndUser | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  const candidate = (obj.endUser && typeof obj.endUser === "object" ? obj.endUser : obj) as Record<string, unknown>;
  return typeof candidate.endUserId === "string" && candidate.endUserId
    ? (candidate as unknown as OxioEndUser)
    : null;
}

export async function createEndUser(params: {
  firstName: string;
  lastName: string;
  email: string;
}): Promise<OxioEndUser> {
  const cfg = getOxioConfig();
  const data = await oxioFetch<OxioEndUser>(cfg, "POST", "/v2/end-users", {
    sex: "UNSPECIFIED",
    firstName: params.firstName,
    lastName: params.lastName,
    email: params.email,
  });
  return unwrapEndUser(data) ?? data;
}

export async function getEndUser(endUserId: string): Promise<OxioEndUser> {
  const cfg = getOxioConfig();
  const data = await oxioFetch<OxioEndUser>(
    cfg,
    "GET",
    `/v2/end-users/end-user?endUserId=${encodeURIComponent(endUserId)}`,
  );
  return unwrapEndUser(data) ?? data;
}

export async function getEndUserByEmail(email: string): Promise<OxioEndUser | null> {
  const cfg = getOxioConfig();
  try {
    const data = await oxioFetch<OxioEndUser | null>(
      cfg,
      "GET",
      `/v2/end-users/end-user?email=${encodeURIComponent(email)}`,
    );
    return unwrapEndUser(data);
  } catch (err) {
    if (err instanceof OxioError && err.status === 404) return null;
    throw err;
  }
}

/**
 * Provision (or recover) an Dot end-user for the given local user info.
 * Returns the endUserId. Recovers an existing Dot record if a 409 Conflict is returned.
 */
export async function provisionEndUser(input: {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  email: string;
}): Promise<{ endUserId: string; recovered: boolean }> {
  const { firstName, lastName } = deriveFirstLastName(input);
  try {
    const created = await createEndUser({ firstName, lastName, email: input.email });
    if (!created?.endUserId) {
      throw new OxioError("Dot did not return an endUserId", 0, created as unknown as OxioErrorBody);
    }
    return { endUserId: created.endUserId, recovered: false };
  } catch (err) {
    if (err instanceof OxioError && shouldAttemptEmailRecovery(err)) {
      try {
        const existing = await getEndUserByEmail(input.email);
        if (existing?.endUserId) {
          return { endUserId: existing.endUserId, recovered: true };
        }
      } catch {
        // Lookup failed — fall through and surface the original create error
      }
    }
    throw err;
  }
}

function shouldAttemptEmailRecovery(err: OxioError): boolean {
  if (err.status === 409 || err.status === 400 || err.status === 422) return true;
  const haystack = `${err.message || ""} ${oxioBodyText(err.body)}`.toLowerCase();
  return /already exists|duplicate|email/.test(haystack);
}

function oxioBodyText(body: OxioErrorBody): string {
  if (!body) return "";
  if (typeof (body as { raw?: unknown }).raw === "string") return (body as { raw: string }).raw;
  try {
    return JSON.stringify(body);
  } catch {
    return "";
  }
}

export interface OxioLineResponse {
  lineId: string;
  brandId?: string;
  // EMBEDDED eSIM details live nested under `sim` in the v3 line response.
  sim?: {
    simType?: string;
    iccid?: string;
    activationCode?: string;
    activationUrl?: string;
    countryCode?: string;
  };
  phoneNumbers?: Array<{ phoneNumber?: string; isPrimary?: boolean; status?: string }>;
  iccid?: string;
  status?: string;
  activationUrl?: string;
  activationCode?: string;
  qrCodeUrl?: string;
  planId?: string;
  createdAt?: string;
}

// Normalize an Dot line into the flat eSIM fields we persist. Dot returns the
// ICCID and LPA/activation details nested under `sim` (EMBEDDED lines); older or
// alternate API shapes may expose them at the top level, so we prefer `sim` and
// fall back to the top-level fields.
export function extractLineDetails(line: OxioLineResponse): {
  phoneNumber: string | null;
  iccid: string | null;
  activationUrl: string | null;
  activationCode: string | null;
  qrCodeUrl: string | null;
} {
  const phoneNumber =
    line.phoneNumbers?.find((p) => p.isPrimary || p.status === "ACTIVE")?.phoneNumber ||
    line.phoneNumbers?.[0]?.phoneNumber ||
    null;
  return {
    phoneNumber,
    iccid: line.sim?.iccid || line.iccid || null,
    activationUrl: line.sim?.activationUrl || line.activationUrl || null,
    activationCode: line.sim?.activationCode || line.activationCode || null,
    qrCodeUrl: line.qrCodeUrl || null,
  };
}

export interface OxioLinesListResponse {
  lines: OxioLineResponse[];
  totalCount?: number;
}

export function getOxioBrandId(override?: string | null): string | null {
  const cfg = getOxioConfig();
  if (cfg.environment === "production") {
    const expectedProductionBrand = process.env.OXIO_EXPECTED_PRODUCTION_BRAND_ID?.trim();
    if (expectedProductionBrand) return expectedProductionBrand;
    return (
      override?.trim() ||
      process.env.OXIO_PROD_BRAND_ID?.trim() ||
      process.env.OXIO_BRAND_ID ||
      null
    );
  }
  if (override && override.trim()) return override.trim();
  // Legacy staging convenience default — guarded so it can NEVER apply when the
  // Dot production environment is selected.
  if (process.env.NODE_ENV === "staging") return "91f70e2e-d7a8-4e9c-afc6-30acc019ed67";
  return process.env.OXIO_BRAND_ID || null;
}

export type OxioBrandIdSource =
  | "override"
  | "developer_portal_staging"
  | "developer_portal_production"
  | "env"
  | "env_production"
  | "none";

export interface ResolvedOxioBrandId {
  brandId: string | null;
  source: OxioBrandIdSource;
  reason?: string;
  credentialId?: string;
}

/**
 * Resolve the Dot brand ID for line provisioning. Environment-aware:
 *
 * - production: explicit override > verified expected production metadata >
 *   OXIO_PROD_BRAND_ID secret > Developer Portal "production" credential
 *   Client ID > OXIO_BRAND_ID secret.
 *   Staging developer-portal rows are NEVER consulted in production.
 * - staging (default): explicit override > Developer Portal "Staging"
 *   credential Client ID > OXIO_BRAND_ID secret. (Unchanged behavior.)
 */
export async function resolveOxioBrandId(override?: string | null): Promise<ResolvedOxioBrandId> {
  const cfg = getOxioConfig();
  const isProd = cfg.environment === "production";

  if (isProd) {
    const expectedProductionBrand = process.env.OXIO_EXPECTED_PRODUCTION_BRAND_ID;
    if (expectedProductionBrand && expectedProductionBrand.trim()) {
      console.log(`[oxio] Brand ID resolved from verified production metadata`);
      return {
        brandId: expectedProductionBrand.trim(),
        source: "env_production",
        reason: "Using the verified Dot production Brand ID metadata",
      };
    }
  }

  if (override && override.trim()) {
    const result: ResolvedOxioBrandId = { brandId: override.trim(), source: "override", reason: "Using explicit request override" };
    console.log(`[oxio] Brand ID resolved from override`);
    return result;
  }

  if (isProd) {
    const prodBrand = process.env.OXIO_PROD_BRAND_ID;
    if (prodBrand && prodBrand.trim()) {
      console.log(`[oxio] Brand ID resolved from OXIO_PROD_BRAND_ID secret (production)`);
      return { brandId: prodBrand.trim(), source: "env_production", reason: "Using the OXIO_PROD_BRAND_ID production secret" };
    }
  }

  try {
    const { db } = await import("@shared/db");
    const { developerApiCredentials } = await import("@shared/schema");
    const { desc } = await import("drizzle-orm");
    const rows = await db
      .select()
      .from(developerApiCredentials)
      .orderBy(desc(developerApiCredentials.updatedAt), desc(developerApiCredentials.id));
    // Credential rows use mixed-case environment labels ("Staging", "staging",
    // "production") — match case-insensitively against the active Dot env.
    const wantedEnv = isProd ? "production" : "staging";
    const withClient = rows.find(
      (r) =>
        String(r.environment || "").trim().toLowerCase() === wantedEnv &&
        String(r.clientId || "").trim().length > 0,
    );
    if (withClient && withClient.clientId) {
      console.log(`[oxio] Brand ID resolved from Developer Portal ${wantedEnv} credential row id=${withClient.id}`);
      return {
        brandId: withClient.clientId.trim(),
        source: isProd ? "developer_portal_production" : "developer_portal_staging",
        credentialId: withClient.id,
        reason: `Using the Developer Portal ${isProd ? "Production" : "Staging"} Client ID${withClient.id ? ` (credential ${withClient.id})` : ""}`,
      };
    }
  } catch (err) {
    console.warn("[oxio] Failed to read developer portal credentials:", err);
  }
  const envBrand = process.env.OXIO_BRAND_ID;
  if (envBrand && envBrand.trim()) {
    console.log(`[oxio] Brand ID resolved from OXIO_BRAND_ID secret (fallback)`);
    return {
      brandId: envBrand.trim(),
      source: "env",
      reason: `Using OXIO_BRAND_ID secret (fallback — no Developer Portal ${isProd ? "Production" : "Staging"} Client ID configured)`,
    };
  }
  console.warn(`[oxio] Brand ID could not be resolved: No ${isProd ? "production" : "staging"} credential row and no OXIO_BRAND_ID secret configured.`);
  return { brandId: null, source: "none", reason: "No Dot Brand ID configured." };
}


/**
 * Translate a raw OxioError thrown from createLine into a structured, admin-facing
 * diagnosis. Looks at the upstream status, message, and any nested validation
 * errors to identify which input was rejected.
 */
export interface OxioCreateLineDiagnosis {
  status: number;
  reason: "brand_id" | "end_user" | "country" | "area_code" | "auth" | "credentials_missing" | "network" | "unknown";
  message: string;
  upstreamStatus: number;
  upstreamMessage: string;
  upstreamBody: OxioErrorBody;
  correlationId: string;
}

export function diagnoseCreateLineError(
  err: OxioError,
  ctx: {
    brandId?: string;
    brandIdSource?: OxioBrandIdSource;
    endUserId: string;
    countryCode: string;
    preferredAreaCode?: string;
  },
): OxioCreateLineDiagnosis {
  const upstreamStatus = err.status;
  const upstreamMessage = err.message || "";
  const body = err.body;
  const lower = upstreamMessage.toLowerCase();
  const bodyText = (() => {
    try { return JSON.stringify(body || {}).toLowerCase(); } catch { return ""; }
  })();
  const combined = `${lower} ${bodyText}`;
  const correlationId = err.correlationId;

  if (upstreamStatus === 0) {
    if (/credentials not configured/i.test(upstreamMessage)) {
      return {
        status: 503,
        reason: "credentials_missing",
        message: "Dot credentials are not configured. Set OXIO_KEY and OXIO_AUTH_TOKEN, then try again.",
        upstreamStatus, upstreamMessage, upstreamBody: body, correlationId,
      };
    }
    return {
      status: 502,
      reason: "network",
      message: `Could not reach Dot: ${upstreamMessage}`,
      upstreamStatus, upstreamMessage, upstreamBody: body, correlationId,
    };
  }

  if (upstreamStatus === 401 || upstreamStatus === 403) {
    return {
      status: 502,
      reason: "auth",
      message: "Dot rejected our credentials (401/403). Check OXIO_KEY / OXIO_AUTH_TOKEN match the target environment (Staging vs. Production).",
      upstreamStatus, upstreamMessage, upstreamBody: body, correlationId,
    };
  }

  // Detect specific field rejections in the validation_errors / errors array if present.
  const validationErrors: Array<{ field?: string; message?: string }> = (() => {
    const b = body as { validation_errors?: Array<{ field?: string; message?: string }>; errors?: Array<{ field?: string; message?: string }> } | null;
    if (!b) return [];
    if (Array.isArray(b.validation_errors)) return b.validation_errors;
    if (Array.isArray(b.errors)) return b.errors;
    return [];
  })();
  const fieldHits = new Set(validationErrors.map((v) => String(v.field || "").toLowerCase()));
  const upstreamCode = typeof (body as Record<string, unknown> | null)?.code === "number"
    ? Number((body as Record<string, unknown>).code)
    : null;

  const mentionsBrand = fieldHits.has("brandid") || fieldHits.has("enduser.brandid") || /brand\s*id|brandid|brand not|unknown brand|invalid brand/.test(combined);
  const mentionsEndUser = fieldHits.has("enduserid") || fieldHits.has("enduser.enduserid") || /end ?user|enduserid|user not found|unknown user/.test(combined);
  const mentionsCountry = fieldHits.has("countrycode") || /country|countrycode|unsupported country|country not/.test(combined);
  const mentionsAreaCode =
    fieldHits.has("preferredareacode") ||
    fieldHits.has("phonenumberrequirements.preferredareacode") ||
    /area\s*code|preferredareacode|no (?:available |free )?numbers?|out of stock|number inventory|no inventory|no number available/.test(combined);

  if (mentionsBrand) {
    // We no longer send a top-level brandId — Dot infers the brand from the
    // Basic-Auth credentials. So a brand complaint means a credential/brand
    // mismatch, not a bad brandId in our payload.
    return {
      status: 400,
      reason: "brand_id",
      message: `Dot rejected the request due to a brand mismatch. The end user belongs to a different Dot brand than the API credentials in use, or the credentials target a different environment. Verify OXIO_KEY / OXIO_AUTH_TOKEN match the brand/environment the end user was provisioned in.`,
      upstreamStatus, upstreamMessage, upstreamBody: body, correlationId,
    };
  }

  if (/invalid parameters|invalid parameter|bad request/.test(combined)) {
    return {
      status: 400,
      reason: "unknown",
      message: `Dot rejected the line activation request as invalid parameters. Verify the stored Dot end user ID is valid and that the user is provisioned in the same Dot environment as the API credentials.`,
      upstreamStatus,
      upstreamMessage,
      upstreamBody: body,
      correlationId,
    };
  }

  if (mentionsEndUser || upstreamCode === 36403 || upstreamCode === 6762) {
    return {
      status: upstreamCode === 36403 ? 409 : 400,
      reason: "end_user",
      message: "Dot could not use this subscriber identity in the active environment. Re-sync the user from Dot before trying again.",
      upstreamStatus, upstreamMessage, upstreamBody: body, correlationId,
    };
  }

  if (mentionsCountry) {
    return {
      status: 400,
      reason: "country",
      message: `Dot does not support country code \`${ctx.countryCode}\` for this brand. Pick a country supported by your Dot brand and try again.`,
      upstreamStatus, upstreamMessage, upstreamBody: body, correlationId,
    };
  }

  if (mentionsAreaCode && ctx.preferredAreaCode) {
    return {
      status: 400,
      reason: "area_code",
      message: `Dot has no available numbers for area code \`${ctx.preferredAreaCode}\`. Pick a different area code (the location detector suggests three) or leave it blank to let Dot assign any available number.`,
      upstreamStatus, upstreamMessage, upstreamBody: body, correlationId,
    };
  }

  return {
    status: upstreamStatus >= 400 && upstreamStatus < 500 ? 400 : 502,
    reason: "unknown",
    message: `Dot rejected the request (${upstreamStatus}): ${upstreamMessage}`,
    upstreamStatus, upstreamMessage, upstreamBody: body, correlationId,
  };
}

export async function createLine(params: {
  endUserId: string;
  countryCode: string;
  preferredAreaCode?: string;
}): Promise<OxioLineResponse> {
  const cfg = getOxioConfig();
  // Body shape follows the BrandVNO `createLine` schema (POST /v3/lines/line).
  // For an EXISTING end-user we pass the top-level `endUserId` (UUID); the
  // `endUser` object is reserved for creating a brand-new end-user inline and
  // is not used here. There is no top-level `brandId` field in the spec — the
  // end-user already belongs to a brand in OXIO. Dot rejects unknown fields,
  // so we only ever send `phoneNumberRequirements` when an area code is given
  // (omitting it lets Dot assign a random number).
  const body: Record<string, unknown> = {
    lineType: "LINE_TYPE_MOBILITY",
    countryCode: params.countryCode,
    sim: { simType: "EMBEDDED" },
    endUserId: params.endUserId,
    activateOnAttach: false,
  };
  const areaCode = (params.preferredAreaCode || "").trim();
  if (areaCode) {
    body.phoneNumberRequirements = { preferredAreaCode: areaCode };
  }
  return await oxioFetch<OxioLineResponse>(cfg, "POST", "/v3/lines/line", body);
}

export async function listLinesForEndUser(endUserId: string): Promise<OxioLinesListResponse> {
  const cfg = getOxioConfig();
  return await oxioFetch<OxioLinesListResponse>(
    cfg,
    "GET",
    `/v3/end-users/${encodeURIComponent(endUserId)}/lines`,
  );
}

export async function testConnection(): Promise<{ ok: boolean; status?: number; message: string }> {
  const cfg = getOxioConfig();
  if (!cfg.configured) {
    return { ok: false, message: "Dot credentials not configured" };
  }
  try {
    // A harmless lookup that exercises auth; Dot returns 400 for missing params,
    // 401 for bad credentials. We treat anything other than 401 as auth-OK.
    await oxioFetch(cfg, "GET", "/v2/end-users/end-user?email=__connection_test__@oxio.invalid", undefined, { silentErrorLog: true });
    return { ok: true, status: 200, message: "Connection OK" };
  } catch (err) {
    if (err instanceof OxioError) {
      if (err.status === 401 || err.status === 403) {
        return { ok: false, status: err.status, message: "Authentication failed — check OXIO_KEY / OXIO_AUTH_TOKEN" };
      }
      // 400/404 means the auth round-tripped successfully.
      if (err.status >= 400 && err.status < 500) {
        return { ok: true, status: err.status, message: "Authentication OK" };
      }
      return { ok: false, status: err.status, message: err.message };
    }
    return { ok: false, message: (err as Error).message };
  }
}

// ---------------------------------------------------------------------------
// Task #361 — End-user-support line/profile/message actions.
// All of these reuse the same config/auth/error normalization as the
// provisioning calls above. They throw `OxioError` on upstream failure so the
// caller (the agent-action layer) can record a real success/failure event.
// ---------------------------------------------------------------------------

// Dot line lifecycle statuses (per `updateLinesStatus` enum in the BrandVNO spec).
export type OxioLineStatus = "TERMINATED" | "DEACTIVATED" | "ACTIVATED" | "PAUSED";

// Fetch a single line by id (GET /v3/lines/{lineId}). Used to re-read line
// state after a mutation and to re-fetch eSIM activation details (resend).
export async function getLine(lineId: string): Promise<OxioLineResponse> {
  const cfg = getOxioConfig();
  return await oxioFetch<OxioLineResponse>(cfg, "GET", `/v3/lines/${encodeURIComponent(lineId)}`);
}

/** Uncached, read-only evidence for the explicitly authorized reload feature.
 * Unlike UI projections this preserves ownership, balance and paging fields.
 * A partial page is an explicit blocker, never an apparent depleted balance. */
export async function getLiveReloadCarrierSnapshot(lineId: string): Promise<{ line: unknown; plans: unknown }> {
  const cfg = getOxioConfig();
  if (cfg.environment !== "production" || cfg.baseUrl !== PRODUCTION_BASE_URL || !cfg.configured) {
    throw new Error("Production carrier configuration is unavailable");
  }
  const line = await oxioFetch<unknown>(cfg, "GET", `/v3/lines/${encodeURIComponent(lineId)}`, undefined, { silentErrorLog: true });
  const plans = await collectLiveReloadPlanPages(`/v3/lines/${encodeURIComponent(lineId)}/user-plans`,
    async path => {
      let next: string | null = null;
      let link: string | null = null;
      const payload = await oxioFetch<unknown>(cfg, "GET", path, undefined, {
        silentErrorLog: true,
        onResponse: response => { next = response.headers.get("x-next"); link = response.headers.get("link"); },
      });
      return { payload, next, link };
    });
  return { line, plans };
}

/** Complete validated pagination, with no allocation/history count cap.
 * The elapsed I/O deadline is a fail-closed request bound, not a purchase quota. */
export async function collectLiveReloadPlanPages(
  path: string,
  read: (path: string) => Promise<{ payload: unknown; next: string | null; link: string | null }>,
): Promise<{ userPlans: unknown[]; totalCount: number }> {
  const all: unknown[] = [];
  let current = new URL(`${path}?page=1&perPage=100`, PRODUCTION_BASE_URL);
  const deadline = Date.now() + 60_000;
  let reportedTotal: number | null = null;
  while (true) {
    if (Date.now() > deadline) throw new Error("Carrier allocation pagination timed out");
    const page = await read(`${current.pathname}${current.search}`);
    const payload = page.payload as Record<string, any> | null;
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.userPlans) || page.link ||
        payload.next || payload.nextPage || payload.hasMore === true ||
        (payload.pagerResponse && Object.keys(payload.pagerResponse).length)) {
      throw new Error("Carrier allocation pagination is malformed or ambiguous");
    }
    if (payload.totalCount !== undefined) {
      const total = Number(payload.totalCount);
      if (!Number.isSafeInteger(total) || total < 0 || (reportedTotal !== null && total !== reportedTotal)) {
        throw new Error("Carrier allocation inventory changed during pagination");
      }
      reportedTotal = total;
    }
    all.push(...payload.userPlans);
    if (!page.next?.trim()) {
      if (reportedTotal !== null && reportedTotal !== all.length) throw new Error("Incomplete carrier allocation inventory");
      return { userPlans: all, totalCount: all.length };
    }
    const next = new URL(page.next, current);
    if (next.origin !== current.origin || next.pathname !== current.pathname || next.username ||
        next.password || next.hash || [...next.searchParams.keys()].sort().join(",") !== "page,perPage" ||
        next.searchParams.get("perPage") !== "100" ||
        next.searchParams.get("page") !== String(Number(current.searchParams.get("page")) + 1)) {
      throw new Error("Unsafe carrier allocation pagination");
    }
    current = next;
  }
}

// Change a line's lifecycle status (PUT /v2/lines/status). The BrandVNO status
// edit is a bulk endpoint; we always send a single-element array. Allowed
// transitions are documented on the `updateLinesStatus` schema (e.g.
// ACTIVATED→PAUSED, PAUSED→ACTIVATED, ACTIVATED→DEACTIVATED, DEACTIVATED→ACTIVATED).
export async function changeLineStatus(lineId: string, status: OxioLineStatus): Promise<unknown> {
  const cfg = getOxioConfig();
  return await oxioFetch(cfg, "PUT", `/v2/lines/status`, { lineIds: [lineId], status });
}

// Swap the SIM on a line (POST /v3/lines/{lineId}/sim-swap). `newIccid` is
// mandatory when `newSimType` is PHYSICAL.
export async function simSwapLine(
  lineId: string,
  params: { currentIccid: string; newSimType: "PHYSICAL" | "EMBEDDED"; newIccid?: string; imei?: string },
): Promise<OxioLineResponse> {
  const cfg = getOxioConfig();
  const body: Record<string, unknown> = {
    lineId,
    currentIccid: params.currentIccid,
    newSimType: params.newSimType,
  };
  if (params.newIccid) body.newIccid = params.newIccid;
  if (params.imei) body.imei = params.imei;
  return await oxioFetch<OxioLineResponse>(cfg, "POST", `/v3/lines/${encodeURIComponent(lineId)}/sim-swap`, body);
}

// Assign a new OXIO-issued number to a line (PUT /v3/lines/{lineId}, `editLine`).
// Either an exact E.164 `phoneNumber` (^\+[0-9]{12}$) or a `preferredAreaCode`.
// This is the "number change" action — no other carrier is involved.
export async function changeLineNumber(
  lineId: string,
  params: { phoneNumber?: string; preferredAreaCode?: string },
): Promise<OxioLineResponse> {
  const cfg = getOxioConfig();
  const phoneNumberRequirements: Record<string, unknown> = {};
  if (params.phoneNumber) phoneNumberRequirements.phoneNumber = params.phoneNumber;
  else if (params.preferredAreaCode) phoneNumberRequirements.preferredAreaCode = params.preferredAreaCode;
  return await oxioFetch<OxioLineResponse>(cfg, "PUT", `/v3/lines/${encodeURIComponent(lineId)}`, {
    phoneNumberRequirements,
  });
}

// Attach (assign/change) a plan on an existing line (PUT /v3/lines/{lineId},
// `editLine` with a `planId` body). Verified against staging: the endpoint
// accepts `{ planId }` but rejects lines that are not ACTIVE with
// 400/36650 "line is in the wrong state" — callers must treat that as a
// retryable condition (attach again once the line activates), not a failure
// of the payload. The legacy PUT /v2/lines/plan endpoint rejects valid UUIDs
// with 400/36140 and must not be used.
/**
 * A user-plan is Dot's binding of a plan to a line ("subscription" in
 * BrandVNO terms). This is the ONLY way to put a plan on an already-ACTIVATED
 * line: `PUT /v3/lines/{id} { planId }` returns 400/36650 "line is in the
 * wrong state" for ACTIVATED lines — planId there is only settable pre-activation.
 * Verified against Dot production (Aug 2026).
 */
export interface OxioUserPlan {
  userPlanId?: string;
  planId?: string;
  planDisplayName?: string;
  planClass?: string;
  status?: string; // USERPLAN_PENDING | USERPLAN_ACTIVE | USERPLAN_TERMINATED | ...
  lineId?: string;
  [key: string]: unknown;
}

// A custom duration uses the same product ID in the parent slot, never both
// selectors. Building this body does not authorize submitting a user-plan.
export function userPlanBody(planId: string): {plan:{planId:string}};
export function userPlanBody(planId: string, seconds: number): {plan:{parentPlanId:typeof GLOBAL_PAYG_ID; duration:typeof GLOBAL_PAYG_SECONDS}};
export function userPlanBody(planId: string, seconds?: number) {
  if (seconds === undefined) return {plan:{planId}};
  if (planId !== GLOBAL_PAYG_ID || seconds !== GLOBAL_PAYG_SECONDS) {
    throw new Error('Custom validity is restricted to the requested Global PAYG revision');
  }
  return {plan:{parentPlanId:planId, duration:seconds}} as const;
}

export async function attachPlanToLine(lineId: string, planId: string): Promise<OxioUserPlan> {
  const cfg = getOxioConfig();
  const res = await oxioFetch<{ userPlans?: OxioUserPlan[] }>(
    cfg,
    "POST",
    `/v3/lines/${encodeURIComponent(lineId)}/user-plans`,
    userPlanBody(planId),
  );
  return res.userPlans?.[0] ?? {};
}

/** List a line's user-plans, optionally filtered to live (active/pending) ones. */
export async function getLineUserPlans(
  lineId: string,
  opts: { liveOnly?: boolean } = {},
): Promise<OxioUserPlan[]> {
  const cfg = getOxioConfig();
  const query = opts.liveOnly ? "?status=USERPLAN_ACTIVE&status=USERPLAN_PENDING" : "";
  const res = await oxioFetch<{ userPlans?: OxioUserPlan[] }>(
    cfg,
    "GET",
    `/v3/lines/${encodeURIComponent(lineId)}/user-plans${query}`,
  );
  return res.userPlans ?? [];
}

/** True when an OxioError is the "line is in the wrong state" (not yet ACTIVE) rejection. */
export function isLineWrongStateError(err: unknown): boolean {
  if (!(err instanceof OxioError)) return false;
  if (err.status !== 400) return false;
  const body = err.body as Record<string, unknown> | null;
  if (!body) return false;
  const details = (body as { details?: Record<string, unknown> }).details;
  return !!details && typeof details.line === "string" && details.line.includes("wrong state");
}

export interface OxioPortInResponse {
  portingRequestId?: string;
  status?: string;
  [k: string]: unknown;
}

// Submit a port-in request to bring an existing number from another carrier
// onto a line (POST /v3/phone-numbers/port-in, `portInRequest`). Porting is
// asynchronous — the response only confirms submission; poll
// `getPortingRequests` for the live PORTING_* status.
export async function portInNumber(params: {
  lineId?: string;
  iccid?: string;
  phoneNumber: string;
  pin: string;
  accountNumber?: string;
}): Promise<OxioPortInResponse> {
  const cfg = getOxioConfig();
  const body: Record<string, unknown> = {
    phoneNumber: params.phoneNumber,
    pin: params.pin,
  };
  if (params.lineId) body.lineId = params.lineId;
  if (params.iccid) body.iccid = params.iccid;
  if (params.accountNumber) body.accountNumber = params.accountNumber;
  return await oxioFetch<OxioPortInResponse>(cfg, "POST", `/v3/phone-numbers/port-in`, body);
}

export interface OxioPortingRequest {
  portingRequestId?: string;
  status?: string;
  phoneNumber?: string;
  type?: string;
  [k: string]: unknown;
}

export interface OxioPortingRequestsResponse {
  portingRequests?: OxioPortingRequest[];
  [k: string]: unknown;
}

// List porting requests for a line (GET /v2/lines/{lineId}/porting-requests).
// Best-effort status lookup after a port-in submission.
export async function getPortingRequests(lineId: string): Promise<OxioPortingRequestsResponse> {
  const cfg = getOxioConfig();
  return await oxioFetch<OxioPortingRequestsResponse>(
    cfg,
    "GET",
    `/v2/lines/${encodeURIComponent(lineId)}/porting-requests?type=PORT_IN`,
  );
}

export interface OxioEndUserUpdate {
  firstName?: string;
  lastName?: string;
  email?: string;
  contactPhoneNumber?: { countryCode?: string; phoneNumber?: string };
  primaryAddress?: {
    address1?: string;
    address2?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    country?: string;
  };
}

// Edit an Dot end-user record (PUT /v2/end-users/{endUserId}, `endUserUpdate`).
export async function updateEndUser(endUserId: string, fields: OxioEndUserUpdate): Promise<OxioEndUser> {
  const cfg = getOxioConfig();
  const body: Record<string, unknown> = {};
  if (fields.firstName !== undefined) body.firstName = fields.firstName;
  if (fields.lastName !== undefined) body.lastName = fields.lastName;
  if (fields.email !== undefined) body.email = fields.email;
  if (fields.contactPhoneNumber) body.contactPhoneNumber = fields.contactPhoneNumber;
  if (fields.primaryAddress) body.primaryAddress = fields.primaryAddress;
  return await oxioFetch<OxioEndUser>(cfg, "PUT", `/v2/end-users/${encodeURIComponent(endUserId)}`, body);
}

export interface OxioMessageStatus {
  messageId?: string;
  status?: string;
  phoneNumber?: string;
  [k: string]: unknown;
}

// Send an SMS message via Dot (POST /v2/messages, `messageSendByPhoneNumber`).
// Only `channel: SMS` is supported by the BrandVNO API — there is NO email
// channel. Target by `lineId` or `phoneNumber`; body is 1–500 chars.
export async function sendSmsMessage(params: {
  lineId?: string;
  phoneNumber?: string;
  body: string;
  category?: "SYSTEM" | "PROMOTIONAL";
}): Promise<OxioMessageStatus> {
  const cfg = getOxioConfig();
  const body: Record<string, unknown> = {
    channel: "SMS",
    body: params.body,
    category: params.category || "SYSTEM",
  };
  if (params.lineId) body.lineId = params.lineId;
  else if (params.phoneNumber) body.phoneNumber = params.phoneNumber;
  return await oxioFetch<OxioMessageStatus>(cfg, "POST", `/v2/messages`, body);
}

// Generate a QR code data URL for an LPA activation string.
// Activation data NEVER leaves the trusted server — rendered locally with the qrcode library.
export async function generateLpaQrDataUrl(activation: string | null | undefined): Promise<string | null> {
  if (!activation) return null;
  try {
    const QRCode = (await import("qrcode")).default;
    const payload = activation.startsWith("LPA:") ? activation : `LPA:${activation}`;
    return await QRCode.toDataURL(payload, { errorCorrectionLevel: "M", margin: 1, width: 256 });
  } catch (err) {
    console.error("Failed to generate LPA QR code:", err);
    return null;
  }
}
