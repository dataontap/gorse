import {optionalClient} from "./optional-client";
// Business Intelligence AI agent (Task #505).
//
// A dedicated, BI-specialized assistant scoped ONLY to the admin Business
// Intelligence page (/admin/business-intelligence). It has:
//   - its own conversation thread (bi_assistant_threads), never mixed with the
//     global home/help assistant thread;
//   - its own toolset (surface: "bi") — list_bi_catalog, create_semantic_layer,
//     create_dashboard_entry — that is never leaked into the global assistant,
//     and vice versa (enforced in ai-tools/registry.ts).
//
// Owner/Admin only: every route is gated by requireAdmin (allows admin + owner).

import { Router } from "express";
import { GoogleGenAI } from "@google/genai";
import { requireAdmin, getEffectiveRole } from "./middleware/auth";
import { storage } from "./storage";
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
} from "./ai-tools/registry";
import { db } from "@shared/db";
import { biAssistantThreads } from "@shared/schema/bi";
import { eq } from "drizzle-orm";

const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));

type BiRole = "admin" | "owner";

// Build the full, secrets-free BI overview and serialize it into a compact
// text block the agent uses as grounding. This mirrors the data returned by
// GET /api/admin/business-intelligence (data models, integrations, AI agents,
// semantic layers, dashboards) so the agent can answer questions about the
// platform's data landscape instead of only catalog counts. No secret values
// are ever included — the overview exposes only configured/not-configured
// status, never keys.
async function gatherBiContext(): Promise<string> {
  const lines: string[] = [];
  try {
    const { buildBusinessIntelligenceOverview, buildEntityRowCounts } = await import(
      "./business-intelligence"
    );
    const { getCustomSemanticLayers, getCustomDashboards } = await import("./bi-catalog");
    const [aiAgents, aiConfigs, entityCounts, customLayers, customDashboards] =
      await Promise.all([
        storage.getAiAgents().catch(() => []),
        (storage as any).getAiConfigurations().catch(() => []),
        buildEntityRowCounts().catch(() => undefined),
        getCustomSemanticLayers().catch(() => []),
        getCustomDashboards().catch(() => []),
      ]);
    const overview = buildBusinessIntelligenceOverview(aiAgents, aiConfigs, entityCounts, {
      semanticLayers: customLayers.map((l) => ({
        id: l.id,
        title: l.title,
        description: l.description,
        points: l.points,
        createdBy: l.createdBy,
        createdAt: l.createdAt,
      })),
      dashboards: customDashboards.map((d) => ({
        id: d.id,
        name: d.name,
        description: d.description,
        poweredBy: d.poweredBy,
        kind: d.kind,
        route: d.route,
        createdBy: d.createdBy,
        createdAt: d.createdAt,
      })),
    });

    // Data models
    const dm = overview.dataModels;
    lines.push(
      `DATA MODELS — ${dm.domainCount} domains, ${dm.entityCount} entities${
        typeof dm.totalRowCount === "number"
          ? `, ~${dm.totalRowCount} total rows${dm.countsAreApproximate ? " (approx)" : ""}`
          : ""
      }:`,
    );
    for (const d of dm.domains) {
      const rc = typeof d.rowCount === "number" ? ` [~${d.rowCount} rows]` : "";
      lines.push(
        `  • ${d.name} (${d.entities.length} entities)${rc}: ${d.description}`,
      );
    }

    // Integrations
    lines.push(`\nINTEGRATIONS (${overview.integrations.length}):`);
    for (const i of overview.integrations) {
      lines.push(
        `  • ${i.name} — ${i.category}; ${i.statusLabel}. ${i.purpose} Used in: ${i.usedIn}.`,
      );
    }

    // AI agents
    lines.push(`\nAI AGENTS (${overview.aiAgents.length}):`);
    for (const a of overview.aiAgents) {
      lines.push(
        `  • ${a.name} — ${a.provider}/${a.modelId}, ${a.isActive ? "active" : "inactive"}${
          a.mcpEndpoint ? `, MCP ${a.mcpConnectionStatus}` : ""
        }.`,
      );
    }

    // Semantic layers
    lines.push(`\nSEMANTIC LAYERS (${overview.semanticLayers.length}):`);
    for (const l of overview.semanticLayers) {
      lines.push(
        `  • "${l.title}"${l.builtIn === false ? " [custom]" : " [built-in]"}: ${l.description}`,
      );
    }

    // Dashboards
    lines.push(`\nDASHBOARDS (${overview.dashboardMap.length}):`);
    for (const d of overview.dashboardMap) {
      lines.push(
        `  • "${d.name}"${d.builtIn === false ? " [custom]" : " [built-in]"}${
          d.route ? ` → ${d.route}` : ""
        }: ${d.description} (powered by: ${d.poweredBy.join(", ")}).`,
      );
    }
  } catch (err) {
    console.error("BI assistant context error:", err);
    lines.push("BI overview context partially unavailable.");
  }
  return lines.join("\n");
}

