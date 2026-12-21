// Commons oversight aggregation (Task #611).
//
// Read-only normalization of every actor-attributed event source into ONE
// event shape, queryable globally, per actor, and per (human, agent) pair:
//   - Commons messages (commons_messages)
//   - AI assistant threads (scoped_agent_threads / bi_assistant_threads /
//     ai_assistant_threads) — rendered as conversations, tail as events
//   - AI tool invocations / denials / confirmations (user_activity_logs,
//     categories 'ai' + 'ai_tool' + agent CPNI acks in 'security')
//   - BVNO agent actions (agent_action_events)
//   - Ticket comments & events
//   - Notifications
//   - Role/access changes and other admin activity (user_activity_logs)
//
// Agent attribution: modern rows carry metadata.agentActorId; legacy rows are
// attributed by parsing the agentKey prefix off the action name at READ time
// (no data migration), matching the platform's AI logging convention.

import { sessionPool } from "@shared/db";
import { COMMONS_AGENT_DEFS, COMMONS_AGENT_BY_KEY } from "./commons-actors";

export interface CommonsEvent {
  id: string;
  ts: string; // ISO timestamp
  type:
    | "commons_message"
    | "tool_event"
    | "agent_action"
    | "ticket_comment"
    | "ticket_event"
    | "notification"
    | "ai_thread"
    | "activity"
    | "agent_suggestion";
  actorId: string; // human:<id> | agent:<key> | mcp:<id> | "system"
  actorKind: "human" | "ai_agent" | "system";
  onBehalfOfUserId?: string | null;
  summary: string;
  conversationRef?: string | null; // e.g. commons:<id>, scoped:<key>:<userId>, ticket:<id>
  metadata?: Record<string, any> | null;
}

export const EVENT_TYPES = [
  "commons_message",
  "tool_event",
  "agent_action",
  "ticket_comment",
  "ticket_event",
  "notification",
  "ai_thread",
  "activity",
  "agent_suggestion",
] as const;

const AGENT_KEYS = COMMONS_AGENT_DEFS.map((d) => d.key);

/** Attribute a user_activity_logs row: agent actor when the action is
 * agentKey-prefixed (legacy convention) or metadata.agentActorId is set. */
export function attributeActivityRow(row: {
  action: string;
  metadata?: any;
  user_id: string;
}): { actorId: string; actorKind: "human" | "ai_agent"; onBehalfOfUserId: string | null } {
  const meta = row.metadata || {};
  if (typeof meta.agentActorId === "string" && meta.agentActorId.startsWith("agent:")) {
    return { actorId: meta.agentActorId, actorKind: "ai_agent", onBehalfOfUserId: row.user_id };
  }
  for (const key of AGENT_KEYS) {
    if (row.action === key || row.action.startsWith(`${key}_`)) {
      return { actorId: `agent:${key}`, actorKind: "ai_agent", onBehalfOfUserId: row.user_id };
    }
  }
  return { actorId: `human:${row.user_id}`, actorKind: "human", onBehalfOfUserId: null };
}

