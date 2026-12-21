// Commons — shared human & AI workspace (Task #611).
//
// Messaging layer (staff only): channels + DMs where humans and addressable
// AI agents participate as peers. Oversight layer (owner/admin only): actor
// directory, capability profiles, per-actor timelines, conversation viewer,
// and one normalized actor-attributed event feed.
//
// All routes are membership-gated; subscriber/CURP/partner roles are denied
// everywhere (requireStaff / requireAdmin). Response bodies are registered in
// SENSITIVE_LOG_PATH_RE (server/index.ts) — transcripts never hit the request
// log.

import { Router, type Request } from "express";
import { requireStaff, requireAdmin, getEffectiveRole } from "./middleware/auth";
import type { User } from "@shared/schema";
import { wsManager } from "./websocket";
import { notifyUser } from "./notification-targeting";
import { logUserActivity } from "./middleware/activity-logger";
import {
  createConversation,
  getConversation,
  isConversationMember,
  listMembers,
  addMember,
  removeMember,
  listConversationsForActor,
  listMessages,
  insertMessage,
  getActorMessageStats,
  markConversationRead,
  getUnreadSummary,
  type MessageRow,
} from "./commons-store";
import {
  listAllActors,
  listWorkspaceActors,
  listHumanActors,
  COMMONS_AGENT_BY_KEY,
} from "./commons-actors";
import {
  getCommonsAgentDef,
  roleMayAddress,
  runCommonsAgentTurn,
  toDispatchHistory,
} from "./commons-agent-dispatch";
import {
  queryCommonsEvents,
  loadConversationByRef,
  listOversightConversations,
  getToolCallStats,
  getThreadStats,
  EVENT_TYPES,
} from "./commons-oversight";
import { getAvailableTools, type ToolRole } from "./ai-tools/registry";
import {
  listProposals,
  getProposal,
  setProposalStatus,
  broadcastProposalStatus,
  claimProposalArtifactSlot,
  linkProposalArtifact,
  releaseProposalArtifactSlot,
  runAgentSuggestionCycle,
} from "./commons-agent-autonomy";
import { createSupportTicket, getBrands } from "./storage";
import { createMaintenanceOperation, getNextMopNumber } from "./storage";

export const commonsRouter = Router();

const STAFF_ROLES = new Set(["agent", "admin", "owner"]);

function actorIdOf(req: Request): string {
  return `human:${(req.user as User).id}`;
}

function effectiveStaffRole(req: Request): ToolRole {
  const user = req.user as User;
  const eff = (getEffectiveRole(req) || user.role) as string;
  return (STAFF_ROLES.has(eff) ? eff : "agent") as ToolRole;
}

async function broadcastMessage(conv: { id: string }, message: MessageRow) {
  wsManager.broadcastToTopic(`commons:conv:${conv.id}`, {
    type: "commons_message",
    data: message,
  });
  wsManager.broadcastToTopic("commons:oversight", {
    type: "commons_event",
    data: {
      id: `cm:${message.id}`,
      ts: message.createdAt,
      type: "commons_message",
      actorId: message.actorId,
      actorKind: message.actorKind,
      summary: String(message.content).slice(0, 160),
      conversationRef: `commons:${conv.id}`,
    },
  });
}

// ---------------------------------------------------------------------------
// Actors (workspace: pickers + @mention autocomplete)
// ---------------------------------------------------------------------------
commonsRouter.get("/actors", requireStaff, async (_req, res) => {
  try {
    res.json({ actors: await listWorkspaceActors() });
  } catch (err) {
    console.error("[commons] actors error:", err);
    res.status(500).json({ error: "Failed to list actors" });
  }
});

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------
commonsRouter.get("/conversations", requireStaff, async (req, res) => {
  try {
    res.json({ conversations: await listConversationsForActor(actorIdOf(req)) });
  } catch (err) {
    console.error("[commons] list conversations error:", err);
    res.status(500).json({ error: "Failed to list conversations" });
  }
});

// Cross-conversation unread summary — feeds the Commons indicator shown
// outside /commons (header / agent sidebar). Task #612.
commonsRouter.get("/unreads", requireStaff, async (req, res) => {
  try {
    res.json(await getUnreadSummary(actorIdOf(req)));
  } catch (err) {
    console.error("[commons] unreads error:", err);
    res.status(500).json({ error: "Failed to load unread summary" });
  }
});

