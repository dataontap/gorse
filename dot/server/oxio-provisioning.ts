import { db, sessionPool } from "@shared/db";
import { users, oxioLines, userActivityLogs } from "@shared/schema";
import { eq, isNull, sql, and, or, ne, isNotNull, inArray, desc } from "drizzle-orm";
import {
  provisionEndUser,
  OxioError,
  getOxioConfig,
  getEndUser,
  getEndUserByEmail,
  normalizeOxioBaseUrl,
  resolveOxioBrandId,
  type OxioEndUser,
} from "./oxio-client";
import crypto from "crypto";
import { DEMO_OWNER_EMAIL } from "./special-access";
import { DEMO_EMAIL_DOMAIN } from "./demo-kpi-seed";

/**
 * SQL condition excluding demo/system accounts from Dot provisioning so
 * backfills and resets never create junk end-users in a real Dot
 * environment. Covers:
 *   - the dev test-login demo owner (demo-owner@oxio.local)
 *   - any non-routable *.local address (system/demo-only accounts)
 *   - the WNOC demo KPI dataset users (@wnoc-demo.example)
 *   - any "[DEMO] …"-named user
 */
export function nonDemoUserCondition() {
  return and(
    sql`lower(${users.email}) <> ${DEMO_OWNER_EMAIL}`,
    sql`lower(${users.email}) NOT LIKE ${"%." + "local"}`,
    sql`lower(${users.email}) NOT LIKE ${"%@" + DEMO_EMAIL_DOMAIN}`,
    sql`COALESCE(${users.name}, '') NOT LIKE ${"[DEMO]%"}`,
  );
}

// In-memory marker for users healed via the Dot email-lookup recovery path.
// This is intentionally lightweight (no schema change) — it surfaces the
// "Linked (recovered from existing Dot record)" indicator in the admin UI
// for the lifetime of the process. It is rebuilt naturally as admins re-run
// the per-user retry / Re-link Failed action.
const recoveredUserIds = new Set<string>();

export function wasRecovered(userId: string): boolean {
  return recoveredUserIds.has(userId);
}

export interface ProvisionResult {
  userId: string;
  status: "linked" | "failed";
  endUserId?: string;
  error?: string;
  reason?: "not_found" | "brand_mismatch" | "upstream" | "configuration";
  recovered?: boolean;
  changed?: boolean;
}

export function isOxioSyncEnvCurrent(
  recorded: string | null | undefined,
  currentBaseUrl: string,
): boolean {
  const value = (recorded || "").trim();
  if (!value) return false;
  try {
    return normalizeOxioBaseUrl(value) === normalizeOxioBaseUrl(currentBaseUrl);
  } catch {
    return false;
  }
}

export function validateOxioEndUserBrand(
  endUser: OxioEndUser,
  configuredBrandId: string | null | undefined,
  strictProduction = getOxioConfig().environment === "production",
): { ok: true } | { ok: false; error: string } {
  const upstream = (endUser.brandId || "").trim();
  const configured = (configuredBrandId || "").trim();
  if (strictProduction && !configured) {
    return {
      ok: false,
      error:
        "A production Dot Brand ID is required. Configure verified production Brand ID metadata, OXIO_PROD_BRAND_ID, or a production Developer Portal credential, then retry.",
    };
  }
  if (strictProduction && !upstream) {
    return {
      ok: false,
      error: "Dot did not return production brand evidence for this subscriber. Verify the production credentials and Brand ID, then retry.",
    };
  }
  if (!upstream || !configured || upstream === configured) return { ok: true };
  return {
    ok: false,
    error:
      "Dot returned a subscriber identity for a different brand than the configured production Brand ID. " +
      "Correct the Dot Brand ID/credentials, then run the identity repair again.",
  };
}

async function verifyResolvedEndUser(
  endUser: OxioEndUser,
  configuredBrandId?: string | null,
): Promise<{ ok: true; endUser: OxioEndUser } | { ok: false; error: string; reason: ProvisionResult["reason"] }> {
  const brand = validateOxioEndUserBrand(endUser, configuredBrandId);
  if (!brand.ok) return { ok: false, error: brand.error, reason: "brand_mismatch" };
  try {
    const verified = await getEndUser(endUser.endUserId);
    const verifiedBrand = validateOxioEndUserBrand(verified, configuredBrandId);
    if (!verifiedBrand.ok) return { ok: false, error: verifiedBrand.error, reason: "brand_mismatch" };
    return { ok: true, endUser: verified };
  } catch (err) {
    const correlation = err instanceof OxioError ? ` Reference ${err.correlationId}.` : "";
    return {
      ok: false,
      reason: "upstream",
      error: `Dot could not verify the resolved subscriber identity.${correlation}`,
    };
  }
}

/**
 * Provision (or recover) the Dot end-user for a single local user and persist the result.
 * Never throws — returns the outcome so callers can keep going during backfills.
 */
/**
 * Same exclusions as nonDemoUserCondition, applied to a single loaded user:
 * demo/system/test accounts must never be provisioned as real Dot end-users.
 */
export function isDemoOrSystemUser(user: { email: string | null; name: string | null }): boolean {
  const email = (user.email || "").toLowerCase();
  return (
    email === DEMO_OWNER_EMAIL ||
    email.endsWith(".local") ||
    email.endsWith("@" + DEMO_EMAIL_DOMAIN) ||
    (user.name || "").startsWith("[DEMO]")
  );
}

