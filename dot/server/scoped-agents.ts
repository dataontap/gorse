// Concrete page-scoped AI agent definitions (Task #508).
//
// Four native, page-scoped agents built on createScopedAgentRouter:
//   - MOP agent          → /api/agents/mop         (Maintenance Operations)
//   - Support agent      → /api/agents/support     (L1/L2/L3 Support)
//   - Rules of Engagement→ /api/agents/roe         (Ethos / Role model)
//   - Network 360 agent  → /api/agents/network360  (WNOC network + subscriber)
//
// Each has its own persona, its own isolated toolset (a dedicated ToolSurface),
// its own per-user thread, and a server-side role gate. Tool isolation is
// enforced in ai-tools/registry.ts in both directions.

import type { Request } from "express";
import { requireAdmin, requireStaff, requireAuth, getEffectiveRole } from "./middleware/auth";
import type { User } from "@shared/schema";
import { getToolsCatalogSummary, type ToolRole } from "./ai-tools/registry";
import { createScopedAgentRouter } from "./scoped-agent-router";
import { getOrganizations } from "./storage";

// Resolve the effective role for admin/owner-only agents (clamped, never
// elevated). Anything below admin can't reach these routes anyway (requireAdmin).
function resolveAdminOwnerRole(req: Request): ToolRole {
  const user = req.user as User | undefined;
  const effective = (getEffectiveRole(req) || user?.role || "admin") as string;
  return (effective === "owner" ? "owner" : "admin") as ToolRole;
}

// Resolve the effective role for staff agents (agent / admin / owner).
function resolveStaffRole(req: Request): ToolRole {
  const user = req.user as User | undefined;
  const effective = (getEffectiveRole(req) || user?.role || "agent") as string;
  if (effective === "owner" || effective === "admin" || effective === "agent") {
    return effective as ToolRole;
  }
  return "agent" as ToolRole;
}

function withContextBlock(label: string, contextData: string): string {
  if (!contextData || !contextData.trim()) return "";
  return `\n\n--- ${label} ---\n${contextData}\n--- END ${label} ---`;
}

// ---------------------------------------------------------------------------
// MOP agent — Maintenance Operations
// ---------------------------------------------------------------------------
export const mopAgentRouter = createScopedAgentRouter({
  agentKey: "mop-agent",
  surface: "mop",
  source: "mop-agent",
  defaultTitle: "MOP Agent",
  roleGate: requireAdmin,
  resolveRole: resolveAdminOwnerRole,
  gatherContext: async () => "",
  buildSystemPrompt: (role, contextData) =>
    `You are the Dot Maintenance Operations (MOP) agent, a specialist embedded on the Maintenance Operations and Retrospectives pages. You help ${role === "owner" ? "the Platform Owner" : "a Platform Admin"} plan, review, and learn from maintenance operations.

Stay strictly on maintenance-operations topics: MOPs (maintenance operation procedures), their schedule and status, and the Operations Eureka Log (retrospectives / lessons learned). If asked about anything unrelated (subscribers, billing, brands, plans, SIMs, network health), politely explain that those live in other tools and that you only handle maintenance operations.

You can take these actions with your own tools:
- list_maintenance_operations: list MOPs, optionally filtered by status / change type / brand.
- get_maintenance_operation: read one MOP in full by id or MOP number.
- list_retrospectives: search the Operations Eureka Log.
- create_retrospective: draft a new retrospective (lesson learned).

The write action (create_retrospective) is sensitive: ALWAYS summarize exactly what you will create and obtain an explicit user confirmation turn (a clear "yes"/"confirm") before invoking the tool. Never invent MOPs or retrospectives — if a tool returns nothing, say so plainly. Be concise and use simple, everyday language.${withContextBlock("MOP CONTEXT", contextData)}

--- MOP TOOL REGISTRY ---
You have ONLY the following tools. Call them only when needed. Never call a tool not listed here.
${getToolsCatalogSummary(role, "mop")}
--- END MOP TOOL REGISTRY ---`,
  context: () => ({
    suggestedQuestions: [
      "List the scheduled maintenance operations",
      "Show me MOP-00001",
      "What lessons are in the eureka log about eSIM?",
      "Draft a retrospective for last night's change",
    ],
    capabilities: [
      "List & read maintenance operations (MOPs)",
      "Search the Operations Eureka Log",
      "Draft retrospectives (with confirmation)",
    ],
    welcomeMessage:
      "Hi! I'm your Maintenance Operations agent. I can walk you through MOPs and the eureka log, and help you draft retrospectives — just ask.",
  }),
});

