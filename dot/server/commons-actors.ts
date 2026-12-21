// Commons actor model (Task #611) — one identity model for humans and AI
// agents. Stable ids:
//   human:<userId>                — rows from the users table
//   agent:<agentKey>              — native scoped agents + global/BI assistants
//   mcp:<aiConfigurationId>       — MCP-configured agents in ai_configurations
//
// Agents flagged `addressable` can be added to Commons channels / DM'd and
// will answer in-thread through their existing tool loops (see
// commons-agent-dispatch.ts). MCP agents appear in the directory but are not
// addressable in this slice.

import { sessionPool } from "@shared/db";
import type { CommonsActor } from "@shared/schema/commons";
import type { ToolSurface, ToolSource } from "./ai-tools/registry";

export interface CommonsAgentDef {
  key: string; // agentKey — actor id is `agent:${key}`
  name: string;
  description: string;
  icon: string;
  agentKind: "native" | "assistant";
  surface: ToolSurface;
  source: ToolSource;
  // Effective roles allowed to address this agent — mirrors the role gate on
  // the agent's own panel routes. Never widened here.
  allowedRoles: string[];
  addressable: boolean;
  persona: string; // short persona line used in the Commons dispatch prompt
}

export const COMMONS_AGENT_DEFS: CommonsAgentDef[] = [
  {
    key: "mop-agent",
    name: "MOP Agent",
    description: "Maintenance operations: MOPs, schedules, and the Operations Eureka Log.",
    icon: "Wrench",
    agentKind: "native",
    surface: "mop",
    source: "mop-agent",
    allowedRoles: ["admin", "owner"],
    addressable: true,
    persona:
      "You are the Dot Maintenance Operations (MOP) agent. You answer questions about maintenance operations (MOPs), their schedule and status, and the Operations Eureka Log (retrospectives).",
  },
  {
    key: "support-agent",
    name: "Support Agent",
    description: "L1/L2/L3 support triage: ticket queue, ticket detail, and escalation advice.",
    icon: "Headphones",
    agentKind: "native",
    surface: "support",
    source: "support-agent",
    allowedRoles: ["agent", "admin", "owner"],
    addressable: true,
    persona:
      "You are the Dot L1/L2/L3 Support agent. You answer questions about the support ticket queue, individual tickets, and triage priorities. You are read-only.",
  },
  {
    key: "roe-agent",
    name: "Rules of Engagement Agent",
    description: "Governance advisor: ethos instructions and the platform role model.",
    icon: "Scale",
    agentKind: "native",
    surface: "roe",
    source: "roe-agent",
    allowedRoles: ["admin", "owner"],
    addressable: true,
    persona:
      "You are the Dot Rules of Engagement agent. You answer questions about the team's ethos instructions and the platform role model. You never change roles or permissions.",
  },
  {
    key: "network360-agent",
    name: "Network 360 Agent",
    description: "Read-only network operations: core observability and subscriber network status.",
    icon: "Radio",
    agentKind: "native",
    surface: "network360",
    source: "network360-agent",
    allowedRoles: ["agent", "admin", "owner"],
    addressable: true,
    persona:
      "You are the Dot 360 agent. You answer questions about core network health (latency, uptime, sessions). Subscriber lookups are CPNI-gated and must be completed in your dedicated panel — in Commons, point people there for subscriber detail.",
  },
  {
    key: "brand-onboarding-agent",
    name: "Brand Onboarding Agent",
    description: "Organizations, brands, launch readiness, and API documentation.",
    icon: "Building2",
    agentKind: "native",
    surface: "brand_onboarding",
    source: "brand-onboarding-agent",
    allowedRoles: ["admin", "owner"],
    addressable: true,
    persona:
      "You are the Dot Brand Onboarding agent. You answer questions about organizations, brands, launch readiness (contracts, billing, credentials, tests), and the platform API documentation.",
  },
  {
    key: "global-assistant",
    name: "Global Assistant",
    description: "The platform-wide assistant available from the home screen.",
    icon: "Sparkles",
    agentKind: "assistant",
    surface: "global",
    source: "home-assistant",
    allowedRoles: ["agent", "admin", "owner"],
    addressable: true,
    persona:
      "You are the Dot global platform assistant. You help staff with general platform questions using your read tools.",
  },
  {
    key: "bi-assistant",
    name: "BI Assistant",
    description: "Business-intelligence agent: semantic layers, reports, and BI catalog.",
    icon: "BarChart3",
    agentKind: "assistant",
    surface: "bi",
    source: "bi-agent",
    allowedRoles: ["admin", "owner"],
    addressable: true,
    persona:
      "You are the Dot Business Intelligence agent. You answer questions about the BI catalog, semantic layers, and reports.",
  },
  {
    key: "my-network-agent",
    name: "My Network Agent",
    description: "Subscriber-facing personal connectivity agent (self-scope only).",
    icon: "Wifi",
    agentKind: "native",
    surface: "me_network360",
    source: "me-network360-agent",
    allowedRoles: [],
    // Deliberately NOT addressable in Commons: it is clamped to the caller's
    // own subscriber line and has no meaning in a staff workspace.
    addressable: false,
    persona: "",
  },
];

