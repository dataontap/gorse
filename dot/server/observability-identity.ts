import { randomUUID } from "node:crypto";
import { sessionPool } from "@shared/db";
import type { ObservabilityScope } from "@shared/observability";

/**
 * Server-side contract for the authenticated principal supplied by routes.
 * Callers must construct this from the authenticated session, never a request
 * body. Identity registration and identity drill-downs are owner operations.
 */
export interface TrustedObservabilityOwner {
  readonly userId: string;
  readonly role: "owner";
  readonly trusted: true;
}

export interface PinnedPgQueryResult<Row extends Record<string, unknown> = Record<string, unknown>> {
  readonly rows: readonly Row[];
  readonly rowCount?: number | null;
}

export interface PinnedPgClient {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<PinnedPgQueryResult<Row>>;
  release(): void;
}

export interface PinnedPgPool {
  connect(): Promise<PinnedPgClient>;
}

export interface CanonicalIdentityReference {
  /** Canonical organization/account, not a value furnished by a source feed. */
  readonly accountId: string;
  readonly userId: string;
  /** `catalog_assignments.id`, the canonical pinned service-line identity. */
  readonly lineAssignmentId: string;
  readonly brandId: string;
  readonly environment: string;
}

export interface RegisterProtectedCrosswalkRequest {
  readonly sourceId: string;
  /**
   * An opaque per-source key (for example `crosswalk:collector-123`). Source
   * user/account IDs are intentionally absent from this contract.
   */
  readonly sourceSubjectReference: string;
  readonly canonical: CanonicalIdentityReference;
  readonly provenance: string;
  readonly verifiedAt: Date | string;
  readonly validUntil: Date | string;
}

export interface RegisterIdentitySourceRequest {
  readonly sourceId: string;
  /**
   * Server-side membership authority configured for this source. It is an
   * authorization namespace, not a browser supplied cohort identifier.
   */
  readonly sourceAuthorizerId: string;
  readonly provenance: string;
}

export type IdentityAttributionState = "verified" | "stale" | "unknown";

export interface ProtectedIdentityAttribution {
  readonly state: IdentityAttributionState;
  readonly sourceId: string;
  readonly sourceSubjectReference: string;
  readonly provenance: string | null;
  readonly verifiedAt: string | null;
  readonly validUntil: string | null;
  readonly staleAt: string | null;
  /** Present only after an owner-protected drill-down. */
  readonly canonical?: {
    readonly accountId: string;
    readonly userId: string;
    readonly lineAssignmentId: string;
    readonly subscriptionId: number;
    readonly brandId: string;
    readonly environment: string;
  };
}

export interface ImmutableMemberFeature {
  readonly key: string;
  readonly count: number;
  readonly ratio?: number;
}

/**
 * This is a consumer reference, not a cohort-definition or execution
 * contract. It contains only a bounded, materialized aggregate feature set.
 */
export interface AuthorizedImmutableMembershipSnapshot {
  readonly snapshotId: string;
  readonly sourceAuthorizerId: string;
  readonly immutable: true;
  /** Confirms a complete immutable snapshot, never a page or sampled subset. */
  readonly complete: true;
  readonly scope: ObservabilityScope;
  readonly capturedAt: Date | string;
  readonly validUntil?: Date | string | null;
  readonly memberCount: number;
  /**
   * Opaque, canonicalized crosswalk references materialized by the
   * membership-owning service. They are used only in a server-side evidence
   * predicate and are never returned by the observability HTTP API.
   */
  readonly protectedSubjectReferences: readonly string[];
  readonly materializedFeatures: readonly ImmutableMemberFeature[];
  readonly provenance: string;
}

/** An authorizer may deliberately retain a large set rather than page it. */
export interface BlockedImmutableMembershipSnapshot {
  readonly blocked: true;
  readonly reason: string;
}

