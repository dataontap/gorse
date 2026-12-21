import { Router, Request, Response, NextFunction } from "express";
import { db } from "@shared/db";
import { eq, and, desc, sql } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import argon2 from "argon2";
import {
  acpApiKeys,
  esimOrders,
  esimOrderItems,
  physicalSimOrders,
  acpOrderLogs,
  simProfiles,
  imsiInventory,
  userSpending,
  acpEsimOrderSchema,
  acpPhysicalSimOrderSchema,
} from "@shared/schema";
import {
  activateForAcp,
  hasExactActivationPermission,
  listPolicySafeProfiles,
} from "./acp-activation";
import {
  ACP_INVITATION_ACK,
  createInvitationForAcp,
  hasExactInvitationPermission,
} from "./acp-invitation";

const router = Router();

function requireSecureAcpTransport(req: Request, res: Response, next: NextFunction) {
  // Replit terminates TLS before Express and `trust proxy` is enabled by the
  // app. In production, never accept a Bearer credential over an insecure
  // request even if a proxy or client is misconfigured.
  if (process.env.NODE_ENV === "production" && !req.secure) {
    return res.status(400).json({
      error: "https_required",
      message: "ACP endpoints require HTTPS.",
    });
  }
  next();
}

function getAcpPublicHttpsOrigin(req: Request): string {
  const configuredOrigin = process.env.ACP_PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  if (configuredOrigin?.startsWith("https://")) return configuredOrigin;

  // The deployed request host is the canonical origin when an explicit
  // configuration is not needed. Always advertise HTTPS to Actions.
  return `https://${req.get("host")}`;
}

router.use(requireSecureAcpTransport);

// Generate order number
function generateOrderNumber(prefix: string): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `${prefix}-${timestamp}-${random}`;
}

// Generate API key
function generateApiKey(): string {
  return `acp_${crypto.randomBytes(32).toString("hex")}`;
}

export async function resolveCreatedAcpKey<T>(
  returnedRows: T[],
  findInsertedRecord: () => Promise<T | undefined>,
): Promise<T> {
  const record = returnedRows[0] ?? await findInsertedRecord();
  if (!record) {
    throw new Error("ACP key record was not available after creation");
  }
  return record;
}

