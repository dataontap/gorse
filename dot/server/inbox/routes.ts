import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { sessionPool as pool } from "@shared/db";
import { requireAdmin } from "../middleware/auth";
import {
  appReply,
  atomic,
  audit,
  listThreads,
  lockConversation,
  messages,
  noReplyNeeded,
  revision,
} from "./store";
import { configured, production, deliver, queueEmail } from "./mail";

export const inbox = Router();
class Conflict extends Error {}
inbox.use(requireAdmin, (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (req.session.viewAsRole || req.session.portalPreviewBrand)
    return res.sendStatus(403);
  if (req.method === "POST" && !req.is("application/json"))
    return res.sendStatus(415);
  next();
});
const route =
  (handler: (req: Request) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      res.json(await handler(req));
    } catch (e: any) {
      if (e instanceof Conflict)
        return res.status(409).json({ message: e.message });
      if (e instanceof z.ZodError)
        return res.status(400).json({ message: "Check your input." });
      if (e.code === "23505")
        return res
          .status(409)
          .json({ message: "Disable the existing rule for this topic first." });
      if (e.message === "missing")
        return res.status(409).json({
          message: "Conversation or delivery unavailable. Refresh the inbox.",
        });
      res
        .status(503)
        .json({ message: "Inbox unavailable. Check database setup." });
    }
  };
const thread = z.string().regex(/^(app:[1-9]\d{0,8}|email:[a-fA-F0-9-]{36})$/);
const body = z.string().trim().min(1).max(8000);
inbox.get(
  "/",
  route(async (req) => {
    const {
      rows: [{ last }],
    } = await pool.query(
      `SELECT max(created_at) AS last FROM dot_inbox_mail WHERE direction='in'`,
    );
    return {
      threads: await listThreads(req.user!.id),
      rules: (
        await pool.query(
          `SELECT id,title,body,scope,enabled FROM dot_inbox_rules ORDER BY title`,
        )
      ).rows,
      sending: !production()
        ? "Preview • no mail sent"
        : configured()
          ? "Resend enabled"
          : "Setup required",
      receiving:
        configured() && process.env.DOT_SUPPORT_WEBHOOK_SECRET
          ? last
            ? "Signed mail received"
            : "Not verified yet"
          : "Setup required",
      last,
    };
  }),
);
inbox.get(
  "/:thread",
  route(async (req) => {
    const rows = await messages(thread.parse(req.params.thread));
    return { messages: rows, revision: revision(rows) };
  }),
);
for (const action of ["claim", "release"]) {
  inbox.post(
    `/${action}`,
    route(async (req) => {
      const { thread: key } = z.object({ thread }).strict().parse(req.body);
      const actor = req.user!.id;
      await atomic(async (db) => {
        if (action === "claim") await lockConversation(db, key);
        const result = await db.query(
          action === "claim"
            ? `INSERT INTO dot_inbox_claims(thread,actor,expires_at)
               VALUES($1,$2,clock_timestamp()+interval '15 minutes')
               ON CONFLICT(thread) DO UPDATE SET actor=$2,expires_at=excluded.expires_at
               WHERE dot_inbox_claims.actor=$2 OR dot_inbox_claims.expires_at<=clock_timestamp()`
            : `DELETE FROM dot_inbox_claims WHERE thread=$1 AND actor=$2`,
          [key, actor],
        );
        if (!result.rowCount)
          throw new Conflict(
            "This conversation is no longer available to you. Check who is handling it.",
          );
        await audit(db, actor, action, key);
      });
      return { ok: true };
    }),
  );
}
inbox.post(
  "/rules",
  route(async (req) => {
    const rule = z
      .object({
        id: z.string().uuid().optional(),
        title: z.string().trim().min(1).max(100),
        body,
        scope: z.enum([
          "app",
          "email",
          "general",
          "billing",
          "technical",
          "account",
          "network",
          "device",
          "activation",
        ]),
        enabled: z.boolean(),
      })
      .strict()
      .parse(req.body);
    await atomic(async (db) => {
      const {
        rows: [row],
      } = await db.query(
        `INSERT INTO dot_inbox_rules(id,title,body,scope,enabled,editor) VALUES(coalesce($1,gen_random_uuid()),$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET title=$2,body=$3,scope=$4,enabled=$5,editor=$6,updated_at=now() RETURNING id`,
        [
          rule.id,
          rule.title,
          rule.body,
          rule.scope,
          rule.enabled,
          req.user!.id,
        ],
      );
      await audit(
        db,
        req.user!.id,
        rule.enabled ? `enable ${rule.scope}` : "save disabled",
        row.id,
      );
    });
    return { ok: true };
  }),
);
inbox.post(
  "/no-reply-needed",
  route(async (req) => {
    const input = z
      .object({
        thread: thread.refine((value) => value.startsWith("email:")),
        id: z.string().uuid(),
      })
      .strict()
      .parse(req.body);
    const actor = req.user!.id;
    await atomic(async (db) => {
      await lockConversation(db, input.thread);
      const claim = await db.query(
        `DELETE FROM dot_inbox_claims WHERE thread=$1 AND actor=$2 AND expires_at>clock_timestamp()`,
        [input.thread, actor],
      );
      if (!claim.rowCount)
        throw new Conflict("Claim this conversation before closing it.");
      await noReplyNeeded(db, input.thread, input.id, actor);
    });
    return { ok: true };
  }),
);
inbox.post(
  "/reply",
  route(async (req) => {
    const input = z
      .object({
        thread,
        id: z.string().uuid(),
        body,
        copy: z.boolean(),
        revision: z.string().length(64),
      })
      .strict()
      .parse(req.body);
    const actor = req.user!.id,
      email = input.thread.startsWith("email:");
    const queued = await atomic(async (db) => {
      await lockConversation(db, input.thread);
      // A lost response can be retried after the successful send released the claim.
      const prior = await db.query(
        `SELECT 1 FROM dot_inbox_mail WHERE id=$1 AND thread=$2 AND actor=$3
         AND direction='out' AND NOT automated AND body=$4 AND (address<>'')=$5`,
        [input.id, input.thread, actor, input.body, email || input.copy],
      );
      if (prior.rowCount) return false;
      // Rollback restores the claim on stale drafts or queue failures.
      const claim = await db.query(
        `DELETE FROM dot_inbox_claims WHERE thread=$1 AND actor=$2 AND expires_at>clock_timestamp()`,
        [input.thread, actor],
      );
      if (!claim.rowCount)
        throw new Conflict(
          "Claim this conversation before sending. Your draft was not sent.",
        );
      if (revision(await messages(input.thread, db)) !== input.revision)
        throw new Conflict(
          "New messages arrived. Review them before sending your draft.",
        );
      const saved = await (email
        ? queueEmail(db, input.thread, actor, input.body, input.id)
        : appReply(
            db,
            Number(input.thread.slice(4)),
            actor,
            input.body,
            input.copy,
            input.id,
          ));
      if (!saved)
        throw new Conflict(
          "Reply ID already used. Check the conversation before sending again.",
        );
      return true;
    });
    if (queued && (email || input.copy)) await deliver(input.id, actor);
    return { ok: true };
  }),
);
inbox.post(
  "/retry",
  route(async (req) => {
    if (!(await deliver(z.string().uuid().parse(req.body?.id), req.user!.id)))
      throw Error("missing");
    return { ok: true };
  }),
);
