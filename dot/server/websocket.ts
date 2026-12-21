import { WebSocket, WebSocketServer } from "ws";
import type { IncomingMessage, Server } from "http";
import { createScopedWebSocketServer } from "./scoped-websocket";
import { realtimeIdentity, sameRealtimeIdentity, type RealtimeIdentity } from "./brand-realtime-access";

import {
  authenticateSocketUpgrade,
  revalidateSocketIdentity,
  type SocketIdentity,
} from "./clerk-auth";

interface WSMessage {
  type: string;
  data: any;
}

interface ClientCtx {
  userId: string | null;
  role: string | null;
  topics: Set<string>;
  request?: IncomingMessage;
  ready?: boolean;
  /** Brand-workspace / role context from the shared session store (revalidated every 5 s). */
  identity?: RealtimeIdentity;
  /** Verified Clerk (or development test-login) principal behind this socket. */
  principal?: SocketIdentity;
  checking?: boolean;
  connectedAt: number;
}

const SENSITIVE_TOPIC_PREFIXES = ["ticket:", "agent:queue", "agent:presence", "support-ops", "commons:"];
const STAFF_ROLES = new Set(["agent", "admin", "owner"]);
const ADMIN_ROLES = new Set(["admin", "owner"]);
// Authenticated sockets re-verify their Clerk session + local account on this
// cadence, and are always closed after MAX_SOCKET_LIFETIME_MS so a revoked or
// expired identity can never keep a stream open indefinitely.
const REVALIDATE_INTERVAL_MS = 5 * 60 * 1000;
const MAX_SOCKET_LIFETIME_MS = 24 * 60 * 60 * 1000;

function isStaff(role: string | null): boolean {
  return !!role && STAFF_ROLES.has(role);
}

function isAdminRole(role: string | null): boolean {
  return !!role && ADMIN_ROLES.has(role);
}

export class WebSocketManager {
  private wss: WebSocketServer | null = null;
  private clients: Map<WebSocket, ClientCtx> = new Map();
  private sessionMiddleware: any = null;
  private revalidationTimer: NodeJS.Timeout | null = null;

  setSessionMiddleware(mw: any) {
    this.sessionMiddleware = mw;
  }

  disconnectUser(userId: string) {
    this.clients.forEach((ctx, ws) => {
      if (ctx.userId === userId) { this.clients.delete(ws); ws.close(1008, "Access context changed"); }
    });
  }

  private async validateIdentity(client: WebSocket, ctx: ClientCtx) {
    try {
      if (!ctx.request || !ctx.identity) throw new Error("Identity unavailable");
      const current = await realtimeIdentity(ctx.request as any);
      if (!sameRealtimeIdentity(ctx.identity,current)) throw new Error("Access changed");
      return true;
    } catch {
      ctx.topics.clear();
      this.clients.delete(client);
      client.close(1008,"Access context changed");
      return false;
    }
  }

  private async sendAuthorized(client: WebSocket, ctx: ClientCtx, payload: string) {
    if (!ctx.ready || !ctx.userId || client.readyState !== WebSocket.OPEN) return;
    // Never route legacy messages into a brand socket, even if its Owner has
    // just exited restricted mode. A fresh handshake is required.
    if (ctx.identity?.brandId) return;
    try {
      if (!await this.validateIdentity(client,ctx)) return;
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    } catch { this.clients.delete(client); client.close(1008, "Access unavailable"); }
  }

