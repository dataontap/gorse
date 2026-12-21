/**
 * Read-only observability adapter contracts.
 *
 * These adapters deliberately do not discover vendor APIs, read databases, or
 * acquire credentials. Connection management supplies an authenticated client
 * (or an approved external collector) after its own preflight. The control
 * plane can use the exported descriptors to represent a source as disconnected
 * until that preflight has succeeded.
 */

export const OBSERVABILITY_ADAPTER_CONTRACT_VERSION = "observability-adapters/v1" as const;

export type SignalFamily =
  | "availability"
  | "capacity"
  | "charging"
  | "infrastructure"
  | "latency"
  | "logs"
  | "policy"
  | "routing"
  | "service_success"
  | "sessions"
  | "traffic";

export type ConnectionStatus = "approved" | "blocked" | "disconnected";

export interface SourceAdapterDescriptor {
  readonly contractVersion: typeof OBSERVABILITY_ADAPTER_CONTRACT_VERSION;
  readonly provider: string;
  readonly purpose: string;
  readonly collectionMethod: "api_poll" | "analytical_job" | "external_collector";
  readonly signalFamilies: readonly SignalFamily[];
  readonly connectionStatus: ConnectionStatus;
  /** A safe operational explanation; it must never contain credentials. */
  readonly statusDetail: string;
}

export type SourceFreshness = "fresh" | "stale" | "unknown";

/** Maps collection timestamps to an explicit quality bucket; unknown is never healthy. */
export function assessSourceFreshness(
  lastSuccessfulCollection: Date | undefined,
  expectedIntervalMs: number,
  now = Date.now(),
): SourceFreshness {
  if (!lastSuccessfulCollection || Number.isNaN(lastSuccessfulCollection.valueOf())) return "unknown";
  if (!Number.isFinite(expectedIntervalMs) || expectedIntervalMs <= 0) return "unknown";
  return now - lastSuccessfulCollection.valueOf() > expectedIntervalMs * 2 ? "stale" : "fresh";
}

/** Initial registry records: capabilities are present, connections are not. */
export const STANDARD_READ_ONLY_SOURCE_DESCRIPTORS: readonly SourceAdapterDescriptor[] = [
  {
    contractVersion: OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
    provider: "prometheus",
    purpose: "bounded aggregate metric queries",
    collectionMethod: "api_poll",
    signalFamilies: ["availability", "capacity", "infrastructure", "latency", "traffic"],
    connectionStatus: "disconnected",
    statusDetail: "An approved read-only Prometheus connection preflight is required.",
  },
  {
    contractVersion: OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
    provider: "loki",
    purpose: "bounded redacted log queries",
    collectionMethod: "api_poll",
    signalFamilies: ["logs"],
    connectionStatus: "disconnected",
    statusDetail: "An approved read-only Loki collector/query connection preflight is required.",
  },
  {
    contractVersion: OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
    provider: "cloudwatch",
    purpose: "bounded metrics and logs queries",
    collectionMethod: "api_poll",
    signalFamilies: ["availability", "infrastructure", "logs", "traffic"],
    connectionStatus: "disconnected",
    statusDetail: "An approved least-privilege AWS read connection preflight is required.",
  },
  {
    contractVersion: OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
    provider: "s3_athena",
    purpose: "bounded analytical snapshot manifests and jobs",
    collectionMethod: "analytical_job",
    signalFamilies: ["capacity", "sessions", "traffic"],
    connectionStatus: "disconnected",
    statusDetail: "An approved analytical-store workgroup and manifest preflight is required.",
  },
  {
    contractVersion: OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
    provider: "kafka_msk",
    purpose: "checkpointed operational events via external collector",
    collectionMethod: "external_collector",
    signalFamilies: ["charging", "policy", "routing", "service_success", "sessions"],
    connectionStatus: "disconnected",
    statusDetail: "No broker consumer is bundled; an approved external collector preflight is required.",
  },
] as const;

/**
 * Synthetic planning ceilings, not observed throughput or vendor pricing.
 * They make capacity/cost review possible before a live preflight.
 */
export const OBSERVABILITY_SYNTHETIC_LOAD_LIMITS = {
  readRequestsPerMinutePerAdapter: 30,
  collectorEnvelopesPerMinute: 60,
  prometheusSamplesPerRead: 11_000,
  lokiRecordsPerRead: 5_000,
  cloudWatchPointsPerRead: 10_000,
  cloudWatchLogRecordsPerRead: 5_000,
  s3ManifestEntriesPerRead: 1_000,
  athenaRowsPerCompletedPage: 1_000,
  kafkaEventsPerEnvelope: 1_000,
  retryAttemptsPerOperation: 3,
} as const;

export interface SyntheticLoadEstimate {
  readonly durationMinutes: number;
  /** Provider/API request planning units; excludes unknown provider pricing. */
  readonly maxReadRequestUnits: number;
  /** Extra request units required if every logical operation uses its retry budget. */
  readonly maxRecoveryRequestUnits: number;
  readonly maxPrometheusSamples: number;
  readonly maxLokiRecords: number;
  readonly maxCloudWatchPoints: number;
  readonly maxCloudWatchLogRecords: number;
  readonly maxS3ManifestEntries: number;
  /** `getJob` plus `getResultPage` consumes two bounded reads per result page. */
  readonly maxAthenaRows: number;
  readonly maxKafkaEvents: number;
}

export function estimateSyntheticLoad(durationMinutes: number): SyntheticLoadEstimate {
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1_440) {
    throw new ObservabilityAdapterError("synthetic load duration must be 1-1440 whole minutes", "INVALID_DATA");
  }
  const reads = OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.readRequestsPerMinutePerAdapter * durationMinutes;
  return {
    durationMinutes,
    // Prometheus, Loki, CloudWatch metrics/logs, S3, and Athena are each
    // independently limited adapter instances (six request budgets).
    maxReadRequestUnits: reads * 6,
    maxRecoveryRequestUnits: reads * 6 * (OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.retryAttemptsPerOperation - 1),
    maxPrometheusSamples: reads * OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.prometheusSamplesPerRead,
    maxLokiRecords: reads * OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.lokiRecordsPerRead,
    maxCloudWatchPoints: reads * OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.cloudWatchPointsPerRead,
    maxCloudWatchLogRecords: reads * OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.cloudWatchLogRecordsPerRead,
    maxS3ManifestEntries: reads * OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.s3ManifestEntriesPerRead,
    maxAthenaRows: Math.floor(reads / 2) * OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.athenaRowsPerCompletedPage,
    maxKafkaEvents: durationMinutes
      * OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.collectorEnvelopesPerMinute
      * OBSERVABILITY_SYNTHETIC_LOAD_LIMITS.kafkaEventsPerEnvelope,
  };
}