export interface ImmutableMembershipSnapshotAuthorizer {
  /**
   * Implemented by the membership-owning service. Observability has no
   * membership table and receives neither member IDs nor execution authority.
   */
  resolveImmutableSnapshot(input: {
    readonly membershipSnapshotReference: string;
    readonly sourceAuthorizerId: string;
    readonly principal: TrustedObservabilityOwner;
  }): Promise<AuthorizedImmutableMembershipSnapshot | BlockedImmutableMembershipSnapshot | null>;
}

export interface ResolveMembershipSnapshotRequest {
  readonly sourceId: string;
  readonly membershipSnapshotReference: string;
}

export interface ImmutableMembershipConsumerContext {
  readonly snapshotId: string;
  readonly sourceId: string;
  readonly sourceAuthorizerId: string;
  readonly scope: ObservabilityScope;
  readonly capturedAt: string;
  readonly validUntil: string | null;
  readonly memberCount: number;
  /** Server-only query inputs; HTTP routes must omit these protected references. */
  readonly protectedSubjectReferences: readonly string[];
  readonly completeness: "complete";
  readonly materializedFeatures: readonly ImmutableMemberFeature[];
  readonly provenance: string;
  readonly attribution: "verified" | "stale";
  /** Membership ownership is external; this helper cannot execute actions. */
  readonly executionOwnership: "external-only";
}

export interface ObservabilityIdentityOptions {
  readonly pool?: PinnedPgPool;
  readonly now?: () => Date;
}

const defaultPool = sessionPool as unknown as PinnedPgPool;
const OPAQUE_CROSSWALK_REFERENCE = /^crosswalk:[A-Za-z0-9_.-]{1,160}$/;
const OPAQUE_MEMBERSHIP_REFERENCE = /^[A-Za-z0-9_.:-]{1,200}$/;
const AUTHORZER_ID = /^[A-Za-z0-9_.:-]{1,160}$/;

function httpError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function assertOwner(principal: TrustedObservabilityOwner): void {
  if (!principal || principal.role !== "owner" || principal.trusted !== true || !principal.userId) {
    throw httpError("Owner access required for observability identity", 403);
  }
}

function assertText(value: unknown, label: string, max: number): asserts value is string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw httpError(`${label} is invalid`, 400);
  }
}

function toDate(value: Date | string, label: string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw httpError(`${label} is invalid`, 400);
  return date;
}

function asIso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  return date.toISOString();
}

async function pinnedTransaction<T>(
  pool: PinnedPgPool,
  operation: (client: PinnedPgClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const value = await operation(client);
    await client.query("COMMIT");
    return value;
  } catch (caught) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw caught;
  } finally {
    client.release();
  }
}

function validateCrosswalkRequest(request: RegisterProtectedCrosswalkRequest) {
  assertText(request.sourceId, "sourceId", 160);
  if (!OPAQUE_CROSSWALK_REFERENCE.test(request.sourceSubjectReference)) {
    throw httpError("sourceSubjectReference must be a protected opaque crosswalk reference", 400);
  }
  assertText(request.canonical.accountId, "canonical accountId", 160);
  assertText(request.canonical.userId, "canonical userId", 160);
  assertText(request.canonical.lineAssignmentId, "canonical lineAssignmentId", 160);
  assertText(request.canonical.brandId, "canonical brandId", 160);
  assertText(request.canonical.environment, "canonical environment", 80);
  assertText(request.provenance, "provenance", 300);
  const verifiedAt = toDate(request.verifiedAt, "verifiedAt");
  const validUntil = toDate(request.validUntil, "validUntil");
  if (validUntil <= verifiedAt) throw httpError("validUntil must be after verifiedAt", 400);
  return { verifiedAt, validUntil };
}

/**
 * Registers the source-to-membership-authorizer boundary. Routes must call
 * this only behind `requireOwner`; the assertion remains here for non-route
 * server callers too.
 */
