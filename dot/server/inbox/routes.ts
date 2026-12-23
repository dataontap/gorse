import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { sessionPool as pool } from "@shared/db";
import { requireAdmin } from "../middleware/auth";
import { appReply, atomic, audit, listThreads, messages } from "./store";
import { configured, production, deliver, queueEmail } from "./mail";

export const inbox = Router();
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
const thread = z.string().regex(/^(app:[1-9]\d{0,8}|email:[a-f0-9-]{36})$/i);
const body = z.string().trim().min(1).max(8000);
inbox.get(
  "/",
  route(async () => {
    const {
      rows: [{ last }],
    } = await pool.query(
      `SELECT max(created_at) AS last FROM dot_inbox_mail WHERE direction='in'`,
    );
    return {
      threads: await listThreads(),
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
  route((req) => messages(thread.parse(req.params.thread))),
);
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
  "/reply",
  route(async (req) => {
    const input = z
      .object({ thread, id: z.string().uuid(), body, copy: z.boolean() })
      .strict()
      .parse(req.body);
    const actor = req.user!.id,
      email = input.thread.startsWith("email:");
    const queued = await atomic((db) =>
      email
        ? queueEmail(db, input.thread, actor, input.body, input.id)
        : appReply(
            db,
            Number(input.thread.slice(4)),
            actor,
            input.body,
            input.copy,
            input.id,
          ),
    );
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