export class ObservabilityAdapterError extends Error {
  constructor(
    message: string,
    readonly code:
      | "BUDGET_EXCEEDED"
      | "CONTRACT_BLOCKED"
      | "INVALID_DATA"
      | "RATE_LIMITED"
      | "REMOTE_FAILURE"
      | "REPLAY_REJECTED"
      | "UNSAFE_QUERY",
    readonly retryable = false,
  ) {
    super(message);
    this.name = "ObservabilityAdapterError";
  }
}

const SENSITIVE_KEY = /^(?:subscriber(?:_?id)?|user(?:_?id)?|account(?:_?id)?|line(?:_?id)?|msisdn|imsi|imei|email|phone(?:_?number)?)$/i;

/**
 * Raw observability text is never safe for a general WNOC/AI surface. Kept as
 * a compatibility helper, but deliberately discards all content rather than
 * attempting incomplete pattern redaction.
 */
export function redactObservabilityText(_value: string): string {
  return "[REDACTED RAW OBSERVABILITY CONTENT]";
}

/** Never return a remote error body/message, which may contain PII or tokens. */
export function sanitizeAdapterError(error: unknown): string {
  if (error instanceof ObservabilityAdapterError) {
    return `Observability adapter ${error.code.toLowerCase().replace(/_/g, " ")}`;
  }
  return "External observability adapter request failed";
}

function assertSafeQuery(query: string, kind: "metric" | "log"): void {
  if (!query.trim()) {
    throw new ObservabilityAdapterError(`${kind} query is required`, "INVALID_DATA");
  }
  if (query.length > 2_048) {
    throw new ObservabilityAdapterError(`${kind} query exceeds the 2048 character budget`, "BUDGET_EXCEEDED");
  }
  const labelNames = [...query.matchAll(/(?:\{|,)\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|!=|=~|!~)/g)]
    .map((match) => match[1]);
  if (labelNames.some((name) => SENSITIVE_KEY.test(name))) {
    throw new ObservabilityAdapterError(
      `${kind} queries cannot filter on subscriber or account identifiers`,
      "UNSAFE_QUERY",
    );
  }
}

function assertTimeRange(start: Date, end: Date, maxRangeMs: number): void {
  if (!(start instanceof Date) || Number.isNaN(start.valueOf()) || !(end instanceof Date) || Number.isNaN(end.valueOf())) {
    throw new ObservabilityAdapterError("query bounds must be valid dates", "INVALID_DATA");
  }
  if (end <= start) throw new ObservabilityAdapterError("query end must be after start", "INVALID_DATA");
  if (end.valueOf() - start.valueOf() > maxRangeMs) {
    throw new ObservabilityAdapterError("query time window exceeds the approved budget", "BUDGET_EXCEEDED");
  }
}

export const ALLOWED_OBSERVABILITY_DIMENSION_KEYS = [
  "access_technology",
  "availability_zone",
  "component",
  "device_os",
  "device_version",
  "environment",
  "geography",
  "network_element",
  "plan",
  "product",
  "region",
  "result",
  "service",
  "status",
] as const;

const ALLOWED_DIMENSION_KEYS = new Set<string>(ALLOWED_OBSERVABILITY_DIMENSION_KEYS);
const SAFE_DIMENSION_VALUE = /^[A-Za-z][A-Za-z0-9 .:_/-]{0,99}$/;
const IP_ADDRESS_VALUE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const PHONE_VALUE = /^\+?\d{7,15}$/;

/** Drops unknown labels and rejects unsafe values on the bounded allowlist. */
export function safeObservabilityDimensions(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ObservabilityAdapterError("adapter response labels are malformed", "INVALID_DATA");
  }
  const dimensions: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (key === "__name__") continue;
    if (!ALLOWED_DIMENSION_KEYS.has(key) || SENSITIVE_KEY.test(key)) continue;
    if (
      typeof raw !== "string"
      || !SAFE_DIMENSION_VALUE.test(raw)
      || IP_ADDRESS_VALUE.test(raw)
      || PHONE_VALUE.test(raw)
    ) {
      throw new ObservabilityAdapterError("adapter response allowlisted label value is unsafe", "INVALID_DATA");
    }
    dimensions[key] = raw;
    if (Object.keys(dimensions).length > 12) {
      throw new ObservabilityAdapterError("adapter response has too many approved dimensions", "BUDGET_EXCEEDED");
    }
  }
  return dimensions;
}

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

export const DEFAULT_READ_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 250,
  maxDelayMs: 2_000,
};

export interface AdapterRuntime {
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly retryPolicy?: RetryPolicy;
}

export class FixedWindowRateLimiter {
  private readonly requests: number[] = [];

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}

  acquire(): void {
    const cutoff = this.now() - this.windowMs;
    while (this.requests.length && this.requests[0] <= cutoff) this.requests.shift();
    if (this.requests.length >= this.limit) {
      throw new ObservabilityAdapterError("read query rate limit reached", "RATE_LIMITED", true);
    }
    this.requests.push(this.now());
  }
}

export interface ReadAdapterOptions extends AdapterRuntime {
  /** Maximum requests in the rolling minute. Defaults to 30. */
  readonly requestsPerMinute?: number;
  /** Optional durable/source-scoped limiter supplied by the collection runner. */
  readonly rateLimiter?: FixedWindowRateLimiter;
}

abstract class ReadOnlyAdapter {
  protected readonly now: () => number;
  protected readonly sleep: (milliseconds: number) => Promise<void>;
  protected readonly retryPolicy: RetryPolicy;
  private readonly limiter: FixedWindowRateLimiter;

  protected constructor(options: ReadAdapterOptions = {}) {
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.retryPolicy = options.retryPolicy ?? DEFAULT_READ_RETRY_POLICY;
    if (!Number.isInteger(this.retryPolicy.maxAttempts) || this.retryPolicy.maxAttempts < 1) {
      throw new ObservabilityAdapterError("retry policy maxAttempts must be positive", "INVALID_DATA");
    }
    this.limiter = options.rateLimiter ?? new FixedWindowRateLimiter(options.requestsPerMinute ?? 30, 60_000, this.now);
  }

