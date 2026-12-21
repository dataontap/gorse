import { createHash, randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Express, Request, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { sessionPool } from "@shared/db";
import { requireOwner } from "./middleware/auth";
import {
  ExternalKafkaCollectorBridge,
  ObservabilityAdapterError,
  type KafkaCheckpoint,
  type KafkaCollectorBridgeStore,
  type KafkaCollectorEnvelope,
} from "./observability-adapters";
import {
  ApprovedExternalCollectorTransport,
  type ApprovedExternalCollectorConfig,
  type AuthenticatedCollectorFetch,
} from "./observability-adapters-transport";
import { loadPersistedCollectorReference } from "./observability-adapters-runner";
import { getObservabilityMetric, OBSERVABILITY_DIMENSIONS } from "@shared/observability";
import {
  isObservabilityEnabled,
  persistNormalizedObservations,
  recordObservabilityCollectionSuccess,
  type ObservabilityPersistenceClient,
} from "./observability";
import type { NormalizedObservation } from "@shared/observability";

interface KafkaSqlClient extends ObservabilityPersistenceClient {
  release(): void;
}
interface KafkaSqlPool extends ObservabilityPersistenceClient {
  connect(): Promise<KafkaSqlClient>;
}

export interface AtomicKafkaCollectorBridgeStore extends KafkaCollectorBridgeStore {
  acceptAndProject(
    bridge: ExternalKafkaCollectorBridge,
    envelope: KafkaCollectorEnvelope,
    context: Parameters<ExternalKafkaCollectorBridge["accept"]>[1],
    project: (accepted: Awaited<ReturnType<ExternalKafkaCollectorBridge["accept"]>>, client: KafkaSqlClient) => Promise<void>,
  ): Promise<Awaited<ReturnType<ExternalKafkaCollectorBridge["accept"]>>>;
}

export class SqlKafkaCollectorBridgeStore implements AtomicKafkaCollectorBridgeStore {
  private readonly transactionClient = new AsyncLocalStorage<KafkaSqlClient>();

  constructor(private readonly pool: KafkaSqlPool = sessionPool as unknown as KafkaSqlPool) {}

  private queryClient(): ObservabilityPersistenceClient {
    return this.transactionClient.getStore() ?? this.pool;
  }

  async getCheckpoint(sourceId: string, topic: string, partition: number): Promise<KafkaCheckpoint | undefined> {
    const result = await this.queryClient().query(
      'SELECT topic, partition, event_offset::text AS "offset" FROM observability_collector_checkpoints WHERE source_id = $1 AND topic = $2 AND partition = $3',
      [sourceId, topic, partition],
    );
    return result.rows[0] as KafkaCheckpoint | undefined;
  }

  async hasNonce(sourceId: string, nonce: string): Promise<boolean> {
    const result = await this.queryClient().query(
      "SELECT 1 FROM observability_collector_nonces WHERE source_id = $1 AND nonce = $2 AND expires_at > NOW()",
      [sourceId, nonce],
    );
    return !!result.rows[0];
  }

  async commitAcceptance(input: Parameters<KafkaCollectorBridgeStore["commitAcceptance"]>[0]): Promise<void> {
    const activeClient = this.transactionClient.getStore();
    if (activeClient) {
      await this.commitAcceptanceOnClient(activeClient, input);
      return;
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.commitAcceptanceOnClient(client, input);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  private async commitAcceptanceOnClient(
    client: ObservabilityPersistenceClient,
    input: Parameters<KafkaCollectorBridgeStore["commitAcceptance"]>[0],
  ): Promise<void> {
    await client.query("DELETE FROM observability_collector_nonces WHERE expires_at <= NOW()");
    const nonce = await client.query(
        `INSERT INTO observability_collector_nonces(source_id, nonce, expires_at)
         VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING nonce`,
        [input.sourceId, input.nonce, input.nonceExpiresAt],
    );
    if (!nonce.rows[0]) throw new ObservabilityAdapterError("collector envelope nonce was already accepted", "REPLAY_REJECTED");
    const checkpoint = await client.query(
        `INSERT INTO observability_collector_checkpoints(source_id, topic, partition, event_offset)
         VALUES ($1,$2,$3,$4::numeric)
         ON CONFLICT(source_id, topic, partition) DO UPDATE SET event_offset = EXCLUDED.event_offset, updated_at = NOW()
         WHERE observability_collector_checkpoints.event_offset < EXCLUDED.event_offset
         RETURNING event_offset`,
        [input.sourceId, input.checkpoint.topic, input.checkpoint.partition, input.checkpoint.offset],
    );
    if (!checkpoint.rows[0]) throw new ObservabilityAdapterError("collector checkpoint is replayed or behind the saved checkpoint", "REPLAY_REJECTED");
    for (const event of input.events) {
      await client.query(
          `INSERT INTO observability_collector_events
            (source_id, topic, partition, event_offset, event_id, occurred_at, signal_family, payload)
           VALUES ($1,$2,$3,$4::numeric,$5,$6,$7,$8::jsonb)
           ON CONFLICT(source_id, event_id) DO NOTHING`,
          [input.sourceId, input.checkpoint.topic, input.checkpoint.partition, input.checkpoint.offset,
            event.eventId, event.occurredAt, event.signalFamily, JSON.stringify(event.payload)],
      );
    }
  }

  async acceptAndProject(
    bridge: ExternalKafkaCollectorBridge,
    envelope: KafkaCollectorEnvelope,
    context: Parameters<ExternalKafkaCollectorBridge["accept"]>[1],
    project: (accepted: Awaited<ReturnType<ExternalKafkaCollectorBridge["accept"]>>, client: KafkaSqlClient) => Promise<void>,
  ): Promise<Awaited<ReturnType<ExternalKafkaCollectorBridge["accept"]>>> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const accepted = await this.transactionClient.run(client, async () => {
        const result = await bridge.accept(envelope, context);
        await project(result, client);
        return result;
      });
      await client.query("COMMIT");
      return accepted;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
}

export interface ApprovedKafkaCollectorSource {
  readonly approvedContractId: string;
  readonly sourceEnabled: boolean;
  /**
   * A source-bound verifier closure. It never exposes the encrypted credential
   * or its plaintext to the route/bridge layer.
   */
  verifyInboundRequest(input: KafkaCollectorInboundRequest): boolean;
}

export interface KafkaCollectorInboundRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly timestamp: string;
  readonly nonce: string;
  readonly signature: string;
}

/** Resolves an approved Kafka bridge contract without exposing credentials. */
export interface KafkaCollectorConnectionManager {
  resolveApprovedKafkaCollector(sourceId: string): Promise<ApprovedKafkaCollectorSource | null>;
}

async function projectApprovedKafkaEvents(
  sourceId: string,
  contractId: string,
  events: readonly KafkaCollectorEnvelope["events"][number][],
  client: ObservabilityPersistenceClient,
): Promise<void> {
  if (!events.length) return;
  const scopeResult = await client.query(
    "SELECT organization_id, brand_id, environment_scope FROM data_sources WHERE id = $1 AND is_enabled = true AND contract_status = 'approved' LIMIT 1",
    [sourceId],
  );
  const scope = scopeResult.rows[0];
  if (!scope) throw new ObservabilityAdapterError("approved Kafka source scope is unavailable", "CONTRACT_BLOCKED");
  const observations: NormalizedObservation[] = events.map((event) => {
    const category = typeof event.payload.category === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(event.payload.category)
      ? event.payload.category : undefined;
    return {
      sourceId, sourceVersion: contractId, externalEventId: event.eventId,
      metricId: "operational.event_count", value: 1, unit: "count", observedAt: new Date(event.occurredAt),
      scope: {
        ...(scope.organization_id ? { organizationId: scope.organization_id } : {}),
        ...(scope.brand_id ? { brandId: scope.brand_id } : {}),
        ...(scope.environment_scope ? { environment: scope.environment_scope } : {}),
      },
      dimensions: category ? { networkElement: category } : {},
      attributionConfidence: "unknown", classification: "measured", completeness: 1,
      provenance: `approved-kafka-collector:${contractId}`,
    };
  });
  await persistNormalizedObservations(observations, { client });
  await recordObservabilityCollectionSuccess(sourceId, { freshnessSeconds: 0, completeness: 1, lagSeconds: null }, client);
}

function kafkaError(res: Response, error: unknown): void {
  const status = error instanceof KafkaCollectorAuthenticationError ? 401
    : error instanceof ObservabilityAdapterError && error.code === "REPLAY_REJECTED" ? 409
    : error instanceof ObservabilityAdapterError && (error.code === "INVALID_DATA" || error.code === "UNSAFE_QUERY" || error.code === "BUDGET_EXCEEDED") ? 400
      : error instanceof ObservabilityAdapterError ? 409 : 500;
  const code = error instanceof ObservabilityAdapterError ? error.code : "COLLECTOR_FAILED";
  res.status(status).json({ error: `Kafka collector ${code.toLowerCase().replace(/_/g, " ")}` });
}

class KafkaCollectorAuthenticationError extends Error {}

const KAFKA_REQUEST_TIMESTAMP_WINDOW_MS = 5 * 60 * 1_000;

function kafkaInboundAuth(req: Request, sourceId: string): KafkaCollectorInboundRequest {
  const path = `/api/data-sources/${sourceId}/observability/kafka-collector`;
  const authorization = req.get("authorization");
  const timestamp = req.get("x-timestamp");
  const nonce = req.get("x-nonce");
  const signature = authorization?.match(/^HMAC-SHA256\s+([a-f0-9]{64})$/i)?.[1];
  // Kafka bridge timestamps are deliberately unambiguous Unix milliseconds.
  // Unlike the generic legacy source HMAC middleware, stale timestamps fail
  // closed before the envelope is accepted.
  if (!signature || !timestamp || !/^[0-9]{13}$/.test(timestamp) ||
      !nonce || !/^[A-Za-z0-9-]{16,128}$/.test(nonce) ||
      req.path !== path || req.originalUrl !== path) {
    throw new KafkaCollectorAuthenticationError("Kafka collector authentication failed");
  }
  const requestTime = Number(timestamp);
  if (!Number.isSafeInteger(requestTime) || Math.abs(Date.now() - requestTime) > KAFKA_REQUEST_TIMESTAMP_WINDOW_MS) {
    throw new KafkaCollectorAuthenticationError("Kafka collector authentication failed");
  }
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) || req.body.nonce !== nonce) {
    throw new KafkaCollectorAuthenticationError("Kafka collector authentication failed");
  }
  let body: string;
  try {
    body = JSON.stringify(req.body);
  } catch {
    throw new KafkaCollectorAuthenticationError("Kafka collector authentication failed");
  }
  if (typeof body !== "string") throw new KafkaCollectorAuthenticationError("Kafka collector authentication failed");
  return { method: req.method, path, body, timestamp, nonce, signature: signature.toLowerCase() };
}