export function buildAcpOpenApiSpec(serverUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Dot ACP Controlled Action API",
      version: "2.0.0",
      description:
        "A policy-controlled ACP surface for safe profile discovery, line activation, and subscriber invitation requests. Mutating actions are independently default-off, require exact key permissions, and never return credentials, tokens, carrier identifiers, delivery details, or account status.",
    },
    servers: [{ url: serverUrl }],
    paths: {
      "/api/acp/profiles": {
        get: {
          operationId: "listSimProfiles",
          tags: ["Profiles"],
          summary: "List available SIM profiles",
          description:
            "Returns safe catalog metadata only. Do not infer pricing, inventory, customer information, or activation details from this response.",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": {
              description: "Available active profiles",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ProfileList" } } },
            },
            "401": { $ref: "#/components/responses/Unauthorized" },
          },
        },
      },
      "/api/acp/activate": {
        post: {
          operationId: "activateOxioLine",
          tags: ["Activation"],
          summary: "Activate one policy-approved eSIM line",
          description: "Requires the exact line:activate key permission and an Idempotency-Key. Broad read, order, and wildcard permissions do not authorize this action.",
          security: [{ bearerAuth: [] }],
          parameters: [{
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string", minLength: 8, maxLength: 128 },
          }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/ActivationRequest" } } },
          },
          responses: {
            "200": {
              description: "Activation completed after fulfillment confirmation",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ActivationSuccess" } } },
            },
            "202": { description: "Activation is pending fulfillment confirmation or the same request is already processing" },
            "403": { description: "Key or policy denied the action" },
            "409": { description: "Idempotency key reused for different input" },
            "422": { description: "Generic invitation response; no account existence disclosure" },
            "429": { description: "Per-key policy cap reached" },
            "502": { description: "Canonical upstream activation failed" },
          },
        },
      },
      "/api/acp/invitations": {
        post: {
          operationId: "createOxioInvitation",
          tags: ["Invitations"],
          summary: "Request a policy-controlled invitation",
          description: "Requires the exact invite:create key permission. Wildcard, read, order, and line:activate permissions do not authorize this action. Every valid authorized request receives the same acknowledgement.",
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/InvitationRequest" } } },
          },
          responses: {
            "202": {
              description: "Uniform invitation acknowledgement",
              content: { "application/json": { schema: { $ref: "#/components/schemas/InvitationAcknowledgement" } } },
            },
            "400": { description: "Invalid request shape or email" },
            "401": { $ref: "#/components/responses/Unauthorized" },
            "403": { description: "The key lacks the exact invitation permission" },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "ACP API key",
          description: "Use the one-time key value as an HTTP Bearer token.",
        },
      },
      responses: {
        Unauthorized: {
          description: "Missing, invalid, expired, or revoked ACP key",
          content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorResult" } } },
        },
      },
      schemas: {
        Profile: {
          type: "object",
          additionalProperties: false,
          required: ["id", "name", "displayName", "profileType", "voiceEnabled", "smsEnabled"],
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            displayName: { type: ["string", "null"] },
            description: { type: ["string", "null"] },
            profileType: { type: ["string", "null"] },
            voiceEnabled: { type: "boolean" },
            smsEnabled: { type: "boolean" },
          },
        },
        ProfileList: {
          type: "object",
          additionalProperties: false,
          required: ["success", "profiles"],
          properties: {
            success: { type: "boolean" },
            profiles: { type: "array", items: { $ref: "#/components/schemas/Profile" } },
          },
        },
        ActivationRequest: {
          type: "object",
          additionalProperties: false,
          required: ["email", "profileId", "countryCode"],
          properties: {
            email: { type: "string", format: "email" },
            profileId: { type: "string" },
            countryCode: { type: "string", minLength: 2, maxLength: 2 },
            preferredAreaCode: { type: "string", pattern: "^[0-9]{3}$" },
          },
        },
        ActivationSuccess: {
          type: "object",
          additionalProperties: false,
          required: ["success", "status", "message", "manageUrl"],
          properties: {
            success: { type: "boolean", const: true },
            status: { type: "string", const: "completed" },
            message: {
              type: "string",
              const: "Your line is active. Sign in to Dot at https://gorse.dotmobile.app/me/plans to retrieve your eSIM profile.",
            },
            manageUrl: { type: "string", const: "https://OXIOnetwork.com/me" },
          },
        },
        InvitationRequest: {
          type: "object",
          additionalProperties: false,
          required: ["email"],
          properties: {
            email: { type: "string", format: "email", maxLength: 320 },
          },
        },
        InvitationAcknowledgement: {
          type: "object",
          additionalProperties: false,
          required: ["success", "status", "message"],
          properties: {
            success: { type: "boolean", const: true },
            status: { type: "string", const: "accepted" },
            message: { type: "string", const: ACP_INVITATION_ACK.message },
          },
        },
        ErrorResult: {
          type: "object",
          additionalProperties: false,
          required: ["error"],
          properties: {
            error: { type: "string" },
            message: { type: "string" },
          },
        },
      },
    },
  };
}

// ACP API Key authentication middleware
interface AcpRequest extends Request {
  acpApiKey?: {
    id: string;
    userId: string;
    permissions: string[];
  };
}

