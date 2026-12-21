// Commons store (Task #611) — data access for the shared human & AI
// workspace. Deliberately uses the plain pg pool (sessionPool) instead of the
// neon-http drizzle client: commons reads need trustworthy timestamps and
// RETURNING rows, and the neon-http driver misparses booleans/timestamps and
// can return empty RETURNING sets (see .agents/memory/*neon-http*).

import { randomUUID } from "crypto";
import { sessionPool } from "@shared/db";

export type ActorKind = "human" | "ai_agent";

export interface ConversationRow {
  id: string;
  type: "channel" | "dm";
  name: string | null;
  topic: string | null;
  visibility: "open" | "private";
  createdByActorId: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemberRow {
  conversationId: string;
  actorId: string;
  actorKind: ActorKind;
  addedByActorId: string | null;
  joinedAt: string;
}

export interface MessageRow {
  id: string;
  conversationId: string;
  actorId: string;
  actorKind: ActorKind;
  content: string;
  mentions: string[];
  metadata: Record<string, any> | null;
  createdAt: string;
}

function mapConversation(r: any): ConversationRow {
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    topic: r.topic,
    visibility: r.visibility,
    createdByActorId: r.created_by_actor_id,
    createdAt: r.created_at?.toISOString?.() ?? String(r.created_at),
    updatedAt: r.updated_at?.toISOString?.() ?? String(r.updated_at),
  };
}

function mapMessage(r: any): MessageRow {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    actorId: r.actor_id,
    actorKind: r.actor_kind,
    content: r.content,
    mentions: Array.isArray(r.mentions) ? r.mentions : [],
    metadata: r.metadata ?? null,
    createdAt: r.created_at?.toISOString?.() ?? String(r.created_at),
  };
}

export async function createConversation(input: {
  type: "channel" | "dm";
  name?: string | null;
  topic?: string | null;
  visibility?: "open" | "private";
  createdByActorId: string;
  members: Array<{ actorId: string; actorKind: ActorKind }>;
}): Promise<ConversationRow> {
  const id = randomUUID();
  const visibility = input.type === "dm" ? "private" : input.visibility ?? "open";
  const { rows } = await sessionPool.query(
    `INSERT INTO commons_conversations (id, type, name, topic, visibility, created_by_actor_id)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [id, input.type, input.name ?? null, input.topic ?? null, visibility, input.createdByActorId],
  );
  // Dedupe members (always ensure creator is included by the caller).
  const seen = new Set<string>();
  for (const m of input.members) {
    if (seen.has(m.actorId)) continue;
    seen.add(m.actorId);
    await sessionPool.query(
      `INSERT INTO commons_conversation_members (conversation_id, actor_id, actor_kind, added_by_actor_id)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [id, m.actorId, m.actorKind, input.createdByActorId],
    );
  }
  return mapConversation(rows[0]);
}

export async function getConversation(id: string): Promise<ConversationRow | null> {
  const { rows } = await sessionPool.query(`SELECT * FROM commons_conversations WHERE id = $1`, [id]);
  return rows[0] ? mapConversation(rows[0]) : null;
}

export async function isConversationMember(conversationId: string, actorId: string): Promise<boolean> {
  const { rows } = await sessionPool.query(
    `SELECT 1 FROM commons_conversation_members WHERE conversation_id = $1 AND actor_id = $2`,
    [conversationId, actorId],
  );
  return rows.length > 0;
}

export async function listMembers(conversationId: string): Promise<MemberRow[]> {
  const { rows } = await sessionPool.query(
    `SELECT * FROM commons_conversation_members WHERE conversation_id = $1 ORDER BY joined_at ASC`,
    [conversationId],
  );
  return rows.map((r: any) => ({
    conversationId: r.conversation_id,
    actorId: r.actor_id,
    actorKind: r.actor_kind,
    addedByActorId: r.added_by_actor_id,
    joinedAt: r.joined_at?.toISOString?.() ?? String(r.joined_at),
  }));
}