  protected async withRetry<T>(operation: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.retryPolicy.maxAttempts; attempt++) {
      this.limiter.acquire();
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        const retryable = error instanceof ObservabilityAdapterError && error.retryable;
        if (!retryable || attempt === this.retryPolicy.maxAttempts) break;
        const delay = Math.min(
          this.retryPolicy.maxDelayMs,
          this.retryPolicy.baseDelayMs * 2 ** (attempt - 1),
        );
        await this.sleep(delay);
      }
    }
    if (lastError instanceof ObservabilityAdapterError) throw lastError;
    throw new ObservabilityAdapterError(sanitizeAdapterError(lastError), "REMOTE_FAILURE", true);
  }
}

export interface MeasurementPoint {
  readonly measuredAt: string;
  readonly value: number;
  readonly dimensions: Record<string, string>;
}

export interface PrometheusRangeQuery {
  readonly query: string;
  readonly start: Date;
  readonly end: Date;
  readonly stepSeconds: number;
}

export interface PrometheusRangeResult {
  readonly source: "prometheus";
  readonly points: readonly MeasurementPoint[];
  readonly queriedAt: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Prometheus HTTP API reader. Its caller supplies a credential-bound fetch
 * implementation; this adapter neither receives nor stores a credential.
 */
export class PrometheusReadAdapter extends ReadOnlyAdapter {
  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: FetchLike = fetch,
    options: ReadAdapterOptions = {},
  ) {
    super(options);
  }

  async queryRange(input: PrometheusRangeQuery): Promise<PrometheusRangeResult> {
    assertSafeQuery(input.query, "metric");
    assertTimeRange(input.start, input.end, 31 * 24 * 60 * 60 * 1_000);
    if (!Number.isInteger(input.stepSeconds) || input.stepSeconds < 1 || input.stepSeconds > 3_600) {
      throw new ObservabilityAdapterError("stepSeconds must be between 1 and 3600", "INVALID_DATA");
    }
    const estimatedSamples = Math.ceil((input.end.valueOf() - input.start.valueOf()) / (input.stepSeconds * 1_000));
    if (estimatedSamples > 11_000) {
      throw new ObservabilityAdapterError("metric query sample budget exceeded", "BUDGET_EXCEEDED");
    }
    const url = new URL("/api/v1/query_range", this.baseUrl);
    url.searchParams.set("query", input.query);
    url.searchParams.set("start", input.start.toISOString());
    url.searchParams.set("end", input.end.toISOString());
    url.searchParams.set("step", String(input.stepSeconds));
    const payload = await this.withRetry(() => fetchJson(this.fetcher, url));
    return {
      source: "prometheus",
      points: parsePrometheusPoints(payload),
      queriedAt: new Date(this.now()).toISOString(),
    };
  }
}

function parsePrometheusPoints(payload: unknown): MeasurementPoint[] {
  const root = asRecord(payload, "Prometheus response");
  const data = asRecord(root.data, "Prometheus response data");
  const result = data.result;
  if (!Array.isArray(result)) throw new ObservabilityAdapterError("Prometheus result is malformed", "INVALID_DATA");
  const points: MeasurementPoint[] = [];
  for (const series of result) {
    const item = asRecord(series, "Prometheus series");
    const dimensions = safeObservabilityDimensions(item.metric);
    if (!Array.isArray(item.values)) throw new ObservabilityAdapterError("Prometheus values are malformed", "INVALID_DATA");
    for (const pair of item.values) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "number" || typeof pair[1] !== "string") {
        throw new ObservabilityAdapterError("Prometheus sample is malformed", "INVALID_DATA");
      }
      const value = Number(pair[1]);
      if (!Number.isFinite(value)) throw new ObservabilityAdapterError("Prometheus value is not numeric", "INVALID_DATA");
      const measuredAt = new Date(pair[0] * 1_000);
      if (Number.isNaN(measuredAt.valueOf())) throw new ObservabilityAdapterError("Prometheus timestamp is malformed", "INVALID_DATA");
      points.push({ measuredAt: measuredAt.toISOString(), value, dimensions });
      if (points.length > 11_000) throw new ObservabilityAdapterError("metric response exceeds sample budget", "BUDGET_EXCEEDED");
    }
  }
  return points;
}

export interface LokiRangeQuery {
  readonly query: string;
  readonly start: Date;
  readonly end: Date;
  readonly limit?: number;
}

export interface RedactedLogEntry {
  readonly observedAt: string;
  readonly labels: Record<string, string>;
  /** Raw log body is intentionally never returned. */
  readonly eventCategory: "redacted_log";
  readonly eventCount: 1;
}

export class LokiReadAdapter extends ReadOnlyAdapter {
  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: FetchLike = fetch,
    options: ReadAdapterOptions = {},
  ) {
    super(options);
  }

  async queryRange(input: LokiRangeQuery): Promise<readonly RedactedLogEntry[]> {
    assertSafeQuery(input.query, "log");
    assertTimeRange(input.start, input.end, 7 * 24 * 60 * 60 * 1_000);
    const limit = input.limit ?? 1_000;
    if (!Number.isInteger(limit) || limit < 1 || limit > 5_000) {
      throw new ObservabilityAdapterError("log limit must be between 1 and 5000", "BUDGET_EXCEEDED");
    }
    const url = new URL("/loki/api/v1/query_range", this.baseUrl);
    url.searchParams.set("query", input.query);
    url.searchParams.set("start", String(input.start.valueOf() * 1_000_000));
    url.searchParams.set("end", String(input.end.valueOf() * 1_000_000));
    url.searchParams.set("limit", String(limit));
    const payload = await this.withRetry(() => fetchJson(this.fetcher, url));
    return parseLokiEntries(payload, limit);
  }
}

