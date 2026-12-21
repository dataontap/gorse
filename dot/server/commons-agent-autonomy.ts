import {optionalClient} from "./optional-client";
// Autonomous agent channels in Commons (Task #623).
//
// Every addressable Commons agent gets a dedicated open "HQ" channel, seeded
// idempotently at startup with the agent as its only initial member. On a
// schedule (and via a staff "Suggest now" trigger), each agent reviews its
// domain with its EXISTING surface-scoped read-only tools and posts a
// structured suggestion message: a short insight plus 1–3 suggested next
// actions / proposed tasks, each persisted as a proposal record.
//
// Everything stops at the proposal stage: proposals only move proposed →
// acknowledged/dismissed; there is deliberately NO execution path, and
// confirmation-gated (write) tools are excluded from the run exactly as they
// are for Commons chat dispatch.
//
// All SQL goes through the plain pg pool (sessionPool) — Commons convention;
// the neon-http drizzle driver misparses booleans/timestamps.

import { createHash, randomUUID } from "crypto";
import { GoogleGenAI } from "@google/genai";
import { sessionPool } from "@shared/db";
import {
  executeTool,
  getAvailableTools,
  toGeminiFunctionDeclarations,
  type ToolRole,
} from "./ai-tools/registry";
import { COMMONS_AGENT_DEFS, COMMONS_AGENT_BY_KEY, type CommonsAgentDef } from "./commons-actors";
import { insertMessage, type MessageRow } from "./commons-store";
import { wsManager } from "./websocket";

const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));

// ---------------------------------------------------------------------------
// Agent home channels
// ---------------------------------------------------------------------------

export function agentHomeChannelName(def: CommonsAgentDef): string {
  return `${def.name} HQ`;
}

/** Idempotently ensure each addressable agent has its open HQ channel with
 * the agent as a member. Identified by (created_by_actor_id = agent actor,
 * type = channel) so renames by admins don't cause duplicates. */
export async function seedAgentHomeChannels(): Promise<void> {
  for (const def of COMMONS_AGENT_DEFS) {
    if (!def.addressable) continue;
    const actorId = `agent:${def.key}`;
    try {
      const { rows } = await sessionPool.query(
        `SELECT id FROM commons_conversations
          WHERE type = 'channel' AND created_by_actor_id = $1 LIMIT 1`,
        [actorId],
      );
      let convId: string;
      if (rows[0]) {
        convId = rows[0].id;
      } else {
        convId = randomUUID();
        await sessionPool.query(
          `INSERT INTO commons_conversations (id, type, name, topic, visibility, created_by_actor_id)
           VALUES ($1,'channel',$2,$3,'open',$4)`,
          [
            convId,
            agentHomeChannelName(def),
            `Home channel of the ${def.name}. It posts periodic insights and proposed next actions here — join to review them or chat with the agent.`,
            actorId,
          ],
        );
        console.log(`[commons-autonomy] seeded home channel "${agentHomeChannelName(def)}"`);
      }
      await sessionPool.query(
        `INSERT INTO commons_conversation_members (conversation_id, actor_id, actor_kind, added_by_actor_id)
         VALUES ($1,$2,'ai_agent',$2) ON CONFLICT DO NOTHING`,
        [convId, actorId],
      );
    } catch (err) {
      console.error(`[commons-autonomy] seeding home channel for ${def.key} failed:`, err);
    }
  }
}

export async function getAgentHomeChannelId(agentKey: string): Promise<string | null> {
  const { rows } = await sessionPool.query(
    `SELECT id FROM commons_conversations
      WHERE type = 'channel' AND created_by_actor_id = $1 LIMIT 1`,
    [`agent:${agentKey}`],
  );
  return rows[0]?.id ?? null;
}

// ---------------------------------------------------------------------------
// Proposal storage (commons_agent_proposals)
// ---------------------------------------------------------------------------

export type ProposalKind = "insight" | "suggested_action" | "proposed_task";
export type ProposalStatus = "proposed" | "acknowledged" | "dismissed";

export interface ProposalRow {
  id: string;
  agentKey: string;
  conversationId: string;
  messageId: string | null;
  kind: ProposalKind;
  title: string;
  rationale: string;
  domain: string;
  status: ProposalStatus;
  statusChangedByActorId: string | null;
  statusChangedAt: string | null;
  linkedArtifactType: string | null; // "ticket" | "mop"
  linkedArtifactId: string | null;
  createdAt: string;
}

