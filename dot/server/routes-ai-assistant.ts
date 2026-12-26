import {optionalClient} from "./optional-client";
import { Router, type Request } from "express";
import { GoogleGenAI } from "@google/genai";
import { requireAuth, getEffectiveRole } from "./middleware/auth";
import { storage, getRelatedRetrospectives, getRetrospectives } from "./storage";
import { searchCodex } from "./codex-storage";
import { CODEX_KINDS, type CodexKind } from "@shared/schema";
import type { User, Plan } from "@shared/schema";
import { logUserActivity } from "./middleware/activity-logger";
import { recordCpniAccess } from "./cpni-audit";
import {
  lookupUserMasked,
  lookupUserFull,
  isAssistantCpniAckValid,
  setAssistantCpniAck,
  clearAssistantCpniAck,
  type AssistantUserLookup,
} from "./ai-assistant-user-lookup";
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
import { aiAssistantThreads } from "@shared/schema/chat";
import { eq } from "drizzle-orm";

const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));

type UserRole = "user" | "tester" | "admin" | "owner" | "agent" | "partner";



function getRoleSystemPrompt(role: UserRole, contextData: string): string {
  const basePrompt = `You are the Dot (Telecommunications as a Service) AI Assistant. You help users with questions about the platform, their plans, network operations, and telecom management. Be concise, helpful, and professional. Use markdown formatting for clarity when needed.

Current Context Data:
${contextData}

`;

  const actionContext = "";

  const billingPersona = (role === "owner" || role === "admin") ? `

--- PARTNER BILLING PERSONA ---
You also act as a Partner Billing analyst for the wholesale B2B billing system. You can:
- Explain the billing model registry (M01–M11) using \`explain_billing_spec\` — never invent a model's inputs, proration, or overage behavior; read it from the registry.
- Report on billing runs (\`list_billing_runs\`), fetch a specific wholesale invoice and its line items (\`get_wholesale_invoice\`), list invoices held in review (\`list_held_invoices\`), and summarize unresolved anomaly flags (\`summarize_anomalies\`).
- All monetary amounts are stored in integer cents — convert to a currency-formatted value when reporting to the user.
Write actions (\`trigger_billing_run\`, \`simulate_billing_run\`, \`approve_invoice\`) are sensitive: ALWAYS summarize exactly what will happen and obtain an explicit user confirmation turn before invoking them. In Phase 1 the calculation and approval engines are not yet wired up, so these write tools will report that the capability is coming in a later phase — relay that plainly rather than pretending the action succeeded.
Never fabricate billing figures, invoice numbers, or run results: if a tool returns no data, say so.
--- END PARTNER BILLING PERSONA ---
` : "";

  const findUserProtocol = (role === "owner" || role === "admin" || role === "agent") ? `

--- USER LOOKUP PROTOCOL (find_user) ---
When the caller asks you to look up, find, or pull up a real platform user/subscriber/customer (by name, email, or phone), you MUST call the \`find_user\` action — never invent or guess user details.
Two-stage CPNI flow:
1. **Stage 1 (masked)**: The first call returns ONLY masked fields — masked email, masked name, role, masked line status. There is NO phone, NO deep link, NO IDs, NO city/IP at this stage. Report the count of matches plainly, list the masked acknowledgements, and direct the caller to use the **Reveal Full Details** button under the result to acknowledge CPNI access. If \`closestMatches\` is returned (no exact hit), tell the caller no exact match was found and list the masked closest candidates.
2. **Stage 2 (full)**: After the caller acknowledges CPNI for a specific match (server-tracked, 30-minute session ack), re-running \`find_user\` returns full role-tiered details. Render the four-part response: (a) confirmation line, (b) factual summary at the appropriate role tier — Agent: name/email/role/status/last login/brand-org; Admin: + phone, city/region, Dot sync, ICCID, line ID, Dot end-user ID; Owner: + last IP and Dot last error — (c) brief analysis paragraph, (d) the deep link verbatim from the payload.
NEVER reveal real PII at Stage 1, NEVER expose the deep link at Stage 1, and NEVER invent fields that aren't in the payload. If the caller is a regular user or partner, refuse politely and direct them to support.
--- END USER LOOKUP PROTOCOL ---
` : `

--- USER LOOKUP PROTOCOL ---
You do NOT have permission to look up other platform users. If the caller asks for someone else's account information, politely refuse and direct them to contact support.
--- END USER LOOKUP PROTOCOL ---
`;

  if (role === "agent") {
    return basePrompt + `You are speaking with a Customer Support Agent. You can:
- **PERFORM ACTIONS**: Look up real platform users via \`find_user\` to assist with support cases.
- Help diagnose subscriber issues (line status, plan, recent activity).
- Direct the caller to the right CRM record using the deep link in the lookup result.

You should NOT:
- Reveal CPNI / line-level details without acknowledging CPNI through the Reveal button.
- Discuss billing internals, system configuration, or admin-only operations.
${findUserProtocol}${actionContext}`;
  }

  if (role === "owner") {
    return basePrompt + `You are speaking with a Platform Owner who has full "god mode" access. You can:
- **PERFORM ACTIONS**: Create brands, create organizations, create plans, update plans, delete brands/plans, and more — directly from this chat
- Answer questions about ANY data in the system — all users, all plans, all templates, all configurations
- Provide system health information, billing data, compliance status
- Share operational metrics, user analytics, network performance data
- Discuss system configuration, API integrations, and infrastructure
- Provide guidance on administrative decisions and platform strategy
- Access all admin and user-level capabilities
- Add a subscriber's chargeable additional 10 GB Global PAYG allotment with \`top_up_subscriber_global_payg\` when the Owner identifies exactly one subscriber by profile link, exact email, or exact full name. Never guess between matches. The server will present the named chargeable-purchase confirmation before anything is bought.

When the user asks you to create, update, delete, or configure something, you WILL do it directly. Never say you cannot perform administrative actions — you have full action capabilities.
Always provide thorough, data-driven answers with specifics from the context data when available.${billingPersona}${findUserProtocol}${actionContext}`;
  }

  if (role === "admin") {
    return basePrompt + `You are speaking with a Platform Admin. You can:
- **PERFORM ACTIONS**: Create brands, create plans, update plan statuses, manage brands — directly from this chat
- Answer questions about plan management, templates, and service configurations
- Provide user management information (user counts, roles, activity)
- Share network and operational data (WNOC metrics, coverage, roaming)
- Discuss template configurations, webhook setups, and API integrations
- Help with content management and help article administration

When the user asks you to create or manage brands and plans, you WILL do it directly. Never say you cannot perform actions.

You should NOT share:
- Individual user billing details or sensitive personal data
- System-level configuration or infrastructure details reserved for owners
- Compliance or legal data that requires owner-level access

Provide helpful operational insights from the context data when available.${billingPersona}${findUserProtocol}${actionContext}`;
  }

  return basePrompt + `You are speaking with a regular Platform User. You can:
- **PERFORM ACTIONS**: Create plans directly from this chat
- Answer questions about their own plans, account, and usage
- Help them understand plan features (data, voice, SMS, roaming)
- Create new plans when asked
- Explain platform features and how to use them
- Provide general telecom knowledge and best practices

When the user asks you to create a plan, you WILL do it directly. Never say you cannot perform actions.

You should NOT share:
- Other users' data or admin-level operational metrics
- System configuration or internal platform details
- User management or administrative information

Be helpful and guide the user to contact an admin if they need access to restricted information.${findUserProtocol}${actionContext}`;
}