function parseLokiEntries(payload: unknown, limit: number): RedactedLogEntry[] {
  const root = asRecord(payload, "Loki response");
  const data = asRecord(root.data, "Loki response data");
  if (!Array.isArray(data.result)) throw new ObservabilityAdapterError("Loki result is malformed", "INVALID_DATA");
  const entries: RedactedLogEntry[] = [];
  for (const stream of data.result) {
    const item = asRecord(stream, "Loki stream");
    const labels = safeObservabilityDimensions(item.stream);
    if (!Array.isArray(item.values)) throw new ObservabilityAdapterError("Loki values are malformed", "INVALID_DATA");
    for (const value of item.values) {
      if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== "string" || typeof value[1] !== "string") {
        throw new ObservabilityAdapterError("Loki log entry is malformed", "INVALID_DATA");
      }
      const nanoseconds = Number(value[0]);
      if (!Number.isFinite(nanoseconds)) throw new ObservabilityAdapterError("Loki timestamp is malformed", "INVALID_DATA");
      const observedAt = new Date(Math.floor(nanoseconds / 1_000_000));
      if (Number.isNaN(observedAt.valueOf())) throw new ObservabilityAdapterError("Loki timestamp is malformed", "INVALID_DATA");
      entries.push({
        observedAt: observedAt.toISOString(),
        labels,
        eventCategory: "redacted_log",
        eventCount: 1,
      });
      if (entries.length > limit) throw new ObservabilityAdapterError("log response exceeds result budget", "BUDGET_EXCEEDED");
    }
  }
  return entries;
}

async function fetchJson(fetcher: FetchLike, url: URL): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(url.toString(), { method: "GET", headers: { Accept: "application/json" } });
  } catch (error) {
    throw new ObservabilityAdapterError(sanitizeAdapterError(error), "REMOTE_FAILURE", true);
  }
  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    throw new ObservabilityAdapterError(`read adapter returned HTTP ${response.status}`, "REMOTE_FAILURE", retryable);
  }
  try {
    return await response.json();
  } catch {
    throw new ObservabilityAdapterError("read adapter returned invalid JSON", "INVALID_DATA");
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ObservabilityAdapterError(`${label} is malformed`, "INVALID_DATA");
  }
  return value as Record<string, unknown>;
}

export interface CloudWatchMetricDataRequest {
  readonly metricDataQueries: readonly Record<string, unknown>[];
  readonly startTime: Date;
  readonly endTime: Date;
  readonly nextToken?: string;
  readonly scanBy?: "TimestampAscending" | "TimestampDescending";
}

export interface CloudWatchMetricDataPage {
  readonly metricDataResults: readonly {
    readonly id: string;
    readonly timestamps: readonly Date[];
    readonly values: readonly number[];
    readonly statusCode?: string;
  }[];
  readonly nextToken?: string;
}

/** Implemented by an approved AWS connection; no AWS SDK is bundled here. */
export interface CloudWatchReadClient {
  getMetricData(request: CloudWatchMetricDataRequest): Promise<CloudWatchMetricDataPage>;
}

export class CloudWatchReadAdapter extends ReadOnlyAdapter {
  constructor(private readonly client: CloudWatchReadClient, options: ReadAdapterOptions = {}) {
    super(options);
  }

  async getMetricData(
    input: Omit<CloudWatchMetricDataRequest, "nextToken">,
    maxPages = 10,
  ): Promise<readonly MeasurementPoint[]> {
    assertTimeRange(input.startTime, input.endTime, 31 * 24 * 60 * 60 * 1_000);
    if (!Array.isArray(input.metricDataQueries) || input.metricDataQueries.length < 1 || input.metricDataQueries.length > 100) {
      throw new ObservabilityAdapterError("CloudWatch requires 1-100 metric queries", "BUDGET_EXCEEDED");
    }
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 25) {
      throw new ObservabilityAdapterError("CloudWatch maxPages must be between 1 and 25", "BUDGET_EXCEEDED");
    }
    let token: string | undefined;
    const points: MeasurementPoint[] = [];
    const seenTokens = new Set<string>();
    for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
      const page = await this.withRetry(() => this.client.getMetricData({ ...input, nextToken: token }));
      for (const result of page.metricDataResults) {
        if (!Array.isArray(result.timestamps) || !Array.isArray(result.values) || result.timestamps.length !== result.values.length) {
          throw new ObservabilityAdapterError("CloudWatch metric page is malformed", "INVALID_DATA");
        }
        for (let i = 0; i < result.timestamps.length; i++) {
          const value = result.values[i];
          if (!(result.timestamps[i] instanceof Date) || Number.isNaN(result.timestamps[i].valueOf()) || !Number.isFinite(value)) {
            throw new ObservabilityAdapterError("CloudWatch datapoint is malformed", "INVALID_DATA");
          }
          points.push({
            measuredAt: result.timestamps[i].toISOString(),
            value,
            dimensions: { query_id: result.id },
          });
          if (points.length > 10_000) throw new ObservabilityAdapterError("CloudWatch response exceeds point budget", "BUDGET_EXCEEDED");
        }
      }
      if (!page.nextToken) return points;
      if (seenTokens.has(page.nextToken)) throw new ObservabilityAdapterError("CloudWatch repeated a pagination token", "REPLAY_REJECTED");
      seenTokens.add(page.nextToken);
      token = page.nextToken;
    }
    throw new ObservabilityAdapterError("CloudWatch pagination exceeded page budget", "BUDGET_EXCEEDED");
  }
}

export interface CloudWatchLogEvent {
  readonly timestamp: number;
  readonly message: string;
  readonly eventId?: string;
  readonly logStreamName?: string;
}

export interface CloudWatchLogPage {
  readonly events: readonly CloudWatchLogEvent[];
  readonly nextToken?: string;
}

export interface CloudWatchLogsReadClient {
  filterLogEvents(input: {
    readonly logGroupName: string;
    readonly startTime: Date;
    readonly endTime: Date;
    readonly nextToken?: string;
    readonly limit: number;
  }): Promise<CloudWatchLogPage>;
}

export class CloudWatchLogsReadAdapter extends ReadOnlyAdapter {
  constructor(private readonly client: CloudWatchLogsReadClient, options: ReadAdapterOptions = {}) {
    super(options);
  }