/**
 * Registers the Kafka-only collector callback. This deliberately does not use
 * the generic source HMAC middleware: that middleware's process-wide key could
 * authorize a callback for a different source. Authentication is instead
 * performed against the current source's encrypted approved Kafka connection.
 */
export function registerKafkaCollectorRoute(
  app: Express,
  connectionManager: KafkaCollectorConnectionManager,
  store: AtomicKafkaCollectorBridgeStore = new SqlKafkaCollectorBridgeStore(),
): void {
  const bridge = new ExternalKafkaCollectorBridge(store);
  app.post("/api/data-sources/:id/observability/kafka-collector", async (req: Request, res: Response) => {
    try {
      const sourceId = z.string().uuid().parse(req.params.id);
      const approved = await connectionManager.resolveApprovedKafkaCollector(sourceId);
      if (!approved || !approved.sourceEnabled) throw new KafkaCollectorAuthenticationError("Kafka collector authentication failed");
      const signedRequest = kafkaInboundAuth(req, sourceId);
      if (!approved.verifyInboundRequest(signedRequest)) {
        throw new KafkaCollectorAuthenticationError("Kafka collector authentication failed");
      }
      const accepted = await store.acceptAndProject(
        bridge,
        req.body as KafkaCollectorEnvelope,
        {
          authenticatedSourceId: sourceId,
          approvedContractId: approved.approvedContractId,
          sourceEnabled: approved.sourceEnabled,
        },
        async (result, client) => {
          // Only a fixed count metric and a bounded category dimension are
          // projected. Structured payloads remain durable bridge evidence and
          // are never promoted to arbitrary dashboard measurements.
          await projectApprovedKafkaEvents(sourceId, approved.approvedContractId, result.acceptedEvents, client);
        },
      );
      // No event payload, log body, or identifier is returned to the caller.
      res.status(202).json({
        accepted: accepted.acceptedEvents.length,
        duplicates: accepted.duplicateEventIds.length,
        outOfOrder: accepted.outOfOrderEventIds.length,
        checkpoint: accepted.checkpoint,
      });
    } catch (error) {
      kafkaError(res, error);
    }
  });
}

