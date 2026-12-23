import { sessionPool as pool } from "@shared/db";
import { atomic, audit } from "./store";
import { z } from "zod";
import type { PoolClient } from "pg";
export const mailbox = "rbm@dotmobile.app";
export const production = () =>
  process.env.NODE_ENV === "production" &&
  process.env.REPLIT_DEPLOYMENT === "1";
export const configured = () => production() && !!process.env.DOT_SUPPORT_KEY;
export function provider(path: string, init: RequestInit = {}) {
  if (!configured()) throw Error("disabled");
  return fetch(`https://api.resend.com/emails${path}`, {
    ...init,
    signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: `Bearer ${process.env.DOT_SUPPORT_KEY}`,
      ...init.headers,
    },
  });
}
export async function queueEmail(
  db: PoolClient,
  thread: string,
  actor: string,
  body: string,
  id: string,
  auto = false,
) {
  const {
    rows: [parent],
  } = await db.query(
    `SELECT * FROM dot_inbox_mail WHERE thread=$1 AND direction='in' AND ticket_id IS NULL ORDER BY created_at DESC LIMIT 1`,
    [thread],
  );
  if (
    !parent ||
    parent.address === mailbox ||
    !z.string().email().safeParse(parent.address).success
  )
    throw Error("missing");
  const { rowCount } = await db.query(
    `INSERT INTO dot_inbox_mail(id,thread,actor,address,subject,body,parent_ref,direction,automated,state)
 VALUES($1,$2,$3,$4,$5,$6,$7,'out',$8,'queued') ON CONFLICT DO NOTHING`,
    [
      id,
      thread,
      actor,
      parent.address,
      parent.subject,
      body,
      parent.message_ref,
      auto,
    ],
  );
  if (rowCount) await audit(db, actor, auto ? "acknowledge" : "reply", id);
  return !!rowCount;
}
async function verified(ticket: number, address: string) {
  const { clerkIssuer, loadVerifiedClerkProfile } =
    await import("../clerk-auth");
  const {
    rows: [user],
  } = await pool.query(
    `SELECT a.subject FROM support_tickets t JOIN users u ON u.id=t.user_id JOIN auth_identities a ON a.user_id=u.id
 WHERE t.id=$1 AND lower(u.email)=lower($2) AND u.enabled AND a.provider='clerk' AND a.issuer=$3 AND a.revoked_at IS NULL`,
    [ticket, address, clerkIssuer()],
  );
  return (
    !!user &&
    (await loadVerifiedClerkProfile(user.subject)).email ===
      address.toLowerCase()
  );
}
export function envelope(m: any) {
  return {
    from: mailbox,
    reply_to: mailbox,
    to: [m.address],
    subject: `Re: ${m.subject.replace(/[\r\n]/g, " ").slice(0, 200)}`,
    text: m.body,
    headers: {
      ...(m.parent_ref
        ? { "In-Reply-To": m.parent_ref, References: m.parent_ref }
        : {}),
      ...(m.automated
        ? {
            "Auto-Submitted": "auto-replied",
            "X-Auto-Response-Suppress": "All",
          }
        : {}),
    },
  };
}
async function send(m: any) {
  if (!production()) return { state: "preview • not sent" };
  if (!configured()) return { state: "failed: setup required" };
  if (m.ticket_id && !(await verified(m.ticket_id, m.address)))
    return { state: "failed: email not verified" };
  const r = await provider("", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": `dot-support-${m.id}`,
    },
    body: JSON.stringify(envelope(m)),
  });
  if (!r.ok) return { state: `failed: provider ${r.status}` };
  return {
    state: "accepted",
    providerId: z
      .string()
      .min(1)
      .parse((await r.json()).id),
  };
}
// Resend retains idempotency keys for 24 hours. Never replay an ambiguous send beyond that window.
export async function deliver(id: string, actor: string, transport = send) {
  const m = await atomic(async (db) => {
    const {
      rows: [row],
    } = await db.query(
      `UPDATE dot_inbox_mail SET state='sending',attempts=attempts+1,attempted_at=now() WHERE id=$1 AND direction='out'
 AND (state='queued' OR state LIKE 'failed:%' OR (state='sending' AND attempted_at<now()-interval '1 minute')) AND attempts<8 AND created_at>now()-interval '23 hours' RETURNING *`,
      [id],
    );
    if (row)
      await db.query(
        `INSERT INTO dot_inbox_attempts(mail_id,attempt,actor,state) VALUES($1,$2,$3,'sending')`,
        [id, row.attempts, actor],
      );
    return row;
  });
  if (!m) return false;
  const result = await transport(m).catch(() => ({
    state: "failed: delivery unknown",
    providerId: undefined,
  }));
  await atomic(async (db) => {
    await db.query(
      "UPDATE dot_inbox_mail SET state=$2,provider_id=$3 WHERE id=$1 AND attempts=$4",
      [id, result.state, result.providerId, m.attempts],
    );
    await db.query(
      "UPDATE dot_inbox_attempts SET state=$3 WHERE mail_id=$1 AND attempt=$2",
      [id, m.attempts, result.state],
    );
  });
  return true;
}