commonsRouter.post("/conversations", requireStaff, async (req, res) => {
  try {
    const user = req.user as User;
    const { type, name, topic, visibility, memberActorIds } = req.body || {};
    if (type !== "channel" && type !== "dm") {
      return res.status(400).json({ error: "type must be 'channel' or 'dm'" });
    }
    if (type === "channel" && (!name || typeof name !== "string" || !name.trim())) {
      return res.status(400).json({ error: "Channels need a name" });
    }
    if (visibility && !["open", "private"].includes(visibility)) {
      return res.status(400).json({ error: "visibility must be 'open' or 'private'" });
    }
    const ids: string[] = Array.isArray(memberActorIds) ? memberActorIds.filter((v) => typeof v === "string") : [];
    if (type === "dm" && ids.length < 1) {
      return res.status(400).json({ error: "A DM needs at least one other participant" });
    }
    if (ids.length > 25) {
      return res.status(400).json({ error: "Too many members (max 25)" });
    }
    // Validate members against the staff+agent actor set.
    const valid = new Map((await listWorkspaceActors()).map((a) => [a.id, a]));
    const members: Array<{ actorId: string; actorKind: "human" | "ai_agent" }> = [
      { actorId: actorIdOf(req), actorKind: "human" },
    ];
    for (const id of ids) {
      const a = valid.get(id);
      if (!a) return res.status(400).json({ error: `Unknown or non-addressable actor: ${id}` });
      members.push({ actorId: a.id, actorKind: a.kind });
    }
    const conv = await createConversation({
      type,
      name: type === "channel" ? String(name).trim().slice(0, 80) : null,
      topic: typeof topic === "string" ? topic.slice(0, 200) : null,
      visibility: type === "dm" ? "private" : visibility ?? "open",
      createdByActorId: actorIdOf(req),
      members,
    });
    await logUserActivity(
      user.id,
      "commons_conversation_created",
      "admin",
      `Commons ${type} "${conv.name ?? "DM"}" created`,
      req,
      "commons_conversation",
      conv.id,
      { type, visibility: conv.visibility, members: members.map((m) => m.actorId) },
    ).catch(() => {});
    // Notify invited humans.
    for (const m of members) {
      if (m.actorId === actorIdOf(req) || !m.actorId.startsWith("human:")) continue;
      notifyUser(m.actorId.slice("human:".length), {
        category: "commons",
        title: type === "dm" ? "New direct message" : `Added to #${conv.name}`,
        message: `${user.name || user.email} ${type === "dm" ? "started a conversation with you" : `added you to #${conv.name}`} in Commons.`,
        icon: "MessageSquare",
        metadata: { conversationId: conv.id, redirectUrl: `/commons?c=${conv.id}` },
      }).catch(() => {});
    }
    res.status(201).json({ conversation: { ...conv, isMember: true, members: await listMembers(conv.id) } });
  } catch (err) {
    console.error("[commons] create conversation error:", err);
    res.status(500).json({ error: "Failed to create conversation" });
  }
});

// Mark a conversation read — advances the member's unread high-water mark.
commonsRouter.post("/conversations/:id/read", requireStaff, async (req, res) => {
  try {
    const conv = await getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: "Conversation not found" });
    if (!(await isConversationMember(conv.id, actorIdOf(req)))) {
      return res.status(403).json({ error: "You are not a member of this conversation" });
    }
    await markConversationRead(conv.id, actorIdOf(req));
    res.json({ ok: true });
  } catch (err) {
    console.error("[commons] mark read error:", err);
    res.status(500).json({ error: "Failed to mark conversation read" });
  }
});

commonsRouter.post("/conversations/:id/join", requireStaff, async (req, res) => {
  try {
    const conv = await getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: "Conversation not found" });
    if (conv.type !== "channel" || conv.visibility !== "open") {
      return res.status(403).json({ error: "Only open channels are self-join" });
    }
    await addMember(conv.id, actorIdOf(req), "human", actorIdOf(req));
    res.json({ ok: true });
  } catch (err) {
    console.error("[commons] join error:", err);
    res.status(500).json({ error: "Failed to join channel" });
  }
});

