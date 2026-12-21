/**
 * Narrow Owner-only route for Task #858 migration reasoning.
 *
 * Mount this router at /api/admin/migration/projects/:projectId/reasoning.
 * It intentionally offers one read-only POST and does not import the tool
 * registry, migration engine mutation functions, or provider clients.
 */
import { Router } from "express";
import { z } from "zod";
import { requireOwner } from "./middleware/auth";
import {
  answerMigrationReasoning,
  migrationReasoningQuestionSchema,
  migrationReasoningSurfaceSchema,
} from "./migration/reasoning";

export const migrationReasoningRouter = Router({ mergeParams: true });
const projectIdSchema = z.string().uuid();

migrationReasoningRouter.use(requireOwner);

migrationReasoningRouter.post("/:surface", async (req, res) => {
  try {
    const projectId = projectIdSchema.parse((req.params as { projectId?: string }).projectId);
    const surface = migrationReasoningSurfaceSchema.parse(req.params.surface);
    const body = z.object({ question: migrationReasoningQuestionSchema }).strict().parse(req.body);
    const result = await answerMigrationReasoning({
      projectId,
      userId: req.user!.id,
      surface,
      question: body.question,
    });
    return res.status(result.available ? 200 : 503).json({
      ...result,
      authority: "observation_only",
      canApprove: false,
      canDispatch: false,
      canMutate: false,
      tools: [],
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: "Invalid migration reasoning request" });
    }
    const status = (error as { status?: unknown })?.status;
    if (status === 404) return res.status(404).json({ error: "Migration project not found", code: "PROJECT_NOT_FOUND" });
    // Do not log errors here. The question is intentionally never logged.
    return res.status(503).json({
      available: false,
      reason: "Migration reasoning is unavailable because its observation source could not be read.",
      authority: "observation_only",
      canApprove: false,
      canDispatch: false,
      canMutate: false,
      tools: [],
    });
  }
});