function mapProposal(r: any): ProposalRow {
  return {
    id: r.id,
    agentKey: r.agent_key,
    conversationId: r.conversation_id,
    messageId: r.message_id,
    kind: r.kind,
    title: r.title,
    rationale: r.rationale,
    domain: r.domain,
    status: r.status,
    statusChangedByActorId: r.status_changed_by_actor_id,
    statusChangedAt: r.status_changed_at?.toISOString?.() ?? (r.status_changed_at ? String(r.status_changed_at) : null),
    linkedArtifactType: r.linked_artifact_type ?? null,
    linkedArtifactId: r.linked_artifact_id ?? null,
    createdAt: r.created_at?.toISOString?.() ?? String(r.created_at),
  };
}

export async function listProposals(filter: {
  agentKey?: string;
  conversationId?: string;
  status?: ProposalStatus;
  limit?: number;
}): Promise<ProposalRow[]> {
  const params: any[] = [];
  let where = "TRUE";
  if (filter.agentKey) {
    params.push(filter.agentKey);
    where += ` AND agent_key = $${params.length}`;
  }
  if (filter.conversationId) {
    params.push(filter.conversationId);
    where += ` AND conversation_id = $${params.length}`;
  }
  if (filter.status) {
    params.push(filter.status);
    where += ` AND status = $${params.length}`;
  }
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 500);
  const { rows } = await sessionPool.query(
    `SELECT * FROM commons_agent_proposals WHERE ${where} ORDER BY created_at DESC LIMIT ${limit}`,
    params,
  );
  return rows.map(mapProposal);
}

export async function getProposal(id: string): Promise<ProposalRow | null> {
  const { rows } = await sessionPool.query(`SELECT * FROM commons_agent_proposals WHERE id = $1`, [id]);
  return rows[0] ? mapProposal(rows[0]) : null;
}

/** Atomically claim the artifact slot so a concurrent request cannot sneak in
 * and create a second artifact. Sets both columns to the sentinel 'pending'
 * only if they are currently NULL (i.e., no artifact has been started yet).
 * Returns true when this caller won the race, false when someone else did. */