export interface ApprovedAnalyticalPlan {
  readonly kind: "athena_query" | "s3_manifest";
  readonly queryString?: string;
  readonly workGroup?: string;
  readonly prefix?: string;
}

export interface ApprovedAggregateResult {
  readonly resultId: string;
  readonly metricId: string;
  readonly value: number;
  readonly unit: string;
  readonly observedAt: string;
  readonly denominator?: number | null;
  readonly dimensions?: Record<string, string>;
  readonly completeness?: number;
  readonly provenance: string;
}

export interface AnalyticalCollectorConnectionManager {
  resolveApprovedAnalyticalCollector(input: {
    readonly sourceId: string;
    readonly connectionRef: string;
  }): Promise<{
    readonly config: ApprovedExternalCollectorConfig;
    readonly authenticatedFetch: AuthenticatedCollectorFetch;
    readonly plan: ApprovedAnalyticalPlan;
    /** Immutable revision of the exact approved connection configuration. */
    readonly configRevision: string;
    materializeApprovedAggregatePage(input: {
      readonly kind: "athena_query" | "s3_manifest";
      readonly page: unknown;
      readonly pageNumber: number;
    }): Promise<readonly ApprovedAggregateResult[]>;
  } | null>;
}

function planFingerprint(plan: ApprovedAnalyticalPlan): string {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex");
}