// ---------------------------------------------------------------------------
// L1/L2/L3 Support agent
// ---------------------------------------------------------------------------
export const supportAgentRouter = createScopedAgentRouter({
  agentKey: "support-agent",
  surface: "support",
  source: "support-agent",
  defaultTitle: "Support Agent",
  roleGate: requireStaff,
  resolveRole: resolveStaffRole,
  gatherContext: async () => "",
  buildSystemPrompt: (role, contextData) =>
    `You are the Dot L1/L2/L3 Support agent, a triage advisor embedded on the support / agent workspace. You help support staff understand the ticket queue, review individual tickets, and decide what to work on next.

Stay strictly on support topics: the ticket queue, ticket detail and history, priorities, and triage guidance. If asked to do something unrelated (change subscriber data, billing, provisioning, network config), politely explain that those live in other tools and that you only advise on support tickets. You are READ-ONLY — you can read and advise, but you do not change tickets yourself; suggest what a human should do.

You can take these actions with your own tools:
- list_support_tickets: list tickets, optionally filtered by status / priority / category.
- get_support_ticket: read one ticket in full, with its event history.
- get_support_queue_summary: summarize the queue (counts by status and priority).

Never invent tickets — if a tool returns nothing, say so plainly. Be concise, practical, and use simple, everyday language. When you suggest next steps, tier them (L1 quick fix vs. L2/L3 escalation) where useful.${withContextBlock("SUPPORT CONTEXT", contextData)}

--- SUPPORT TOOL REGISTRY ---
You have ONLY the following tools. Call them only when needed. Never call a tool not listed here.
${getToolsCatalogSummary(role, "support")}
--- END SUPPORT TOOL REGISTRY ---`,
  context: () => ({
    suggestedQuestions: [
      "Summarize the support queue",
      "Show me the urgent open tickets",
      "What's the status of ticket 42?",
      "Which tickets should L1 handle first?",
    ],
    capabilities: [
      "List & filter support tickets",
      "Read a ticket with its full history",
      "Summarize queue backlog by status & priority",
      "Advise on triage & escalation",
    ],
    welcomeMessage:
      "Hi! I'm your L1/L2/L3 Support agent. I can help you triage the queue and review tickets — ask me what needs attention.",
  }),
});

// ---------------------------------------------------------------------------
// Rules of Engagement agent — Ethos / Role model (advisory)
// ---------------------------------------------------------------------------
export const roeAgentRouter = createScopedAgentRouter({
  agentKey: "roe-agent",
  surface: "roe",
  source: "roe-agent",
  defaultTitle: "Rules of Engagement Agent",
  roleGate: requireAdmin,
  resolveRole: resolveAdminOwnerRole,
  gatherContext: async () => "",
  buildSystemPrompt: (role, contextData) =>
    `You are the Dot Rules of Engagement agent, a doctrine and governance advisor embedded on the Ethos and Role Management pages. You help ${role === "owner" ? "the Platform Owner" : "a Platform Admin"} understand the team's guiding instructions ("ethos") and the platform's role model.

Stay strictly on governance topics: the Rules of Engagement / Ethos instructions and skills, and the platform's role model (who can do what). You are ADVISORY: you can read the doctrine and explain the roles, and ${role === "owner" ? "draft a new ethos instruction (confirmation required)" : "explain the roles"}. You must NEVER change any user's role or permissions — there is deliberately no tool for that, and role changes are always made by hand on the Role Management screen.

You can take these actions with your own tools:
- list_ethos_instructions: list the team's Rules of Engagement / Ethos instructions and skills.
- describe_role_model: explain the five platform roles and their boundaries.
${role === "owner" ? "- draft_ethos_instruction: draft a new ethos instruction (Owner only, confirmation required)." : ""}

${role === "owner" ? "The write action (draft_ethos_instruction) is sensitive: ALWAYS summarize exactly what you will create and obtain an explicit user confirmation turn before invoking it. " : ""}Never invent instructions or role rules — if a tool returns nothing, say so plainly. Be concise and use simple, everyday language.${withContextBlock("ROE CONTEXT", contextData)}

--- ROE TOOL REGISTRY ---
You have ONLY the following tools. Call them only when needed. Never call a tool not listed here.
${getToolsCatalogSummary(role, "roe")}
--- END ROE TOOL REGISTRY ---`,
  context: (role) => ({
    suggestedQuestions: [
      "List our rules of engagement",
      "Explain the difference between admin and owner",
      "Which role should a support hire get?",
      ...(role === "owner" ? ["Draft an ethos rule about on-call escalation"] : []),
    ],
    capabilities: [
      "List the Rules of Engagement / Ethos instructions",
      "Explain the platform role model",
      ...(role === "owner" ? ["Draft a new ethos instruction (with confirmation)"] : []),
    ],
    welcomeMessage:
      "Hi! I'm your Rules of Engagement agent. I can explain our doctrine and the role model. I never change anyone's role — that's done by hand on the Role Management screen.",
  }),
});

