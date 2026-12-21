import { pgTable, varchar, text, timestamp, primaryKey } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import { sql } from "drizzle-orm";

// Business Intelligence catalog (Task #505).
//
// Admin/Owner-created semantic layers and dashboard entries persisted from the
// dedicated BI AI agent. They render as badged "custom" cards alongside the
// built-in catalog on /admin/business-intelligence.
//
// NOTE on storage: `points` / `powered_by` are stored as JSON-encoded text
// (not Postgres text[]) and `config` as JSON-encoded text, to sidestep known
// neon-http array/boolean/timestamp value-parsing quirks. The BI catalog
// module (server/bi-catalog.ts) is the single reader/writer and handles the
// JSON encode/decode.

export const biSemanticLayers = pgTable("bi_semantic_layers", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  title: text("title").notNull(),
  description: text("description").notNull(),
  // JSON-encoded string[] of bullet points.
  points: text("points").notNull().default("[]"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const biDashboards = pgTable("bi_dashboards", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  name: text("name").notNull(),
  description: text("description").notNull(),
  // JSON-encoded string[] of "powered by" sources.
  poweredBy: text("powered_by").notNull().default("[]"),
  // "catalog" (descriptive card, the default today) or "functional" (a real
  // dashboard with a route + config) — extensibility for future work.
  kind: text("kind").notNull().default("catalog"),
  // Nullable so a plain catalog entry needs neither a route nor config.
  route: text("route"),
  // JSON-encoded config blob for future functional dashboards.
  config: text("config"),
  createdBy: varchar("created_by"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Dedicated conversation thread for the BI agent — kept separate from the
// global assistant's `ai_assistant_threads` so the two chats never mix.
export const biAssistantThreads = pgTable("bi_assistant_threads", {
  userId: text("user_id").primaryKey(),
  title: text("title").notNull(),
  messages: text("messages").notNull().default("[]"),
  updatedAt: timestamp("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
});

// Dedicated per-agent conversation threads for the page-scoped AI agents
// (Task #508: MOP, Support, Rules of Engagement, Network 360). One row per
// (agentKey, user) so each agent keeps its own thread, never mixed with the
// global assistant or the BI agent.
export const scopedAgentThreads = pgTable(
  "scoped_agent_threads",
  {
    agentKey: text("agent_key").notNull(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    messages: text("messages").notNull().default("[]"),
    updatedAt: timestamp("updated_at").default(sql`CURRENT_TIMESTAMP`).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.agentKey, t.userId] }),
  }),
);

export const insertBiSemanticLayerSchema = createInsertSchema(biSemanticLayers).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertBiDashboardSchema = createInsertSchema(biDashboards).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type BiSemanticLayer = typeof biSemanticLayers.$inferSelect;
export type InsertBiSemanticLayer = z.infer<typeof insertBiSemanticLayerSchema>;
export type BiDashboard = typeof biDashboards.$inferSelect;
export type InsertBiDashboard = z.infer<typeof insertBiDashboardSchema>;
export type BiAssistantThread = typeof biAssistantThreads.$inferSelect;
