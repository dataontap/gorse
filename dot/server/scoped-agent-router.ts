import {optionalClient} from "./optional-client";
// Page-scoped AI agents (Task #508).
//
// A single factory that builds a fully self-contained Express router for a
// page-scoped AI agent, modelled on the Business Intelligence agent
// (server/routes-bi-assistant.ts). Each agent instance has:
//   - its own conversation thread (scoped_agent_threads, keyed by agentKey +
//     user) — never mixed with the global assistant, the BI agent, or any
//     other scoped agent;
//   - its own toolset (a dedicated ToolSurface) — enforced in both directions
//     by ai-tools/registry.ts so no toolset ever leaks across surfaces;
//   - a dedicated SSE streaming /chat endpoint reusing executeTool + the
//     confirm-before-write loop;
//   - a server-side role gate applied to every route.
//
// Network 360 additionally opts into a two-stage CPNI acknowledgement flow
// (the same one the global find_user tool uses) via `supportsCpniAck`.

import { Router, type RequestHandler, type Request } from "express";
import { GoogleGenAI } from "@google/genai";
import { getEffectiveRole } from "./middleware/auth";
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
  type ToolSurface,
  type ToolSource,
  type ToolRole,
} from "./ai-tools/registry";
import { db } from "@shared/db";
import { scopedAgentThreads } from "@shared/schema/bi";
import { and, eq } from "drizzle-orm";
import { setAssistantCpniAck } from "./ai-assistant-user-lookup";
import { recordCpniAccess } from "./cpni-audit";

const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));

export interface ScopedAgentConfig {
  // Stable key persisted in scoped_agent_threads.agent_key and used in logs.
  agentKey: string;
  // The ToolSurface this agent owns (isolates its tools).
  surface: ToolSurface;
  // The ToolSource passed to executeTool for this agent.
  source: ToolSource;
  // Human-friendly default thread title.
  defaultTitle: string;
  // Role gate applied to every route (requireAdmin / requireStaff / ...).
  roleGate: RequestHandler;
  // Resolve the clamped ToolRole for the request (honours view-as override).
  resolveRole: (req: Request) => ToolRole;
  // Build the system prompt for a resolved role + gathered context text.
  buildSystemPrompt: (role: ToolRole, contextData: string) => string;
  // Gather secrets-free grounding context (may be empty string).
  gatherContext: (req: Request, role: ToolRole) => Promise<string>;
  // Static context surfaced to the client panel.
  context: (role: ToolRole) => {
    suggestedQuestions: string[];
    capabilities: string[];
    welcomeMessage: string;
  };
  // Network 360 opts in to the two-stage CPNI acknowledgement flow.
  supportsCpniAck?: boolean;
}

