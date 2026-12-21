/**
 * Secure, persisted connection management for external observability
 * collectors.  This module is deliberately the only place that decrypts a
 * collector bearer credential.  Browser routes receive a credential only when
 * saving it and never serialize, log, or otherwise return it.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { Router, type Request, type Response as ExpressResponse } from "express";
import { z } from "zod";
import { sessionPool } from "@shared/db";
import { getObservabilityMetric } from "@shared/observability";
import {
  EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION,
  type ApprovedCollectorOperationPaths,
  type AuthenticatedCollectorFetch,
  type ExternalCollectorOperation,
} from "./observability-adapters-transport";
import {
  type ApprovedCollectorReadPlan,
  type ResolvedApprovedCollectorConnection,
  type SecureCollectorConnectionManager,
} from "./observability-adapters-runner";
import type {
  AnalyticalCollectorConnectionManager,
  ApprovedAggregateResult,
  ApprovedAnalyticalPlan,
  KafkaCollectorInboundRequest,
  KafkaCollectorConnectionManager,
} from "./observability-adapters-jobs";
import { decryptSecret, encryptSecret } from "./secret-crypto";
import { requireOwner } from "./middleware/auth";

const CONNECTION_REF = /^secure-collector:[A-Za-z0-9_.:-]{1,160}$/;
const SOURCE_ID = /^[A-Za-z0-9_.:-]{1,160}$/;
const CONTRACT_ID = /^collector-contract-[A-Za-z0-9_.:-]{1,128}$/;
const FIXED_PREFLIGHT_PATH = "/.well-known/observability-collector-preflight/v1";
const MAX_JSON_BYTES = 24_000;
/** Applies to DNS + connect + TLS + response streaming for every collector call. */
export const COLLECTOR_EGRESS_TIMEOUT_MS = 15_000;
/** A collector can only return bounded JSON control-plane/aggregate pages. */
export const COLLECTOR_EGRESS_MAX_RESPONSE_BYTES = 1_048_576;

type ConnectionStatus = "blocked" | "connected" | "error" | "disconnected";
type ContractStatus = "blocked" | "approved";
type ReachabilityMode = "public" | "private_gateway";
export type CollectorKind = "metrics" | "kafka" | "analytical";
type ApprovedPreflightOperation = ExternalCollectorOperation | "kafkaBridge";

export interface PgResult<Row = Record<string, unknown>> {
  readonly rows: readonly Row[];
  readonly rowCount?: number | null;
}

export interface ConnectionPgClient {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<PgResult<Row>>;
  release(): void;
}

export interface ConnectionPgPool {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<PgResult<Row>>;
  connect(): Promise<ConnectionPgClient>;
}

export interface DnsAddress {
  readonly address: string;
  readonly family?: number;
}

export type PublicDnsResolver = (hostname: string) => Promise<readonly DnsAddress[]>;
export type CollectorFetch = (input: string, init: RequestInit) => Promise<globalThis.Response>;

export interface SecureCollectorConnectionOptions {
  readonly pool?: ConnectionPgPool;
  readonly dnsResolver?: PublicDnsResolver;
  /** Injected in tests or deployments with an egress proxy. Never invoked at module load. */
  readonly fetch?: CollectorFetch;
  readonly now?: () => Date;
  /**
   * Resolves opaque analytical plan IDs to server-owned SQL/prefix values.
   * The secure-settings API never accepts SQL or an object prefix.
   */
  readonly analyticalPlanResolver?: {
    resolveApprovedAnalyticalPlan(input: {
      readonly sourceId: string;
      readonly approvedPlanId: string;
      readonly kind: "athena_query" | "s3_manifest";
    }): Promise<ApprovedAnalyticalPlan | null>;
  };
}

export interface SaveCollectorConnectionRequest {
  readonly sourceId: string;
  readonly collectorBaseUrl: string;
  readonly bearerCredential: string;
  readonly approvedContractId: string;
  readonly collectorKind?: CollectorKind;
  readonly operationPaths?: ApprovedCollectorOperationPaths;
  readonly readPlan?: ApprovedCollectorReadPlan;
  /** Opaque reference resolved only by the server-owned analytical plan registry. */
  readonly analyticalPlan?: {
    readonly kind: "athena_query" | "s3_manifest";
    readonly approvedPlanId: string;
    /** Accepted only on this owner settings route, never a collection job route. */
    readonly queryString?: string;
    readonly workGroup?: string;
    readonly prefix?: string;
  };
  readonly reachability: {
    readonly mode: ReachabilityMode;
    /**
     * Required only for a gateway that brokers access to a private collector.
     * It is an opaque evidence reference, never a private host/address.
     */
    readonly gatewayEvidenceId?: string;
    readonly gatewayAttestation?: string;
  };
}

export interface ConnectionActor {
  readonly userId: string;
  readonly role: "owner";
  readonly trusted: true;
}

export interface CollectorConnectionSummary {
  readonly sourceId: string;
  readonly connectionRef: string;
  readonly connectionStatus: ConnectionStatus;
  readonly contractStatus: ContractStatus;
  readonly preflightResult: "not_run" | "passed" | "failed";
  readonly verifiedAt: string | null;
  readonly verifiedByUserId: string | null;
  readonly reachabilityMode: ReachabilityMode;
  readonly hasCredential: true;
  readonly approvedOperations: readonly ExternalCollectorOperation[];
}

interface StoredConnection {
  readonly id: string;
  readonly source_id: string;
  readonly connection_ref: string;
  readonly organization_id: string;
  readonly brand_id: string;
  readonly environment_scope: string;
  readonly collector_base_url: string;
  readonly encrypted_bearer_credential: string;
  readonly approved_contract_id: string;
  readonly collector_kind: CollectorKind;
  readonly operation_paths: unknown;
  readonly read_plan: unknown;
  readonly analytical_plan: unknown;
  readonly reachability_mode: ReachabilityMode;
  readonly gateway_evidence_id: string | null;
  readonly gateway_attestation: string | null;
  readonly config_revision: string;
  readonly connection_status: ConnectionStatus;
  readonly contract_status: ContractStatus;
  readonly preflight_result: "not_run" | "passed" | "failed";
  readonly verified_at: Date | string | null;
  readonly verified_by_user_id: string | null;
}

function httpError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function assertOwner(actor: ConnectionActor): void {
  if (!actor || actor.role !== "owner" || actor.trusted !== true || !SOURCE_ID.test(actor.userId)) {
    throw httpError("Owner access required for secure collector connections", 403);
  }
}

function assertText(value: unknown, label: string, max: number): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\r\n\0]/.test(value)) {
    throw httpError(`${label} is invalid`, 400);
  }
}

function asJsonObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw httpError(`${label} is invalid`, 400);
  }
  return value as Record<string, unknown>;
}

function jsonSize(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return MAX_JSON_BYTES + 1;
  }
}

function plainJson(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || ["string", "number", "boolean"].includes(typeof value)) return true;
  if (Array.isArray(value)) return value.length <= 64 && value.every((entry) => plainJson(entry, depth + 1));
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length <= 64 && entries.every(([key, entry]) =>
    /^[A-Za-z0-9_.:-]{1,128}$/.test(key) && plainJson(entry, depth + 1));
}

function parseOperationPaths(value: unknown, options: { readonly allowEmpty?: boolean; readonly allowed?: readonly ExternalCollectorOperation[] } = {}): ApprovedCollectorOperationPaths {
  const input = asJsonObject(value, "operationPaths");
  const allowed = options.allowed ?? [
    "prometheusRange", "lokiRange", "cloudWatchMetrics",
    "athenaStart", "athenaStatus", "athenaResults", "s3SnapshotManifest",
  ] as const;
  const entries = Object.entries(input);
  if ((!options.allowEmpty && !entries.length) || entries.some(([operation, path]) =>
    !allowed.includes(operation as ExternalCollectorOperation) ||
    typeof path !== "string" ||
    !/^\/[A-Za-z0-9_./-]{1,512}$/.test(path) ||
    path.includes("..") ||
    path.includes("//"),
  )) {
    throw httpError("Only one approved read-only collector operation may be configured", 400);
  }
  return Object.freeze(Object.fromEntries(entries) as ApprovedCollectorOperationPaths);
}

/**
 * Parses the persisted typed read-plan.  This intentionally supports only the
 * three collection operations implemented by the runner, and has no generic
 * URL, method, command, or write-operation escape hatch.
 */
