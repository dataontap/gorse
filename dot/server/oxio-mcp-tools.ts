import type { Request } from "express";
import { and, eq, sql } from "drizzle-orm";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { db, sessionPool } from "@shared/db";
import { oxioLines, simProfiles } from "@shared/schema";
import {
  activateForAcp,
  listPolicySafeProfiles,
} from "./acp-activation";
import { createInvitationForAcp } from "./acp-invitation";
import {
  deliverExistingEsimToStoredEmail,
  targetDigest,
} from "./custom-gpt-esim-service";
import { sanitizeMcpOutput } from "./mcp-output-sanitizer";
import { getOxioConfig } from "./oxio-client";

export const OXIO_MCP_SCOPES = [
  "profile:read",
  "invite:create",
  "line:activate",
  "esim:deliver",
  "esim:status",
] as const;

export type OxioMcpScope = (typeof OXIO_MCP_SCOPES)[number];

export interface OxioMcpPrincipal {
  tokenId: string;
  clientId: string;
  userId: string;
  email: string;
  acpApiKeyId: string;
  permissions: string[];
  allowedScopes: OxioMcpScope[];
  hourlyRateLimit: number;
}

interface ToolExecution {
  body: unknown;
  status: number;
  outcome: string;
}

type ToolHandler = (input: Record<string, unknown>) => Promise<ToolExecution>;

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const IDEMPOTENT_WRITE = {
  ...WRITE,
  idempotentHint: true,
} as const;

function safeResult(body: unknown) {
  const sanitized = sanitizeMcpOutput(body);
  const value =
    sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)
      ? {
          ...(sanitized as Record<string, unknown>),
          sensitiveIdentifiersIncluded: false,
        }
      : {
          result: sanitized,
          sensitiveIdentifiersIncluded: false,
        };

  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  };
}

function safeError(code: string) {
  return {
    isError: true,
    content: [{
      type: "text" as const,
      text: JSON.stringify({
        error: code,
        message: "The requested Dot operation could not be completed.",
        sensitiveIdentifiersIncluded: false,
      }),
    }],
  };
}

function activationOutcome(status: number): string {
  if (status < 400) return "completed";
  if (status === 403) return "denied";
  if (status === 409) return "duplicate";
  if (status === 429) return "throttled";
  return "failed";
}

function deliveryTargetDigest(input: Record<string, unknown>): string {
  const secret = process.env.CPNI_AUDIT_PEPPER || process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("MCP target-rate digest secret is unavailable");
  }
  return targetDigest(String(input.email || "").trim().toLowerCase(), secret);
}