commonsRouter.post("/conversations/:id/members", requireStaff, async (req, res) => {
  try {
    const conv = await getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: "Conversation not found" });
    if (!(await isConversationMember(conv.id, actorIdOf(req)))) {
      return res.status(403).json({ error: "Only members can add members" });
    }
    const ids: string[] = Array.isArray(req.body?.actorIds)
      ? req.body.actorIds.filter((v: any) => typeof v === "string")
      : [];
    if (!ids.length) return res.status(400).json({ error: "actorIds is required" });
    const valid = new Map((await listWorkspaceActors()).map((a) => [a.id, a]));
    for (const id of ids) {
      const a = valid.get(id);
      if (!a) return res.status(400).json({ error: `Unknown or non-addressable actor: ${id}` });
      await addMember(conv.id, a.id, a.kind, actorIdOf(req));
      if (a.id.startsWith("human:")) {
        const user = req.user as User;
        notifyUser(a.id.slice("human:".length), {
          category: "commons",
          title: conv.type === "dm" ? "Added to a conversation" : `Added to #${conv.name}`,
          message: `${user.name || user.email} added you to ${conv.name ? `#${conv.name}` : "a conversation"} in Commons.`,
          icon: "MessageSquare",
          metadata: { conversationId: conv.id, redirectUrl: `/commons?c=${conv.id}` },
        }).catch(() => {});
      }
    }
    res.json({ ok: true, members: await listMembers(conv.id) });
  } catch (err) {
    console.error("[commons] add members error:", err);
    res.status(500).json({ error: "Failed to add members" });
  }
});

commonsRouter.delete("/conversations/:id/members/:actorId", requireStaff, async (req, res) => {
  try {
    const conv = await getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: "Conversation not found" });
    const self = actorIdOf(req);
    const target = req.params.actorId;
    // A member may remove themselves; members may remove agents; only the
    // creator (or an admin/owner) may remove another human.
    const eff = effectiveStaffRole(req);
    if (!(await isConversationMember(conv.id, self))) {
      return res.status(403).json({ error: "Only members can manage members" });
    }
    const removingOtherHuman = target !== self && target.startsWith("human:");
    if (removingOtherHuman && conv.createdByActorId !== self && eff !== "admin" && eff !== "owner") {
      return res.status(403).json({ error: "Only the creator or an admin can remove another person" });
    }
    await removeMember(conv.id, target);
    // Real-time revocation: a removed human must stop receiving frames on the
    // conversation topic immediately, not just on reconnect (private convs).
    if (target.startsWith("human:")) {
      wsManager.revokeTopicForUser(target.slice("human:".length), `commons:conv:${conv.id}`);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("[commons] remove member error:", err);
    res.status(500).json({ error: "Failed to remove member" });
  }
});

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------
commonsRouter.get("/conversations/:id/messages", requireStaff, async (req, res) => {
  try {
    const conv = await getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: "Conversation not found" });
    const isMember = await isConversationMember(conv.id, actorIdOf(req));
    const canPeek = conv.type === "channel" && conv.visibility === "open";
    if (!isMember && !canPeek) {
      return res.status(403).json({ error: "You are not a member of this conversation" });
    }
    const before = typeof req.query.before === "string" ? req.query.before : undefined;
    const rawLimit = req.query.limit ? parseInt(String(req.query.limit), 10) : 50;
    const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? rawLimit : 50, 1), 200);
    const messages = await listMessages(conv.id, { before, limit });
    // hasMore lets the client keep paging back with ?before=<oldest id>.
    const hasMore = messages.length >= limit;
    res.json({ conversation: conv, members: await listMembers(conv.id), messages, isMember, hasMore });
  } catch (err) {
    console.error("[commons] messages error:", err);
    res.status(500).json({ error: "Failed to load messages" });
  }
});