export function parseApprovedCollectorReadPlan(value: unknown): ApprovedCollectorReadPlan {
  const input = asJsonObject(value, "readPlan");
  assertText(input.sourceVersion, "readPlan sourceVersion", 80);
  assertText(input.unit, "readPlan unit", 40);
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(input.sourceVersion) || !getObservabilityMetric(String(input.metricId))) {
    throw httpError("readPlan metric or source version is invalid", 400);
  }
  if (!Number.isInteger(input.windowSeconds) || Number(input.windowSeconds) < 60 || Number(input.windowSeconds) > 31 * 24 * 60 * 60) {
    throw httpError("readPlan windowSeconds is invalid", 400);
  }
  if (input.completeness !== undefined && (!Number.isFinite(input.completeness) || Number(input.completeness) < 0 || Number(input.completeness) > 1)) {
    throw httpError("readPlan completeness is invalid", 400);
  }
  const metric = getObservabilityMetric(String(input.metricId));
  const requiresDenominator = metric?.reducer === "weighted_ratio";
  if (requiresDenominator) assertText(input.denominatorQuery, "readPlan denominatorQuery", MAX_JSON_BYTES);
  if (!requiresDenominator && input.denominatorQuery !== undefined) {
    throw httpError("Only weighted-ratio metrics may configure a denominatorQuery", 400);
  }
  const base = {
    sourceVersion: input.sourceVersion,
    metricId: input.metricId as ApprovedCollectorReadPlan["metricId"],
    unit: input.unit,
    windowSeconds: input.windowSeconds as number,
    ...(input.completeness === undefined ? {} : { completeness: input.completeness as number }),
    ...(requiresDenominator ? { denominatorQuery: input.denominatorQuery as string } : {}),
  };
  if (input.kind === "prometheus_range") {
    assertText(input.query, "readPlan query", 4_000);
    if (!Number.isInteger(input.stepSeconds) || Number(input.stepSeconds) < 1 || Number(input.stepSeconds) > 86_400 || jsonSize(input) > MAX_JSON_BYTES) {
      throw httpError("Prometheus read plan is invalid", 400);
    }
    const plan = { ...base, kind: "prometheus_range" as const, query: input.query, stepSeconds: input.stepSeconds as number };
    return Object.freeze({ ...plan, approvedPlanHash: approvedReadPlanHash(plan, input.approvedPlanHash) }) as ApprovedCollectorReadPlan;
  }
  if (input.kind === "loki_count") {
    assertText(input.query, "readPlan query", 4_000);
    if (jsonSize(input) > MAX_JSON_BYTES) throw httpError("Loki read plan is invalid", 400);
    const plan = { ...base, kind: "loki_count" as const, query: input.query };
    return Object.freeze({ ...plan, approvedPlanHash: approvedReadPlanHash(plan, input.approvedPlanHash) }) as ApprovedCollectorReadPlan;
  }
  if (input.kind === "cloudwatch_metrics") {
    if (!Array.isArray(input.metricDataQueries) || !input.metricDataQueries.length || input.metricDataQueries.length > 20 ||
        !input.metricDataQueries.every((query) => plainJson(query)) || jsonSize(input) > MAX_JSON_BYTES ||
        (input.scanBy !== undefined && input.scanBy !== "TimestampAscending" && input.scanBy !== "TimestampDescending")) {
      throw httpError("CloudWatch read plan is invalid", 400);
    }
    if (requiresDenominator) {
      try {
        const denominator = JSON.parse(input.denominatorQuery as string);
        if (!Array.isArray(denominator) || !denominator.length || denominator.length > 20 ||
            !denominator.every((query) => plainJson(query))) throw new Error("invalid");
      } catch {
        throw httpError("CloudWatch denominatorQuery must be an approved JSON MetricDataQuery array", 400);
      }
    }
    const plan = {
      ...base, kind: "cloudwatch_metrics" as const,
      metricDataQueries: Object.freeze(input.metricDataQueries.map((query) => Object.freeze({ ...(query as Record<string, unknown>) }))),
      ...(input.scanBy === undefined ? {} : { scanBy: input.scanBy }),
    };
    return Object.freeze({ ...plan, approvedPlanHash: approvedReadPlanHash(plan, input.approvedPlanHash) }) as ApprovedCollectorReadPlan;
  }
  throw httpError("readPlan kind is not an approved collector operation", 400);
}

/** A persisted plan carries a deterministic fingerprint of its approved query pair. */
function approvedReadPlanHash(plan: unknown, supplied: unknown): string {
  const fingerprint = createHash("sha256").update(JSON.stringify(plan), "utf8").digest("hex");
  if (supplied !== undefined && supplied !== fingerprint) {
    throw httpError("readPlan approvedPlanHash does not match the immutable approved plan", 409);
  }
  return fingerprint;
}

function requiredOperation(plan: ApprovedCollectorReadPlan): ExternalCollectorOperation {
  if (plan.kind === "prometheus_range") return "prometheusRange";
  if (plan.kind === "loki_count") return "lokiRange";
  return "cloudWatchMetrics";
}

function assertPlanOperationPair(paths: ApprovedCollectorOperationPaths, plan: ApprovedCollectorReadPlan): void {
  const operations = Object.keys(paths) as ExternalCollectorOperation[];
  if (operations.length !== 1 || operations[0] !== requiredOperation(plan)) {
    throw httpError("readPlan does not match the sole approved collector operation", 400);
  }
}

interface ValidatedAnalyticalPlan {
  readonly kind: "athena_query" | "s3_manifest";
  readonly approvedPlanId: string;
  readonly queryString: string | null;
  readonly workGroup: string | null;
  readonly prefix: string | null;
}

function parseAnalyticalPlanReference(value: unknown, requireDefinition = true): ValidatedAnalyticalPlan {
  const input = asJsonObject(value, "analyticalPlan");
  if ((input.kind !== "athena_query" && input.kind !== "s3_manifest") ||
      typeof input.approvedPlanId !== "string" ||
      !/^analytical-plan:[A-Za-z0-9_.:-]{1,160}$/.test(input.approvedPlanId)) {
    throw httpError("analyticalPlan must be a typed opaque approved plan reference", 400);
  }
  if (input.kind === "athena_query") {
    if (!requireDefinition && Object.keys(input).length === 2) {
      return { kind: input.kind, approvedPlanId: input.approvedPlanId, queryString: null, workGroup: null, prefix: null };
    }
    assertText(input.queryString, "analyticalPlan queryString", 8_000);
    assertText(input.workGroup, "analyticalPlan workGroup", 128);
    if (input.prefix !== undefined || Object.keys(input).some((key) => !["kind", "approvedPlanId", "queryString", "workGroup"].includes(key)) ||
        !/^(?:select|with)\b/i.test(input.queryString.trim()) ||
        /;|--|\/\*|\*\/|\b(?:insert|update|delete|drop|alter|create|grant|revoke|unload|call|msck)\b/i.test(input.queryString) ||
        !/^[A-Za-z0-9_.-]{1,128}$/.test(input.workGroup)) {
      throw httpError("analytical Athena plan must be an approved read-only query and workgroup", 400);
    }
    return { kind: input.kind, approvedPlanId: input.approvedPlanId, queryString: input.queryString, workGroup: input.workGroup, prefix: null };
  }
  if (!requireDefinition && Object.keys(input).length === 2) {
    return { kind: input.kind, approvedPlanId: input.approvedPlanId, queryString: null, workGroup: null, prefix: null };
  }
  assertText(input.prefix, "analyticalPlan prefix", 512);
  if (input.queryString !== undefined || input.workGroup !== undefined ||
      Object.keys(input).some((key) => !["kind", "approvedPlanId", "prefix"].includes(key)) ||
      !/^[A-Za-z0-9!_.*'()/-]{1,512}$/.test(input.prefix) || input.prefix.includes("..") || input.prefix.includes("//")) {
    throw httpError("analytical S3 plan must use an approved object prefix", 400);
  }
  return { kind: input.kind, approvedPlanId: input.approvedPlanId, queryString: null, workGroup: null, prefix: input.prefix };
}

function assertAnalyticalOperationPair(
  paths: ApprovedCollectorOperationPaths,
  plan: { kind: "athena_query" | "s3_manifest" },
): void {
  const operations = Object.keys(paths).sort();
  const expected = plan.kind === "athena_query"
    ? ["athenaResults", "athenaStart", "athenaStatus"]
    : ["s3SnapshotManifest"];
  if (operations.length !== expected.length || operations.some((operation, index) => operation !== expected[index])) {
    throw httpError("analytical plan does not match the approved read-only operations", 400);
  }
}

function normalizedBaseUrl(value: unknown): string {
  assertText(value, "collectorBaseUrl", 512);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw httpError("collectorBaseUrl is invalid", 400);
  }
  if (
    url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    url.pathname !== "/" || url.port || !url.hostname || isPrivateHostLiteral(url.hostname)
  ) {
    throw httpError("collectorBaseUrl must be a public credential-free HTTPS origin", 400);
  }
  return url.toString();
}

