import express, { Router } from "express";
import { timingSafeEqual, createHash } from "node:crypto";
import { z } from "zod";
import { claim, configured, transaction, failRun } from "./walkthrough-jobs";
import { storeMedia, verifyMedia, sha } from "./walkthrough-media";
import { notifyWalkthroughRequester } from "./notification-targeting";
import { checkedScenario } from "./walkthrough-contract";
import { sessionPool } from "@shared/db";
export const walkthroughRecorderRouter = Router();
const router = walkthroughRecorderRouter;
const hash = (s: string) => createHash("sha256").update(s).digest();
router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (
    !configured() ||
    !timingSafeEqual(
      hash(req.get("authorization") || ""),
      hash(`Bearer ${process.env.WALKTHROUGH_RECORDER_TOKEN}`),
    )
  )
    return res.sendStatus(401);
  next();
});
const revision = z.string().regex(/^[a-f0-9]{40,64}$/),
  uuid = z.string().uuid();
router.post(
  "/claim",
  express.json({ limit: "1kb" }),
  async (req, res, next) => {
    try {
      const body = z.object({ revision }).strict().parse(req.body);
      res.json({ job: await claim(body.revision) });
    } catch (e) {
      next(e);
    }
  },
);
const valid = `id=$1 AND claim_id=$2 AND status IN ('recording','transcoding') AND lease_until>now()`;
router.use("/jobs/:id", async (req, res, next) => {
  try {
    const id = uuid.parse(req.params.id),
      token = uuid.parse(req.get("X-Recording-Claim"));
    const r = await sessionPool.query(
      `SELECT status FROM walkthrough_runs WHERE id=$1 AND claim_id=$2 AND (status IN ('ready','failed') OR lease_until>now())`,
      [id, token],
    );
    if (!r.rowCount) return res.sendStatus(409);
    if (["ready", "failed"].includes(r.rows[0].status)) {
      const status = r.rows[0].status;
      return res
        .status(
          (req.path === "/result" && status === "ready") ||
            (req.path === "/fail" && status === "failed")
            ? 200
            : 409,
        )
        .json({ status });
    }
    next();
  } catch (e) {
    next(e);
  }
});
router.post(
  "/jobs/:id/progress",
  express.json({ limit: "1kb" }),
  async (req, res, next) => {
    try {
      const { processing } = z
        .object({ processing: z.boolean() })
        .strict()
        .parse(req.body);
      const r = await sessionPool.query(
        `WITH live AS (UPDATE walkthrough_runs SET lease_until=now()+interval '2 minutes', status=CASE WHEN $3 THEN 'transcoding' ELSE status END WHERE ${valid} AND started_at>now()-interval '25 minutes' RETURNING recorder_revision) UPDATE walkthrough_recorder_presence p SET seen_at=now() FROM live WHERE p.revision=live.recorder_revision`,
        [req.params.id, req.get("X-Recording-Claim"), processing],
      );
      res.sendStatus(r.rowCount ? 204 : 409);
    } catch (e) {
      next(e);
    }
  },
);
router.post("/jobs/:id/fail", async (req, res, next) => {
  try {
    const ok = await transaction(async (db) => {
      const r = await db.query(
        `SELECT * FROM walkthrough_runs WHERE ${valid} FOR UPDATE`,
        [req.params.id, req.get("X-Recording-Claim")],
      );
      if (!r.rowCount) return false;
      await failRun(
        db,
        r.rows[0],
        "Capture or media verification failed. Check the isolated recorder and scenario steps, then retry.",
      );
      return true;
    });
    res.sendStatus(ok ? 204 : 409);
  } catch (e) {
    next(e);
  }
});
const b64 = z
  .string()
  .min(4)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/);
router.post(
  "/jobs/:id/result",
  express.json({ limit: "40mb", inflate: false }),
  async (req, res, next) => {
    try {
      const body = z
        .object({
          runId: uuid,
          scenarioHash: z.string().length(64),
          hashes: z.array(z.string().length(64)).max(22),
          revision,
          video: b64,
          poster: b64,
          shots: z.array(b64).min(1).max(20),
        })
        .strict()
        .parse(req.body);
      const ok = await transaction(async (db) => {
        const r = await db.query(
          `SELECT * FROM walkthrough_runs WHERE ${valid} AND recorder_revision=$3 FOR UPDATE`,
          [req.params.id, req.get("X-Recording-Claim"), body.revision],
        );
        if (!r.rowCount) return false;
        const row = r.rows[0],
          spec = checkedScenario(row.scenario_snapshot);
        if (
          body.runId !== row.id ||
          body.scenarioHash !== sha(JSON.stringify(spec))
        )
          return false;
        const media = {
          video: Buffer.from(body.video, "base64"),
          poster: Buffer.from(body.poster, "base64"),
          shots: body.shots.map((s) => Buffer.from(s, "base64")),
        };
        if (
          JSON.stringify(
            [media.video, media.poster, ...media.shots].map(sha),
          ) !== JSON.stringify(body.hashes)
        )
          throw Object.assign(new Error("Integrity mismatch"), { status: 422 });
        let duration;
        try {
          duration = await verifyMedia(media, spec.steps.length);
        } catch {
          throw Object.assign(new Error("Invalid media set"), { status: 422 });
        }
        await storeMedia(
          db,
          row,
          spec,
          media,
          duration,
          body.revision,
          new Date().toISOString(),
        );
        await notifyWalkthroughRequester(db, row, true);
        return true;
      });
      res.sendStatus(ok ? 204 : 409);
    } catch (e) {
      next(e);
    }
  },
);
router.use((_req, res) => res.sendStatus(404));
router.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) =>
    res
      .status(err instanceof z.ZodError ? 400 : err.status || 500)
      .json({ message: "Recorder request could not be accepted." }),
);