function getBiSystemPrompt(role: BiRole, contextData: string): string {
  return `You are the Dot Business Intelligence (BI) agent, a specialist assistant embedded on the admin Business Intelligence page. You help ${role === "owner" ? "the Platform Owner" : "a Platform Admin"} understand and curate the platform's data models, integrations, AI agents, semantic layers, and dashboards.

Stay strictly on Business Intelligence topics: the data catalog, semantic layers, dashboards, data models, integrations, AI agents, and how the platform's data fits together. If asked to do something unrelated to BI (managing brands, plans, subscribers, billing, SIMs, etc.), politely explain that those live in the main assistant and that you only handle the BI catalog.

Use the BI OVERVIEW below as your grounding. It is the live, secrets-free picture of this platform's data models, integrations, AI agents, semantic layers, and dashboards. Answer questions using ONLY this data — never invent domains, integrations, agents, or metrics that are not listed here. It never contains secret values (only configured/not-configured status).

--- BI OVERVIEW ---
${contextData}
--- END BI OVERVIEW ---

You can take these actions with your own tools:
- list_bi_catalog: read/list the built-in and custom semantic layers and dashboards. Use it before creating anything to avoid duplicates.
- create_semantic_layer: create a new custom semantic layer catalog entry (title, description, key points).
- create_dashboard_entry: create a new custom dashboard catalog entry (name, description, powered-by sources; optional functional route).

Newly created entries appear as badged "Custom" cards in the tabs on this page.

Write actions (create_semantic_layer, create_dashboard_entry) are sensitive: ALWAYS summarize exactly what you will create and obtain an explicit user confirmation turn (a clear "yes"/"confirm") before invoking the tool. Never invent catalog data — if a tool returns nothing, say so plainly. Be concise and use simple, everyday language.

--- BI TOOL REGISTRY ---
You have ONLY the following tools. Call them only when needed. Never call a tool not listed here.
${getToolsCatalogSummary(role, "bi")}
--- END BI TOOL REGISTRY ---`;
}

export const biAssistantRouter = Router();

biAssistantRouter.get("/thread", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const [thread] = await db
      .select()
      .from(biAssistantThreads)
      .where(eq(biAssistantThreads.userId, user.id));
    if (!thread) {
      return res.json({ title: "BI Agent", messages: [] });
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
    console.error("BI Assistant thread load error:", error);
    res.status(500).json({ error: "Failed to load chat history" });
  }
});

biAssistantRouter.put("/thread", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const { title, messages } = req.body || {};
    if (!Array.isArray(messages)) {
      return res.status(400).json({ error: "messages must be an array" });
    }
    const safeMessages = messages
      .filter((m) => m && typeof m.content === "string" && (m.role === "user" || m.role === "assistant"))
      .slice(-50)
      .map((m) => ({
        role: m.role,
        content: m.content,
        timestamp: typeof m.timestamp === "string" ? m.timestamp : new Date().toISOString(),
      }));
    const safeTitle = typeof title === "string" && title.trim() ? title.trim() : "BI Agent";
    await db
      .insert(biAssistantThreads)
      .values({
        userId: user.id,
        title: safeTitle,
        messages: JSON.stringify(safeMessages),
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: biAssistantThreads.userId,
        set: {
          title: safeTitle,
          messages: JSON.stringify(safeMessages),
          updatedAt: new Date(),
        },
      });
    res.json({ ok: true });
  } catch (error) {
    console.error("BI Assistant thread save error:", error);
    res.status(500).json({ error: "Failed to save chat history" });
  }
});

