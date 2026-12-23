import type { Express } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { sessionPool as pool } from "@shared/db";
import { CHECKIN_STEPS, nextCheckin, type CheckinStep } from "@shared/checkins";
import { live } from "./checkout/stripe";
import { requireAdmin, requireAuth } from "./middleware/auth";

/** Customers are asked about a purchase for 30 days. Older customers are left alone. */
async function currentCheckin(userId: string) {
  const { rows: [facts] } = await pool.query(
    `WITH bought AS (
       SELECT paid_at, state FROM dot_esim_orders WHERE user_id=$1 AND live=$2 AND revoked_at IS NULL
       UNION ALL
       SELECT paid_at, state FROM dot_acp_orders WHERE user_id=$1 AND live=$2 AND revoked_at IS NULL
     ), latest AS (
       SELECT paid_at, state FROM bought WHERE paid_at > now() - interval '30 days' ORDER BY paid_at DESC LIMIT 1
     )
     SELECT EXISTS(SELECT 1 FROM latest) AS bought,
       EXISTS(SELECT 1 FROM latest WHERE state='issued') AS delivered,
       EXISTS(SELECT 1 FROM dot_payg_orders WHERE user_id=$1 AND live=$2 AND state='issued') AS "hasPlan",
       EXISTS(SELECT 1 FROM usage_records r, latest WHERE r.user_id=$1 AND r.record_type='data' AND r.amount>0 AND r.period_end >= latest.paid_at) AS "dataSeen",
       (SELECT coalesce(jsonb_object_agg(step, ok), '{}') FROM dot_checkins WHERE user_id=$1) AS answers`,
    [userId, live],
  );
  return { step: nextCheckin(facts), dataSeen: facts.dataSeen as boolean, answers: facts.answers as Partial<Record<CheckinStep, boolean>> };
}

/** True when the customer scored a check-in in the last day, so they are not asked twice in a row. */
export async function scoredCheckinRecently(userId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM dot_checkins WHERE user_id=$1 AND score IS NOT NULL AND updated_at > now() - interval '1 day' LIMIT 1`, [userId]);
  return !!rowCount;
}

const answerSchema = z.object({
  step: z.enum(CHECKIN_STEPS),
  ok: z.boolean(),
  score: z.number().int().min(0).max(10).optional(),
}).strict();

export function checkinRoutes(app: Express) {
  app.get("/api/v1/me/checkin", requireAuth, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const { step, dataSeen } = await currentCheckin((req.user as { id: string }).id);
      res.json({ step, dataSeen });
    } catch (error) {
      console.error("[checkins] Could not read check-in", error);
      res.status(503).json({ error: "Check-ins are unavailable" });
    }
  });

  app.post("/api/v1/me/checkin", requireAuth, rateLimit({ windowMs: 60_000, limit: 30 }), async (req, res) => {
    const parsed = answerSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid check-in" });
    const { step, ok, score } = parsed.data;
    const userId = (req.user as { id: string }).id;
    try {
      const current = await currentCheckin(userId);
      // A score arrives just after its answer, when the next step is already current.
      if (current.step !== step && current.answers[step] === undefined) return res.status(409).json({ error: "This check-in is not open" });
      await pool.query(
        `INSERT INTO dot_checkins(user_id, step, ok, needed_help, score, data_seen) VALUES($1,$2,$3,NOT $3,$4,$5)
         ON CONFLICT(user_id, step) DO UPDATE SET ok=excluded.ok, needed_help=dot_checkins.needed_help OR excluded.needed_help,
           score=coalesce(excluded.score, dot_checkins.score), data_seen=excluded.data_seen, updated_at=now()`,
        [userId, step, ok, score ?? null, current.dataSeen]);
      res.sendStatus(204);
    } catch (error) {
      console.error("[checkins] Could not save check-in", error);
      res.status(503).json({ error: "Could not save your answer" });
    }
  });

  app.get("/api/admin/checkins", requireAdmin, async (_req, res) => {
    try {
      const { rows } = await pool.query(
        `SELECT step, count(*)::int AS answers, count(*) FILTER (WHERE needed_help)::int AS "neededHelp",
           count(*) FILTER (WHERE NOT ok)::int AS "stillStuck", count(score)::int AS scores,
           round(100.0 * (count(*) FILTER (WHERE score >= 9) - count(*) FILTER (WHERE score <= 6)) / nullif(count(score), 0))::int AS nps
         FROM dot_checkins WHERE updated_at > now() - interval '90 days' GROUP BY step`);
      res.json(CHECKIN_STEPS.map((step) => rows.find((row) => row.step === step) ?? { step, answers: 0, neededHelp: 0, stillStuck: 0, scores: 0, nps: null }));
    } catch (error) {
      console.error("[checkins] Could not read summary", error);
      res.status(503).json({ error: "Check-ins are unavailable" });
    }
  });
}