function iso(v: any): string {
  if (v?.toISOString) {
    const t = v.getTime?.();
    if (t !== undefined && !isNaN(t)) return v.toISOString();
  }
  if (v) {
    const d = new Date(v);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return new Date(0).toISOString();
}

export interface EventQuery {
  actorId?: string; // filter to one actor (as attributed)
  pairWith?: string; // with actorId: restrict to interactions between the two
  types?: string[]; // subset of EVENT_TYPES
  from?: string;
  to?: string;
  limit?: number;
}

function wantType(q: EventQuery, t: string): boolean {
  return !q.types || q.types.length === 0 || q.types.includes(t);
}

function humanUserId(actorId?: string): string | null {
  return actorId?.startsWith("human:") ? actorId.slice("human:".length) : null;
}
function agentKeyOf(actorId?: string): string | null {
  return actorId?.startsWith("agent:") ? actorId.slice("agent:".length) : null;
}

export async function queryCommonsEvents(q: EventQuery): Promise<CommonsEvent[]> {
  const limit = Math.min(Math.max(q.limit ?? 100, 1), 500);
  const perSource = Math.min(limit, 200);
  const from = q.from ? new Date(q.from) : null;
  const to = q.to ? new Date(q.to) : null;
  const events: CommonsEvent[] = [];

  const uid = humanUserId(q.actorId);
  const aKey = agentKeyOf(q.actorId);
  const pairUid = humanUserId(q.pairWith);
  const pairKey = agentKeyOf(q.pairWith);

  const timeSql = (col: string, params: any[]) => {
    let s = "";
    if (from) {
      params.push(from.toISOString());
      s += ` AND ${col} >= $${params.length}`;
    }
    if (to) {
      params.push(to.toISOString());
      s += ` AND ${col} <= $${params.length}`;
    }
    return s;
  };

  // ---- Commons messages ----
  if (wantType(q, "commons_message")) {
    const params: any[] = [];
    let where = "TRUE";
    if (q.actorId) {
      params.push(q.actorId);
      where += ` AND m.actor_id = $${params.length}`;
    }
    if (q.pairWith) {
      params.push(q.pairWith);
      where += ` AND EXISTS (SELECT 1 FROM commons_conversation_members mm
                  WHERE mm.conversation_id = m.conversation_id AND mm.actor_id = $${params.length})`;
    }
    where += timeSql("m.created_at", params);
    params.push(perSource);
    const { rows } = await sessionPool.query(
      `SELECT m.*, c.name AS conv_name, c.type AS conv_type
         FROM commons_messages m JOIN commons_conversations c ON c.id = m.conversation_id
        WHERE ${where} ORDER BY m.created_at DESC LIMIT $${params.length}`,
      params,
    );
    for (const r of rows) {
      events.push({
        id: `cm:${r.id}`,
        ts: iso(r.created_at),
        type: "commons_message",
        actorId: r.actor_id,
        actorKind: r.actor_kind,
        summary: `${r.conv_type === "dm" ? "DM" : `#${r.conv_name ?? "channel"}`}: ${String(r.content).slice(0, 160)}`,
        conversationRef: `commons:${r.conversation_id}`,
        metadata: { conversationId: r.conversation_id, mentions: r.mentions },
      });
    }
  }

  // ---- AI tool events + other activity (user_activity_logs) ----
  if (wantType(q, "tool_event") || wantType(q, "activity")) {
    const params: any[] = [];
    let where = "TRUE";
    if (uid) {
      params.push(uid);
      // Rows the human authored themselves (exclude agent-attributed rows at read time below)
      where += ` AND l.user_id = $${params.length}`;
    } else if (aKey) {
      params.push(`${aKey}%`);
      params.push(JSON.stringify({ agentActorId: `agent:${aKey}` }));
      where += ` AND (l.action LIKE $${params.length - 1} OR l.metadata @> $${params.length}::jsonb)`;
      if (pairUid) {
        params.push(pairUid);
        where += ` AND l.user_id = $${params.length}`;
      }
    }
    where += timeSql("l.created_at", params);
    params.push(perSource);
    const { rows } = await sessionPool.query(
      `SELECT l.id, l.user_id, l.action, l.action_category, l.description, l.entity_type, l.entity_id,
              l.metadata, l.created_at
         FROM user_activity_logs l WHERE ${where}
        ORDER BY l.created_at DESC LIMIT $${params.length}`,
      params,
    );
    for (const r of rows) {
      const attr = attributeActivityRow(r);
      // When querying a specific actor, only keep rows attributed to them.
      if (q.actorId && attr.actorId !== q.actorId) continue;
      if (pairKey && attr.actorId !== `agent:${pairKey}` && !(r.metadata?.agentActorId === `agent:${pairKey}`)) {
        // pair (human, agent): keep only rows attributed to the paired agent
        if (uid) continue;
      }
      const isToolish =
        r.action_category === "ai" ||
        r.action_category === "ai_tool" ||
        r.entity_type === "ai_tool";
      const type = isToolish ? "tool_event" : "activity";
      if (!wantType(q, type)) continue;
      events.push({
        id: `al:${r.id}`,
        ts: iso(r.created_at),
        type,
        actorId: attr.actorId,
        actorKind: attr.actorKind,
        onBehalfOfUserId: attr.onBehalfOfUserId,
        summary: r.description || r.action,
        conversationRef: r.metadata?.conversationId ? `commons:${r.metadata.conversationId}` : null,
        metadata: { action: r.action, category: r.action_category, ...(r.metadata || {}) },
      });
    }
  }

  // ---- Autonomous agent proposals (Task #623) ----
  if (wantType(q, "agent_suggestion")) {
    try {
      const params: any[] = [];
      let where = "TRUE";
      if (aKey) {
        params.push(aKey);
        where += ` AND p.agent_key = $${params.length}`;
      } else if (uid) {
        // Humans only touch proposals via status changes.
        params.push(`human:${uid}`);
        where += ` AND p.status_changed_by_actor_id = $${params.length}`;
      }
      where += timeSql("p.created_at", params);
      params.push(perSource);
      const { rows } = await sessionPool.query(
        `SELECT p.* FROM commons_agent_proposals p WHERE ${where}
          ORDER BY p.created_at DESC LIMIT $${params.length}`,
        params,
      );
      for (const r of rows) {
        events.push({
          id: `asp:${r.id}`,
          ts: iso(r.created_at),
          type: "agent_suggestion",
          actorId: `agent:${r.agent_key}`,
          actorKind: "ai_agent",
          summary: `Autonomous ${String(r.kind).replace(/_/g, " ")} [${r.status}]: ${String(r.title).slice(0, 140)}`,
          conversationRef: `commons:${r.conversation_id}`,
          metadata: { proposalId: r.id, kind: r.kind, status: r.status },
        });
      }
    } catch {
      /* table may not exist on fresh installs */
    }
  }

  // ---- BVNO agent action events ----
  if (wantType(q, "agent_action") && !aKey) {
    const params: any[] = [];
    let where = "TRUE";
    if (uid) {
      params.push(uid);
      where += ` AND (e.actor_user_id = $${params.length} OR e.target_user_id = $${params.length})`;
    }
    where += timeSql("e.created_at", params);
    params.push(perSource);
    const { rows } = await sessionPool.query(
      `SELECT e.* FROM agent_action_events e WHERE ${where} ORDER BY e.created_at DESC LIMIT $${params.length}`,
      params,
    );
    for (const r of rows) {
      events.push({
        id: `aae:${r.id}`,
        ts: iso(r.created_at),
        type: "agent_action",
        actorId: r.actor_user_id ? `human:${r.actor_user_id}` : "system",
        actorKind: r.actor_user_id ? "human" : "system",
        summary: `Agent action ${r.action_id} (${r.category}) — ${r.status}`,
        metadata: { actionId: r.action_id, status: r.status, targetUserId: r.target_user_id },
      });
    }
  }

  // ---- Ticket comments & events ----
  if ((wantType(q, "ticket_comment") || wantType(q, "ticket_event")) && !aKey) {
    if (wantType(q, "ticket_comment")) {
      const params: any[] = [];
      let where = "TRUE";
      if (uid) {
        params.push(uid);
        where += ` AND tc.author_id = $${params.length}`;
      }
      where += timeSql("tc.created_at", params);
      params.push(perSource);
      const { rows } = await sessionPool.query(
        `SELECT tc.id, tc.ticket_id, tc.author_id, tc.content, tc.is_internal, tc.created_at
           FROM ticket_comments tc WHERE ${where} ORDER BY tc.created_at DESC LIMIT $${params.length}`,
        params,
      );
      for (const r of rows) {
        events.push({
          id: `tc:${r.id}`,
          ts: iso(r.created_at),
          type: "ticket_comment",
          actorId: r.author_id ? `human:${r.author_id}` : "system",
          actorKind: r.author_id ? "human" : "system",
          summary: `Ticket #${r.ticket_id}${r.is_internal ? " (internal)" : ""}: ${String(r.content).slice(0, 160)}`,
          conversationRef: `ticket:${r.ticket_id}`,
        });
      }
    }
    if (wantType(q, "ticket_event")) {
      const params: any[] = [];
      let where = "TRUE";
      if (uid) {
        params.push(uid);
        where += ` AND te.actor_id = $${params.length}`;
      }
      where += timeSql("te.created_at", params);
      params.push(perSource);
      const { rows } = await sessionPool.query(
        `SELECT te.id, te.ticket_id, te.actor_id, te.event_type, te.from_value, te.to_value, te.created_at
           FROM ticket_events te WHERE ${where} ORDER BY te.created_at DESC LIMIT $${params.length}`,
        params,
      );
      for (const r of rows) {
        events.push({
          id: `te:${r.id}`,
          ts: iso(r.created_at),
          type: "ticket_event",
          actorId: r.actor_id ? `human:${r.actor_id}` : "system",
          actorKind: r.actor_id ? "human" : "system",
          summary: `Ticket #${r.ticket_id}: ${r.event_type}${r.from_value ? ` ${r.from_value} → ${r.to_value ?? ""}` : ""}`,
          conversationRef: `ticket:${r.ticket_id}`,
        });
      }
    }
  }

  // ---- Notifications (delivered TO a user) ----
  if (wantType(q, "notification") && !aKey) {
    const params: any[] = [];
    let where = "TRUE";
    if (uid) {
      params.push(uid);
      where += ` AND n.user_id = $${params.length}`;
    }
    where += timeSql("n.created_at", params);
    params.push(perSource);
    const { rows } = await sessionPool.query(
      `SELECT n.id, n.user_id, n.category, n.title, n.created_at
         FROM notifications n WHERE ${where} ORDER BY n.created_at DESC LIMIT $${params.length}`,
      params,
    );
    for (const r of rows) {
      events.push({
        id: `nt:${r.id}`,
        ts: iso(r.created_at),
        type: "notification",
        actorId: "system",
        actorKind: "system",
        summary: `Notification to user ${r.user_id} [${r.category}]: ${r.title}`,
        metadata: { userId: r.user_id, category: r.category },
      });
    }
  }

  // ---- AI thread updates (scoped / bi / global) ----
  if (wantType(q, "ai_thread")) {
    const collect = async (
      sqlText: string,
      params: any[],
      make: (r: any) => CommonsEvent | null,
    ) => {
      try {
        const { rows } = await sessionPool.query(sqlText, params);
        for (const r of rows) {
          const e = make(r);
          if (e) events.push(e);
        }
      } catch {
        /* table may not exist on fresh installs */
      }
    };
    const threadFilter: string[] = [];
    const tp: any[] = [];
    if (uid) {
      tp.push(uid);
      threadFilter.push(`user_id = $${tp.length}`);
    }
    if (aKey || pairKey) {
      tp.push(aKey || pairKey);
      threadFilter.push(`agent_key = $${tp.length}`);
    }
    if (pairUid) {
      tp.push(pairUid);
      threadFilter.push(`user_id = $${tp.length}`);
    }
    const wf = threadFilter.length ? `WHERE ${threadFilter.join(" AND ")}` : "";
    await collect(
      `SELECT agent_key, user_id, title, updated_at FROM scoped_agent_threads ${wf} ORDER BY updated_at DESC LIMIT ${perSource}`,
      tp,
      (r) => ({
        id: `sat:${r.agent_key}:${r.user_id}`,
        ts: iso(r.updated_at),
        type: "ai_thread",
        actorId: `agent:${r.agent_key}`,
        actorKind: "ai_agent",
        onBehalfOfUserId: r.user_id,
        summary: `Scoped chat "${r.title}" with user ${r.user_id} updated`,
        conversationRef: `scoped:${r.agent_key}:${r.user_id}`,
      }),
    );
    if (!aKey || aKey === "bi-assistant") {
      const p: any[] = [];
      let w = "";
      if (uid || pairUid) {
        p.push(uid || pairUid);
        w = `WHERE user_id = $1`;
      }
      await collect(
        `SELECT user_id, title, updated_at FROM bi_assistant_threads ${w} ORDER BY updated_at DESC LIMIT ${perSource}`,
        p,
        (r) => ({
          id: `bit:${r.user_id}`,
          ts: iso(r.updated_at),
          type: "ai_thread",
          actorId: "agent:bi-assistant",
          actorKind: "ai_agent",
          onBehalfOfUserId: r.user_id,
          summary: `BI assistant chat "${r.title}" with user ${r.user_id} updated`,
          conversationRef: `bi:${r.user_id}`,
        }),
      );
    }
    if (!aKey || aKey === "global-assistant") {
      const p: any[] = [];
      let w = "";
      if (uid || pairUid) {
        p.push(uid || pairUid);
        w = `WHERE user_id = $1`;
      }
      await collect(
        `SELECT user_id, title, updated_at FROM ai_assistant_threads ${w} ORDER BY updated_at DESC LIMIT ${perSource}`,
        p,
        (r) => ({
          id: `gat:${r.user_id}`,
          ts: iso(r.updated_at),
          type: "ai_thread",
          actorId: "agent:global-assistant",
          actorKind: "ai_agent",
          onBehalfOfUserId: r.user_id,
          summary: `Global assistant chat "${r.title}" with user ${r.user_id} updated`,
          conversationRef: `global:${r.user_id}`,
        }),
      );
    }
  }

  events.sort((a, b) => (a.ts < b.ts ? 1 : -1));
  return events.slice(0, limit);
}

// ---- Conversation viewer ----

export interface ViewerMessage {
  id?: string;
  actorId: string;
  actorKind: "human" | "ai_agent" | "system";
  authorLabel?: string;
  content: string;
  ts: string | null;
  metadata?: Record<string, any> | null;
}

function parseThreadMessages(raw: string, agentActorId: string, userId: string): ViewerMessage[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((m: any) => ({
      actorId: m.role === "assistant" ? agentActorId : `human:${userId}`,
      actorKind: m.role === "assistant" ? ("ai_agent" as const) : ("human" as const),
      content: typeof m.content === "string" ? m.content : "",
      ts: typeof m.timestamp === "string" ? m.timestamp : null,
    }));
  } catch {
    return [];
  }
}