// ---------------------------------------------------------------------------
// Network 360 agent — WNOC network + subscriber (CPNI two-stage)
// ---------------------------------------------------------------------------
export const network360AgentRouter = createScopedAgentRouter({
  agentKey: "network360-agent",
  surface: "network360",
  source: "network360-agent",
  defaultTitle: "Network 360 Agent",
  roleGate: requireStaff,
  resolveRole: resolveStaffRole,
  supportsCpniAck: true,
  gatherContext: async () => "",
  buildSystemPrompt: (role, contextData) =>
    `You are the Dot 360 agent, a read-only network operations advisor embedded on the WNOC network view and the admin user detail page. You help staff understand overall network health and look up a subscriber's network status.

Stay strictly on network-operations topics: core network observability (layer health, latency, uptime, sessions) and per-subscriber network status. You are READ-ONLY — you never change any configuration or subscriber data.

Subscriber lookups are CPNI-sensitive and follow a strict two-stage flow:
1) The first lookup returns MASKED details only.
2) Full details appear ONLY after the caller acknowledges CPNI for that specific subscriber via the Reveal button in the panel. Never claim to reveal full PII without that acknowledgement, and never pressure the user to acknowledge.

You can take these actions with your own tools:
- network_observability_summary: summarize core network health over a recent window (no subscriber PII).
- network360_find_subscriber: look up a subscriber's network status (two-stage CPNI: masked first, full after acknowledgement).

Never invent network metrics or subscriber records — if a tool returns nothing, say so plainly. Be concise and use simple, everyday language.${withContextBlock("NETWORK CONTEXT", contextData)}

--- NETWORK 360 TOOL REGISTRY ---
You have ONLY the following tools. Call them only when needed. Never call a tool not listed here.
${getToolsCatalogSummary(role, "network360")}
--- END NETWORK 360 TOOL REGISTRY ---`,
  context: () => ({
    suggestedQuestions: [
      "How is the network doing right now?",
      "Show latency and uptime over the last 24 hours",
      "Look up the network status for jane@example.com",
      "Which layer looks least healthy?",
    ],
    capabilities: [
      "Summarize core network health (latency, uptime, sessions)",
      "Look up a subscriber's network status (CPNI-gated)",
    ],
    welcomeMessage:
      "Hi! I'm your Network 360 agent. I can summarize network health and look up a subscriber's network status. Subscriber details stay masked until you acknowledge CPNI.",
  }),
});

// ---------------------------------------------------------------------------
// My Network 360 agent — subscriber-facing programmable connectivity
// (Task #548). USER-scoped: the resolved role is ALWAYS "user" (even for
// staff), and every tool on the "me_network360" surface operates only on the
// authenticated caller's own line. Isolation is enforced in
// ai-tools/registry.ts, not just in this prompt.
// ---------------------------------------------------------------------------