function validateAggregate(result: ApprovedAggregateResult): ApprovedAggregateResult {
  if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(result.resultId) || !getObservabilityMetric(result.metricId) ||
      !Number.isFinite(result.value) || !result.unit || result.unit.length > 40 ||
      Number.isNaN(Date.parse(result.observedAt)) || !result.provenance || result.provenance.length > 300 ||
      (result.denominator != null && (!Number.isInteger(result.denominator) || result.denominator < 0)) ||
      (result.completeness != null && (!Number.isFinite(result.completeness) || result.completeness < 0 || result.completeness > 1)) ||
      Object.entries(result.dimensions ?? {}).some(([key, value]) => !OBSERVABILITY_DIMENSIONS.includes(key as any) || typeof value !== "string" || !value || value.length > 120 || key === "deviceOs")) {
    throw new ObservabilityAdapterError("approved analytical aggregate mapper returned invalid data", "INVALID_DATA");
  }
  return result;
}

async function approvedAnalyticalConnection(sourceId: string, manager: AnalyticalCollectorConnectionManager) {
  const reference = await loadPersistedCollectorReference(sourceId);
  const resolved = await manager.resolveApprovedAnalyticalCollector({ sourceId, connectionRef: reference.connectionRef });
  if (!resolved || resolved.config.sourceId !== sourceId) {
    throw new ObservabilityAdapterError("approved analytical collector is unavailable", "CONTRACT_BLOCKED");
  }
  return { reference, resolved };
}