async function authenticateAcpKey(req: AcpRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      error: "unauthorized",
      message: "Missing or invalid API key. Use Bearer token authentication.",
    });
  }
  
  const apiKey = authHeader.substring(7).trim();
  const prefix = apiKey.substring(0, 8);
  
  try {
    // Prefixes are an index, not an identity. Check every candidate so a
    // prefix collision cannot authenticate against the wrong record.
    const keyRecords = await db
      .select()
      .from(acpApiKeys)
      .where(eq(acpApiKeys.keyPrefix, prefix));

    let matchingRecord: (typeof keyRecords)[number] | undefined;
    for (const candidate of keyRecords) {
      try {
        if (await argon2.verify(candidate.keyHash, apiKey)) {
          matchingRecord = candidate;
          break;
        }
      } catch {
        // A malformed persisted hash is treated as a non-matching key.
      }
    }

    if (!matchingRecord) {
      return res.status(401).json({
        error: "invalid_api_key",
        message: "API key not found or inactive.",
      });
    }

    // Use SQL for boolean/timestamp gating because the neon-http driver can
    // coerce direct boolean and timestamp reads.
    const [state] = await db
      .select({
        isActive: sql<number>`CASE WHEN ${acpApiKeys.isActive} = true THEN 1 ELSE 0 END`,
        expiresAt: sql<string | null>`${acpApiKeys.expiresAt}::text`,
      })
      .from(acpApiKeys)
      .where(eq(acpApiKeys.id, matchingRecord.id));

    if (!state?.isActive) {
      return res.status(401).json({
        error: "invalid_api_key",
        message: "API key not found or inactive.",
      });
    }

    if (state.expiresAt && new Date(state.expiresAt) < new Date()) {
      return res.status(401).json({
        error: "api_key_expired",
        message: "API key has expired. Please generate a new one.",
      });
    }
    
    // Update last used
    await db.update(acpApiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(acpApiKeys.id, matchingRecord.id));
    
    req.acpApiKey = {
      id: matchingRecord.id,
      userId: matchingRecord.userId,
      permissions: Array.isArray(matchingRecord.permissions)
        ? matchingRecord.permissions as string[]
        : [],
    };
    
    next();
  } catch (error) {
    console.error("ACP auth error:", error);
    return res.status(500).json({
      error: "authentication_error",
      message: "Failed to authenticate API key.",
    });
  }
}

type AcpPermission = "profile:read" | "order:list" | "order:status" | "order:esim" | "order:physical";

function requireAcpPermission(...requiredPermissions: AcpPermission[]) {
  return (req: AcpRequest, res: Response, next: NextFunction) => {
    const permissions = req.acpApiKey?.permissions || [];
    const isReadOperation = (permission: AcpPermission) =>
      permission === "profile:read" || permission === "order:list" || permission === "order:status";
    const permitted = requiredPermissions.some((permission) =>
      permissions.includes(permission) ||
      permissions.includes("*") ||
      (isReadOperation(permission) && permissions.includes("read")) ||
      (permission.startsWith("order:") && permissions.includes("order")),
    );
    if (!permitted) {
      return res.status(403).json({
        error: "insufficient_permissions",
        message: "This ACP key is not permitted to call this operation.",
      });
    }
    next();
  };
}

// Log ACP request
async function logAcpRequest(
  acpApiKeyId: string | null,
  endpoint: string,
  method: string,
  requestBody: any,
  statusCode: number,
  responseBody: any,
  orderId?: { esim?: string; physical?: string },
  req?: Request
) {
  try {
    await db.insert(acpOrderLogs).values({
      acpApiKeyId,
      endpoint,
      method,
      // ACP order payloads and responses can contain activation and shipping
      // data. Retain an audit marker, never the actual bodies.
      requestBody: { redacted: true },
      statusCode,
      responseBody: { redacted: true },
      ipAddress: req?.ip || req?.socket.remoteAddress,
      userAgent: req?.headers["user-agent"],
    });
  } catch (error) {
    console.error("Failed to log ACP request:", error);
  }
}

// Schema discovery is intentionally unauthenticated so ChatGPT can import it;
// every operation described by the document still requires an ACP Bearer key.
router.get("/openapi.json", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(buildAcpOpenApiSpec(getAcpPublicHttpsOrigin(req)));
});

// ============================================
// Protected, model-safe read endpoints
// ============================================

// Get available SIM profiles. Pricing and provisioning fields are deliberately
// not part of this Action surface.
router.get("/profiles", authenticateAcpKey, requireAcpPermission("profile:read"), async (req, res) => {
  try {
    const acpReq = req as AcpRequest;
    const allowedProfileIds = await listPolicySafeProfiles(
      hasExactActivationPermission(acpReq.acpApiKey?.permissions || []),
    );
    const profiles = await db
      .select({
        id: simProfiles.id,
        name: simProfiles.name,
        displayName: simProfiles.displayName,
        description: simProfiles.description,
        profileType: simProfiles.profileType,
        voiceEnabled: sql<number>`CASE WHEN ${simProfiles.voiceEnabled} = true THEN 1 ELSE 0 END`,
        smsEnabled: sql<number>`CASE WHEN ${simProfiles.smsEnabled} = true THEN 1 ELSE 0 END`,
      })
      .from(simProfiles)
      .where(and(
        eq(simProfiles.isActive, true),
        ...(allowedProfileIds === null
          ? []
          : [sql`${simProfiles.id} = ANY(${allowedProfileIds}::varchar[])`]),
      ));
    
    res.json({
      success: true,
      profiles: profiles.map((profile) => ({
        ...profile,
        voiceEnabled: profile.voiceEnabled === 1,
        smsEnabled: profile.smsEnabled === 1,
      })),
    });
  } catch (error) {
    console.error("Error fetching profiles:", error);
    res.status(500).json({
      success: false,
      error: "Failed to fetch SIM profiles",
    });
  }
});