export async function registerObservabilityIdentitySource(
  request: RegisterIdentitySourceRequest,
  principal: TrustedObservabilityOwner,
  options: ObservabilityIdentityOptions = {},
): Promise<void> {
  assertOwner(principal);
  assertText(request.sourceId, "sourceId", 160);
  if (!AUTHORZER_ID.test(request.sourceAuthorizerId)) {
    throw httpError("sourceAuthorizerId is invalid", 400);
  }
  assertText(request.provenance, "provenance", 300);
  await pinnedTransaction(options.pool ?? defaultPool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `observability-identity-source:${request.sourceId}`,
    ]);
    const source = await client.query<{ id: string }>(
      `SELECT id
         FROM data_sources
        WHERE id = $1
          AND is_enabled = true
          AND contract_status = 'approved'
        FOR SHARE`,
      [request.sourceId],
    );
    if (!source.rows[0]) throw httpError("Source is unavailable or not approved", 409);
    const existingAuthorizer = await client.query<{ source_authorizer_id: string }>(
      `SELECT source_authorizer_id
         FROM observability_identity_source_authorizers
        WHERE source_id = $1
        FOR UPDATE`,
      [request.sourceId],
    );
    if (existingAuthorizer.rows[0]?.source_authorizer_id !== request.sourceAuthorizerId) {
      const protectedHistory = await client.query<{
        has_crosswalk: boolean;
        has_protected_observation: boolean;
      }>(
        `SELECT
           EXISTS (
             SELECT 1 FROM observability_identity_crosswalks
              WHERE source_id = $1
           ) AS has_crosswalk,
           EXISTS (
             SELECT 1 FROM observability_observations
              WHERE source_id = $1
                AND protected_subject_reference IS NOT NULL
           ) AS has_protected_observation`,
        [request.sourceId],
      );
      const history = protectedHistory.rows[0];
      if (history?.has_crosswalk || history?.has_protected_observation) {
        throw httpError(
          "Source membership authorizer is immutable after protected identity or observation history; register a new source",
          409,
        );
      }
    }
    await client.query(
      `INSERT INTO observability_identity_source_authorizers
         (source_id, source_authorizer_id, provenance, registered_by_user_id)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (source_id) DO UPDATE
         SET source_authorizer_id = EXCLUDED.source_authorizer_id,
             provenance = EXCLUDED.provenance,
             registered_by_user_id = EXCLUDED.registered_by_user_id,
             registered_at = now(),
             disabled_at = NULL`,
      [request.sourceId, request.sourceAuthorizerId, request.provenance, principal.userId],
    );
  });
}

/**
 * Verifies all ownership edges while a single pooled client is pinned:
 * source -> source scope/authorizer -> brand/account, and canonical
 * assignment -> subscription -> user -> brand-scoped plan. In particular,
 * there is no source-provided `userId` in this API or SQL predicate.
 */
