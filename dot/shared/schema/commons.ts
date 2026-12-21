// Commons — shared human & AI workspace (Task #611).
//
// Channels and DMs are modeled uniformly: a conversation row, a member list,
// and messages. Members and message authors are ACTORS — stable ids of the
// form `human:<userId>` or `agent:<agentKey>` (native scoped agents, the
// global/BI assistants) or `mcp:<aiConfigurationId>` — so humans and AI
// agents participate as peers with one identity model and one audit trail.

import { sql } from "drizzle-orm";
import {
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const commonsConversations = pgTable("commons_conversations", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  // "channel" (named, open or private) | "dm" (1:1 or small group)
  type: text("type").notNull(),
  name: text("name"), // channels only; DMs derive a title from members
  topic: text("topic"),
  // channels: "open" (any staff can self-join) | "private" (invite-only).
  // DMs are always effectively private.
  visibility: text("visibility").notNull().default("open"),
  createdByActorId: text("created_by_actor_id").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const commonsConversationMembers = pgTable(
  "commons_conversation_members",
  {
    conversationId: varchar("conversation_id")
      .notNull()
      .references(() => commonsConversations.id, { onDelete: "cascade" }),
    actorId: text("actor_id").notNull(), // human:<uuid> | agent:<key> | mcp:<id>
    actorKind: text("actor_kind").notNull(), // "human" | "ai_agent"
    addedByActorId: text("added_by_actor_id"),
    joinedAt: timestamp("joined_at").defaultNow().notNull(),
    // High-water mark for unread badges (Task #612). NULL = never read; the
    // store falls back to joined_at so pre-existing history isn't "unread".
    lastReadAt: timestamp("last_read_at"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.conversationId, t.actorId] }),
  }),
);

export const commonsMessages = pgTable("commons_messages", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  conversationId: varchar("conversation_id")
    .notNull()
    .references(() => commonsConversations.id, { onDelete: "cascade" }),
  actorId: text("actor_id").notNull(),
  actorKind: text("actor_kind").notNull(),
  content: text("content").notNull(),
  // Actor ids @mentioned in this message (both humans and agents).
  mentions: jsonb("mentions").default([]),
  // Free-form extras: e.g. { toolCalls: [...] } on agent replies, or
  // { inReplyToMessageId } linking an agent reply to the prompting message.
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Autonomous agent proposals (Task #623). Structured suggestions an agent
// posts in its home channel: an insight, suggested actions, or proposed
// tasks. Proposal-only — status moves proposed → acknowledged/dismissed and
// there is deliberately no execution path.
export const commonsAgentProposals = pgTable("commons_agent_proposals", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  agentKey: text("agent_key").notNull(), // producing agent (actor id is agent:<key>)
  conversationId: varchar("conversation_id")
    .notNull()
    .references(() => commonsConversations.id, { onDelete: "cascade" }),
  // Commons message that announced this proposal (linked after posting).
  messageId: varchar("message_id"),
  kind: text("kind").notNull(), // "insight" | "suggested_action" | "proposed_task"
  title: text("title").notNull(),
  rationale: text("rationale").notNull().default(""),
  domain: text("domain").notNull().default(""), // agent's tool surface
  status: text("status").notNull().default("proposed"), // proposed | acknowledged | dismissed
  statusChangedByActorId: text("status_changed_by_actor_id"),
  statusChangedAt: timestamp("status_changed_at"),
  snapshotHash: text("snapshot_hash"),
  // Linked artifact created from this proposal (Task #628).
  // For proposed_task cards, staff may create a ticket or MOP with one click.
  linkedArtifactType: text("linked_artifact_type"), // "ticket" | "mop"
  linkedArtifactId: text("linked_artifact_id"),     // stringified ticket id or MOP id
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type CommonsAgentProposal = typeof commonsAgentProposals.$inferSelect;

export const insertCommonsMessageSchema = createInsertSchema(commonsMessages).omit({
  id: true,
  createdAt: true,
});

export type CommonsConversation = typeof commonsConversations.$inferSelect;
export type CommonsConversationMember = typeof commonsConversationMembers.$inferSelect;
export type CommonsMessage = typeof commonsMessages.$inferSelect;
export type InsertCommonsMessage = z.infer<typeof insertCommonsMessageSchema>;

// ---- Actor model (shared shape between server and client) ----

export type ActorKind = "human" | "ai_agent";

export interface CommonsActor {
  id: string; // stable: human:<uuid> | agent:<key> | mcp:<configId>
  kind: ActorKind;
  // For ai_agent actors: "native" | "assistant" | "mcp"
  agentKind?: "native" | "assistant" | "mcp";
  name: string;
  description?: string;
  icon?: string; // lucide icon hint for the client
  avatarUrl?: string | null;
  role?: string | null; // humans only
  organizationId?: string | null; // humans only
  enabled?: boolean; // humans only
  lastSeenAt?: string | null; // humans only
  // Agents that can be DM'd / mentioned in Commons and will answer in-thread.
  addressable?: boolean;
  // Minimum roles allowed to address this agent (mirrors its panel role gate).
  allowedRoles?: string[];
}
