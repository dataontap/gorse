import { esimSetupHtml, esimSetupText } from "@shared/esim-setup";
import crypto from "crypto";
import { db } from "@shared/db";
import { oxioLines, users } from "@shared/schema";
import { and, eq, sql } from "drizzle-orm";
import { extractLineDetails, generateLpaQrDataUrl, getLine, getOxioConfig } from "./oxio-client";
import { getMailerStatus, sendSensitiveEmail } from "./mailer";
import type { OxioLineResponse } from "./oxio-client";
import type { SendResult, MailerStatus } from "./mailer";

export type GptEsimOutcome = "delivery_requested" | "ineligible" | "delivery_failed";

export interface GptEsimDeliveryResult {
  outcome: GptEsimOutcome;
}

export interface CustomGptEsimAuditEntry {
  id: string;
  outcome: GptEsimOutcome;
  throttled: boolean;
  durationMs: number;
  createdAt: string;
}

export type CustomGptEsimAuditWindow = "today" | "7d" | "30d" | "all";

export async function listCustomGptEsimAudit(options: {
  window: CustomGptEsimAuditWindow;
  outcome?: GptEsimOutcome;
  limit?: number;
}): Promise<CustomGptEsimAuditEntry[]> {
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 200);
  const windowClause = options.window === "today"
    ? sql`AND created_at >= CURRENT_DATE`
    : options.window === "7d"
      ? sql`AND created_at >= NOW() - INTERVAL '7 days'`
      : options.window === "30d"
        ? sql`AND created_at >= NOW() - INTERVAL '30 days'`
        : sql``;
  const outcomeClause = options.outcome
    ? sql`AND outcome = ${options.outcome}`
    : sql``;
  const result = await db.execute(sql`
    SELECT
      id::text AS id,
      outcome,
      throttled::int AS throttled,
      duration_ms::int AS duration_ms,
      created_at::text AS created_at
    FROM custom_gpt_esim_resend_audit
    WHERE service_principal = 'custom-gpt-esim-resend'
      ${windowClause}
      ${outcomeClause}
    ORDER BY created_at DESC, id DESC
    LIMIT ${limit}
  `);
  const rows = ((result as unknown as { rows?: unknown[] }).rows
    ?? (result as unknown as unknown[])) as Array<{
      id: string;
      outcome: GptEsimOutcome;
      throttled: number | string;
      duration_ms: number | string;
      created_at: string;
    }>;
  return rows.map((row) => ({
    id: String(row.id),
    outcome: row.outcome,
    throttled: Number(row.throttled) === 1,
    durationMs: Number(row.duration_ms),
    createdAt: row.created_at,
  }));
}

function installationEmail(activation: string, qrDataUrl: string | null) {
  const safe = activation.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const qr = qrDataUrl
    ? `<p><img alt="eSIM installation QR code" src="${qrDataUrl}" style="max-width:280px;height:auto"></p>`
    : "";
  return {
    subject: "Your Dot eSIM installation details",
    text: `Your active eSIM installation details were requested.\n\nActivation information:\n${activation}\n\n${esimSetupText()}\n\nIf you did not request this email, contact Dot support.`,
    html: `<h1>Your Dot eSIM installation details</h1><p>Your active eSIM installation details were requested.</p>${qr}<p><strong>Activation information:</strong><br>${safe}</p>${esimSetupHtml()}<p>If you did not request this email, contact Dot support.</p>`,
  };
}

export async function recordCustomGptEsimAudit(
  outcome: GptEsimOutcome,
  durationMs: number,
  throttled = false,
): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO custom_gpt_esim_resend_audit (service_principal, outcome, duration_ms, throttled)
      VALUES ('custom-gpt-esim-resend', ${outcome}, ${durationMs}, ${throttled})
    `);
  } catch {
    // Audit failure must not leak request data. The endpoint still fails closed
    // where delivery safety is concerned.
    console.error("[custom-gpt-esim] credential-free audit write failed");
  }
}

export interface GptEsimDeliveryDependencies {
  getLineFn?: (lineId: string) => Promise<OxioLineResponse>;
  getEnvironmentFn?: () => string;
  getMailerStatusFn?: () => MailerStatus;
  generateQrFn?: (activation: string) => Promise<string | null>;
  sendMailFn?: typeof sendSensitiveEmail;
}

export async function deliverExistingEsimToStoredEmail(
  normalizedEmail: string,
  dependencies: GptEsimDeliveryDependencies = {},
): Promise<GptEsimDeliveryResult> {
  const started = Date.now();
  let outcome: GptEsimOutcome = "ineligible";
  try {
    const getLineFn = dependencies.getLineFn ?? getLine;
    const environment = dependencies.getEnvironmentFn?.() ?? getOxioConfig().environment;
    const mailerStatus = dependencies.getMailerStatusFn?.() ?? getMailerStatus();
    const generateQrFn = dependencies.generateQrFn ?? generateLpaQrDataUrl;
    const sendMailFn = dependencies.sendMailFn ?? sendSensitiveEmail;
    const matches = await db
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(sql`lower(${users.email}) = ${normalizedEmail}`)
      .limit(2);
    if (matches.length !== 1) return { outcome };

    const user = matches[0];
    const lines = await db
      .select({
        lineId: oxioLines.lineId,
        activationUrl: oxioLines.activationUrl,
        activationCode: oxioLines.activationCode,
      })
      .from(oxioLines)
      .where(and(
        eq(oxioLines.userId, user.id),
        eq(oxioLines.oxioEnvironment, environment),
        sql`${oxioLines.archivedAt} IS NULL`,
        sql`${oxioLines.simFaultAt} IS NULL`,
        sql`upper(coalesce(${oxioLines.status}, '')) IN ('ACTIVE', 'ACTIVATED')`,
      ))
      .limit(2);
    if (lines.length !== 1) return { outcome };

    // Refresh from Dot so an old persisted credential is never treated as
    // current. No part of this sensitive response crosses the service boundary.
    const remote = await getLineFn(lines[0].lineId);
    const details = extractLineDetails(remote);
    if (!["ACTIVE", "ACTIVATED"].includes((remote.status || "").toUpperCase())) return { outcome };
    const activation = details.activationUrl || details.activationCode;
    // Re-check containment after the network call: a concurrent swap/archive
    // must win and block delivery.
    const [stillSafe] = await db
      .select({ lineId: oxioLines.lineId })
      .from(oxioLines)
      .where(and(
        eq(oxioLines.lineId, lines[0].lineId),
        eq(oxioLines.userId, user.id),
        eq(oxioLines.oxioEnvironment, environment),
        sql`${oxioLines.archivedAt} IS NULL`,
        sql`${oxioLines.simFaultAt} IS NULL`,
        sql`upper(coalesce(${oxioLines.status}, '')) IN ('ACTIVE', 'ACTIVATED')`,
      ))
      .limit(1);
    if (!stillSafe) return { outcome };
    if (!activation || !mailerStatus.configured) {
      outcome = mailerStatus.configured ? "ineligible" : "delivery_failed";
      return { outcome };
    }
    const message = installationEmail(activation, await generateQrFn(activation));
    const sent: SendResult = await sendMailFn({ to: user.email, ...message });
    outcome = sent.sent ? "delivery_requested" : "delivery_failed";
    return { outcome };
  } catch {
    outcome = "delivery_failed";
    return { outcome };
  } finally {
    await recordCustomGptEsimAudit(outcome, Date.now() - started);
  }
}

export function targetDigest(email: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(email).digest("hex");
}