import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { transactionDb } from "@shared/db";
import {
  brands,
  captivePortalSettings,
  captivePortalSettingsAudit,
  oxioLines,
  plans,
  users,
  userSubscriptions,
  type CaptivePortalSettingsAudit,
  type CaptivePortalSettingsRow,
} from "@shared/schema";
import {
  CAPTIVE_PORTAL_ENVIRONMENTS,
  captivePortalPolicySchema,
  defaultCaptivePortalPolicy,
  type CaptivePortalEnvironment,
  type CaptivePortalPolicy,
  type CaptivePortalSettings,
} from "@shared/captive-portal";

export class CaptivePortalValidationError extends Error {
  readonly code = "invalid_captive_portal_policy";
  constructor(message: string) {
    super(message);
    this.name = "CaptivePortalValidationError";
  }
}

export class CaptivePortalStoredPolicyError extends Error {
  readonly code = "stored_captive_portal_policy_invalid";
  constructor(message: string) {
    super(`Stored captive portal policy is invalid: ${message}`);
    this.name = "CaptivePortalStoredPolicyError";
  }
}

export class CaptivePortalScopeError extends Error {
  readonly code: "line_not_owned" | "brand_not_owned" | "line_missing" | "line_ambiguous";
  constructor(
    code: "line_not_owned" | "brand_not_owned" | "line_missing" | "line_ambiguous",
    message: string,
  ) {
    super(message);
    this.name = "CaptivePortalScopeError";
    this.code = code;
  }
}

