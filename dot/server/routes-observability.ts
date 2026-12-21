import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { getEffectiveRole, requireAdmin, requireOwner, requireStaff } from "./middleware/auth";
import {
  OBSERVABILITY_DIMENSIONS, dimensionFilterSchema, evidenceRequestSchema,
  observabilityScopeSchema, observabilityWindowSchema,
} from "@shared/observability";
import {
  buildEvidenceSnapshot, compareEvidence, getEvidenceSnapshot,
  isObservabilityEnabled, listObservabilitySources, publicSource, runApprovedCollection,
} from "./observability";
import {
  drillDownProtectedIdentityAttribution,
  registerObservabilityIdentitySource,
  registerProtectedIdentityCrosswalk,
  resolveImmutableMembershipSnapshotConsumer,
  type ImmutableMembershipSnapshotAuthorizer,
  type TrustedObservabilityOwner,
} from "./observability-identity";
import { sessionPool } from "@shared/db";
import { REGISTERED_OBSERVABILITY_DIMENSIONS } from "@shared/observability-dimensions";

export const observabilityRouter = Router();
let membershipSnapshotAuthorizer: ImmutableMembershipSnapshotAuthorizer | null = null;
/** Server-only composition seam for the membership-owning service. */
export function configureObservabilityMembershipSnapshotAuthorizer(authorizer: ImmutableMembershipSnapshotAuthorizer | null): void {
  membershipSnapshotAuthorizer = authorizer;
}
function trustedOwner(req: Request): TrustedObservabilityOwner {
  if (getEffectiveRole(req) !== "owner" || !(req.user as any)?.id) {
    throw Object.assign(new Error("Owner access required"), { status: 403 });
  }
  return { userId: (req.user as any).id, role: "owner", trusted: true };
}
const scopeInputSchema = observabilityScopeSchema.extend({
  organizationId: z.string().uuid().optional(),
  brandId: z.string().uuid().optional(),
});

function disabled(_req: Request, res: Response, next: () => void) {
  if (!isObservabilityEnabled()) {
    return res.status(503).json({ error: "Observability is disabled by OBSERVABILITY_ENABLED" });
  }
  next();
}

/** Global is the caller's permitted scope, never an authorization bypass. */
async function authorizedScope(req: Request, candidate: unknown) {
  const requested = scopeInputSchema.parse(candidate ?? {});
  const role = getEffectiveRole(req);
  if (requested.brandId) {
    const brand = await sessionPool.query("SELECT organization_id FROM brands WHERE id = $1 LIMIT 1", [requested.brandId]);
    if (!brand.rows[0]) throw Object.assign(new Error("Brand not found"), { status: 404 });
    if (requested.organizationId && brand.rows[0].organization_id !== requested.organizationId) {
      throw Object.assign(new Error("Brand does not belong to the requested organization"), { status: 400 });
    }
  }
  if (role === "owner") return requested;
  if (role !== "admin" && role !== "agent") throw Object.assign(new Error("Operational staff access required"), { status: 403 });
  const organizationId = (req.user as any)?.organizationId;
  if (!organizationId) throw Object.assign(new Error("Admin account has no organization scope"), { status: 403 });
  if (requested.organizationId && requested.organizationId !== organizationId) {
    throw Object.assign(new Error("Organization is outside your authorized scope"), { status: 403 });
  }
  if (requested.brandId) {
    const brand = await sessionPool.query("SELECT organization_id FROM brands WHERE id = $1 LIMIT 1", [requested.brandId]);
    if (brand.rows[0].organization_id !== organizationId) {
      throw Object.assign(new Error("Brand is outside your authorized scope"), { status: 403 });
    }
  }
  return { ...requested, organizationId };
}

function error(res: Response, caught: unknown) {
  const status = (caught as any)?.status ?? ((caught as any)?.name === "ZodError" ? 400 : 500);
  const message = status >= 500 ? "Observability request failed" : (caught as Error).message;
  res.status(status).json({ error: message });
}
async function authorizeBaseline(req: Request, baselineEvidenceId: string | undefined): Promise<void> {
  if (!baselineEvidenceId) return;
  const baseline = await getEvidenceSnapshot(baselineEvidenceId);
  if (!baseline) throw Object.assign(new Error("Baseline evidence snapshot not found"), { status: 404 });
  if (baseline.restrictedConsumerContext && getEffectiveRole(req) !== "owner") {
    throw Object.assign(new Error("Owner access required for restricted baseline evidence"), { status: 403 });
  }
  const permitted = await authorizedScope(req, baseline.scope);
  if (getEffectiveRole(req) !== "owner" && baseline.scope.organizationId !== permitted.organizationId) {
    throw Object.assign(new Error("Baseline evidence is outside your authorized scope"), { status: 403 });
  }
}
function assertCanonicalIdentityScopeAccess(req: Request, request: { canonicalScope?: unknown }) {
  if (request.canonicalScope && getEffectiveRole(req) !== "owner") {
    throw Object.assign(new Error("Owner access required for canonical identity evidence scope"), { status: 403 });
  }
}

