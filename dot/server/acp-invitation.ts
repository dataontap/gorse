import crypto from "crypto";
import { desc, eq, sql } from "drizzle-orm";
import { db, sessionPool } from "@shared/db";
import {
  acpApiKeys,
  acpInvitationPolicies,
  acpInvitationRequests,
} from "@shared/schema";
import { getOxioConfig, resolveOxioBrandId } from "./oxio-client";
import { buildInviteAcceptUrl, sendInviteEmail, sendSensitiveEmail } from "./mailer";

export const ACP_INVITATION_PERMISSION = "invite:create";
export const ACP_INVITATION_ACK = {
  success: true,
  status: "accepted",
  message: "If this address is eligible, invitation instructions will be sent.",
} as const;

export function hasExactInvitationPermission(permissions: string[]): boolean {
  return permissions.includes(ACP_INVITATION_PERMISSION);
}

export function normalizeInvitationEmail(value: string): string {
  return value.trim().normalize("NFKC").toLocaleLowerCase("en-US");
}

export function digestInvitationTarget(email: string): string {
  // A keyed digest prevents the audit/cap table becoming an email dictionary.
  const key = process.env.SESSION_SECRET;
  if (!key) throw new Error("SESSION_SECRET is required");
  return crypto.createHmac("sha256", key).update(email, "utf8").digest("hex");
}

export async function getCurrentInvitationPolicy() {
  const { environment } = getOxioConfig();
  const [policy] = await db.select({
    environment: acpInvitationPolicies.environment,
    enabled: sql<number>`CASE WHEN ${acpInvitationPolicies.enabled} = true THEN 1 ELSE 0 END`,
    organizationId: acpInvitationPolicies.organizationId,
    brandId: acpInvitationPolicies.brandId,
    expiresInHours: acpInvitationPolicies.expiresInHours,
    perKeyHourlyCap: acpInvitationPolicies.perKeyHourlyCap,
    perKeyDailyCap: acpInvitationPolicies.perKeyDailyCap,
  }).from(acpInvitationPolicies)
    .where(eq(acpInvitationPolicies.environment, environment));
  return { environment, policy };
}

type Delivery =
  | { kind: "invite"; inviteId: string; email: string; token: string; expiresAt: Date; inviterName: string }
  | { kind: "existing"; email: string }
  | null;

async function deliver(requestId: string, delivery: Delivery, startedAt: number) {
  if (!delivery) return;
  const result = delivery.kind === "invite"
    ? await sendInviteEmail({
        to: delivery.email,
        inviterName: delivery.inviterName,
        role: "user",
        acceptUrl: buildInviteAcceptUrl(delivery.token),
        expiresAt: delivery.expiresAt,
      })
    : await sendSensitiveEmail({
        to: delivery.email,
        subject: "Invitation request received",
        text: "An invitation request was received for this address. Sign in at https://OXIOnetwork.com/me to manage your connectivity and retrieve your eSIM profile. If you did not expect this, you can ignore this email.",
        html: '<p>An invitation request was received for this address.</p><p><a href="https://OXIOnetwork.com/me">Sign in to manage your connectivity and retrieve your eSIM profile</a>.</p><p>If you did not expect this, you can ignore this email.</p>',
      });
  const deliveryState = result.sent
    ? "sent"
    : result.source === "none"
      ? "skipped"
      : "failed";
  await sessionPool.query(
    `UPDATE acp_invitation_requests
        SET delivery_state=$1, latency_ms=$2, completed_at=now()
      WHERE id=$3`,
    [deliveryState, Date.now() - startedAt, requestId],
  ).catch(() => undefined);
  if (delivery.kind === "invite") {
    await sessionPool.query(
      `UPDATE invites SET email_delivery_status=$1, email_last_sent_at=$2,
         email_last_error=$3, email_provider=$4 WHERE id=$5`,
      [
        result.sent ? "sent" : result.source === "none" ? "skipped" : "failed",
        result.sent ? new Date() : null,
        result.error || null,
        result.source,
        delivery.inviteId,
      ],
    ).catch(() => undefined);
  }
}

