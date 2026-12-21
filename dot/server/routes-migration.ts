import { Router } from "express";
import { z } from "zod";
import { storage } from "./storage";
import { requireOwner } from "./middleware/auth";
import { migrationKnowledgeRouter } from "./routes-migration-knowledge";
import { readObservabilityEvidenceForMigration } from "./migration-observability-evidence";
import { migrationGovernanceRouter } from "./routes-migration-governance";
import { migrationReasoningRouter } from "./routes-migration-reasoning";
import { migrationStudiesRouter } from "./routes-migration-studies";
import { migrationMembersRouter } from "./routes-migration-members";
import { migrationReportsRouter } from "./routes-migration-reports";
import { migrationSimulationRouter } from "./routes-migration-simulation";
import {
  assertLiveWritesDisabled,
  cohortPreview,
  cohortPreviewPage,
  controlWave,
  createApproval,
  createCohort,
  createIngestionJob,
  appendSyntheticIngestionChunk,
  createProject,
  createSource,
  createSyntheticRehearsal,
  createWave,
  queueReconciliation,
  determineEligibility,
  ensureMigrationInitialProjects,
  evaluateEvidenceGate,
  fenceLiveWavesForEvidence,
  freezeCohort,
  getProject,
  listIngestionJobs,
  listProjects,
  listRuns,
  listAdapters,
  MigrationError,
  migrationWorkspaceEnabled,
  updateProject,
  upsertAdapter,
} from "./migration/engine";
import {
  migrationEnvironmentSchema,
  migrationEvidenceSnapshotSchema,
  migrationGatePolicySchema,
} from "@shared/migration";

export const migrationRouter = Router();
// Every current and future endpoint inherits an effective-role Owner gate.
migrationRouter.use(requireOwner);
// Reporting reads an existing project snapshot without the normal seed initializer.
migrationRouter.use(migrationReportsRouter);

const uuid = z.string().uuid();
const projectCreateSchema = z.object({
  name: z.string().trim().min(3).max(160),
  sourceContract: z.record(z.unknown()),
  targetContract: z.record(z.unknown()),
  membershipPolicy: z.union([z.record(z.unknown()), z.string().trim().max(4000)]).optional(),
  stages: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  brandId: uuid.nullable().optional(),
  environment: migrationEnvironmentSchema.default("staging"),
}).strict();
const sourceSchema = z.object({
  name: z.string().trim().min(1).max(160),
  sourceType: z.string().trim().min(1).max(80),
  contractStatus: z.enum(["existing", "disconnected", "proposed", "vendor_unverified", "blocked"]),
  identityJoinability: z.enum(["verified", "proposed", "unresolved", "blocked"]).optional(),
  metadata: z.record(z.unknown()).optional(),
}).strict();
const cohortFilterSchema = z.object({
  // Filters always address one `attributes` key. `sourceKey` selection remains
  // explicit in the exclusions list, rather than becoming an implicit join.
  attribute: z.enum([
    "brandId", "geography", "productId", "accountId", "userId", "lineId", "expiryAt", "osVersion",
    "segment", "lifecycle", "lineType", "secondaryLineType", "hasSecondaryLine", "simType", "deviceType", "scenarioProgress", "accountStatus",
  ]),
  type: z.enum(["string", "number", "boolean", "date"]),
  operator: z.enum(["equals", "not_equals", "in", "not_in", "greater_than", "greater_than_or_equal", "less_than", "less_than_or_equal", "exists"]),
  value: z.unknown().optional(),
}).strict().superRefine((filter, ctx) => {
  const orderedOperators = ["greater_than", "greater_than_or_equal", "less_than", "less_than_or_equal"];
  if (filter.operator === "exists") {
    if (filter.value !== undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "exists does not accept a value" });
    return;
  }
  if (filter.value === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "A comparison filter requires a typed value" });
    return;
  }
  if (orderedOperators.includes(filter.operator) && !["number", "date"].includes(filter.type)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["operator"], message: "Ordered comparisons require number or date type" });
  }
  if (["in", "not_in"].includes(filter.operator)) {
    if (!Array.isArray(filter.value) || filter.value.length === 0 || filter.value.length > 100) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "in/not_in requires an array of 1–100 typed values" });
      return;
    }
  }
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  for (const value of values) {
    const valid = filter.type === "string" ? typeof value === "string"
      : filter.type === "number" ? typeof value === "number" && Number.isFinite(value)
        : filter.type === "boolean" ? typeof value === "boolean"
          : typeof value === "string" && !Number.isNaN(new Date(value).getTime());
    if (!valid) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: `Filter value must match declared ${filter.type} type` });
  }
});
const cohortSchema = z.object({
  name: z.string().trim().min(1).max(160),
  rules: z.object({
    requiredAttributes: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
    maxAgeSeconds: z.number().int().positive().max(604800).optional(),
    exclusions: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
    filters: z.array(cohortFilterSchema).max(50).optional(),
  }).strict().optional(),
  groupingPolicy: z.object({
    wholeAccountRequired: z.boolean().optional(),
    multiLineBoundary: z.enum(["unknown", "account", "line"]).optional(),
  }).strict().optional(),
}).strict();
const freezeSchema = z.object({
  policyVersion: z.string().trim().min(1).max(80),
  catalogVersion: z.string().trim().min(1).max(80).nullable().optional(),
  migrationPath: z.enum(["batch", "renewal_aligned", "event_triggered"]),
  sourceWatermark: uuid,
  groupingApproved: z.literal(true),
}).strict();
const previewQuerySchema = z.object({ sourceWatermark: uuid }).strict();
const previewMembersQuerySchema = previewQuerySchema.extend({
  after: z.string().trim().min(1).max(300).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});