observabilityRouter.use(disabled);
observabilityRouter.use(requireStaff);

observabilityRouter.get("/status", async (req, res) => {
  try {
    const scope = await authorizedScope(req, req.query);
    const sources = await listObservabilitySources(scope);
    const connectionCounts = sources.reduce<Record<string, number>>((counts, source) => {
      counts[source.connectionStatus] = (counts[source.connectionStatus] ?? 0) + 1;
      return counts;
    }, {});
    res.set("Cache-Control", "private, no-store");
    res.json({
      enabled: true, evidenceVersion: "1.0", scope,
      sourceCount: sources.length, connectionCounts,
      capabilities: {
        observations: "aggregate-only", segments: "observational", reports: "owner-protected",
        migrationContext: getEffectiveRole(req) === "owner" ? "owner-consumer-contract-only" : "not-authorized",
      },
    });
  } catch (caught) { error(res, caught); }
});

observabilityRouter.get("/dimensions", (_req, res) => {
  res.set("Cache-Control", "private, no-store");
  res.json({
    dimensions: OBSERVABILITY_DIMENSIONS,
    definitions: REGISTERED_OBSERVABILITY_DIMENSIONS,
    operators: ["eq", "in", "gt", "gte", "lt", "lte", "is"],
    unknownBucket: "unknown",
    staleBucket: "stale",
    deviceOs: "Only verified service-device telemetry is eligible; browser OS is excluded.",
  });
});

// Scope options are sourced from permitted operational registry metadata only.
// In particular this is not the legacy global user/organization scope feed and
// never exposes canonical identities or protected crosswalks.
observabilityRouter.get("/scope-options", async (req, res) => {
  try {
    const scope = await authorizedScope(req, req.query);
    const rows = await sessionPool.query(
      `SELECT DISTINCT source.organization_id, source.brand_id, source.environment_scope,
              organization.name AS organization_name, brand.name AS brand_name
         FROM data_sources source
         LEFT JOIN organizations organization ON organization.id = source.organization_id
         LEFT JOIN brands brand ON brand.id = source.brand_id
        WHERE ($1::varchar IS NULL OR source.organization_id = $1)
          AND ($2::varchar IS NULL OR source.brand_id = $2)
          AND (COALESCE(source.restricted_source, false) = false OR $3::boolean = true)
        ORDER BY source.organization_id NULLS LAST, source.brand_id NULLS LAST, source.environment_scope NULLS LAST
        LIMIT 500`,
      [scope.organizationId ?? null, scope.brandId ?? null, getEffectiveRole(req) === "owner"],
    );
    res.set("Cache-Control", "private, no-store");
    res.json({
      scope,
      organizations: [...new Map(rows.rows.filter((row: any) => row.organization_id).map((row: any) => [
        row.organization_id, { id: row.organization_id, name: row.organization_name ?? "Authorized organization" },
      ])).values()],
      brands: [...new Map(rows.rows.filter((row: any) => row.brand_id).map((row: any) => [
        row.brand_id, { id: row.brand_id, name: row.brand_name ?? "Authorized brand", organizationId: row.organization_id },
      ])).values()],
      environments: [...new Set(rows.rows.map((row: any) => row.environment_scope).filter(Boolean))],
    });
  } catch (caught) { error(res, caught); }
});

observabilityRouter.get("/sources", async (req, res) => {
  try {
    const scope = await authorizedScope(req, req.query);
    res.set("Cache-Control", "private, no-store");
    const owner = getEffectiveRole(req) === "owner";
    const sources = await listObservabilitySources(scope, owner);
    res.json({
      sources: owner ? sources : sources.map(({ ownerUserId: _owner, sanitizedError: _error, upstreamFeedId: _upstream, ...safe }) => ({
        ...safe, detailsRestricted: true,
      })),
      scope,
    });
  } catch (caught) { error(res, caught); }
});