biAssistantRouter.post("/chat", requireAdmin, async (req, res) => {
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

    // requireAdmin only lets admin/owner through; clamp effective role here too.
    const effective = (getEffectiveRole(req) || user.role || "admin") as string;
    const role: BiRole = effective === "owner" ? "owner" : "admin";

    const contextData = await gatherBiContext();
    const tools = getAvailableTools(role, "bi");
    const functionDeclarations = toGeminiFunctionDeclarations(tools);
    const systemPrompt = getBiSystemPrompt(role, contextData);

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
          ...(functionDeclarations.length > 0
            ? { tools: [{ functionDeclarations }] }
            : {}),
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
          "bi-agent",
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
      finalText = "I ran the requested BI operations — see the results above for details.";
    }

    res.write(`data: ${JSON.stringify({ content: finalText, role })}\n\n`);
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  } catch (error) {
    console.error("BI Assistant error:", error);
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: "Failed to process your request." })}\n\n`);
      res.end();
    } else {
      res.status(500).json({ error: "Failed to process your request. Please try again." });
    }
  }
});

biAssistantRouter.get("/pending-confirmations", requireAdmin, async (req, res) => {
  try {
    const list = listPendingConfirmations(req, "bi");
    res.json({ pending: list });
  } catch (error) {
    console.error("BI list pending confirmations error:", error);
    res.status(500).json({ error: "Failed to list pending confirmations" });
  }
});

biAssistantRouter.post("/pending-confirmations/clear", requireAdmin, async (req, res) => {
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
    const existing = findPendingAiTool(req, tool, hash, "bi");
    const cleared = clearPendingAiTool(req, tool, hash, "bi");
    try {
      await logUserActivity(
        user.id,
        "bi_assistant_tool_cancelled",
        "ai",
        cleared
          ? `BI tool ${tool} cancelled by user — pending entry cleared${existing?.summary ? ` (${existing.summary})` : ""}`
          : `BI tool ${tool} cancel requested but no matching pending entry`,
        req,
        "ai_tool",
        null,
        { tool, argsHash: hash, cleared, summary: existing?.summary || null },
      );
    } catch { /* audit best-effort */ }
    res.json({ ok: true, cleared, tool, argsHash: hash });
  } catch (error) {
    console.error("BI cancel pending AI tool error:", error);
    res.status(500).json({ error: "Failed to clear pending confirmation" });
  }
});

biAssistantRouter.post("/confirm-confirmation", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const effective = (getEffectiveRole(req) || user.role || "admin") as string;
    const role: BiRole = effective === "owner" ? "owner" : "admin";
    const { tool, argsHash } = req.body || {};
    if (!tool || typeof tool !== "string" || !argsHash || typeof argsHash !== "string") {
      return res.status(400).json({ error: "tool and argsHash are required" });
    }
    // expectedSurface "bi" rejects any global tool from being confirmed here.
    const result = await executePendingConfirmation(
      tool,
      argsHash,
      { req, userId: user.id, role },
      "bi",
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
    console.error("BI confirm pending confirmation error:", error);
    res.status(500).json({ error: "Failed to confirm pending action" });
  }
});

biAssistantRouter.post("/cancel-confirmation", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const { tool, argsHash } = req.body || {};
    if (!tool || typeof tool !== "string" || !argsHash || typeof argsHash !== "string") {
      return res.status(400).json({ error: "tool and argsHash are required" });
    }
    const removed = cancelPendingConfirmation(req, tool, argsHash, "bi");
    if (removed) {
      try {
        await logUserActivity(
          user.id,
          "bi_assistant_tool_confirmation_cancelled",
          "ai",
          `BI tool ${tool} confirmation cancelled by user`,
          req,
          "ai_tool",
          null,
          { tool, argsHash },
        );
      } catch { /* audit best-effort */ }
    }
    res.json({ ok: true, removed });
  } catch (error) {
    console.error("BI cancel pending confirmation error:", error);
    res.status(500).json({ error: "Failed to cancel pending confirmation" });
  }
});

biAssistantRouter.get("/context", requireAdmin, async (req, res) => {
  try {
    const user = req.user as User;
    const effective = (getEffectiveRole(req) || user.role || "admin") as string;
    const role: BiRole = effective === "owner" ? "owner" : "admin";
    const suggestedQuestions = [
      "List the current BI catalog",
      "Create a semantic layer for subscriber churn",
      "Add a dashboard for revenue by brand",
      "What data models power the WNOC dashboard?",
    ];
    const capabilities = [
      "Explain the data catalog & semantic layers",
      "Create custom semantic layer entries",
      "Create custom dashboard entries",
      "Read/list built-in & custom BI catalog",
    ];
    const welcomeMessage =
      "Hi! I'm your Business Intelligence agent. I can explain the data catalog and help you create semantic layers and dashboards — just ask.";
    res.json({ role, suggestedQuestions, capabilities, welcomeMessage });
  } catch (error) {
    console.error("BI Assistant context error:", error);
    res.status(500).json({ error: "Failed to fetch assistant context" });
  }
});