function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19));
}

/** Reject loopback, link-local, RFC1918, ULA, mapped-private, and local names. */
function ipv6Bytes(address: string): Uint8Array {
  // isIP validates syntax before this parser is called. Expand the dotted tail
  // first so compressed, expanded and IPv4-mapped spellings share one policy.
  const expandedTail = address.includes(".")
    ? address.slice(0, address.lastIndexOf(":") + 1) + address.slice(address.lastIndexOf(":") + 1).split(".")
      .map(Number).reduce<string[]>((words, octet, index, octets) => {
        if (index % 2 === 0) words.push(((octet << 8) | octets[index + 1]).toString(16));
        return words;
      }, []).join(":")
    : address;
  const halves = expandedTail.split("::");
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const words = halves.length === 2 ? [...left, ...Array(8 - left.length - right.length).fill("0"), ...right] : left;
  return Uint8Array.from(words.flatMap(word => {
    const value = parseInt(word, 16);
    return [value >>> 8, value & 255];
  }));
}

export function isPrivateHostLiteral(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  const normalizedIpHost = host.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  const ip = isIP(normalizedIpHost);
  if (ip === 4) return isPrivateIpv4(normalizedIpHost);
  if (ip === 6) {
    const bytes = ipv6Bytes(normalizedIpHost);
    if (bytes.slice(0, 10).every(byte => byte === 0) && bytes[10] === 255 && bytes[11] === 255) {
      return isPrivateIpv4(Array.from(bytes.slice(12)).join("."));
    }
    // Permit native global unicast only. Translation/tunneling ranges are not
    // approved collector destinations; their embedded addresses can bypass
    // ordinary IP checks (NAT64, IPv4-compatible, 6to4 and Teredo).
    return (bytes[0] & 0xe0) !== 0x20 ||
      (bytes[0] === 0x20 && bytes[1] === 0x02) ||
      (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0 && bytes[3] === 0);
  }
  return false;
}

const defaultDnsResolver: PublicDnsResolver = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((entry) => ({
    address: entry.address, family: entry.family,
  }));

/**
 * Resolves all records before each external request.  A single private answer
 * fails the request, which avoids accepting a hostname with mixed public and
 * internal records or a DNS-rebinding route to private infrastructure.
 */
export async function assertPublicCollectorDns(
  hostname: string,
  resolver: PublicDnsResolver = defaultDnsResolver,
): Promise<readonly DnsAddress[]> {
  if (isPrivateHostLiteral(hostname)) throw httpError("Collector host is not publicly routable", 400);
  let addresses: readonly DnsAddress[];
  try {
    addresses = await resolver(hostname);
  } catch {
    throw httpError("Collector host could not be safely resolved", 409);
  }
  if (!addresses.length || addresses.some((entry) => !entry.address || isPrivateHostLiteral(entry.address))) {
    throw httpError("Collector host resolved to a non-public address", 409);
  }
  return addresses;
}

function validateRequest(input: SaveCollectorConnectionRequest): {
  readonly baseUrl: string;
  readonly operationPaths: ApprovedCollectorOperationPaths;
  readonly collectorKind: CollectorKind;
  readonly readPlan: ApprovedCollectorReadPlan | null;
  readonly analyticalPlan: ValidatedAnalyticalPlan | null;
} {
  assertText(input?.sourceId, "sourceId", 160);
  if (!SOURCE_ID.test(input.sourceId)) throw httpError("sourceId is invalid", 400);
  assertText(input?.bearerCredential, "bearerCredential", 8_000);
  if (input.bearerCredential.length < 8) throw httpError("bearerCredential is invalid", 400);
  assertText(input?.approvedContractId, "approvedContractId", 160);
  if (!CONTRACT_ID.test(input.approvedContractId)) throw httpError("approvedContractId is invalid", 400);
  const collectorKind = input.collectorKind ?? "metrics";
  if (collectorKind !== "metrics" && collectorKind !== "kafka" && collectorKind !== "analytical") {
    throw httpError("collectorKind is invalid", 400);
  }
  let operationPaths: ApprovedCollectorOperationPaths;
  let readPlan: ApprovedCollectorReadPlan | null = null;
  let analyticalPlan: ValidatedAnalyticalPlan | null = null;
  if (collectorKind === "metrics") {
    operationPaths = parseOperationPaths(input.operationPaths, {
      allowed: ["prometheusRange", "lokiRange", "cloudWatchMetrics"],
    });
    readPlan = parseApprovedCollectorReadPlan(input.readPlan);
    assertPlanOperationPair(operationPaths, readPlan);
    if (input.analyticalPlan !== undefined) throw httpError("metrics connection cannot include an analytical plan", 400);
  } else if (collectorKind === "kafka") {
    operationPaths = parseOperationPaths(input.operationPaths ?? {}, { allowEmpty: true, allowed: [] });
    if (Object.keys(operationPaths).length || input.readPlan !== undefined || input.analyticalPlan !== undefined) {
      throw httpError("Kafka collector accepts no outbound read plan or operation path", 400);
    }
  } else {
    operationPaths = parseOperationPaths(input.operationPaths, {
      allowed: ["athenaStart", "athenaStatus", "athenaResults", "s3SnapshotManifest"],
    });
    analyticalPlan = parseAnalyticalPlanReference(input.analyticalPlan);
    assertAnalyticalOperationPair(operationPaths, analyticalPlan);
    if (input.readPlan !== undefined) throw httpError("analytical collector accepts an opaque plan reference, not a direct read plan", 400);
  }
  const reachability = input.reachability;
  if (!reachability || (reachability.mode !== "public" && reachability.mode !== "private_gateway")) {
    throw httpError("reachability mode is invalid", 400);
  }
  if (reachability.mode === "private_gateway") {
    assertText(reachability.gatewayEvidenceId, "private gateway evidence", 200);
    assertText(reachability.gatewayAttestation, "private gateway attestation", 300);
    if (!/^gateway-evidence:[A-Za-z0-9_.:-]{1,180}$/.test(reachability.gatewayEvidenceId)) {
      throw httpError("private gateway evidence is invalid", 400);
    }
  } else if (reachability.gatewayEvidenceId !== undefined || reachability.gatewayAttestation !== undefined) {
    throw httpError("public collector cannot include private gateway evidence", 400);
  }
  return { baseUrl: normalizedBaseUrl(input.collectorBaseUrl), collectorKind, operationPaths, readPlan, analyticalPlan };
}