// Metadata-only registry editing. Credentials, endpoints, and raw errors are
// intentionally not accepted on this API; connection management is separate.
const sourceUpdateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  provider: z.string().max(120).nullable().optional(),
  sourcePurpose: z.string().max(300).nullable().optional(),
  environmentScope: z.string().max(80).nullable().optional(),
  brandId: z.string().uuid().nullable().optional(),
  organizationId: z.string().uuid().nullable().optional(),
  ownerUserId: z.string().uuid().nullable().optional(),
  collectionMethod: z.enum(["push", "poll", "collector_bridge", "checkpointed_consumer", "reference"]).optional(),
  upstreamFeedId: z.string().min(1).max(160).nullable().optional(),
  upstreamSignalId: z.string().min(1).max(160).nullable().optional(),
  restrictedSource: z.boolean().optional(),
  signalFamilies: z.array(z.string().min(1).max(80)).max(30).optional(),
  freshnessSlaSeconds: z.number().int().min(1).max(2592000).nullable().optional(),
  connectionStatus: z.enum(["unverified", "blocked", "connected", "error", "disconnected"]).optional(),
  contractStatus: z.enum(["blocked", "pending", "approved", "deprecated"]).optional(),
  isEnabled: z.boolean().optional(),
}).strict();

const sourceCreateSchema = sourceUpdateSchema.extend({
  name: z.string().min(1).max(200),
  sourceType: z.enum(["http_post", "http_stream", "mcp_framework", "webhook", "api_poll", "mqtt", "kafka"]),
  organizationId: z.string().uuid(),
  provider: z.string().min(1).max(120),
  sourcePurpose: z.string().min(1).max(300),
  collectionMethod: z.enum(["push", "poll", "collector_bridge", "checkpointed_consumer", "reference"]),
}).strict();

observabilityRouter.post("/sources", requireOwner, async (req, res) => {
  try {
    const body = sourceCreateSchema.parse(req.body);
    if (body.contractStatus === "approved" || body.connectionStatus === "connected") {
      return res.status(409).json({ error: "Only the secure connection preflight may approve or connect a source" });
    }
    const scope = await authorizedScope(req, body);
    if (body.brandId) {
      const brand = await sessionPool.query("SELECT organization_id FROM brands WHERE id = $1 LIMIT 1", [body.brandId]);
      if (!brand.rows[0] || brand.rows[0].organization_id !== scope.organizationId) {
        return res.status(400).json({ error: "brandId must belong to organizationId" });
      }
    }
    const inserted = await sessionPool.query(
      `INSERT INTO data_sources
       (name, source_type, organization_id, description, provider, source_purpose, environment_scope,
         brand_id, owner_user_id, collection_method, upstream_feed_id, upstream_signal_id, restricted_source, signal_families, connection_status, contract_status, is_enabled, created_by, freshness_sla_seconds, observability_managed)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19,true)
       RETURNING id, name, description, source_type, organization_id, brand_id, provider, source_purpose,
         environment_scope, owner_user_id, collection_method, upstream_feed_id, upstream_signal_id, restricted_source, signal_families, connection_status, contract_status,
        freshness_seconds, freshness_sla_seconds, completeness, lag_seconds, last_successful_collection_at, sanitized_error, is_enabled, status`,
      [
        body.name, body.sourceType, scope.organizationId, body.description ?? null, body.provider, body.sourcePurpose,
        body.environmentScope ?? null, body.brandId ?? null, body.ownerUserId ?? null, body.collectionMethod,
         body.upstreamFeedId ?? null, body.upstreamSignalId ?? null, body.restrictedSource ?? false, JSON.stringify(body.signalFamilies ?? []), body.connectionStatus ?? "unverified",
         body.contractStatus ?? "blocked", body.isEnabled ?? true, (req.user as any).id, body.freshnessSlaSeconds ?? null,
      ],
    );
    res.status(201).json({ source: publicSource(inserted.rows[0]) });
  } catch (caught) { error(res, caught); }
});

