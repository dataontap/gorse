// Task #780 — dedicated INTERNAL TEST commerce/eSIM MCP gateway.
// This is deliberately separate from WNOC MCP and is not production OAuth.

import crypto from "crypto";
import type { Express, Request, Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  internalTestCommerceService,
  type InternalTestCommerceService,
  type InternalTestPrincipal,
} from "./internal-test-mcp-service";

const PATH = "/mcp/internal-test";
const IDLE_MS = 30 * 60 * 1000;
const FORBIDDEN_OUTPUT_KEYS = new Set([
  "qr", "qrcode", "qr_code", "lpa", "lpa_code", "iccid", "msisdn", "imei", "eid",
  "activationcode", "activation_code", "cardnumber", "card_number", "cvc", "cvv",
]);
const FORBIDDEN_OUTPUT_KEY_PARTS = [
  "qrcode", "qr_code", "lpa", "iccid", "msisdn", "imei", "eid",
  "activationcode", "activation_code", "cardnumber", "card_number", "cvc", "cvv",
];
function safeEqual(a: string, b: string): boolean {
  const ah = crypto.createHash("sha256").update(a).digest();
  const bh = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ah, bh);
}

function authorized(req: Request): boolean {
  const configured = process.env.INTERNAL_TEST_MCP_BEARER_SECRET;
  const header = req.headers.authorization;
  if (!configured || typeof header !== "string" || !/^Bearer\s+\S+$/i.test(header)) return false;
  return safeEqual(header.replace(/^Bearer\s+/i, ""), configured);
}

// Defense in depth: backend payloads are recursively stripped before they can
// enter an MCP response. The backend should omit these fields as well.
export function sanitizeInternalTestMcpOutput(value: unknown): unknown {
  if (
    typeof value === "string" &&
    /(?:LPA\s*[:$]|esim_qrcode|data:image\/|\b(?:ICCID|MSISDN|IMEI|EID|CVV|CVC)\s*[:=]|\b\d{10,22}\b)/i.test(value)
  ) {
    return "[REDACTED SENSITIVE eSIM IDENTIFIER]";
  }
  if (Array.isArray(value)) return value.map(sanitizeInternalTestMcpOutput);
  if (!value || typeof value !== "object") return value;
  const clean: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalized = key.toLowerCase().replace(/[-\s]/g, "_");
    const compact = normalized.replace(/[^a-z0-9]/g, "");
    if (
      FORBIDDEN_OUTPUT_KEYS.has(normalized) ||
      FORBIDDEN_OUTPUT_KEY_PARTS.some((part) => compact.includes(part.replace(/_/g, "")))
    ) continue;
    clean[key] = sanitizeInternalTestMcpOutput(child);
  }
  return clean;
}

function assertFreeResult(value: unknown, path = "result"): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertFreeResult(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const monetary = /^(price|cost|fee|subtotal|total|servicePrice|esimPrice)(Cents|Usd)?$/i.test(key);
    if (monetary && child != null) {
      const numeric = typeof child === "number" ? child : Number(String(child).replace(/[^0-9.-]/g, ""));
      if (!Number.isFinite(numeric) || numeric !== 0) {
        throw new Error(`Internal-test backend returned a non-zero or invalid charge at ${path}.${key}`);
      }
    }
    assertFreeResult(child, `${path}.${key}`);
  }
}

function result(body: unknown) {
  assertFreeResult(body);
  const safe = sanitizeInternalTestMcpOutput(body);
  const payload =
    safe && typeof safe === "object" && !Array.isArray(safe)
      ? { ...(safe as Record<string, unknown>), sensitiveIdentifiersIncluded: false }
      : { result: safe, sensitiveIdentifiersIncluded: false };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
  };
}