/** Load any conversation kind in one uniform message shape. Refs:
 * commons:<id> | scoped:<agentKey>:<userId> | bi:<userId> | global:<userId> | ticket:<id> */
export async function loadConversationByRef(
  ref: string,
  opts: { before?: string; limit?: number } = {},
): Promise<{
  ref: string;
  title: string;
  kind: string;
  messages: ViewerMessage[];
  hasMore?: boolean;
} | null> {
  if (ref.startsWith("commons:")) {
    const id = ref.slice("commons:".length);
    const { rows } = await sessionPool.query(`SELECT * FROM commons_conversations WHERE id = $1`, [id]);
    if (!rows[0]) return null;
    // Newest page first, paged back via ?before=<message id> (same cursor
    // scheme as the workspace messages API).
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 200);
    const params: any[] = [id];
    let where = `conversation_id = $1`;
    if (opts.before) {
      params.push(opts.before);
      where += ` AND created_at < (SELECT created_at FROM commons_messages WHERE id = $2)`;
    }
    const { rows: msgs } = await sessionPool.query(
      `SELECT * FROM commons_messages WHERE ${where} ORDER BY created_at DESC LIMIT ${limit}`,
      params,
    );
    msgs.reverse();
    return {
      ref,
      kind: rows[0].type === "dm" ? "Commons DM" : "Commons channel",
      title: rows[0].name || (rows[0].type === "dm" ? "Direct message" : "Channel"),
      hasMore: msgs.length >= limit,
      messages: msgs.map((m: any) => ({
        id: m.id,
        actorId: m.actor_id,
        actorKind: m.actor_kind,
        content: m.content,
        ts: iso(m.created_at),
        metadata: m.metadata,
      })),
    };
  }
  if (ref.startsWith("scoped:")) {
    const [, agentKey, userId] = ref.split(":");
    if (!agentKey || !userId) return null;
    const { rows } = await sessionPool.query(
      `SELECT * FROM scoped_agent_threads WHERE agent_key = $1 AND user_id = $2`,
      [agentKey, userId],
    );
    if (!rows[0]) return null;
    const def = COMMONS_AGENT_BY_KEY[agentKey];
    return {
      ref,
      kind: `Scoped agent chat (${def?.name ?? agentKey})`,
      title: rows[0].title,
      messages: parseThreadMessages(rows[0].messages, `agent:${agentKey}`, userId),
    };
  }
  if (ref.startsWith("bi:")) {
    const userId = ref.slice(3);
    const { rows } = await sessionPool.query(`SELECT * FROM bi_assistant_threads WHERE user_id = $1`, [userId]);
    if (!rows[0]) return null;
    return {
      ref,
      kind: "BI assistant chat",
      title: rows[0].title,
      messages: parseThreadMessages(rows[0].messages, "agent:bi-assistant", userId),
    };
  }
  if (ref.startsWith("global:")) {
    const userId = ref.slice("global:".length);
    const { rows } = await sessionPool.query(`SELECT * FROM ai_assistant_threads WHERE user_id = $1`, [userId]);
    if (!rows[0]) return null;
    return {
      ref,
      kind: "Global assistant chat",
      title: rows[0].title,
      messages: parseThreadMessages(rows[0].messages, "agent:global-assistant", userId),
    };
  }
  if (ref.startsWith("ticket:")) {
    const id = parseInt(ref.slice("ticket:".length), 10);
    if (!Number.isFinite(id)) return null;
    const { rows: t } = await sessionPool.query(`SELECT id, subject FROM support_tickets WHERE id = $1`, [id]);
    if (!t[0]) return null;
    const { rows: comments } = await sessionPool.query(
      `SELECT author_id, content, is_internal, created_at FROM ticket_comments WHERE ticket_id = $1 ORDER BY created_at ASC LIMIT 500`,
      [id],
    );
    const { rows: evts } = await sessionPool.query(
      `SELECT actor_id, event_type, from_value, to_value, created_at FROM ticket_events WHERE ticket_id = $1 ORDER BY created_at ASC LIMIT 200`,
      [id],
    );
    const messages: ViewerMessage[] = [
      ...comments.map((c: any) => ({
        actorId: c.author_id ? `human:${c.author_id}` : "system",
        actorKind: (c.author_id ? "human" : "system") as any,
        content: `${c.is_internal ? "[internal] " : ""}${c.content}`,
        ts: iso(c.created_at),
      })),
      ...evts.map((e: any) => ({
        actorId: e.actor_id ? `human:${e.actor_id}` : "system",
        actorKind: (e.actor_id ? "human" : "system") as any,
        content: `— ${e.event_type}${e.from_value ? ` ${e.from_value} → ${e.to_value ?? ""}` : ""}`,
        ts: iso(e.created_at),
      })),
    ].sort((a, b) => ((a.ts ?? "") < (b.ts ?? "") ? -1 : 1));
    return { ref, kind: "Support ticket", title: `Ticket #${id}: ${t[0].subject ?? ""}`, messages };
  }
  return null;
}