observabilityRouter.patch("/sources/:id", requireOwner, async (req, res) => {
  try {
    const body = sourceUpdateSchema.parse(req.body);
    if (body.contractStatus === "approved" || body.connectionStatus === "connected") {
      return res.status(409).json({ error: "Only the secure connection preflight may approve or connect a source" });
    }
    if (body.organizationId || body.brandId) await authorizedScope(req, body);
    const immutableFields: Record<string, string> = {
      organizationId: "organization_id", brandId: "brand_id", environmentScope: "environment_scope",
      upstreamFeedId: "upstream_feed_id", upstreamSignalId: "upstream_signal_id", collectionMethod: "collection_method",
    };
    const bindingValues: unknown[] = [req.params.id];
    const bindingChanges = Object.entries(immutableFields).flatMap(([key, column]) => {
      const value = body[key as keyof typeof body];
      if (value === undefined) return [];
      bindingValues.push(value);
      return [`source.${column} IS DISTINCT FROM $${bindingValues.length}`];
    });
    if (body.restrictedSource === false) bindingChanges.push("source.restricted_source IS TRUE");
    if (bindingChanges.length) {
      const observed = await sessionPool.query(
        `/* immutable_source_metadata */
         SELECT 1 FROM data_sources source WHERE source.id = $1
           AND (${bindingChanges.join(" OR ")})
           AND (
             EXISTS (SELECT 1 FROM observability_observations WHERE source_id = source.id)
             OR EXISTS (SELECT 1 FROM observability_collector_connections WHERE source_id = source.id)
             OR EXISTS (SELECT 1 FROM observability_identity_source_authorizers WHERE source_id = source.id)
             OR EXISTS (SELECT 1 FROM observability_identity_crosswalks WHERE source_id = source.id)
             OR EXISTS (SELECT 1 FROM observability_collection_jobs WHERE source_id = source.id)
             OR EXISTS (SELECT 1 FROM observability_collector_events WHERE source_id = source.id)
           )`, bindingValues,
      );
      if (observed.rows[0]) {
        return res.status(409).json({ error: "Source scope, collection method, and protected provenance cannot change after a connection or history exists; register a replacement source" });
      }
    }
    const keys: Record<string, string> = {
      name: "name", description: "description", provider: "provider", sourcePurpose: "source_purpose",
      environmentScope: "environment_scope", brandId: "brand_id", organizationId: "organization_id",
      ownerUserId: "owner_user_id", collectionMethod: "collection_method", signalFamilies: "signal_families",
       upstreamFeedId: "upstream_feed_id", upstreamSignalId: "upstream_signal_id", restrictedSource: "restricted_source",
      connectionStatus: "connection_status", contractStatus: "contract_status", isEnabled: "is_enabled",
      freshnessSlaSeconds: "freshness_sla_seconds",
    };
    const values: unknown[] = [];
    const sets = Object.entries(body).map(([key, value]) => {
      values.push(key === "signalFamilies" ? JSON.stringify(value) : value);
      const column = keys[key];
      return `${column} = $${values.length}${key === "signalFamilies" ? "::jsonb" : ""}`;
    });
    if (!sets.length) return res.status(400).json({ error: "No editable source metadata supplied" });
    values.push(req.params.id);
    const updated = await sessionPool.query(
      `UPDATE data_sources SET ${sets.join(", ")}, updated_at = NOW() WHERE id = $${values.length}
       RETURNING id, name, description, source_type, organization_id, brand_id, provider, source_purpose,
        environment_scope, owner_user_id, collection_method, upstream_feed_id, upstream_signal_id, signal_families, connection_status,
       contract_status, freshness_seconds, freshness_sla_seconds, completeness, lag_seconds, last_successful_collection_at,
       sanitized_error, is_enabled, status`,
      values,
    );
    if (!updated.rows[0]) return res.status(404).json({ error: "Data source not found" });
    res.json({ source: publicSource(updated.rows[0]) });
  } catch (caught) { error(res, caught); }
});

// A collection run uses only a server-registered, preflight-approved adapter.
// It never accepts a vendor URL, query, or credential from the browser.
observabilityRouter.post("/sources/:id/collect", requireOwner, async (req, res) => {
  try {
    const sourceId = z.string().uuid().parse(req.params.id);
    const result = await runApprovedCollection(sourceId);
    res.set("Cache-Control", "private, no-store");
    res.json({ sourceId, ...result });
  } catch (caught) { error(res, caught); }
});