async function transaction<T>(pool: ConnectionPgPool, operation: (client: ConnectionPgClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function summary(row: StoredConnection): CollectorConnectionSummary {
  const paths = parseOperationPaths(row.operation_paths, { allowEmpty: row.collector_kind === "kafka" });
  return Object.freeze({
    sourceId: row.source_id,
    connectionRef: row.connection_ref,
    connectionStatus: row.connection_status,
    contractStatus: row.contract_status,
    preflightResult: row.preflight_result,
    verifiedAt: row.verified_at ? new Date(row.verified_at).toISOString() : null,
    verifiedByUserId: row.verified_by_user_id ?? null,
    reachabilityMode: row.reachability_mode,
    hasCredential: true as const,
    approvedOperations: Object.freeze(Object.keys(paths) as ExternalCollectorOperation[]),
  });
}

function sourceBinding(source: Record<string, unknown>) {
  const organizationId = source.organization_id;
  const brandId = source.brand_id;
  const environment = source.environment_scope;
  if (![organizationId, brandId, environment].every((value) => typeof value === "string" && value.length > 0)) {
    throw httpError("Source must have immutable organization, brand, and environment bindings before a connection is saved", 409);
  }
  return { organizationId: String(organizationId), brandId: String(brandId), environment: String(environment) };
}

function connectionSelect(where: string): string {
  return `SELECT id, source_id, connection_ref, organization_id, brand_id, environment_scope,
                 collector_base_url, encrypted_bearer_credential, approved_contract_id, collector_kind,
                 operation_paths, read_plan, analytical_plan, reachability_mode, gateway_evidence_id,
                 gateway_attestation, config_revision, connection_status, contract_status,
                 preflight_result, verified_at, verified_by_user_id
            FROM observability_collector_connections
           WHERE ${where}`;
}

/**
 * Saves an owner-supplied secure setting.  Encryption occurs at application
 * runtime immediately before persistence; this function's public result has
 * no credential or endpoint fields.  Any configuration edit returns the
 * source to blocked until a new explicit preflight succeeds.
 */
export async function saveSecureCollectorConnection(
  request: SaveCollectorConnectionRequest,
  actor: ConnectionActor,
  options: SecureCollectorConnectionOptions = {},
): Promise<CollectorConnectionSummary> {
  assertOwner(actor);
  const validated = validateRequest(request);
  const encrypted = encryptSecret(request.bearerCredential);
  if (!encrypted || !encrypted.includes(":")) throw httpError("Credential encryption failed", 503);
  const pool = options.pool ?? sessionPool as unknown as ConnectionPgPool;
  return transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`observability-collector:${request.sourceId}`]);
    const source = await client.query<Record<string, unknown>>(
      "SELECT id, organization_id, brand_id, environment_scope FROM data_sources WHERE id = $1 FOR UPDATE",
      [request.sourceId],
    );
    if (!source.rows[0]) throw httpError("Data source not found", 404);
    const binding = sourceBinding(source.rows[0]);
    const existing = await client.query<StoredConnection>(connectionSelect("source_id = $1 FOR UPDATE"), [request.sourceId]);
    const connectionRef = existing.rows[0]?.connection_ref ?? `secure-collector:${randomUUID()}`;
    const id = existing.rows[0]?.id ?? randomUUID();
    const configRevision = randomUUID();
    if (validated.analyticalPlan) {
      const plan = validated.analyticalPlan;
      const savedPlan = await client.query<{ id: string }>(
        `INSERT INTO observability_analytical_plans
          (id, source_id, plan_kind, query_string, work_group, object_prefix, approved_by_user_id, approved_at, retired_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,now(),NULL)
         ON CONFLICT (id) DO UPDATE
           SET plan_kind = EXCLUDED.plan_kind, query_string = EXCLUDED.query_string,
               work_group = EXCLUDED.work_group, object_prefix = EXCLUDED.object_prefix,
               approved_by_user_id = EXCLUDED.approved_by_user_id, approved_at = now(), retired_at = NULL
         WHERE observability_analytical_plans.source_id = EXCLUDED.source_id
         RETURNING id`,
        [
          plan.approvedPlanId, request.sourceId, plan.kind, plan.queryString, plan.workGroup,
          plan.prefix, actor.userId,
        ],
      );
      if (!savedPlan.rows[0]) {
        throw httpError("Approved analytical plan is bound to a different source", 409);
      }
    }
    const stored = await client.query<StoredConnection>(
      `INSERT INTO observability_collector_connections
        (id, source_id, connection_ref, organization_id, brand_id, environment_scope,
         collector_base_url, encrypted_bearer_credential, approved_contract_id, collector_kind, operation_paths,
         read_plan, analytical_plan, reachability_mode, gateway_evidence_id, gateway_attestation, config_revision,
         connection_status, contract_status, preflight_result, created_by_user_id, updated_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14,$15,$16,$17,
               'blocked','blocked','not_run',$18,$18)
       ON CONFLICT (source_id) DO UPDATE
         SET collector_base_url = EXCLUDED.collector_base_url,
             encrypted_bearer_credential = EXCLUDED.encrypted_bearer_credential,
             approved_contract_id = EXCLUDED.approved_contract_id,
             collector_kind = EXCLUDED.collector_kind, operation_paths = EXCLUDED.operation_paths,
             read_plan = EXCLUDED.read_plan, analytical_plan = EXCLUDED.analytical_plan,
             reachability_mode = EXCLUDED.reachability_mode,
             gateway_evidence_id = EXCLUDED.gateway_evidence_id,
             gateway_attestation = EXCLUDED.gateway_attestation,
             config_revision = EXCLUDED.config_revision, connection_status = 'blocked',
             contract_status = 'blocked', preflight_result = 'not_run',
             verified_at = NULL, verified_by_user_id = NULL, updated_by_user_id = EXCLUDED.updated_by_user_id,
             updated_at = now()
       RETURNING id, source_id, connection_ref, organization_id, brand_id, environment_scope,
                 collector_base_url, encrypted_bearer_credential, approved_contract_id, collector_kind, operation_paths,
                 read_plan, analytical_plan, reachability_mode, gateway_evidence_id, gateway_attestation, config_revision,
                 connection_status, contract_status, preflight_result, verified_at, verified_by_user_id`,
      [
        id, request.sourceId, connectionRef, binding.organizationId, binding.brandId, binding.environment,
        validated.baseUrl, encrypted, request.approvedContractId, validated.collectorKind, JSON.stringify(validated.operationPaths),
        JSON.stringify(validated.readPlan ?? {}), JSON.stringify(validated.analyticalPlan
          ? { kind: validated.analyticalPlan.kind, approvedPlanId: validated.analyticalPlan.approvedPlanId }
          : {}),
        request.reachability.mode, request.reachability.gatewayEvidenceId ?? null,
        request.reachability.gatewayAttestation ?? null, configRevision, actor.userId,
      ],
    );
    const row = stored.rows[0];
    if (!row) throw httpError("Secure collector connection could not be saved", 409);
    await client.query(
      `UPDATE data_sources
          SET auth_config = $2::jsonb, connection_status = 'blocked', contract_status = 'blocked',
              is_enabled = false, sanitized_error = NULL, updated_at = now()
        WHERE id = $1`,
      [request.sourceId, JSON.stringify({ connectionRef })],
    );
    await client.query(
      `INSERT INTO observability_collector_connection_audits
        (id, connection_id, source_id, actor_user_id, event_type, result, config_revision, details)
       VALUES ($1,$2,$3,$4,'configured','blocked',$5,$6::jsonb)`,
      [randomUUID(), row.id, request.sourceId, actor.userId, configRevision, JSON.stringify({
        collectorKind: validated.collectorKind,
        approvedOperations: Object.keys(validated.operationPaths),
        reachabilityMode: request.reachability.mode,
      })],
    );
    return summary(row);
  });
}

function assertStoredCore(row: StoredConnection): void {
  if (!CONNECTION_REF.test(row.connection_ref) || !CONTRACT_ID.test(row.approved_contract_id) ||
      !/^[-A-Za-z0-9]+:[0-9a-f]+$/i.test(row.encrypted_bearer_credential)) {
    throw httpError("Persisted secure collector connection is invalid", 409);
  }
  if (row.reachability_mode === "private_gateway" &&
      (!row.gateway_evidence_id || !row.gateway_attestation || !/^gateway-evidence:[A-Za-z0-9_.:-]{1,180}$/.test(row.gateway_evidence_id))) {
    throw httpError("Private collector gateway prerequisites are incomplete", 409);
  }
}

function parsedStored(row: StoredConnection): {
  readonly plan: ApprovedCollectorReadPlan;
  readonly paths: ApprovedCollectorOperationPaths;
  readonly baseUrl: string;
} {
  assertStoredCore(row);
  if (row.collector_kind !== "metrics") throw httpError("Persisted collector is not a metrics connection", 409);
  const paths = parseOperationPaths(row.operation_paths, {
    allowed: ["prometheusRange", "lokiRange", "cloudWatchMetrics"],
  });
  const plan = parseApprovedCollectorReadPlan(row.read_plan);
  assertPlanOperationPair(paths, plan);
  return { plan, paths, baseUrl: normalizedBaseUrl(row.collector_base_url) };
}

function parsedAnalyticalStored(row: StoredConnection): {
  readonly planReference: { kind: "athena_query" | "s3_manifest"; approvedPlanId: string };
  readonly paths: ApprovedCollectorOperationPaths;
  readonly baseUrl: string;
} {
  assertStoredCore(row);
  if (row.collector_kind !== "analytical") throw httpError("Persisted collector is not an analytical connection", 409);
  const paths = parseOperationPaths(row.operation_paths, {
    allowed: ["athenaStart", "athenaStatus", "athenaResults", "s3SnapshotManifest"],
  });
  const planReference = parseAnalyticalPlanReference(row.analytical_plan, false);
  assertAnalyticalOperationPair(paths, planReference);
  return { planReference, paths, baseUrl: normalizedBaseUrl(row.collector_base_url) };
}

