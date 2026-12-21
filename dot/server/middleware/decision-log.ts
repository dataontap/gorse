import type { Request } from "express";
import { sessionPool } from "@shared/db";
import { decisionRationaleSchema, type DecisionRationaleInput } from "@shared/schema";

export class DecisionRationaleError extends Error {
  status = 422;
  details: unknown;
  constructor(message: string, details?: unknown) {
    super(message);
    this.details = details;
  }
}

/**
 * Pluck the `decision: { rationale, completeness }` block out of the request
 * body. The returned `body` is a *copy* with the `decision` key removed so it
 * can be passed straight through to the existing handler logic / schema
 * validation without polluting the persisted entity.
 *
 * Throws `DecisionRationaleError` (422) when rationale is missing or invalid
 * so callers can do `try { const decision = requireDecisionRationale(req); }
 * catch (e) { ... }` and surface the validation error to the client.
 */
export function requireDecisionRationale(req: Request): {
  decision: DecisionRationaleInput;
  body: Record<string, unknown>;
} {
  const raw = (req.body ?? {}) as Record<string, unknown>;
  const decisionRaw = raw.decision;
  if (!decisionRaw || typeof decisionRaw !== "object") {
    throw new DecisionRationaleError(
      "A decision rationale is required for this action. Add a one-sentence reason explaining why.",
    );
  }
  const parsed = decisionRationaleSchema.safeParse(decisionRaw);
  if (!parsed.success) {
    throw new DecisionRationaleError(
      "Decision rationale is invalid. Provide a short sentence explaining why.",
      parsed.error.issues,
    );
  }
  const { decision: _ignored, ...rest } = raw;
  return { decision: parsed.data, body: rest };
}

interface RecordDecisionOpts {
  actionKind: string;
  targetKind: string;
  targetId?: string | number | null;
  targetLabel?: string | null;
  actorUserId?: string | null;
  rationale: string;
  completeness?: number | null;
  before?: unknown;
  after?: unknown;
  extra?: Record<string, unknown>;
}

/**
 * Persist a decision log entry. Failures are swallowed (and logged) so a
 * decision-log write never breaks the underlying admin action — the rationale
 * has already been captured by the time we try to insert.
 */
export async function recordDecision(opts: RecordDecisionOpts): Promise<void> {
  try {
    const diff: Record<string, unknown> = {};
    if (opts.before !== undefined) diff.before = opts.before;
    if (opts.after !== undefined) diff.after = opts.after;
    if (opts.extra) Object.assign(diff, opts.extra);
    const diffPayload = Object.keys(diff).length > 0 ? JSON.stringify(diff) : null;

    await sessionPool.query(
      `INSERT INTO decision_log
         (action_kind, target_kind, target_id, target_label, actor_user_id, rationale, completeness_score, diff)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        opts.actionKind,
        opts.targetKind,
        opts.targetId != null ? String(opts.targetId) : null,
        opts.targetLabel ?? null,
        opts.actorUserId ?? null,
        opts.rationale,
        opts.completeness ?? null,
        diffPayload,
      ],
    );
  } catch (err) {
    console.error("[decision-log] Failed to record entry:", (err as Error)?.message);
  }
}

/**
 * Convenience helper: validate `req.body.decision` AND return helpers that
 * (a) expose the cleaned-up body and (b) record the entry once the action
 * succeeds. The two-step shape means the handler can do its own work
 * (fetch "before", run the action, compute "after") between validation and
 * persistence.
 */
export function beginDecision(req: Request): {
  decision: DecisionRationaleInput;
  body: Record<string, unknown>;
  record: (opts: Omit<RecordDecisionOpts, "rationale" | "completeness" | "actorUserId">) => Promise<void>;
} {
  const { decision, body } = requireDecisionRationale(req);
  const actorUserId = ((req as any).user?.id as string | undefined) ?? null;
  return {
    decision,
    body,
    record: (opts) =>
      recordDecision({
        ...opts,
        rationale: decision.rationale,
        completeness: decision.completeness ?? null,
        actorUserId,
      }),
  };
}