const identitySourceSchema = z.object({
  sourceId: z.string().uuid(),
  sourceAuthorizerId: z.string().min(1).max(160),
  provenance: z.string().min(1).max(300),
}).strict();
const identityCrosswalkSchema = z.object({
  sourceId: z.string().uuid(),
  sourceSubjectReference: z.string().min(1).max(180),
  canonical: z.object({
    accountId: z.string().uuid(), userId: z.string().uuid(), lineAssignmentId: z.string().uuid(),
    brandId: z.string().uuid(), environment: z.string().min(1).max(80),
  }).strict(),
  provenance: z.string().min(1).max(300),
  verifiedAt: z.coerce.date(),
  validUntil: z.coerce.date(),
}).strict();
// Canonical crosswalks are an owner-only protected identity surface. They are
// never joined into ordinary aggregate evidence or operational staff queries.
observabilityRouter.post("/identity/sources", requireOwner, async (req, res) => {
  try {
    await registerObservabilityIdentitySource(identitySourceSchema.parse(req.body), trustedOwner(req));
    res.status(204).end();
  } catch (caught) { error(res, caught); }
});
observabilityRouter.post("/identity/crosswalks", requireOwner, async (req, res) => {
  try {
    const attribution = await registerProtectedIdentityCrosswalk(identityCrosswalkSchema.parse(req.body), trustedOwner(req));
    res.set("Cache-Control", "private, no-store");
    res.status(201).json({ attribution });
  } catch (caught) { error(res, caught); }
});
observabilityRouter.get("/identity/crosswalks/:sourceId/:sourceSubjectReference", requireOwner, async (req, res) => {
  try {
    const sourceId = z.string().uuid().parse(req.params.sourceId);
    const reference = z.string().min(1).max(180).parse(req.params.sourceSubjectReference);
    const attribution = await drillDownProtectedIdentityAttribution(sourceId, reference, trustedOwner(req));
    res.set("Cache-Control", "private, no-store");
    res.json({ attribution });
  } catch (caught) { error(res, caught); }
});

const segmentBodySchema = z.object({
  name: z.string().min(1).max(160),
  description: z.string().max(2000).optional().nullable(),
  scope: scopeInputSchema.default({}),
  filters: z.array(dimensionFilterSchema).max(12),
}).strict();

observabilityRouter.get("/segments", async (req, res) => {
  try {
    const scope = await authorizedScope(req, req.query);
    const rows = await sessionPool.query(
      `SELECT id, name, description, organization_id AS "organizationId", brand_id AS "brandId", environment,
              filters, created_by_user_id AS "createdByUserId", created_at AS "createdAt", updated_at AS "updatedAt"
         FROM observability_segments
        WHERE ($1::varchar IS NULL OR organization_id = $1) AND ($2::varchar IS NULL OR brand_id = $2)
          AND ($3::text IS NULL OR environment = $3)
        ORDER BY updated_at DESC LIMIT 200`,
      [scope.organizationId ?? null, scope.brandId ?? null, scope.environment ?? null],
    );
    res.json({ segments: rows.rows, scope });
  } catch (caught) { error(res, caught); }
});

observabilityRouter.post("/segments", async (req, res) => {
  try {
    const body = segmentBodySchema.parse(req.body);
    const scope = await authorizedScope(req, body.scope);
    const actorUserId = (req.user as any).id;
    const created = await sessionPool.query(
      `INSERT INTO observability_segments (name, description, organization_id, brand_id, filters, created_by_user_id, environment)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)
       RETURNING id, name, description, organization_id AS "organizationId", brand_id AS "brandId", environment, filters,
                 created_by_user_id AS "createdByUserId", created_at AS "createdAt", updated_at AS "updatedAt"`,
      [body.name, body.description ?? null, scope.organizationId ?? null, scope.brandId ?? null, JSON.stringify(body.filters), actorUserId, scope.environment ?? null],
    );
    res.status(201).json({ segment: created.rows[0] });
  } catch (caught) { error(res, caught); }
});

const comparisonSchema = z.object({
  left: evidenceRequestSchema,
  right: evidenceRequestSchema,
}).strict();
observabilityRouter.post("/comparisons", async (req, res) => {
  try {
    const body = comparisonSchema.parse(req.body);
    assertCanonicalIdentityScopeAccess(req, body.left);
    assertCanonicalIdentityScopeAccess(req, body.right);
    const [leftScope, rightScope] = await Promise.all([authorizedScope(req, body.left.scope), authorizedScope(req, body.right.scope)]);
    await Promise.all([authorizeBaseline(req, body.left.baselineEvidenceId), authorizeBaseline(req, body.right.baselineEvidenceId)]);
    const actorUserId = (req.user as any).id;
    res.set("Cache-Control", "private, no-store");
    res.json(await compareEvidence(
      { ...body.left, scope: leftScope }, { ...body.right, scope: rightScope }, actorUserId,
      getEffectiveRole(req) === "owner",
    ));
  } catch (caught) { error(res, caught); }
});

