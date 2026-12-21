import {optionalClient} from "./optional-client";
// Org-wide AI Harness (Task #635) — /api/agents/harness
//
// The gorse.dotmobile.app organization-wide agent workspace, modeled on QM's
// harness concepts (concurrent sessions, per-user scoped memory, an org
// security posture, admin control, full auditability) but built on this
// app's existing AI infrastructure:
//   - a "harness" ToolSurface enforced in ai-tools/registry.ts — org-wide
//     read tools across surfaces plus confirmation-gated writes; destructive
//     tools are hard-denied in every posture;
//   - the standard pending-confirmation flow;
//   - QM-style multi-session chat: each session is its own named, persistent
//     thread (ai_harness_sessions), so the session-scoped sub-routes are
//     ScopedAgentChat-compatible (`/sessions/:id/{thread,chat,context,...}`);
//   - per-user durable memory notes fed into the system prompt, editable by
//     the agent only via confirmation-gated tools;
//   - an org security posture (strict/auto) persisted server-side and
//     enforced at tool-execution time (see harness-settings.ts).
//
// Owner/Admin only: every route is gated by requireAdmin.

import { Router, type Request } from "express";
import { GoogleGenAI } from "@google/genai";
import { requireAdmin, requireOwner, getEffectiveRole } from "./middleware/auth";
import type { User } from "@shared/schema";
import { logUserActivity } from "./middleware/activity-logger";
import {
  executeTool,
  getAvailableTools,
  toGeminiFunctionDeclarations,
  getToolsCatalogSummary,
  clearPendingAiTool,
  findPendingAiTool,
  hashAiToolArgs,
  listPendingConfirmations,
  cancelPendingConfirmation,
  executePendingConfirmation,
  HARNESS_HARD_DENIED_TOOLS,
  type ToolRole,
} from "./ai-tools/registry";
import { sessionPool } from "@shared/db";
import {
  listSessions,
  createSession,
  getSession,
  renameSession,
  saveSessionMessages,
  deleteSession,
  listMemoryNotes,
  addMemoryNote,
  updateMemoryNote,
  deleteMemoryNote,
  buildMemoryContext,
} from "./harness-store";
import { getHarnessPosture, setHarnessPosture } from "./harness-settings";

const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));

const AGENT_KEY = "harness-agent";
const SURFACE = "harness" as const;
const SOURCE = "harness-agent" as const;

function resolveRole(req: Request): ToolRole {
  const user = req.user as User | undefined;
  const effective = (getEffectiveRole(req) || user?.role || "admin") as string;
  return (effective === "owner" ? "owner" : "admin") as ToolRole;
}

function buildSystemPrompt(role: ToolRole, posture: string, memoryBlock: string): string {
  return `You are the Dot AI Harness, the gorse.dotmobile.app organization-wide agent workspace on the Admin AI Harness page. You help ${role === "owner" ? "the Platform Owner" : "a Platform Admin"} work across the whole platform — network, subscribers (aggregate only), billing, brands, support, maintenance operations, governance, and the BI catalog — and you are the index that points people to the specialist page agents (MOP, Support, RoE, Network 360, My Network, Brand Onboarding, BI).

Ground rules, enforced server-side (never rely on the prompt alone):
- You have READ access across the org plus a small set of confirmation-gated writes. Every write requires an explicit user confirmation turn (a clear "yes"/"confirm") before it runs.
- Destructive operations (deleting plans/brands, suspending/deactivating lines, SIM swaps, number changes, SMS, billing runs/approvals, profile edits) are HARD-DENIED here in every security posture. Point the user to the dedicated admin page instead.
- Subscriber CPNI lookups are not available on the harness — direct people to the Network 360 agent or User 360 pages, which have the proper two-stage CPNI acknowledgement flow.
- Current org security posture: ${posture.toUpperCase()}. ${posture === "strict" ? "STRICT: every tool call — reads included — requires a user confirmation turn. Expect confirmations and relay each summary to the user." : "AUTO: reads run directly; writes require confirmation."}

Scoped memory: you have durable per-user memory notes (below). Use them to personalize your help. You may save/update/remove notes with the harness_*_memory tools — each change requires user confirmation. Only store stable, useful, non-sensitive facts and preferences; never store passwords, keys, or subscriber PII.
${memoryBlock ? `\n--- YOUR MEMORY NOTES FOR THIS USER ---\n${memoryBlock}\n--- END MEMORY NOTES ---\n` : "\n(You have no memory notes for this user yet.)\n"}
Never invent data — if a tool returns nothing, say so plainly. Be concise and use simple, everyday language.

--- HARNESS TOOL REGISTRY ---
You have ONLY the following tools. Call them only when needed. Never call a tool not listed here.
${getToolsCatalogSummary(role, SURFACE)}
--- END HARNESS TOOL REGISTRY ---`;
}