function createServer(
  service: InternalTestCommerceService,
  principal: InternalTestPrincipal,
): McpServer {
  const server = new McpServer(
    { name: "internal-test-esim-commerce", version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "INTERNAL TEST ONLY. Service and eSIM cost are always zero. Never request payment/card data. Never expose QR/LPA/ICCID/MSISDN/IMEI/EID. Use status tools with opaque order/session references only.",
    },
  );
  const read = {
    readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
  };
  const write = {
    readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false,
  };

  server.registerTool("search_esim_plans", {
    title: "Search free internal-test eSIM plans",
    description: "Search the internal-test plan catalog. All returned service and eSIM costs are zero.",
    inputSchema: {
      countryCode: z.string().length(2).toUpperCase(),
      dataGb: z.number().positive().max(1000).optional(),
      durationDays: z.number().int().positive().max(365).optional(),
    },
    annotations: read,
  }, async (input) => result(await service.searchEsimPlans(input, principal)));

  server.registerTool("check_device_compatibility", {
    title: "Check device model compatibility",
    description: "Check eSIM compatibility by manufacturer and model; do not provide IMEI or EID.",
    inputSchema: {
      manufacturer: z.string().min(1).max(100),
      model: z.string().min(1).max(150),
      countryCode: z.string().length(2).toUpperCase().optional(),
    },
    annotations: read,
  }, async (input) => result(await service.checkDeviceCompatibility(input, principal)));

  const quoteInput = {
    planId: z.string().min(1).max(200),
    quantity: z.number().int().min(1).max(1).default(1),
    countryCode: z.string().length(2).toUpperCase(),
  };
  server.registerTool("get_checkout_quote", {
    title: "Get a zero-cost checkout quote",
    description: "Quote an internal-test eSIM order. No payment information is accepted or required.",
    inputSchema: quoteInput,
    annotations: read,
  }, async (input) => result(await service.getCheckoutQuote(input, principal)));

  server.registerTool("create_checkout_session", {
    title: "Create a free internal-test checkout session",
    description: "Create an internal-test checkout session without payment or card fields.",
    inputSchema: {
      ...quoteInput,
      idempotencyKey: z.string().min(8).max(200),
    },
    annotations: write,
  }, async (input) => result(await service.createCheckoutSession(input, principal)));

  const orderInput = { orderId: z.string().min(1).max(200) };
  server.registerTool("get_order_status", {
    title: "Get internal-test order status",
    description: "Get status using an opaque order reference.",
    inputSchema: orderInput,
    annotations: read,
  }, async (input) => result(await service.getOrderStatus(input, principal)));

  server.registerTool("get_esim_status", {
    title: "Get safe eSIM status",
    description: "Get provisioning state only; activation and subscriber identifiers are always omitted.",
    inputSchema: orderInput,
    annotations: read,
  }, async (input) => result(await service.getEsimStatus(input, principal)));

  server.registerTool("cancel_order", {
    title: "Cancel internal-test order",
    description: "Cancel an internal-test order before fulfillment.",
    inputSchema: {
      ...orderInput,
      reason: z.string().min(1).max(500).optional(),
      idempotencyKey: z.string().min(8).max(200),
    },
    annotations: {
      readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false,
    },
  }, async (input) => result(await service.cancelOrder(input, principal)));

  server.registerTool("retry_provisioning", {
    title: "Retry internal-test provisioning",
    description: "Retry failed provisioning; no activation material is returned.",
    inputSchema: {
      ...orderInput,
      idempotencyKey: z.string().min(8).max(200),
    },
    annotations: { ...write, idempotentHint: true },
  }, async (input) => result(await service.retryProvisioning(input, principal)));
  return server;
}

interface Session {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  lastActivity: number;
}
const sessions = new Map<string, Session>();
const cleanup = setInterval(() => {
  const cutoff = Date.now() - IDLE_MS;
  for (const [id, session] of sessions) {
    if (session.lastActivity < cutoff) {
      sessions.delete(id);
      void session.server.close().catch(() => {});
    }
  }
}, 5 * 60 * 1000);
cleanup.unref();

export function setupInternalTestMcpGateway(
  app: Express,
  service: InternalTestCommerceService = internalTestCommerceService,
): void {
  const auth = (req: Request, res: Response): boolean => {
    if (authorized(req)) return true;
    res.set("WWW-Authenticate", 'Bearer realm="internal-test-mcp"');
    res.status(401).json({ error: "Unauthorized", auth: "internal_bearer" });
    return false;
  };

  app.post(PATH, async (req: Request, res: Response) => {
    if (!auth(req, res)) return;
    try {
      const id = req.headers["mcp-session-id"] as string | undefined;
      if (id) {
        const session = sessions.get(id);
        if (!session) return void res.status(404).json({ error: "Session not found" });
        session.lastActivity = Date.now();
        await session.transport.handleRequest(req, res, req.body);
        return;
      }
      const userId = process.env.INTERNAL_TEST_MCP_USER_ID?.trim();
      if (!userId) {
        return void res.status(503).json({
          error: "Internal test MCP user binding is not configured",
        });
      }
      const principal: InternalTestPrincipal = {
        authType: "internal_bearer",
        subject: "internal-test-mcp",
        userId,
      };
      const server = createServer(service, principal);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => `internal-test-${crypto.randomUUID()}`,
        onsessioninitialized: (sessionId) => {
          sessions.set(sessionId, { transport, server, lastActivity: Date.now() });
        },
      });
      transport.onclose = () => {
        for (const [sessionId, session] of sessions) {
          if (session.transport === transport) sessions.delete(sessionId);
        }
      };
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) {
        res.status(500).json({ error: "Internal test MCP error", message: (error as Error).message });
      }
    }
  });

  for (const method of ["get", "delete"] as const) {
    app[method](PATH, async (req: Request, res: Response) => {
      if (!auth(req, res)) return;
      const id = req.headers["mcp-session-id"] as string | undefined;
      const session = id ? sessions.get(id) : undefined;
      if (!session) return void res.status(404).json({ error: "Session not found" });
      session.lastActivity = Date.now();
      await session.transport.handleRequest(req, res);
      if (method === "delete") sessions.delete(id!);
    });
  }

  app.get(`${PATH}/health`, (_req, res) => {
    const configured = Boolean(
      process.env.INTERNAL_TEST_MCP_BEARER_SECRET &&
      process.env.INTERNAL_TEST_MCP_USER_ID,
    );
    res.json({
      status: configured ? "healthy" : "disabled",
      configured,
      server: "internal-test-esim-commerce",
      environment: "INTERNAL TEST",
      transport: "streamable-http",
      auth: "dedicated-internal-bearer (not OAuth)",
      sessionPolicy: { idleTimeoutMinutes: IDLE_MS / 60_000 },
      pricing: { service: "free", esim: "free", paymentRequired: false },
      tools: [
        "search_esim_plans", "check_device_compatibility", "get_checkout_quote",
        "create_checkout_session", "get_order_status", "get_esim_status",
        "cancel_order", "retry_provisioning",
      ],
    });
  });
}