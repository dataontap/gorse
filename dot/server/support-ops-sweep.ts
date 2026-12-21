// Periodic SLA breach detector. Runs every minute from server/index.ts and
// inserts a row into sla_breach_events the first time a ticket crosses each
// severity threshold (50% of remaining → at_risk; past slaDeadline → breached).
// New rows are pushed to the support-ops WebSocket topic so the admin dashboard
// updates in real time.
import { wsManager } from "./websocket";

export async function sweepSlaBreaches(): Promise<number> {
  const { sessionPool } = await import("@shared/db");
  const now = Date.now();
  const openRes = await sessionPool.query(
    `SELECT id, ticket_number, subject, priority, category, assigned_to,
            sla_deadline, created_at, first_agent_response_at
     FROM support_tickets
     WHERE status NOT IN ('resolved','closed')
       AND sla_deadline IS NOT NULL`,
  );
  const rows = (openRes.rows ?? []) as Array<{
    id: number;
    ticket_number: string;
    subject: string;
    priority: string;
    category: string;
    assigned_to: string | null;
    sla_deadline: string | Date | null;
    created_at: string | Date | null;
    first_agent_response_at: string | Date | null;
  }>;
  if (rows.length === 0) return 0;
  let inserted = 0;
  for (const r of rows) {
    const deadline = r.sla_deadline ? new Date(r.sla_deadline).getTime() : 0;
    if (!deadline) continue;
    const created = r.created_at ? new Date(r.created_at).getTime() : deadline;
    const total = Math.max(1, deadline - created);
    const remaining = deadline - now;
    let severity: "at_risk" | "breached" | null = null;
    // "at_risk" fires once 80% of the SLA window has elapsed (i.e. ≤20%
    // remaining), giving agents a meaningful runway to act before breach.
    if (remaining <= 0) severity = "breached";
    else if (remaining / total <= 0.2) severity = "at_risk";
    if (!severity) continue;
    const ins = await sessionPool.query(
      `INSERT INTO sla_breach_events (ticket_id, severity, breached_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT DO NOTHING
       RETURNING id, breached_at`,
      [r.id, severity],
    );
    if ((ins.rows?.length ?? 0) > 0) {
      inserted++;
      const event = ins.rows![0];
      try {
        wsManager.broadcastToTopic("support-ops", {
          type: "sla_breach",
          data: {
            id: event.id,
            ticketId: r.id,
            ticketNumber: r.ticket_number,
            subject: r.subject,
            priority: r.priority,
            category: r.category,
            assignedTo: r.assigned_to,
            severity,
            breachedAt: event.breached_at,
            slaDeadline: r.sla_deadline,
          },
        });
      } catch {
        /* websocket failures must not block the sweep */
      }
    }
  }
  return inserted;
}
