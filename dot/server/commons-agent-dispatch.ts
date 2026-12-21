import {optionalClient} from "./optional-client";
// Commons agent participation (Task #611).
//
// When an addressable agent is @mentioned in a channel it belongs to, or is a
// participant in a DM, the human's message is dispatched through the agent's
// EXISTING tool loop (same registry, same surface isolation, same role
// gates), and the reply is posted as the agent actor.
//
// Confirmation-gated write tools are deliberately excluded from the Commons
// tool declarations: in Commons agents converse and use their read/answer
// tools only. Asked to perform a write, the agent points back to its own
// panel where the existing confirm-before-write flow applies — the gate is
// never weakened here.

import type { Request } from "express";
import { GoogleGenAI } from "@google/genai";
import type { User } from "@shared/schema";
import {
  executeTool,
  getAvailableTools,
  toGeminiFunctionDeclarations,
  type ToolRole,
} from "./ai-tools/registry";
import { logUserActivity } from "./middleware/activity-logger";
import { COMMONS_AGENT_BY_KEY, type CommonsAgentDef } from "./commons-actors";
import type { MessageRow } from "./commons-store";

const ai = optionalClient(() => new GoogleGenAI({
  apiKey: process.env.AI_INTEGRATIONS_GEMINI_API_KEY,
  httpOptions: {
    apiVersion: "",
    baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL,
  },
}));

export interface AgentDispatchResult {
  content: string;
  toolCalls: Array<{ tool: string; success: boolean; message: string }>;
}

export function getCommonsAgentDef(agentKey: string): CommonsAgentDef | undefined {
  const def = COMMONS_AGENT_BY_KEY[agentKey];
  return def?.addressable ? def : undefined;
}

export function roleMayAddress(def: CommonsAgentDef, role: string): boolean {
  return def.allowedRoles.includes(role);
}

function buildPrompt(
  def: CommonsAgentDef,
  role: ToolRole,
  conversationLabel: string,
  toolNames: string[],
): string {
  return `${def.persona}

You are participating as a teammate in "Commons", the shared human & AI workspace, inside ${conversationLabel}. You were mentioned or messaged directly by a colleague, and your reply will be posted in-thread for all conversation members to see.

Rules for Commons:
- Answer using ONLY your own read tools listed below. Never invent data — if a tool returns nothing, say so plainly.
- You CANNOT perform write or configuration actions from Commons. If asked to create, change, or delete anything, explain that write actions are done from your dedicated agent panel (where an explicit confirmation flow applies) and point the colleague there.
- Stay strictly within your specialty; for anything else, suggest the right teammate or tool.
- Be concise and conversational — this is a chat message, not a report. Plain text, no markdown headers.

Available tools: ${toolNames.length ? toolNames.join(", ") : "(none for this colleague's role)"}`;
}

/**
 * Run one Commons turn for an agent. `history` is the recent conversation
 * (already ordered oldest → newest); the addressing human's effective role
 * gates every tool call, and all tool usage is logged with the agent actor in
 * the metadata (action is agentKey-prefixed, matching the platform's AI
 * attribution convention).
 */
export async function runCommonsAgentTurn(opts: {
  def: CommonsAgentDef;
  req: Request;
  human: User;
  role: ToolRole;
  conversationId: string;
  conversationLabel: string;
  history: Array<{ authorName: string; isSelf: boolean; content: string }>;
  message: string;
  authorName: string;
}): Promise<AgentDispatchResult> {
  const { def, req, human, role } = opts;
  const tools = getAvailableTools(role, def.surface).filter((t) => !t.requiresConfirmation);
  const allowedNames = new Set(tools.map((t) => t.name));
  const functionDeclarations = toGeminiFunctionDeclarations(tools);
  const systemPrompt = buildPrompt(
    def,
    role,
    opts.conversationLabel,
    tools.map((t) => t.name),
  );

  const contents: any[] = [];
  for (const h of opts.history.slice(-12)) {
    contents.push({
      role: h.isSelf ? "model" : "user",
      parts: [{ text: h.isSelf ? h.content : `${h.authorName}: ${h.content}` }],
    });
  }
  contents.push({ role: "user", parts: [{ text: `${opts.authorName}: ${opts.message}` }] });

  const toolCalls: AgentDispatchResult["toolCalls"] = [];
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
        // Confirmation-gated (or foreign) tool — refuse in Commons, never
        // create a pending confirmation from a chat thread.
        result = {
          success: false,
          message:
            "This action is not available in Commons. Write actions must be performed from the agent's dedicated panel, where an explicit confirmation flow applies.",
        };
      } else {
        result = await executeTool(
          fc.name,
          fc.args || {},
          { req, userId: human.id, role, userMessage: opts.message },
          def.source,
        );
      }
      toolCalls.push({ tool: fc.name, success: !!result.success, message: result.message });
      try {
        await logUserActivity(
          human.id,
          `${def.key}_commons_tool`,
          "ai",
          `Commons: agent ${def.name} used tool ${fc.name} (addressed by ${opts.authorName})`,
          req,
          "ai_tool",
          null,
          {
            tool: fc.name,
            success: !!result.success,
            agentActorId: `agent:${def.key}`,
            onBehalfOfUserId: human.id,
            conversationId: opts.conversationId,
            viaCommons: true,
          },
        );
      } catch {
        /* audit best-effort */
      }
      responseParts.push({
        functionResponse: {
          name: fc.name,
          response: {
            success: result.success,
            message: result.message,
            data: result.data ?? null,
          },
        },
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  if (!finalText) {
    finalText = "I looked into that — see the tool results, or ask me to dig further.";
  }
  return { content: finalText, toolCalls };
}

/** Map recent Commons messages to dispatch history entries. */
export function toDispatchHistory(
  messages: MessageRow[],
  agentActorId: string,
  nameOf: (actorId: string) => string,
): Array<{ authorName: string; isSelf: boolean; content: string }> {
  return messages.map((m) => ({
    authorName: nameOf(m.actorId),
    isSelf: m.actorId === agentActorId,
    content: m.content,
  }));
}