export async function addMember(
  conversationId: string,
  actorId: string,
  actorKind: ActorKind,
  addedByActorId: string | null,
): Promise<void> {
  await sessionPool.query(
    `INSERT INTO commons_conversation_members (conversation_id, actor_id, actor_kind, added_by_actor_id)
     VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [conversationId, actorId, actorKind, addedByActorId],
  );
}

export async function removeMember(conversationId: string, actorId: string): Promise<void> {
  await sessionPool.query(
    `DELETE FROM commons_conversation_members WHERE conversation_id = $1 AND actor_id = $2`,
    [conversationId, actorId],
  );
}

/** Conversations visible to an actor: everything they belong to, plus open channels they can self-join. */
export async function listConversationsForActor(actorId: string): Promise<
  Array<ConversationRow & { isMember: boolean; memberCount: number; lastMessageAt: string | null; unreadCount: number; unreadMentions: number; members: MemberRow[] }>
> {
  // Unread = messages by someone else after the member's high-water mark
  // (last_read_at, falling back to joined_at so history isn't "unread").
  const { rows } = await sessionPool.query(
    `SELECT c.*,
            my.actor_id IS NOT NULL AS is_member,
            (SELECT COUNT(*)::int FROM commons_conversation_members m WHERE m.conversation_id = c.id) AS member_count,
            (SELECT MAX(created_at) FROM commons_messages ms WHERE ms.conversation_id = c.id) AS last_message_at,
            COALESCE((SELECT COUNT(*)::int FROM commons_messages ms
                       WHERE ms.conversation_id = c.id
                         AND my.actor_id IS NOT NULL
                         AND ms.actor_id <> $1
                         AND ms.created_at > COALESCE(my.last_read_at, my.joined_at)), 0) AS unread_count,
            COALESCE((SELECT COUNT(*)::int FROM commons_messages ms
                       WHERE ms.conversation_id = c.id
                         AND my.actor_id IS NOT NULL
                         AND ms.actor_id <> $1
                         AND ms.created_at > COALESCE(my.last_read_at, my.joined_at)
                         AND ms.mentions @> jsonb_build_array($1::text)), 0) AS unread_mentions
       FROM commons_conversations c
       LEFT JOIN commons_conversation_members my
              ON my.conversation_id = c.id AND my.actor_id = $1
      WHERE (c.type = 'channel' AND c.visibility = 'open')
         OR my.actor_id IS NOT NULL
      ORDER BY COALESCE((SELECT MAX(created_at) FROM commons_messages ms WHERE ms.conversation_id = c.id), c.created_at) DESC`,
    [actorId],
  );
  const out = [] as Array<ConversationRow & { isMember: boolean; memberCount: number; lastMessageAt: string | null; unreadCount: number; unreadMentions: number; members: MemberRow[] }>;
  for (const r of rows) {
    const conv = mapConversation(r) as any;
    conv.isMember = !!r.is_member;
    conv.memberCount = r.member_count;
    conv.lastMessageAt = r.last_message_at?.toISOString?.() ?? (r.last_message_at ? String(r.last_message_at) : null);
    conv.unreadCount = r.unread_count ?? 0;
    conv.unreadMentions = r.unread_mentions ?? 0;
    conv.members = await listMembers(conv.id);
    out.push(conv);
  }
  return out;
}

/** Advance an actor's read high-water mark for one conversation (Task #612). */
export async function markConversationRead(conversationId: string, actorId: string): Promise<void> {
  await sessionPool.query(
    `UPDATE commons_conversation_members SET last_read_at = NOW()
      WHERE conversation_id = $1 AND actor_id = $2`,
    [conversationId, actorId],
  );
}

/**
 * Cross-conversation unread summary for the outside-of-Commons indicator
 * (Task #612): DM unreads always count as "alerts"; channel unreads only
 * count when the actor was @mentioned.
 */
export async function getUnreadSummary(actorId: string): Promise<{
  totalUnread: number;
  dmUnread: number;
  mentionUnread: number;
  conversations: number;
}> {
  const { rows } = await sessionPool.query(
    `SELECT c.type,
            COUNT(*)::int AS unread,
            COUNT(*) FILTER (WHERE ms.mentions @> jsonb_build_array($1::text))::int AS mentioned,
            COUNT(DISTINCT c.id)::int AS convs
       FROM commons_conversation_members my
       JOIN commons_conversations c ON c.id = my.conversation_id
       JOIN commons_messages ms
         ON ms.conversation_id = c.id
        AND ms.actor_id <> $1
        AND ms.created_at > COALESCE(my.last_read_at, my.joined_at)
      WHERE my.actor_id = $1
      GROUP BY c.type`,
    [actorId],
  );
  let totalUnread = 0, dmUnread = 0, mentionUnread = 0, conversations = 0;
  for (const r of rows) {
    totalUnread += r.unread;
    mentionUnread += r.mentioned;
    conversations += r.convs;
    if (r.type === "dm") dmUnread += r.unread;
  }
  return { totalUnread, dmUnread, mentionUnread, conversations };
}

/** All conversations (oversight). */
export async function listAllConversations(limit = 200): Promise<
  Array<ConversationRow & { memberCount: number; messageCount: number; lastMessageAt: string | null }>
> {
  const { rows } = await sessionPool.query(
    `SELECT c.*,
            (SELECT COUNT(*)::int FROM commons_conversation_members m WHERE m.conversation_id = c.id) AS member_count,
            (SELECT COUNT(*)::int FROM commons_messages ms WHERE ms.conversation_id = c.id) AS message_count,
            (SELECT MAX(created_at) FROM commons_messages ms WHERE ms.conversation_id = c.id) AS last_message_at
       FROM commons_conversations c
      ORDER BY COALESCE((SELECT MAX(created_at) FROM commons_messages ms WHERE ms.conversation_id = c.id), c.created_at) DESC
      LIMIT $1`,
    [limit],
  );
  return rows.map((r: any) => ({
    ...mapConversation(r),
    memberCount: r.member_count,
    messageCount: r.message_count,
    lastMessageAt: r.last_message_at?.toISOString?.() ?? (r.last_message_at ? String(r.last_message_at) : null),
  }));
}

export async function listMessages(
  conversationId: string,
  opts: { before?: string; limit?: number } = {},
): Promise<MessageRow[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const params: any[] = [conversationId];
  let where = `conversation_id = $1`;
  if (opts.before) {
    params.push(opts.before);
    where += ` AND created_at < (SELECT created_at FROM commons_messages WHERE id = $2)`;
  }
  const { rows } = await sessionPool.query(
    `SELECT * FROM commons_messages WHERE ${where} ORDER BY created_at DESC LIMIT ${limit}`,
    params,
  );
  return rows.map(mapMessage).reverse();
}

export async function insertMessage(input: {
  conversationId: string;
  actorId: string;
  actorKind: ActorKind;
  content: string;
  mentions?: string[];
  metadata?: Record<string, any> | null;
}): Promise<MessageRow> {
  const id = randomUUID();
  const { rows } = await sessionPool.query(
    `INSERT INTO commons_messages (id, conversation_id, actor_id, actor_kind, content, mentions, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [
      id,
      input.conversationId,
      input.actorId,
      input.actorKind,
      input.content,
      JSON.stringify(input.mentions ?? []),
      input.metadata ? JSON.stringify(input.metadata) : null,
    ],
  );
  await sessionPool.query(`UPDATE commons_conversations SET updated_at = NOW() WHERE id = $1`, [
    input.conversationId,
  ]);
  return mapMessage(rows[0]);
}

/** Per-actor message stats for the oversight directory. */
export async function getActorMessageStats(): Promise<
  Map<string, { messages: number; conversations: number; lastActiveAt: string | null }>
> {
  const { rows } = await sessionPool.query(
    `SELECT actor_id, COUNT(*)::int AS messages, COUNT(DISTINCT conversation_id)::int AS conversations,
            MAX(created_at) AS last_active
       FROM commons_messages GROUP BY actor_id`,
  );
  const map = new Map();
  for (const r of rows) {
    map.set(r.actor_id, {
      messages: r.messages,
      conversations: r.conversations,
      lastActiveAt: r.last_active?.toISOString?.() ?? (r.last_active ? String(r.last_active) : null),
    });
  }
  return map;
}