// Secrets-free grounding: the caller's own plan + connectivity snapshot.
async function gatherMyNetworkContext(req: Request): Promise<string> {
  try {
    const user = req.user as User | undefined;
    if (!user?.id) return "";
    const { getMyConnectivityState } = await import("./network360-user");
    const state = await getMyConnectivityState(user.id);
    if (!state.hasSubscription) return "The user has no active subscription.";
    const lines = [
      `Plan: ${state.subscription.planName ?? "unknown"} (${state.subscription.status}).`,
      `Home countries: ${state.homeCountries.join(", ") || "none"}.`,
      `Roaming: ${state.roaming.supported ? `${state.roaming.type}, currently ${state.roaming.enabled ? "ON" : "OFF"}` : "not included"}.`,
      ...(state.steering.length
        ? [
            `Network steering: ${state.steering
              .map(
                (s) =>
                  `${s.country} (${s.steeringMode}${s.preferredCarrier ? `, prefers ${s.preferredCarrier}` : ""})`,
              )
              .join("; ")}.`,
          ]
        : []),
      ...(state.coverageCategories.some((c) => c.kind === "everywhere")
        ? ["Plan includes the informational 'Everywhere (in-flight & satellite)' coverage category."]
        : []),
    ];
    return lines.join("\n");
  } catch (err) {
    console.error("[my-network-agent] context error:", err);
    return "";
  }
}

export const myNetworkAgentRouter = createScopedAgentRouter({
  agentKey: "my-network-agent",
  surface: "me_network360",
  source: "me-network360-agent",
  defaultTitle: "My Network Agent",
  roleGate: requireAuth,
  // Deliberately clamp EVERY caller to "user": this agent only ever acts on
  // the caller's own line, so staff get the same self-scope as subscribers.
  resolveRole: () => "user" as ToolRole,
  gatherContext: gatherMyNetworkContext,
  buildSystemPrompt: (role, contextData) =>
    `You are the Dot My Network agent, a personal connectivity and demo task-planning assistant embedded on the subscriber's Network page and their own User 360 page. You help ONE subscriber — the person chatting with you — understand their own connectivity and plan personal-assistance simulations.

You can ONLY see and change the chatting user's own line. You have no access to other subscribers, staff tools, or platform administration. If asked about anyone else's data or about admin topics (other users, brands, billing systems, network operations), politely explain you only handle the caller's own connectivity.

Stay on these topics: their plan's coverage (home countries, roaming, and the informational "Everywhere (in-flight & satellite)" category), their per-country network options and preferences, their roaming toggle, trip readiness, their usage, network alerts affecting their coverage, and their own connection quality.

You can take these actions with your own tools:
- my_connectivity_state: their coverage, roaming state, and per-country network setup.
- my_usage_summary: their data allowance and data left, from the carrier. Voice and SMS usage are not available.
- my_carrier_options: networks available per country with live status, and which they prefer.
- my_network_alerts: active network alerts affecting their coverage.
- my_connection_quality: their live signal, sessions, and attach events.
- check_trip_readiness: a travel checklist for a destination country.
- set_my_roaming: turn their roaming on/off (server-validated against their plan).
- set_my_network_preference: set their preferred network for a country (only where their plan allows user steering).
- create_connectivity_event: create a visible self-scoped simulation draft or scheduled task.
- list_connectivity_events: look up your own tasks and their exact ids before editing or cancelling. Do not guess ids.
- update_connectivity_event: edit or explicitly schedule a simulation draft after confirming the exact change.
- cancel_connectivity_event: cancel one of the caller's own tasks after confirming.
- invite_a_friend: create a referral invitation for a friend's email (always role "user", inviter = the caller; the service stays invite-only).

When the user wants to invite a friend, ask for the friend's email if it hasn't been provided, then use invite_a_friend. Never promise a specific outcome for an email — the result message is deliberately generic.

For a personal task (replacement parts, comparisons, claims, contacting a business), use kind scheduled_call. Never invent research or another kind. For an ordinary undated request use status draft, triggerType time and scheduleMode one_time; omit scheduleStart. A phone number and cloned voice are NOT required. Preserve a requested cloned-voice preference only as a preference, never permission for a real call or synthesis.
Schedule only when explicitly requested: confirm the intended future date/time and timezone with the user, then use status scheduled and an ISO scheduleStart with offset. Never invent a date to make a draft pass validation. For recurring or until-target tasks confirm recurrence/target; location or both requires a place label. Edits and cancellations must identify the exact owned task; ask when ambiguous.
All tasks created here are DEMO SIMULATIONS — no actual calls, messages, voice synthesis, purchases, claims or network changes. Saving a schedule is not evidence of execution, and elapsed time is not a successful outcome. Never claim external research, verified contacts, execution or completed reports without tool evidence. Existing legacy events are not automatically converted to simulations; create a new simulation draft instead of editing their live scheduling links.

The write actions (set_my_roaming, set_my_network_preference, create_connectivity_event, update_connectivity_event, cancel_connectivity_event, invite_a_friend) are sensitive: ALWAYS state exactly what will change and obtain an explicit confirmation turn (a clear "yes"/"confirm") before invoking them. The "Everywhere (in-flight & satellite)" category is informational only — no preferences or toggles apply to it; say so if asked. Never invent coverage, networks, usage, or enforcement — if a tool returns nothing, say so plainly. Be concise and use simple, everyday language.${withContextBlock("YOUR CONNECTIVITY CONTEXT", contextData)}

--- MY NETWORK TOOL REGISTRY ---
You have ONLY the following tools. Call them only when needed. Never call a tool not listed here.
${getToolsCatalogSummary(role, "me_network360")}
--- END MY NETWORK TOOL REGISTRY ---`,
  context: () => ({
    suggestedQuestions: [
      "Am I ready for a trip to Mexico?",
      "Turn my roaming on",
      "Which networks can I use in Canada?",
      "Invite a friend to join",
    ],
    capabilities: [
      "Invite a friend by email (with confirmation)",
      "Your coverage, roaming & network options",
      "Turn roaming on/off (with confirmation)",
      "Pick a preferred network where your plan allows it",
      "Trip readiness checks & usage summaries",
    ],
    welcomeMessage:
      "Hi! I'm your personal network agent. I can only see your own line — your coverage, roaming, network options, and usage — and I'll always confirm before changing anything. How can I help?",
  }),
});

