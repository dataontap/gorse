import nodemailer, { type Transporter } from "nodemailer";

export type MailerConfigSource = "smtp" | "sendgrid" | "none";

export interface MailerStatus {
  source: MailerConfigSource;
  configured: boolean;
  fromAddress: string | null;
  fromName: string | null;
  detail: string;
}

export interface SendResult {
  sent: boolean;
  source: MailerConfigSource;
  messageId?: string;
  error?: string;
}

let cachedTransporter: Transporter | null = null;
let cachedStatus: MailerStatus | null = null;

function readFromAddress(): { address: string | null; name: string | null } {
  const address =
    process.env.EMAIL_FROM ||
    process.env.MAIL_FROM ||
    process.env.SMTP_FROM ||
    null;
  const name =
    process.env.EMAIL_FROM_NAME || process.env.MAIL_FROM_NAME || "Dot";
  return { address, name };
}

export function getMailerStatus(): MailerStatus {
  if (cachedStatus) return cachedStatus;
  const { address, name } = readFromAddress();

  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    cachedStatus = {
      source: "smtp",
      configured: !!address,
      fromAddress: address,
      fromName: name,
      detail: `SMTP via ${process.env.SMTP_HOST}`,
    };
    return cachedStatus;
  }

  if (process.env.SENDGRID_API_KEY) {
    cachedStatus = {
      source: "sendgrid",
      configured: !!address,
      fromAddress: address,
      fromName: name,
      detail: "SendGrid HTTP API",
    };
    return cachedStatus;
  }

  cachedStatus = {
    source: "none",
    configured: false,
    fromAddress: address,
    fromName: name,
    detail:
      "No email provider configured (set SMTP_HOST/SMTP_USER/SMTP_PASS or SENDGRID_API_KEY, plus EMAIL_FROM)",
  };
  return cachedStatus;
}

export function resetMailerCache() {
  cachedTransporter = null;
  cachedStatus = null;
}

function getSmtpTransporter(): Transporter {
  if (cachedTransporter) return cachedTransporter;
  const port = Number(process.env.SMTP_PORT || 587);
  cachedTransporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
  return cachedTransporter;
}

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}

export async function sendEmail(input: SendEmailInput): Promise<SendResult> {
  const status = getMailerStatus();
  const { address, name } = { address: status.fromAddress, name: status.fromName };

  if (status.source === "none" || !address) {
    console.log(
      `[mailer:dry-run] would send "${input.subject}" to ${input.to} (no provider configured)`,
    );
    return {
      sent: false,
      source: status.source,
      error: status.detail,
    };
  }

  const fromHeader = name ? `${name} <${address}>` : address;

  if (status.source === "smtp") {
    try {
      const transporter = getSmtpTransporter();
      const info = await transporter.sendMail({
        from: fromHeader,
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text,
        replyTo: input.replyTo,
      });
      return { sent: true, source: "smtp", messageId: info.messageId };
    } catch (e: any) {
      console.error("[mailer:smtp] send failed:", e?.message);
      return { sent: false, source: "smtp", error: e?.message || "smtp_failed" };
    }
  }

  // SendGrid HTTP API (no extra dep needed)
  try {
    const resp = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: input.to }] }],
        from: { email: address, name: name || undefined },
        reply_to: input.replyTo ? { email: input.replyTo } : undefined,
        subject: input.subject,
        content: [
          { type: "text/plain", value: input.text },
          { type: "text/html", value: input.html },
        ],
      }),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => "");
      console.error("[mailer:sendgrid] non-2xx:", resp.status, body.slice(0, 300));
      return {
        sent: false,
        source: "sendgrid",
        error: `sendgrid_${resp.status}`,
      };
    }
    const messageId = resp.headers.get("x-message-id") || undefined;
    return { sent: true, source: "sendgrid", messageId };
  } catch (e: any) {
    console.error("[mailer:sendgrid] send failed:", e?.message);
    return { sent: false, source: "sendgrid", error: e?.message || "sendgrid_failed" };
  }
}

/** Sensitive mail path: unlike sendEmail, never dry-run logs recipient/subject/body. */
export async function sendSensitiveEmail(input: SendEmailInput): Promise<SendResult> {
  const status = getMailerStatus();
  if (!status.configured || status.source === "none") {
    return { sent: false, source: status.source, error: "mail_provider_unavailable" };
  }
  return sendEmail(input);
}

// ---------- Invite-specific composition ----------