function policyFromRow(row: CaptivePortalSettingsRow): CaptivePortalPolicy {
  const candidate = {
    enabled: row.enabled,
    intent: row.intent,
    portalUrl: row.portalUrl,
    allowedHosts: row.allowedHosts,
    subscriberSections: row.subscriberSections,
    actions: row.actions,
    refresh: {
      intervalSeconds: row.refreshIntervalSeconds,
      staleAfterSeconds: row.staleAfterSeconds,
    },
    webhook: row.webhookPreferences,
  };
  const parsed = captivePortalPolicySchema.safeParse(candidate);
  if (!parsed.success) {
    throw new CaptivePortalStoredPolicyError(
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  return parsed.data;
}

export function settingsFromRow(row: CaptivePortalSettingsRow): CaptivePortalSettings {
  if (!CAPTIVE_PORTAL_ENVIRONMENTS.includes(row.environment as CaptivePortalEnvironment)) {
    throw new CaptivePortalStoredPolicyError("environment must be staging or production");
  }
  if (row.version < 1) {
    throw new CaptivePortalStoredPolicyError("version must be greater than zero");
  }
  return {
    ...policyFromRow(row),
    id: row.id,
    brandId: row.brandId,
    environment: row.environment as CaptivePortalEnvironment,
    version: row.version,
    saved: true,
    updatedAt: row.updatedAt ? row.updatedAt.toISOString() : null,
    updatedByUserId: row.updatedByUserId,
  };
}

export function defaultSettings(
  brandId: string,
  environment: CaptivePortalEnvironment,
): CaptivePortalSettings {
  return {
    ...defaultCaptivePortalPolicy,
    allowedHosts: [...defaultCaptivePortalPolicy.allowedHosts],
    subscriberSections: { ...defaultCaptivePortalPolicy.subscriberSections },
    actions: { ...defaultCaptivePortalPolicy.actions },
    refresh: { ...defaultCaptivePortalPolicy.refresh },
    webhook: {
      enabled: defaultCaptivePortalPolicy.webhook.enabled,
      eventTypes: [],
    },
    id: null,
    brandId,
    environment,
    version: 1,
    saved: false,
    updatedAt: null,
    updatedByUserId: null,
  };
}

export type CaptivePortalRevision = {
  brandId: string;
  environment: CaptivePortalEnvironment;
  version: number;
  action: "create" | "update";
  actorUserId: string;
  policy: CaptivePortalPolicy;
};

/**
 * Calculate the row/audit revision as one value before either side is written.
 * The database transaction in saveCaptivePortalSettings persists this exact
 * version and policy to both records; exporting the seam makes that invariant
 * testable without connecting route tests to a live database.
 */
export function createCaptivePortalRevision(input: {
  brandId: string;
  environment: CaptivePortalEnvironment;
  policy: CaptivePortalPolicy;
  actorUserId: string;
  previousVersion?: number;
}): CaptivePortalRevision {
  const approvedPolicy: CaptivePortalPolicy =
    input.policy.portalUrl && input.policy.allowedHosts.length === 0
      ? {
          ...input.policy,
          allowedHosts: [new URL(input.policy.portalUrl).hostname.toLowerCase()],
        }
      : input.policy;
  return {
    brandId: input.brandId,
    environment: input.environment,
    version: (input.previousVersion ?? 0) + 1,
    action: input.previousVersion ? "update" : "create",
    actorUserId: input.actorUserId,
    policy: approvedPolicy,
  };
}

type CaptivePortalDb = typeof transactionDb;

export async function getCaptivePortalSettings(
  brandId: string,
  environment: CaptivePortalEnvironment,
  database: CaptivePortalDb = transactionDb,
): Promise<CaptivePortalSettings> {
  // Reads never create defaults. This is important for GET/preview/refresh:
  // a read must not create an audit row or otherwise mutate tenant state.
  const [row] = await database
    .select()
    .from(captivePortalSettings)
    .where(and(
      eq(captivePortalSettings.brandId, brandId),
      eq(captivePortalSettings.environment, environment),
    ))
    .limit(1);
  return row ? settingsFromRow(row) : defaultSettings(brandId, environment);
}

/**
 * Subscriber policy reads are limited to a brand the user actually owns via
 * an active subscription, or an active plan exposed through the user's
 * organization catalog. This is intentionally separate from the partner
 * admin scope middleware: a regular plan user must never inherit partner
 * organization-wide admin access.
 */
export async function canUserReadCaptivePortalPolicy(
  userId: string,
  brandId: string,
  database: CaptivePortalDb = transactionDb,
): Promise<boolean> {
  const [ownedSubscription] = await database
    .select({ id: userSubscriptions.id })
    .from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .where(and(
      eq(userSubscriptions.userId, userId),
      eq(userSubscriptions.status, "active"),
      eq(plans.brandId, brandId),
      eq(plans.serviceType, "wireless"),
    ))
    .limit(1);
  if (ownedSubscription) return true;

  const [accessiblePlan] = await database
    .select({ brandId: brands.id })
    .from(users)
    .innerJoin(brands, and(
      eq(brands.organizationId, users.organizationId),
      eq(brands.id, brandId),
      eq(brands.status, "active"),
    ))
    .innerJoin(plans, and(
      eq(plans.brandId, brands.id),
      eq(plans.serviceType, "wireless"),
      eq(plans.status, "active"),
    ))
    .where(eq(users.id, userId))
    .limit(1);
  return Boolean(accessiblePlan);
}

export async function listCaptivePortalSettingsAudit(
  brandId: string,
  environment: CaptivePortalEnvironment,
  limit = 50,
  database: CaptivePortalDb = transactionDb,
): Promise<CaptivePortalSettingsAudit[]> {
  return database
    .select()
    .from(captivePortalSettingsAudit)
    .where(and(
      eq(captivePortalSettingsAudit.brandId, brandId),
      eq(captivePortalSettingsAudit.environment, environment),
    ))
    .orderBy(desc(captivePortalSettingsAudit.version))
    .limit(Math.min(Math.max(limit, 1), 100));
}

/**
 * Validate and persist one complete policy revision. The row and its audit
 * snapshot are written under the same transaction and advisory scope lock,
 * so concurrent administrators cannot overwrite a version or audit snapshot.
 */
export async function saveCaptivePortalSettings(input: {
  brandId: string;
  environment: CaptivePortalEnvironment;
  policy: unknown;
  actorUserId: string;
}, database: CaptivePortalDb = transactionDb): Promise<CaptivePortalSettings> {
  const parsed = captivePortalPolicySchema.safeParse(input.policy);
  if (!parsed.success) {
    throw new CaptivePortalValidationError(
      parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
    );
  }
  return database.transaction(async (tx) => {
    // The lock also covers the first write, when no row exists yet.
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${"captive-portal:" + input.brandId + ":" + input.environment}::text, 0)
      )
    `);
    const [existing] = await tx
      .select()
      .from(captivePortalSettings)
      .where(and(
        eq(captivePortalSettings.brandId, input.brandId),
        eq(captivePortalSettings.environment, input.environment),
      ))
      .limit(1);
    const revision = createCaptivePortalRevision({
      brandId: input.brandId,
      environment: input.environment,
      policy: parsed.data,
      actorUserId: input.actorUserId,
      previousVersion: existing?.version,
    });
    const values = {
      brandId: input.brandId,
      environment: input.environment,
      enabled: revision.policy.enabled,
      intent: revision.policy.intent,
      portalUrl: revision.policy.portalUrl,
      allowedHosts: revision.policy.allowedHosts,
      subscriberSections: revision.policy.subscriberSections,
      actions: revision.policy.actions,
      refreshIntervalSeconds: revision.policy.refresh.intervalSeconds,
      staleAfterSeconds: revision.policy.refresh.staleAfterSeconds,
      webhookPreferences: revision.policy.webhook,
      version: revision.version,
      updatedByUserId: input.actorUserId,
      updatedAt: new Date(),
    };

    let saved: CaptivePortalSettingsRow | undefined;
    if (existing) {
      [saved] = await tx
        .update(captivePortalSettings)
        .set(values)
        .where(eq(captivePortalSettings.id, existing.id))
        .returning();
    } else {
      [saved] = await tx
        .insert(captivePortalSettings)
        .values(values)
        .returning();
    }
    if (!saved) {
      throw new Error("Captive portal settings were not saved");
    }

    await tx.insert(captivePortalSettingsAudit).values({
      settingsId: saved.id,
      brandId: input.brandId,
      environment: input.environment,
      version: revision.version,
      action: revision.action,
      snapshot: revision.policy,
      changedByUserId: input.actorUserId,
    });
    return settingsFromRow(saved);
  });
}

export type CanonicalPortalLine = {
  userId: string;
  lineId: string;
  brandId: string;
  /** Provider/carrier evidence only; never treated as local brands.id. */
  carrierBrandId: string | null;
  environment: CaptivePortalEnvironment;
  subscriptionId: number;
  planId: string;
};

/**
 * Resolve only one authenticated user's canonical active line. The
 * oxio_lines row is authoritative for line identity and must be nonarchived,
 * environment-matched, and linked to exactly one active subscription owned by
 * this user. That subscription's plan must own the same brand recorded on the
 * line. The users.oxio_line_id mirror is intentionally not consulted.
 */
export async function resolveCanonicalPortalLine(
  userId: string,
  environment: CaptivePortalEnvironment,
  requestedLineId?: string,
  requestedBrandId?: string,
  database: CaptivePortalDb = transactionDb,
): Promise<CanonicalPortalLine> {
  const rows = await database
    .select({
      lineId: oxioLines.lineId,
      carrierBrandId: oxioLines.brandId,
      environment: oxioLines.oxioEnvironment,
      subscriptionId: userSubscriptions.id,
      planId: plans.id,
      brandId: plans.brandId,
    })
    .from(oxioLines)
    .innerJoin(userSubscriptions, eq(oxioLines.subscriptionId, userSubscriptions.id))
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .innerJoin(brands, eq(plans.brandId, brands.id))
    .where(and(
      eq(oxioLines.userId, userId),
      eq(userSubscriptions.userId, userId),
      eq(userSubscriptions.status, "active"),
      eq(plans.serviceType, "wireless"),
      isNull(oxioLines.archivedAt),
      sql`LOWER(COALESCE(${oxioLines.status}, '')) IN ('active', 'activated')`,
      eq(oxioLines.oxioEnvironment, environment),
      ...(requestedLineId ? [eq(oxioLines.lineId, requestedLineId)] : []),
      ...(requestedBrandId ? [eq(plans.brandId, requestedBrandId)] : []),
    ));

  if (rows.length === 0) {
    throw new CaptivePortalScopeError(
      requestedLineId ? "line_not_owned" : "line_missing",
      requestedLineId
        ? "The requested line is not owned by the authenticated user"
        : "No active nonarchived canonical line is available",
    );
  }
  if (rows.length !== 1) {
    throw new CaptivePortalScopeError(
      "line_ambiguous",
      "Multiple active nonarchived canonical lines match the requested scope",
    );
  }
  const [owned] = rows;
  if (!owned.brandId) {
    throw new CaptivePortalScopeError(
      "brand_not_owned",
      "No active canonical subscription authorizes this brand",
    );
  }
  return {
    userId,
    lineId: owned.lineId,
    brandId: owned.brandId,
    carrierBrandId: owned.carrierBrandId,
    environment: owned.environment as CaptivePortalEnvironment,
    subscriptionId: owned.subscriptionId,
    planId: owned.planId,
  };
}