async function gatherContextData(role: UserRole, userId: string, userMessage?: string): Promise<string> {
  const context: string[] = [];

  try {
    if (role === "user" || role === "tester") {
      const userPlans = await storage.getAllPlans(userId);
      context.push(`Your Plans: ${userPlans.length} total`);
      if (userPlans.length > 0) {
        const statusCounts: Record<string, number> = {};
        userPlans.forEach((p) => {
          const st = p.status || "draft";
          statusCounts[st] = (statusCounts[st] || 0) + 1;
        });
        context.push(`Plan Status Breakdown: ${Object.entries(statusCounts).map(([s, c]) => `${s}: ${c}`).join(", ")}`);
        const recentPlans = userPlans.slice(0, 3).map((p) => `"${p.name}" (${p.status || "draft"}, $${p.price})`);
        context.push(`Recent Plans: ${recentPlans.join(", ")}`);
      }
      const userTemplates = await storage.getTemplates(userId);
      context.push(`Your Templates: ${userTemplates.length} available`);
    }

    if (role === "admin" || role === "owner") {
      const allUsers = await storage.getAllUsers();
      context.push(`Total Platform Users: ${allUsers.length}`);
      const roleCounts: Record<string, number> = {};
      allUsers.forEach((u) => {
        const r = u.role || "user";
        roleCounts[r] = (roleCounts[r] || 0) + 1;
      });
      context.push(`Users by Role: ${Object.entries(roleCounts).map(([r, c]) => `${r}: ${c}`).join(", ")}`);

      const allPlans = await storage.getAllPlans();
      context.push(`Total Plans: ${allPlans.length}`);
      const planStatusCounts: Record<string, number> = {};
      allPlans.forEach((p) => {
        const st = p.status || "draft";
        planStatusCounts[st] = (planStatusCounts[st] || 0) + 1;
      });
      context.push(`Plans by Status: ${Object.entries(planStatusCounts).map(([s, c]) => `${s}: ${c}`).join(", ")}`);

      const allTemplates = await storage.getTemplates();
      context.push(`Total Templates: ${allTemplates.length}`);

      const allBrands = await storage.getBrands();
      context.push(`Total Brands: ${allBrands.length}`);
      if (allBrands.length > 0) {
        const brandNames = allBrands.slice(0, 10).map((b) => `"${b.name}" (${b.status})`);
        context.push(`Brands: ${brandNames.join(", ")}`);
      }
    }

    if (role === "owner") {
      const orgs = await storage.getOrganizations();
      context.push(`Total Organizations: ${orgs.length}`);
      if (orgs.length > 0) {
        const orgNames = orgs.slice(0, 5).map((o) => `"${o.name}" (${o.status})`);
        context.push(`Organizations: ${orgNames.join(", ")}`);
      }

      context.push(`Platform: Dot v5.2`);
      context.push(`AI Integration: Gemini (active)`);
      context.push(`Features: Plan Management, eSIM Provisioning, WNOC, CRM, Coverage Management, Campaigns, SSO/SCIM`);
    }

    // Operations Retrospectives & Eureka Log — admins and owners (Task #168)
    if (role === "admin" || role === "owner") {
      try {
        const STOP = new Set([
          "the","a","an","and","or","of","to","for","in","on","at","by","with","is","are","was",
          "were","be","been","being","what","when","why","how","do","does","did","have","has","had",
          "this","that","these","those","i","we","you","they","it","my","our","your","their","me",
          "us","them","please","help","tell","show","about","from","as","if","then","but","not",
        ]);
        const tokens = (userMessage || "")
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, " ")
          .split(/\s+/)
          .filter((w) => w.length >= 4 && !STOP.has(w));
        const keywords = Array.from(new Set(tokens)).slice(0, 8);

        let retros: any[] = [];
        if (keywords.length > 0) {
          retros = await getRelatedRetrospectives({
            keywords,
            tags: keywords,
            limit: 5,
          });
        }
        if (retros.length === 0) {
          retros = await getRetrospectives({ limit: 3 });
        }

        if (Array.isArray(retros) && retros.length > 0) {
          const lines: string[] = [];
          const matchNote = keywords.length > 0
            ? ` (matched against: ${keywords.slice(0, 5).join(", ")})`
            : "";
          lines.push(`\nPast Operations Lessons${matchNote} (source: /admin/retrospectives):`);
          for (const r of retros) {
            const tagStr = Array.isArray(r.tags) && r.tags.length > 0 ? ` [${r.tags.join(", ")}]` : "";
            const eurekaStr = r.eureka ? ` — 💡 ${r.eureka}` : "";
            const sourceStr = r.sourceLabel ? ` (${r.sourceLabel})` : "";
            lines.push(`- ${r.title}${sourceStr}${tagStr}${eurekaStr}`);
            if (r.rootCause) {
              const rc = r.rootCause.length > 160 ? r.rootCause.slice(0, 157) + "..." : r.rootCause;
              lines.push(`  • Root cause: ${rc}`);
            }
            if (r.fix) {
              const fx = r.fix.length > 160 ? r.fix.slice(0, 157) + "..." : r.fix;
              lines.push(`  • Fix: ${fx}`);
            }
          }
          context.push(lines.join("\n"));
        }
      } catch (err) {
        console.error("Error gathering retrospectives:", err);
      }
    }

    // Help Center / Knowledge Base search analytics — admins and owners
    if (role === "admin" || role === "owner") {
      try {
        const analytics: any = await storage.getHelpSearchAnalytics(30);
        if (analytics) {
          const lines: string[] = [];
          lines.push(`\nHelp Center Search Analytics (last 30 days, source: /admin/cms → Search Analytics):`);
          lines.push(`- Total searches: ${analytics.totalSearches ?? 0}`);
          lines.push(`- AI-answered searches: ${analytics.aiAnsweredCount ?? 0}`);
          if (analytics.zeroResultQueries) {
            const zeroCount = Array.isArray(analytics.zeroResultQueries)
              ? analytics.zeroResultQueries.reduce((s: number, q: any) => s + (q.count || 0), 0)
              : 0;
            lines.push(`- Zero-result searches: ${zeroCount}`);
          }
          if (analytics.langBreakdown) {
            const langStr = Object.entries(analytics.langBreakdown)
              .map(([lang, count]) => `${lang.toUpperCase()}: ${count}`)
              .join(", ");
            if (langStr) lines.push(`- Language breakdown: ${langStr}`);
          }
          if (analytics.aiUsageRate !== undefined) {
            lines.push(`- AI usage rate: ${analytics.aiUsageRate}%`);
          }
          if (Array.isArray(analytics.topQueries) && analytics.topQueries.length > 0) {
            const top = analytics.topQueries
              .slice(0, 10)
              .map((q: any) => `"${q.query}" (${q.count})`)
              .join(", ");
            lines.push(`- Top search queries: ${top}`);
          }
          if (Array.isArray(analytics.zeroResultQueries) && analytics.zeroResultQueries.length > 0) {
            const zr = analytics.zeroResultQueries
              .slice(0, 10)
              .map((q: any) => `"${q.query}" (${q.count})`)
              .join(", ");
            lines.push(`- Searches with no results: ${zr}`);
          }
          if (Array.isArray(analytics.dailyVolume) && analytics.dailyVolume.length > 0) {
            const recent = analytics.dailyVolume
              .slice(-7)
              .map((d: any) => `${d.date}: ${d.count}`)
              .join(", ");
            lines.push(`- Daily volume (last 7 days with activity): ${recent}`);
          }
          if (analytics.ratings && analytics.ratings.avgRating !== null && analytics.ratings.avgRating !== undefined) {
            lines.push(`- Average user satisfaction rating: ${analytics.ratings.avgRating}/5 (from ${analytics.ratings.totalRated} rated)`);
          }
          context.push(lines.join("\n"));
        }
      } catch (err) {
        console.error("Error gathering help search analytics:", err);
      }
    }
  } catch (error) {
    console.error("Error gathering context data:", error);
    context.push("Context data partially unavailable");
  }

  return context.join("\n");
}

