import { sessionPool as pool } from "@shared/db";
import type { PoolClient } from "pg";
import { createHash, randomUUID } from "node:crypto";

export async function atomic<T>(work: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (e) {
    await db.query("ROLLBACK");
    throw e;
  } finally {
    db.release();
  }
}
export function audit(
  db: PoolClient,
  actor: string,
  action: string,
  target: string,
) {
  return db.query(
    "INSERT INTO dot_inbox_actions(actor,action,target) VALUES($1,$2,$3)",
    [actor, action, target],
  );
}
export async function notificationContext(user: string, id: string) {
  const {
    rows: [n],
  } = await pool.query(
    `SELECT title,message FROM notifications WHERE user_id=$1 AND id=$2
 AND coalesce(metadata->>'demo','false')='false' AND coalesce(metadata->>'isDemo','false')='false'`,
    [user, id],
  );
  return n ? `Regarding: ${n.title}\n${n.message}\n\n` : null;
}
export async function appReply(
  db: PoolClient,
  ticket: number,
  actor: string,
  text: string,
  copy: boolean,
  id: string = randomUUID(),
  automatic = false,
) {
  const {
    rows: [t],
  } = await db.query(
    `SELECT t.*,u.email FROM support_tickets t JOIN users u ON t.user_id=u.id WHERE t.id=$1 AND t.status!='closed' FOR UPDATE OF t`,
    [ticket],
  );
  if (!t) throw Error("missing");
  const thread = `app:${ticket}`;
  const { rowCount } = await db.query(
    `INSERT INTO dot_inbox_mail(id,thread,ticket_id,actor,address,subject,body,direction,automated,state)
 VALUES($1,$2,$3,$4,$5,$6,$7,'out',$8,$9) ON CONFLICT DO NOTHING`,
    [
      id,
      thread,
      ticket,
      actor,
      copy ? t.email : "",
      t.subject,
      text,
      automatic,
      copy ? "queued" : "in-app",
    ],
  );
  if (!rowCount) return false;
  const {
    rows: [c],
  } = await db.query(
    `INSERT INTO ticket_comments(ticket_id,author_id,content,is_internal) VALUES($1,$2,$3,false) RETURNING id`,
    [ticket, actor, text],
  );
  await db.query("UPDATE dot_inbox_mail SET comment_id=$2 WHERE id=$1", [
    id,
    c.id,
  ]);
  if (!automatic)
    await db.query(
      `UPDATE support_tickets SET first_response_at=coalesce(first_response_at,now()),first_agent_response_at=coalesce(first_agent_response_at,now()),updated_at=now(),status='waiting_on_customer' WHERE id=$1`,
      [ticket],
    );
  await db.query(
    `INSERT INTO ticket_events(ticket_id,actor_id,event_type,payload) VALUES($1,$2,'customer_reply',$3)`,
    [ticket, automatic ? null : actor, { automatic, commentId: c.id }],
  );
  await db.query(
    `INSERT INTO notifications(user_id,category,title,message,icon,metadata) VALUES($1,'account_support',$2,$3,'LifeBuoy',$4)`,
    [
      t.user_id,
      automatic ? "Automated acknowledgment" : "New reply from Dot",
      `Support replied to “${t.subject}”.`,
      {
        ticketId: ticket,
        commentId: c.id,
        redirectUrl: `/me/notifications?ticket=${ticket}`,
      },
    ],
  );
  await audit(db, actor, automatic ? "acknowledge" : "reply", id);
  return true;
}
export async function acknowledgeTicket(ticket: number, category: string) {
  await atomic(async (db) => {
    const {
      rows: [rule],
    } = await db.query(
      `SELECT r.* FROM dot_inbox_rules r JOIN users u ON u.id=r.editor WHERE r.enabled AND r.scope IN ('app',$1) AND u.enabled AND u.role IN ('admin','owner') ORDER BY r.scope='app' LIMIT 1`,
      [category],
    );
    if (rule)
      await appReply(
        db,
        ticket,
        rule.editor,
        `Automated acknowledgment\n${rule.body}`,
        false,
        randomUUID(),
        true,
      );
  });
}
// A failed acknowledgment must not turn a successfully created support request into a failed submission.
export async function recordAckFailure(ticket: number) {
  console.warn("[support] In-app acknowledgment failed");
  await atomic((db) =>
    audit(db, "automation", "ack failed", `app:${ticket}`),
  ).catch(() => console.warn("[support] Audit unavailable"));
}
export async function automatedIds(ticket: number) {
  const { rows } = await pool.query(
    "SELECT comment_id FROM dot_inbox_mail WHERE ticket_id=$1 AND automated",
    [ticket],
  );
  return new Set(rows.map((row) => row.comment_id));
}
// Automatic acknowledgments and unsuccessful sends don't answer a request.
const relevantMail = `m.ticket_id IS NULL AND (m.direction='in' OR
 (NOT m.automated AND m.state IN ('accepted','delivered')))`;
const newestMail = "m.created_at DESC, m.direction DESC, m.id DESC";