/**
 * All valid, authorized calls return the same acknowledgement. Policy,
 * account, duplicate, cap and delivery state is deliberately internal.
 */
export async function createInvitationForAcp(input: {
  acpApiKeyId: string;
  permissions: string[];
  email: string;
}): Promise<{ status: number; body: typeof ACP_INVITATION_ACK }> {
  const startedAt = Date.now();
  const email = normalizeInvitationEmail(input.email);
  if (!hasExactInvitationPermission(input.permissions)) {
    return { status: 403, body: ACP_INVITATION_ACK };
  }
  const digest = digestInvitationTarget(email);
  const client = await sessionPool.connect();
  let delivery: Delivery = null;
  let requestId: string | undefined;
  try {
    await client.query("BEGIN");
    // Serialize both per-key cap claims and cross-key creation for this target.
    await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [790, input.acpApiKeyId]);
    await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [791, digest]);

    const { environment, policy } = await getCurrentInvitationPolicy();
    let allowed = policy?.enabled === 1 &&
      policy.expiresInHours >= 1 && policy.expiresInHours <= 720 &&
      policy.perKeyHourlyCap > 0 && policy.perKeyDailyCap > 0;
    if (allowed && policy.organizationId) {
      const scope = await client.query(
        `SELECT o.id AS organization_id, b.id AS brand_id
           FROM organizations o
           LEFT JOIN brands b ON b.id=$2 AND b.organization_id=o.id AND b.status='active'
          WHERE o.id=$1 AND o.status='active'`,
        [policy.organizationId, policy.brandId || null],
      );
      allowed = scope.rows.length === 1 && (!policy.brandId || scope.rows[0].brand_id === policy.brandId);
    }
    if (allowed && policy.brandId) {
      if (!policy.organizationId) allowed = false;
      else {
        const configured = await resolveOxioBrandId();
        allowed = configured.brandId === policy.brandId;
      }
    }
    if (!allowed) {
      await client.query(
        `INSERT INTO acp_invitation_requests
          (acp_api_key_id, environment, target_digest, outcome, organization_id,
           brand_id, delivery_state, latency_ms, completed_at)
         VALUES ($1,$2,$3,'denied',$4,$5,'not_attempted',$6,now())`,
        [input.acpApiKeyId, environment, digest, policy?.organizationId || null,
          policy?.brandId || null, Date.now() - startedAt],
      );
      await client.query("COMMIT");
      return { status: 202, body: ACP_INVITATION_ACK };
    }

    const counts = await client.query(
      `SELECT
         count(*) FILTER (WHERE created_at >= now() - interval '1 hour')::int AS hourly,
         count(*) FILTER (WHERE created_at >= now() - interval '1 day')::int AS daily
       FROM acp_invitation_requests
       WHERE acp_api_key_id=$1
         AND outcome IN ('accepted','reused')`,
      [input.acpApiKeyId],
    );
    if (Number(counts.rows[0]?.hourly || 0) >= policy.perKeyHourlyCap ||
        Number(counts.rows[0]?.daily || 0) >= policy.perKeyDailyCap) {
      await client.query(
        `INSERT INTO acp_invitation_requests
          (acp_api_key_id, environment, target_digest, outcome, organization_id,
           brand_id, delivery_state, latency_ms, completed_at)
         VALUES ($1,$2,$3,'throttled',$4,$5,'throttled',$6,now())`,
        [input.acpApiKeyId, environment, digest, policy.organizationId || null,
          policy.brandId || null, Date.now() - startedAt],
      );
      await client.query("COMMIT");
      return { status: 202, body: ACP_INVITATION_ACK };
    }

    const owner = await client.query(
      `SELECT u.id, u.name, u.email
       FROM acp_api_keys k JOIN users u ON u.id=k.user_id
       WHERE k.id=$1 LIMIT 1`,
      [input.acpApiKeyId],
    );
    if (!owner.rows[0]) {
      await client.query("ROLLBACK");
      return { status: 202, body: ACP_INVITATION_ACK };
    }
    // Expired pending rows are transitioned, never mutated or deleted. This
    // preserves retract/accept history and lets the partial unique index work.
    await client.query(
      `UPDATE invites SET status='expired'
       WHERE lower(btrim(email))=$1 AND status='pending'
         AND expires_at IS NOT NULL AND expires_at <= now()`,
      [email],
    );
    const user = await client.query(
      `SELECT id, organization_id FROM users WHERE lower(btrim(email))=$1 LIMIT 2`,
      [email],
    );
    const existingEligible = user.rows.length === 1 &&
      (!policy.organizationId || user.rows[0].organization_id === policy.organizationId);
    let outcome = "reused";
    if (existingEligible) {
      outcome = "accepted";
      delivery = { kind: "existing", email };
    } else if (user.rows.length === 0) {
      const pending = await client.query(
        `SELECT id FROM invites WHERE lower(btrim(email))=$1 AND status='pending'
           AND (expires_at IS NULL OR expires_at > now()) LIMIT 1`,
        [email],
      );
      if (!pending.rows.length) {
        const token = crypto.randomBytes(32).toString("hex");
        const expiresAt = new Date(Date.now() + policy.expiresInHours * 3600_000);
        const inserted = await client.query(
          `INSERT INTO invites
             (email, invited_by_user_id, invited_by_name, role, status, token,
              expires_at, organization_id, email_delivery_status)
           VALUES ($1,$2,$3,'user','pending',$4,$5,$6,'pending')
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [email, owner.rows[0].id, owner.rows[0].name || owner.rows[0].email,
            token, expiresAt, policy.organizationId || null],
        );
        if (inserted.rows[0]) {
          outcome = "accepted";
          delivery = {
            kind: "invite", inviteId: inserted.rows[0].id, email, token, expiresAt,
            inviterName: owner.rows[0].name || "Dot",
          };
        }
      }
    }
    const deliveryState = delivery ? "queued" : "throttled";
    const request = await client.query(
      `INSERT INTO acp_invitation_requests
        (acp_api_key_id, environment, target_digest, outcome, organization_id,
         brand_id, delivery_state, latency_ms, completed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [input.acpApiKeyId, environment, digest, outcome,
        policy.organizationId || null, policy.brandId || null, deliveryState,
        delivery ? null : Date.now() - startedAt, delivery ? null : new Date()],
    );
    requestId = request.rows[0].id;
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  // Delivery runs after the durable claim commits and never controls the ACP
  // response. This avoids provider latency becoming an account-enumeration
  // signal while preserving the same token on replays.
  if (requestId && delivery) void deliver(requestId, delivery, startedAt).catch(() => undefined);
  return { status: 202, body: ACP_INVITATION_ACK };
}

export async function listInvitationAudits(limit: number, outcome?: string) {
  return db.select({
    id: acpInvitationRequests.id,
    keyPrefix: acpApiKeys.keyPrefix,
    environment: acpInvitationRequests.environment,
    outcome: acpInvitationRequests.outcome,
    organizationScoped: sql<number>`CASE WHEN ${acpInvitationRequests.organizationId} IS NULL THEN 0 ELSE 1 END`,
    brandScoped: sql<number>`CASE WHEN ${acpInvitationRequests.brandId} IS NULL THEN 0 ELSE 1 END`,
    deliveryState: acpInvitationRequests.deliveryState,
    latencyMs: acpInvitationRequests.latencyMs,
    createdAt: sql<string>`${acpInvitationRequests.createdAt}::text`,
  }).from(acpInvitationRequests)
    .leftJoin(acpApiKeys, eq(acpInvitationRequests.acpApiKeyId, acpApiKeys.id))
    .where(outcome ? eq(acpInvitationRequests.outcome, outcome) : sql`true`)
    .orderBy(desc(acpInvitationRequests.createdAt))
    .limit(limit)
    .then(rows => rows.map(row => ({
      ...row,
      organizationScoped: row.organizationScoped === 1,
      brandScoped: row.brandScoped === 1,
    })));
}