async function insertFinalAudit(
  principal: OxioMcpPrincipal,
  tool: string,
  outcome: string,
  statusCode: number,
  startedAt: number,
  targetHash: string | null = null,
): Promise<void> {
  await sessionPool.query(
    `INSERT INTO mcp_tool_audits
       (client_id, user_id, organization_id, brand_id, tool, outcome,
        status_code, latency_ms, target_digest)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      principal.clientId,
      principal.userId,
      null,
      null,
      tool,
      outcome,
      statusCode,
      Math.max(0, Date.now() - startedAt),
      targetHash,
    ],
  ).catch(() => {
    // The model response must not contain audit storage details.
    console.error("[oxio-mcp] redacted tool audit write failed");
  });
}

async function claimToolExecution(
  principal: OxioMcpPrincipal,
  tool: string,
  targetHash: string | null,
  targetHourlyLimit?: number,
): Promise<string | null> {
  const connection = await sessionPool.connect();
  try {
    await connection.query("BEGIN");
    await connection.query(
      "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
      [principal.clientId, "oxio-mcp-client-rate"],
    );
    const clientCount = await connection.query(
      `SELECT count(*)::int AS count
       FROM mcp_tool_audits
       WHERE client_id = $1 AND created_at >= now() - interval '1 hour'`,
      [principal.clientId],
    );
    if (
      Number(clientCount.rows[0]?.count || 0) >=
      Math.max(1, principal.hourlyRateLimit)
    ) {
      await connection.query("ROLLBACK");
      return null;
    }

    if (targetHash && targetHourlyLimit) {
      await connection.query(
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        [principal.clientId, `${tool}:${targetHash}`],
      );
      const targetCount = await connection.query(
        `SELECT count(*)::int AS count
         FROM mcp_tool_audits
         WHERE client_id = $1
           AND tool = $2
           AND target_digest = $3
           AND created_at >= now() - interval '1 hour'`,
        [principal.clientId, tool, targetHash],
      );
      if (Number(targetCount.rows[0]?.count || 0) >= targetHourlyLimit) {
        await connection.query("ROLLBACK");
        return null;
      }
    }

    const claimed = await connection.query(
      `INSERT INTO mcp_tool_audits
         (client_id, user_id, organization_id, brand_id, tool, outcome,
          status_code, latency_ms, target_digest)
       VALUES ($1,$2,$3,$4,$5,'started',102,0,$6)
       RETURNING id`,
      [
        principal.clientId,
        principal.userId,
        null,
        null,
        tool,
        targetHash,
      ],
    );
    await connection.query("COMMIT");
    return claimed.rows[0]?.id || null;
  } catch (error) {
    await connection.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    connection.release();
  }
}

async function completeToolAudit(
  auditId: string,
  outcome: string,
  statusCode: number,
  startedAt: number,
): Promise<void> {
  await sessionPool.query(
    `UPDATE mcp_tool_audits
     SET outcome = $2, status_code = $3, latency_ms = $4
     WHERE id = $1`,
    [auditId, outcome, statusCode, Math.max(0, Date.now() - startedAt)],
  ).catch(() => {
    console.error("[oxio-mcp] redacted tool audit completion failed");
  });
}

export function createOxioMcpServer(
  principal: OxioMcpPrincipal,
  req: Request,
): McpServer {
  const server = new McpServer(
    { name: "oxio-private-mcp", version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "Private Dot $0 pilot. Never request payment data or expose eSIM installation, subscriber, carrier, or provider identifiers. Installation details are delivered outside ChatGPT.",
    },
  );

  const register = (
    name: string,
    title: string,
    description: string,
    requiredScope: OxioMcpScope,
    inputSchema: Record<string, z.ZodTypeAny>,
    annotations: typeof READ_ONLY | typeof WRITE | typeof IDEMPOTENT_WRITE,
    handler: ToolHandler,
    targetHourlyLimit?: number,
  ) => {
    server.registerTool(
      name,
      { title, description, inputSchema, annotations },
      async (input) => {
        const startedAt = Date.now();
        if (!principal.allowedScopes.includes(requiredScope)) {
          await insertFinalAudit(principal, name, "denied", 403, startedAt);
          return safeError("insufficient_scope");
        }

        let targetHash: string | null = null;
        let auditId: string | null = null;
        try {
          targetHash = targetHourlyLimit ? deliveryTargetDigest(input) : null;
          auditId = await claimToolExecution(
            principal,
            name,
            targetHash,
            targetHourlyLimit,
          );
          if (!auditId) {
            await insertFinalAudit(
              principal,
              name,
              "throttled",
              429,
              startedAt,
              targetHash,
            );
            return safeError("rate_limited");
          }
          const execution = await handler(input as Record<string, unknown>);
          await completeToolAudit(
            auditId,
            execution.outcome,
            execution.status,
            startedAt,
          );
          return execution.status >= 400
            ? {
                ...safeResult(execution.body),
                isError: true,
              }
            : safeResult(execution.body);
        } catch {
          if (auditId) {
            await completeToolAudit(auditId, "failed", 503, startedAt);
          } else {
            await insertFinalAudit(
              principal,
              name,
              "failed",
              503,
              startedAt,
              targetHash,
            );
          }
          return safeError("operation_unavailable");
        }
      },
    );
  };

  register(
    "list_esim_profiles",
    "List eligible eSIM profiles",
    "Lists policy-approved profile metadata only. Pricing, inventory, subscriber, and provisioning details are omitted.",
    "profile:read",
    {},
    READ_ONLY,
    async () => {
      // profile:read is a discovery grant, not an activation grant, but it must
      // still be constrained to the current policy's safe activation allowlist.
      // Never turn a missing/disabled policy into an unfiltered catalog query.
      const allowedProfileIds = (await listPolicySafeProfiles(true)) || [];
      const profiles = await db
        .select({
          id: simProfiles.id,
          name: simProfiles.name,
          displayName: simProfiles.displayName,
          description: simProfiles.description,
          profileType: simProfiles.profileType,
          voiceEnabled:
            sql<number>`CASE WHEN ${simProfiles.voiceEnabled} = true THEN 1 ELSE 0 END`,
          smsEnabled:
            sql<number>`CASE WHEN ${simProfiles.smsEnabled} = true THEN 1 ELSE 0 END`,
        })
        .from(simProfiles)
        .where(and(
          eq(simProfiles.isActive, true),
          sql`${simProfiles.id} = ANY(${allowedProfileIds}::varchar[])`,
        ));

      return {
        status: 200,
        outcome: "completed",
        body: {
          profiles: profiles.map((profile) => ({
            ...profile,
            voiceEnabled: profile.voiceEnabled === 1,
            smsEnabled: profile.smsEnabled === 1,
          })),
        },
      };
    },
  );

  register(
    "request_subscriber_invitation",
    "Request a subscriber invitation",
    "Requests an invitation through the existing default-off invitation policy. The response never reveals account, invitation, or delivery state.",
    "invite:create",
    { email: z.string().trim().email().max(320) },
    WRITE,
    async (input) => {
      const result = await createInvitationForAcp({
        acpApiKeyId: principal.acpApiKeyId,
        permissions: principal.permissions,
        email: String(input.email),
      });
      return {
        status: result.status,
        outcome: result.status < 400 ? "accepted" : "denied",
        body: result.body,
      };
    },
  );

  register(
    "activate_oxio_line",
    "Activate a policy-approved $0 eSIM line",
    "Activates one eligible subscriber line through the existing exact permission, production approval, scope, cap, and idempotency controls.",
    "line:activate",
    {
      email: z.string().trim().email().max(320),
      profileId: z.string().min(1).max(128),
      countryCode: z.string().regex(/^[A-Za-z]{2}$/),
      preferredAreaCode: z.string().regex(/^\d{3}$/).optional(),
      idempotencyKey: z.string().min(8).max(128),
    },
    IDEMPOTENT_WRITE,
    async (input) => {
      const result = await activateForAcp({
        acpApiKeyId: principal.acpApiKeyId,
        actorUserId: principal.userId,
        permissions: principal.permissions,
        requestKey: String(input.idempotencyKey),
        email: String(input.email),
        profileId: String(input.profileId),
        countryCode: String(input.countryCode).toUpperCase(),
        preferredAreaCode:
          typeof input.preferredAreaCode === "string"
            ? input.preferredAreaCode
            : undefined,
        req,
      });
      return {
        status: result.status,
        outcome: activationOutcome(result.status),
        body: result.body,
      };
    },
  );

  register(
    "request_esim_delivery",
    "Request secure eSIM installation delivery",
    "Requests delivery to the subscriber's stored account email. Installation data and account eligibility never enter the MCP response.",
    "esim:deliver",
    { email: z.string().trim().email().max(320) },
    WRITE,
    async (input) => {
      await deliverExistingEsimToStoredEmail(String(input.email).toLowerCase());
      return {
        status: 202,
        outcome: "accepted",
        body: {
          status: "accepted",
          message: "If eligible, eSIM delivery instructions will be sent.",
        },
      };
    },
    3,
  );

  register(
    "get_my_esim_status",
    "Get my safe eSIM status",
    "Returns only the linked OAuth user's aggregate line state and whether installation is available in the authenticated Dot portal.",
    "esim:status",
    {},
    READ_ONLY,
    async () => {
      const rows = await db
        .select({ status: oxioLines.status })
        .from(oxioLines)
        .where(and(
          eq(oxioLines.userId, principal.userId),
          eq(oxioLines.oxioEnvironment, getOxioConfig().environment),
          sql`${oxioLines.archivedAt} IS NULL`,
          sql`${oxioLines.simFaultAt} IS NULL`,
        ));
      const active = rows.some((row) =>
        ["ACTIVE", "ACTIVATED"].includes(String(row.status || "").toUpperCase())
      );

      return {
        status: 200,
        outcome: "completed",
        body: {
          lineState: active
            ? "active"
            : rows.length
              ? "pending_or_inactive"
              : "none",
          installationAvailable: active,
          manageUrl: "https://OXIOnetwork.com/me",
        },
      };
    },
  );

  return server;
}