function jobError(res: Response, error: unknown): void {
  const status = error instanceof ObservabilityAdapterError ? (error.code === "REMOTE_FAILURE" ? 502 : 409) : 500;
  res.status(status).json({ error: error instanceof ObservabilityAdapterError ? `Analytical job ${error.code.toLowerCase().replace(/_/g, " ")}` : "Analytical job failed" });
}

/**
 * Owner-only, source-bound asynchronous analytical routes. The route accepts
 * no SQL, S3 prefix, endpoint, credential, or raw result mode from the UI.
 */
export function createObservabilityAnalyticalJobsRouter(manager: AnalyticalCollectorConnectionManager): Router {
  const router = Router();
  router.use(requireOwner);

  router.post("/sources/:sourceId/jobs", async (req, res) => {
    try {
      const sourceId = z.string().uuid().parse(req.params.sourceId);
      const requested = z.object({ kind: z.enum(["athena_query", "s3_manifest"]) }).strict().parse(req.body);
      const { reference, resolved } = await approvedAnalyticalConnection(sourceId, manager);
      if (resolved.plan.kind !== requested.kind) throw new ObservabilityAdapterError("analytical operation is not approved for this source", "CONTRACT_BLOCKED");
      const jobId = randomUUID();
      await sessionPool.query(
        `INSERT INTO observability_collection_jobs
          (id, source_id, job_kind, status, connection_ref, config_revision, approved_contract_id, plan_fingerprint, idempotency_token, requested_by_user_id)
         VALUES($1,$2,$3,'submission_pending',$4,$5,$6,$7,$8,$9)`,
        [jobId, sourceId, requested.kind, reference.connectionRef, resolved.configRevision,
          resolved.config.approvedContractId, planFingerprint(resolved.plan), `job:${jobId}`, (req.user as { id: string }).id],
      );
      return res.status(202).json({ jobId, sourceId, kind: requested.kind, status: "submission_pending" });
    } catch (error) { jobError(res, error); }
  });

  router.get("/sources/:sourceId/jobs/:jobId", async (req, res) => {
    try {
      const sourceId = z.string().uuid().parse(req.params.sourceId);
      const jobId = z.string().uuid().parse(req.params.jobId);
      const found = await sessionPool.query(
        "SELECT id, job_kind, external_job_id, status, safe_reason, created_at, updated_at FROM observability_collection_jobs WHERE id = $1 AND source_id = $2 LIMIT 1",
        [jobId, sourceId],
      );
      if (!found.rows[0]) return res.status(404).json({ error: "Analytical job not found" });
      const job = found.rows[0];
      res.set("Cache-Control", "private, no-store");
      res.json({ jobId, sourceId, kind: job.job_kind, status: job.status, createdAt: job.created_at, updatedAt: job.updated_at, rawResultsWithheld: true });
    } catch (error) { jobError(res, error); }
  });
  router.get("/sources/:sourceId/jobs/:jobId/results", async (req, res) => {
    try {
      const sourceId = z.string().uuid().parse(req.params.sourceId);
      const jobId = z.string().uuid().parse(req.params.jobId);
      const cursor = typeof req.query.cursor === "string" && /^[A-Za-z0-9-]{1,128}$/.test(req.query.cursor) ? req.query.cursor : null;
      const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 100));
      const job = await sessionPool.query("SELECT 1 FROM observability_collection_jobs WHERE id=$1 AND source_id=$2 AND status='succeeded'", [jobId, sourceId]);
      if (!job.rows[0]) return res.status(404).json({ error: "Completed analytical job not found" });
      const result = await sessionPool.query(
        `SELECT id, payload FROM observability_collection_job_results
          WHERE job_id=$1 AND ($2::varchar IS NULL OR id > $2) ORDER BY id ASC LIMIT $3`,
        [jobId, cursor, limit + 1],
      );
      const rows = result.rows.slice(0, limit).map((row: any) => validateAggregate(row.payload));
      res.set("Cache-Control", "private, no-store");
      res.json({ jobId, results: rows, nextCursor: result.rows.length > limit ? result.rows[limit - 1].id : null });
    } catch (error) { jobError(res, error); }
  });
  return router;
}