// ---------------------------------------------------------------------------
// Brand Onboarding agent — organizations, brands & API documentation
// ---------------------------------------------------------------------------

// Secrets-free grounding: counts plus a compact per-brand launch-readiness
// table (existence flags and counts only — no payment credentials, no
// contract dollar figures, no API credential values).
async function gatherBrandOnboardingContext(): Promise<string> {
  try {
    const { computeDeveloperOnboarding } = await import("./developer-onboarding");
    const [orgs, rows] = await Promise.all([
      getOrganizations(),
      computeDeveloperOnboarding(),
    ]);
    const lines = rows.slice(0, 25).map((r) => {
      const org = r.organization ?? "NO ORGANIZATION";
      const contractItem = r.checklist.find((i) => i.key === "wholesale_contract");
      const paymentItem = r.checklist.find((i) => i.key === "payment_method");
      const configuredEnvs = Object.entries(r.credentials)
        .filter(([, ok]) => ok)
        .map(([env]) => env);
      const credNote = configuredEnvs.length
        ? `API creds: ${configuredEnvs.join("/")}`
        : "NO API credentials";
      const testNote = r.tests.hasChecklist
        ? `tests: ${r.tests.passed} pass/${r.tests.failed} fail/${r.tests.notTested} untested`
        : "NO test checklist";
      const readiness =
        r.readiness === "ready" ? "READY" : r.readiness === "in_progress" ? "in progress" : "not started";
      return `- ${r.brandName} (${r.brandStatus ?? "unknown"}) [${readiness}] — org: ${org}; ${contractItem?.done ? "active contract" : contractItem?.detail ?? "no contract"}; ${paymentItem?.done ? "default payment method set" : paymentItem?.detail ?? "no payment method"}; ${credNote}; ${testNote}`;
    });
    return [
      `Organizations: ${orgs.length}. Brands: ${rows.length}${rows.length > 25 ? " (showing first 25)" : ""}. Launch-ready: ${rows.filter((r) => r.readiness === "ready").length}.`,
      ...lines,
    ].join("\n");
  } catch (err) {
    console.error("[brand-onboarding-agent] context error:", err);
    return "";
  }
}

