import express, { type Express } from "express";
import { Webhook } from "standardwebhooks";
import { randomUUID } from "node:crypto";
import { parseFragment } from "parse5";
import { z } from "zod";
import { sessionPool as pool } from "@shared/db";
import { atomic } from "./store";
import { configured, mailbox, provider, queueEmail, deliver } from "./mail";

function address(s: string) {
  const email = (s.match(/^[^<>]*<([^<>]+)>$/)?.[1] ?? s).trim().toLowerCase();
  return z.string().email().safeParse(email).success ? email : "";
}
function intended(to: unknown) {
  const forward = process.env.DOT_SUPPORT_FORWARD_TO?.toLowerCase();
  return (
    Array.isArray(to) &&
    to.some(
      (v) =>
        typeof v === "string" &&
        [mailbox, forward].includes(address(v)) &&
        address(v),
    )
  );
}
function plain(html: string) {
  const stack: any[] = [parseFragment(html.slice(0, 500000))],
    parts: string[] = [];
  while (stack.length) {
    const n = stack.pop();
    if (["script", "style", "head"].includes(n.nodeName)) continue;
    if (n.nodeName === "#text") parts.push(n.value);
    else if (["br", "p", "div", "li"].includes(n.nodeName)) parts.push("\n");
    for (let i = (n.childNodes?.length ?? 0) - 1; i >= 0; i--)
      stack.push(n.childNodes[i]);
  }
  return parts.join("").trim();
}
const refs = (value: string) =>
  value.match(/<[^\s<>@]{1,200}@[^\s<>@]{1,200}>/g) ?? [];
export function normalize(data: any) {
  if (!intended(data.to)) return null;
  const h: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(data.headers ?? {}))
    h[k.toLowerCase()] = String(v).trim();
  const sender = address(data.from ?? "");
  const subject = String(data.subject || "(No subject)")
    .replace(/[\x00-\x1f]/g, " ")
    .slice(0, 250);
  const body = (
    data.text?.trim() ||
    plain(data.html || "") ||
    "(No readable text)"
  )
    .replaceAll("\0", "")
    .slice(0, 100000);
  const parents = refs(`${h.references ?? ""} ${h["in-reply-to"] ?? ""}`).slice(
    -30,
  );
  const ref = refs(data.message_id || h["message-id"] || "")[0];
  const automated =
    !sender ||
    sender === mailbox ||
    sender === process.env.DOT_SUPPORT_FORWARD_TO?.toLowerCase() ||
    /mailer-daemon|postmaster|no[_.-]?reply|bounce|auto[_.-]?reply/.test(
      sender,
    ) ||
    /^(automatic reply|auto.?reply|out of office|undeliverable|delivery status notification|mail delivery)/i.test(
      subject,
    ) ||
    !!(h["auto-submitted"] && !/^no$/i.test(h["auto-submitted"])) ||
    h["return-path"] === "<>" ||
    /multipart\/report/i.test(h["content-type"]) ||
    Object.keys(h).some((k) =>
      /^(list-|precedence|x-auto|x-loop|x-failed-recipients)/.test(k),
    );
  return {
    sender: sender || "(invalid sender)",
    subject,
    body,
    parents,
    ref,
    automated,
    allowAck:
      !automated &&
      !!ref &&
      !parents.length &&
      !h.references &&
      !h["in-reply-to"] &&
      !!data.headers,
  };
}
export async function receive(
  event: any,
  get = async (id: string) => {
    const r = await provider(`/receiving/${id}`);
    if (!r.ok) throw Error("fetch failed");
    return r.json();
  },
  dispatch = deliver,
) {
  const data = event?.data,
    id = data?.email_id;
  if (!z.string().uuid().safeParse(id).success) return;
  const states: Record<string, string> = {
    "email.delivered": "delivered",
    "email.failed": "failed by provider",
    "email.bounced": "bounced",
    "email.complained": "complaint",
    "email.suppressed": "suppressed",
  };
  if (event.type === "email.sent" || Object.hasOwn(states, event.type)) {
    const ref = refs(String(data.message_id || ""))[0];
    if (ref)
      await pool.query(
        `UPDATE dot_inbox_mail SET message_ref=$2 WHERE direction='out' AND provider_id=$1`,
        [id, ref],
      );
    if (event.type === "email.sent") return;
    await pool.query(
      `UPDATE dot_inbox_mail SET state=$2 WHERE direction='out' AND provider_id=$1 AND (state='accepted' OR state='delivered')`,
      [id, states[event.type]],
    );
    return;
  }
  if (event.type !== "email.received" || !intended(data.to)) return;
  if (
    (
      await pool.query("SELECT 1 FROM dot_inbox_mail WHERE provider_id=$1", [
        id,
      ])
    ).rowCount
  )
    return;
  const raw = await get(id);
  if (raw.id !== id) throw Error("mismatch");
  const m = normalize(raw);
  if (!m) return;
  const ack = await atomic(async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [m.sender]);
    const { rows: matches } = await db.query(
      `SELECT DISTINCT thread FROM dot_inbox_mail WHERE ticket_id IS NULL AND address=$1 AND message_ref=ANY($2::text[])`,
      [m.sender, m.parents],
    );
    const thread = matches.length === 1 ? matches[0].thread : `email:${id}`;
    const { rowCount } = await db.query(
      `INSERT INTO dot_inbox_mail(thread,address,subject,body,provider_id,message_ref,parent_ref,direction,automated,state) VALUES($1,$2,$3,$4,$5,$6,$7,'in',$8,'received') ON CONFLICT DO NOTHING`,
      [
        thread,
        m.sender,
        m.subject,
        m.body,
        id,
        m.ref,
        m.parents.at(-1),
        m.automated,
      ],
    );
    if (!rowCount || !m.allowAck || matches.length) return;
    const {
      rows: [rule],
    } = await db.query(
      `SELECT r.body FROM dot_inbox_rules r JOIN users u ON u.id=r.editor WHERE r.scope='email' AND r.enabled AND u.enabled AND u.role IN ('admin','owner') AND NOT EXISTS(SELECT 1 FROM dot_inbox_mail WHERE address=$1 AND automated AND direction='out' AND created_at>now()-interval '1 hour')`,
      [m.sender],
    );
    const key = randomUUID();
    if (
      rule &&
      (await queueEmail(
        db,
        thread,
        "automation",
        `Automated acknowledgment\n${rule.body}`,
        key,
        true,
      ))
    )
      return key;
  });
  if (ack) await dispatch(ack, "automation");
}
export function verify(
  raw: Buffer,
  headers: Record<string, string>,
  secret: string,
) {
  return new Webhook(secret).verify(
    raw,
    Object.fromEntries(
      ["id", "timestamp", "signature"].map((k) => [
        `webhook-${k}`,
        headers[`svix-${k}`],
      ]),
    ),
  );
}
export function inbound(app: Express) {
  app.post(
    "/api/webhooks/support",
    express.raw({ type: "application/json", limit: "1mb" }),
    async (req, res) => {
      const secret = process.env.DOT_SUPPORT_WEBHOOK_SECRET;
      if (!configured() || !secret) return res.sendStatus(503);
      let event;
      try {
        event = verify(req.body, req.headers as Record<string, string>, secret);
      } catch {
        return res.sendStatus(400);
      }
      try {
        await receive(event);
        res.sendStatus(204);
      } catch {
        res.sendStatus(503);
      }
    },
  );
}