type DurableJob = {
  id: string; source_id: string; job_kind: "athena_query" | "s3_manifest"; external_job_id: string | null;
  status: string; connection_ref: string; config_revision: string; approved_contract_id: string;
  plan_fingerprint: string; idempotency_token: string; page_checkpoint: { page?: number; nextToken?: string } | null;
};

/**
 * Bounded restart-safe worker. Backend startup owns scheduling this method;
 * UI reads never trigger provider polling or pagination.
 */
export class ObservabilityAnalyticalJobWorker {
  constructor(private readonly manager: AnalyticalCollectorConnectionManager) {}

  async runOnce(limit = 10): Promise<number> {
    if (!isObservabilityEnabled()) return 0;
    const jobs = await sessionPool.query<DurableJob>(
      `SELECT id, source_id, job_kind, external_job_id, status, connection_ref, config_revision,
              approved_contract_id, plan_fingerprint, idempotency_token, page_checkpoint
         FROM observability_collection_jobs
        WHERE status IN ('submission_pending','unknown_submission','submitted','running')
        ORDER BY created_at ASC LIMIT $1`,
      [Math.max(1, Math.min(limit, 50))],
    );
    for (const job of jobs.rows) {
      const client = await sessionPool.connect();
      let locked = false;
      try {
        const claim = await client.query(
          "SELECT pg_try_advisory_lock(hashtext($1)) AS claimed", [`observability-job:${job.id}`],
        );
        locked = claim.rows[0]?.claimed === true;
        if (!locked) continue;
        const current = await client.query<DurableJob>(
          `SELECT * FROM observability_collection_jobs WHERE id=$1
            AND status IN ('submission_pending','unknown_submission','submitted','running')`,
          [job.id],
        );
        if (current.rows[0]) await this.process(current.rows[0]);
      } finally {
        if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [`observability-job:${job.id}`]);
        client.release();
      }
    }
    return jobs.rows.length;
  }

  private async process(job: DurableJob): Promise<void> {
    try {
      const resolved = await this.manager.resolveApprovedAnalyticalCollector({ sourceId: job.source_id, connectionRef: job.connection_ref });
      if (!resolved || resolved.configRevision !== job.config_revision ||
          resolved.config.approvedContractId !== job.approved_contract_id ||
          planFingerprint(resolved.plan) !== job.plan_fingerprint || resolved.plan.kind !== job.job_kind) {
        throw new ObservabilityAdapterError("analytical job connection or plan pin no longer matches", "CONTRACT_BLOCKED");
      }
      const transport = new ApprovedExternalCollectorTransport(resolved.config, resolved.authenticatedFetch);
      if (job.job_kind === "athena_query" && !job.external_job_id) {
        if (!resolved.plan.queryString || !resolved.plan.workGroup) throw new ObservabilityAdapterError("approved Athena plan is incomplete", "CONTRACT_BLOCKED");
        // The external collector must treat this token idempotently. If a
        // network outcome is unknown, retain unknown_submission for recovery.
        const submitted = await transport.athenaClient().startQueryExecution({
          queryString: resolved.plan.queryString, workGroup: resolved.plan.workGroup, clientRequestToken: job.idempotency_token,
        } as any);
        await sessionPool.query("UPDATE observability_collection_jobs SET external_job_id=$2,status='submitted',attempt_count=attempt_count+1,updated_at=NOW() WHERE id=$1", [job.id, submitted.queryExecutionId]);
        return;
      }
      if (job.job_kind === "athena_query") {
        const state = await transport.athenaClient().getQueryExecution(job.external_job_id!);
        if (state.state !== "SUCCEEDED") {
          const status = state.state === "FAILED" ? "failed" : state.state === "CANCELLED" ? "cancelled" : "running";
          await sessionPool.query("UPDATE observability_collection_jobs SET status=$2,attempt_count=attempt_count+1,updated_at=NOW() WHERE id=$1", [job.id, status]);
          return;
        }
        const checkpoint = job.page_checkpoint ?? {};
        const page = await transport.athenaClient().getQueryResults({ queryExecutionId: job.external_job_id!, nextToken: checkpoint.nextToken, maxResults: 500 });
        await this.materialize(job, await resolved.materializeApprovedAggregatePage({ kind: "athena_query", page, pageNumber: checkpoint.page ?? 0 }));
        await this.advance(job, page.nextToken);
        return;
      }
      if (!resolved.plan.prefix) throw new ObservabilityAdapterError("approved S3 manifest plan is incomplete", "CONTRACT_BLOCKED");
      const checkpoint = job.page_checkpoint ?? {};
      const page = await transport.s3SnapshotManifestClient().listSnapshots({ prefix: resolved.plan.prefix, continuationToken: checkpoint.nextToken, maxKeys: 100 });
      await this.materialize(job, await resolved.materializeApprovedAggregatePage({ kind: "s3_manifest", page, pageNumber: checkpoint.page ?? 0 }));
      await this.advance(job, page.nextToken);
    } catch (error) {
      const retryable = error instanceof ObservabilityAdapterError && error.retryable;
      const status = retryable ? "unknown_submission" : "failed";
      const reason = retryable ? "Approved collector operation outcome is unknown" : "Approved analytical operation was rejected";
      await sessionPool.query(
        "UPDATE observability_collection_jobs SET status=$2,attempt_count=attempt_count+1,safe_reason=$3,updated_at=NOW() WHERE id=$1 AND status NOT IN ('succeeded','failed','cancelled')",
        [job.id, status, reason],
      );
    }
  }

  private async materialize(job: DurableJob, values: readonly ApprovedAggregateResult[]): Promise<void> {
    for (const value of values.map(validateAggregate)) {
      await sessionPool.query(
        `INSERT INTO observability_collection_job_results(job_id,source_id,result_id,payload)
         VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(job_id,result_id) DO NOTHING`,
        [job.id, job.source_id, value.resultId, JSON.stringify(value)],
      );
    }
  }

  private async advance(job: DurableJob, nextToken?: string): Promise<void> {
    const page = (job.page_checkpoint?.page ?? 0) + 1;
    if (page >= 25 && nextToken) throw new ObservabilityAdapterError("analytical job page budget exceeded", "BUDGET_EXCEEDED");
    await sessionPool.query(
      "UPDATE observability_collection_jobs SET status=$2,page_checkpoint=$3::jsonb,attempt_count=attempt_count+1,updated_at=NOW() WHERE id=$1",
      [job.id, nextToken ? "running" : "succeeded", JSON.stringify({ page, ...(nextToken ? { nextToken } : {}) })],
    );
  }
}

let analyticalTimer: ReturnType<typeof setInterval> | undefined;
export function startObservabilityAnalyticalWorker(manager: AnalyticalCollectorConnectionManager): void {
  if (analyticalTimer) return;
  const worker = new ObservabilityAnalyticalJobWorker(manager);
  let running = false;
  const tick = async () => {
    if (running || !isObservabilityEnabled()) return;
    running = true;
    try { await worker.runOnce(5); }
    catch { console.error("[observability] analytical worker cycle unavailable"); }
    finally { running = false; }
  };
  analyticalTimer = setInterval(() => { void tick(); }, 30_000);
  analyticalTimer.unref();
  void tick();
}