const activationSchema = z.object({
  email: z.string().email().max(320),
  profileId: z.string().min(1).max(128),
  countryCode: z.string().regex(/^[A-Za-z]{2}$/),
  preferredAreaCode: z.string().regex(/^\d{3}$/).optional(),
}).strict();

router.post("/activate", authenticateAcpKey, async (req: AcpRequest, res) => {
  res.set("Cache-Control", "no-store");
  const requestKey = String(req.header("Idempotency-Key") || "").trim();
  if (requestKey.length < 8 || requestKey.length > 128) {
    return res.status(400).json({ success: false, error: "invalid_idempotency_key", message: "A valid Idempotency-Key header is required." });
  }
  const parsed = activationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: "invalid_request", message: "The activation request is invalid." });
  }
  try {
    const result = await activateForAcp({
      acpApiKeyId: req.acpApiKey!.id,
      actorUserId: req.acpApiKey!.userId,
      permissions: req.acpApiKey!.permissions,
      requestKey,
      email: parsed.data.email,
      profileId: parsed.data.profileId,
      countryCode: parsed.data.countryCode.toUpperCase(),
      preferredAreaCode: parsed.data.preferredAreaCode,
      req,
    });
    return res.status(result.status).json(result.body);
  } catch (error) {
    console.error("[acp-activation] request failed:", error);
    return res.status(503).json({ success: false, error: "activation_unavailable", message: "Activation is temporarily unavailable." });
  }
});

const invitationSchema = z.object({
  email: z.string().trim().email().max(320),
}).strict();

// Mounted by routes.ts, this is app.post("/api/acp/invitations").
router.post("/invitations", authenticateAcpKey, async (req: AcpRequest, res) => {
  res.set("Cache-Control", "no-store");
  const parsed = invitationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      error: "invalid_request",
      message: "A valid email address is required.",
    });
  }
  // This privileged grant intentionally bypasses requireAcpPermission because
  // that helper expands wildcard/read/order permissions.
  if (!hasExactInvitationPermission(req.acpApiKey?.permissions || [])) {
    return res.status(403).json({
      error: "insufficient_permissions",
      message: "This ACP key is not permitted to call this operation.",
    });
  }
  try {
    const result = await createInvitationForAcp({
      acpApiKeyId: req.acpApiKey!.id,
      permissions: req.acpApiKey!.permissions,
      email: parsed.data.email,
    });
    return res.status(result.status).json(result.body);
  } catch {
    // No target, token, account, policy, or delivery detail is safe to log or
    // return here. A uniform response also covers transient mail failures.
    return res.status(202).json(ACP_INVITATION_ACK);
  }
});

// ============================================
// Authenticated Endpoints
// ============================================