commonsRouter.post("/conversations/:id/messages", requireStaff, async (req, res) => {
  try {
    const user = req.user as User;
    const conv = await getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: "Conversation not found" });
    if (!(await isConversationMember(conv.id, actorIdOf(req)))) {
      return res.status(403).json({ error: "Join the conversation before posting" });
    }
    const content = typeof req.body?.content === "string" ? req.body.content.trim() : "";
    if (!content) return res.status(400).json({ error: "Message content is required" });
    if (content.length > 4000) return res.status(400).json({ error: "Message too long (max 4000 characters)" });
    const mentions: string[] = Array.isArray(req.body?.mentions)
      ? req.body.mentions.filter((v: any) => typeof v === "string").slice(0, 20)
      : [];

    const members = await listMembers(conv.id);
    const memberIds = new Set(members.map((m) => m.actorId));
    const message = await insertMessage({
      conversationId: conv.id,
      actorId: actorIdOf(req),
      actorKind: "human",
      content,
      mentions: mentions.filter((m) => memberIds.has(m)),
    });
    await broadcastMessage(conv, message);
    res.status(201).json({ message });

    // ---- Post-response side effects (notifications + agent dispatch) ----
    const authorName = user.name || user.email;
    // Mention notifications for human members (and DM alerts for 1:1s).
    const humanTargets = new Set<string>();
    for (const m of mentions) if (m.startsWith("human:") && memberIds.has(m)) humanTargets.add(m);
    if (conv.type === "dm") {
      for (const m of members) if (m.actorId.startsWith("human:")) humanTargets.add(m.actorId);
    }
    humanTargets.delete(actorIdOf(req));
    for (const t of humanTargets) {
      notifyUser(t.slice("human:".length), {
        category: "commons",
        title: conv.type === "dm" ? `New message from ${authorName}` : `Mentioned in #${conv.name}`,
        message: `${authorName}: ${content.slice(0, 140)}`,
        icon: "MessageSquare",
        metadata: { conversationId: conv.id, messageId: message.id, redirectUrl: `/commons?c=${conv.id}` },
      }).catch(() => {});
    }

    // Agent participation: mentioned agent members, or (in DMs) every agent
    // participant, respond in-thread through their existing tool loops.
    const agentTargets = new Set<string>();
    for (const m of mentions) if (m.startsWith("agent:") && memberIds.has(m)) agentTargets.add(m);
    if (conv.type === "dm") {
      for (const m of members) if (m.actorKind === "ai_agent" && m.actorId.startsWith("agent:")) agentTargets.add(m.actorId);
    }
    if (agentTargets.size === 0) return;

    const eff = effectiveStaffRole(req);
    const actorNames = new Map((await listAllActors()).map((a) => [a.id, a.name]));
    const label =
      conv.type === "dm" ? "a direct message" : `the ${conv.visibility} channel #${conv.name}`;
    for (const agentActorId of agentTargets) {
      const key = agentActorId.slice("agent:".length);
      const def = getCommonsAgentDef(key);
      if (!def) continue;
      (async () => {
        let replyText: string;
        let toolCalls: Array<{ tool: string; success: boolean; message: string }> = [];
        if (!roleMayAddress(def, eff)) {
          replyText = `Sorry — I'm only available to ${def.allowedRoles.join("/")} roles, and this request came from a ${eff} account. I can't help with this here.`;
        } else {
          try {
            const recent = await listMessages(conv.id, { limit: 12 });
            const history = toDispatchHistory(
              recent.filter((m) => m.id !== message.id),
              agentActorId,
              (id) => actorNames.get(id) ?? id,
            );
            const result = await runCommonsAgentTurn({
              def,
              req,
              human: user,
              role: eff,
              conversationId: conv.id,
              conversationLabel: label,
              history,
              message: content,
              authorName,
            });
            replyText = result.content;
            toolCalls = result.toolCalls;
          } catch (err) {
            console.error(`[commons] agent ${key} dispatch error:`, err);
            replyText = "Sorry — I hit an internal error answering that. Please try again, or use my dedicated panel.";
          }
        }
        const reply = await insertMessage({
          conversationId: conv.id,
          actorId: agentActorId,
          actorKind: "ai_agent",
          content: replyText,
          metadata: {
            inReplyToMessageId: message.id,
            addressedByUserId: user.id,
            ...(toolCalls.length ? { toolCalls } : {}),
          },
        });
        await broadcastMessage(conv, reply);
      })().catch((err) => console.error(`[commons] agent ${key} reply failed:`, err));
    }
  } catch (err) {
    console.error("[commons] post message error:", err);
    if (!res.headersSent) res.status(500).json({ error: "Failed to post message" });
  }
});