/** List conversations for the oversight viewer (all kinds). */
export async function listOversightConversations(): Promise<
  Array<{ ref: string; kind: string; title: string; updatedAt: string | null; participants: string[] }>
> {
  const out: Array<{ ref: string; kind: string; title: string; updatedAt: string | null; participants: string[] }> = [];
  const safe = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      /* source table missing — skip */
    }
  };
  await safe(async () => {
    const { rows } = await sessionPool.query(
      `SELECT c.id, c.type, c.name, c.updated_at,
              ARRAY(SELECT actor_id FROM commons_conversation_members m WHERE m.conversation_id = c.id) AS parts
         FROM commons_conversations c ORDER BY c.updated_at DESC LIMIT 200`,
    );
    for (const r of rows) {
      out.push({
        ref: `commons:${r.id}`,
        kind: r.type === "dm" ? "Commons DM" : "Commons channel",
        title: r.name || "Direct message",
        updatedAt: iso(r.updated_at),
        participants: r.parts ?? [],
      });
    }
  });
  await safe(async () => {
    const { rows } = await sessionPool.query(
      `SELECT agent_key, user_id, title, updated_at FROM scoped_agent_threads ORDER BY updated_at DESC LIMIT 200`,
    );
    for (const r of rows) {
      out.push({
        ref: `scoped:${r.agent_key}:${r.user_id}`,
        kind: `Agent chat (${COMMONS_AGENT_BY_KEY[r.agent_key]?.name ?? r.agent_key})`,
        title: r.title,
        updatedAt: iso(r.updated_at),
        participants: [`human:${r.user_id}`, `agent:${r.agent_key}`],
      });
    }
  });
  await safe(async () => {
    const { rows } = await sessionPool.query(
      `SELECT user_id, title, updated_at FROM bi_assistant_threads ORDER BY updated_at DESC LIMIT 100`,
    );
    for (const r of rows) {
      out.push({
        ref: `bi:${r.user_id}`,
        kind: "BI assistant chat",
        title: r.title,
        updatedAt: iso(r.updated_at),
        participants: [`human:${r.user_id}`, "agent:bi-assistant"],
      });
    }
  });
  await safe(async () => {
    const { rows } = await sessionPool.query(
      `SELECT user_id, title, updated_at FROM ai_assistant_threads ORDER BY updated_at DESC LIMIT 100`,
    );
    for (const r of rows) {
      out.push({
        ref: `global:${r.user_id}`,
        kind: "Global assistant chat",
        title: r.title,
        updatedAt: iso(r.updated_at),
        participants: [`human:${r.user_id}`, "agent:global-assistant"],
      });
    }
  });
  await safe(async () => {
    const { rows } = await sessionPool.query(
      `SELECT id, subject, user_id, updated_at FROM support_tickets ORDER BY updated_at DESC NULLS LAST LIMIT 100`,
    );
    for (const r of rows) {
      out.push({
        ref: `ticket:${r.id}`,
        kind: "Support ticket",
        title: `#${r.id} ${r.subject ?? ""}`,
        updatedAt: r.updated_at ? iso(r.updated_at) : null,
        participants: r.user_id ? [`human:${r.user_id}`] : [],
      });
    }
  });
  out.sort((a, b) => ((a.updatedAt ?? "") < (b.updatedAt ?? "") ? 1 : -1));
  return out;
}