  async filterLogEvents(input: {
    readonly logGroupName: string;
    readonly startTime: Date;
    readonly endTime: Date;
    readonly maxPages?: number;
    readonly pageSize?: number;
  }): Promise<readonly RedactedLogEntry[]> {
    assertTimeRange(input.startTime, input.endTime, 7 * 24 * 60 * 60 * 1_000);
    if (!/^[A-Za-z0-9_./#:-]{1,512}$/.test(input.logGroupName)) {
      throw new ObservabilityAdapterError("CloudWatch log group name is malformed", "INVALID_DATA");
    }
    const maxPages = input.maxPages ?? 10;
    const pageSize = input.pageSize ?? 500;
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 25 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1_000) {
      throw new ObservabilityAdapterError("CloudWatch log pagination exceeds the approved budget", "BUDGET_EXCEEDED");
    }
    const entries: RedactedLogEntry[] = [];
    const seenTokens = new Set<string>();
    let nextToken: string | undefined;
    for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
      const page = await this.withRetry(() => this.client.filterLogEvents({
        logGroupName: input.logGroupName,
        startTime: input.startTime,
        endTime: input.endTime,
        nextToken,
        limit: pageSize,
      }));
      if (!Array.isArray(page.events) || page.events.length > pageSize) {
        throw new ObservabilityAdapterError("CloudWatch log page is malformed", "INVALID_DATA");
      }
      for (const event of page.events) {
        if (!event || !Number.isFinite(event.timestamp) || typeof event.message !== "string") {
          throw new ObservabilityAdapterError("CloudWatch log event is malformed", "INVALID_DATA");
        }
        const observedAt = new Date(event.timestamp);
        if (Number.isNaN(observedAt.valueOf())) throw new ObservabilityAdapterError("CloudWatch log event timestamp is malformed", "INVALID_DATA");
        entries.push({
          observedAt: observedAt.toISOString(),
          labels: {
            service: "cloudwatch",
          },
          eventCategory: "redacted_log",
          eventCount: 1,
        });
        if (entries.length > 5_000) throw new ObservabilityAdapterError("CloudWatch log response exceeds result budget", "BUDGET_EXCEEDED");
      }
      if (!page.nextToken) return entries;
      if (seenTokens.has(page.nextToken)) throw new ObservabilityAdapterError("CloudWatch logs repeated a pagination token", "REPLAY_REJECTED");
      seenTokens.add(page.nextToken);
      nextToken = page.nextToken;
    }
    throw new ObservabilityAdapterError("CloudWatch log pagination exceeded page budget", "BUDGET_EXCEEDED");
  }
}

export interface AthenaQueryExecution {
  readonly queryExecutionId: string;
  readonly state: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  readonly stateChangeReason?: string;
}

export interface AnalyticalSnapshot {
  /** A non-secret object reference; never a presigned URL or raw archive. */
  readonly objectRef: string;
  readonly observedAt: string;
  readonly sizeBytes: number;
  readonly contentType?: string;
}

export interface S3AnalyticalSnapshotPage {
  readonly snapshots: readonly AnalyticalSnapshot[];
  readonly nextToken?: string;
}

/**
 * A least-privilege analytical-store client may list approved snapshot
 * manifests. It does not expose GetObject or presigned URL operations.
 */
export interface S3AnalyticalSnapshotReadClient {
  listSnapshots(input: {
    readonly prefix: string;
    readonly continuationToken?: string;
    readonly maxKeys: number;
  }): Promise<S3AnalyticalSnapshotPage>;
}

export class S3AnalyticalSnapshotAdapter extends ReadOnlyAdapter {
  constructor(private readonly client: S3AnalyticalSnapshotReadClient, options: ReadAdapterOptions = {}) {
    super(options);
  }

  async listSnapshotManifest(prefix: string, maxPages = 10, pageSize = 100): Promise<readonly AnalyticalSnapshot[]> {
    if (!/^[A-Za-z0-9!_.*'=()/-]{1,512}$/.test(prefix) || prefix.includes("..")) {
      throw new ObservabilityAdapterError("snapshot prefix is malformed", "INVALID_DATA");
    }
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 25 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 1_000) {
      throw new ObservabilityAdapterError("snapshot pagination exceeds the approved budget", "BUDGET_EXCEEDED");
    }
    const snapshots: AnalyticalSnapshot[] = [];
    const seenTokens = new Set<string>();
    let continuationToken: string | undefined;
    for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
      const page = await this.withRetry(() => this.client.listSnapshots({ prefix, continuationToken, maxKeys: pageSize }));
      if (!Array.isArray(page.snapshots) || page.snapshots.length > pageSize) {
        throw new ObservabilityAdapterError("snapshot manifest page is malformed", "INVALID_DATA");
      }
      for (const snapshot of page.snapshots) {
        if (!snapshot || !/^[A-Za-z0-9!_.*'=()/-]{1,1024}$/.test(snapshot.objectRef) || snapshot.objectRef.includes("..") || Number.isNaN(Date.parse(snapshot.observedAt)) || !Number.isInteger(snapshot.sizeBytes) || snapshot.sizeBytes < 0) {
          throw new ObservabilityAdapterError("snapshot manifest entry is malformed", "INVALID_DATA");
        }
        snapshots.push(snapshot);
      }
      if (!page.nextToken) return snapshots;
      if (seenTokens.has(page.nextToken)) throw new ObservabilityAdapterError("snapshot manifest repeated a pagination token", "REPLAY_REJECTED");
      seenTokens.add(page.nextToken);
      continuationToken = page.nextToken;
    }
    throw new ObservabilityAdapterError("snapshot manifest exceeded page budget", "BUDGET_EXCEEDED");
  }
}

export interface AthenaResultPage {
  readonly rows: readonly (readonly string[])[];
  readonly nextToken?: string;
}

/** Implemented by an approved analytical-store connection. */
export interface AthenaReadClient {
  startQueryExecution(input: { readonly queryString: string; readonly workGroup: string }): Promise<{ readonly queryExecutionId: string }>;
  getQueryExecution(queryExecutionId: string): Promise<AthenaQueryExecution>;
  getQueryResults(input: { readonly queryExecutionId: string; readonly nextToken?: string; readonly maxResults: number }): Promise<AthenaResultPage>;
}

export interface AnalyticalQueryJob {
  readonly jobId: string;
  readonly provider: "athena";
  readonly status: "submitted" | "running" | "succeeded" | "failed" | "cancelled";
  readonly safeReason?: string;
}

/**
 * Athena queries are asynchronous by design. The adapter never reads raw S3
 * objects and only permits a bounded, read-only query job and result pages.
 */
export class AthenaReadAdapter extends ReadOnlyAdapter {
  constructor(private readonly client: AthenaReadClient, options: ReadAdapterOptions = {}) {
    super(options);
  }