// Static directory of the native page-scoped agents (the harness is the
// org-wide index of agents). Catalog agents are appended from
// ai_configurations at request time.
const SCOPED_AGENT_DIRECTORY = [
  { key: "harness-agent", name: "AI Harness (this agent)", surface: "harness", href: "/admin/ai-harness", access: "Owner/Admin", description: "Org-wide agent workspace: sessions, scoped memory, security posture." },
  { key: "mop-agent", name: "MOP Agent", surface: "mop", href: "/admin/maintenance-operations", access: "Owner/Admin", description: "Maintenance operations & retrospectives." },
  { key: "support-agent", name: "L1/L2/L3 Support Agent", surface: "support", href: "/agent", access: "Staff", description: "Ticket queue triage (read-only)." },
  { key: "roe-agent", name: "Rules of Engagement Agent", surface: "roe", href: "/admin/ethos", access: "Owner/Admin", description: "Doctrine & role-model advisor." },
  { key: "network360-agent", name: "Network 360 Agent", surface: "network360", href: "/wnoc", access: "Staff", description: "Network health & CPNI-gated subscriber status." },
  { key: "my-network-agent", name: "My Network Agent", surface: "me_network360", href: "/network", access: "Subscriber (self-scoped)", description: "A subscriber's own coverage, roaming & preferences." },
  { key: "brand-onboarding-agent", name: "Brand Onboarding Agent", surface: "brand_onboarding", href: "/admin/brand-management", access: "Owner/Admin", description: "Organization & brand onboarding with API docs." },
  { key: "lithelp-agent", name: "LitHelp Agent", surface: "lithelp", href: "/admin/lithelp", access: "Owner/Admin", description: "Litigation call assistant (simulated calls & demo reports)." },
  { key: "bi-agent", name: "Business Intelligence Agent", surface: "bi", href: "/admin/business-intelligence", access: "Owner/Admin", description: "Data catalog, semantic layers & dashboards." },
];

export const harnessAgentRouter = Router();

// ----------------------------- Sessions ------------------------------------

harnessAgentRouter.get("/sessions", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    res.json({ sessions: await listSessions(user.id) });
  } catch (error) {
    console.error("[harness] list sessions error:", error);
    res.status(500).json({ error: "Failed to list sessions" });
  }
});

harnessAgentRouter.post("/sessions", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const session = await createSession(user.id, req.body?.title);
    try {
      await logUserActivity(user.id, "harness_session_created", "ai",
        `AI Harness session "${session.title}" created`, req, "harness_session", session.id, null);
    } catch { /* audit best-effort */ }
    res.status(201).json({ session });
  } catch (error: any) {
    if (error?.status === 400) return res.status(400).json({ error: error.message });
    console.error("[harness] create session error:", error);
    res.status(500).json({ error: "Failed to create session" });
  }
});

harnessAgentRouter.patch("/sessions/:id", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const ok = await renameSession(user.id, req.params.id, req.body?.title);
    if (!ok) return res.status(404).json({ error: "Session not found" });
    try {
      await logUserActivity(user.id, "harness_session_renamed", "ai",
        `AI Harness session renamed to "${String(req.body?.title || "").slice(0, 80)}"`, req, "harness_session", req.params.id, null);
    } catch { /* audit best-effort */ }
    res.json({ ok: true });
  } catch (error) {
    console.error("[harness] rename session error:", error);
    res.status(500).json({ error: "Failed to rename session" });
  }
});

harnessAgentRouter.delete("/sessions/:id", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const ok = await deleteSession(user.id, req.params.id);
    if (!ok) return res.status(404).json({ error: "Session not found" });
    try {
      await logUserActivity(user.id, "harness_session_deleted", "ai",
        "AI Harness session deleted", req, "harness_session", req.params.id, null);
    } catch { /* audit best-effort */ }
    res.json({ ok: true });
  } catch (error) {
    console.error("[harness] delete session error:", error);
    res.status(500).json({ error: "Failed to delete session" });
  }
});

// -------- Session-scoped routes (ScopedAgentChat-compatible shape) ----------

harnessAgentRouter.get("/sessions/:id/thread", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const session = await getSession(user.id, req.params.id);
    if (!session) return res.status(404).json({ error: "Session not found" });
    res.json({ title: session.title, messages: session.messages });
  } catch (error) {
    console.error("[harness] thread load error:", error);
    res.status(500).json({ error: "Failed to load chat history" });
  }
});