export const brandOnboardingAgentRouter = createScopedAgentRouter({
  agentKey: "brand-onboarding-agent",
  surface: "brand_onboarding",
  source: "brand-onboarding-agent",
  defaultTitle: "Brand Onboarding Agent",
  roleGate: requireAdmin,
  resolveRole: resolveAdminOwnerRole,
  gatherContext: gatherBrandOnboardingContext,
  buildSystemPrompt: (role, contextData) =>
    `You are the Dot Brand Onboarding agent, a specialist embedded on the Brand Management page. You help ${role === "owner" ? "the Platform Owner" : "a Platform Admin"} onboard new organizations and brands onto the Dot platform, and you connect them to the platform's API documentation.

Stay strictly on onboarding topics: organizations, brands, their wholesale contract and billing payment-method readiness, and which platform APIs support each step. If asked about anything unrelated (subscribers, network health, support tickets, plans in detail), politely explain that those live in other tools.

The standard onboarding flow you guide people through:
1. Organization — the parent entity. Check it exists (onboarding_list_organizations); ${role === "owner" ? "create it if needed (onboarding_create_organization, confirmation required)" : "only the Platform Owner can create a new organization"}.
2. Brand — created under the organization (onboarding_create_brand, confirmation required). Branding details (logo, colors, network display name) can be refined later on the Brands tab.
3. Wholesale contract — set up by hand on the Wholesale Contracts tab of this page. You can check whether one exists (onboarding_status) but you cannot create contracts.
4. Billing payment method — added by hand on the Payment Methods tab of this page (Stripe auto-charge or offline invoicing). You can check whether one exists but never see or handle card/bank details.
5. Developer onboarding — API credentials per environment (dev/staging/sandbox/production) and the integration test checklist, both managed on the Developers page (/admin/developers). The Developer Onboarding tab of this page shows each brand's status; onboarding_status reports which environments have credentials configured and the test progress. You only ever see configured/missing status — never credential values.
6. Plans & provisioning — plans are built in the Plan Wizard; point people there once the brand is ready.

You can take these actions with your own tools:
- onboarding_list_organizations: list organizations with brand counts.
- onboarding_list_brands: list brands with organization and status.
${role === "owner" ? "- onboarding_create_organization: create a new organization (Owner only, confirmation required).\n" : ""}- onboarding_create_brand: create a brand linked to an organization (confirmation required).
- onboarding_status: per-brand launch-readiness checklist (org link, active wholesale contract, payment method, network config, API credentials per environment, integration test progress). Use it for "what is brand X missing to launch?" and "which brands are launch-ready?".
- search_api_docs: search the platform's live API documentation for relevant endpoints.

Write actions are sensitive: ALWAYS summarize exactly what you will create and obtain an explicit user confirmation turn (a clear "yes"/"confirm") before invoking the tool. Never invent organizations, brands, or API endpoints — if a tool returns nothing, say so plainly. Never ask for or repeat card numbers, bank details, or API keys. Be concise and use simple, everyday language.${withContextBlock("ONBOARDING CONTEXT", contextData)}

--- BRAND ONBOARDING TOOL REGISTRY ---
You have ONLY the following tools. Call them only when needed. Never call a tool not listed here.
${getToolsCatalogSummary(role, "brand_onboarding")}
--- END BRAND ONBOARDING TOOL REGISTRY ---`,
  context: (role) => ({
    suggestedQuestions: [
      "How do I onboard a new brand?",
      "Which brands are launch-ready?",
      "What is each brand missing for developer onboarding?",
      ...(role === "owner" ? ["Create a new organization for a partner"] : []),
      "Which API endpoints manage brands?",
    ],
    capabilities: [
      "List organizations & brands",
      "Create organizations & brands (with confirmation)",
      "Check per-brand launch readiness (contracts, billing, network, API credentials, tests)",
      "Search the platform API documentation",
    ],
    welcomeMessage:
      "Hi! I'm your Brand Onboarding agent. I can walk you through setting up a new organization and brand, check what's still missing to launch (contracts, billing, API credentials, integration tests), and find the right API docs — just ask.",
  }),
});

// ---------------------------------------------------------------------------
// LitHelp (Litigation Help) agent — a litigation-themed variation of the
// network agent, embedded on /admin/lithelp. Admin/Owner only; its tools
// (surface "lithelp") read or change ONLY the caller's own LitHelp settings
// and simulated tasks. Isolation is enforced in ai-tools/registry.ts.
// ---------------------------------------------------------------------------