  async submitReadOnlyQuery(queryString: string, workGroup: string): Promise<AnalyticalQueryJob> {
    assertReadOnlySql(queryString);
    if (!/^[A-Za-z0-9_.-]{1,128}$/.test(workGroup)) {
      throw new ObservabilityAdapterError("Athena workgroup is malformed", "INVALID_DATA");
    }
    const job = await this.withRetry(() => this.client.startQueryExecution({ queryString, workGroup }));
    if (!job.queryExecutionId) throw new ObservabilityAdapterError("Athena did not return a query execution id", "INVALID_DATA");
    return { jobId: job.queryExecutionId, provider: "athena", status: "submitted" };
  }

  async getJob(jobId: string): Promise<AnalyticalQueryJob> {
    assertJobId(jobId);
    const execution = await this.withRetry(() => this.client.getQueryExecution(jobId));
    const status: AnalyticalQueryJob["status"] = execution.state === "QUEUED"
      ? "submitted"
      : execution.state.toLowerCase() as Exclude<AnalyticalQueryJob["status"], "submitted">;
    return {
      jobId,
      provider: "athena",
      status,
      safeReason: execution.stateChangeReason ? redactObservabilityText(execution.stateChangeReason).slice(0, 300) : undefined,
    };
  }

  async getResultPage(jobId: string, nextToken?: string, maxResults = 500): Promise<AthenaResultPage> {
    assertJobId(jobId);
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 1_000) {
      throw new ObservabilityAdapterError("Athena page size must be between 1 and 1000", "BUDGET_EXCEEDED");
    }
    if (nextToken && nextToken.length > 2_048) throw new ObservabilityAdapterError("Athena page token is malformed", "INVALID_DATA");
    const state = await this.getJob(jobId);
    if (state.status !== "succeeded") {
      throw new ObservabilityAdapterError(`Athena job is ${state.status}`, "REMOTE_FAILURE", state.status === "running" || state.status === "submitted");
    }
    const page = await this.withRetry(() => this.client.getQueryResults({ queryExecutionId: jobId, nextToken, maxResults }));
    if (!Array.isArray(page.rows) || page.rows.length > maxResults || page.rows.some((row) => !Array.isArray(row) || row.some((cell) => typeof cell !== "string"))) {
      throw new ObservabilityAdapterError("Athena result page is malformed", "INVALID_DATA");
    }
    return { rows: page.rows, nextToken: page.nextToken };
  }
}

function assertReadOnlySql(sql: string): void {
  const trimmed = sql.trim();
  if (!trimmed || trimmed.length > 8_192) throw new ObservabilityAdapterError("Athena query exceeds the approved budget", "BUDGET_EXCEEDED");
  if (!/^(select|with|explain)\b/i.test(trimmed) || /;|--|\/\*|\b(insert|update|delete|merge|drop|alter|create|grant|revoke|unload|msck|call)\b/i.test(trimmed)) {
    throw new ObservabilityAdapterError("Athena adapter accepts only a single read-only SELECT/WITH/EXPLAIN query", "UNSAFE_QUERY");
  }
}

function assertJobId(jobId: string): void {
  if (!/^[A-Za-z0-9-]{1,128}$/.test(jobId)) throw new ObservabilityAdapterError("Athena job id is malformed", "INVALID_DATA");
}

export interface KafkaCheckpoint {
  readonly topic: string;
  readonly partition: number;
  /** Decimal offset supplied by the external collector. */
  readonly offset: string;
}

export interface KafkaCollectorEvent {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly signalFamily: SignalFamily;
  /** Structured aggregate only; raw collector/log/vendor payloads are forbidden. */
  readonly payload: CollectorSafePayload;
}

export interface CollectorSafePayload {
  readonly category: "operational_event" | "alert" | "measurement" | "lag";
  readonly severity?: "info" | "warning" | "critical";
  readonly count?: number;
  readonly dimensions?: Record<string, string>;
}

export interface KafkaCollectorEnvelope {
  readonly contractVersion: typeof OBSERVABILITY_ADAPTER_CONTRACT_VERSION;
  readonly sourceId: string;
  readonly collectorId: string;
  readonly nonce: string;
  readonly collectedAt: string;
  readonly checkpoint: KafkaCheckpoint;
  readonly events: readonly KafkaCollectorEvent[];
}

/**
 * A route authenticates the collector using the existing secure connection
 * manager/HMAC flow, then passes this proof. This prevents a registry "kafka"
 * enum from being mistaken for a live broker consumer.
 */
export interface AuthenticatedCollectorContext {
  readonly authenticatedSourceId: string;
  readonly approvedContractId: string;
  /** Resolved by the source registry after authorization, never client supplied. */
  readonly sourceEnabled: boolean;
}

export interface KafkaCollectorBridgeStore {
  getCheckpoint(sourceId: string, topic: string, partition: number): Promise<KafkaCheckpoint | undefined>;
  hasNonce(sourceId: string, nonce: string): Promise<boolean>;
  /**
   * Atomically records the nonce and checkpoint. Production implementations
   * must make this transaction durable before events are handed downstream.
   */
  commitAcceptance(input: {
    readonly sourceId: string;
    readonly nonce: string;
    readonly nonceExpiresAt: Date;
    readonly checkpoint: KafkaCheckpoint;
    readonly events: readonly KafkaCollectorEvent[];
  }): Promise<void>;
}

export interface CollectorAcceptance {
  readonly acceptedEvents: readonly KafkaCollectorEvent[];
  readonly duplicateEventIds: readonly string[];
  readonly outOfOrderEventIds: readonly string[];
  readonly checkpoint: KafkaCheckpoint;
}

export class ExternalKafkaCollectorBridge {
  private readonly limiter: FixedWindowRateLimiter;

  constructor(
    private readonly store: KafkaCollectorBridgeStore,
    private readonly options: {
      readonly maxEventsPerEnvelope?: number;
      readonly maxEnvelopesPerMinute?: number;
      readonly nonceTtlMs?: number;
      readonly now?: () => number;
    } = {},
  ) {
    this.limiter = new FixedWindowRateLimiter(
      options.maxEnvelopesPerMinute ?? 60,
      60_000,
      options.now ?? Date.now,
    );
  }