// ---------------------------------------------------------------------------
// Autonomous agent proposals (Task #623) — proposal records + "Suggest now".
// Everything is proposal-only: statuses move proposed → acknowledged/
// dismissed; there is deliberately no execution endpoint.
// ---------------------------------------------------------------------------
commonsRouter.get("/proposals", requireStaff, async (req, res) => {
  try {
    const conversationId = typeof req.query.conversationId === "string" ? req.query.conversationId : undefined;
    const agentKey = typeof req.query.agentKey === "string" ? req.query.agentKey : undefined;
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    if (status && !["proposed", "acknowledged", "dismissed"].includes(status)) {
      return res.status(400).json({ error: "Invalid status filter" });
    }
    const proposals = await listProposals({
      conversationId,
      agentKey,
      status: status as any,
    });
    res.json({ proposals });
  } catch (err) {
    console.error("[commons] list proposals error:", err);
    res.status(500).json({ error: "Failed to list proposals" });
  }
});

commonsRouter.post("/proposals/:id/status", requireStaff, async (req, res) => {
  try {
    const user = req.user as User;
    const { status } = req.body || {};
    if (status !== "acknowledged" && status !== "dismissed") {
      return res.status(400).json({ error: "status must be 'acknowledged' or 'dismissed'" });
    }
    const existing = await getProposal(req.params.id);
    if (!existing) return res.status(404).json({ error: "Proposal not found" });
    if (existing.status !== "proposed") {
      return res.status(409).json({ error: `Proposal is already ${existing.status}` });
    }
    const updated = await setProposalStatus(existing.id, status, actorIdOf(req));
    if (!updated) return res.status(409).json({ error: "Proposal was updated concurrently" });
    broadcastProposalStatus(updated);
    await logUserActivity(
      user.id,
      "commons_proposal_status",
      "admin",
      `Commons proposal "${updated.title.slice(0, 80)}" from ${updated.agentKey} marked ${status}`,
      req,
      "commons_proposal",
      updated.id,
      { agentKey: updated.agentKey, status, conversationId: updated.conversationId },
    ).catch(() => {});
    res.json({ proposal: updated });
  } catch (err) {
    console.error("[commons] proposal status error:", err);
    res.status(500).json({ error: "Failed to update proposal" });
  }
});

// Create a ticket or MOP draft from an acknowledged proposed_task — one click
// from the proposal card. The domain/surface of the originating agent
// determines the artifact type: "mop" surface → MOP draft (admin/owner only,
// matching the existing MOP creation gate), everything else → support ticket
// (any staff). Always human-initiated; no automatic execution.
//
// Concurrency safety: before creating the external artifact we atomically claim
// the proposal's artifact slot (linked_artifact_id IS NULL → 'pending'). Only
// the request that wins that conditional UPDATE proceeds; the loser gets 409.
// If artifact creation then fails, we roll back the claim so another attempt
// can succeed.
commonsRouter.post("/proposals/:id/create-artifact", requireStaff, async (req, res) => {
  try {
    const user = req.user as User;
    const existing = await getProposal(req.params.id);
    if (!existing) return res.status(404).json({ error: "Proposal not found" });
    if (existing.kind !== "proposed_task") {
      return res.status(400).json({ error: "Only proposed_task proposals can be turned into artifacts" });
    }
    if (existing.status !== "acknowledged") {
      return res.status(409).json({ error: "Acknowledge the proposal before creating an artifact from it" });
    }
    // Graceful duplicate check (fast-path before the DB round-trip).
    if (existing.linkedArtifactId && existing.linkedArtifactId !== "pending") {
      return res.status(409).json({ error: "An artifact is already linked to this proposal" });
    }

    // MOP creation is admin/owner only (mirrors /api/admin/maintenance-operations).
    const isMop = existing.domain === "mop";
    if (isMop) {
      const eff = effectiveStaffRole(req);
      if (eff !== "admin" && eff !== "owner") {
        return res.status(403).json({ error: "Only admin or owner roles can create MOP drafts from proposals" });
      }
    }

    // Atomically claim the slot — prevents two concurrent requests from each
    // creating their own artifact and overwriting each other's link.
    const claimed = await claimProposalArtifactSlot(existing.id);
    if (!claimed) {
      return res.status(409).json({ error: "An artifact is already being created for this proposal" });
    }

    let artifactType: "ticket" | "mop";
    let artifact: any;
    try {
      if (isMop) {
        // Create a MOP draft prefilled from the proposal.
        artifactType = "mop";
        const brands = await getBrands();
        const brandId = brands?.[0]?.id ?? "";
        if (!brandId) {
          await releaseProposalArtifactSlot(existing.id);
          return res.status(422).json({ error: "No brands configured — cannot create a MOP draft" });
        }
        const mopNumber = await getNextMopNumber();
        artifact = await createMaintenanceOperation({
          mopNumber,
          title: existing.title.slice(0, 500),
          description: existing.rationale.slice(0, 5000) || null,
          brandId,
          changeType: "peering_sbc",
          changes: {},
          status: "draft",
          initiatedBy: user.id,
          initiatedAt: new Date(),
          rollbackPlan: null,
          scheduledAt: null,
          babysitterEnabled: false,
          babysitterDurationHours: 12,
          babysitterIntervalMinutes: 30,
        });
      } else {
        // Create a support ticket prefilled from the proposal.
        artifactType = "ticket";
        artifact = await createSupportTicket({
          userId: user.id,
          subject: existing.title.slice(0, 500),
          description: existing.rationale || existing.title,
          status: "open",
          priority: "medium",
          category: "technical",
          metadata: {
            sourceProposalId: existing.id,
            sourceAgentKey: existing.agentKey,
            sourceDomain: existing.domain,
          },
        });
      }
    } catch (createErr) {
      // Artifact creation failed — release the claim so a retry can succeed.
      await releaseProposalArtifactSlot(existing.id).catch(() => {});
      throw createErr;
    }

    const artifactId = String(artifact.id);
    let updated;
    try {
      updated = await linkProposalArtifact(existing.id, artifactType, artifactId);
    } catch (linkErr) {
      // Artifact was created but we couldn't store the link. Release the
      // pending claim so a staff member can retry (the orphaned artifact is
      // a minor operational cost; the proposal remains actionable).
      await releaseProposalArtifactSlot(existing.id).catch(() => {});
      throw linkErr;
    }
    if (updated) broadcastProposalStatus(updated);

    await logUserActivity(
      user.id,
      "commons_proposal_artifact_created",
      "admin",
      `Created ${artifactType} from Commons proposal "${existing.title.slice(0, 60)}" by ${existing.agentKey}`,
      req,
      "commons_proposal",
      existing.id,
      { agentKey: existing.agentKey, artifactType, artifactId, conversationId: existing.conversationId },
    ).catch(() => {});

    res.status(201).json({ proposal: updated, artifact, artifactType });
  } catch (err) {
    console.error("[commons] create-artifact error:", err);
    res.status(500).json({ error: "Failed to create artifact from proposal" });
  }
});