observabilityRouter.post("/evidence", async (req, res) => {
  try {
    const body = evidenceRequestSchema.parse(req.body);
    assertCanonicalIdentityScopeAccess(req, body);
    const scope = await authorizedScope(req, body.scope);
    await authorizeBaseline(req, body.baselineEvidenceId);
    const snapshot = await buildEvidenceSnapshot({ ...body, scope }, {
      actorUserId: (req.user as any).id, allowRestrictedSources: getEffectiveRole(req) === "owner",
    });
    res.set("Cache-Control", "private, no-store");
    res.status(201).json(snapshot);
  } catch (caught) { error(res, caught); }
});

observabilityRouter.get("/evidence/:id", async (req, res) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const snapshot = await getEvidenceSnapshot(id);
    if (!snapshot) return res.status(404).json({ error: "Evidence snapshot not found" });
    if (snapshot.restrictedConsumerContext && getEffectiveRole(req) !== "owner") return res.status(403).json({ error: "Owner access required" });
    const effectiveScope = await authorizedScope(req, snapshot.scope);
    // A tenant scoped operator cannot read an unscoped (or other-org) stored
    // snapshot merely because `authorizedScope` can supply a default scope.
    if (getEffectiveRole(req) !== "owner" && snapshot.scope.organizationId !== effectiveScope.organizationId) {
      return res.status(403).json({ error: "Evidence snapshot is outside your authorized scope" });
    }
    res.set("Cache-Control", "private, no-store");
    res.json(snapshot);
  } catch (caught) { error(res, caught); }
});

