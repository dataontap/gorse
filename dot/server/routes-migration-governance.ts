import { Router } from "express";
import { z } from "zod";
import { requireOwner } from "./middleware/auth";
import {
  MigrationGovernanceError,
  createGovernanceEntry,
  ensureInitialMigrationGovernance,
  governanceEntryInputSchema,
  listGovernanceEntries,
  listGovernanceHistory,
  updateGovernanceEntry,
} from "./migration/governance";

/**
 * Mount at /api/admin/migration/projects/:projectId/governance.
 * It is Owner-only planning metadata and intentionally exposes no routing,
 * network, adapter, or provider operation.
 */
export const migrationGovernanceRouter = Router({ mergeParams: true });
migrationGovernanceRouter.use(requireOwner);

const updateSchema = z.object({
  expectedVersion: z.number().int().positive(),
  entry: governanceEntryInputSchema,
}).strict();

function fail(res: any, error: unknown) {
  if (error instanceof MigrationGovernanceError) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  if (error instanceof z.ZodError) {
    return res.status(400).json({ error: "Invalid migration governance request", code: "GOVERNANCE_INVALID" });
  }
  return res.status(500).json({ error: "Migration governance operation failed", code: "GOVERNANCE_FAILED" });
}
function projectId(req: any): string {
  return String(req.params?.projectId || "");
}
function actorId(req: any): string {
  if (!req.user?.id) throw new MigrationGovernanceError("Owner identity is required", 403, "OWNER_IDENTITY_REQUIRED");
  return String(req.user.id);
}

// Seeding is insert-only and executes after the existing project initializer.
migrationGovernanceRouter.use(async (_req, _res, next) => {
  try {
    await ensureInitialMigrationGovernance();
    next();
  } catch (error) {
    next(error);
  }
});

migrationGovernanceRouter.get("/", async (req, res) => {
  try {
    const data = await listGovernanceEntries(projectId(req));
    res.json({
      data,
      meta: {
        authority: "owner_governance_only",
        routingWrites: false,
        networkWrites: false,
        adapterCertification: false,
      },
    });
  } catch (error) { fail(res, error); }
});

migrationGovernanceRouter.get("/:entryId/history", async (req, res) => {
  try {
    const data = await listGovernanceHistory(projectId(req), String(req.params.entryId || ""));
    res.json({ data, meta: { immutable: true } });
  } catch (error) { fail(res, error); }
});

migrationGovernanceRouter.post("/", async (req, res) => {
  try {
    const data = await createGovernanceEntry(projectId(req), actorId(req), governanceEntryInputSchema.parse(req.body));
    res.status(201).json({ data });
  } catch (error) { fail(res, error); }
});

migrationGovernanceRouter.put("/:entryId", async (req, res) => {
  try {
    const body = updateSchema.parse(req.body);
    const data = await updateGovernanceEntry({
      projectId: projectId(req),
      entryId: String(req.params.entryId || ""),
      actorId: actorId(req),
      expectedVersion: body.expectedVersion,
      entry: body.entry,
    });
    res.json({ data });
  } catch (error) { fail(res, error); }
});