  /** Load the app-context (express-session) for an upgrade request. */
  private runSessionMiddleware(req: IncomingMessage): Promise<void> {
    if (!this.sessionMiddleware) return Promise.resolve();
    return new Promise((resolve) => {
      const fakeRes: any = {
        getHeader() {},
        setHeader() {},
        on() {},
        once() {},
        emit() {},
        end() {},
      };
      try {
        this.sessionMiddleware(req as any, fakeRes, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  /**
   * Resolve the socket's identity from the Clerk session cookie (verified with
   * the managed SDK) and the durable local binding. The express-session is
   * consulted ONLY for app context (brand workspace, dev test-login) and only
   * when it is bound to the same verified identity.
   */
  private async authenticate(req: IncomingMessage): Promise<{ userId: string | null; role: string | null; identity?: SocketIdentity }> {
    await this.runSessionMiddleware(req);
    const session: any = (req as any).session;
    const identity = await authenticateSocketUpgrade(req, {
      devTestLoginUserId: session?.devTestLogin?.userId ?? null,
    });
    if (!identity) return { userId: null, role: null };
    const sessionBoundToIdentity = identity.devTestLogin
      ? session?.devTestLogin?.userId === identity.userId
      : session?.clerkAuth?.clerkUserId === identity.clerkUserId;
    if (!sessionBoundToIdentity && session) {
      // Foreign/unbound app session: never let its context leak onto this socket.
      (req as any).session = undefined;
      (req as any).sessionID = undefined;
    }
    try {
      const storage = await import("./storage");
      const user = await storage.getUser(identity.userId);
      if (!user || user.enabled === false) return { userId: null, role: null };
      (req as any).user = user;
      const { resolveBrandAccess } = await import("./brand-workspace-access");
      const access = await resolveBrandAccess(req as any);
      if (access?.scoped) return { userId: user.id, role: "brandadmin", identity };
      return { userId: user.id, role: user.role ?? null, identity };
    } catch {
      return { userId: identity.userId, role: "brandadmin", identity };
    }
  }

  private startRevalidation() {
    if (this.revalidationTimer) return;
    this.revalidationTimer = setInterval(() => {
      void this.revalidateClients();
    }, REVALIDATE_INTERVAL_MS);
    this.revalidationTimer.unref?.();
  }

  private async revalidateClients() {
    const now = Date.now();
    for (const [ws, ctx] of Array.from(this.clients.entries())) {
      if (!ctx.userId || !ctx.principal) continue;
      if (now - ctx.connectedAt > MAX_SOCKET_LIFETIME_MS) {
        this.clients.delete(ws);
        ws.close(1008, "Re-authentication required");
        continue;
      }
      const stillValid = await revalidateSocketIdentity(ctx.principal);
      if (!stillValid) {
        this.clients.delete(ws);
        ws.close(1008, "Session expired or revoked");
      }
    }
  }

  private async canSubscribe(ctx: ClientCtx, topic: string): Promise<boolean> {
    if (ctx.identity?.brandId) return topic === "brand-notifications";
    if (topic === "brand-notifications") return false;
    const isSensitive = SENSITIVE_TOPIC_PREFIXES.some((p) => topic === p || topic.startsWith(p));
    if (!isSensitive) return true;
    if (!ctx.userId) return false;
    if (topic === "agent:queue" || topic === "agent:presence") {
      return isStaff(ctx.role);
    }
    if (topic === "support-ops") {
      return isAdminRole(ctx.role);
    }
    // Commons (Task #611): the oversight live tail is owner/admin only; a
    // conversation topic requires the caller to be a member of it.
    if (topic === "commons:oversight") {
      return isAdminRole(ctx.role);
    }
    if (topic.startsWith("commons:conv:")) {
      if (!isStaff(ctx.role)) return false;
      const conversationId = topic.slice("commons:conv:".length);
      if (!conversationId) return false;
      try {
        const { isConversationMember } = await import("./commons-store");
        return await isConversationMember(conversationId, `human:${ctx.userId}`);
      } catch {
        return false;
      }
    }
    if (topic.startsWith("ticket:")) {
      if (isStaff(ctx.role)) return true;
      // Non-staff may only subscribe to their own ticket topics.
      const ticketId = parseInt(topic.slice("ticket:".length), 10);
      if (!Number.isFinite(ticketId)) return false;
      try {
        const storage = await import("./storage");
        const ticket = await storage.getSupportTicket(ticketId);
        return !!ticket && ticket.userId === ctx.userId;
      } catch {
        return false;
      }
    }
    return false;
  }

  async revalidateSubscriptions() {
    await Promise.all([...this.clients].map(async ([ws,ctx]) => {
        if (!ctx.ready || !ctx.userId || ctx.checking) return;
        ctx.checking = true;
        try {
          if (!await this.validateIdentity(ws,ctx)) return;
          if (ctx.identity?.brandId && ctx.topics.has("brand-notifications") && ws.readyState === WebSocket.OPEN) {
            // No event data on the wire. The HTTP inbox rechecks context both
            // before its query and before delivery. Works across app instances.
            ws.send(JSON.stringify({type:"brand_notifications_changed",data:{}}));
          }
        } finally {ctx.checking=false;}
    }));
  }

  initialize(server: Server) {
    this.wss = createScopedWebSocketServer(server, "/ws");
    // Shared DB/session checks, not process-local disconnects, are authoritative.
    // Also sweep idle sockets: revocation does not depend on another event.
    const sweep = setInterval(() => {
      void this.revalidateSubscriptions().catch(() => {});
    },5000);
    sweep.unref();
    this.wss.on("close",() => clearInterval(sweep));

    this.wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      // Register listeners synchronously so any subscribe frames sent
      // immediately by the client after `open` are queued (not dropped) until
      // session authentication resolves.
      const ctx: ClientCtx = { userId: null, role: null, topics: new Set(), request:req, ready:false, connectedAt: Date.now() };
      this.clients.set(ws, ctx);

      const pending: {topic:string;contextKey?:string}[] = [];
      let authReady = false;

      const handleSubscribe = async (topic: string, contextKey?: string) => {
        if (ctx.userId && !await this.validateIdentity(ws,ctx)) return;
        if (ctx.identity?.brandId && contextKey !== ctx.identity.contextKey) {
          this.clients.delete(ws);ws.close(1008,"Access context changed");return;
        }
        const allowed = await this.canSubscribe(ctx, topic);
        if (!allowed) {
          ws.send(JSON.stringify({ type: "subscribe_denied", data: { topic } }));
          return;
        }
        ctx.topics.add(topic);
        ws.send(JSON.stringify({ type: "subscribed", data: { topic } }));
      };

      ws.on("message", async (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === "subscribe" && typeof msg.topic === "string") {
            if (!authReady) {
              if (pending.length < 100) pending.push({topic:msg.topic,contextKey:msg.contextKey});
              return;
            }
            await handleSubscribe(msg.topic,msg.contextKey);
          } else if (msg.type === "unsubscribe" && typeof msg.topic === "string") {
            ctx.topics.delete(msg.topic);
            ws.send(JSON.stringify({ type: "unsubscribed", data: { topic: msg.topic } }));
          }
        } catch {
          // ignore malformed messages
        }
      });

      ws.on("close", () => {
        this.clients.delete(ws);
      });

      ws.on("error", () => {
        this.clients.delete(ws);
      });

      // Resolve authentication asynchronously, then drain queued subscribes.
      this.authenticate(req)
        .then(async (auth) => {
          ctx.userId = auth.userId;
          ctx.role = auth.role;
          ctx.principal = auth.identity;
          if (ctx.userId) {
            // Brand-workspace / role context comes from the shared session
            // store and fails closed: an admitted principal without a bound,
            // live app-context session gets no realtime access.
            try {
              ctx.identity = await realtimeIdentity(req as any);
            } catch {
              this.clients.delete(ws);
              ws.close(1008, "Access unavailable");
              return;
            }
          }
          ctx.role = ctx.identity?.role ?? ctx.role;
          ctx.ready = true;
          authReady = true;
          ws.send(JSON.stringify({ type: "connected", data: { authenticated: !!ctx.userId } }));
          for (const item of pending) {
            await handleSubscribe(item.topic,item.contextKey);
          }
          pending.length = 0;
        })
        .catch((err: unknown) => {
          authReady = true;
          if ((err as Error)?.message === "foreign_origin") {
            this.clients.delete(ws);
            ws.close(1008, "Origin not allowed");
            return;
          }
          ws.send(JSON.stringify({ type: "connected", data: { authenticated: false } }));
        });
    });

    this.startRevalidation();
    console.log("WebSocket server initialized on /ws");
  }

  broadcast(message: WSMessage) {
    const payload = JSON.stringify(message);
    this.clients.forEach((ctx, client) => { void this.sendAuthorized(client,ctx,payload); });
  }

  /**
   * Revoke a live subscription to `topic` for every socket belonging to
   * `userId` (Task #611). Membership on `commons:conv:*` topics is checked at
   * subscribe time; when a member is removed from a private conversation this
   * must be called so the removed user stops receiving frames immediately,
   * not just on reconnect. The client gets a `subscription_revoked` frame so
   * the UI can exit the conversation.
   */
  revokeTopicForUser(userId: string, topic: string) {
    this.clients.forEach((ctx, client) => {
      if (ctx.userId === userId && ctx.topics.has(topic)) {
        ctx.topics.delete(topic);
        if (client.readyState === WebSocket.OPEN) {
          try {
            client.send(JSON.stringify({ type: "subscription_revoked", data: { topic } }));
          } catch (error) {
            console.error("Error notifying revoked subscriber:", error);
          }
        }
      }
    });
  }

  broadcastToTopic(topic: string, message: WSMessage) {
    const payload = JSON.stringify(message);
    this.clients.forEach((ctx, client) => {
      if (client.readyState === WebSocket.OPEN && ctx.topics.has(topic)) {
        void this.sendAuthorized(client,ctx,payload);
      }
    });
  }

  broadcastPlanCreated(planData: any) {
    this.broadcast({ type: "plan_created", data: planData });
  }

  broadcastStatsUpdate(stats: any) {
    this.broadcast({ type: "stats_updated", data: stats });
  }

  broadcastSensorData(deviceId: string, sensorData: any) {
    this.broadcastToTopic(`sensor:${deviceId}`, {
      type: "sensor_data",
      data: { deviceId, ...sensorData, timestamp: Date.now() },
    });
  }
}

export const wsManager = new WebSocketManager();