export async function noReplyNeeded(
  db: PoolClient,
  thread: string,
  id: string,
  actor: string,
) {
  // Close only the inbound message the operator saw, never a later arrival.
  const { rowCount } = await db.query(
    `UPDATE dot_inbox_mail SET state='no-reply-needed'
     WHERE id=$2 AND thread=$1 AND ticket_id IS NULL AND direction='in'
       AND state='received' AND id=(
         SELECT m.id FROM dot_inbox_mail m WHERE m.thread=$1 AND ${relevantMail}
         ORDER BY ${newestMail} LIMIT 1
       )`,
    [thread, id],
  );
  if (!rowCount) throw Error("missing");
  await audit(db, actor, "no-reply-needed", id);
}

export async function listThreads(actor?: string) {
  const { rows } = await pool.query(
    `SELECT threads.*,
 cl.expires_at, cl.actor=$1 AS mine,
 coalesce(nullif(trim(concat_ws(' ',staff.first_name,staff.last_name)),''),staff.email) AS handler,
 EXISTS(SELECT 1 FROM dot_inbox_mail f WHERE f.thread=threads.thread AND (f.state LIKE 'failed%' OR f.state IN ('bounced','complaint','suppressed') OR (f.state IN ('queued','sending') AND f.created_at<now()-interval '1 minute'))) AS failed,
 EXISTS(SELECT 1 FROM dot_inbox_actions a WHERE a.target=threads.thread AND a.action='ack failed') AS ack_failed
 FROM (
 SELECT 'app:'||t.id thread,t.subject,u.email address, t.status,t.category,
 greatest(t.updated_at,c.created_at) AS stamp,
 t.status NOT IN ('resolved','closed') AND (c.id IS NULL OR c.customer OR t.reopened_at>c.created_at) IS TRUE AS needs
 FROM support_tickets t JOIN users u ON t.user_id=u.id LEFT JOIN LATERAL (
 SELECT c.id,c.created_at,CASE WHEN m.id IS NULL THEN c.author_id=t.user_id ELSE false END customer
 FROM ticket_comments c LEFT JOIN dot_inbox_mail m ON m.comment_id=c.id WHERE c.ticket_id=t.id AND NOT c.is_internal AND NOT coalesce(m.automated,false) ORDER BY c.id DESC LIMIT 1) c ON true
 UNION ALL
 (SELECT DISTINCT ON (m.thread) m.thread,m.subject,m.address,
 CASE WHEN m.state='no-reply-needed' THEN 'closed' ELSE 'email' END,'email',
 m.created_at,m.direction='in' AND m.state!='no-reply-needed'
 FROM dot_inbox_mail m WHERE ${relevantMail} ORDER BY m.thread,${newestMail})
 ) threads
 LEFT JOIN dot_inbox_claims cl ON cl.thread=threads.thread AND cl.expires_at>now()
 LEFT JOIN users staff ON staff.id=cl.actor
 ORDER BY stamp DESC`,
    [actor],
  );
  return rows;
}
export async function messages(
  thread: string,
  db: Pick<PoolClient, "query"> = pool,
) {
  if (thread.startsWith("email:"))
    return (
      await db.query(
        `SELECT * FROM dot_inbox_mail WHERE thread=$1 AND ticket_id IS NULL ORDER BY created_at,direction,id`,
        [thread],
      )
    ).rows;
  return (
    await db.query(
      `SELECT c.id comment_id,c.content body,c.created_at,m.id,m.state,m.attempts,m.automated,m.address,
 CASE WHEN m.id IS NULL AND c.author_id=t.user_id THEN 'in' ELSE 'out' END direction
 FROM support_tickets t JOIN ticket_comments c ON c.ticket_id=t.id LEFT JOIN dot_inbox_mail m ON m.comment_id=c.id
 WHERE t.id=$1 AND NOT c.is_internal UNION ALL SELECT null,description,created_at,null,null,null,false,null,'in' FROM support_tickets WHERE id=$1 ORDER BY created_at`,
      [thread.slice(4)],
    )
  ).rows;
}

// Derive the revision from the exact snapshot displayed, not delivery status
// or timestamps (two messages can share a timestamp).
export function revision(rows: Awaited<ReturnType<typeof messages>>) {
  const ids = rows.map((m) => m.comment_id ?? m.id ?? "opening").sort();
  return createHash("sha256").update(JSON.stringify(ids)).digest("hex");
}

export async function lockConversation(db: PoolClient, thread: string) {
  if (thread.startsWith("app:")) {
    const ticket = await db.query(
      "SELECT id FROM support_tickets WHERE id=$1 AND status!='closed' FOR UPDATE",
      [thread.slice(4)],
    );
    if (!ticket.rowCount) throw Error("missing");
  } else {
    // Use the same transaction lock as incoming mail in receive.ts.
    const mail = await db.query(
      `SELECT pg_advisory_xact_lock(hashtext(address)) FROM dot_inbox_mail
       WHERE thread=$1 AND direction='in' LIMIT 1`,
      [thread],
    );
    if (!mail.rowCount) throw Error("missing");
    const latest = await db.query(
      `SELECT m.state FROM dot_inbox_mail m WHERE m.thread=$1 AND ${relevantMail}
       ORDER BY ${newestMail} LIMIT 1`,
      [thread],
    );
    if (latest.rows[0]?.state === "no-reply-needed") throw Error("missing");
  }
}