export async function provisionUser(userId: string): Promise<ProvisionResult> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) {
    return { userId, status: "failed", error: "User not found" };
  }
  // Never create real Dot end-users for demo/system/test accounts. The
  // backfill paths already exclude them via nonDemoUserCondition; this makes
  // the single-user path (fired on EVERY user creation) fail closed too.
  if (isDemoOrSystemUser(user)) {
    return { userId, status: "failed", error: "Demo/system account — Dot provisioning skipped" };
  }
  const cfg0 = getOxioConfig();
  const resolvedBrand = await resolveOxioBrandId();
  if (user.oxioEndUserId) {
    // Only trust a stored endUserId when it was minted against the CURRENTLY
    // configured Dot environment. A stale (e.g. staging-era) ID must never be
    // re-marked "linked" against production — archive it and re-provision.
    if (isOxioSyncEnvCurrent(user.oxioLastSyncEnv, cfg0.baseUrl)) {
      try {
        const verified = await getEndUser(user.oxioEndUserId);
        const brand = validateOxioEndUserBrand(verified, resolvedBrand.brandId);
        if (!brand.ok) {
          await db.update(users).set({
            oxioSyncStatus: "failed",
            oxioLastError: brand.error,
            oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
          }).where(eq(users.id, userId));
          return { userId, status: "failed", error: brand.error, reason: "brand_mismatch" };
        }
        await db
          .update(users)
          .set({
            oxioSyncStatus: "linked",
            oxioLastError: sql`NULL`,
            oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
            oxioLastSyncEnv: cfg0.baseUrl,
          })
          .where(eq(users.id, userId));
        recoveredUserIds.add(userId);
        return { userId, status: "linked", endUserId: user.oxioEndUserId, recovered: true, changed: false };
      } catch (err) {
        if (!(err instanceof OxioError) || err.status !== 404) {
          const message = err instanceof OxioError
            ? `Dot could not verify this subscriber identity. Reference ${err.correlationId}.`
            : "Dot could not verify this subscriber identity.";
          await db.update(users).set({
            oxioSyncStatus: "failed",
            oxioLastError: message,
            oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
          }).where(eq(users.id, userId));
          return { userId, status: "failed", error: message, reason: "upstream" };
        }
        // The ID is tagged current but no longer exists upstream. Archive it
        // and recover by exact email below.
      }
    }
    // Environment mismatch: move the stale ID into the staging archive column
    // (preserving any earlier archived value) and clear the active ID, then
    // fall through to the normal lookup/create path below.
    // Cleared columns use raw sql`NULL` because parameterized JS nulls on the
    // neon-http driver can be coerced to "" when mixed with raw SQL in one set.
    await db
      .update(users)
      .set({
        oxioStagingEndUserId: sql`COALESCE(${users.oxioStagingEndUserId}, ${users.oxioEndUserId})`,
        oxioStagingArchivedAt: sql`COALESCE(${users.oxioStagingArchivedAt}, CURRENT_TIMESTAMP)`,
        oxioEndUserId: sql`NULL`,
        oxioSyncStatus: sql`'pending'`,
        oxioLastSyncEnv: sql`NULL`,
      })
      .where(eq(users.id, userId));
    console.log(
      `[Dot] Archived stale-env endUserId for user ${userId} (was synced against ${user.oxioLastSyncEnv || "unknown"}, current ${cfg0.baseUrl})`,
    );
    // Task #655: archive the stale line credentials alongside the end-user ID.
    try {
      await archiveStaleLineCredentials(userId);
    } catch (err) {
      console.warn(`[Dot] Failed to archive stale line credentials for ${userId}:`, err);
    }
  }

  const cfg = cfg0;
  if (!cfg.configured) {
    const errMsg = "Dot credentials not configured (OXIO_KEY / OXIO_AUTH_TOKEN missing)";
    await db
      .update(users)
      .set({
        oxioSyncStatus: "failed",
        oxioLastError: errMsg,
        oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(eq(users.id, userId));
    return { userId, status: "failed", error: errMsg };
  }

  // Pre-flight email lookup. A transient/credential failure must fail closed:
  // falling through to POST could create a duplicate end user after a flaky GET.
  try {
    const existing = await getEndUserByEmail(user.email);
    if (existing?.endUserId) {
      const verified = await verifyResolvedEndUser(existing, resolvedBrand.brandId);
      if (!verified.ok) {
        await db.update(users).set({
          oxioSyncStatus: "failed",
          oxioLastError: verified.error,
          oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
        }).where(eq(users.id, userId));
        return { userId, status: "failed", error: verified.error, reason: verified.reason };
      }
      await db
        .update(users)
        .set({
          oxioEndUserId: existing.endUserId,
          oxioSyncStatus: "linked",
          oxioLastError: sql`NULL`,
          oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
          oxioLastSyncEnv: cfg.baseUrl,
        })
        .where(eq(users.id, userId));
      recoveredUserIds.add(userId);
      return {
        userId,
        status: "linked",
        endUserId: existing.endUserId,
        recovered: true,
        changed: true,
      };
    }
  } catch (err) {
    const message = err instanceof OxioError
      ? `Dot email lookup failed. Reference ${err.correlationId}.`
      : "Dot email lookup failed.";
    await db.update(users).set({
      oxioSyncStatus: "failed",
      oxioLastError: message,
      oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
    }).where(eq(users.id, userId));
    return { userId, status: "failed", error: message, reason: "upstream" };
  }

  try {
    const result = await provisionEndUser({
      firstName: user.firstName,
      lastName: user.lastName,
      name: user.name,
      email: user.email,
    });
    // Creation/recovery is not sufficient production evidence by itself.
    // Re-read the identity under the active credentials and require the
    // configured/upstream brand pair before persisting or activating it.
    if (cfg.environment === "production") {
      const verified = await verifyResolvedEndUser(
        { endUserId: result.endUserId },
        resolvedBrand.brandId,
      );
      if (!verified.ok) {
        await db.update(users).set({
          oxioSyncStatus: "failed",
          oxioLastError: verified.error,
          oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
        }).where(eq(users.id, userId));
        return { userId, status: "failed", error: verified.error, reason: verified.reason };
      }
    }
    await db
      .update(users)
      .set({
        oxioEndUserId: result.endUserId,
        oxioSyncStatus: "linked",
        oxioLastError: sql`NULL`,
        oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
        oxioLastSyncEnv: cfg.baseUrl,
      })
      .where(eq(users.id, userId));
    if (result.recovered) recoveredUserIds.add(userId);
    else recoveredUserIds.delete(userId);
    return { userId, status: "linked", endUserId: result.endUserId, recovered: result.recovered, changed: true };
  } catch (err) {
    const message =
      err instanceof OxioError
        ? `Dot ${err.status || ""}: ${err.message}`.trim()
        : (err as Error).message;
    await db
      .update(users)
      .set({
        oxioSyncStatus: "failed",
        oxioLastError: message.slice(0, 500),
        oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(eq(users.id, userId));
    return { userId, status: "failed", error: message };
  }
}

/**
 * Archive a user's stale-environment line credentials (Task #655).
 *
 * - `oxio_lines` rows whose `oxio_environment` is NULL (legacy) or differs
 *   from the currently configured environment are marked archived (never
 *   deleted) so they stay queryable in eSIM & number history.
 * - If the user's denormalized active-line fields (`oxioLineId`, phone,
 *   ICCID, LPA, QR) point at an archived / stale-env line, they are cleared
 *   so no stale credential ever renders as the active line. If no matching
 *   `oxio_lines` row exists, one is created from the user fields FIRST so the
 *   values are preserved before clearing.
 *
 * NOTE: cleared columns use raw sql`NULL` — parameterized JS nulls on the
 * neon-http driver get coerced to "" when mixed with raw SQL in one .set().
 */
export async function archiveStaleLineCredentials(
  userId: string,
  reason?: string,
): Promise<{ archivedLines: number; clearedUserFields: boolean }> {
  const cfg = getOxioConfig();
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) return { archivedLines: 0, clearedUserFields: false };
  const archiveReason =
    reason ||
    `Environment changed to ${cfg.environment} (${cfg.baseUrl}); line minted in a different Dot environment`;

  // Mark stale-env, not-yet-archived line rows as archived.
  const staleRows = await db
    .select({ id: oxioLines.id, lineId: oxioLines.lineId })
    .from(oxioLines)
    .where(
      and(
        eq(oxioLines.userId, userId),
        isNull(oxioLines.archivedAt),
        or(isNull(oxioLines.oxioEnvironment), ne(oxioLines.oxioEnvironment, cfg.environment)),
      ),
    );
  if (staleRows.length > 0) {
    await db
      .update(oxioLines)
      .set({
        archivedAt: sql`CURRENT_TIMESTAMP`,
        archiveReason: sql`${archiveReason}`,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(inArray(oxioLines.id, staleRows.map((r) => r.id)));
  }

  // Decide whether the denormalized user fields point at a stale line. They
  // do when the referenced row was just archived, is already archived, or is
  // from another environment — or when no row exists at all (in which case we
  // first preserve the values as an archived row).
  let clearedUserFields = false;
  if (user.oxioLineId) {
    const [row] = await db
      .select({
        archivedAt: sql<string | null>`${oxioLines.archivedAt}::text`,
        oxioEnvironment: oxioLines.oxioEnvironment,
      })
      .from(oxioLines)
      .where(eq(oxioLines.lineId, user.oxioLineId));
    const rowIsStale =
      !!row && (row.archivedAt != null || !row.oxioEnvironment || row.oxioEnvironment !== cfg.environment);
    if (!row) {
      // Preserve the credentials as an archived history row before clearing.
      await db.insert(oxioLines).values({
        userId,
        oxioEndUserId: user.oxioEndUserId || user.oxioStagingEndUserId || "unknown",
        lineId: user.oxioLineId,
        countryCode: user.oxioLineCountry || "US",
        phoneNumber: user.oxioPhoneNumber,
        iccid: user.oxioIccid,
        activationUrl: user.oxioActivationUrl,
        activationCode: user.oxioActivationCode,
        qrCodeUrl: user.oxioQrCodeUrl,
        status: user.oxioLineStatus,
        oxioEnvironment: null,
      });
      await db
        .update(oxioLines)
        .set({ archivedAt: sql`CURRENT_TIMESTAMP`, archiveReason: sql`${archiveReason}` })
        .where(eq(oxioLines.lineId, user.oxioLineId));
    }
    if (!row || rowIsStale) {
      await db
        .update(users)
        .set({
          oxioLineId: sql`NULL`,
          oxioPhoneNumber: sql`NULL`,
          oxioIccid: sql`NULL`,
          oxioActivationUrl: sql`NULL`,
          oxioActivationCode: sql`NULL`,
          oxioQrCodeUrl: sql`NULL`,
          oxioLineStatus: sql`NULL`,
          oxioLineCountry: sql`NULL`,
          oxioLineUpdatedAt: sql`CURRENT_TIMESTAMP`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(eq(users.id, userId));
      clearedUserFields = true;
    }
  }
  if (staleRows.length > 0 || clearedUserFields) {
    console.log(
      `[Dot] Archived ${staleRows.length} stale-env line row(s) for user ${userId}${clearedUserFields ? " and cleared denormalized line fields" : ""} (current env ${cfg.environment})`,
    );
  }
  return { archivedLines: staleRows.length, clearedUserFields };
}

/**
 * Force-rebind a user's `oxioEndUserId` by looking the email up in OXIO.
 * Used as a recovery path when Dot rejects a stored `endUserId` as unknown
 * (e.g. because it was created against a different Dot environment, or the
 * record was deleted upstream). Returns the new endUserId on success.
 */
export async function rebindUserByEmail(
  userId: string,
  opts?: { configuredBrandId?: string | null },
): Promise<ProvisionResult> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) return { userId, status: "failed", error: "User not found" };
  const cfg = getOxioConfig();
  if (!cfg.configured) {
    return { userId, status: "failed", error: "Dot credentials not configured" };
  }
  try {
    const configuredBrandId = opts && Object.prototype.hasOwnProperty.call(opts, "configuredBrandId")
      ? opts.configuredBrandId
      : (await resolveOxioBrandId()).brandId;
    const existing = await getEndUserByEmail(user.email);
    if (!existing?.endUserId) {
      const message = `No matching Dot end user was found in the ${cfg.environment} environment.`;
      await db
        .update(users)
        .set({
          oxioSyncStatus: "failed",
          oxioLastError: message,
          oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(eq(users.id, userId));
      return {
        userId,
        status: "failed",
        error: message,
        reason: "not_found",
      };
    }
    const verified = await verifyResolvedEndUser(existing, configuredBrandId);
    if (!verified.ok) {
      await db
        .update(users)
        .set({
          oxioSyncStatus: "failed",
          oxioLastError: verified.error,
          oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
        })
        .where(eq(users.id, userId));
      return { userId, status: "failed", error: verified.error, reason: verified.reason };
    }
    const changed =
      verified.endUser.endUserId !== user.oxioEndUserId ||
      !isOxioSyncEnvCurrent(user.oxioLastSyncEnv, cfg.baseUrl);
    // If the previous ID was minted against a different environment, preserve
    // it in the staging archive column before overwriting the active ID.
    const isStaleOld =
      !!user.oxioEndUserId && changed && user.oxioLastSyncEnv !== cfg.baseUrl;
    await db
      .update(users)
      .set({
        ...(isStaleOld
          ? {
              oxioStagingEndUserId: sql`COALESCE(${users.oxioStagingEndUserId}, ${users.oxioEndUserId})`,
              oxioStagingArchivedAt: sql`COALESCE(${users.oxioStagingArchivedAt}, CURRENT_TIMESTAMP)`,
            }
          : {}),
        oxioEndUserId: verified.endUser.endUserId,
        oxioSyncStatus: "linked",
        oxioLastError: sql`NULL`,
        oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
        oxioLastSyncEnv: cfg.baseUrl,
      })
      .where(eq(users.id, userId));
    // Task #655: when the old ID was stale-env, its line credentials are too.
    if (isStaleOld) {
      try {
        await archiveStaleLineCredentials(userId);
      } catch (archiveErr) {
        console.warn(`[Dot] Failed to archive stale line credentials for ${userId}:`, archiveErr);
      }
    }
    recoveredUserIds.add(userId);
    return {
      userId,
      status: "linked",
      endUserId: verified.endUser.endUserId,
      recovered: true,
      changed,
    };
  } catch (err) {
    const message = err instanceof OxioError
      ? `Dot identity repair failed. Reference ${err.correlationId}.`
      : "Dot identity repair failed.";
    await db
      .update(users)
      .set({
        oxioSyncStatus: "failed",
        oxioLastError: message.slice(0, 500),
        oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(eq(users.id, userId));
    return { userId, status: "failed", error: message, reason: "upstream" };
  }
}

/**
 * Fire-and-forget provisioning for a freshly-created user. Logs but never blocks the caller.
 */
export function provisionUserAsync(userId: string): void {
  setImmediate(() => {
    provisionUser(userId)
      .then((r) => {
        if (r.status === "linked") {
          console.log(`[Dot] Provisioned user ${userId} -> ${r.endUserId}${r.recovered ? " (recovered)" : ""}`);
        } else {
          console.warn(`[Dot] Provisioning failed for user ${userId}: ${r.error}`);
        }
      })
      .catch((err) => console.error(`[Dot] Unexpected provisioning error for ${userId}:`, err));
  });
}

interface BackfillState {
  running: boolean;
  total: number;
  processed: number;
  linked: number;
  failed: number;
  startedAt: Date | null;
  finishedAt: Date | null;
  lastError: string | null;
}

const backfillState: BackfillState = {
  running: false,
  total: 0,
  processed: 0,
  linked: 0,
  failed: 0,
  startedAt: null,
  finishedAt: null,
  lastError: null,
};

export interface OxioIdentityRepairSummary {
  runId: string;
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  processed: number;
  verified: number;
  changed: number;
  alreadyCurrent: number;
  reconciled: number;
  noLine: number;
  lineFailed: number;
  failed: number;
  unresolved: number;
  createdLines: 0;
  currentBaseUrl: string;
  environment: string;
  lastError: string | null;
  failures: Array<{
    stage: "identity" | "line_reconciliation" | "readiness";
    reason: string;
    guidance: string;
    correlationId?: string;
  }>;
}

let identityRepairState: OxioIdentityRepairSummary | null = null;

export function getIdentityRepairState(): OxioIdentityRepairSummary | null {
  return identityRepairState ? { ...identityRepairState } : null;
}

export function getBackfillState(): BackfillState {
  return { ...backfillState };
}

/**
 * Backfill Dot end-users for every local user that does not yet have an endUserId.
 * Runs in the background, processes users sequentially with a small delay to avoid hammering the API.
 */
export async function startBackfill(): Promise<{ started: boolean; reason?: string }> {
  if (backfillState.running) {
    return { started: false, reason: "Backfill already running" };
  }
  const cfg = getOxioConfig();
  if (!cfg.configured) {
    return { started: false, reason: "Dot credentials not configured" };
  }

  // Candidates: users with no active endUserId, plus users whose stored ID was
  // minted against a DIFFERENT Dot environment (provisionUser archives those
  // stale IDs and re-provisions against the current environment). Re-runs are
  // idempotent: current-env linked users are skipped entirely.
  const candidates = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        or(
          isNull(users.oxioEndUserId),
          isNull(users.oxioLastSyncEnv),
          ne(users.oxioLastSyncEnv, cfg.baseUrl),
        ),
        nonDemoUserCondition(),
      ),
    );

  backfillState.running = true;
  backfillState.total = candidates.length;
  backfillState.processed = 0;
  backfillState.linked = 0;
  backfillState.failed = 0;
  backfillState.startedAt = new Date();
  backfillState.finishedAt = null;
  backfillState.lastError = null;

  (async () => {
    try {
      for (const { id } of candidates) {
        const result = await provisionUser(id);
        backfillState.processed++;
        if (result.status === "linked") backfillState.linked++;
        else {
          backfillState.failed++;
          backfillState.lastError = result.error || null;
        }
        // Gentle pacing
        await new Promise((r) => setTimeout(r, 150));
      }
    } catch (err) {
      backfillState.lastError = (err as Error).message;
    } finally {
      backfillState.running = false;
      backfillState.finishedAt = new Date();
      console.log(
        `[Dot] Backfill complete: ${backfillState.linked} linked, ${backfillState.failed} failed, ${backfillState.total} total`,
      );
      if (getOxioConfig().environment === "production") {
        setImmediate(() => {
          runOxioIdentityRepair().catch((err) =>
            console.error("[Dot repair] post-backfill repair failed to start:", err),
          );
        });
      }
    }
  })();

  return { started: true };
}

export async function getOxioCounts(): Promise<{ total: number; linked: number; pending: number; failed: number }> {
  const rows = await db
    .select({
      status: users.oxioSyncStatus,
      // ::int cast — the neon-http driver misparses raw booleans as false.
      hasId: sql<number>`(${users.oxioEndUserId} IS NOT NULL)::int`,
      count: sql<number>`count(*)::int`,
    })
    .from(users)
    .where(nonDemoUserCondition())
    .groupBy(users.oxioSyncStatus, sql`(${users.oxioEndUserId} IS NOT NULL)::int`);

  let total = 0,
    linked = 0,
    pending = 0,
    failed = 0;
  for (const r of rows) {
    total += r.count;
    if (r.hasId && r.status === "linked") linked += r.count;
    else if (r.status === "failed") failed += r.count;
    else pending += r.count;
  }
  return { total, linked, pending, failed };
}

async function chooseRepairAuditActor(preferred?: string): Promise<string | null> {
  if (preferred) {
    const [actor] = await db.select({ id: users.id }).from(users).where(eq(users.id, preferred)).limit(1);
    if (actor) return actor.id;
  }
  const [fallback] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.role, ["owner", "admin"]), nonDemoUserCondition()))
    .limit(1);
  return fallback?.id ?? null;
}

async function persistIdentityRepairSummary(
  summary: OxioIdentityRepairSummary,
  preferredActorId?: string,
  actorIdOverride?: string | null,
): Promise<void> {
  const actorId = actorIdOverride === undefined
    ? await chooseRepairAuditActor(preferredActorId)
    : actorIdOverride;
  if (!actorId) {
    console.warn("[Dot repair] Could not persist summary because no eligible owner/admin audit actor exists");
    return;
  }
  const metadata = {
    ...summary,
    initiatedBy: preferredActorId ? "admin" : "system_startup",
  };
  const existing = await db
    .select({ id: userActivityLogs.id })
    .from(userActivityLogs)
    .where(and(
      eq(userActivityLogs.action, "oxio_identity_repair_state"),
      eq(userActivityLogs.entityId, summary.runId),
    ))
    .limit(1);
  const description = summary.running
    ? `Dot identity repair checkpoint: ${summary.processed}/${summary.total} processed`
    : `Dot identity repair completed: ${summary.verified}/${summary.total} verified, ${summary.failed} failed, 0 lines created`;
  if (existing[0]) {
    await db.update(userActivityLogs).set({ description, metadata }).where(eq(userActivityLogs.id, existing[0].id));
  } else {
    await db.insert(userActivityLogs).values({
      userId: actorId,
      action: "oxio_identity_repair_state",
      actionCategory: "admin",
      description,
      entityType: "oxio_identity_repair",
      entityId: summary.runId,
      metadata,
    });
  }
}

export async function getLatestIdentityRepairSummary(): Promise<OxioIdentityRepairSummary | null> {
  if (identityRepairState?.running) return { ...identityRepairState };
  const [row] = await db
    .select({ id: userActivityLogs.id, metadata: userActivityLogs.metadata })
    .from(userActivityLogs)
    .where(eq(userActivityLogs.action, "oxio_identity_repair_state"))
    .orderBy(desc(userActivityLogs.createdAt))
    .limit(1);
  const durable = row?.metadata as OxioIdentityRepairSummary | null | undefined;
  if (durable?.running) {
    // A running checkpoint can survive a crashed process. Probe the same
    // advisory lock on a pinned connection: acquiring it proves no worker is
    // alive, so durably mark the checkpoint interrupted rather than reporting
    // a phantom running job forever.
    let client: any = null;
    try {
      client = await sessionPool.connect();
      const probe = await client.query("SELECT pg_try_advisory_lock($1, $2) AS acquired", [797, 1]);
      if (probe.rows[0]?.acquired === true) {
        await client.query("SELECT pg_advisory_unlock($1, $2)", [797, 1]);
        const interrupted = {
          ...durable,
          running: false,
          finishedAt: durable.finishedAt || new Date().toISOString(),
          lastError: durable.lastError || "The previous repair worker stopped before completion; retry to resume.",
        };
        await db.update(userActivityLogs).set({
          description: `Dot identity repair interrupted: ${interrupted.processed}/${interrupted.total} processed`,
          metadata: interrupted,
        }).where(eq(userActivityLogs.id, row.id));
        return interrupted;
      }
    } catch {
      // Fail closed: if lock state cannot be determined, retain running=true.
    } finally {
      client?.release();
    }
  }
  if (durable) return { ...durable };
  return identityRepairState ? { ...identityRepairState } : null;
}

export async function getIdentityRepairReadiness(): Promise<{
  total: number;
  current: number;
  needsRepair: number;
  failed: number;
}> {
  const cfg = getOxioConfig();
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      current: sql<number>`count(*) FILTER (
        WHERE ${users.oxioEndUserId} IS NOT NULL
          AND ${users.oxioSyncStatus} = 'linked'
          AND btrim(COALESCE(${users.oxioLastSyncEnv}, '')) = ${normalizeOxioBaseUrl(cfg.baseUrl)}
      )::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${users.oxioSyncStatus} = 'failed')::int`,
    })
    .from(users)
    .where(nonDemoUserCondition());
  const total = row?.total ?? 0;
  const current = row?.current ?? 0;
  return { total, current, needsRepair: Math.max(0, total - current), failed: row?.failed ?? 0 };
}

/**
 * Verify/rebind every current non-demo user under the active Dot credentials.
 * This operation performs only end-user GETs and line-list GETs upstream; it
 * never calls createLine or provisionEndUser. Local outcomes and the terminal
 * aggregate are durable, so a restart can safely resume failed users.
 */
export async function runOxioIdentityRepair(opts?: {
  actorUserId?: string;
}): Promise<{ started: boolean; reason?: string; state?: OxioIdentityRepairSummary }> {
  if (identityRepairState?.running || backfillState.running) {
    return { started: false, reason: "An Dot repair or backfill is already running", state: getIdentityRepairState() ?? undefined };
  }
  const cfg = getOxioConfig();
  if (!cfg.configured) return { started: false, reason: "Dot credentials not configured" };
  const brand = await resolveOxioBrandId();
  if (cfg.environment === "production" && !brand.brandId) {
    return { started: false, reason: "A production Dot Brand ID is required before identity repair can run" };
  }

  // A session advisory lock must remain on this exact connection for the
  // lifetime of the background job. This is the cross-instance authority;
  // the in-memory flag above is only a fast same-process guard.
  let lockClient: any = null;
  try {
    lockClient = await sessionPool.connect();
    const lock = await lockClient.query("SELECT pg_try_advisory_lock($1, $2) AS acquired", [797, 1]);
    if (lock.rows[0]?.acquired !== true) {
      lockClient.release();
      return { started: false, reason: "Identity repair is already running on another instance" };
    }
  } catch {
    lockClient?.release();
    return { started: false, reason: "Identity repair lock service is unavailable" };
  }
  let lockCleaned = false;
  const releaseRepairLock = async () => {
    if (lockCleaned) return;
    lockCleaned = true;
    try {
      await lockClient.query("SELECT pg_advisory_unlock($1, $2)", [797, 1]);
    } catch {
      // Releasing the pinned client still drops any session lock.
    } finally {
      lockClient.release();
    }
  };

  try {
    // Resume work only for rows that are not durably current. Already-current
    // rows are verified separately and read-only below.
    const candidates = await db
    .select({
      id: users.id,
      oxioEndUserId: users.oxioEndUserId,
      oxioSyncStatus: users.oxioSyncStatus,
      oxioLastSyncEnv: users.oxioLastSyncEnv,
    })
    .from(users)
    .where(and(
      nonDemoUserCondition(),
      or(
        isNull(users.oxioEndUserId),
        ne(users.oxioSyncStatus, "linked"),
        isNull(users.oxioLastSyncEnv),
        sql`btrim(${users.oxioLastSyncEnv}) = ''`,
        ne(users.oxioLastSyncEnv, cfg.baseUrl),
      ),
    ));
    const currentCandidates = await db
    .select({ id: users.id, oxioEndUserId: users.oxioEndUserId })
    .from(users)
    .where(and(
      nonDemoUserCondition(),
      isNotNull(users.oxioEndUserId),
      eq(users.oxioSyncStatus, "linked"),
      eq(users.oxioLastSyncEnv, cfg.baseUrl),
    ));
    const startedAt = new Date().toISOString();
    identityRepairState = {
    runId: crypto.randomUUID(),
    running: true,
    startedAt,
    finishedAt: null,
    total: candidates.length + currentCandidates.length,
    processed: 0,
    verified: 0,
    changed: 0,
    alreadyCurrent: 0,
    reconciled: 0,
    noLine: 0,
    lineFailed: 0,
    failed: 0,
    unresolved: candidates.length,
    createdLines: 0,
    currentBaseUrl: cfg.baseUrl,
    environment: cfg.environment,
    lastError: null,
    failures: [],
    };
    const auditActorId = await chooseRepairAuditActor(opts?.actorUserId);
    if (!auditActorId) {
      identityRepairState = null;
      await releaseRepairLock();
      return { started: false, reason: "No eligible owner/admin exists to persist repair checkpoints" };
    }
    try {
    await persistIdentityRepairSummary(identityRepairState, opts?.actorUserId, auditActorId);
    } catch {
      identityRepairState = null;
      await releaseRepairLock();
      return { started: false, reason: "Could not persist the durable repair checkpoint" };
    }
    // A line-list failure is not an identity failure, so preserve the verified
    // ID/environment. Mark sync status failed so readiness and the existing
    // authenticated per-user Dot view expose its actionable last-error text.
    const markLineReconciliationFailure = async (userId: string, message: string) => {
      await db.update(users).set({
        oxioSyncStatus: "failed",
        oxioLastError: message.slice(0, 500),
        oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
      }).where(eq(users.id, userId));
    };

  void (async () => {
    try {
      // Verify current identities without rebinding or rewriting them.
      for (const candidate of currentCandidates) {
        try {
          const verified = await getEndUser(candidate.oxioEndUserId!);
          const brandCheck = validateOxioEndUserBrand(verified, brand.brandId);
          if (!brandCheck.ok) throw new Error(brandCheck.error);
          identityRepairState!.verified++;
          identityRepairState!.alreadyCurrent++;
          try {
            const { refreshOxioLinesForUser } = await import("./oxio-line-refresh");
            const refresh = await refreshOxioLinesForUser(candidate.id);
            if (refresh.upserted > 0) identityRepairState!.reconciled++;
            else if (refresh.total === 0) identityRepairState!.noLine++;
            else {
              identityRepairState!.lineFailed++;
              identityRepairState!.failures.push({
                stage: "line_reconciliation",
                reason: "Dot returned lines but no current line could be mirrored.",
                guidance: "Run Sync from Dot and inspect archived/current-environment line records.",
              });
              await markLineReconciliationFailure(candidate.id, "Dot returned lines but no current line could be mirrored. Run Sync from OXIO.");
            }
          } catch (refreshErr) {
            const message = refreshErr instanceof OxioError
              ? `Line reconciliation failed. Reference ${refreshErr.correlationId}.`
              : "Line reconciliation failed after identity verification.";
            identityRepairState!.lastError = message;
            identityRepairState!.lineFailed++;
            identityRepairState!.failures.push({
              stage: "line_reconciliation",
              reason: message,
              guidance: "Retry line sync after checking Dot availability; identity is verified and no line was created.",
              ...(refreshErr instanceof OxioError ? { correlationId: refreshErr.correlationId } : {}),
            });
            await markLineReconciliationFailure(candidate.id, message);
          }
        } catch (err) {
          const correlationId = err instanceof OxioError ? err.correlationId : undefined;
          const reason = err instanceof Error ? err.message : "Identity verification failed";
          identityRepairState!.failed++;
          identityRepairState!.lastError = reason;
          identityRepairState!.failures.push({
            stage: "identity",
            reason,
            guidance: "Verify production credentials and Brand ID, then retry Identity Repair.",
            ...(correlationId ? { correlationId } : {}),
          });
          // Make failed verification durable on the user row so the fresh
          // readiness census cannot declare an unverified identity complete.
          await db.update(users).set({
            oxioSyncStatus: "failed",
            oxioLastError: reason.slice(0, 500),
            oxioLastSyncAt: sql`CURRENT_TIMESTAMP`,
          }).where(eq(users.id, candidate.id));
        }
        identityRepairState!.processed++;
        identityRepairState!.unresolved = identityRepairState!.total - identityRepairState!.verified;
        await persistIdentityRepairSummary(identityRepairState!, opts?.actorUserId, auditActorId);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      for (const candidate of candidates) {
        const result = await rebindUserByEmail(candidate.id, { configuredBrandId: brand.brandId });
        identityRepairState!.processed++;
        if (result.status === "linked") {
          identityRepairState!.verified++;
          identityRepairState!.changed++;
          try {
            const { refreshOxioLinesForUser } = await import("./oxio-line-refresh");
            const refresh = await refreshOxioLinesForUser(candidate.id);
            if (refresh.upserted > 0) identityRepairState!.reconciled++;
            else if (refresh.total === 0) identityRepairState!.noLine++;
            else {
              identityRepairState!.lineFailed++;
              identityRepairState!.failures.push({
                stage: "line_reconciliation",
                reason: "Dot returned lines but no current line could be mirrored.",
                guidance: "Run Sync from Dot and inspect archived/current-environment line records.",
              });
              await markLineReconciliationFailure(candidate.id, "Dot returned lines but no current line could be mirrored. Run Sync from OXIO.");
            }
          } catch (refreshErr) {
            const message = refreshErr instanceof OxioError
              ? `Line reconciliation failed. Reference ${refreshErr.correlationId}.`
              : "Line reconciliation failed after identity verification.";
            identityRepairState!.lastError = message;
            identityRepairState!.lineFailed++;
            identityRepairState!.failures.push({
              stage: "line_reconciliation",
              reason: message,
              guidance: "Retry line sync after checking Dot availability; identity is verified and no line was created.",
              ...(refreshErr instanceof OxioError ? { correlationId: refreshErr.correlationId } : {}),
            });
            await markLineReconciliationFailure(candidate.id, message);
            console.warn(`[Dot repair] stage=line-reconciliation failed${refreshErr instanceof OxioError ? ` reference=${refreshErr.correlationId}` : ""}`);
          }
        } else {
          identityRepairState!.failed++;
          identityRepairState!.lastError = result.error || "Identity verification failed";
          identityRepairState!.failures.push({
            stage: "identity",
            reason: result.error || "Identity verification failed",
            guidance: result.reason === "not_found"
              ? "Provision the subscriber identity through the approved end-user flow, then retry."
              : "Verify the active Dot credentials, environment, and Brand ID, then retry.",
          });
        }
        identityRepairState!.unresolved =
          identityRepairState!.total - identityRepairState!.verified;
        await persistIdentityRepairSummary(identityRepairState!, opts?.actorUserId, auditActorId);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } catch (err) {
      identityRepairState!.lastError = err instanceof Error ? err.message : "Identity repair failed";
    } finally {
      // Completion is determined by a fresh database readiness census, never
      // by stale loop counters.
      try {
        const readiness = await getIdentityRepairReadiness();
        identityRepairState!.total = readiness.total;
        identityRepairState!.unresolved = readiness.needsRepair;
        identityRepairState!.failed = Math.max(identityRepairState!.failed, readiness.failed);
        if (readiness.needsRepair > 0) {
          identityRepairState!.lastError = `${readiness.needsRepair} eligible user(s) still require identity repair.`;
        }
      } catch {
        identityRepairState!.lastError = "Fresh terminal readiness verification failed; retry before treating the fleet as ready.";
        identityRepairState!.failures.push({
          stage: "readiness",
          reason: identityRepairState!.lastError,
          guidance: "Restore database connectivity and rerun Identity Repair.",
        });
      }
      identityRepairState!.running = false;
      identityRepairState!.finishedAt = new Date().toISOString();
      try {
        await persistIdentityRepairSummary(identityRepairState!, opts?.actorUserId, auditActorId);
      } catch (persistErr) {
        console.error("[Dot repair] failed to persist terminal summary:", persistErr);
      }
      console.log(
        `[Dot repair] verified=${identityRepairState!.verified}/${identityRepairState!.total} ` +
        `changed=${identityRepairState!.changed} current=${identityRepairState!.alreadyCurrent} ` +
        `reconciled=${identityRepairState!.reconciled} failed=${identityRepairState!.failed} createdLines=0`,
      );
      await releaseRepairLock();
    }
  })();

    return { started: true, state: getIdentityRepairState() ?? undefined };
  } catch {
    identityRepairState = null;
    await releaseRepairLock();
    return { started: false, reason: "Could not initialize identity repair safely" };
  }
}

export async function maybeStartProductionIdentityRepair(): Promise<void> {
  const cfg = getOxioConfig();
  if (cfg.environment !== "production" || !cfg.usingProductionSecrets || !cfg.configured) return;
  const readiness = await getIdentityRepairReadiness();
  if (readiness.needsRepair === 0) return;
  const result = await runOxioIdentityRepair();
  if (!result.started) console.warn(`[Dot repair] startup repair not started: ${result.reason}`);
}