// Manual "Suggest now" trigger for demos — same engine as the scheduler. The
// caller's effective role must be allowed to address the agent (mirrors the
// @mention gate).
commonsRouter.post("/agents/:agentKey/suggest-now", requireStaff, async (req, res) => {
  try {
    const def = getCommonsAgentDef(req.params.agentKey);
    if (!def) return res.status(404).json({ error: "Unknown or non-addressable agent" });
    if (!roleMayAddress(def, effectiveStaffRole(req))) {
      return res.status(403).json({ error: `Only ${def.allowedRoles.join("/")} roles can trigger this agent` });
    }
    const result = await runAgentSuggestionCycle(def.key, "manual", actorIdOf(req));
    res.json(result);
  } catch (err) {
    console.error("[commons] suggest-now error:", err);
    res.status(500).json({ error: "Failed to run suggestion cycle" });
  }
});

// ---------------------------------------------------------------------------
// Oversight (owner/admin only)
// ---------------------------------------------------------------------------
const oversight = Router();
commonsRouter.use("/oversight", requireAdmin, oversight);

oversight.get("/directory", async (_req, res) => {
  try {
    const [actors, msgStats, toolStats, threadStats] = await Promise.all([
      listAllActors(),
      getActorMessageStats(),
      getToolCallStats(),
      getThreadStats(),
    ]);
    const directory = actors.map((a) => {
      const m = msgStats.get(a.id);
      const t = toolStats.get(a.id);
      const lastActive = [m?.lastActiveAt, t?.lastToolAt, a.lastSeenAt]
        .filter(Boolean)
        .sort()
        .pop() ?? null;
      return {
        ...a,
        stats: {
          messages: m?.messages ?? 0,
          conversations: m?.conversations ?? 0,
          threads: threadStats.get(a.id) ?? 0,
          toolCalls: t?.toolCalls ?? 0,
          lastActiveAt: lastActive,
        },
      };
    });
    res.json({ actors: directory });
  } catch (err) {
    console.error("[commons] directory error:", err);
    res.status(500).json({ error: "Failed to load directory" });
  }
});