function assertStoredKafka(row: StoredConnection): void {
  assertStoredCore(row);
  if (row.collector_kind !== "kafka" ||
      Object.keys(parseOperationPaths(row.operation_paths, { allowEmpty: true, allowed: [] })).length !== 0) {
    throw httpError("Persisted collector is not a Kafka bridge connection", 409);
  }
}

const KAFKA_REQUEST_TIMESTAMP_WINDOW_MS = 5 * 60 * 1_000;

/**
 * Creates a verifier from the encrypted credential attached to this approved
 * Kafka connection. The credential plaintext exists only during HMAC
 * computation and never enters the router or bridge layers.
 */
function createKafkaInboundRequestVerifier(
  encryptedCredential: string,
  sourceId: string,
  now: () => number,
): (input: KafkaCollectorInboundRequest) => boolean {
  const expectedPath = `/api/data-sources/${sourceId}/observability/kafka-collector`;
  return (input) => {
    try {
      if (input.method !== "POST" || input.path !== expectedPath ||
          !/^[0-9]{13}$/.test(input.timestamp) ||
          !/^[A-Za-z0-9-]{16,128}$/.test(input.nonce) ||
          !/^[a-f0-9]{64}$/i.test(input.signature)) return false;
      const requestTime = Number(input.timestamp);
      if (!Number.isSafeInteger(requestTime) || Math.abs(now() - requestTime) > KAFKA_REQUEST_TIMESTAMP_WINDOW_MS) {
        return false;
      }
      const credential = decryptSecret(encryptedCredential);
      if (!credential) return false;
      // The body hash binds canonical JSON without retaining or exposing its
      // contents. This scheme intentionally differs from the global WNOC HMAC.
      const bodyHash = createHash("sha256").update(input.body, "utf8").digest("hex");
      const expected = createHmac("sha256", credential)
        .update(`${input.method}\n${input.path}\n${input.timestamp}\n${input.nonce}\n${bodyHash}`, "utf8")
        .digest();
      const received = Buffer.from(input.signature, "hex");
      return received.length === expected.length && timingSafeEqual(received, expected);
    } catch {
      return false;
    }
  };
}

function remainingTimeout(deadline: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw httpError("Collector request timed out", 504);
  return remaining;
}

async function withinDeadline<T>(operation: Promise<T>, deadline: number): Promise<T> {
  const timeout = remainingTimeout(deadline);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(httpError("Collector request timed out", 504)), timeout);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function boundedCollectorResponse(response: globalThis.Response, deadline: number): Promise<globalThis.Response> {
  if (response.redirected || response.status >= 300 && response.status < 400) {
    throw httpError("Collector redirects are forbidden", 409);
  }
  if (!response.body) return new Response("", { status: response.status, headers: response.headers });
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const part = await withinDeadline(reader.read(), deadline);
      if (part.done) break;
      length += part.value.byteLength;
      if (length > COLLECTOR_EGRESS_MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw httpError("Collector response exceeds the approved byte limit", 413);
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  return new Response(body, { status: response.status, headers: response.headers });
}

async function pinnedHttpsCollectorFetch(
  url: URL,
  init: RequestInit,
  resolver: PublicDnsResolver,
  deadline: number,
): Promise<globalThis.Response> {
  const addresses = await withinDeadline(assertPublicCollectorDns(url.hostname, resolver), deadline);
  const pinned = addresses[0];
  if (!pinned) throw httpError("Collector host has no public address", 409);
  const body = init.body === undefined || init.body === null ? "" : typeof init.body === "string" ? init.body : null;
  if (body === null || Buffer.byteLength(body, "utf8") > MAX_JSON_BYTES) {
    throw httpError("Collector request body is outside the approved bound", 409);
  }
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
  return new Promise<globalThis.Response>((resolve, reject) => {
    let settled = false;
    const finish = (value: globalThis.Response | Error, failed = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      failed ? reject(value) : resolve(value as globalThis.Response);
    };
    const timer = setTimeout(() => {
      req.destroy(httpError("Collector request timed out", 504));
    }, remainingTimeout(deadline));
    const req = httpsRequest({
      protocol: "https:",
      hostname: url.hostname,
      port: 443,
      path: url.pathname,
      method: "POST",
      headers,
      servername: url.hostname,
      rejectUnauthorized: true,
      // Pin the connection to the already validated public address. The TLS
      // SNI/servername remains the approved hostname.
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family ?? (isIP(pinned.address) === 6 ? 6 : 4)),
    }, (incoming) => {
      if ((incoming.statusCode ?? 0) >= 300 && (incoming.statusCode ?? 0) < 400) {
        incoming.resume();
        req.destroy();
        finish(httpError("Collector redirects are forbidden", 409), true);
        return;
      }
      const chunks: Buffer[] = [];
      let length = 0;
      incoming.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > COLLECTOR_EGRESS_MAX_RESPONSE_BYTES) {
          req.destroy(httpError("Collector response exceeds the approved byte limit", 413));
        } else {
          chunks.push(chunk);
        }
      });
      incoming.on("end", () => {
        const headers = new Headers();
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (typeof value === "string") headers.set(key, value);
          else if (Array.isArray(value)) headers.set(key, value.join(", "));
        }
        finish(new Response(Buffer.concat(chunks), { status: incoming.statusCode ?? 502, headers }));
      });
      incoming.on("error", () => finish(httpError("Collector response failed", 502), true));
    });
    req.once("error", () => finish(httpError("Collector request failed", 502), true));
    req.end(body);
  });
}