const approvalSchema = z.object({
  snapshotId: uuid.nullable().optional(),
  decision: z.enum(["approved", "rejected"]),
  policy: migrationGatePolicySchema,
  // Null proves provider absence and produces a durable unknown evidence gate.
  evidence: migrationEvidenceSnapshotSchema.nullable(),
  expiresAt: z.string().datetime(),
  rationale: z.string().trim().min(3).max(2000),
}).strict();

function fail(res: any, error: unknown) {
  if (error instanceof z.ZodError) {
    const details = error.issues.map((issue) => `${issue.path.join(".") || "request"}: ${issue.message}`).join("; ");
    return res.status(400).json({ error: `Invalid migration request: ${details}`, details: error.issues });
  }
  if (error instanceof MigrationError) return res.status(error.status).json({ error: error.message, code: error.code });
  // Source keys, document metadata, and driver messages are controlled data.
  // Route logs retain only a stable category, never an arbitrary error string.
  console.error("[migration] request failed: unexpected");
  return res.status(500).json({ error: "Migration workspace operation failed" });
}

async function notifyOwners(title: string, message: string, metadata: Record<string, unknown>) {
  const { sessionPool } = await import("@shared/db");
  const owners = await sessionPool.query<{ id: string }>(`SELECT id FROM users WHERE role='owner' AND enabled IS DISTINCT FROM false`);
  await Promise.all(owners.rows.map((owner) => storage.createNotification({
    userId: owner.id, category: "migration", title, message, icon: "TriangleAlert", metadata, isRead: false,
  }).catch(() => undefined)));
}

migrationRouter.use(async (_req, res, next) => {
  if (!migrationWorkspaceEnabled()) return res.status(503).json({ error: "Migration workspace is disabled", code: "MIGRATION_DISABLED" });
  try {
    await ensureMigrationInitialProjects();
    next();
  } catch (error) {
    fail(res, error);
  }
});
// Private-document upload/review uses its own Owner-only router and private
// store. It is deliberately outside generic source/document JSON endpoints.
migrationRouter.use("/projects/:projectId/controlled-documents", migrationKnowledgeRouter);
migrationRouter.use("/projects/:projectId/governance", migrationGovernanceRouter);
migrationRouter.use("/projects/:projectId/reasoning", migrationReasoningRouter);
migrationRouter.use(migrationStudiesRouter);
migrationRouter.use("/projects/:projectId/members", migrationMembersRouter);
// Keep simulation controls Owner-only and independent of live execution routes.
migrationRouter.use(migrationSimulationRouter);