export interface InviteEmailContext {
  to: string;
  inviterName: string;
  role: string;
  message?: string | null;
  acceptUrl: string;
  expiresAt: Date | string;
  productName?: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildInviteEmail(ctx: InviteEmailContext): {
  subject: string;
  html: string;
  text: string;
} {
  const product = ctx.productName || "Dot";
  const expires = new Date(ctx.expiresAt);
  const expiresStr = isNaN(expires.getTime())
    ? "soon"
    : expires.toLocaleString("en-US", {
        dateStyle: "long",
        timeStyle: "short",
      });
  const safeMessage = ctx.message ? escapeHtml(ctx.message) : "";
  const subject = `${ctx.inviterName} invited you to ${product}`;

  const text = [
    `Hello,`,
    ``,
    `${ctx.inviterName} has invited you to join ${product} as a ${ctx.role}.`,
    ctx.message ? `\nPersonal message:\n"${ctx.message}"\n` : ``,
    `Accept your invite:`,
    ctx.acceptUrl,
    ``,
    `This invite expires on ${expiresStr}.`,
    ``,
    `Sign in with the Google account that matches ${ctx.to}.`,
    ``,
    `If you weren't expecting this, you can safely ignore this email.`,
    ``,
    `— ${product}`,
  ].join("\n");

  const html = `<!doctype html>
<html><body style="margin:0;background:#f6f7fb;font-family:Figtree,system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0b1220;">
  <div style="max-width:560px;margin:0 auto;padding:32px 16px;">
    <div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;padding:32px;">
      <div style="font-size:14px;color:#6b7280;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px;">${escapeHtml(product)}</div>
      <h1 style="font-size:22px;line-height:1.3;margin:0 0 16px;color:#0b1220;">You're invited</h1>
      <p style="font-size:15px;line-height:1.55;margin:0 0 16px;">
        <strong>${escapeHtml(ctx.inviterName)}</strong> has invited you to join
        <strong>${escapeHtml(product)}</strong> as
        <strong>${escapeHtml(ctx.role)}</strong>.
      </p>
      ${safeMessage ? `<blockquote style="margin:16px 0;padding:12px 16px;background:#f9fafb;border-left:3px solid #6366f1;border-radius:4px;font-size:14px;color:#374151;">${safeMessage}</blockquote>` : ``}
      <p style="margin:24px 0;">
        <a href="${escapeHtml(ctx.acceptUrl)}" style="display:inline-block;background:#6366f1;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;font-size:15px;">Accept invite</a>
      </p>
      <p style="font-size:13px;color:#6b7280;margin:0 0 8px;">
        This invite expires on <strong>${escapeHtml(expiresStr)}</strong>.
      </p>
      <p style="font-size:13px;color:#6b7280;margin:0 0 8px;">
        Sign in with the Google account that matches
        <strong>${escapeHtml(ctx.to)}</strong>.
      </p>
      <p style="font-size:12px;color:#9ca3af;margin:24px 0 0;word-break:break-all;">
        Or paste this link in your browser:<br/>${escapeHtml(ctx.acceptUrl)}
      </p>
    </div>
    <p style="font-size:12px;color:#9ca3af;text-align:center;margin:16px 0 0;">
      If you weren't expecting this, you can safely ignore this email.
    </p>
  </div>
</body></html>`;

  return { subject, html, text };
}

function appBaseUrl(): string {
  const base =
    process.env.APP_URL ||
    process.env.PUBLIC_APP_URL ||
    (process.env.REPLIT_DOMAINS
      ? `https://${process.env.REPLIT_DOMAINS.split(",")[0]}`
      : "http://localhost:5000");
  return base.replace(/\/+$/, "");
}

export function buildInviteAcceptUrl(token: string): string {
  return `${appBaseUrl()}/login?invite=${encodeURIComponent(token)}`;
}

export async function sendInviteEmail(
  ctx: InviteEmailContext,
): Promise<SendResult> {
  const { subject, html, text } = buildInviteEmail(ctx);
  // Invitations carry a bearer token. Never use the ordinary dry-run path,
  // which logs recipient and subject when mail is not configured.
  return sendSensitiveEmail({ to: ctx.to, subject, html, text });
}

// ---------- Broadband install milestone composition (Task #232) ----------
//
// Sent at each install state transition (scheduled, shipped, installed,
// active) so the subscriber doesn't have to refresh /me/broadband/:id to
// know what's happening with their order. Each email links back to the
// subscription page and (once a device exists) to the WiFi configuration
// page where SSID/password can be retrieved.

export type BroadbandInstallStage =
  | "scheduled"
  | "shipped"
  | "installed"
  | "active";

export interface BroadbandInstallEmailContext {
  to: string;
  recipientName?: string | null;
  stage: BroadbandInstallStage;
  planName?: string | null;
  subscriptionId: number;
  deviceId?: string | null;
  scheduledAt?: Date | string | null;
  productName?: string;
}

const STAGE_COPY: Record<
  BroadbandInstallStage,
  { subject: (plan: string) => string; headline: string; body: string }
> = {
  scheduled: {
    subject: (plan) => `Your ${plan} install is scheduled`,
    headline: "Your install is scheduled",
    body: "We've locked in your install appointment. We'll send another update as soon as your home gateway ships.",
  },
  shipped: {
    subject: (plan) => `Your ${plan} home gateway has shipped`,
    headline: "Your home gateway is on its way",
    body: "Your modem/router is in transit. Once it arrives, plug it in and confirm delivery from your subscription page so we can complete the install.",
  },
  installed: {
    subject: (plan) => `Your ${plan} install is complete`,
    headline: "Install complete — almost there",
    body: "The technician has marked your install as complete. Activate service from your subscription page to bring your home gateway online.",
  },
  active: {
    subject: (plan) => `Your ${plan} home internet is now active`,
    headline: "You're online!",
    body: "Welcome to home internet. Your gateway is online and ready. Use the link below to view (or change) your WiFi network name and password.",
  },
};

export function buildBroadbandInstallEmail(
  ctx: BroadbandInstallEmailContext,
): { subject: string; html: string; text: string } {
  const product = ctx.productName || "Dot";
  const plan = ctx.planName || "Home Internet";
  const copy = STAGE_COPY[ctx.stage];
  const base = appBaseUrl();
  const subUrl = `${base}/me/broadband/${ctx.subscriptionId}`;
  const wifiUrl = ctx.deviceId
    ? `${base}/me/broadband/device/${ctx.deviceId}`
    : null;

  const scheduledStr =
    ctx.scheduledAt && !isNaN(new Date(ctx.scheduledAt).getTime())
      ? new Date(ctx.scheduledAt).toLocaleString("en-US", {
          dateStyle: "long",
          timeStyle: "short",
        })
      : null;

  const subject = copy.subject(plan);
  const greeting = ctx.recipientName ? `Hi ${ctx.recipientName},` : "Hello,";

  const text = [
    greeting,
    ``,
    copy.body,
    ``,
    ctx.stage === "scheduled" && scheduledStr
      ? `Scheduled for: ${scheduledStr}`
      : "",
    `Plan: ${plan}`,
    ``,
    `View your subscription:`,
    subUrl,
    wifiUrl ? `\nManage WiFi (SSID & password):\n${wifiUrl}` : "",
    ``,
    `— ${product}`,
  ]
    .filter((l) => l !== "")
    .join("\n");

  const html = `<!doctype html>
<html><body style="margin:0;background:#f6f7fb;font-family:Figtree,system-ui,-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0b1220;">
  <div style="max-width:560px;margin:0 auto;padding:32px 16px;">
    <div style="background:#ffffff;border:1px solid #e5e7eb;border-radius:8px;padding:32px;">
      <div style="font-size:14px;color:#6b7280;text-transform:uppercase;letter-spacing:0.06em;margin-bottom:8px;">${escapeHtml(product)} · Home Internet</div>
      <h1 style="font-size:22px;line-height:1.3;margin:0 0 16px;color:#0b1220;">${escapeHtml(copy.headline)}</h1>
      <p style="font-size:15px;line-height:1.55;margin:0 0 16px;">${escapeHtml(greeting)}</p>
      <p style="font-size:15px;line-height:1.55;margin:0 0 16px;">${escapeHtml(copy.body)}</p>
      <div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:12px 16px;font-size:14px;color:#374151;margin:16px 0;">
        <div><strong>Plan:</strong> ${escapeHtml(plan)}</div>
        ${ctx.stage === "scheduled" && scheduledStr ? `<div><strong>Scheduled:</strong> ${escapeHtml(scheduledStr)}</div>` : ""}
      </div>
      <p style="margin:24px 0;">
        <a href="${escapeHtml(subUrl)}" style="display:inline-block;background:#6366f1;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;font-size:15px;">View your subscription</a>
      </p>
      ${
        wifiUrl
          ? `<p style="margin:16px 0;"><a href="${escapeHtml(wifiUrl)}" style="display:inline-block;color:#6366f1;text-decoration:underline;font-size:14px;font-weight:500;">Manage WiFi (SSID &amp; password) →</a></p>`
          : ""
      }
      <p style="font-size:12px;color:#9ca3af;margin:24px 0 0;word-break:break-all;">
        Or paste this link in your browser:<br/>${escapeHtml(subUrl)}
      </p>
    </div>
    <p style="font-size:12px;color:#9ca3af;text-align:center;margin:16px 0 0;">
      You're receiving this because you have an active home internet order with ${escapeHtml(product)}.
    </p>
  </div>
</body></html>`;

  return { subject, html, text };
}

export async function sendBroadbandInstallEmail(
  ctx: BroadbandInstallEmailContext,
): Promise<SendResult> {
  const { subject, html, text } = buildBroadbandInstallEmail(ctx);
  return sendEmail({ to: ctx.to, subject, html, text });
}