function resolvedFetch(
  baseUrl: string,
  encryptedCredential: string,
  allowedPaths: readonly string[],
  resolver: PublicDnsResolver,
  fetchImpl?: CollectorFetch,
): AuthenticatedCollectorFetch {
  const base = new URL(baseUrl);
  const allowed = new Set(allowedPaths);
  return async (input, init) => {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw httpError("Collector request is blocked", 409);
    }
    if (url.origin !== base.origin || url.protocol !== "https:" || url.search || url.hash ||
        url.username || url.password || !allowed.has(url.pathname) || init.method !== "POST") {
      throw httpError("Collector request is outside the approved fixed endpoint contract", 409);
    }
    const deadline = Date.now() + COLLECTOR_EGRESS_TIMEOUT_MS;
    // Decryption happens only immediately before the outbound authenticated
    // request. It is never included in a result, thrown error, or audit row.
    const credential = decryptSecret(encryptedCredential);
    if (!credential) throw httpError("Secure collector credential is unavailable", 409);
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${credential}`);
    const outbound = {
      ...init,
      headers,
      redirect: "error",
      credentials: "omit",
    } satisfies RequestInit;
    if (!fetchImpl) {
      return pinnedHttpsCollectorFetch(url, outbound, resolver, deadline);
    }
    // Custom/test egress is still constrained by the same deadline, DNS
    // validation, redirect policy, and bounded buffering before any adapter
    // parses a response. Production defaults to the pinned HTTPS path above.
    await withinDeadline(assertPublicCollectorDns(url.hostname, resolver), deadline);
    const response = await withinDeadline(fetchImpl(url.toString(), outbound), deadline);
    return boundedCollectorResponse(response, deadline);
  };
}

export interface AuthenticatedCollectorFetchFactoryInput {
  /** Persisted credential ciphertext only; plaintext is not accepted here. */
  readonly encryptedBearerCredential: string;
  readonly collectorBaseUrl: string;
  readonly operationPaths: ApprovedCollectorOperationPaths;
  readonly dnsResolver?: PublicDnsResolver;
  readonly fetch?: CollectorFetch;
  /** Reserved for the manager's explicit fixed-path preflight operation. */
  readonly includeFixedPreflight?: boolean;
}

/**
 * Builds the authenticated outbound transport from persisted ciphertext. The
 * returned closure decrypts only at request time, restricts the URL to the
 * persisted operation path(s), resolves DNS on every request, and refuses
 * redirects. It is intentionally not a general HTTP client.
 */
export function createAuthenticatedCollectorFetch(
  input: AuthenticatedCollectorFetchFactoryInput,
): AuthenticatedCollectorFetch {
  const baseUrl = normalizedBaseUrl(input.collectorBaseUrl);
  const paths = parseOperationPaths(input.operationPaths, { allowEmpty: input.includeFixedPreflight === true });
  if (!/^[-A-Za-z0-9]+:[0-9a-f]+$/i.test(input.encryptedBearerCredential)) {
    throw httpError("Persisted secure collector credential is invalid", 409);
  }
  return resolvedFetch(
    baseUrl,
    input.encryptedBearerCredential,
    [...Object.values(paths), ...(input.includeFixedPreflight ? [FIXED_PREFLIGHT_PATH] : [])],
    input.dnsResolver ?? defaultDnsResolver,
    input.fetch,
  );
}

function approvedPreflightOperations(row: StoredConnection): readonly ApprovedPreflightOperation[] {
  if (row.collector_kind === "kafka") return ["kafkaBridge"];
  return Object.freeze(Object.keys(parseOperationPaths(row.operation_paths)) as ExternalCollectorOperation[]);
}

export interface CollectorPreflightAttestation {
  readonly contractVersion: typeof EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION;
  readonly sourceId: string;
  readonly approvedContractId: string;
  readonly collectorKind: CollectorKind;
  readonly collectionMethod: string;
  readonly readOnly: true;
  readonly approvedOperations: readonly ApprovedPreflightOperation[];
  readonly result: "approved";
}

/**
 * A 2xx response is never enough to enable a source. The collector must echo
 * this complete, source-bound read-only contract from its fixed preflight
 * endpoint. The comparison is exact, including the approved operation set.
 */
export function validateCollectorPreflightAttestation(
  value: unknown,
  expected: Omit<CollectorPreflightAttestation, "result">,
): void {
  const input = asJsonObject(value, "collector preflight attestation");
  const expectedOperations = [...expected.approvedOperations].sort();
  const operations = input.approvedOperations;
  if (
    Object.keys(input).length !== 8 ||
    input.contractVersion !== expected.contractVersion ||
    input.sourceId !== expected.sourceId ||
    input.approvedContractId !== expected.approvedContractId ||
    input.collectorKind !== expected.collectorKind ||
    input.collectionMethod !== expected.collectionMethod ||
    input.readOnly !== true ||
    input.result !== "approved" ||
    !Array.isArray(operations) ||
    operations.length !== expectedOperations.length ||
    [...operations].some((operation) => typeof operation !== "string") ||
    [...operations].sort().some((operation, index) => operation !== expectedOperations[index])
  ) {
    throw httpError("Collector preflight attestation does not match its approved read-only contract", 409);
  }
}

function createPersistentAnalyticalPlanResolver(pool: ConnectionPgPool): NonNullable<SecureCollectorConnectionOptions["analyticalPlanResolver"]> {
  return {
    async resolveApprovedAnalyticalPlan({ sourceId, approvedPlanId, kind }) {
      const result = await pool.query<{
        plan_kind: "athena_query" | "s3_manifest";
        query_string: string | null;
        work_group: string | null;
        object_prefix: string | null;
      }>(
        `SELECT plan_kind, query_string, work_group, object_prefix
           FROM observability_analytical_plans
          WHERE id = $1 AND source_id = $2 AND plan_kind = $3 AND retired_at IS NULL
          LIMIT 1`,
        [approvedPlanId, sourceId, kind],
      );
      const row = result.rows[0];
      if (!row) return null;
      try {
        // Reuse the owner-settings validation against the durable value before
        // handing it to an adapter. A direct database edit cannot create an
        // arbitrary query/prefix execution path.
        const validated = parseAnalyticalPlanReference({
          kind: row.plan_kind,
          approvedPlanId,
          ...(row.plan_kind === "athena_query"
            ? { queryString: row.query_string, workGroup: row.work_group }
            : { prefix: row.object_prefix }),
        });
        return validated.kind === "athena_query"
          ? { kind: "athena_query", queryString: validated.queryString!, workGroup: validated.workGroup! }
          : { kind: "s3_manifest", prefix: validated.prefix! };
      } catch {
        return null;
      }
    },
  };
}

function materializeApprovedAnalyticalAggregatePage(
  sourceId: string,
  contractId: string,
  input: {
    readonly kind: "athena_query" | "s3_manifest";
    readonly page: unknown;
    readonly pageNumber: number;
  },
): readonly ApprovedAggregateResult[] {
  if (!Number.isInteger(input.pageNumber) || input.pageNumber < 0 || input.pageNumber >= 25) {
    throw httpError("Analytical aggregate page is outside the approved pagination budget", 409);
  }
  // Snapshot manifest operations deliberately return no measurements: manifest
  // refs are not dashboard data and may encode sensitive partition names.
  if (input.kind === "s3_manifest") return Object.freeze([]);
  const page = asJsonObject(input.page, "Athena aggregate page");
  if (Object.keys(page).some((key) => key !== "rows" && key !== "nextToken") ||
      !Array.isArray(page.rows) || page.rows.length > 500) {
    throw httpError("Athena aggregate page is invalid", 409);
  }
  return Object.freeze(page.rows.map((entry, index) => {
    if (!Array.isArray(entry) || entry.length !== 8 || entry.some((cell) => typeof cell !== "string")) {
      throw httpError("Athena aggregate row does not match the approved result contract", 409);
    }
    const [resultId, metricId, valueText, unit, observedAt, denominatorText, dimensionsText, completenessText] = entry;
    const definition = getObservabilityMetric(metricId);
    const value = Number(valueText);
    const observed = new Date(observedAt);
    const denominator = denominatorText === "" ? null : Number(denominatorText);
    const completeness = Number(completenessText);
    let dimensions: Record<string, string>;
    try {
      dimensions = asJsonObject(JSON.parse(dimensionsText), "Athena aggregate dimensions") as Record<string, string>;
    } catch {
      throw httpError("Athena aggregate dimensions are invalid", 409);
    }
    if (!/^[A-Za-z0-9_.:-]{1,160}$/.test(resultId) || !definition || definition.unit !== unit ||
        !Number.isFinite(value) || Number.isNaN(observed.getTime()) ||
        (denominator !== null && (!Number.isInteger(denominator) || denominator < 0)) ||
        !Number.isFinite(completeness) || completeness < 0 || completeness > 1 ||
        Object.entries(dimensions).some(([key, dimension]) =>
          !["geography", "deviceOsVersion", "accessTechnology", "networkElement", "planProduct", "environment"].includes(key) ||
          typeof dimension !== "string" || !dimension || dimension.length > 120)) {
      throw httpError(`Athena aggregate row ${index + 1} is outside the approved result contract`, 409);
    }
    return Object.freeze({
      resultId,
      metricId,
      value,
      unit,
      observedAt: observed.toISOString(),
      denominator,
      dimensions: Object.freeze({ ...dimensions }),
      completeness,
      provenance: `approved-analytical-collector:${sourceId}:${contractId}`,
    });
  }));
}

/**
 * Factory used by the runner. It rechecks persisted status and DNS at request
 * time, so an old runner registration cannot turn a blocked connection into a
 * live one.
 */
export function createPersistedSecureCollectorConnectionManager(
  options: SecureCollectorConnectionOptions = {},
): SecureCollectorConnectionManager & KafkaCollectorConnectionManager & AnalyticalCollectorConnectionManager {
  const pool = options.pool ?? sessionPool as unknown as ConnectionPgPool;
  const resolver = options.dnsResolver ?? defaultDnsResolver;
  const fetchImpl = options.fetch;
  const analyticalPlanResolver = options.analyticalPlanResolver ?? createPersistentAnalyticalPlanResolver(pool);
  // Runner collection can be frequent. Cache only the opaque transport closure
  // by persisted revision; every resolve still reads the fail-closed status
  // row, so a blocked/reconfigured source cannot use a stale cached closure.
  const metricConnectionCache = new Map<string, {
    readonly revision: string;
    readonly resolved: ResolvedApprovedCollectorConnection;
  }>();
  return {
    async resolveApprovedCollector({ sourceId, connectionRef }) {
      if (!SOURCE_ID.test(sourceId) || !CONNECTION_REF.test(connectionRef)) return null;
      const result = await pool.query<StoredConnection>(
        `SELECT connection.id, connection.source_id, connection.connection_ref,
                connection.organization_id, connection.brand_id, connection.environment_scope,
                connection.collector_base_url, connection.encrypted_bearer_credential,
                connection.approved_contract_id, connection.collector_kind, connection.operation_paths, connection.read_plan,
                connection.analytical_plan,
                connection.reachability_mode, connection.gateway_evidence_id,
                connection.gateway_attestation, connection.config_revision,
                connection.connection_status, connection.contract_status,
                connection.preflight_result, connection.verified_at, connection.verified_by_user_id
           FROM observability_collector_connections connection
           JOIN data_sources source ON source.id = connection.source_id
          WHERE connection.source_id = $1
            AND connection.connection_ref = $2
            AND connection.collector_kind = 'metrics'
            AND connection.connection_status = 'connected'
            AND connection.contract_status = 'approved'
            AND connection.preflight_result = 'passed'
            AND source.is_enabled = true
            AND source.connection_status = 'connected'
            AND source.contract_status = 'approved'
            AND source.organization_id = connection.organization_id
            AND source.brand_id = connection.brand_id
            AND source.environment_scope = connection.environment_scope`,
        [sourceId, connectionRef],
      );
      // The generic select is deliberately joined here rather than trusting a
      // connection row alone; source binding and source state fail closed.
      const row = result.rows[0];
      if (!row) return null;
      const cacheKey = `${sourceId}\u0000${connectionRef}`;
      const cached = metricConnectionCache.get(cacheKey);
      if (cached?.revision === row.config_revision) return cached.resolved;
      try {
        const persisted = parsedStored(row);
        const resolved = {
          config: {
            contractVersion: EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION,
            sourceId,
            approvedContractId: row.approved_contract_id,
            contractStatus: "approved",
            connectionStatus: "connected",
            collectorBaseUrl: persisted.baseUrl,
            operationPaths: persisted.paths,
          },
          authenticatedFetch: createAuthenticatedCollectorFetch({
            collectorBaseUrl: persisted.baseUrl,
            encryptedBearerCredential: row.encrypted_bearer_credential,
            operationPaths: persisted.paths,
            dnsResolver: resolver,
            fetch: fetchImpl,
          }),
          readPlan: persisted.plan,
        } satisfies ResolvedApprovedCollectorConnection;
        metricConnectionCache.set(cacheKey, { revision: row.config_revision, resolved });
        return resolved;
      } catch {
        return null;
      }
    },
    async resolveApprovedKafkaCollector(sourceId) {
      if (!SOURCE_ID.test(sourceId)) return null;
      const result = await pool.query<StoredConnection>(
        `SELECT id, source_id, connection_ref, organization_id, brand_id, environment_scope,
                collector_base_url, encrypted_bearer_credential, approved_contract_id, collector_kind,
                operation_paths, read_plan, analytical_plan, reachability_mode, gateway_evidence_id,
                gateway_attestation, config_revision, connection_status, contract_status,
                preflight_result, verified_at, verified_by_user_id
           FROM observability_collector_connections
          WHERE source_id = $1`,
        [sourceId],
      );
      // Keep the SQL for the route's inbound HMAC path source-bound. This
      // separate query also means a metrics/analytical connection can never
      // authorize a Kafka bridge merely because it shares a source ID.
      const row = result.rows[0];
      if (!row || row.collector_kind !== "kafka" || row.connection_status !== "connected" ||
          row.contract_status !== "approved" || row.preflight_result !== "passed") return null;
      try {
        assertStoredKafka(row);
        const source = await pool.query<{ id: string }>(
          `SELECT id FROM data_sources
            WHERE id = $1 AND is_enabled = true AND connection_status = 'connected'
              AND contract_status = 'approved' AND organization_id = $2
              AND brand_id = $3 AND environment_scope = $4`,
          [sourceId, row.organization_id, row.brand_id, row.environment_scope],
        );
        if (!source.rows[0]) return null;
        return {
          approvedContractId: row.approved_contract_id,
          sourceEnabled: true,
          verifyInboundRequest: createKafkaInboundRequestVerifier(
            row.encrypted_bearer_credential,
            sourceId,
            () => (options.now ?? (() => new Date()))().getTime(),
          ),
        };
      } catch {
        return null;
      }
    },
    async resolveApprovedAnalyticalCollector({ sourceId, connectionRef }) {
      if (!SOURCE_ID.test(sourceId) || !CONNECTION_REF.test(connectionRef)) return null;
      const result = await pool.query<StoredConnection>(
        `SELECT connection.id, connection.source_id, connection.connection_ref,
                connection.organization_id, connection.brand_id, connection.environment_scope,
                connection.collector_base_url, connection.encrypted_bearer_credential,
                connection.approved_contract_id, connection.collector_kind, connection.operation_paths,
                connection.read_plan, connection.analytical_plan, connection.reachability_mode,
                connection.gateway_evidence_id, connection.gateway_attestation, connection.config_revision,
                connection.connection_status, connection.contract_status, connection.preflight_result,
                connection.verified_at, connection.verified_by_user_id
           FROM observability_collector_connections connection
           JOIN data_sources source ON source.id = connection.source_id
          WHERE connection.source_id = $1 AND connection.connection_ref = $2
            AND connection.collector_kind = 'analytical' AND connection.connection_status = 'connected'
            AND connection.contract_status = 'approved' AND connection.preflight_result = 'passed'
            AND source.is_enabled = true AND source.connection_status = 'connected'
            AND source.contract_status = 'approved'
            AND source.organization_id = connection.organization_id
            AND source.brand_id = connection.brand_id
            AND source.environment_scope = connection.environment_scope`,
        [sourceId, connectionRef],
      );
      const row = result.rows[0];
      if (!row) return null;
      try {
        const persisted = parsedAnalyticalStored(row);
        const plan = await analyticalPlanResolver.resolveApprovedAnalyticalPlan({
          sourceId, approvedPlanId: persisted.planReference.approvedPlanId, kind: persisted.planReference.kind,
        });
        if (!plan || plan.kind !== persisted.planReference.kind ||
            (plan.kind === "athena_query" && (!plan.queryString || !plan.workGroup)) ||
            (plan.kind === "s3_manifest" && !plan.prefix)) return null;
        return {
          config: {
            contractVersion: EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION,
            sourceId, approvedContractId: row.approved_contract_id, contractStatus: "approved",
            connectionStatus: "connected", collectorBaseUrl: persisted.baseUrl, operationPaths: persisted.paths,
          },
          authenticatedFetch: createAuthenticatedCollectorFetch({
            collectorBaseUrl: persisted.baseUrl, encryptedBearerCredential: row.encrypted_bearer_credential,
            operationPaths: persisted.paths, dnsResolver: resolver, fetch: fetchImpl,
          }),
          plan,
          configRevision: row.config_revision,
          async materializeApprovedAggregatePage(input) {
            return materializeApprovedAnalyticalAggregatePage(sourceId, row.approved_contract_id, input);
          },
        };
      } catch {
        return null;
      }
    },
  };
}

/**
 * Executes the one fixed, read-only collector preflight path. The caller must
 * explicitly invoke it; no save, router construction, or runner registration
 * makes an outbound request. Both success and failure are auditable.
 */
export async function preflightSecureCollectorConnection(
  sourceId: string,
  actor: ConnectionActor,
  options: SecureCollectorConnectionOptions = {},
): Promise<CollectorConnectionSummary> {
  assertOwner(actor);
  if (!SOURCE_ID.test(sourceId)) throw httpError("sourceId is invalid", 400);
  const pool = options.pool ?? sessionPool as unknown as ConnectionPgPool;
  const now = options.now ?? (() => new Date());
  const analyticalPlanResolver = options.analyticalPlanResolver ?? createPersistentAnalyticalPlanResolver(pool);
  const initial = await pool.query<StoredConnection>(connectionSelect("source_id = $1"), [sourceId]);
  const record = initial.rows[0];
  if (!record) throw httpError("Secure collector connection not found", 404);
  const sourceResult = await pool.query<{
    collection_method: string | null;
    organization_id: string | null;
    brand_id: string | null;
    environment_scope: string | null;
  }>(
    `SELECT collection_method, organization_id, brand_id, environment_scope
       FROM data_sources WHERE id = $1`,
    [sourceId],
  );
  const source = sourceResult.rows[0];
  const collectionMethod = source && typeof source.collection_method === "string" &&
    /^[A-Za-z0-9_.:-]{1,80}$/.test(source.collection_method)
    ? source.collection_method
    : null;
  let passed = false;
  try {
    let baseUrl: string;
    let paths: ApprovedCollectorOperationPaths;
    if (record.collector_kind === "kafka") {
      assertStoredKafka(record);
      baseUrl = normalizedBaseUrl(record.collector_base_url);
      paths = {};
    } else if (record.collector_kind === "analytical") {
      const persisted = parsedAnalyticalStored(record);
      const plan = await analyticalPlanResolver.resolveApprovedAnalyticalPlan({
        sourceId,
        approvedPlanId: persisted.planReference.approvedPlanId,
        kind: persisted.planReference.kind,
      });
      if (!plan || plan.kind !== persisted.planReference.kind ||
          (plan.kind === "athena_query" && (!plan.queryString || !plan.workGroup)) ||
          (plan.kind === "s3_manifest" && !plan.prefix)) {
        throw httpError("Approved analytical plan is unavailable", 409);
      }
      baseUrl = persisted.baseUrl;
      paths = persisted.paths;
    } else {
      const persisted = parsedStored(record);
      baseUrl = persisted.baseUrl;
      paths = persisted.paths;
    }
    if (!collectionMethod || !source ||
        source.organization_id !== record.organization_id ||
        source.brand_id !== record.brand_id ||
        source.environment_scope !== record.environment_scope) {
      throw httpError("Source binding or collection method is unavailable", 409);
    }
    const expected = {
      contractVersion: EXTERNAL_COLLECTOR_TRANSPORT_CONTRACT_VERSION,
      sourceId,
      approvedContractId: record.approved_contract_id,
      collectorKind: record.collector_kind,
      collectionMethod,
      readOnly: true as const,
      approvedOperations: approvedPreflightOperations(record),
    };
    const authenticatedFetch = createAuthenticatedCollectorFetch({
      collectorBaseUrl: baseUrl,
      encryptedBearerCredential: record.encrypted_bearer_credential,
      operationPaths: paths,
      dnsResolver: options.dnsResolver ?? defaultDnsResolver,
        fetch: options.fetch,
      includeFixedPreflight: true,
    });
    const response = await authenticatedFetch(new URL(FIXED_PREFLIGHT_PATH, baseUrl).toString(), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        ...expected,
        operation: "read_only_preflight",
      }),
    });
    if (!response.ok) throw httpError("Collector preflight request was rejected", 409);
    validateCollectorPreflightAttestation(await response.json(), expected);
    passed = true;
  } catch {
    // Do not retain resolver/fetch error text: it can contain endpoint or
    // credential-derived details. The audit records only a bounded outcome.
    passed = false;
  }
  return transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`observability-collector:${sourceId}`]);
    const current = await client.query<StoredConnection>(connectionSelect("source_id = $1 FOR UPDATE"), [sourceId]);
    const row = current.rows[0];
    if (!row) throw httpError("Secure collector connection not found", 404);
    const currentSource = await client.query<{
      collection_method: string | null;
      organization_id: string | null;
      brand_id: string | null;
      environment_scope: string | null;
    }>(
      `SELECT collection_method, organization_id, brand_id, environment_scope
         FROM data_sources WHERE id = $1 FOR SHARE`,
      [sourceId],
    );
    const sourceStillBound = currentSource.rows[0]?.collection_method === collectionMethod &&
      currentSource.rows[0]?.organization_id === row.organization_id &&
      currentSource.rows[0]?.brand_id === row.brand_id &&
      currentSource.rows[0]?.environment_scope === row.environment_scope;
    const unchanged = row.config_revision === record.config_revision;
    const result = passed && unchanged && sourceStillBound ? "passed" : "failed";
    const status: ConnectionStatus = result === "passed" ? "connected" : "error";
    const contract: ContractStatus = result === "passed" ? "approved" : "blocked";
    const updated = await client.query<StoredConnection>(
      `UPDATE observability_collector_connections
          SET connection_status = $2, contract_status = $3, preflight_result = $4,
              verified_at = $5, verified_by_user_id = $6, updated_by_user_id = $6, updated_at = now()
        WHERE id = $1
        RETURNING id, source_id, connection_ref, organization_id, brand_id, environment_scope,
                  collector_base_url, encrypted_bearer_credential, approved_contract_id, collector_kind, operation_paths,
                  read_plan, analytical_plan, reachability_mode, gateway_evidence_id, gateway_attestation, config_revision,
                  connection_status, contract_status, preflight_result, verified_at, verified_by_user_id`,
      [row.id, status, contract, result, now(), actor.userId],
    );
    await client.query(
      `UPDATE data_sources
          SET connection_status = $2, contract_status = $3, is_enabled = $4,
              sanitized_error = CASE WHEN $4 THEN NULL ELSE 'Secure collector preflight did not pass' END,
              updated_at = now()
        WHERE id = $1`,
      [sourceId, status, contract, result === "passed"],
    );
    await client.query(
      `INSERT INTO observability_collector_connection_audits
        (id, connection_id, source_id, actor_user_id, event_type, result, config_revision, verified_at, details)
       VALUES ($1,$2,$3,$4,'preflight',$5,$6,$7,$8::jsonb)`,
      [randomUUID(), row.id, sourceId, actor.userId, result, row.config_revision, now(), JSON.stringify({
        fixedPath: FIXED_PREFLIGHT_PATH, readOnly: true, configurationUnchanged: unchanged,
        sourceBindingUnchanged: sourceStillBound,
        collectorKind: row.collector_kind,
        approvedOperations: approvedPreflightOperations(row),
      })],
    );
    if (!updated.rows[0]) throw httpError("Secure collector connection changed during preflight", 409);
    return summary(updated.rows[0]);
  });
}

export async function getSecureCollectorConnection(
  sourceId: string,
  actor: ConnectionActor,
  options: SecureCollectorConnectionOptions = {},
): Promise<CollectorConnectionSummary | null> {
  assertOwner(actor);
  if (!SOURCE_ID.test(sourceId)) throw httpError("sourceId is invalid", 400);
  const pool = options.pool ?? sessionPool as unknown as ConnectionPgPool;
  const result = await pool.query<StoredConnection>(connectionSelect("source_id = $1"), [sourceId]);
  return result.rows[0] ? summary(result.rows[0]) : null;
}

function routeActor(req: Request): ConnectionActor {
  const userId = (req.user as { id?: unknown } | undefined)?.id;
  if (typeof userId !== "string") throw httpError("Owner access required for secure collector connections", 403);
  return { userId, role: "owner", trusted: true };
}

const secureSettingsSchema = z.object({
  sourceId: z.string().min(1).max(160),
  collectorBaseUrl: z.string().min(1).max(512),
  bearerCredential: z.string().min(8).max(8_000),
  approvedContractId: z.string().min(1).max(160),
  collectorKind: z.enum(["metrics", "kafka", "analytical"]).default("metrics"),
  operationPaths: z.record(z.string()).optional(),
  readPlan: z.record(z.unknown()).optional(),
  analyticalPlan: z.object({
    kind: z.enum(["athena_query", "s3_manifest"]),
    approvedPlanId: z.string().min(1).max(180),
    queryString: z.string().max(8_000).optional(),
    workGroup: z.string().max(128).optional(),
    prefix: z.string().max(512).optional(),
  }).strict().optional(),
  reachability: z.object({
    mode: z.enum(["public", "private_gateway"]),
    gatewayEvidenceId: z.string().max(200).optional(),
    gatewayAttestation: z.string().max(300).optional(),
  }).strict(),
}).strict();

function routeError(res: ExpressResponse, error: unknown): void {
  const status = (error as { status?: number })?.status ?? ((error as { name?: string })?.name === "ZodError" ? 400 : 500);
  // Never expose a fetch/DNS/credential error from the secure settings route.
  res.status(status).json({ error: status >= 500 ? "Secure collector request failed" : (error as Error).message });
}

/** Backend mounts this owner-only router; it has no startup side effects. */
export function createObservabilityConnectionsRouter(
  options: SecureCollectorConnectionOptions = {},
): Router {
  const router = Router();
  router.use(requireOwner);
  router.post("/", async (req, res) => {
    try {
      const connection = await saveSecureCollectorConnection(
        secureSettingsSchema.parse(req.body) as unknown as SaveCollectorConnectionRequest,
        routeActor(req),
        options,
      );
      res.set("Cache-Control", "private, no-store");
      res.status(201).json({ connection });
    } catch (error) { routeError(res, error); }
  });
  router.get("/:sourceId", async (req, res) => {
    try {
      const connection = await getSecureCollectorConnection(req.params.sourceId, routeActor(req), options);
      if (!connection) return res.status(404).json({ error: "Secure collector connection not found" });
      res.set("Cache-Control", "private, no-store");
      res.json({ connection });
    } catch (error) { routeError(res, error); }
  });
  router.post("/:sourceId/preflight", async (req, res) => {
    try {
      const connection = await preflightSecureCollectorConnection(req.params.sourceId, routeActor(req), options);
      res.set("Cache-Control", "private, no-store");
      res.json({ connection });
    } catch (error) { routeError(res, error); }
  });
  return router;
}
