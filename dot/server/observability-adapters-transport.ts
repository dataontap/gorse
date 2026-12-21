/**
 * Approved external collector transport.
 *
 * This is the application-to-collector bridge, not an AWS SDK or a claim that
 * this deployment can reach AWS. Secure connection management injects the
 * authenticated fetch implementation after an approved collector preflight.
 * Every operation uses a contract-approved fixed path; callers cannot choose
 * an arbitrary URL or request path.
 */
import {
  type AthenaReadClient,
  type AthenaQueryExecution,
  type AthenaResultPage,
  type CloudWatchLogPage,
  type CloudWatchLogsReadClient,
  type CloudWatchMetricDataPage,
  type CloudWatchMetricDataRequest,
  type CloudWatchReadClient,
  type FetchLike,
  type ReadAdapterOptions,
  ObservabilityAdapterError,
  PrometheusReadAdapter,
  LokiReadAdapter,
  CloudWatchReadAdapter,
  CloudWatchLogsReadAdapter,
  S3AnalyticalSnapshotAdapter,
  AthenaReadAdapter,
  type S3AnalyticalSnapshotPage,
  type S3AnalyticalSnapshotReadClient,
  sanitizeAdapterError,
} from "./observability-adapters";

export const EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION = "observability-external-collector/v1" as const;
export const EXTERNAL_COLLECTOR_MAX_RESPONSE_BYTES = 1_048_576;
export const EXTERNAL_COLLECTOR_RESPONSE_TIMEOUT_MS = 15_000;

/**
 * Last-line defense for adapters supplied a custom authenticated fetch. Never
 * hand native/unbounded response streams to JSON parsing.
 */