const reportSchema = z.object({
  name: z.string().min(1).max(160),
  reportType: z.enum(["network_health_baseline", "cohort_eligibility_quality", "source_capacity", "migration_stage_funnel", "exceptions", "pre_post_outcomes"]),
  evidence: evidenceRequestSchema,
  consumerContext: z.object({
    sourceId: z.string().uuid(),
    membershipSnapshotReference: z.string().min(1).max(200),
  }).strict().optional(),
}).strict();
const storedReportSchema = evidenceRequestSchema.extend({
  consumerContext: reportSchema.shape.consumerContext,
});
const restrictedReportTypes = new Set(["cohort_eligibility_quality", "migration_stage_funnel", "exceptions", "pre_post_outcomes"]);
const membershipBoundReportTypes = new Set(["cohort_eligibility_quality", "migration_stage_funnel", "pre_post_outcomes"]);
function assertReportAccess(req: Request, reportType: string) {
  if (restrictedReportTypes.has(reportType) && getEffectiveRole(req) !== "owner") {
    throw Object.assign(new Error("Owner access required for restricted report"), { status: 403 });
  }
}
observabilityRouter.get("/reports", async (req, res) => {
  try {
    const scope = await authorizedScope(req, req.query);
    const rows = await sessionPool.query(
      `SELECT id, name, report_type AS "reportType", definition, organization_id AS "organizationId",
              brand_id AS "brandId", created_by_user_id AS "createdByUserId", created_at AS "createdAt", updated_at AS "updatedAt"
         FROM observability_reports
        WHERE ($1::varchar IS NULL OR organization_id = $1) AND ($2::varchar IS NULL OR brand_id = $2)
        ORDER BY updated_at DESC LIMIT 200`,
      [scope.organizationId ?? null, scope.brandId ?? null],
    );
    res.set("Cache-Control", "private, no-store");
    res.json({ reports: rows.rows.filter((row: any) =>
      getEffectiveRole(req) === "owner" ||
      (!restrictedReportTypes.has(row.reportType) && !row.definition?.canonicalScope && !row.definition?.consumerContext && !row.definition?.membershipSnapshotReference)
    ), scope });
  } catch (caught) { error(res, caught); }
});
observabilityRouter.post("/reports", requireAdmin, async (req, res) => {
  try {
    const body = reportSchema.parse(req.body);
    assertReportAccess(req, body.reportType);
    assertCanonicalIdentityScopeAccess(req, body.evidence);
    if (body.consumerContext) trustedOwner(req);
    if (membershipBoundReportTypes.has(body.reportType) && (!body.consumerContext || getEffectiveRole(req) !== "owner")) {
      return res.status(409).json({ error: "Migration reports require an Owner-authorized immutable membership consumer context" });
    }
    const scope = await authorizedScope(req, body.evidence.scope);
    const created = await sessionPool.query(
      `INSERT INTO observability_reports (name, report_type, definition, organization_id, brand_id, created_by_user_id)
       VALUES ($1,$2,$3::jsonb,$4,$5,$6) RETURNING id, name, report_type AS "reportType", definition`,
      [body.name, body.reportType, JSON.stringify({ ...body.evidence, scope, ...(body.consumerContext ? { consumerContext: body.consumerContext } : {}) }), scope.organizationId ?? null, scope.brandId ?? null, (req.user as any).id],
    );
    res.status(201).json({ report: created.rows[0] });
  } catch (caught) { error(res, caught); }
});
observabilityRouter.post("/reports/:id/run", requireAdmin, async (req, res) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const found = await sessionPool.query("SELECT report_type, definition FROM observability_reports WHERE id = $1 LIMIT 1", [id]);
    if (!found.rows[0]) return res.status(404).json({ error: "Report not found" });
    assertReportAccess(req, found.rows[0].report_type);
    const evidence = storedReportSchema.parse(found.rows[0].definition);
    assertCanonicalIdentityScopeAccess(req, evidence);
    const override = z.object({ window: observabilityWindowSchema.optional() }).strict().parse(req.body ?? {});
    const { consumerContext: _consumerContext, ...measurementRequest } = evidence;
    const effectiveEvidence = override.window ? { ...measurementRequest, window: override.window } : measurementRequest;
    const scope = await authorizedScope(req, effectiveEvidence.scope);
    await authorizeBaseline(req, effectiveEvidence.baselineEvidenceId);
    let snapshot;
    if (evidence.consumerContext) {
      if (!membershipSnapshotAuthorizer) return res.status(409).json({ error: "No trusted immutable membership snapshot authorizer is configured" });
      const membership = await resolveImmutableMembershipSnapshotConsumer(evidence.consumerContext, trustedOwner(req), membershipSnapshotAuthorizer);
      snapshot = await buildEvidenceSnapshot({ ...effectiveEvidence, scope: membership.scope }, {
        actorUserId: (req.user as any).id, restrictedConsumerContext: true, allowRestrictedSources: true,
        membership: { snapshotId: membership.snapshotId, sourceId: membership.sourceId, sourceAuthorizerId: membership.sourceAuthorizerId, capturedAt: membership.capturedAt, attribution: membership.attribution, protectedSubjectReferences: membership.protectedSubjectReferences, scope: membership.scope },
      });
    } else {
      if (membershipBoundReportTypes.has(found.rows[0].report_type)) return res.status(409).json({ error: "This migration report requires an immutable membership consumer context" });
      snapshot = await buildEvidenceSnapshot({ ...effectiveEvidence, scope }, {
        actorUserId: (req.user as any).id, allowRestrictedSources: getEffectiveRole(req) === "owner",
      });
    }
    res.set("Cache-Control", "private, no-store");
    res.json({ reportId: id, snapshot });
  } catch (caught) { error(res, caught); }
});
observabilityRouter.get("/reports/:id/export", requireAdmin, async (req, res) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    const found = await sessionPool.query("SELECT name, report_type, definition FROM observability_reports WHERE id = $1 LIMIT 1", [id]);
    if (!found.rows[0]) return res.status(404).json({ error: "Report not found" });
    assertReportAccess(req, found.rows[0].report_type);
    const stored = storedReportSchema.parse(found.rows[0].definition);
    const { consumerContext, ...evidence } = stored;
    assertCanonicalIdentityScopeAccess(req, evidence);
    const scope = await authorizedScope(req, evidence.scope);
    await authorizeBaseline(req, evidence.baselineEvidenceId);
    let snapshot;
    if (consumerContext) {
      const owner = trustedOwner(req);
      if (!membershipSnapshotAuthorizer) return res.status(409).json({ error: "No trusted immutable membership snapshot authorizer is configured" });
      const membership = await resolveImmutableMembershipSnapshotConsumer(consumerContext, owner, membershipSnapshotAuthorizer);
      snapshot = await buildEvidenceSnapshot({ ...evidence, scope: membership.scope }, {
        actorUserId: owner.userId, restrictedConsumerContext: true, allowRestrictedSources: true,
        membership: { snapshotId: membership.snapshotId, sourceId: membership.sourceId, sourceAuthorizerId: membership.sourceAuthorizerId, capturedAt: membership.capturedAt, attribution: membership.attribution, protectedSubjectReferences: membership.protectedSubjectReferences, scope: membership.scope },
      });
    } else {
      if (membershipBoundReportTypes.has(found.rows[0].report_type)) return res.status(409).json({ error: "This migration report requires an immutable membership consumer context" });
      snapshot = await buildEvidenceSnapshot({ ...evidence, scope }, {
        actorUserId: (req.user as any).id, allowRestrictedSources: getEffectiveRole(req) === "owner",
      });
    }
    // Aggregate-only CSV. No raw source events, raw logs, crosswalk keys, or
    // subscriber identifiers are ever materialized by a browser export.
    const esc = (value: unknown) => {
      const text = String(value ?? "");
      return `"${(/^[=+@\t\r]/.test(text) ? "'" + text : text).replaceAll('"', '""')}"`;
    };
    const lines = [
      ["evidenceVersion", "evidenceId", "windowFrom", "windowTo", "organizationId", "brandId", "environment", "sourceWatermark", "metricId", "definition", "value", "unit", "denominator", "measurementCount", "measuredAt", "completeness", "freshnessSeconds", "availability", "classification", "provenance"].map(esc).join(","),
      ...snapshot.metrics.map((metric) => [
        snapshot.evidenceVersion, snapshot.evidenceId, snapshot.window.from, snapshot.window.to,
        snapshot.scope.organizationId, snapshot.scope.brandId, snapshot.scope.environment, snapshot.sourceWatermark,
        metric.metricId, metric.definition, metric.value, metric.unit, metric.denominator, metric.measurementCount,
        metric.measuredAt, metric.completeness, metric.freshnessSeconds, metric.availability, metric.classification,
        metric.provenance.join("; "),
      ].map(esc).join(",")),
    ];
    const name = String(found.rows[0].name).replace(/[^a-z0-9_-]+/gi, "-").slice(0, 80) || "observability-report";
    res.set({
      "Cache-Control": "private, no-store",
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}.csv"`,
      "X-Content-Type-Options": "nosniff",
    });
    res.send(lines.join("\n"));
  } catch (caught) { error(res, caught); }
});