  async accept(envelope: KafkaCollectorEnvelope, context: AuthenticatedCollectorContext): Promise<CollectorAcceptance> {
    this.limiter.acquire();
    validateKafkaEnvelope(envelope, context, this.options.maxEventsPerEnvelope ?? 1_000);
    if (await this.store.hasNonce(envelope.sourceId, envelope.nonce)) {
      throw new ObservabilityAdapterError("collector envelope nonce was already accepted", "REPLAY_REJECTED");
    }
    const prior = await this.store.getCheckpoint(envelope.sourceId, envelope.checkpoint.topic, envelope.checkpoint.partition);
    if (prior && BigInt(envelope.checkpoint.offset) <= BigInt(prior.offset)) {
      throw new ObservabilityAdapterError("collector checkpoint is replayed or behind the saved checkpoint", "REPLAY_REJECTED");
    }
    const seenIds = new Set<string>();
    const acceptedEvents: KafkaCollectorEvent[] = [];
    const duplicateEventIds: string[] = [];
    const outOfOrderEventIds: string[] = [];
    let lastOccurredAt = 0;
    for (const event of envelope.events) {
      if (seenIds.has(event.eventId)) {
        duplicateEventIds.push(event.eventId);
        continue;
      }
      seenIds.add(event.eventId);
      const occurredAt = Date.parse(event.occurredAt);
      if (occurredAt < lastOccurredAt) outOfOrderEventIds.push(event.eventId);
      lastOccurredAt = Math.max(lastOccurredAt, occurredAt);
      // Persist the allowlisted projection, not the original payload that
      // validation inspected. Unknown label keys may contain subscriber data.
      acceptedEvents.push({
        eventId: event.eventId,
        occurredAt: event.occurredAt,
        signalFamily: event.signalFamily,
        payload: {
          category: event.payload.category,
          ...(event.payload.severity === undefined ? {} : { severity: event.payload.severity }),
          ...(event.payload.count === undefined ? {} : { count: event.payload.count }),
          ...(event.payload.dimensions === undefined ? {} : {
            dimensions: safeObservabilityDimensions(event.payload.dimensions),
          }),
        },
      });
    }
    await this.store.commitAcceptance({
      sourceId: envelope.sourceId,
      nonce: envelope.nonce,
      nonceExpiresAt: new Date((this.options.now ?? Date.now)() + (this.options.nonceTtlMs ?? 5 * 60 * 1_000)),
      checkpoint: envelope.checkpoint,
      events: acceptedEvents,
    });
    return { acceptedEvents, duplicateEventIds, outOfOrderEventIds, checkpoint: envelope.checkpoint };
  }
}

function validateKafkaEnvelope(
  envelope: KafkaCollectorEnvelope,
  context: AuthenticatedCollectorContext,
  maxEvents: number,
): void {
  if (envelope.contractVersion !== OBSERVABILITY_ADAPTER_CONTRACT_VERSION) {
    throw new ObservabilityAdapterError("unsupported collector contract version", "INVALID_DATA");
  }
  if (!context.sourceEnabled || !context.approvedContractId || context.authenticatedSourceId !== envelope.sourceId) {
    throw new ObservabilityAdapterError("collector source is not authenticated for this contract", "CONTRACT_BLOCKED");
  }
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(envelope.sourceId) || !/^[A-Za-z0-9_.:-]{1,128}$/.test(envelope.collectorId)) {
    throw new ObservabilityAdapterError("collector source or collector id is malformed", "INVALID_DATA");
  }
  if (!/^[A-Za-z0-9-]{16,128}$/.test(envelope.nonce) || Number.isNaN(Date.parse(envelope.collectedAt))) {
    throw new ObservabilityAdapterError("collector nonce or collection time is malformed", "INVALID_DATA");
  }
  if (!Array.isArray(envelope.events) || envelope.events.length > maxEvents) {
    throw new ObservabilityAdapterError("collector event batch exceeds the approved budget", "BUDGET_EXCEEDED");
  }
  if (!/^[A-Za-z0-9._-]{1,249}$/.test(envelope.checkpoint.topic) || !Number.isInteger(envelope.checkpoint.partition) || envelope.checkpoint.partition < 0 || !/^\d+$/.test(envelope.checkpoint.offset)) {
    throw new ObservabilityAdapterError("collector checkpoint is malformed", "INVALID_DATA");
  }
  for (const event of envelope.events) {
    if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(event.eventId) || Number.isNaN(Date.parse(event.occurredAt)) || !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) {
      throw new ObservabilityAdapterError("collector event is malformed", "INVALID_DATA");
    }
    assertCollectorPayloadIsStructured(event.payload);
  }
}

function assertCollectorPayloadIsStructured(value: CollectorSafePayload): void {
  const allowed = new Set(["category", "severity", "count", "dimensions"]);
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !allowed.has(key))) {
    throw new ObservabilityAdapterError("collector payload must be a structured aggregate without raw fields", "UNSAFE_QUERY");
  }
  if (!["operational_event", "alert", "measurement", "lag"].includes(value.category)) {
    throw new ObservabilityAdapterError("collector payload category is malformed", "INVALID_DATA");
  }
  if (value.severity !== undefined && !["info", "warning", "critical"].includes(value.severity)) {
    throw new ObservabilityAdapterError("collector payload severity is malformed", "INVALID_DATA");
  }
  if (value.count !== undefined && (!Number.isInteger(value.count) || value.count < 0 || value.count > 1_000_000)) {
    throw new ObservabilityAdapterError("collector payload count is malformed", "INVALID_DATA");
  }
  if (value.dimensions !== undefined) {
    safeObservabilityDimensions(value.dimensions);
  }
}

/** A test-only/reference store. Production callers must use durable storage. */
export class InMemoryKafkaCollectorBridgeStore implements KafkaCollectorBridgeStore {
  private readonly checkpoints = new Map<string, KafkaCheckpoint>();
  private readonly nonces = new Map<string, Date>();

  async getCheckpoint(sourceId: string, topic: string, partition: number): Promise<KafkaCheckpoint | undefined> {
    return this.checkpoints.get(`${sourceId}:${topic}:${partition}`);
  }
  async hasNonce(sourceId: string, nonce: string): Promise<boolean> {
    const expiresAt = this.nonces.get(`${sourceId}:${nonce}`);
    return !!expiresAt && expiresAt > new Date();
  }
  async commitAcceptance(input: {
    readonly sourceId: string;
    readonly nonce: string;
    readonly nonceExpiresAt: Date;
    readonly checkpoint: KafkaCheckpoint;
    readonly events: readonly KafkaCollectorEvent[];
  }): Promise<void> {
    this.checkpoints.set(`${input.sourceId}:${input.checkpoint.topic}:${input.checkpoint.partition}`, input.checkpoint);
    const { sourceId, nonce, nonceExpiresAt: expiresAt } = input;
    this.nonces.set(`${sourceId}:${nonce}`, expiresAt);
  }
}