export function createScopedAgentRouter(config: ScopedAgentConfig): Router {
  const router = Router();
  const {
    agentKey,
    surface,
    source,
    defaultTitle,
    roleGate,
    resolveRole,
    buildSystemPrompt,
    gatherContext,
    context,
    supportsCpniAck,
  } = config;

  const threadWhere = (userId: string) =>
    and(eq(scopedAgentThreads.agentKey, agentKey), eq(scopedAgentThreads.userId, userId));

  router.get("/thread", roleGate, async (req, res) => {
    try {
      const user = req.user as User;
      const [thread] = await db
        .select()
        .from(scopedAgentThreads)
        .where(threadWhere(user.id));
      if (!thread) {
        return res.json({ title: defaultTitle, messages: [] });
      }
      let messages: Array<{ role: "user" | "assistant"; content: string; timestamp: string }> = [];
      try {
        const parsed = JSON.parse(thread.messages);
        if (Array.isArray(parsed)) messages = parsed;
      } catch {
        messages = [];
      }
      res.json({ title: thread.title, messages });
    } catch (error) {
      console.error(`[${agentKey}] thread load error:`, error);
      res.status(500).json({ error: "Failed to load chat history" });
    }
  });

  router.put("/thread", roleGate, async (req, res) => {
    try {
      const user = req.user as User;
      const { title, messages } = req.body || {};
      if (!Array.isArray(messages)) {
        return res.status(400).json({ error: "messages must be an array" });
      }
      const safeMessages = messages
        .filter(
          (m) => m && typeof m.content === "string" && (m.role === "user" || m.role === "assistant"),
        )
        .slice(-50)
        .map((m) => ({
          role: m.role,
          content: m.content,
          timestamp: typeof m.timestamp === "string" ? m.timestamp : new Date().toISOString(),
        }));
      const safeTitle = typeof title === "string" && title.trim() ? title.trim() : defaultTitle;
      await db
        .insert(scopedAgentThreads)
        .values({
          agentKey,
          userId: user.id,
          title: safeTitle,
          messages: JSON.stringify(safeMessages),
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [scopedAgentThreads.agentKey, scopedAgentThreads.userId],
          set: {
            title: safeTitle,
            messages: JSON.stringify(safeMessages),
            updatedAt: new Date(),
          },
        });
      res.json({ ok: true });
    } catch (error) {
      console.error(`[${agentKey}] thread save error:`, error);
      res.status(500).json({ error: "Failed to save chat history" });
    }
  });

  router.post("/chat", roleGate, async (req, res) => {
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

      const role = resolveRole(req);
      const contextData = await gatherContext(req, role);
      const tools = getAvailableTools(role, surface);
      const functionDeclarations = toGeminiFunctionDeclarations(tools);
      const systemPrompt = buildSystemPrompt(role, contextData);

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
            source,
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
      console.error(`[${agentKey}] chat error:`, error);
      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ error: "Failed to process your request." })}\n\n`);
        res.end();
      } else {
        res.status(500).json({ error: "Failed to process your request. Please try again." });
      }
    }
  });

  router.get("/pending-confirmations", roleGate, async (req, res) => {
    try {
      const list = listPendingConfirmations(req, surface);
      res.json({ pending: list });
    } catch (error) {
      console.error(`[${agentKey}] list pending confirmations error:`, error);
      res.status(500).json({ error: "Failed to list pending confirmations" });
    }
  });

  router.post("/pending-confirmations/clear", roleGate, async (req, res) => {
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
      const existing = findPendingAiTool(req, tool, hash, surface);
      const cleared = clearPendingAiTool(req, tool, hash, surface);
      try {
        await logUserActivity(
          user.id,
          `${agentKey}_tool_cancelled`,
          "ai",
          cleared
            ? `${agentKey} tool ${tool} cancelled by user — pending entry cleared${existing?.summary ? ` (${existing.summary})` : ""}`
            : `${agentKey} tool ${tool} cancel requested but no matching pending entry`,
          req,
          "ai_tool",
          null,
          { tool, argsHash: hash, cleared, summary: existing?.summary || null },
        );
      } catch { /* audit best-effort */ }
      res.json({ ok: true, cleared, tool, argsHash: hash });
    } catch (error) {
      console.error(`[${agentKey}] cancel pending AI tool error:`, error);
      res.status(500).json({ error: "Failed to clear pending confirmation" });
    }
  });

  router.post("/confirm-confirmation", roleGate, async (req, res) => {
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
        surface,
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
      console.error(`[${agentKey}] confirm pending confirmation error:`, error);
      res.status(500).json({ error: "Failed to confirm pending action" });
    }
  });

  router.post("/cancel-confirmation", roleGate, async (req, res) => {
    try {
      const user = req.user as User;
      const { tool, argsHash } = req.body || {};
      if (!tool || typeof tool !== "string" || !argsHash || typeof argsHash !== "string") {
        return res.status(400).json({ error: "tool and argsHash are required" });
      }
      const removed = cancelPendingConfirmation(req, tool, argsHash, surface);
      if (removed) {
        try {
          await logUserActivity(
            user.id,
            `${agentKey}_tool_confirmation_cancelled`,
            "ai",
            `${agentKey} tool ${tool} confirmation cancelled by user`,
            req,
            "ai_tool",
            null,
            { tool, argsHash },
          );
        } catch { /* audit best-effort */ }
      }
      res.json({ ok: true, removed });
    } catch (error) {
      console.error(`[${agentKey}] cancel pending confirmation error:`, error);
      res.status(500).json({ error: "Failed to cancel pending confirmation" });
    }
  });

  router.get("/context", roleGate, async (req, res) => {
    try {
      const role = resolveRole(req);
      const { suggestedQuestions, capabilities, welcomeMessage } = context(role);
      res.json({ role, suggestedQuestions, capabilities, welcomeMessage });
    } catch (error) {
      console.error(`[${agentKey}] context error:`, error);
      res.status(500).json({ error: "Failed to fetch assistant context" });
    }
  });

  if (supportsCpniAck) {
    router.post("/cpni-ack", roleGate, async (req, res) => {
      try {
        const user = req.user as User;
        const role = resolveRole(req);
        if (role !== "agent" && role !== "admin" && role !== "owner") {
          return res.status(403).json({ error: "CPNI acknowledgement is not available for your role." });
        }
        const { targetUserId } = req.body || {};
        if (!targetUserId || typeof targetUserId !== "string") {
          return res.status(400).json({ error: "targetUserId is required" });
        }
        const expiresAt = setAssistantCpniAck(req, targetUserId);
        try {
          await logUserActivity(
            user.id,
            `${agentKey}_cpni_ack`,
            "security",
            `${agentKey} CPNI ack granted for target user ${targetUserId}`,
            req,
            "user",
            targetUserId,
            { targetUserId, expiresAt },
          );
        } catch { /* audit best-effort */ }
        await recordCpniAccess({
          req,
          actorId: user.id,
          actorType: "ai_assistant",
          targetSubscriberId: targetUserId,
          surface: agentKey,
        });
        res.json({ ok: true, targetUserId, expiresAt });
      } catch (error) {
        console.error(`[${agentKey}] CPNI ack error:`, error);
        res.status(500).json({ error: "Failed to record acknowledgement" });
      }
    });
  }

  return router;
}

// Re-export for the concrete agent definitions module.
export { getToolsCatalogSummary };
