import { Wrench, Headphones, ScrollText, Radar, Rocket, Wifi, Scale } from "lucide-react";
import { ScopedAgentChat } from "./ScopedAgentChat";

// Preset page-scoped AI agents (Task #508). Thin wrappers over ScopedAgentChat
// so each target page just drops in one component. Each talks ONLY to its own
// /api/agents/<key> endpoints — thread + tools are isolated server-side.

export function MopAgentChat() {
  return (
    <ScopedAgentChat
      apiBase="/api/agents/mop"
      title="Maintenance Operations Agent"
      subtitle="Plan MOPs & capture retrospectives"
      badge="MOP"
      icon={<Wrench className="h-4 w-4" />}
      placeholder="Ask about MOPs, or draft a retrospective…"
      testIdPrefix="mop-agent"
      invalidateKeys={[
        "/api/admin/maintenance-operations",
        "/api/admin/retrospectives",
      ]}
    />
  );
}

export function SupportAgentChat() {
  return (
    <ScopedAgentChat
      apiBase="/api/agents/support"
      title="L1/L2/L3 Support Agent"
      subtitle="Triage the ticket queue"
      badge="Support"
      icon={<Headphones className="h-4 w-4" />}
      placeholder="Ask about the ticket queue or a specific ticket…"
      testIdPrefix="support-agent"
      invalidateKeys={["/api/support-tickets", "/api/admin/support-tickets"]}
    />
  );
}

export function RoeAgentChat() {
  return (
    <ScopedAgentChat
      apiBase="/api/agents/roe"
      title="Rules of Engagement Agent"
      subtitle="Doctrine & role model advisor"
      badge="RoE"
      icon={<ScrollText className="h-4 w-4" />}
      placeholder="Ask about our rules of engagement or the role model…"
      testIdPrefix="roe-agent"
      invalidateKeys={["/api/admin/git-instructions"]}
    />
  );
}

export function Network360AgentChat() {
  return (
    <ScopedAgentChat
      apiBase="/api/agents/network360"
      title="Network 360 Agent"
      subtitle="Network health & subscriber status"
      badge="Net360"
      icon={<Radar className="h-4 w-4" />}
      placeholder="Ask about network health or look up a subscriber…"
      testIdPrefix="network360-agent"
      supportsCpniAck
    />
  );
}

// Task #548: subscriber-facing agent. USER-scoped — it can only see and act
// on the chatting user's own line (enforced server-side at the tool registry,
// not just in the prompt). The subtitle doubles as the context disclosure.
export function MyNetworkAgentChat(props: {
  initiallyExpanded?: boolean;
  seedAssistantMessage?: string;
  className?: string;
} = {}) {
  return (
    <ScopedAgentChat
      {...props}
      apiBase="/api/agents/my-network"
      title="My Network Agent"
      subtitle="Your own connectivity and demo task scheduling"
      badge="My Network"
      icon={<Wifi className="h-4 w-4" />}
      placeholder="Plan a task, schedule a simulation, or ask about your network…"
      testIdPrefix="my-network-agent"
      invalidateKeys={[
        "/api/v1/me/network360/summary",
        "/api/v1/me/network360/carriers",
        "/api/v1/me/network360/observability",
        "/api/v1/me/connectivity-events",
      ]}
    />
  );
}

export function BrandOnboardingAgentChat() {
  return (
    <ScopedAgentChat
      apiBase="/api/agents/brand-onboarding"
      title="Brand Onboarding Agent"
      subtitle="Onboard organizations & brands, with API docs"
      badge="Onboarding"
      icon={<Rocket className="h-4 w-4" />}
      placeholder="Ask how to onboard a brand, or check what's missing…"
      testIdPrefix="brand-onboarding-agent"
      invalidateKeys={[
        "/api/admin/brands",
        "/api/admin/organizations",
        "/api/admin/brand-payment-methods",
        "/api/admin/wholesale-contracts",
      ]}
    />
  );
}

// Task #952: LitHelp (Litigation Help) — a litigation-themed variation of the
// network agent. Admin/Owner only; tools touch only the admin's own LitHelp
// settings and simulated tasks (surface "lithelp", enforced in the registry).
export function LitHelpAgentChat(props: { initiallyExpanded?: boolean; className?: string } = {}) {
  return (
    <ScopedAgentChat
      {...props}
      apiBase="/api/agents/lithelp"
      title="LitHelp Agent"
      subtitle="Litigation call assistant — calls with clients, witnesses, opposing counsel & courts (simulated)"
      badge="LitHelp"
      icon={<Scale className="h-4 w-4" />}
      placeholder="Draft a call script, plan a court callback, or tune incoming-call handling…"
      testIdPrefix="lithelp-agent"
      invalidateKeys={["/api/admin/lithelp/settings", "/api/admin/lithelp/tasks"]}
    />
  );
}