// Order eSIM(s) - Instant delivery
router.post("/order/esim", authenticateAcpKey, requireAcpPermission("order:esim"), async (req: AcpRequest, res) => {
  try {
    const validated = acpEsimOrderSchema.parse(req.body);
    const { profileId, quantity } = validated;
    
    // Check profile exists
    const [profile] = await db
      .select()
      .from(simProfiles)
      .where(and(
        eq(simProfiles.id, profileId),
        eq(simProfiles.isActive, true)
      ));
    
    if (!profile) {
      const response = { success: false, error: "Profile not found or inactive" };
      await logAcpRequest(req.acpApiKey!.id, "/order/esim", "POST", req.body, 404, response, undefined, req);
      return res.status(404).json(response);
    }
    
    // Check available IMSIs
    const [availableCount] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(imsiInventory)
      .where(and(
        eq(imsiInventory.profileId, profileId),
        eq(imsiInventory.status, "available")
      ));
    
    if ((availableCount?.count || 0) < quantity) {
      const response = { 
        success: false, 
        error: "Insufficient inventory",
        availableCount: availableCount?.count || 0,
        requestedQuantity: quantity,
      };
      await logAcpRequest(req.acpApiKey!.id, "/order/esim", "POST", req.body, 400, response, undefined, req);
      return res.status(400).json(response);
    }
    
    // Calculate pricing
    const pricePerSim = 1.00;
    const totalAmount = pricePerSim * quantity;
    
    // Check spending limit
    const [spending] = await db
      .select()
      .from(userSpending)
      .where(eq(userSpending.userId, req.acpApiKey!.userId));
    
    const currentSpent = parseFloat(spending?.totalSpent || "0");
    const spendingLimit = parseFloat(spending?.spendingLimit || "1000");
    
    if (currentSpent + totalAmount > spendingLimit) {
      const response = {
        success: false,
        error: "Spending limit exceeded",
        currentSpent,
        spendingLimit,
        orderAmount: totalAmount,
      };
      await logAcpRequest(req.acpApiKey!.id, "/order/esim", "POST", req.body, 400, response, undefined, req);
      return res.status(400).json(response);
    }
    
    // Create order
    const orderNumber = generateOrderNumber("ESIM");
    const [order] = await db.insert(esimOrders).values({
      orderNumber,
      userId: req.acpApiKey!.userId,
      apiUserId: req.acpApiKey!.id,
      profileId,
      quantity,
      pricePerSim: pricePerSim.toFixed(2),
      totalAmount: totalAmount.toFixed(2),
      status: "processing",
      acp_api_key_id: req.acpApiKey!.id,
      order_type: "esim",
    } as any).returning();
    
    // Assign IMSIs and create order items
    const assignedImsis = await db
      .select()
      .from(imsiInventory)
      .where(and(
        eq(imsiInventory.profileId, profileId),
        eq(imsiInventory.status, "available")
      ))
      .limit(quantity);
    
    const orderItems = [];
    for (const imsi of assignedImsis) {
      // Update IMSI status
      await db.update(imsiInventory)
        .set({ status: "assigned", assignedAt: new Date() })
        .where(eq(imsiInventory.id, imsi.id));
      
      // Create order item with activation code
      const activationCode = `LPA:1$esim.provider.com$${crypto.randomBytes(16).toString("hex").toUpperCase()}`;
      const [item] = await db.insert(esimOrderItems).values({
        orderId: order.id,
        imsiId: imsi.id,
        imsi: imsi.imsi,
        activationCode,
        iccid: `89${profile.mcc}${profile.mnc}${crypto.randomBytes(8).toString("hex").substring(0, 12)}`,
        status: "provisioned",
      }).returning();
      
      orderItems.push(item);
    }
    
    // Update order status
    await db.update(esimOrders)
      .set({ status: "provisioned", provisionedAt: new Date() })
      .where(eq(esimOrders.id, order.id));
    
    // Update spending
    await db.insert(userSpending)
      .values({
        userId: req.acpApiKey!.userId,
        totalSimsOrdered: quantity,
        totalSpent: totalAmount.toFixed(2),
        lastOrderAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userSpending.userId,
        set: {
          totalSimsOrdered: sql`${userSpending.totalSimsOrdered} + ${quantity}`,
          totalSpent: sql`${userSpending.totalSpent} + ${totalAmount}`,
          lastOrderAt: new Date(),
        },
      });
    
    const response = {
      success: true,
      order: {
        orderNumber,
        orderId: order.id,
        profileName: profile.name,
        quantity,
        pricePerSim,
        totalAmount,
        status: "provisioned",
        items: orderItems.map(item => ({
          imsi: item.imsi,
          iccid: item.iccid,
          activationCode: item.activationCode,
          status: item.status,
        })),
      },
      message: `Successfully provisioned ${quantity} eSIM(s). Use the activation codes to install on devices.`,
    };
    
    await logAcpRequest(req.acpApiKey!.id, "/order/esim", "POST", req.body, 200, response, { esim: order.id }, req);
    res.json(response);
    
  } catch (error) {
    if (error instanceof z.ZodError) {
      const response = { success: false, error: "Validation error", details: error.errors };
      await logAcpRequest(req.acpApiKey?.id || null, "/order/esim", "POST", req.body, 400, response, undefined, req);
      return res.status(400).json(response);
    }
    console.error("eSIM order error:", error);
    const response = { success: false, error: "Failed to process eSIM order" };
    await logAcpRequest(req.acpApiKey?.id || null, "/order/esim", "POST", req.body, 500, response, undefined, req);
    res.status(500).json(response);
  }
});

