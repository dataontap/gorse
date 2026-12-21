// AI Harness persistence (Task #635): named chat sessions + per-user scoped
// memory notes, following QM's "concurrent sessions" and "scoped memory"
// ideas. Plain pg-pool SQL with ::text timestamp casts (neon-http reads every
// timestamp as null via drizzle-orm — see .agents/memory).

import { sessionPool } from "@shared/db";

export interface HarnessSession {
  id: string;
  userId: string;
  title: string;
  createdAt: string | null;
  updatedAt: string | null;
  messageCount: number;
}

export interface HarnessMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

export interface HarnessMemoryNote {
  id: string;
  userId: string;
  content: string;
  createdAt: string | null;
  updatedAt: string | null;
}

const MAX_SESSIONS_PER_USER = 30;
const MAX_MEMORY_NOTES_PER_USER = 50;
const MAX_MEMORY_LEN = 1000;
const MAX_TITLE_LEN = 120;

function cleanTitle(title: unknown, fallback = "New session"): string {
  const t = typeof title === "string" ? title.trim() : "";
  return (t || fallback).slice(0, MAX_TITLE_LEN);
}

// ----------------------------- Sessions ------------------------------------

export async function listSessions(userId: string): Promise<HarnessSession[]> {
  const r = await sessionPool.query(
    `SELECT id, user_id, title, created_at::text AS created_at, updated_at::text AS updated_at,
            COALESCE(json_array_length(messages::json), 0) AS message_count
       FROM ai_harness_sessions WHERE user_id = $1
      ORDER BY updated_at DESC`,
    [userId],
  );
  return r.rows.map((row: any) => ({
    id: row.id,
    userId: row.user_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: Number(row.message_count) || 0,
  }));
}

export async function createSession(userId: string, title?: unknown): Promise<HarnessSession> {
  const existing = await sessionPool.query(
    `SELECT COUNT(*)::int AS n FROM ai_harness_sessions WHERE user_id = $1`,
    [userId],
  );
  if ((existing.rows[0]?.n ?? 0) >= MAX_SESSIONS_PER_USER) {
    throw Object.assign(new Error(`Session limit reached (${MAX_SESSIONS_PER_USER}). Delete an old session first.`), { status: 400 });
  }
  const r = await sessionPool.query(
    `INSERT INTO ai_harness_sessions (user_id, title, messages)
     VALUES ($1, $2, '[]')
     RETURNING id, user_id, title, created_at::text AS created_at, updated_at::text AS updated_at`,
    [userId, cleanTitle(title)],
  );
  const row = r.rows[0];
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    messageCount: 0,
  };
}

export async function getSession(
  userId: string,
  sessionId: string,
): Promise<{ id: string; title: string; messages: HarnessMessage[] } | null> {
  const r = await sessionPool.query(
    `SELECT id, title, messages FROM ai_harness_sessions WHERE id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  if (!r.rows[0]) return null;
  let messages: HarnessMessage[] = [];
  try {
    const parsed = JSON.parse(r.rows[0].messages);
    if (Array.isArray(parsed)) messages = parsed;
  } catch {
    messages = [];
  }
  return { id: r.rows[0].id, title: r.rows[0].title, messages };
}

export async function renameSession(
  userId: string,
  sessionId: string,
  title: unknown,
): Promise<boolean> {
  const r = await sessionPool.query(
    `UPDATE ai_harness_sessions SET title = $3, updated_at = NOW()
      WHERE id = $1 AND user_id = $2`,
    [sessionId, userId, cleanTitle(title, "Session")],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function saveSessionMessages(
  userId: string,
  sessionId: string,
  title: unknown,
  messages: unknown,
): Promise<boolean> {
  if (!Array.isArray(messages)) return false;
  const safe = messages
    .filter(
      (m: any) =>
        m && typeof m.content === "string" && (m.role === "user" || m.role === "assistant"),
    )
    .slice(-50)
    .map((m: any) => ({
      role: m.role,
      content: m.content,
      timestamp: typeof m.timestamp === "string" ? m.timestamp : new Date().toISOString(),
    }));
  const r = await sessionPool.query(
    `UPDATE ai_harness_sessions SET title = $3, messages = $4, updated_at = NOW()
      WHERE id = $1 AND user_id = $2`,
    [sessionId, userId, cleanTitle(title, "Session"), JSON.stringify(safe)],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function deleteSession(userId: string, sessionId: string): Promise<boolean> {
  const r = await sessionPool.query(
    `DELETE FROM ai_harness_sessions WHERE id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  return (r.rowCount ?? 0) > 0;
}

// ------------------------------ Memory --------------------------------------

export async function listMemoryNotes(userId: string): Promise<HarnessMemoryNote[]> {
  const r = await sessionPool.query(
    `SELECT id, user_id, content, created_at::text AS created_at, updated_at::text AS updated_at
       FROM ai_harness_memory WHERE user_id = $1 ORDER BY created_at ASC`,
    [userId],
  );
  return r.rows.map((row: any) => ({
    id: row.id,
    userId: row.user_id,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export async function addMemoryNote(userId: string, content: unknown): Promise<HarnessMemoryNote> {
  const text = typeof content === "string" ? content.trim() : "";
  if (!text) throw Object.assign(new Error("Memory content is required."), { status: 400 });
  if (text.length > MAX_MEMORY_LEN)
    throw Object.assign(new Error(`Memory note too long (max ${MAX_MEMORY_LEN} chars).`), { status: 400 });
  const existing = await sessionPool.query(
    `SELECT COUNT(*)::int AS n FROM ai_harness_memory WHERE user_id = $1`,
    [userId],
  );
  if ((existing.rows[0]?.n ?? 0) >= MAX_MEMORY_NOTES_PER_USER) {
    throw Object.assign(new Error(`Memory limit reached (${MAX_MEMORY_NOTES_PER_USER} notes). Remove one first.`), { status: 400 });
  }
  const r = await sessionPool.query(
    `INSERT INTO ai_harness_memory (user_id, content) VALUES ($1, $2)
     RETURNING id, user_id, content, created_at::text AS created_at, updated_at::text AS updated_at`,
    [userId, text],
  );
  const row = r.rows[0];
  return { id: row.id, userId: row.user_id, content: row.content, createdAt: row.created_at, updatedAt: row.updated_at };
}

export async function updateMemoryNote(
  userId: string,
  noteId: string,
  content: unknown,
): Promise<boolean> {
  const text = typeof content === "string" ? content.trim() : "";
  if (!text) throw Object.assign(new Error("Memory content is required."), { status: 400 });
  if (text.length > MAX_MEMORY_LEN)
    throw Object.assign(new Error(`Memory note too long (max ${MAX_MEMORY_LEN} chars).`), { status: 400 });
  const r = await sessionPool.query(
    `UPDATE ai_harness_memory SET content = $3, updated_at = NOW()
      WHERE id = $1 AND user_id = $2`,
    [noteId, userId, text],
  );
  return (r.rowCount ?? 0) > 0;
}

export async function deleteMemoryNote(userId: string, noteId: string): Promise<boolean> {
  const r = await sessionPool.query(
    `DELETE FROM ai_harness_memory WHERE id = $1 AND user_id = $2`,
    [noteId, userId],
  );
  return (r.rowCount ?? 0) > 0;
}

// Compact, secrets-free memory block for the harness system prompt.
export async function buildMemoryContext(userId: string): Promise<string> {
  try {
    const notes = await listMemoryNotes(userId);
    if (!notes.length) return "";
    return notes.map((n, i) => `${i + 1}. [${n.id.slice(0, 8)}] ${n.content}`).join("\n");
  } catch {
    return "";
  }
}