export const COMMONS_AGENT_BY_KEY: Record<string, CommonsAgentDef> = Object.fromEntries(
  COMMONS_AGENT_DEFS.map((d) => [d.key, d]),
);

function agentDefToActor(d: CommonsAgentDef): CommonsActor {
  return {
    id: `agent:${d.key}`,
    kind: "ai_agent",
    agentKind: d.agentKind,
    name: d.name,
    description: d.description,
    icon: d.icon,
    addressable: d.addressable,
    allowedRoles: d.allowedRoles,
  };
}

// modelIds served natively by /api/agents/* — their MCP catalog rows would
// duplicate the native defs above, so they are skipped in the MCP listing.
const NATIVE_MODEL_IDS = new Set([
  "mop-agent",
  "l1-l2-l3-support",
  "network-360",
  "rules-of-engagement",
  "brand-onboarding",
  "my-network-360",
]);

export async function listAgentActors(): Promise<CommonsActor[]> {
  const actors = COMMONS_AGENT_DEFS.map(agentDefToActor);
  try {
    const { rows } = await sessionPool.query(
      `SELECT id, name, model_id, provider, mcp_connection_status
         FROM ai_configurations WHERE agent_type = 'ai_agent' ORDER BY name ASC`,
    );
    for (const r of rows) {
      if (NATIVE_MODEL_IDS.has(r.model_id)) continue;
      actors.push({
        id: `mcp:${r.id}`,
        kind: "ai_agent",
        agentKind: "mcp",
        name: r.name,
        description: `MCP-configured agent (${r.model_id}) — ${r.mcp_connection_status || "disconnected"}`,
        icon: "Plug",
        addressable: false,
        allowedRoles: [],
      });
    }
  } catch (err) {
    console.error("[commons-actors] MCP listing failed:", err);
  }
  return actors;
}

export async function listHumanActors(): Promise<CommonsActor[]> {
  // Plain pg pool on purpose: the drizzle neon-http driver misreads booleans
  // (always false) and timestamps (null), which would mark every human as
  // disabled here. See .agents/memory/neon-http-value-parsing.md.
  const { rows } = await sessionPool.query(
    `SELECT id, name, first_name, last_name, email, profile_image, role,
            organization_id, enabled, last_seen_at
       FROM users`,
  );
  return rows.map((u: any) => ({
    id: `human:${u.id}`,
    kind: "human" as const,
    name: u.name || [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email,
    description: u.email,
    avatarUrl: u.profile_image ?? null,
    role: u.role,
    organizationId: u.organization_id ?? null,
    enabled: u.enabled !== false,
    lastSeenAt: (() => {
      if (!u.last_seen_at) return null;
      const d = new Date(u.last_seen_at);
      return isNaN(d.getTime()) ? null : d.toISOString();
    })(),
    addressable: true,
  }));
}

export async function listAllActors(): Promise<CommonsActor[]> {
  const [humans, agents] = await Promise.all([listHumanActors(), listAgentActors()]);
  return [...humans, ...agents];
}

export async function getActorById(actorId: string): Promise<CommonsActor | null> {
  const all = await listAllActors();
  return all.find((a) => a.id === actorId) ?? null;
}

/** Staff-only actor set used for the Commons workspace (member pickers and
 * @mention autocomplete): staff humans + addressable agents. */
export async function listWorkspaceActors(): Promise<CommonsActor[]> {
  const all = await listAllActors();
  return all.filter((a) =>
    a.kind === "human"
      ? a.enabled !== false && ["owner", "admin", "agent"].includes(a.role || "")
      : a.addressable === true,
  );
}