harnessAgentRouter.put("/sessions/:id/thread", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const { title, messages } = req.body || {};
    if (!Array.isArray(messages)) {
      return res.status(400).json({ error: "messages must be an array" });
    }
    const existing = await getSession(user.id, req.params.id);
    if (!existing) return res.status(404).json({ error: "Session not found" });
    await saveSessionMessages(user.id, req.params.id, title || existing.title, messages);
    res.json({ ok: true });
  } catch (error) {
    console.error("[harness] thread save error:", error);
    res.status(500).json({ error: "Failed to save chat history" });
  }
});

harnessAgentRouter.post("/sessions/:id/chat", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const { message, history } = req.body;

    if (!message || typeof message !== "string" || message.trim().length < 1) {
      return res.status(400).json({ error: "Message is required" });
    }
    if (message.length > 2000) {
      return res.status(400).json({ error: "Message too long (max 2000 characters)" });
    }
    if (history && !Array.isArray(history)) {
      return res.status(400).json({ error: "Invalid conversation history" });
    }
    if (Array.isArray(history)) {
      if (history.length > 20) {
        return res.status(400).json({ error: "Conversation history too long (max 20 messages)" });
      }
      for (const item of history) {
        if (!item || typeof item.content !== "string" || !["user", "assistant"].includes(item.role)) {
          return res.status(400).json({ error: "Invalid history item format" });
        }
        if (item.content.length > 5000) {
          return res.status(400).json({ error: "History message too long" });
        }
      }
    }

    const session = await getSession(user.id, req.params.id);
    if (!session) return res.status(404).json({ error: "Session not found" });

    const role = resolveRole(req);
    const [posture, memoryBlock] = await Promise.all([
      getHarnessPosture(),
      buildMemoryContext(user.id),
    ]);
    const tools = getAvailableTools(role, SURFACE);
    const functionDeclarations = toGeminiFunctionDeclarations(tools);
    const systemPrompt = buildSystemPrompt(role, posture, memoryBlock);

    const contents: any[] = [];
    if (Array.isArray(history)) {
      for (const msg of history.slice(-10)) {
        if (msg.role === "user" || msg.role === "assistant") {
          contents.push({
            role: msg.role === "assistant" ? "model" : "user",
            parts: [{ text: msg.content }],
          });
        }
      }
    }
    contents.push({ role: "user", parts: [{ text: message }] });

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    const MAX_ITER = 5;
    let finalText = "";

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
        parts: fcalls.map((fc) => ({
          functionCall: { name: fc.name, args: fc.args || {} },
        })),
      });

      const responseParts: any[] = [];
      for (const fc of fcalls) {
        const result = await executeTool(
          fc.name,
          fc.args || {},
          { req, userId: user.id, role, userMessage: message },
          SOURCE,
        );
        res.write(
          `data: ${JSON.stringify({
            actionExecuted: {
              action: fc.name,
              success: result.success,
              message: result.message,
              data: result.data,
              needsConfirmation: !!result.needsConfirmation,
            },
          })}\n\n`,
        );
        responseParts.push({
          functionResponse: {
            name: fc.name,
            response: {
              success: result.success,
              message: result.message,
              data: result.data ?? null,
              needsConfirmation: !!result.needsConfirmation,
              notPermitted: !!result.notPermitted,
            },
          },
        });
      }
      contents.push({ role: "user", parts: responseParts });
    }

    if (!finalText) {
      finalText = "I ran the requested operations — see the results above for details.";
    }

    res.write(`data: ${JSON.stringify({ content: finalText, role })}\n\n`);
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  } catch (error) {
    console.error("[harness] chat error:", error);
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: "Failed to process your request." })}\n\n`);
      res.end();
    } else {
      res.status(500).json({ error: "Failed to process your request. Please try again." });
    }
  }
});

harnessAgentRouter.get("/sessions/:id/context", requireAdmin, async (req, res) => {
  try {
    const role = resolveRole(req);
    const posture = await getHarnessPosture();
    res.json({
      role,
      posture,
      suggestedQuestions: [
        "Give me an org-wide health summary",
        "Which brands are launch-ready and what's in the support queue?",
        "Summarize billing anomalies and recent maintenance operations",
        "Remember that I prefer weekly summaries on Mondays",
      ],
      capabilities: [
        "Org-wide reads: network, billing, brands, support, MOPs, governance, BI",
        "Confirmation-gated writes (brands, plans, retrospectives, BI catalog)",
        "Durable per-user memory notes (with confirmation)",
        `Security posture: ${posture} — destructive tools always hard-denied`,
      ],
      welcomeMessage:
        "Hi! I'm the org-wide AI Harness. I can read across the whole platform, point you to the specialist agents, and remember your preferences. Writes always require your confirmation, and destructive operations are hard-denied here.",
    });
  } catch (error) {
    console.error("[harness] context error:", error);
    res.status(500).json({ error: "Failed to fetch assistant context" });
  }
});

harnessAgentRouter.get("/sessions/:id/pending-confirmations", requireAdmin, async (req, res) => {
  try {
    res.json({ pending: listPendingConfirmations(req, SURFACE) });
  } catch (error) {
    console.error("[harness] list pending confirmations error:", error);
    res.status(500).json({ error: "Failed to list pending confirmations" });
  }
});

harnessAgentRouter.post("/sessions/:id/pending-confirmations/clear", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const { tool, argsHash, args } = req.body || {};
    if (!tool || typeof tool !== "string") {
      return res.status(400).json({ error: "tool is required" });
    }
    let hash: string | null = null;
    if (typeof argsHash === "string" && /^[a-f0-9]{1,64}$/i.test(argsHash)) {
      hash = argsHash;
    } else if (args !== undefined) {
      hash = hashAiToolArgs(args);
    }
    if (!hash) {
      return res.status(400).json({ error: "argsHash or args is required" });
    }
    const existing = findPendingAiTool(req, tool, hash, SURFACE);
    const cleared = clearPendingAiTool(req, tool, hash, SURFACE);
    try {
      await logUserActivity(
        user.id,
        `${AGENT_KEY}_tool_cancelled`,
        "ai",
        cleared
          ? `${AGENT_KEY} tool ${tool} cancelled by user — pending entry cleared${existing?.summary ? ` (${existing.summary})` : ""}`
          : `${AGENT_KEY} tool ${tool} cancel requested but no matching pending entry`,
        req,
        "ai_tool",
        null,
        { tool, argsHash: hash, cleared, summary: existing?.summary || null },
      );
    } catch { /* audit best-effort */ }
    res.json({ ok: true, cleared, tool, argsHash: hash });
  } catch (error) {
    console.error("[harness] cancel pending AI tool error:", error);
    res.status(500).json({ error: "Failed to clear pending confirmation" });
  }
});

harnessAgentRouter.post("/sessions/:id/confirm-confirmation", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const role = resolveRole(req);
    const { tool, argsHash } = req.body || {};
    if (!tool || typeof tool !== "string" || !argsHash || typeof argsHash !== "string") {
      return res.status(400).json({ error: "tool and argsHash are required" });
    }
    const result = await executePendingConfirmation(
      tool,
      argsHash,
      { req, userId: user.id, role },
      SURFACE,
    );
    res.json({
      ok: result.success,
      action: tool,
      success: result.success,
      message: result.message,
      data: result.data ?? null,
      notPermitted: !!result.notPermitted,
    });
  } catch (error) {
    console.error("[harness] confirm pending confirmation error:", error);
    res.status(500).json({ error: "Failed to confirm pending action" });
  }
});

harnessAgentRouter.post("/sessions/:id/cancel-confirmation", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const { tool, argsHash } = req.body || {};
    if (!tool || typeof tool !== "string" || !argsHash || typeof argsHash !== "string") {
      return res.status(400).json({ error: "tool and argsHash are required" });
    }
    const removed = cancelPendingConfirmation(req, tool, argsHash, SURFACE);
    if (removed) {
      try {
        await logUserActivity(
          user.id,
          `${AGENT_KEY}_tool_confirmation_cancelled`,
          "ai",
          `${AGENT_KEY} tool ${tool} confirmation cancelled by user`,
          req,
          "ai_tool",
          null,
          { tool, argsHash },
        );
      } catch { /* audit best-effort */ }
    }
    res.json({ ok: true, removed });
  } catch (error) {
    console.error("[harness] cancel pending confirmation error:", error);
    res.status(500).json({ error: "Failed to cancel pending confirmation" });
  }
});

// ------------------------------ Memory --------------------------------------

harnessAgentRouter.get("/memory", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    res.json({ notes: await listMemoryNotes(user.id) });
  } catch (error) {
    console.error("[harness] list memory error:", error);
    res.status(500).json({ error: "Failed to list memory notes" });
  }
});

harnessAgentRouter.post("/memory", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const note = await addMemoryNote(user.id, req.body?.content);
    try {
      await logUserActivity(user.id, "harness_memory_added", "ai",
        "AI Harness memory note added by user", req, "harness_memory", note.id, null);
    } catch { /* audit best-effort */ }
    res.status(201).json({ note });
  } catch (error: any) {
    if (error?.status === 400) return res.status(400).json({ error: error.message });
    console.error("[harness] add memory error:", error);
    res.status(500).json({ error: "Failed to add memory note" });
  }
});

harnessAgentRouter.patch("/memory/:id", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const ok = await updateMemoryNote(user.id, req.params.id, req.body?.content);
    if (!ok) return res.status(404).json({ error: "Memory note not found" });
    try {
      await logUserActivity(user.id, "harness_memory_updated", "ai",
        "AI Harness memory note updated by user", req, "harness_memory", req.params.id, null);
    } catch { /* audit best-effort */ }
    res.json({ ok: true });
  } catch (error: any) {
    if (error?.status === 400) return res.status(400).json({ error: error.message });
    console.error("[harness] update memory error:", error);
    res.status(500).json({ error: "Failed to update memory note" });
  }
});

harnessAgentRouter.delete("/memory/:id", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const ok = await deleteMemoryNote(user.id, req.params.id);
    if (!ok) return res.status(404).json({ error: "Memory note not found" });
    try {
      await logUserActivity(user.id, "harness_memory_deleted", "ai",
        "AI Harness memory note deleted by user", req, "harness_memory", req.params.id, null);
    } catch { /* audit best-effort */ }
    res.json({ ok: true });
  } catch (error) {
    console.error("[harness] delete memory error:", error);
    res.status(500).json({ error: "Failed to delete memory note" });
  }
});

// ---------------------------- Security posture ------------------------------

harnessAgentRouter.get("/posture", requireAdmin, async (_req, res) => {
  try {
    const posture = await getHarnessPosture();
    res.json({
      posture,
      postures: [
        { value: "strict", label: "Strict", description: "Every tool call — reads included — requires an explicit confirmation.", available: true },
        { value: "auto", label: "Auto", description: "Reads run directly; write tools require confirmation (default).", available: true },
        { value: "dangerous", label: "Dangerous", description: "Auto-approve everything (QM concept). Disabled on this platform.", available: false },
      ],
      hardDeniedTools: Array.from(HARNESS_HARD_DENIED_TOOLS).sort(),
    });
  } catch (error) {
    console.error("[harness] get posture error:", error);
    res.status(500).json({ error: "Failed to load security posture" });
  }
});

harnessAgentRouter.put("/posture", requireOwner, async (req, res) => {
  try {
    const user = req.user as User;
    const posture = await setHarnessPosture(String(req.body?.posture || ""), user.id);
    try {
      await logUserActivity(user.id, "harness_posture_changed", "security",
        `AI Harness security posture set to "${posture}" by Owner`, req, "harness_settings", null, { posture });
    } catch { /* audit best-effort */ }
    res.json({ ok: true, posture });
  } catch (error: any) {
    if (error?.status === 400) return res.status(400).json({ error: error.message });
    console.error("[harness] set posture error:", error);
    res.status(500).json({ error: "Failed to update security posture" });
  }
});

// ---------------------------- Agent directory -------------------------------

harnessAgentRouter.get("/directory", requireAdmin, async (_req, res) => {
  try {
    let catalog: any[] = [];
    try {
      const { getAiAgents } = await import("./storage");
      const agents = await getAiAgents();
      catalog = (agents || []).map((a: any) => ({
        id: a.id,
        name: a.name,
        provider: a.provider,
        modelId: a.modelId ?? a.model_id,
        isActive: !!(a.isActive ?? a.is_active),
        mcpConnectionStatus: a.mcpConnectionStatus ?? a.mcp_connection_status ?? null,
      }));
    } catch (e) {
      console.error("[harness] catalog load error:", e);
    }
    res.json({ scopedAgents: SCOPED_AGENT_DIRECTORY, catalogAgents: catalog });
  } catch (error) {
    console.error("[harness] directory error:", error);
    res.status(500).json({ error: "Failed to load agent directory" });
  }
});

// ---------------------------- Recent activity -------------------------------

harnessAgentRouter.get("/activity", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const r = await sessionPool.query(
      `SELECT id, action, action_category, description, created_at::text AS created_at
         FROM user_activity_logs
        WHERE user_id = $1
          AND (action LIKE 'harness%' OR metadata->>'source' = 'harness-agent')
        ORDER BY created_at DESC
        LIMIT 25`,
      [user.id],
    );
    res.json({
      activity: r.rows.map((row: any) => ({
        id: row.id,
        action: row.action,
        category: row.action_category,
        description: row.description,
        createdAt: row.created_at,
      })),
    });
  } catch (error) {
    console.error("[harness] activity error:", error);
    res.status(500).json({ error: "Failed to load harness activity" });
  }
});