/** Directory stats: AI tool calls + last tool activity per attributed actor. */
export async function getToolCallStats(): Promise<Map<string, { toolCalls: number; lastToolAt: string | null }>> {
  const map = new Map<string, { toolCalls: number; lastToolAt: string | null }>();
  try {
    const { rows } = await sessionPool.query(
      `SELECT user_id, action, metadata, created_at FROM user_activity_logs
        WHERE action_category IN ('ai', 'ai_tool') ORDER BY created_at DESC LIMIT 2000`,
    );
    for (const r of rows) {
      const attr = attributeActivityRow(r);
      const cur = map.get(attr.actorId) ?? { toolCalls: 0, lastToolAt: null };
      cur.toolCalls++;
      if (!cur.lastToolAt) cur.lastToolAt = iso(r.created_at);
      map.set(attr.actorId, cur);
    }
  } catch {
    /* best-effort */
  }
  return map;
}

/** Thread counts per agent / human for directory stats. */
export async function getThreadStats(): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  const bump = (k: string, n = 1) => map.set(k, (map.get(k) ?? 0) + n);
  const safe = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      /* skip */
    }
  };
  await safe(async () => {
    const { rows } = await sessionPool.query(
      `SELECT agent_key, user_id FROM scoped_agent_threads`,
    );
    for (const r of rows) {
      bump(`agent:${r.agent_key}`);
      bump(`human:${r.user_id}`);
    }
  });
  await safe(async () => {
    const { rows } = await sessionPool.query(`SELECT user_id FROM bi_assistant_threads`);
    for (const r of rows) {
      bump("agent:bi-assistant");
      bump(`human:${r.user_id}`);
    }
  });
  await safe(async () => {
    const { rows } = await sessionPool.query(`SELECT user_id FROM ai_assistant_threads`);
    for (const r of rows) {
      bump("agent:global-assistant");
      bump(`human:${r.user_id}`);
    }
  });
  return map;
}
