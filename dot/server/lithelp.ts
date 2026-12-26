// LitHelp (Litigation Help) — admin call-assistant DEMO.
//
// Everything here is a simulation: no call is ever placed, answered, recorded
// or forwarded. Tasks carry a simulated status and every task + generated
// report is demo-tagged (is_demo = true) so the unified demo-data lifecycle
// (server/demo-data-service.ts) can seed, count and clear them.
//
// All SQL goes through the plain pg pool (sessionPool) — neon-http misreads
// booleans/timestamps. Tables are created lazily because startup migrations
// are paused in every environment (APP_SKIP_AUTOMATIC_JOBS=1).

import { createHash, randomUUID } from "node:crypto";
import { GoogleGenAI } from "@google/genai";
import { sessionPool } from "@shared/db";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const LITHELP_VOICE_MODES = ["dry", "wetwhisper", "kiedis"] as const;
export type LitHelpVoiceMode = (typeof LITHELP_VOICE_MODES)[number];
export const VOICE_MODE_LABELS: Record<LitHelpVoiceMode, string> = {
  dry: "Dry",
  wetwhisper: "Wet",
  kiedis: "Kiedis",
};

export const AA_VOICE_KEY = "aa_voice2";
export const MY_VOICE_KEY = "my_voice";
export const PRESET_VOICE_KEYS = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"] as const;
export const LITHELP_VOICE_KEYS = [AA_VOICE_KEY, MY_VOICE_KEY, ...PRESET_VOICE_KEYS] as const;

export const INCOMING_TRIGGERS = ["unanswered", "all_calls", "manual"] as const;
export const INCOMING_ACTIONS = ["answer_greeting", "take_message", "forward", "summarize_notify"] as const;
export const RECURRENCES = ["none", "daily", "weekly", "monthly"] as const;

export const TRIGGER_LABELS: Record<string, string> = {
  unanswered: "Unanswered calls",
  all_calls: "All calls",
  manual: "Manual (only when I hand off)",
};
export const ACTION_LABELS: Record<string, string> = {
  answer_greeting: "Answer with a greeting",
  take_message: "Take a message",
  forward: "Forward the call",
  summarize_notify: "Summarize and notify me",
};

// Simulated status progressions per task kind.
export const STATUS_FLOW: Record<"scheduled_call" | "acr_task", string[]> = {
  scheduled_call: ["scheduled", "in_progress", "completed"],
  acr_task: ["waiting", "received", "handled"],
};
// Scheduled calls auto-advance after their time; they "complete" this long
// after the scheduled moment.
const AUTO_COMPLETE_AFTER_MS = 10 * 60 * 1000;

// Fixed internal overview of the BallsDeep skill set (demonstration content only).
// sourceUrl is empty: there is no public source, so the client hides the link.
export const DEMO_PASSAGE: { title: string; text: string; sourceUrl: string; attribution: string } = {
  title: "BallsDeep: the legal skill set behind LitHelp",
  text:
    "BallsDeep is LitHelp's complete legal skill set: a curated library of references, case notes, templates and research assets assembled in NotebookLM. Every call LitHelp handles draws on BallsDeep, so answers are grounded in vetted sources rather than guesswork. It recognises the matter at hand, surfaces the relevant authority, and drafts clear next steps for the legal team. BallsDeep is fully configured and live, so LitHelp now works as a prepared, well-briefed litigation assistant on every call.",
  sourceUrl: "",
  attribution: "Internal overview of the BallsDeep skill set for LitHelp. Demonstration content only.",
};

export interface LitHelpSettings {
  voiceMode: LitHelpVoiceMode;
  voice: string;
  incomingTrigger: string;
  incomingAction: string;
  greeting: string;
  instructions: string;
  forwardTo: string;
  updatedAt: string | null;
}

export const DEFAULT_SETTINGS: LitHelpSettings = {
  voiceMode: "dry",
  voice: AA_VOICE_KEY,
  incomingTrigger: "unanswered",
  incomingAction: "take_message",
  greeting: "",
  instructions: "",
  forwardTo: "",
  updatedAt: null,
};