export async function readBoundedCollectorJson<T>(
  response: Response,
  testBounds: { readonly timeoutMs?: number; readonly maxBytes?: number } = {},
): Promise<T> {
  // Optional bounds are accepted only for stricter deterministic tests; callers
  // cannot relax the production transport limits.
  const timeoutMs = Number.isInteger(testBounds.timeoutMs) && testBounds.timeoutMs! >= 1
    ? Math.min(testBounds.timeoutMs!, EXTERNAL_COLLECTOR_RESPONSE_TIMEOUT_MS)
    : EXTERNAL_COLLECTOR_RESPONSE_TIMEOUT_MS;
  const maxBytes = Number.isInteger(testBounds.maxBytes) && testBounds.maxBytes! >= 1
    ? Math.min(testBounds.maxBytes!, EXTERNAL_COLLECTOR_MAX_RESPONSE_BYTES)
    : EXTERNAL_COLLECTOR_MAX_RESPONSE_BYTES;
  if (!response.body) throw new ObservabilityAdapterError("external collector returned an empty response", "INVALID_DATA");
  const reader = response.body.getReader();
  const deadline = Date.now() + timeoutMs;
  const chunks: Uint8Array[] = [];
  let total = 0;
  const readWithDeadline = async () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new ObservabilityAdapterError("external collector response timed out", "REMOTE_FAILURE", true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        reader.read(),
        new Promise<ReadableStreamReadResult<Uint8Array>>((_, reject) => {
          timer = setTimeout(
            () => reject(new ObservabilityAdapterError("external collector response timed out", "REMOTE_FAILURE", true)),
            remaining,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  try {
    while (true) {
      const part = await readWithDeadline();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ObservabilityAdapterError("external collector response exceeds byte limit", "INVALID_DATA");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8")) as T;
  } catch {
    throw new ObservabilityAdapterError("external collector returned invalid JSON", "INVALID_DATA");
  }
}

export type ExternalCollectorOperation =
  | "prometheusRange"
  | "lokiRange"
  | "cloudWatchMetrics"
  | "cloudWatchLogs"
  | "s3SnapshotManifest"
  | "athenaStart"
  | "athenaStatus"
  | "athenaResults";

export type ApprovedCollectorOperationPaths = Readonly<Partial<Record<ExternalCollectorOperation, string>>>;

/**
 * Authentication belongs in the secure connection manager. It may attach an
 * mTLS client certificate or an authorization header, but it must not expose
 * credential values to this module, logs, or callers.
 */
export type AuthenticatedCollectorFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface ApprovedExternalCollectorConfig {
  readonly contractVersion: typeof EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION;
  readonly sourceId: string;
  readonly approvedContractId: string;
  /** Mirrors the existing registry's verified contract state. */
  readonly contractStatus: "approved";
  /** Mirrors the existing registry's successfully preflighted state. */
  readonly connectionStatus: "connected";
  /** Base URL of the authorized collector, never an AWS service endpoint. */
  readonly collectorBaseUrl: string;
  /** Paths copied from an approved collector contract; no operation is implied. */
  readonly operationPaths: ApprovedCollectorOperationPaths;
}

export function validateApprovedExternalCollectorConfig(
  config: ApprovedExternalCollectorConfig,
): ApprovedExternalCollectorConfig {
  if (config.contractVersion !== EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION) {
    throw new ObservabilityAdapterError("unsupported external collector transport contract", "INVALID_DATA");
  }
  if (config.contractStatus !== "approved" || config.connectionStatus !== "connected" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(config.sourceId) || !/^collector-contract-[A-Za-z0-9_.:-]{1,128}$/.test(config.approvedContractId)) {
    throw new ObservabilityAdapterError("external collector is not approved for this source", "CONTRACT_BLOCKED");
  }
  let base: URL;
  try {
    base = new URL(config.collectorBaseUrl);
  } catch {
    throw new ObservabilityAdapterError("external collector URL is malformed", "INVALID_DATA");
  }
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
    throw new ObservabilityAdapterError("external collector URL must be credential-free HTTPS", "INVALID_DATA");
  }
  if (!config.operationPaths || Object.keys(config.operationPaths).length === 0) {
    throw new ObservabilityAdapterError("external collector has no approved operations", "CONTRACT_BLOCKED");
  }
  for (const [operation, path] of Object.entries(config.operationPaths)) {
    if (!isExternalCollectorOperation(operation) || typeof path !== "string" || !/^\/[A-Za-z0-9_./-]{1,512}$/.test(path) || path.includes("..") || path.includes("//")) {
      throw new ObservabilityAdapterError("external collector operation path is malformed", "INVALID_DATA");
    }
  }
  return config;
}

function isExternalCollectorOperation(value: string): value is ExternalCollectorOperation {
  return [
    "prometheusRange",
    "lokiRange",
    "cloudWatchMetrics",
    "cloudWatchLogs",
    "s3SnapshotManifest",
    "athenaStart",
    "athenaStatus",
    "athenaResults",
  ].includes(value);
}

/**
 * Concrete authenticated HTTP transport for an approved external collector.
 * It uses POST JSON envelopes so the application does not send AWS/vendor
 * credentials, direct service URLs, or arbitrary query paths.
 */
export class ApprovedExternalCollectorTransport {
  private readonly config: ApprovedExternalCollectorConfig;
  private readonly baseUrl: URL;

  constructor(
    config: ApprovedExternalCollectorConfig,
    private readonly authenticatedFetch: AuthenticatedCollectorFetch,
  ) {
    this.config = validateApprovedExternalCollectorConfig(config);
    this.baseUrl = new URL(this.config.collectorBaseUrl);
  }

  /** Used only as the standard adapter's internal URL construction base. */
  get collectorBaseUrl(): string {
    return this.config.collectorBaseUrl;
  }

  async request<T>(operation: ExternalCollectorOperation, payload: unknown): Promise<T> {
    const path = this.config.operationPaths[operation];
    if (!path) {
      throw new ObservabilityAdapterError(`collector operation ${operation} is not approved`, "CONTRACT_BLOCKED");
    }
    const url = new URL(path, this.baseUrl);
    if (url.origin !== this.baseUrl.origin) {
      throw new ObservabilityAdapterError("collector operation resolved outside approved origin", "INVALID_DATA");
    }
    let response: Response;
    try {
      response = await this.authenticatedFetch(url.toString(), {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Observability-Source-Id": this.config.sourceId,
          "X-Observability-Contract-Id": this.config.approvedContractId,
        },
        body: JSON.stringify({ contractVersion: EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION, operation, payload }),
      });
    } catch (error) {
      throw new ObservabilityAdapterError(sanitizeAdapterError(error), "REMOTE_FAILURE", true);
    }
    if (!response.ok) {
      throw new ObservabilityAdapterError(
        `external collector returned HTTP ${response.status}`,
        "REMOTE_FAILURE",
        response.status === 429 || response.status >= 500,
      );
    }
    try {
      return await readBoundedCollectorJson<T>(response);
    } catch (error) {
      if (error instanceof ObservabilityAdapterError) throw error;
      throw new ObservabilityAdapterError("external collector returned invalid JSON", "INVALID_DATA");
    }
  }

  /**
   * Compatibility fetchers allow the standard Prometheus/Loki adapters to
   * retain their query budget, retries, and redaction logic while using the
   * approved collector transport rather than calling an arbitrary URL.
   */
  prometheusFetch(): FetchLike {
    return async (input) => {
      const url = new URL(input);
      if (url.pathname !== "/api/v1/query_range") {
        throw new ObservabilityAdapterError("unapproved Prometheus operation", "CONTRACT_BLOCKED");
      }
      const payload = await this.request<unknown>("prometheusRange", {
        query: url.searchParams.get("query"),
        start: url.searchParams.get("start"),
        end: url.searchParams.get("end"),
        step: url.searchParams.get("step"),
      });
      return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
    };
  }

  lokiFetch(): FetchLike {
    return async (input) => {
      const url = new URL(input);
      if (url.pathname !== "/loki/api/v1/query_range") {
        throw new ObservabilityAdapterError("unapproved Loki operation", "CONTRACT_BLOCKED");
      }
      const payload = await this.request<unknown>("lokiRange", {
        query: url.searchParams.get("query"),
        start: url.searchParams.get("start"),
        end: url.searchParams.get("end"),
        limit: url.searchParams.get("limit"),
      });
      return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
    };
  }

  cloudWatchMetricsClient(): CloudWatchReadClient {
    return {
      getMetricData: async (request) => {
        const page = await this.request<CloudWatchMetricDataPage>("cloudWatchMetrics", request);
        // JSON transport cannot retain Date instances. Convert only the typed
        // timestamp fields here; CloudWatchReadAdapter still validates every
        // resulting Date/value pair before emitting a measurement.
        return {
          ...page,
          metricDataResults: page.metricDataResults.map((result) => ({
            ...result,
            timestamps: result.timestamps.map((timestamp) => new Date(timestamp.valueOf())),
          })),
        };
      },
    };
  }

  cloudWatchLogsClient(): CloudWatchLogsReadClient {
    return { filterLogEvents: (request) => this.request<CloudWatchLogPage>("cloudWatchLogs", request) };
  }

  s3SnapshotManifestClient(): S3AnalyticalSnapshotReadClient {
    return { listSnapshots: (request) => this.request<S3AnalyticalSnapshotPage>("s3SnapshotManifest", request) };
  }

  athenaClient(): AthenaReadClient {
    return {
      startQueryExecution: async (input) => this.request<{ readonly queryExecutionId: string }>("athenaStart", input),
      getQueryExecution: async (queryExecutionId) => this.request<AthenaQueryExecution>("athenaStatus", { queryExecutionId }),
      getQueryResults: async (input) => this.request<AthenaResultPage>("athenaResults", input),
    };
  }
}

/** Constructs standard bounded adapters over the approved collector transport. */
export function createApprovedCollectorAdapterSet(
  transport: ApprovedExternalCollectorTransport,
  options: ReadAdapterOptions = {},
) {
  return {
    prometheus: new PrometheusReadAdapter(transport.collectorBaseUrl, transport.prometheusFetch(), options),
    loki: new LokiReadAdapter(transport.collectorBaseUrl, transport.lokiFetch(), options),
    cloudWatchMetrics: new CloudWatchReadAdapter(transport.cloudWatchMetricsClient(), options),
    cloudWatchLogs: new CloudWatchLogsReadAdapter(transport.cloudWatchLogsClient(), options),
    s3Snapshots: new S3AnalyticalSnapshotAdapter(transport.s3SnapshotManifestClient(), options),
    athena: new AthenaReadAdapter(transport.athenaClient(), options),
  };
}

/** Explicit payload shape for registry persistence/preflight hand-off. */
export interface ApprovedCollectorConnectionRecord {
  readonly transportContractVersion: typeof EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION;
  readonly sourceId: string;
  readonly approvedContractId: string;
  readonly contractStatus: "approved" | "blocked";
  readonly connectionStatus: "connected" | "error" | "blocked" | "disconnected";
  readonly collectorBaseUrl?: string;
  readonly operationPaths?: ApprovedCollectorOperationPaths;
  readonly lastPreflightAt?: string;
  readonly sanitizedError?: string;
}