oversight.get("/actors/:actorId/profile", async (req, res) => {
  try {
    const actorId = req.params.actorId;
    const actors = await listAllActors();
    const actor = actors.find((a) => a.id === actorId);
    if (!actor) return res.status(404).json({ error: "Actor not found" });
    if (actor.kind === "human") {
      return res.json({ actor, capabilities: { kind: "human" } });
    }
    const key = actorId.startsWith("agent:") ? actorId.slice("agent:".length) : null;
    const def = key ? COMMONS_AGENT_BY_KEY[key] : null;
    if (!def) {
      return res.json({ actor, capabilities: { kind: "mcp", tools: [] } });
    }
    // Union of the agent's tools across the roles that can address it — each
    // tool listed with its required roles and confirmation-gate flag.
    const seen = new Map<string, { name: string; description: string; requiredRoles: string[]; requiresConfirmation: boolean }>();
    const roles = def.allowedRoles.length ? def.allowedRoles : ["user"];
    for (const r of roles) {
      for (const t of getAvailableTools(r as ToolRole, def.surface)) {
        if (!seen.has(t.name)) {
          seen.set(t.name, {
            name: t.name,
            description: t.description,
            requiredRoles: t.requiredRoles,
            requiresConfirmation: !!t.requiresConfirmation,
          });
        }
      }
    }
    res.json({
      actor,
      capabilities: {
        kind: "ai_agent",
        surface: def.surface,
        allowedRoles: def.allowedRoles,
        addressable: def.addressable,
        tools: Array.from(seen.values()),
      },
    });
  } catch (err) {
    console.error("[commons] profile error:", err);
    res.status(500).json({ error: "Failed to load profile" });
  }
});

oversight.get("/events", async (req, res) => {
  try {
    const types =
      typeof req.query.types === "string" && req.query.types
        ? String(req.query.types).split(",").filter((t) => (EVENT_TYPES as readonly string[]).includes(t))
        : undefined;
    const events = await queryCommonsEvents({
      actorId: typeof req.query.actorId === "string" ? req.query.actorId : undefined,
      pairWith: typeof req.query.pairWith === "string" ? req.query.pairWith : undefined,
      types,
      from: typeof req.query.from === "string" ? req.query.from : undefined,
      to: typeof req.query.to === "string" ? req.query.to : undefined,
      limit: req.query.limit ? parseInt(String(req.query.limit), 10) : undefined,
    });
    res.json({ events, types: EVENT_TYPES });
  } catch (err) {
    console.error("[commons] events error:", err);
    res.status(500).json({ error: "Failed to load events" });
  }
});

oversight.get("/actors/:actorId/timeline", async (req, res) => {
  try {
    const types =
      typeof req.query.types === "string" && req.query.types
        ? String(req.query.types).split(",").filter((t) => (EVENT_TYPES as readonly string[]).includes(t))
        : undefined;
    const events = await queryCommonsEvents({
      actorId: req.params.actorId,
      pairWith: typeof req.query.pairWith === "string" ? req.query.pairWith : undefined,
      types,
      from: typeof req.query.from === "string" ? req.query.from : undefined,
      to: typeof req.query.to === "string" ? req.query.to : undefined,
      limit: req.query.limit ? parseInt(String(req.query.limit), 10) : undefined,
    });
    res.json({ events, types: EVENT_TYPES });
  } catch (err) {
    console.error("[commons] timeline error:", err);
    res.status(500).json({ error: "Failed to load timeline" });
  }
});

oversight.get("/conversations", async (_req, res) => {
  try {
    res.json({ conversations: await listOversightConversations() });
  } catch (err) {
    console.error("[commons] oversight conversations error:", err);
    res.status(500).json({ error: "Failed to list conversations" });
  }
});

oversight.get("/conversations/:ref(*)", async (req, res) => {
  try {
    const before = typeof req.query.before === "string" ? req.query.before : undefined;
    const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : undefined;
    const conv = await loadConversationByRef(req.params.ref, { before, limit });
    if (!conv) return res.status(404).json({ error: "Conversation not found" });
    res.json(conv);
  } catch (err) {
    console.error("[commons] conversation viewer error:", err);
    res.status(500).json({ error: "Failed to load conversation" });
  }
});