migrationRouter.get("/projects", async (_req, res) => {
  try { res.json({ projects: await listProjects(), mode: "planning_and_dry_run_only" }); } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects", async (req, res) => {
  try { res.status(201).json(await createProject({ ...projectCreateSchema.parse(req.body), actorId: req.user!.id })); } catch (error) { fail(res, error); }
});
migrationRouter.patch("/projects/:projectId", async (req, res) => {
  try {
    const body = projectCreateSchema.partial().extend({ status: z.enum(["draft", "paused", "archived"]).optional() }).strict().parse(req.body);
    res.json(await updateProject(uuid.parse(req.params.projectId), req.user!.id, body));
  } catch (error) { fail(res, error); }
});
migrationRouter.get("/projects/:projectId", async (req, res) => {
  try { res.json(await getProject(uuid.parse(req.params.projectId), req.user!.id)); } catch (error) { fail(res, error); }
});
migrationRouter.get("/projects/:projectId/knowledge", async (req, res) => {
  try {
    const project = await getProject(uuid.parse(req.params.projectId), req.user!.id);
    res.json({
      projectId: project.id,
      guidance: [
        "Migration planning is provider-neutral; BOSS/Kloudville guidance is a separately certified adapter concern.",
        "Controlled documents are Owner-only and their contents/private references are never returned here.",
        "Fulfillment certification remains a runtime prerequisite for applicable live BOSS actions; this workspace does not duplicate it.",
      ],
      documents: project.controlledDocuments,
    });
  } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/sources", async (req, res) => {
  try { res.status(201).json(await createSource(uuid.parse(req.params.projectId), req.user!.id, sourceSchema.parse(req.body))); } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/cohorts", async (req, res) => {
  try { res.status(201).json(await createCohort(uuid.parse(req.params.projectId), req.user!.id, cohortSchema.parse(req.body))); } catch (error) { fail(res, error); }
});
migrationRouter.get("/projects/:projectId/cohorts/:cohortId/preview", async (req, res) => {
  try {
    const query = previewQuerySchema.parse(req.query);
    res.json(await cohortPreview(uuid.parse(req.params.projectId), uuid.parse(req.params.cohortId), query.sourceWatermark));
  } catch (error) { fail(res, error); }
});
migrationRouter.get("/projects/:projectId/cohorts/:cohortId/preview-members", async (req, res) => {
  try {
    const query = previewMembersQuerySchema.parse(req.query);
    res.json(await cohortPreviewPage(uuid.parse(req.params.projectId), uuid.parse(req.params.cohortId), query.sourceWatermark, query.after ?? null, query.limit));
  } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/cohorts/:cohortId/freeze", async (req, res) => {
  try { res.status(201).json(await freezeCohort(uuid.parse(req.params.projectId), uuid.parse(req.params.cohortId), req.user!.id, freezeSchema.parse(req.body))); } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/approvals", async (req, res) => {
  try {
    const input = approvalSchema.parse(req.body);
    res.status(201).json(await createApproval(uuid.parse(req.params.projectId), req.user!.id, {
      ...input, expiresAt: new Date(input.expiresAt),
    }));
  } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/snapshots/:snapshotId/observability-evidence/evaluate", async (req, res) => {
  try {
    const body = z.object({ observabilityEvidenceId: uuid, policy: migrationGatePolicySchema }).strict().parse(req.body);
    const projectId = uuid.parse(req.params.projectId);
    const snapshotId = uuid.parse(req.params.snapshotId);
    const evidence = await readObservabilityEvidenceForMigration({
      projectId, snapshotId, observabilityEvidenceId: body.observabilityEvidenceId, actorId: req.user!.id,
    });
    const gate = evaluateEvidenceGate(body.policy, evidence);
    res.json({
      provider: "observability", snapshotId, evidence, gate,
      authority: "observation_only", liveWritesEnabled: false,
    });
  } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/waves", async (req, res) => {
  try {
    const body = z.object({ snapshotId: uuid, approvalId: uuid.nullable().optional(), controls: z.record(z.unknown()).optional() }).strict().parse(req.body);
    res.status(201).json(await createWave(uuid.parse(req.params.projectId), req.user!.id, body));
  } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/waves/:waveId/:action", async (req, res) => {
  try {
    const action = z.enum(["schedule", "pause", "resume", "stop"]).parse(req.params.action);
    res.json(await controlWave(uuid.parse(req.params.projectId), uuid.parse(req.params.waveId), req.user!.id, action));
  } catch (error) { fail(res, error); }
});
migrationRouter.get("/projects/:projectId/runs", async (req, res) => {
  try { res.json(await listRuns(uuid.parse(req.params.projectId))); } catch (error) { fail(res, error); }
});
migrationRouter.get("/projects/:projectId/ingestions", async (req, res) => {
  try { res.json({ ingestions: await listIngestionJobs(uuid.parse(req.params.projectId)) }); } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/ingestions", async (req, res) => {
  try {
    const body = z.object({
      sourceId: uuid.nullable().optional(),
      sourceChecksum: z.string().regex(/^[a-f0-9]{64}$/i, "Expected SHA-256 checksum"),
      schemaMapping: z.record(z.unknown()),
      chunkSize: z.number().int().min(1).max(10_000).default(1000),
    }).strict().parse(req.body);
    res.status(202).json(await createIngestionJob(uuid.parse(req.params.projectId), req.user!.id, body));
  } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/ingestions/:ingestionJobId/chunks", async (req, res) => {
  try {
    const body = z.object({
      // This endpoint is intentionally synthetic-only. Operational source
      // adapters need a separately approved source contract and worker.
      synthetic: z.literal(true),
      chunkToken: z.string().trim().min(1).max(160),
      checksumSha256: z.string().regex(/^[a-f0-9]{64}$/i, "Expected SHA-256 checksum"),
      complete: z.boolean().optional(),
      records: z.array(z.object({
        sourceKey: z.string().trim().max(300),
        attributes: z.record(z.unknown()),
        provenance: z.record(z.unknown()),
        observedAt: z.string().datetime().nullable().optional(),
      }).strict()).min(1).max(10_000),
    }).strict().parse(req.body);
    res.status(202).json(await appendSyntheticIngestionChunk(
      uuid.parse(req.params.projectId), uuid.parse(req.params.ingestionJobId), req.user!.id, body,
    ));
  } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/rehearsals", async (req, res) => {
  try {
    const body = z.object({ syntheticRecords: z.number().int().min(1).max(10_000_000) }).strict().parse(req.body);
    res.status(202).json(await createSyntheticRehearsal(uuid.parse(req.params.projectId), req.user!.id, body.syntheticRecords));
  } catch (error) { fail(res, error); }
});
migrationRouter.post("/projects/:projectId/reconciliations", async (req, res) => {
  try {
    const body = z.object({ waveId: uuid.nullable().optional() }).strict().parse(req.body);
    res.status(202).json(await queueReconciliation(uuid.parse(req.params.projectId), req.user!.id, body.waveId));
  } catch (error) { fail(res, error); }
});