// Order Physical SIM(s) - Requires shipping
router.post("/order/physical", authenticateAcpKey, requireAcpPermission("order:physical"), async (req: AcpRequest, res) => {
  try {
    const validated = acpPhysicalSimOrderSchema.parse(req.body);
    
    // Check profile exists
    const [profile] = await db
      .select()
      .from(simProfiles)
      .where(and(
        eq(simProfiles.id, validated.profileId),
        eq(simProfiles.isActive, true)
      ));
    
    if (!profile) {
      const response = { success: false, error: "Profile not found or inactive" };
      await logAcpRequest(req.acpApiKey!.id, "/order/physical", "POST", req.body, 404, response, undefined, req);
      return res.status(404).json(response);
    }
    
    // Calculate pricing
    const pricePerSim = 5.00;
    const shippingCosts = { standard: 0, express: 9.99, overnight: 19.99 };
    const shippingCost = shippingCosts[validated.shippingMethod || "standard"];
    const totalAmount = (pricePerSim * validated.quantity) + shippingCost;
    
    // Create order (pending payment)
    const orderNumber = generateOrderNumber("PSIM");
    const [order] = await db.insert(physicalSimOrders).values({
      orderNumber,
      userId: req.acpApiKey!.userId,
      acpApiKeyId: req.acpApiKey!.id,
      quantity: validated.quantity,
      pricePerSim: pricePerSim.toFixed(2),
      shippingCost: shippingCost.toFixed(2),
      totalAmount: totalAmount.toFixed(2),
      shippingName: validated.shippingName,
      shippingAddress1: validated.shippingAddress1,
      shippingAddress2: validated.shippingAddress2,
      shippingCity: validated.shippingCity,
      shippingState: validated.shippingState,
      shippingZip: validated.shippingZip,
      shippingCountry: validated.shippingCountry,
      shippingPhone: validated.shippingPhone,
      shippingMethod: validated.shippingMethod,
      status: "pending",
    }).returning();
    
    // For test mode, simulate successful payment with Stripe test card
    const simulatedPayment = {
      paymentIntentId: `pi_test_${crypto.randomBytes(12).toString("hex")}`,
      status: "succeeded",
      testCard: "4242424242424242",
    };
    
    // Update order as paid
    await db.update(physicalSimOrders)
      .set({
        stripePaymentIntentId: simulatedPayment.paymentIntentId,
        stripePaymentStatus: simulatedPayment.status,
        paidAt: new Date(),
        status: "processing",
      })
      .where(eq(physicalSimOrders.id, order.id));
    
    const response = {
      success: true,
      order: {
        orderNumber,
        orderId: order.id,
        profileName: profile.name,
        quantity: validated.quantity,
        pricePerSim,
        shippingCost,
        totalAmount,
        status: "processing",
        payment: {
          status: "paid",
          testMode: true,
          paymentIntentId: simulatedPayment.paymentIntentId,
        },
        shipping: {
          name: validated.shippingName,
          address: `${validated.shippingAddress1}${validated.shippingAddress2 ? ", " + validated.shippingAddress2 : ""}`,
          city: validated.shippingCity,
          state: validated.shippingState,
          zip: validated.shippingZip,
          country: validated.shippingCountry,
          method: validated.shippingMethod,
          estimatedDelivery: validated.shippingMethod === "overnight" ? "1-2 business days" :
                            validated.shippingMethod === "express" ? "3-5 business days" : "7-10 business days",
        },
      },
      message: `Physical SIM order placed successfully. ${validated.quantity} SIM card(s) will be shipped to the provided address.`,
    };
    
    await logAcpRequest(req.acpApiKey!.id, "/order/physical", "POST", req.body, 200, response, { physical: order.id }, req);
    res.json(response);
    
  } catch (error) {
    if (error instanceof z.ZodError) {
      const response = { success: false, error: "Validation error", details: error.errors };
      await logAcpRequest(req.acpApiKey?.id || null, "/order/physical", "POST", req.body, 400, response, undefined, req);
      return res.status(400).json(response);
    }
    console.error("Physical SIM order error:", error);
    const response = { success: false, error: "Failed to process physical SIM order" };
    await logAcpRequest(req.acpApiKey?.id || null, "/order/physical", "POST", req.body, 500, response, undefined, req);
    res.status(500).json(response);
  }
});

