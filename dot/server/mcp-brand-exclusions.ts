// Task #246 — Brand-side MCP integration for Exclusion Zones.
//
// Brands push their network-exclusion catalogue into WNOC via this server.
// Auth resolves through `brand_exclusion_mcp_configs` (one row per brand,
// `is_enabled = true`). The brand presents the API key it stored with us;
// we look it up, decrypt, and verify either an HMAC signature header or a
// straight bearer match. All upserts are scoped to the brand resolved from
// the credential — there is no cross-brand write surface.
//
// This module mirrors the shape of `server/mcp-intelligence-server.ts`
// (Streamable HTTP transport + REST push fallback) so the brand SDKs
// already targeting WNOC don't need a new client.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express, { type Express, type Request, type Response } from "express";
import { z } from "zod";
import crypto from "crypto";
import {
  findBrandByMcpApiKey,
  mcpUpsertExclusion,
  mcpDeleteExclusion,
  countMcpManagedExclusions,
  recordMcpSyncResult,
  decryptedMcpCredentials,
  listRanExclusions,
} from "./coverage-exclusions";
import {
  mcpExclusionUpsertSchema,
  type BrandExclusionMcpConfig,
  type McpExclusionUpsert,
} from "@shared/schema";

interface AuthContext {
  config: BrandExclusionMcpConfig;
  apiSecret: string | null;
}

// Constant-time string compare (Buffer.compare is timing-safe at the byte
// level — for fixed-length inputs we equate "no leak" with "always touch
// every byte").
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

// Express request augmented with the raw body bytes captured by the path-scoped
// express.json verify hook below. Used for HMAC signature verification.
type RawBodyRequest = Request & { rawBody?: Buffer };

async function resolveAuth(req: RawBodyRequest): Promise<AuthContext | null> {
  const apiKey =
    (req.headers["x-mcp-api-key"] as string | undefined) ||
    (req.headers["x-api-key"] as string | undefined) ||
    (req.headers["authorization"] as string | undefined)?.replace(/^Bearer\s+/i, "");
  if (!apiKey) return null;
  const config = await findBrandByMcpApiKey(apiKey);
  if (!config || !config.isEnabled) return null;
  const { apiSecret } = decryptedMcpCredentials(config);

  // If the brand configured an API secret, every body-bearing call must
  // include `x-mcp-signature: <hmac-sha256(secret, raw-body)>` (hex). We
  // sign the **raw bytes** captured by the express.raw verifier below, not
  // a re-stringified version of req.body — the brand's signer ran over
  // bytes-on-the-wire, and JSON.stringify can re-order keys / change
  // whitespace and break verification.
  if (apiSecret) {
    const sig = req.headers["x-mcp-signature"] as string | undefined;
    if (req.method !== "GET") {
      if (!sig) return null;
      const rawBuf = req.rawBody;
      if (!rawBuf || rawBuf.length === 0) return null;
      const expected = crypto.createHmac("sha256", apiSecret).update(rawBuf).digest("hex");
      if (!safeEqual(sig, expected)) return null;
    }
  }
  return { config, apiSecret };
}

interface UpsertResult {
  externalRef: string;
  status: "created" | "updated" | "error" | "dry_run";
  id?: string;
  message?: string;
}

async function processUpserts(
  ctx: AuthContext,
  rows: McpExclusionUpsert[],
): Promise<UpsertResult[]> {
  const out: UpsertResult[] = [];
  for (const row of rows) {
    try {
      if (ctx.config.dryRun) {
        out.push({ externalRef: row.externalRef, status: "dry_run" });
        continue;
      }
      const r = await mcpUpsertExclusion(
        ctx.config.brandId,
        row,
        ctx.config.defaultMcc,
        ctx.config.defaultMnc,
      );
      out.push({
        externalRef: row.externalRef,
        status: r.created ? "created" : "updated",
        id: r.id,
      });
    } catch (err: any) {
      out.push({
        externalRef: row.externalRef,
        status: "error",
        message: err.message,
      });
    }
  }
  return out;
}