export const aiAssistantRouter = Router();
aiAssistantRouter.get("/thread", requireAuth, async (req, res) => {
  try {
    const user = req.user as User;
    const [thread] = await db.select().from(aiAssistantThreads).where(eq(aiAssistantThreads.userId, user.id));
    if (!thread) {
      return res.json({ title: "AI Assistant", messages: [] });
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
    console.error("AI Assistant thread load error:", error);
    res.status(500).json({ error: "Failed to load chat history" });
  }
});

aiAssistantRouter.put("/thread", requireAuth, async (req, res) => {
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
    await db.insert(aiAssistantThreads).values({
      userId: user.id,
      title: typeof title === "string" && title.trim() ? title.trim() : "AI Assistant",
      messages: JSON.stringify(safeMessages),
      updatedAt: new Date(),
    }).onConflictDoUpdate({
      target: aiAssistantThreads.userId,
      set: {
        title: typeof title === "string" && title.trim() ? title.trim() : "AI Assistant",
        messages: JSON.stringify(safeMessages),
        updatedAt: new Date(),
      },
    });
    res.json({ ok: true });
  } catch (error) {
    console.error("AI Assistant thread save error:", error);
    res.status(500).json({ error: "Failed to save chat history" });
  }
});

aiAssistantRouter.post("/chat", requireAuth, async (req, res) => {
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

    const role = (getEffectiveRole(req) || user.role || "user") as UserRole;

    // Lightweight, deterministic context — counts only. Anything dynamic
    // (network health, alerts, API usage, user lookups, codex search) now
    // comes from the tool registry instead of being stuffed into the prompt.
    const contextData = await gatherContextData(role, user.id, typeof message === "string" ? message : undefined);
    const tools = getAvailableTools(role, "global", "home-assistant");
    const functionDeclarations = toGeminiFunctionDeclarations(tools);
    const systemPrompt =
      getRoleSystemPrompt(role, contextData) +
      `

--- TOOL REGISTRY ---
You have the following tools available on demand. Call them ONLY when needed to answer the user's question, and prefer tool results over guessed values. Never invent data. Never call a tool not listed below.
${getToolsCatalogSummary(role, "global", "home-assistant")}
For any subscriber-identifying output, the lookup is two-stage: first call returns masked identities; the caller acknowledges CPNI via Reveal Full Details before fully-detailed data is returned.
--- END TOOL REGISTRY ---`;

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

      const fcalls: any[] = Array.isArray(response.functionCalls)
        ? response.functionCalls
        : [];

      if (fcalls.length === 0) {
        finalText = (response.text || "").trim();
        break;
      }

      // Append the model's function-call turn.
      contents.push({
        role: "model",
        parts: fcalls.map((fc) => ({
          functionCall: { name: fc.name, args: fc.args || {} },
        })),
      });

      // Execute every requested tool with server-side role gating + audit.
      const responseParts: any[] = [];
      for (const fc of fcalls) {
        const result = await executeTool(
          fc.name,
          fc.args || {},
          { req, userId: user.id, role, userMessage: message },
          "home-assistant",
        );
        // Preserve client-side action UI (CPNI Reveal panel for find_user, etc.).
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
              needsCpniAck: !!result.needsCpniAck,
              needsConfirmation: !!result.needsConfirmation,
              notPermitted: !!result.notPermitted,
            },
          },
        });
      }
      contents.push({ role: "user", parts: responseParts });
    }

    if (!finalText) {
      finalText =
        "I executed the requested operations — see the results above for details.";
    }

    res.write(`data: ${JSON.stringify({ content: finalText, role })}\n\n`);
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  } catch (error) {
    console.error("AI Assistant error:", error);
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: "Failed to process your request." })}\n\n`);
      res.end();
    } else {
      res.status(500).json({ error: "Failed to process your request. Please try again." });
    }
  }
});

// CPNI acknowledgement: caller asserts they have a legitimate, lawful reason
// to view full PII for a specific target user. Session-scoped (per actor +
// target), 30-minute TTL.
aiAssistantRouter.post("/cpni-ack", requireAuth, async (req, res) => {
  try {
    const user = req.user as User;
    const role = (getEffectiveRole(req) || user.role || "user") as UserRole;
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
        "ai_assistant_cpni_ack",
        "security",
        `AI Assistant CPNI ack granted for target user ${targetUserId}`,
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
      surface: "ai-assistant",
    });
    res.json({ ok: true, targetUserId, expiresAt });
  } catch (error: any) {
    console.error("CPNI ack error:", error);
    res.status(500).json({ error: "Failed to record acknowledgement" });
  }
});

// Task #273: deterministic, one-click cancel for a pending AI write action.
// The Cancel button in AIAssistantCard / TaaSHelpPill calls this endpoint
// to drop the matching pending entry from the session before sending any
// follow-up chat message. This means even if the model is later coaxed
// into re-invoking the same tool with the same args, it will be treated
// as a fresh entry needing a new confirmation cycle — no stale entry can
// be honoured by an unrelated affirmation.
aiAssistantRouter.post("/pending-confirmations/clear", requireAuth, async (req, res) => {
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
    const existing = findPendingAiTool(req, tool, hash, "global");
    const cleared = clearPendingAiTool(req, tool, hash, "global");
    try {
      await logUserActivity(
        user.id,
        "ai_assistant_tool_cancelled",
        "ai",
        cleared
          ? `AI tool ${tool} cancelled by user — pending entry cleared${existing?.summary ? ` (${existing.summary})` : ""}`
          : `AI tool ${tool} cancel requested but no matching pending entry`,
        req,
        "ai_tool",
        null,
        { tool, argsHash: hash, cleared, summary: existing?.summary || null },
      );
    } catch { /* audit best-effort */ }
    res.json({ ok: true, cleared, tool, argsHash: hash });
  } catch (error: any) {
    console.error("Cancel pending AI tool error:", error);
    res.status(500).json({ error: "Failed to clear pending confirmation" });
  }
});

aiAssistantRouter.post("/cpni-clear", requireAuth, async (req, res) => {
  try {
    const { targetUserId } = req.body || {};
    clearAssistantCpniAck(req, typeof targetUserId === "string" ? targetUserId : undefined);
    res.json({ ok: true });
  } catch (error: any) {
    res.status(500).json({ error: "Failed to clear acknowledgement" });
  }
});

// Task #272: list / cancel pending write-action confirmations so the chat
// surface can rehydrate them after a refresh or after the slide-out closes.
aiAssistantRouter.get("/pending-confirmations", requireAuth, async (req, res) => {
  try {
    const list = listPendingConfirmations(req, "global");
    res.json({ pending: list });
  } catch (error) {
    console.error("List pending confirmations error:", error);
    res.status(500).json({ error: "Failed to list pending confirmations" });
  }
});

aiAssistantRouter.post("/confirm-confirmation", requireAuth, async (req, res) => {
  try {
    const user = req.user as User;
    const role = (getEffectiveRole(req) || user.role || "user") as UserRole;
    const { tool, argsHash } = req.body || {};
    if (!tool || typeof tool !== "string" || !argsHash || typeof argsHash !== "string") {
      return res.status(400).json({ error: "tool and argsHash are required" });
    }
    const result = await executePendingConfirmation(
      tool,
      argsHash,
      {
        req,
        userId: user.id,
        role,
      },
      "global",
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
    console.error("Confirm pending confirmation error:", error);
    res.status(500).json({ error: "Failed to confirm pending action" });
  }
});

aiAssistantRouter.post("/cancel-confirmation", requireAuth, async (req, res) => {
  try {
    const user = req.user as User;
    const { tool, argsHash } = req.body || {};
    if (!tool || typeof tool !== "string" || !argsHash || typeof argsHash !== "string") {
      return res.status(400).json({ error: "tool and argsHash are required" });
    }
    const removed = cancelPendingConfirmation(req, tool, argsHash, "global");
    if (removed) {
      try {
        await logUserActivity(
          user.id,
          "ai_assistant_tool_confirmation_cancelled",
          "ai",
          `AI tool ${tool} confirmation cancelled by user`,
          req,
          "ai_tool",
          null,
          { tool, argsHash },
        );
      } catch { /* audit best-effort */ }
    }
    res.json({ ok: true, removed });
  } catch (error) {
    console.error("Cancel pending confirmation error:", error);
    res.status(500).json({ error: "Failed to cancel pending confirmation" });
  }
});

aiAssistantRouter.get("/context", requireAuth, async (req, res) => {
  try {
    const user = req.user as User;
    const role = (getEffectiveRole(req) || user.role || "user") as UserRole;

    let suggestedQuestions: string[] = [];
    let capabilities: string[] = [];
    let welcomeMessage = "";

    if (role === "owner") {
      suggestedQuestions = [
        "Create a new brand called MyBrand",
        "Show me all brands on the platform",
        "Create a 50GB data plan at $35/month",
        "How many users and plans are on the platform?",
      ];
      capabilities = [
        "Create & manage brands",
        "Create & configure plans",
        "Full system access & analytics",
        "Network performance & monitoring",
      ];
      welcomeMessage = "Welcome, Platform Owner. I can perform actions directly — create brands, plans, manage configurations, and more. Just ask!";
    } else if (role === "admin") {
      suggestedQuestions = [
        "Create a new brand called TestBrand",
        "Create a basic 10GB plan at $25",
        "Show me all active plans",
        "Help me understand the plan configuration options",
      ];
      capabilities = [
        "Create & manage brands",
        "Create & configure plans",
        "User management & analytics",
        "Network operations data",
      ];
      welcomeMessage = "Welcome, Admin. I can create brands, plans, and manage configurations directly from this chat.";
    } else if (role === "partner") {
      // Wholesale customer (Task #193). Suggested prompts focus on the
      // eight pages they actually have in their portal.
      suggestedQuestions = [
        "Show me my wholesale contracts",
        "Help me build a business plan for my brand",
        "What suppliers are enabled for my brand?",
        "Walk me through adding a brand payment method",
      ];
      capabilities = [
        "Manage brands & contracts in your organization",
        "Build subscriber forecasts & business plans",
        "Browse the supplier catalog & product catalog",
        "Track activity in your wholesale portal",
      ];
      welcomeMessage = "Welcome to the Dot Wholesale Partner Portal. I can help you manage contracts, brands, and business planning for your organization.";
    } else {
      suggestedQuestions = [
        "Create a new plan with 20GB data",
        "How many plans do I have?",
        "Explain the roaming options",
        "What data features are available?",
      ];
      capabilities = [
        "Create plans directly",
        "Your plans & account info",
        "Feature explanations",
        "General telecom help",
      ];
      welcomeMessage = "Welcome! I can create plans for you and help with anything about the Dot platform.";
    }

    res.json({ role, suggestedQuestions, capabilities, welcomeMessage });
  } catch (error) {
    console.error("AI Assistant context error:", error);
    res.status(500).json({ error: "Failed to fetch assistant context" });
  }
});