// Get order status
router.get("/order/:orderNumber", authenticateAcpKey, requireAcpPermission("order:status"), async (req: AcpRequest, res) => {
  try {
    const { orderNumber } = req.params;
    
    // Try eSIM order first
    const [esimOrder] = await db
      .select()
      .from(esimOrders)
      .where(and(
        eq(esimOrders.orderNumber, orderNumber),
        eq(esimOrders.apiUserId, req.acpApiKey!.id),
      ));
    
    if (esimOrder) {
      return res.json({
        success: true,
        orderType: "esim",
        order: {
          orderNumber: esimOrder.orderNumber,
          type: "esim",
          quantity: esimOrder.quantity,
          status: esimOrder.status,
          createdAt: esimOrder.createdAt,
        },
      });
    }
    
    // Try physical SIM order
    const [physicalOrder] = await db
      .select()
      .from(physicalSimOrders)
      .where(and(
        eq(physicalSimOrders.orderNumber, orderNumber),
        eq(physicalSimOrders.acpApiKeyId, req.acpApiKey!.id),
      ));
    
    if (physicalOrder) {
      return res.json({
        success: true,
        orderType: "physical",
        order: {
          orderNumber: physicalOrder.orderNumber,
          type: "physical",
          quantity: physicalOrder.quantity,
          status: physicalOrder.status,
          createdAt: physicalOrder.createdAt,
        },
      });
    }
    
    res.status(404).json({
      success: false,
      error: "Order not found",
    });
    
  } catch (error) {
    console.error("Order status error:", error);
    res.status(500).json({
      success: false,
      error: "Failed to fetch order status",
    });
  }
});

// List user orders
router.get("/orders", authenticateAcpKey, requireAcpPermission("order:list"), async (req: AcpRequest, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 100);
    const offset = Math.min(Math.max(parseInt(req.query.offset as string) || 0, 0), 10_000);
    const fetchedRows = limit + offset;
    
    const esimOrdersList = await db
      .select({
        orderNumber: esimOrders.orderNumber,
        type: sql<string>`'esim'`,
        quantity: esimOrders.quantity,
        totalAmount: esimOrders.totalAmount,
        status: esimOrders.status,
        createdAt: esimOrders.createdAt,
      })
      .from(esimOrders)
      .where(eq(esimOrders.apiUserId, req.acpApiKey!.id))
      .orderBy(desc(esimOrders.createdAt))
      .limit(fetchedRows)
      .offset(0);
    
    const physicalOrdersList = await db
      .select({
        orderNumber: physicalSimOrders.orderNumber,
        type: sql<string>`'physical'`,
        quantity: physicalSimOrders.quantity,
        totalAmount: physicalSimOrders.totalAmount,
        status: physicalSimOrders.status,
        createdAt: physicalSimOrders.createdAt,
      })
      .from(physicalSimOrders)
      .where(eq(physicalSimOrders.acpApiKeyId, req.acpApiKey!.id))
      .orderBy(desc(physicalSimOrders.createdAt))
      .limit(fetchedRows)
      .offset(0);
    
    const allOrders = [...esimOrdersList, ...physicalOrdersList]
      .sort((a, b) => new Date(b.createdAt!).getTime() - new Date(a.createdAt!).getTime())
      .slice(offset, offset + limit);
    
    res.json({
      success: true,
      orders: allOrders.map((order) => ({
        orderNumber: order.orderNumber,
        type: order.type,
        quantity: order.quantity,
        status: order.status,
        createdAt: order.createdAt,
      })),
      pagination: { limit, offset },
    });
    
  } catch (error) {
    console.error("List orders error:", error);
    res.status(500).json({
      success: false,
      error: "Failed to list orders",
    });
  }
});

export default router;