function createMcpServer(ctx: AuthContext): McpServer {
  const server = new McpServer(
    {
      name: "wnoc-brand-exclusions",
      version: "1.0.0",
    },
    {
      capabilities: { tools: {}, resources: {} },
    },
  );

  server.registerTool(
    "upsert_exclusion_zone",
    {
      title: "Upsert a single exclusion zone",
      description:
        "Create or update one RAN exclusion (LAC or Cell ID) for the authenticated brand.",
      inputSchema: mcpExclusionUpsertSchema.shape,
    },
    async (input) => {
      const results = await processUpserts(ctx, [input as McpExclusionUpsert]);
      return {
        content: [
          { type: "text", text: JSON.stringify(results[0], null, 2) },
        ],
      };
    },
  );

  server.registerTool(
    "bulk_upsert_exclusion_zones",
    {
      title: "Bulk upsert exclusion zones",
      description: "Upsert many RAN exclusions in a single call.",
      inputSchema: {
        zones: z.array(mcpExclusionUpsertSchema),
      },
    },
    async ({ zones }) => {
      const results = await processUpserts(ctx, zones as McpExclusionUpsert[]);
      const total = await countMcpManagedExclusions(ctx.config.brandId);
      await recordMcpSyncResult(ctx.config.id, {
        recordsUnderMcpControl: total,
        lastError: null,
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              { results, recordsUnderMcpControl: total },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    "delete_exclusion_zone",
    {
      title: "Delete an exclusion zone",
      description: "Remove a RAN exclusion previously pushed via MCP.",
      inputSchema: { externalRef: z.string().min(1) },
    },
    async ({ externalRef }) => {
      const ok = ctx.config.dryRun
        ? true
        : await mcpDeleteExclusion(ctx.config.brandId, externalRef);
      return {
        content: [{ type: "text", text: JSON.stringify({ deleted: ok }) }],
      };
    },
  );

  server.registerTool(
    "list_exclusion_zones",
    {
      title: "List exclusion zones for the authenticated brand",
      description: "Returns the current set of RAN exclusions for this brand.",
      inputSchema: {},
    },
    async () => {
      const rows = await listRanExclusions({ brandId: ctx.config.brandId });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                brandId: ctx.config.brandId,
                count: rows.length,
                rows,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  return server;
}

interface ActiveSession {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  ctx: AuthContext;
  lastActivity: number;
}
const activeSessions = new Map<string, ActiveSession>();
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [sid, s] of activeSessions.entries()) {
    if (s.lastActivity < cutoff) activeSessions.delete(sid);
  }
}, 5 * 60 * 1000);

export function setupMcpBrandExclusionsServer(app: Express): void {
  // Capture raw bytes for HMAC verification on the brand-MCP routes only.
  // The global express.json() at server/index.ts already parsed req.body,
  // but it doesn't preserve the bytes the signer ran over — so we attach
  // a path-scoped middleware that re-reads the raw buffer via a `verify`
  // hook and parses JSON ourselves.
  const rawCapture = express.json({
    limit: "10mb",
    verify: (req, _res, buf) => {
      (req as RawBodyRequest).rawBody = Buffer.from(buf);
    },
  });
  app.use("/mcp/brand-exclusions", rawCapture);
  app.post("/mcp/brand-exclusions", async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAuth(req);
      if (!ctx) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }

      const sessionId = req.headers["mcp-session-id"] as string | undefined;
      if (sessionId) {
        const existing = activeSessions.get(sessionId);
        if (existing) {
          existing.lastActivity = Date.now();
          await existing.transport.handleRequest(req, res, req.body);
          return;
        }
        res.status(404).json({ error: "Session not found" });
        return;
      }

      const server = createMcpServer(ctx);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () =>
          `wnoc-brand-mcp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        onsessioninitialized: (sid) => {
          activeSessions.set(sid, {
            transport,
            server,
            ctx,
            lastActivity: Date.now(),
          });
          console.log(`[MCP Brand Exclusions] Session initialized: ${sid}`);
        },
      });
      transport.onclose = () => {
        const sid = Array.from(activeSessions.entries()).find(
          ([_, s]) => s.transport === transport,
        )?.[0];
        if (sid) activeSessions.delete(sid);
      };
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err: any) {
      console.error("[MCP Brand Exclusions] Error:", err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: "MCP server error", message: err.message });
      }
    }
  });

  // REST shorthand for brands that don't want to embed an MCP client.
  app.post("/mcp/brand-exclusions/push", async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAuth(req);
      if (!ctx) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      const body = req.body || {};
      const zonesRaw = Array.isArray(body.zones)
        ? body.zones
        : body.externalRef
        ? [body]
        : [];
      const parsed = z.array(mcpExclusionUpsertSchema).safeParse(zonesRaw);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid payload",
          details: parsed.error.errors,
        });
        return;
      }
      const results = await processUpserts(ctx, parsed.data);
      const total = await countMcpManagedExclusions(ctx.config.brandId);
      await recordMcpSyncResult(ctx.config.id, {
        recordsUnderMcpControl: total,
        lastError: results.some((r) => r.status === "error")
          ? "partial errors during push"
          : null,
      });
      res.json({
        success: true,
        results,
        recordsUnderMcpControl: total,
        dryRun: ctx.config.dryRun,
      });
    } catch (err: any) {
      console.error("[MCP Brand Exclusions] push error:", err.message);
      res.status(500).json({ error: "Push failed", message: err.message });
    }
  });

  app.get("/mcp/brand-exclusions/health", (_req, res) => {
    res.json({
      status: "healthy",
      transport: "streamable-http",
      protocol: "MCP 1.0",
      server: "WNOC Brand Exclusions",
      activeSessions: activeSessions.size,
      tools: [
        "upsert_exclusion_zone",
        "bulk_upsert_exclusion_zones",
        "delete_exclusion_zone",
        "list_exclusion_zones",
      ],
      restPushEndpoint: "/mcp/brand-exclusions/push",
      timestamp: new Date().toISOString(),
    });
  });

  console.log(
    "[MCP Brand Exclusions] Streamable HTTP server initialized at /mcp/brand-exclusions",
  );
}

// ---------------------------------------------------------------------------
// Pull-mode worker — polls each enabled brand endpoint for a snapshot,
// upserts diffs, and removes external_refs that disappeared. Invoked by
// server/scheduler.ts.
// ---------------------------------------------------------------------------
export async function runBrandMcpPullCycle(): Promise<void> {
  const { listEnabledMcpConfigsForPull } = await import("./coverage-exclusions");
  const configs = await listEnabledMcpConfigsForPull();
  for (const cfg of configs) {
    const last = cfg.lastSyncAt ? cfg.lastSyncAt.getTime() : 0;
    const interval = (cfg.syncIntervalSeconds ?? 0) * 1000;
    if (interval <= 0) continue;
    if (Date.now() - last < interval) continue;
    await pullOneBrand(cfg).catch((err) => {
      console.error(`[MCP Brand Exclusions] pull failed for brand ${cfg.brandId}:`, err.message);
      void recordMcpSyncResult(cfg.id, {
        lastError: err.message,
        recordsUnderMcpControl: cfg.recordsUnderMcpControl,
      });
    });
  }
}

async function pullOneBrand(cfg: BrandExclusionMcpConfig): Promise<void> {
  const { apiKey } = decryptedMcpCredentials(cfg);
  const headers: Record<string, string> = {
    "Accept": "application/json",
  };
  if (apiKey) headers["X-API-Key"] = apiKey;
  const resp = await fetch(cfg.endpointUrl!, { headers });
  if (!resp.ok) {
    throw new Error(`brand endpoint returned ${resp.status}`);
  }
  const data: unknown = await resp.json();
  const rawRows: unknown[] = Array.isArray(data)
    ? data
    : (data && typeof data === "object" && Array.isArray((data as { zones?: unknown }).zones)
        ? (data as { zones: unknown[] }).zones
        : []);
  const parseResults = rawRows.map((r) => mcpExclusionUpsertSchema.safeParse(r));
  const parsed = parseResults
    .filter((p): p is typeof p & { success: true } => p.success)
    .map((p) => p.data);
  const parseFailures = parseResults.length - parsed.length;

  const presentRefs = parsed.map((p) => p.externalRef);
  let upserted = 0;
  let deleted = 0;
  for (const row of parsed) {
    if (cfg.dryRun) continue;
    await mcpUpsertExclusion(cfg.brandId, row, cfg.defaultMcc, cfg.defaultMnc);
    upserted++;
  }
  // Reconcile: any MCP-managed external_ref absent from the snapshot is
  // dropped so a brand removing a row from their feed reliably propagates.
  //
  // GUARD against accidental mass deletion: only reconcile when EVERY row
  // in the upstream payload parsed successfully. If even a single row was
  // malformed we treat the snapshot as untrustworthy, skip the delete pass,
  // and surface the parse failures via `lastError`. Empty payloads also
  // skip reconciliation — a brand removing the last exclusion must call the
  // DELETE tool explicitly rather than have us infer it from `[]`.
  // Always skipped in dry-run.
  const snapshotIsTrustworthy = !cfg.dryRun && parseFailures === 0 && parsed.length > 0;
  if (snapshotIsTrustworthy) {
    const { reconcileExclusionsByExternalRefs } = await import("./coverage-exclusions");
    deleted = await reconcileExclusionsByExternalRefs(cfg.brandId, presentRefs);
  }
  console.log(
    `[MCP Brand Exclusions] pull brand=${cfg.brandId} parsed=${parsed.length} parseFailures=${parseFailures} upserted=${upserted} deleted=${deleted} reconciled=${snapshotIsTrustworthy} dryRun=${cfg.dryRun}`,
  );

  const total = await countMcpManagedExclusions(cfg.brandId);
  await recordMcpSyncResult(cfg.id, {
    recordsUnderMcpControl: total,
    lastError: parseFailures > 0
      ? `pull skipped delete-pass: ${parseFailures} row(s) failed schema validation`
      : null,
  });
}