export const TELECOM_PROVIDERS = [
  "altimira",
  "pcrf",
  "cbs",
  "matrixx",
  "dra_dsr",
  "hss",
  "ims",
  "tas",
  "smsc",
  "content_services",
  "boss_kloudville",
  "mediation_cdr",
  "migration_routing",
] as const;

export type TelecomProvider = (typeof TELECOM_PROVIDERS)[number];
export type TelecomCollectionMethod = "read_only_api" | "read_only_export" | "authenticated_collector";

export interface TelecomReadOnlyContract {
  readonly schemaVersion: "telecom-observation/v1";
  readonly provider: TelecomProvider;
  readonly contractId: string;
  readonly status: "approved" | "blocked";
  readonly collectionMethod: TelecomCollectionMethod;
  readonly signalFamilies: readonly SignalFamily[];
  /** Vendor documentation/change record, not a secret or endpoint. */
  readonly vendorEvidenceRef?: string;
  /** Required when status is blocked; makes missing authorization visible. */
  readonly blockedReason?: string;
}

export interface TelecomObservation {
  readonly schemaVersion: "telecom-observation/v1";
  readonly provider: TelecomProvider;
  readonly observationId: string;
  readonly observedAt: string;
  readonly signalFamily: SignalFamily;
  readonly metric: string;
  readonly value: number;
  readonly unit: string;
  readonly scope: { readonly organizationRef: string; readonly brandRef?: string; readonly environment: string };
  /** Only a protected, pre-authorized crosswalk reference may be supplied. */
  readonly protectedIdentityRef?: string;
}

/**
 * Validation is intentionally provider-neutral. Until an approved contract
 * documents its vendor fields, the adapter cannot make a vendor network/API or
 * database call.
 */
export function validateTelecomReadOnlyContract(contract: TelecomReadOnlyContract): TelecomReadOnlyContract {
  if (!TELECOM_PROVIDERS.includes(contract.provider) || !/^telecom-contract-[A-Za-z0-9._-]{1,100}$/.test(contract.contractId)) {
    throw new ObservabilityAdapterError("telecom contract identity is malformed", "INVALID_DATA");
  }
  if (!Array.isArray(contract.signalFamilies) || contract.signalFamilies.length === 0) {
    throw new ObservabilityAdapterError("telecom contract must declare signal families", "INVALID_DATA");
  }
  if (contract.status === "approved" && !contract.vendorEvidenceRef?.trim()) {
    throw new ObservabilityAdapterError("approved telecom contract requires vendor evidence", "CONTRACT_BLOCKED");
  }
  if (contract.status === "blocked" && !contract.blockedReason?.trim()) {
    throw new ObservabilityAdapterError("blocked telecom contract requires a reason", "INVALID_DATA");
  }
  return contract;
}

export function validateTelecomObservation(
  observation: TelecomObservation,
  contract: TelecomReadOnlyContract,
): TelecomObservation {
  validateTelecomReadOnlyContract(contract);
  if (contract.status !== "approved") {
    throw new ObservabilityAdapterError(`telecom source is blocked: ${contract.blockedReason}`, "CONTRACT_BLOCKED");
  }
  if (observation.schemaVersion !== "telecom-observation/v1" || observation.provider !== contract.provider || !contract.signalFamilies.includes(observation.signalFamily)) {
    throw new ObservabilityAdapterError("telecom observation does not match its approved contract", "INVALID_DATA");
  }
  if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(observation.observationId) || !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/.test(observation.metric) || !Number.isFinite(observation.value) || !observation.unit.trim() || Number.isNaN(Date.parse(observation.observedAt))) {
    throw new ObservabilityAdapterError("telecom observation is malformed", "INVALID_DATA");
  }
  if (!/^org:[A-Za-z0-9_.-]{1,100}$/.test(observation.scope.organizationRef) || !/^[A-Za-z0-9_.-]{1,64}$/.test(observation.scope.environment)) {
    throw new ObservabilityAdapterError("telecom observation scope is malformed", "INVALID_DATA");
  }
  if (observation.protectedIdentityRef && !/^crosswalk:[A-Za-z0-9_.-]{1,160}$/.test(observation.protectedIdentityRef)) {
    throw new ObservabilityAdapterError("telecom observation cannot contain a raw subscriber identifier", "UNSAFE_QUERY");
  }
  return observation;
}

/** Representative non-production records used for contract and adapter tests. */
export const TELECOM_SYNTHETIC_FIXTURES: readonly TelecomObservation[] = [
  {
    schemaVersion: "telecom-observation/v1",
    provider: "pcrf",
    observationId: "fixture-policy-success-001",
    observedAt: "2026-01-15T12:00:00.000Z",
    signalFamily: "policy",
    metric: "policy_authorization_success_ratio",
    value: 99.7,
    unit: "percent",
    scope: { organizationRef: "org:fixture-network", brandRef: "fixture-brand", environment: "test" },
    protectedIdentityRef: "crosswalk:fixture-subject-001",
  },
  {
    schemaVersion: "telecom-observation/v1",
    provider: "mediation_cdr",
    observationId: "fixture-cdr-lag-001",
    observedAt: "2026-01-15T12:05:00.000Z",
    signalFamily: "traffic",
    metric: "mediation_export_lag_seconds",
    value: 45,
    unit: "seconds",
    scope: { organizationRef: "org:fixture-network", environment: "test" },
  },
] as const;

/** Safe blocked descriptors for the existing source registry until preflight. */
export function buildBlockedTelecomSourceDescriptors(): readonly SourceAdapterDescriptor[] {
  return TELECOM_PROVIDERS.map((provider) => ({
    contractVersion: OBSERVABILITY_ADAPTER_CONTRACT_VERSION,
    provider,
    purpose: "telecom operational evidence",
    collectionMethod: "external_collector",
    signalFamilies: ["availability", "service_success"],
    connectionStatus: "blocked",
    statusDetail: "No approved read-only vendor contract and preflight evidence are registered.",
  }));
}