// Owner-only immutable membership consumer. The membership service owns the
// authorizer and materializes only bounded aggregates; this route cannot
// obtain cohort/member identities or execution authority.
observabilityRouter.post("/consumer/evidence", requireOwner, async (req, res) => {
  try {
    const body = z.object({
      sourceId: z.string().uuid(),
      membershipSnapshotReference: z.string().min(1).max(200),
      evidence: evidenceRequestSchema.omit({ scope: true }),
    }).strict().parse(req.body);
    if (!membershipSnapshotAuthorizer) {
      return res.status(409).json({ error: "No trusted immutable membership snapshot authorizer is configured" });
    }
    const membership = await resolveImmutableMembershipSnapshotConsumer(
      { sourceId: body.sourceId, membershipSnapshotReference: body.membershipSnapshotReference },
      trustedOwner(req),
      membershipSnapshotAuthorizer,
    );
    const snapshot = await buildEvidenceSnapshot(
      { ...body.evidence, scope: membership.scope }, {
        actorUserId: (req.user as any).id, restrictedConsumerContext: true,
        allowRestrictedSources: true,
        membership: {
          snapshotId: membership.snapshotId, sourceId: membership.sourceId, capturedAt: membership.capturedAt,
          sourceAuthorizerId: membership.sourceAuthorizerId,
          attribution: membership.attribution, protectedSubjectReferences: membership.protectedSubjectReferences,
          scope: membership.scope,
        },
      },
    );
    res.set("Cache-Control", "private, no-store");
    // References are protected lookup keys and remain server-side; only the
    // immutable membership aggregate is safe for this owner response.
    const { protectedSubjectReferences: _protectedReferences, ...safeMembership } = membership;
    res.status(201).json({ snapshot, membership: safeMembership });
  } catch (caught) { error(res, caught); }
});

export const observabilitySchemas = { observabilityWindowSchema };