// ---------------------------------------------------------------------------
// Schema (lazy, idempotent)
// ---------------------------------------------------------------------------

let ensured: Promise<void> | null = null;
export function ensureLitHelpTables(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      // The live role cannot create tables, and CREATE ... IF NOT EXISTS fails
      // without that right even when they exist. There they come from agents.sql.
      const { rows } = await sessionPool.query(
        `SELECT count(*)::int AS n FROM unnest(ARRAY['lithelp_settings','lithelp_tasks','lithelp_reports','lithelp_demo_audio']) t
          WHERE to_regclass(t) IS NOT NULL`,
      );
      if (rows[0]?.n === 4) return;
      await sessionPool.query(`CREATE TABLE IF NOT EXISTS lithelp_settings (
        user_id text PRIMARY KEY,
        voice_mode text NOT NULL DEFAULT 'dry',
        voice text NOT NULL DEFAULT 'aa_voice2',
        incoming_trigger text NOT NULL DEFAULT 'unanswered',
        incoming_action text NOT NULL DEFAULT 'take_message',
        greeting text NOT NULL DEFAULT '',
        instructions text NOT NULL DEFAULT '',
        forward_to text NOT NULL DEFAULT '',
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
      await sessionPool.query(`CREATE TABLE IF NOT EXISTS lithelp_tasks (
        id serial PRIMARY KEY,
        user_id text NOT NULL,
        kind text NOT NULL,
        title text NOT NULL,
        recipient text,
        scheduled_at timestamptz,
        purpose text,
        recurrence text NOT NULL DEFAULT 'none',
        description text,
        summary jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL,
        is_demo boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
      await sessionPool.query(`CREATE INDEX IF NOT EXISTS lithelp_tasks_user_idx ON lithelp_tasks(user_id)`);
      await sessionPool.query(`CREATE TABLE IF NOT EXISTS lithelp_reports (
        id serial PRIMARY KEY,
        task_id integer NOT NULL UNIQUE REFERENCES lithelp_tasks(id) ON DELETE CASCADE,
        user_id text NOT NULL,
        source text NOT NULL,
        content jsonb NOT NULL,
        is_demo boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
      await sessionPool.query(`CREATE TABLE IF NOT EXISTS lithelp_demo_audio (
        id text PRIMARY KEY,
        cache_key text NOT NULL UNIQUE,
        mime text NOT NULL,
        audio bytea NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    })().catch((e) => {
      ensured = null;
      throw e;
    });
  }
  return ensured;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function rowToSettings(r: any): LitHelpSettings {
  if (!r) return { ...DEFAULT_SETTINGS };
  return {
    voiceMode: (LITHELP_VOICE_MODES as readonly string[]).includes(r.voice_mode) ? r.voice_mode : "dry",
    voice: r.voice || AA_VOICE_KEY,
    incomingTrigger: r.incoming_trigger,
    incomingAction: r.incoming_action,
    greeting: r.greeting ?? "",
    instructions: r.instructions ?? "",
    forwardTo: r.forward_to ?? "",
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  };
}

export async function getSettings(userId: string): Promise<LitHelpSettings> {
  await ensureLitHelpTables();
  const { rows } = await sessionPool.query(`SELECT * FROM lithelp_settings WHERE user_id = $1`, [userId]);
  return rowToSettings(rows[0]);
}

export async function saveSettings(userId: string, patch: Partial<LitHelpSettings>): Promise<LitHelpSettings> {
  const next = { ...(await getSettings(userId)), ...patch };
  await sessionPool.query(
    `INSERT INTO lithelp_settings (user_id, voice_mode, voice, incoming_trigger, incoming_action, greeting, instructions, forward_to, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now())
     ON CONFLICT (user_id) DO UPDATE SET voice_mode=$2, voice=$3, incoming_trigger=$4, incoming_action=$5,
       greeting=$6, instructions=$7, forward_to=$8, updated_at=now()`,
    [userId, next.voiceMode, next.voice, next.incomingTrigger, next.incomingAction, next.greeting, next.instructions, next.forwardTo],
  );
  return getSettings(userId);
}

export function voiceLabel(voice: string, cloneName?: string | null): string {
  if (voice === AA_VOICE_KEY) return "AA clone voice (AA_Voice2)";
  if (voice === MY_VOICE_KEY) return cloneName ? `My voice clone (${cloneName})` : "My voice clone";
  return voice.charAt(0).toUpperCase() + voice.slice(1);
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

export interface LitHelpTask {
  id: number;
  kind: "scheduled_call" | "acr_task";
  title: string;
  recipient: string | null;
  scheduledAt: string | null;
  purpose: string | null;
  recurrence: string;
  description: string | null;
  summary: Record<string, any>;
  status: string;
  simulated: true;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
  report: LitHelpReport | null;
}

export interface LitHelpReport {
  id: number;
  taskId: number;
  source: "ai" | "sample";
  content: {
    kind: string;
    title: string;
    summary: string;
    transcript: { speaker: string; text: string }[];
    actionItems: { item: string; due?: string }[];
    voice: string;
    voiceMode: string;
  };
  isDemo: boolean;
  createdAt: string;
}

function rowToReport(r: any): LitHelpReport {
  return {
    id: r.id,
    taskId: r.task_id,
    source: r.source === "ai" ? "ai" : "sample",
    content: r.content,
    isDemo: r.is_demo === true,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function rowToTask(r: any, report: LitHelpReport | null): LitHelpTask {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    recipient: r.recipient,
    scheduledAt: r.scheduled_at ? new Date(r.scheduled_at).toISOString() : null,
    purpose: r.purpose,
    recurrence: r.recurrence,
    description: r.description,
    summary: r.summary || {},
    status: r.status,
    simulated: true,
    isDemo: r.is_demo === true,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
    report,
  };
}

// Time-based advance for scheduled calls (persisted, idempotent).
async function autoAdvance(userId: string): Promise<void> {
  await sessionPool.query(
    `UPDATE lithelp_tasks SET status = 'completed', updated_at = now()
      WHERE user_id = $1 AND kind = 'scheduled_call' AND status IN ('scheduled','in_progress')
        AND scheduled_at IS NOT NULL AND scheduled_at <= now() - ($2::int * interval '1 millisecond')`,
    [userId, AUTO_COMPLETE_AFTER_MS],
  );
  await sessionPool.query(
    `UPDATE lithelp_tasks SET status = 'in_progress', updated_at = now()
      WHERE user_id = $1 AND kind = 'scheduled_call' AND status = 'scheduled'
        AND scheduled_at IS NOT NULL AND scheduled_at <= now()`,
    [userId],
  );
}

export async function listTasks(userId: string): Promise<LitHelpTask[]> {
  await ensureLitHelpTables();
  await autoAdvance(userId);
  const [tasks, reports] = await Promise.all([
    sessionPool.query(`SELECT * FROM lithelp_tasks WHERE user_id = $1 ORDER BY created_at DESC, id DESC`, [userId]),
    sessionPool.query(`SELECT * FROM lithelp_reports WHERE user_id = $1`, [userId]),
  ]);
  const byTask = new Map<number, LitHelpReport>(reports.rows.map((r: any) => [r.task_id, rowToReport(r)]));
  return tasks.rows.map((r: any) => rowToTask(r, byTask.get(r.id) ?? null));
}

export async function getTask(userId: string, id: number): Promise<LitHelpTask | null> {
  await ensureLitHelpTables();
  await autoAdvance(userId);
  const { rows } = await sessionPool.query(`SELECT * FROM lithelp_tasks WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!rows[0]) return null;
  const rep = await sessionPool.query(`SELECT * FROM lithelp_reports WHERE task_id = $1`, [id]);
  return rowToTask(rows[0], rep.rows[0] ? rowToReport(rep.rows[0]) : null);
}

export async function listReports(userId: string): Promise<(LitHelpReport & { taskTitle: string; taskKind: string })[]> {
  await ensureLitHelpTables();
  const { rows } = await sessionPool.query(
    `SELECT r.*, t.title AS task_title, t.kind AS task_kind FROM lithelp_reports r
       JOIN lithelp_tasks t ON t.id = r.task_id
      WHERE r.user_id = $1 ORDER BY r.created_at DESC, r.id DESC`,
    [userId],
  );
  return rows.map((r: any) => ({ ...rowToReport(r), taskTitle: r.task_title, taskKind: r.task_kind }));
}

export async function createScheduledCall(
  userId: string,
  input: { recipient: string; scheduledAt: Date; purpose: string | null; recurrence: string },
): Promise<LitHelpTask> {
  await ensureLitHelpTables();
  const { rows } = await sessionPool.query(
    `INSERT INTO lithelp_tasks (user_id, kind, title, recipient, scheduled_at, purpose, recurrence, status, is_demo)
     VALUES ($1, 'scheduled_call', $2, $3, $4, $5, $6, 'scheduled', true) RETURNING id`,
    [userId, `Call ${input.recipient}`.slice(0, 200), input.recipient, input.scheduledAt, input.purpose, input.recurrence],
  );
  return (await getTask(userId, rows[0].id))!;
}

// Plain-language → structured ACR summary (deterministic keyword parse; the
// voice + mode always come from the admin's saved settings).
export function summarizeAcrDescription(description: string, settings: LitHelpSettings, cloneName?: string | null) {
  const d = description.toLowerCase();
  let condition = TRIGGER_LABELS[settings.incomingTrigger] || "Unanswered calls";
  if (/after hours|after-hours|outside (?:office|business) hours|evening|weekend/.test(d)) condition = "After-hours calls";
  else if (/\b(missed|unanswered|busy)\b|don't answer|do not answer|can't answer|cannot answer|i'm in court|in a hearing/.test(d)) condition = "Unanswered calls";
  else if (/\b(every call|all calls|all incoming|any call)\b/.test(d)) condition = "All calls";
  let caller: string | null = null;
  if (/opposing counsel/.test(d)) caller = "opposing counsel";
  else if (/\b(court|clerk|judge|chambers)\b/.test(d)) caller = "the court";
  else if (/\bwitness/.test(d)) caller = "witnesses";
  else if (/\bclients?\b/.test(d)) caller = "clients";
  const trigger = caller ? `${condition} from ${caller}` : condition;

  let action = ACTION_LABELS[settings.incomingAction] || "Take a message";
  if (/\b(forward|transfer|route to|send (?:it|them|the call) to)\b/.test(d)) action = "Forward the call";
  else if (/\b(summar|notify|text me|email me|alert me|let me know)\b/.test(d)) action = "Summarize and notify me";
  else if (/\b(message|voicemail|take down)\b/.test(d)) action = "Take a message";
  else if (/\b(greet|answer)\b/.test(d)) action = "Answer with a greeting";

  return {
    trigger,
    action,
    voice: voiceLabel(settings.voice, cloneName),
    voiceKey: settings.voice,
    voiceMode: VOICE_MODE_LABELS[settings.voiceMode],
  };
}

export async function createAcrTask(
  userId: string,
  description: string,
  cloneName?: string | null,
): Promise<LitHelpTask> {
  await ensureLitHelpTables();
  const settings = await getSettings(userId);
  const summary = summarizeAcrDescription(description, settings, cloneName);
  const first = description.trim().split(/[.\n]/)[0].trim();
  const title = (first.length > 80 ? `${first.slice(0, 77).replace(/\s+\S*$/, "")}…` : first) || "ACR task";
  const { rows } = await sessionPool.query(
    `INSERT INTO lithelp_tasks (user_id, kind, title, description, summary, status, is_demo)
     VALUES ($1, 'acr_task', $2, $3, $4::jsonb, 'waiting', true) RETURNING id`,
    [userId, title, description.trim(), JSON.stringify(summary)],
  );
  return (await getTask(userId, rows[0].id))!;
}

export async function cancelTask(userId: string, id: number): Promise<LitHelpTask | null> {
  await ensureLitHelpTables();
  const res = await sessionPool.query(
    `UPDATE lithelp_tasks SET status = 'cancelled', updated_at = now()
      WHERE id = $1 AND user_id = $2 AND status <> 'cancelled'`,
    [id, userId],
  );
  if (!res.rowCount) {
    const t = await getTask(userId, id);
    return t; // already cancelled (idempotent) or null when not found
  }
  return getTask(userId, id);
}

export function nextStatus(kind: "scheduled_call" | "acr_task", status: string): string | null {
  const flow = STATUS_FLOW[kind];
  const i = flow.indexOf(status);
  if (i < 0 || i >= flow.length - 1) return null;
  return flow[i + 1];
}

export async function simulateTask(userId: string, id: number): Promise<{ task: LitHelpTask | null; advanced: boolean }> {
  const task = await getTask(userId, id);
  if (!task) return { task: null, advanced: false };
  const next = nextStatus(task.kind, task.status);
  if (!next) return { task, advanced: false };
  // Compare-and-set so a double click never skips a step.
  await sessionPool.query(
    `UPDATE lithelp_tasks SET status = $3, updated_at = now() WHERE id = $1 AND user_id = $2 AND status = $4`,
    [id, userId, next, task.status],
  );
  return { task: await getTask(userId, id), advanced: true };
}

// ---------------------------------------------------------------------------
// Demo reports
// ---------------------------------------------------------------------------

function sampleReport(task: LitHelpTask, settings: LitHelpSettings, cloneName?: string | null): LitHelpReport["content"] {
  const voice = voiceLabel(settings.voice, cloneName);
  const voiceMode = VOICE_MODE_LABELS[settings.voiceMode];
  if (task.kind === "scheduled_call") {
    const who = task.recipient || "the recipient";
    return {
      kind: "outgoing_call",
      title: `Demo call summary — ${task.title}`,
      summary: `LitHelp (simulated) called ${who}${task.purpose ? ` about: ${task.purpose}` : ""}. The recipient confirmed receipt of the discovery schedule and asked for a short extension on document production. No real call took place.`,
      transcript: [
        { speaker: "LitHelp", text: `Good morning, this is LitHelp calling on behalf of counsel regarding the Doe v. Example Corp. matter.` },
        { speaker: who, text: "Thanks for calling. We received the proposed discovery schedule." },
        { speaker: "LitHelp", text: "Counsel would like to confirm the deposition date and the document production deadline." },
        { speaker: who, text: "The deposition date works. We'd ask for one extra week on production." },
      ],
      actionItems: [
        { item: "Review the request for a one-week extension on document production", due: "Within 2 business days" },
        { item: "Confirm deposition date in writing to all parties", due: "Before end of week" },
        { item: "Calendar the revised production deadline if the extension is granted" },
      ],
      voice,
      voiceMode,
    };
  }
  return {
    kind: "incoming_rule",
    title: `Demo handling report — ${task.title}`,
    summary: `LitHelp (simulated) handled an incoming call matching “${task.summary?.trigger || "your rule"}” and applied “${task.summary?.action || "take a message"}”. The caller, a court clerk, reported a rescheduled status conference. No real call was received.`,
    transcript: [
      { speaker: "Caller (court clerk)", text: "Hello, I'm calling from Department 12 about the status conference in the Example Holdings matter." },
      { speaker: "LitHelp", text: settings.greeting || "You've reached LitHelp, the litigation assistant for counsel. How can I help?" },
      { speaker: "Caller (court clerk)", text: "The conference has moved to next Thursday at 9:00 a.m." },
      { speaker: "LitHelp", text: "Thank you. I'll pass this to counsel right away and confirm by email." },
    ],
    actionItems: [
      { item: "Update the calendar: status conference moved to next Thursday, 9:00 a.m.", due: "Today" },
      { item: "Notify the client and co-counsel of the new date" },
      { item: "File any required notice of the rescheduled conference", due: "Per local rules" },
    ],
    voice,
    voiceMode,
  };
}

let aiClient: GoogleGenAI | null = null;
function getAi(): GoogleGenAI | null {
  if (!process.env.AI_INTEGRATIONS_GEMINI_API_KEY || !process.env.AI_INTEGRATIONS_GEMINI_BASE_URL) return null;
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
      httpOptions: { apiVersion: "", baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL },
    });
  }
  return aiClient;
}

async function aiReport(task: LitHelpTask, settings: LitHelpSettings, base: LitHelpReport["content"]): Promise<LitHelpReport["content"] | null> {
  const ai = getAi();
  if (!ai) return null;
  const facts =
    task.kind === "scheduled_call"
      ? `An OUTGOING litigation call to "${task.recipient}" scheduled ${task.scheduledAt} (recurrence: ${task.recurrence}). Purpose/script: ${task.purpose || "not given"}.`
      : `An INCOMING call rule. The admin described it as: "${task.description}". Trigger: ${task.summary?.trigger}. Action: ${task.summary?.action}. Greeting: ${settings.greeting || "default"}. Instructions: ${settings.instructions || "none"}.`;
  const prompt = `You write short DEMO reports for "LitHelp", a litigation call assistant. Nothing real happened: invent a plausible, fully fictional call. Never use real people, real cases, or real client data — use obviously fictional names like "Doe v. Example Corp.".
Task: ${facts}
Return ONLY JSON: {"summary": string (2-3 sentences), "transcript": [{"speaker": string, "text": string}] (4-6 short lines), "actionItems": [{"item": string, "due": string}] (2-4 litigation action items or deadlines)}.`;
  try {
    const result = await Promise.race([
      ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        config: { responseMimeType: "application/json" },
      }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 25_000)),
    ]);
    const text = (result as any).text || "";
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("no JSON object in AI response");
    const j = JSON.parse(m[0]);
    if (typeof j.summary !== "string" || !Array.isArray(j.transcript) || !Array.isArray(j.actionItems)) {
      throw new Error("AI response did not match the report shape");
    }
    const transcript = j.transcript
      .filter((l: any) => l && typeof l.speaker === "string" && typeof l.text === "string")
      .slice(0, 8)
      .map((l: any) => ({ speaker: l.speaker.slice(0, 60), text: l.text.slice(0, 400) }));
    const actionItems = j.actionItems
      .filter((a: any) => a && typeof a.item === "string")
      .slice(0, 6)
      .map((a: any) => ({ item: a.item.slice(0, 300), ...(typeof a.due === "string" && a.due ? { due: a.due.slice(0, 80) } : {}) }));
    if (!transcript.length || !actionItems.length) throw new Error("AI response had an empty transcript or action list");
    return { ...base, summary: j.summary.slice(0, 1200), transcript, actionItems };
  } catch (err: any) {
    console.warn("[lithelp] AI demo report unavailable, using sample text:", err?.message || err);
    return null;
  }
}

export async function generateDemoReport(
  userId: string,
  taskId: number,
  opts: { cloneName?: string | null; useAi?: boolean } = {},
): Promise<LitHelpTask | null> {
  const task = await getTask(userId, taskId);
  if (!task) return null;
  const settings = await getSettings(userId);
  const base = sampleReport(task, settings, opts.cloneName);
  const ai = opts.useAi === false ? null : await aiReport(task, settings, base);
  const content = ai ?? base;
  await sessionPool.query(
    `INSERT INTO lithelp_reports (task_id, user_id, source, content, is_demo, created_at)
     VALUES ($1,$2,$3,$4::jsonb,true,now())
     ON CONFLICT (task_id) DO UPDATE SET source=$3, content=$4::jsonb, is_demo=true, created_at=now()`,
    [taskId, userId, ai ? "ai" : "sample", JSON.stringify(content)],
  );
  return getTask(userId, taskId);
}

// ---------------------------------------------------------------------------
// Demo-data lifecycle hooks
// ---------------------------------------------------------------------------

async function tablesExist(): Promise<boolean> {
  const { rows } = await sessionPool.query(`SELECT to_regclass('lithelp_tasks') IS NOT NULL AS ok`);
  return rows[0]?.ok === true;
}

/** Seed one example call + one ACR rule (each with a sample report) for the admin who pressed seed. */
export async function seedLitHelpDemo(userId: string | null | undefined): Promise<number> {
  if (!userId) return 0;
  await ensureLitHelpTables();
  await sessionPool.query(`DELETE FROM lithelp_tasks WHERE user_id = $1 AND is_demo = true AND title LIKE '[DEMO]%'`, [userId]);
  const settings = await getSettings(userId);
  const call = await sessionPool.query(
    `INSERT INTO lithelp_tasks (user_id, kind, title, recipient, scheduled_at, purpose, recurrence, status, is_demo)
     VALUES ($1,'scheduled_call','[DEMO] Call opposing counsel','Opposing counsel (fictional)', now() + interval '1 day',
             'Confirm deposition date and discovery schedule','none','scheduled',true) RETURNING id`,
    [userId],
  );
  const desc = "[DEMO] When the court clerk calls and I don't answer, take a message and notify me.";
  const rule = await sessionPool.query(
    `INSERT INTO lithelp_tasks (user_id, kind, title, description, summary, status, is_demo)
     VALUES ($1,'acr_task','[DEMO] Court clerk calls',$2,$3::jsonb,'waiting',true) RETURNING id`,
    [userId, desc, JSON.stringify(summarizeAcrDescription(desc, settings))],
  );
  await generateDemoReport(userId, call.rows[0].id, { useAi: false });
  await generateDemoReport(userId, rule.rows[0].id, { useAi: false });
  return 4; // 2 tasks + 2 reports
}

export async function clearLitHelpDemo(): Promise<number> {
  if (!(await tablesExist())) return 0;
  const reports = await sessionPool.query(`DELETE FROM lithelp_reports WHERE is_demo = true`);
  const tasks = await sessionPool.query(`DELETE FROM lithelp_tasks WHERE is_demo = true`);
  return (reports.rowCount || 0) + (tasks.rowCount || 0);
}

export async function countLitHelpDemo(): Promise<number> {
  if (!(await tablesExist())) return 0;
  const { rows } = await sessionPool.query(
    `SELECT (SELECT COUNT(*) FROM lithelp_reports WHERE is_demo = true)::int
          + (SELECT COUNT(*) FROM lithelp_tasks WHERE is_demo = true)::int AS n`,
  );
  return Number(rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------
// Demo reading audio cache
// ---------------------------------------------------------------------------

export function passageHash(): string {
  return createHash("sha256").update(DEMO_PASSAGE.text).digest("hex").slice(0, 16);
}

export async function getCachedAudio(cacheKey: string): Promise<{ id: string } | null> {
  await ensureLitHelpTables();
  const { rows } = await sessionPool.query(`SELECT id FROM lithelp_demo_audio WHERE cache_key = $1`, [cacheKey]);
  return rows[0] ? { id: rows[0].id } : null;
}

export async function storeAudio(cacheKey: string, mime: string, audio: Buffer): Promise<string> {
  await ensureLitHelpTables();
  await sessionPool.query(
    `INSERT INTO lithelp_demo_audio (id, cache_key, mime, audio) VALUES ($1,$2,$3,$4) ON CONFLICT (cache_key) DO NOTHING`,
    [randomUUID(), cacheKey, mime, audio],
  );
  const hit = await getCachedAudio(cacheKey);
  if (!hit) throw new Error("Audio cache write failed");
  return hit.id;
}

export async function readAudio(id: string): Promise<{ mime: string; audio: Buffer } | null> {
  await ensureLitHelpTables();
  const { rows } = await sessionPool.query(`SELECT mime, audio FROM lithelp_demo_audio WHERE id = $1`, [id]);
  return rows[0] ? { mime: rows[0].mime, audio: rows[0].audio } : null;
}