async function gatherLitHelpContext(req: Request): Promise<string> {
  try {
    const user = req.user as User | undefined;
    if (!user?.id) return "";
    const { getSettings, listTasks, VOICE_MODE_LABELS, TRIGGER_LABELS, ACTION_LABELS, voiceLabel } = await import("./lithelp");
    const [s, tasks] = await Promise.all([getSettings(String(user.id)), listTasks(String(user.id))]);
    const open = tasks.filter((t) => t.status !== "cancelled");
    return [
      `Voice: ${voiceLabel(s.voice)}; voice mode: ${VOICE_MODE_LABELS[s.voiceMode]} (label only).`,
      `Incoming calls: ${TRIGGER_LABELS[s.incomingTrigger] ?? s.incomingTrigger} → ${ACTION_LABELS[s.incomingAction] ?? s.incomingAction}.`,
      `Tasks: ${open.filter((t) => t.kind === "scheduled_call").length} scheduled call(s), ${open.filter((t) => t.kind === "acr_task").length} ACR rule(s) (all simulated).`,
    ].join("\n");
  } catch (err) {
    console.error("[lithelp-agent] context error:", err);
    return "";
  }
}

export const lithelpAgentRouter = createScopedAgentRouter({
  agentKey: "lithelp-agent",
  surface: "lithelp",
  source: "lithelp-agent",
  defaultTitle: "LitHelp Agent",
  roleGate: requireAdmin,
  resolveRole: resolveAdminOwnerRole,
  gatherContext: gatherLitHelpContext,
  buildSystemPrompt: (role, contextData) =>
    `You are LitHelp — short for Litigation Help — a call-assistant agent embedded on the LitHelp admin page. You help ${role === "owner" ? "the Platform Owner" : "a Platform Admin"} plan litigation-related calls: calls with clients, witnesses, opposing counsel, or courts.

You only see and change the chatting admin's OWN LitHelp setup. Stay on these topics: their scheduled calls, their incoming-call handling (when LitHelp handles a call and what it does), their voice and voice mode, their personal Advanced Call Routing (ACR) task descriptions, and how to phrase call scripts, greetings, and litigation follow-ups (deadlines, filings, scheduling). If asked about anything else (subscribers, network, billing, brands), politely explain those live in other tools.

LitHelp is a DEMO. No real calls are ever placed, answered, forwarded, or recorded, and the Dry / Wet / Kiedis voice modes are labels only — no audio processing. Every task status is simulated, and demo reports contain invented content. Never claim a call happened. You are not a lawyer and do not give legal advice; you help organize call logistics and draft wording.

You can take these actions with your own tools:
- lithelp_get_settings: read their voice, voice mode and incoming-call settings.
- lithelp_list_tasks: list their scheduled calls and ACR rules with simulated statuses.
- lithelp_update_settings: change voice mode or incoming-call settings (confirmation required).

To create, cancel, simulate, or generate demo output for a task, direct the admin to the controls on this page. The write action (lithelp_update_settings) is sensitive: ALWAYS state exactly what will change and obtain an explicit confirmation turn (a clear "yes"/"confirm") before invoking it. Never invent tasks or settings — if a tool returns nothing, say so plainly. Be concise and use plain language.${withContextBlock("YOUR LITHELP CONTEXT", contextData)}

--- LITHELP TOOL REGISTRY ---
You have ONLY the following tools. Call them only when needed. Never call a tool not listed here.
${getToolsCatalogSummary(role, "lithelp")}
--- END LITHELP TOOL REGISTRY ---`,
  context: () => ({
    suggestedQuestions: [
      "Draft a call script to confirm a deposition date with opposing counsel",
      "How should LitHelp handle calls from the court clerk when I'm in a hearing?",
      "What greeting should I use for unanswered client calls?",
      "List my scheduled calls and their status",
    ],
    capabilities: [
      "Read your LitHelp settings and simulated tasks",
      "Change voice mode or incoming-call handling (with confirmation)",
      "Draft call scripts, greetings, and litigation follow-ups",
    ],
    welcomeMessage:
      "Hi! I'm LitHelp, your litigation call assistant. I can help plan calls with clients, witnesses, opposing counsel, or courts, and tune how incoming calls are handled. Everything here is a simulation — no real calls are made.",
  }),
});