export async function registerProtectedIdentityCrosswalk(
  request: RegisterProtectedCrosswalkRequest,
  principal: TrustedObservabilityOwner,
  options: ObservabilityIdentityOptions = {},
): Promise<ProtectedIdentityAttribution> {
  assertOwner(principal);
  const { verifiedAt, validUntil } = validateCrosswalkRequest(request);
  const now = (options.now ?? (() => new Date()))();
  return pinnedTransaction(options.pool ?? defaultPool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `observability-identity-source:${request.sourceId}`,
    ]);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `observability-identity-crosswalk:${request.sourceId}:${request.sourceSubjectReference}`,
    ]);
    const verified = await client.query<{
      source_authorizer_id: string;
      subscription_id: number;
    }>(
      `SELECT authorizer.source_authorizer_id, assignment.subscription_id
         FROM data_sources source
         JOIN observability_identity_source_authorizers authorizer
           ON authorizer.source_id = source.id AND authorizer.disabled_at IS NULL
         JOIN organizations account ON account.id = $2
         JOIN brands brand ON brand.id = $5 AND brand.organization_id = account.id
         JOIN users canonical_user ON canonical_user.id = $3 AND canonical_user.enabled = true
         JOIN catalog_assignments assignment
           ON assignment.id = $4
          AND assignment.user_id = canonical_user.id
          AND assignment.subscription_id IS NOT NULL
          AND assignment.line_key IS NOT NULL
          AND assignment.status IN ('active','suspended')
         JOIN user_subscriptions subscription
           ON subscription.id = assignment.subscription_id
          AND subscription.user_id = canonical_user.id
         JOIN plans plan
           ON plan.id = assignment.plan_id AND plan.brand_id = brand.id
         JOIN catalog_external_bindings binding
           ON binding.technical_revision_id = assignment.technical_revision_id
          AND binding.brand_id = brand.id
          AND binding.environment = $6
          AND binding.status = 'active'
        WHERE source.id = $1
          AND source.is_enabled = true
          AND source.contract_status = 'approved'
          AND source.organization_id = account.id
          AND source.brand_id = brand.id
          AND source.environment_scope = $6
        FOR SHARE`,
      [
        request.sourceId,
        request.canonical.accountId,
        request.canonical.userId,
        request.canonical.lineAssignmentId,
        request.canonical.brandId,
        request.canonical.environment,
      ],
    );
    const canonical = verified.rows[0];
    if (!canonical) {
      throw httpError("Canonical account, user, line, brand, environment, and approved source must match", 409);
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO observability_identity_crosswalks
         (id, source_id, source_subject_reference, source_authorizer_id,
          canonical_account_id, canonical_user_id, canonical_line_assignment_id,
          canonical_subscription_id, canonical_brand_id, environment,
          attribution_status, provenance, verified_at, valid_until, registered_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'verified',$11,$12,$13,$14)
       ON CONFLICT (source_id, source_subject_reference) DO NOTHING
       RETURNING id`,
      [
        randomUUID(), request.sourceId, request.sourceSubjectReference, canonical.source_authorizer_id,
        request.canonical.accountId, request.canonical.userId, request.canonical.lineAssignmentId,
        canonical.subscription_id, request.canonical.brandId, request.canonical.environment,
        request.provenance, verifiedAt, validUntil, principal.userId,
      ],
    );
    if (!inserted.rows[0]) {
      const existing = await client.query<Record<string, unknown>>(
        `SELECT canonical_account_id, canonical_user_id, canonical_line_assignment_id,
                canonical_subscription_id, canonical_brand_id, environment, source_authorizer_id,
                provenance, verified_at, valid_until
           FROM observability_identity_crosswalks
          WHERE source_id = $1 AND source_subject_reference = $2
          FOR SHARE`,
        [request.sourceId, request.sourceSubjectReference],
      );
      const row = existing.rows[0];
      if (!row ||
          row.canonical_account_id !== request.canonical.accountId ||
          row.canonical_user_id !== request.canonical.userId ||
          row.canonical_line_assignment_id !== request.canonical.lineAssignmentId ||
          Number(row.canonical_subscription_id) !== Number(canonical.subscription_id) ||
          row.canonical_brand_id !== request.canonical.brandId ||
          row.environment !== request.canonical.environment ||
          row.source_authorizer_id !== canonical.source_authorizer_id) {
        throw httpError("Protected identity reference is already bound to a different canonical identity", 409);
      }
    }
    return {
      state: validUntil <= now ? "stale" : "verified",
      sourceId: request.sourceId,
      sourceSubjectReference: request.sourceSubjectReference,
      provenance: request.provenance,
      verifiedAt: verifiedAt.toISOString(),
      validUntil: validUntil.toISOString(),
      staleAt: validUntil.toISOString(),
      canonical: {
        accountId: request.canonical.accountId,
        userId: request.canonical.userId,
        lineAssignmentId: request.canonical.lineAssignmentId,
        subscriptionId: Number(canonical.subscription_id),
        brandId: request.canonical.brandId,
        environment: request.canonical.environment,
      },
    };
  });
}

/** Owner-only drill-down. Missing mappings are deliberately explicit unknowns. */
export async function drillDownProtectedIdentityAttribution(
  sourceId: string,
  sourceSubjectReference: string,
  principal: TrustedObservabilityOwner,
  options: ObservabilityIdentityOptions = {},
): Promise<ProtectedIdentityAttribution> {
  assertOwner(principal);
  assertText(sourceId, "sourceId", 160);
  if (!OPAQUE_CROSSWALK_REFERENCE.test(sourceSubjectReference)) {
    throw httpError("sourceSubjectReference must be a protected opaque crosswalk reference", 400);
  }
  const now = (options.now ?? (() => new Date()))();
  return pinnedTransaction(options.pool ?? defaultPool, async (client) => {
    const found = await client.query<Record<string, unknown>>(
      `SELECT source_id, source_subject_reference, canonical_account_id, canonical_user_id,
              canonical_line_assignment_id, canonical_subscription_id, canonical_brand_id,
              environment, attribution_status, provenance, verified_at, valid_until
         FROM observability_identity_crosswalks
        WHERE source_id = $1 AND source_subject_reference = $2
        FOR SHARE`,
      [sourceId, sourceSubjectReference],
    );
    const row = found.rows[0];
    if (!row) {
      return {
        state: "unknown", sourceId, sourceSubjectReference, provenance: null,
        verifiedAt: null, validUntil: null, staleAt: null,
      };
    }
    const stale = row.attribution_status !== "verified" || new Date(String(row.valid_until)) <= now;
    return {
      state: stale ? "stale" : "verified",
      sourceId,
      sourceSubjectReference,
      provenance: String(row.provenance),
      verifiedAt: asIso(row.verified_at),
      validUntil: asIso(row.valid_until),
      staleAt: asIso(row.valid_until),
      canonical: {
        accountId: String(row.canonical_account_id),
        userId: String(row.canonical_user_id),
        lineAssignmentId: String(row.canonical_line_assignment_id),
        subscriptionId: Number(row.canonical_subscription_id),
        brandId: String(row.canonical_brand_id),
        environment: String(row.environment),
      },
    };
  });
}

function assertMembershipSnapshot(snapshot: AuthorizedImmutableMembershipSnapshot): void {
  if (!snapshot || snapshot.immutable !== true || snapshot.complete !== true) {
    throw httpError("Membership snapshot is not immutable and complete", 409);
  }
  assertText(snapshot.snapshotId, "membership snapshotId", 200);
  assertText(snapshot.provenance, "membership provenance", 300);
  if (!Number.isInteger(snapshot.memberCount) || snapshot.memberCount < 0 || snapshot.memberCount > 5_000) {
    throw httpError("Membership snapshot memberCount exceeds the materialized consumer bound", 409);
  }
  const protectedReferences = snapshot.protectedSubjectReferences;
  if (!Array.isArray(protectedReferences) ||
      protectedReferences.length > 5_000 ||
      protectedReferences.some((reference) => !OPAQUE_CROSSWALK_REFERENCE.test(reference)) ||
      new Set(protectedReferences).size !== protectedReferences.length) {
    throw httpError("Membership snapshot protected subject references are invalid", 409);
  }
  if (snapshot.memberCount !== protectedReferences.length) {
    throw httpError("Membership snapshot memberCount must equal its protected subject reference count", 409);
  }
  if (!Array.isArray(snapshot.materializedFeatures) || snapshot.materializedFeatures.length > 32) {
    throw httpError("Membership snapshot materializedFeatures exceeds the consumer bound", 409);
  }
  for (const feature of snapshot.materializedFeatures) {
    assertText(feature?.key, "membership feature key", 80);
    if (!Number.isInteger(feature.count) || feature.count < 0 || feature.count > snapshot.memberCount) {
      throw httpError("Membership snapshot feature count is invalid", 409);
    }
    if (feature.ratio !== undefined && (!Number.isFinite(feature.ratio) || feature.ratio < 0 || feature.ratio > 1)) {
      throw httpError("Membership snapshot feature ratio is invalid", 409);
    }
  }
}

function assertSnapshotScope(snapshot: AuthorizedImmutableMembershipSnapshot, source: Record<string, unknown>): void {
  const scope = snapshot.scope ?? {};
  if (
    scope.organizationId !== source.organization_id ||
    scope.brandId !== source.brand_id ||
    scope.environment !== source.environment_scope
  ) {
    throw httpError("Immutable membership snapshot scope is outside its source authorizer scope", 403);
  }
}

/**
 * Resolves a bounded immutable membership aggregate from the membership-owning
 * service. This does not accept cohort IDs, member IDs, policies, or action
 * commands; an opaque snapshot reference is useful only to the injected,
 * source-scoped server authorizer.
 */
export async function resolveImmutableMembershipSnapshotConsumer(
  request: ResolveMembershipSnapshotRequest,
  principal: TrustedObservabilityOwner,
  authorizer: ImmutableMembershipSnapshotAuthorizer,
  options: ObservabilityIdentityOptions = {},
): Promise<ImmutableMembershipConsumerContext> {
  assertOwner(principal);
  assertText(request?.sourceId, "sourceId", 160);
  if (
    !OPAQUE_MEMBERSHIP_REFERENCE.test(request?.membershipSnapshotReference) ||
    request.membershipSnapshotReference.startsWith("cohort:")
  ) {
    throw httpError("Opaque cohort access is not accepted; use an immutable membership snapshot authorizer", 400);
  }
  if (!authorizer || typeof authorizer.resolveImmutableSnapshot !== "function") {
    throw httpError("A trusted server-side membership authorizer is required", 403);
  }
  const source = await pinnedTransaction(options.pool ?? defaultPool, async (client) => {
    const result = await client.query<Record<string, unknown>>(
      `SELECT source.id, source.organization_id, source.brand_id, source.environment_scope,
              configured.source_authorizer_id
         FROM data_sources source
         JOIN observability_identity_source_authorizers configured
           ON configured.source_id = source.id AND configured.disabled_at IS NULL
        WHERE source.id = $1
          AND source.is_enabled = true
          AND source.contract_status = 'approved'
          AND source.organization_id IS NOT NULL
          AND source.brand_id IS NOT NULL
          AND source.environment_scope IS NOT NULL
        FOR SHARE`,
      [request.sourceId],
    );
    if (!result.rows[0]) throw httpError("Source is unavailable, unscoped, or has no trusted membership authorizer", 409);
    return result.rows[0];
  });
  const sourceAuthorizerId = String(source.source_authorizer_id);
  const snapshot = await authorizer.resolveImmutableSnapshot({
    membershipSnapshotReference: request.membershipSnapshotReference,
    sourceAuthorizerId,
    principal,
  });
  if (snapshot && "blocked" in snapshot) {
    throw httpError("Immutable membership snapshot is blocked by its authorizer", 409);
  }
  if (!snapshot || snapshot.sourceAuthorizerId !== sourceAuthorizerId) {
    throw httpError("Immutable membership snapshot is not authorized for this source", 403);
  }
  assertMembershipSnapshot(snapshot);
  assertSnapshotScope(snapshot, source);
  const capturedAt = toDate(snapshot.capturedAt, "membership capturedAt");
  const validUntil = snapshot.validUntil == null ? null : toDate(snapshot.validUntil, "membership validUntil");
  const now = (options.now ?? (() => new Date()))();
  const materializedFeatures = snapshot.materializedFeatures.map((feature) => Object.freeze({
    key: feature.key,
    count: feature.count,
    ...(feature.ratio === undefined ? {} : { ratio: feature.ratio }),
  }));
  return Object.freeze({
    snapshotId: snapshot.snapshotId,
    sourceId: request.sourceId,
    sourceAuthorizerId,
    scope: Object.freeze({ ...snapshot.scope }),
    capturedAt: capturedAt.toISOString(),
    validUntil: validUntil?.toISOString() ?? null,
    memberCount: snapshot.memberCount,
    protectedSubjectReferences: Object.freeze([...snapshot.protectedSubjectReferences]),
    completeness: "complete" as const,
    materializedFeatures: Object.freeze(materializedFeatures),
    provenance: snapshot.provenance,
    attribution: validUntil && validUntil <= now ? "stale" as const : "verified" as const,
    executionOwnership: "external-only" as const,
  });
}