export async function claimProposalArtifactSlot(id: string): Promise<boolean> {
  const result = await sessionPool.query(
    `UPDATE commons_agent_proposals
        SET linked_artifact_type = 'pending', linked_artifact_id = 'pending'
      WHERE id = $1 AND linked_artifact_id IS NULL`,
    [id],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Finalise a previously claimed artifact slot with the real type + id.
 * Only call this after claimProposalArtifactSlot returned true. */
export async function linkProposalArtifact(
  id: string,
  artifactType: "ticket" | "mop",
  artifactId: string,
): Promise<ProposalRow | null> {
  const { rows } = await sessionPool.query(
    `UPDATE commons_agent_proposals
        SET linked_artifact_type = $2, linked_artifact_id = $3
      WHERE id = $1 RETURNING *`,
    [id, artifactType, artifactId],
  );
  return rows[0] ? mapProposal(rows[0]) : null;
}

/** Roll back a pending claim if artifact creation failed. */
export async function releaseProposalArtifactSlot(id: string): Promise<void> {
  await sessionPool.query(
    `UPDATE commons_agent_proposals
        SET linked_artifact_type = NULL, linked_artifact_id = NULL
      WHERE id = $1 AND linked_artifact_id = 'pending'`,
    [id],
  );
}

/** proposed → acknowledged | dismissed. No execution path exists. */
export async function setProposalStatus(
  id: string,
  status: "acknowledged" | "dismissed",
  byActorId: string,
): Promise<ProposalRow | null> {
  const { rows } = await sessionPool.query(
    `UPDATE commons_agent_proposals
        SET status = $2, status_changed_by_actor_id = $3, status_changed_at = NOW()
      WHERE id = $1 AND status = 'proposed' RETURNING *`,
    [id, status, byActorId],
  );
  return rows[0] ? mapProposal(rows[0]) : null;
}

// ---------------------------------------------------------------------------
// Suggestion engine
// ---------------------------------------------------------------------------

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Synthetic request for autonomous (unattended) tool execution. Read-only,
 * non-confirmation tools only ever see this; it satisfies the audit helpers'
 * optional req usage (ip/user-agent) without a live session. */
function syntheticReq(systemUser: { id: string; role: string }): any {
  return {
    ip: "127.0.0.1",
    headers: { "user-agent": "commons-agent-autonomy" },
    socket: { remoteAddress: "127.0.0.1" },
    get: () => undefined,
    session: {},
    user: systemUser,
  };
}

async function pickSystemUser(): Promise<{ id: string; role: string } | null> {
  const { rows } = await sessionPool.query(
    `SELECT id, role FROM users
      WHERE enabled IS DISTINCT FROM false AND role IN ('owner','admin')
      ORDER BY (role = 'owner') DESC, created_at ASC NULLS LAST LIMIT 1`,
  );
  return rows[0] ?? null;
}

function autonomyRole(def: CommonsAgentDef): ToolRole {
  return (def.allowedRoles.includes("admin") ? "admin" : def.allowedRoles[0] ?? "admin") as ToolRole;
}

function buildAutonomyPrompt(def: CommonsAgentDef, toolNames: string[], openTitles: string[]): string {
  return `${def.persona}

You are performing a scheduled autonomous review of your domain for your Commons home channel. Use your read-only tools to take a compact snapshot of the current state, then respond with AT MOST 3 high-value suggestions.

Rules:
- Use ONLY the tools listed below; they are read-only. You cannot execute anything — every suggestion is a PROPOSAL for a human to review.
- Do not repeat suggestions that are still open. Currently open proposals: ${openTitles.length ? openTitles.map((t) => `"${t}"`).join(", ") : "(none)"}.
- If nothing has meaningfully changed and the open proposals still cover the state, return an empty suggestions array.
- Keep titles short and specific; rationales one or two sentences grounded in what the tools returned. Never invent data.

After using your tools, reply with ONLY a JSON object (no markdown fences) of this exact shape:
{"insight": "<1-3 sentence summary of the current state of your domain>", "suggestions": [{"kind": "suggested_action" | "proposed_task", "title": "...", "rationale": "..."}]}

Available tools: ${toolNames.join(", ") || "(none)"}`;
}

export interface SuggestionRunResult {
  agentKey: string;
  posted: boolean;
  reason?: string;
  proposalIds: string[];
  messageId?: string;
}

function broadcastOversight(event: {
  id: string;
  type: string;
  actorId: string;
  summary: string;
  conversationRef?: string | null;
}) {
  wsManager.broadcastToTopic("commons:oversight", {
    type: "commons_event",
    data: {
      ts: new Date().toISOString(),
      actorKind: "ai_agent",
      ...event,
    },
  });
}

const running = new Set<string>();

/** One autonomous suggestion run for an agent. Shared by the scheduler and
 * the staff "Suggest now" endpoint. */
export async function runAgentSuggestionCycle(
  agentKey: string,
  trigger: "schedule" | "manual",
  triggeredByActorId?: string,
): Promise<SuggestionRunResult> {
  const def = COMMONS_AGENT_BY_KEY[agentKey];
  if (!def?.addressable) {
    return { agentKey, posted: false, reason: "not an addressable agent", proposalIds: [] };
  }
  if (running.has(agentKey)) {
    return { agentKey, posted: false, reason: "a run is already in progress", proposalIds: [] };
  }
  running.add(agentKey);
  try {
    return await doRun(def, trigger, triggeredByActorId);
  } finally {
    running.delete(agentKey);
  }
}

async function doRun(
  def: CommonsAgentDef,
  trigger: "schedule" | "manual",
  triggeredByActorId?: string,
): Promise<SuggestionRunResult> {
  const agentKey = def.key;
  const actorId = `agent:${agentKey}`;
  const convId = await getAgentHomeChannelId(agentKey);
  if (!convId) return { agentKey, posted: false, reason: "home channel not seeded", proposalIds: [] };

  const systemUser = await pickSystemUser();
  if (!systemUser) return { agentKey, posted: false, reason: "no admin/owner user to attribute the run", proposalIds: [] };

  const role = autonomyRole(def);
  // Read-only rule: confirmation-gated (write) tools are excluded, exactly as
  // in Commons chat dispatch. Nothing here can create a pending confirmation.
  const tools = getAvailableTools(role, def.surface).filter((t) => !t.requiresConfirmation);
  const functionDeclarations = toGeminiFunctionDeclarations(tools);
  const allowedNames = new Set(tools.map((t) => t.name));

  const open = await listProposals({ agentKey, status: "proposed" });
  const openTitles = open.map((p) => p.title);
  const systemPrompt = buildAutonomyPrompt(def, tools.map((t) => t.name), openTitles);

  const req = syntheticReq(systemUser);
  const contents: any[] = [
    { role: "user", parts: [{ text: "Run your autonomous domain review now and respond with the JSON object." }] },
  ];
  const snapshotParts: string[] = [];
  let finalText = "";
  const MAX_ITER = 4;
  for (let iter = 0; iter < MAX_ITER; iter++) {
    const response: any = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents,
      config: {
        systemInstruction: systemPrompt,
        ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
      },
    });
    const fcalls: any[] = Array.isArray(response.functionCalls) ? response.functionCalls : [];
    if (fcalls.length === 0) {
      finalText = (response.text || "").trim();
      break;
    }
    contents.push({
      role: "model",
      parts: fcalls.map((fc) => ({ functionCall: { name: fc.name, args: fc.args || {} } })),
    });
    const responseParts: any[] = [];
    for (const fc of fcalls) {
      let result: { success: boolean; message: string; data?: any };
      if (!allowedNames.has(fc.name)) {
        result = { success: false, message: "This tool is not available in an autonomous Commons run (read-only tools only)." };
      } else {
        result = await executeTool(
          fc.name,
          fc.args || {},
          { req, userId: systemUser.id, role },
          def.source,
        );
      }
      if (result.success) {
        snapshotParts.push(`${fc.name}:${JSON.stringify(result.data ?? result.message)}`);
      }
      responseParts.push({
        functionResponse: {
          name: fc.name,
          response: { success: result.success, message: result.message, data: result.data ?? null },
        },
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  // Anti-spam: if the domain snapshot is byte-identical to the previous run's
  // and that run's proposals are still open, post nothing new.
  const snapshotHash = createHash("sha256").update(snapshotParts.sort().join("\n")).digest("hex");
  const { rows: lastRun } = await sessionPool.query(
    `SELECT metadata->>'snapshotHash' AS hash FROM commons_messages
      WHERE conversation_id = $1 AND actor_id = $2 AND metadata->>'kind' = 'agent_suggestions'
      ORDER BY created_at DESC LIMIT 1`,
    [convId, actorId],
  );
  if (lastRun[0]?.hash === snapshotHash && open.length > 0) {
    return { agentKey, posted: false, reason: "domain unchanged since last run with open proposals", proposalIds: [] };
  }

  // Parse the structured reply.
  let parsed: { insight?: string; suggestions?: Array<{ kind?: string; title?: string; rationale?: string }> } = {};
  try {
    const jsonText = finalText.replace(/^```(json)?/m, "").replace(/```$/m, "").trim();
    const start = jsonText.indexOf("{");
    const end = jsonText.lastIndexOf("}");
    if (start >= 0 && end > start) parsed = JSON.parse(jsonText.slice(start, end + 1));
  } catch {
    /* fall through — treated as no suggestions */
  }
  const insight = typeof parsed.insight === "string" ? parsed.insight.trim().slice(0, 1000) : "";
  const openNorm = new Set(openTitles.map(norm));
  const suggestions = (Array.isArray(parsed.suggestions) ? parsed.suggestions : [])
    .filter((s) => s && typeof s.title === "string" && s.title.trim())
    .map((s) => ({
      kind: (s.kind === "proposed_task" ? "proposed_task" : "suggested_action") as ProposalKind,
      title: s.title!.trim().slice(0, 200),
      rationale: typeof s.rationale === "string" ? s.rationale.trim().slice(0, 1000) : "",
    }))
    .filter((s) => !openNorm.has(norm(s.title)))
    .slice(0, 3);

  if (!insight && suggestions.length === 0) {
    return { agentKey, posted: false, reason: "no new suggestions", proposalIds: [] };
  }
  if (suggestions.length === 0 && open.length > 0) {
    // Insight-only rerun while proposals are still open — don't spam.
    return { agentKey, posted: false, reason: "no new suggestions beyond open proposals", proposalIds: [] };
  }

  // Persist proposals first (message id linked after the post).
  const proposalIds: string[] = [];
  const persisted: Array<{ id: string; kind: ProposalKind; title: string; rationale: string }> = [];
  if (insight) {
    const id = randomUUID();
    await sessionPool.query(
      `INSERT INTO commons_agent_proposals (id, agent_key, conversation_id, kind, title, rationale, domain, snapshot_hash)
       VALUES ($1,$2,$3,'insight',$4,$5,$6,$7)`,
      [id, agentKey, convId, insight.slice(0, 200), insight, def.surface, snapshotHash],
    );
    proposalIds.push(id);
    persisted.push({ id, kind: "insight", title: insight.slice(0, 200), rationale: insight });
  }
  for (const s of suggestions) {
    const id = randomUUID();
    await sessionPool.query(
      `INSERT INTO commons_agent_proposals (id, agent_key, conversation_id, kind, title, rationale, domain, snapshot_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, agentKey, convId, s.kind, s.title, s.rationale, def.surface, snapshotHash],
    );
    proposalIds.push(id);
    persisted.push({ id, ...s });
  }

  // Post the summary message attributed to the agent actor.
  const lines = [
    insight || `Autonomous review of the ${def.name} domain.`,
    ...suggestions.map((s, i) => `${i + 1}. ${s.title}`),
  ];
  const message: MessageRow = await insertMessage({
    conversationId: convId,
    actorId,
    actorKind: "ai_agent",
    content: lines.join("\n"),
    metadata: {
      kind: "agent_suggestions",
      trigger,
      ...(triggeredByActorId ? { triggeredByActorId } : {}),
      proposalIds,
      snapshotHash,
    },
  });
  await sessionPool.query(
    `UPDATE commons_agent_proposals SET message_id = $1 WHERE id = ANY($2::varchar[])`,
    [message.id, proposalIds],
  );

  // Live delivery: channel members + oversight feed.
  wsManager.broadcastToTopic(`commons:conv:${convId}`, { type: "commons_message", data: message });
  wsManager.broadcastToTopic(`commons:conv:${convId}`, {
    type: "commons_proposals_changed",
    data: { conversationId: convId, proposalIds },
  });
  broadcastOversight({
    id: `asr:${message.id}`,
    type: "agent_suggestion",
    actorId,
    summary: `Autonomous ${trigger} run: ${suggestions.length} new proposal(s) — ${insight.slice(0, 120) || "posted suggestions"}`,
    conversationRef: `commons:${convId}`,
  });

  console.log(`[commons-autonomy] ${agentKey} posted ${proposalIds.length} proposal record(s) (${trigger})`);
  return { agentKey, posted: true, proposalIds, messageId: message.id };
}

/** Broadcast a proposal status change (routes call this after the update). */
export function broadcastProposalStatus(p: ProposalRow) {
  wsManager.broadcastToTopic(`commons:conv:${p.conversationId}`, {
    type: "commons_proposal_status",
    data: { proposal: p },
  });
  broadcastOversight({
    id: `aps:${p.id}:${p.status}`,
    type: "agent_suggestion",
    actorId: p.statusChangedByActorId ?? "system",
    summary: `Proposal "${p.title.slice(0, 100)}" from ${COMMONS_AGENT_BY_KEY[p.agentKey]?.name ?? p.agentKey} marked ${p.status}`,
    conversationRef: `commons:${p.conversationId}`,
  });
}

// ---------------------------------------------------------------------------
// Scheduling — modest cadence with per-agent stagger + jitter
// ---------------------------------------------------------------------------

const CYCLE_MS = 6 * 60 * 60 * 1000; // each agent runs every 6h
const timers: NodeJS.Timeout[] = [];

export function scheduleCommonsAgentSuggestions() {
  stopCommonsAgentSuggestions();
  const defs = COMMONS_AGENT_DEFS.filter((d) => d.addressable);
  defs.forEach((def, i) => {
    // Stagger agents 7 minutes apart, first one 3 minutes after boot, with
    // up to 2 minutes of jitter so runs never align exactly.
    const initialDelay = 3 * 60_000 + i * 7 * 60_000 + Math.floor(Math.random() * 120_000);
    const t = setTimeout(() => {
      const fire = () =>
        runAgentSuggestionCycle(def.key, "schedule").catch((err) =>
          console.error(`[commons-autonomy] scheduled run for ${def.key} failed:`, err),
        );
      fire();
      timers.push(setInterval(fire, CYCLE_MS + Math.floor(Math.random() * 300_000)));
    }, initialDelay);
    timers.push(t);
  });
  console.log(`[commons-autonomy] scheduled autonomous suggestion runs for ${defs.length} agents (every ~6h, staggered)`);
}

export function stopCommonsAgentSuggestions() {
  for (const t of timers.splice(0)) clearTimeout(t as any);
}