// Separate bounded reasoning contexts. They return structured observations only;
// neither endpoint knows how to schedule a wave or invoke a provider.
migrationRouter.post("/reasoning/cohort-selection", async (req, res) => {
  try {
    const body = z.object({ projectId: uuid, cohortId: uuid, sourceWatermark: uuid, question: z.string().trim().max(1000).optional() }).strict().parse(req.body);
    const preview = await cohortPreview(body.projectId, body.cohortId, body.sourceWatermark);
    res.json({
      context: "cohort_selection", authority: "observation_only", canApprove: false, canDispatch: false,
      deterministicPreview: preview,
      recommendation: preview.eligible > 0
        ? "Eligible records require an Owner-approved frozen snapshot; unknown records remain excluded."
        : "No migration recommendation: no eligible records meet deterministic requirements.",
    });
  } catch (error) { fail(res, error); }
});
migrationRouter.post("/reasoning/migration-control", async (req, res) => {
  try {
    const body = z.object({
      projectId: uuid, mode: z.enum(["dry_run", "live"]).default("dry_run"),
      policy: migrationGatePolicySchema, evidence: migrationEvidenceSnapshotSchema.nullable(),
    }).strict().parse(req.body);
    await getProject(body.projectId);
    const gate = evaluateEvidenceGate(body.policy, body.evidence);
    if (gate.outcome !== "pass") {
      // Persist deterministic circuit breaker first; only then notify Owners.
      const fenced = await fenceLiveWavesForEvidence(body.projectId, req.user!.id, gate);
      await notifyOwners("Migration evidence gate warning", "Evidence is fail/unknown. New live-stage dispatch remains fenced; no submitted work was cancelled.", {
        projectId: body.projectId, outcome: gate.outcome, reasons: gate.reasons, fencedLiveWaves: fenced.paused,
      });
    }
    if (body.mode === "live") assertLiveWritesDisabled("live");
    res.json({
      context: "migration_control", authority: "observation_only", canApprove: false, canDispatch: false,
      gate, liveWritesEnabled: false,
      note: "A human Owner approval and a separately certified adapter remain required; no provider action occurred.",
    });
  } catch (error) { fail(res, error); }
});
migrationRouter.get("/providers", (_req, res) => {
  res.json({
    evidence: [{ name: "observability", version: "1.0", availability: "available_for_owner_bound_snapshot_reads", reason: "Requires exact immutable cohort reference, project brand/environment scope, and verified observability membership attribution" }],
    adapters: [{ name: "BOSS/Kloudville", availability: "unavailable", reason: "Live migration adapter and certification are not implemented" }],
    liveWritesEnabled: false,
  });
});
migrationRouter.get("/adapters", async (_req, res) => {
  try { res.json({ adapters: await listAdapters(), liveWritesEnabled: false }); } catch (error) { fail(res, error); }
});
migrationRouter.put("/adapters", async (req, res) => {
  try {
    const body = z.object({
      name: z.string().trim().min(1).max(120),
      direction: z.enum(["source", "target", "evidence"]),
      contractVersion: z.string().trim().min(1).max(80),
      availability: z.enum(["available", "disconnected", "unavailable", "blocked"]),
      contractStatus: z.enum(["existing", "disconnected", "proposed", "vendor_unverified", "blocked"]),
      contract: z.record(z.unknown()),
    }).strict().parse(req.body);
    res.status(201).json(await upsertAdapter(req.user!.id, body));
  } catch (error) { fail(res, error); }
});

// Exported for route-contract tests without granting the route an AI action.
export const migrationRouteInternals = {
  determineEligibility,
  assertLiveWritesDisabled,
  cohortSchema,
  previewQuerySchema,
  previewMembersQuerySchema,
};