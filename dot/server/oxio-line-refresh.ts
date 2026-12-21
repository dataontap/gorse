/**
 * Task #717: shared Dot line refresh — one code path for the manual
 * "Sync line from Dot" button, the periodic sync, and on-demand background
 * refreshes triggered when User Management / CRM open a user whose line is
 * missing its phone number or has stale data.
 *
 * Read-only against Dot (list/get lines); writes only local rows. Existing
 * scope guards are preserved: archived rows are never mirrored back onto the
 * user, and endUserIds from a different Dot environment are rebound by
 * email first (or refused).
 */
import { db } from "@shared/db";
import { oxioLines } from "@shared/schema";
import { and, eq, sql } from "drizzle-orm";
import {
  extractLineDetails,
  getOxioConfig,
  listLinesForEndUser,
  type OxioLineResponse,
  type OxioLinesListResponse,
} from "./oxio-client";

export class EnvironmentMismatchError extends Error {
  constructor(
    message: string,
    public oxioBaseUrl: string,
  ) {
    super(message);
    this.name = "EnvironmentMismatchError";
  }
}

/**
 * Per-field authoritative update semantics for an EXISTING row (matches the
 * periodic sync's rules): a field is written when the payload carries a
 * value, and cleared (sql`NULL` — neon-http coerces parameterized nulls) only
 * when the payload authoritatively contains the field's containing structure
 * yet no value. Absent structures on a partial payload never wipe stored
 * eSIM credentials.
 */
function buildAuthoritativeLineSet(line: OxioLineResponse): Record<string, unknown> {
  const d = extractLineDetails(line);
  const phoneAuth = Array.isArray(line.phoneNumbers);
  const simAuth = !!line.sim;
  const qrAuth = Object.prototype.hasOwnProperty.call(line, "qrCodeUrl");
  const field = (key: string, val: string | null, authoritative: boolean) =>
    val ? { [key]: val } : authoritative ? { [key]: sql`NULL` } : {};
  return {
    ...(line.status ? { status: line.status } : {}),
    ...(line.planId ? { planId: line.planId } : {}),
    ...field("phoneNumber", d.phoneNumber, phoneAuth),
    ...field("iccid", d.iccid, simAuth),
    ...field("activationUrl", d.activationUrl, simAuth),
    ...field("activationCode", d.activationCode, simAuth),
    ...field("qrCodeUrl", d.qrCodeUrl, qrAuth),
  };
}

/**
 * Repair the user's denormalized oxio_* mirror from the canonical oxio_lines
 * row in one atomic statement. Applies ONLY when the user currently points at
 * that row, the row is non-archived (fails closed), and at least one mirrored
 * field actually differs — so a pre-existing stale/blank users mirror gets
 * healed even when the upstream payload produced no canonical change, without
 * churning rows that already agree. Returns true when a repair was applied.
 */
export async function repairUserMirrorFromCanonical(userId: string, lineRowId: string | number): Promise<boolean> {
  const res: any = await db.execute(sql`
    UPDATE users u SET
      oxio_phone_number = l.phone_number,
      oxio_iccid = l.iccid,
      oxio_activation_url = l.activation_url,
      oxio_activation_code = l.activation_code,
      oxio_qr_code_url = l.qr_code_url,
      oxio_line_status = l.status,
      oxio_line_updated_at = CURRENT_TIMESTAMP,
      oxio_last_sync_at = CURRENT_TIMESTAMP,
      updated_at = CURRENT_TIMESTAMP
    FROM oxio_lines l
    WHERE u.id = ${userId}
      AND l.id = ${lineRowId}
      AND l.line_id = u.oxio_line_id
      AND l.archived_at IS NULL
      AND (
        u.oxio_phone_number IS DISTINCT FROM l.phone_number OR
        u.oxio_iccid IS DISTINCT FROM l.iccid OR
        u.oxio_activation_url IS DISTINCT FROM l.activation_url OR
        u.oxio_activation_code IS DISTINCT FROM l.activation_code OR
        u.oxio_qr_code_url IS DISTINCT FROM l.qr_code_url OR
        u.oxio_line_status IS DISTINCT FROM l.status
      )
    RETURNING u.id
  `);
  // neon-http can report an empty rows array even when the UPDATE applied
  // (RETURNING rows swallowed); rowCount is reliable — prefer it.
  const rows = Array.isArray(res) ? res : res?.rows ?? [];
  return (typeof res?.rowCount === "number" ? res.rowCount : rows.length) > 0;
}

export interface LineRefreshResult {
  upserted: number;
  total: number;
  /** Phone number mirrored onto the user profile (null when none). */
  phoneNumber: string | null;
  /**
   * Task #738: true only when a CURRENT, eligible (non-archived) line was
   * actually reconciled onto the user's denormalized mirror in this run.
   * False when Dot returned zero lines, every returned line was archived,
   * or the guarded mirror write lost every retry — in those cases the old
   * mirror was left untouched and must NOT be presented as carrier-verified.
   */
  mirrored: boolean;
}

/**
 * Re-retrieve a user's line(s) from Dot, upsert them into `oxio_lines`, and
 * mirror the primary (non-archived, current-env) line onto the user's
 * denormalized fields — including `oxioLastSyncAt` so "Last sync" reflects
 * every successful refresh, manual or automatic.
 *
 * Task #739: accepts an optional injectable `listLinesFn` so the real
 * persistence path (all DB writes, fault containment, mirror reconciliation)
 * can be exercised in tests with a mock carrier response. Production always
 * uses the real `listLinesForEndUser` via the delegating wrapper below.
 */
export async function refreshOxioLinesForUserWithFetcher(
  userId: string,
  listLinesFn: (endUserId: string) => Promise<OxioLinesListResponse>,
  inject?: {
    /** Injectable override for the per-attempt conflict re-fetch (getLine).
     *  Tests supply a mock so the retry path never makes real Dot calls. */
    getLineFn?: (lineId: string) => Promise<OxioLineResponse>;
  },
): Promise<LineRefreshResult> {
  const user = await db.query.users.findFirst({ where: (u, { eq: eqOp }) => eqOp(u.id, userId) });
  if (!user) throw new Error("User not found");
  if (!user.oxioEndUserId) throw new Error("User has no Dot end user ID");
  const cfg = getOxioConfig();
  // Task #639: never send an endUserId from a different Dot environment
  // upstream. Rebind by email first; if no matching end user exists in the
  // current environment, refuse instead of failing mid-refresh.
  let effectiveEndUserId = user.oxioEndUserId;
  const lastSyncEnv = (user as { oxioLastSyncEnv?: string | null }).oxioLastSyncEnv || null;
  const { isOxioSyncEnvCurrent } = await import("./oxio-provisioning");
  if (!isOxioSyncEnvCurrent(lastSyncEnv, cfg.baseUrl)) {
    const { rebindUserByEmail } = await import("./oxio-provisioning");
    const rebind = await rebindUserByEmail(userId);
    if (rebind.status === "linked" && rebind.endUserId) {
      effectiveEndUserId = rebind.endUserId;
    } else {
      throw new EnvironmentMismatchError(
        "This user's stored Dot identity is unverified or belongs to a different environment. Re-sync the user before refreshing lines.",
        cfg.baseUrl,
      );
    }
  }
  let productionBrandId: string | null = null;
  if (cfg.environment === "production") {
    const { resolveOxioBrandId, getEndUser } = await import("./oxio-client");
    const resolvedBrand = await resolveOxioBrandId();
    productionBrandId = resolvedBrand.brandId;
    const verifiedIdentity = await getEndUser(effectiveEndUserId);
    const { validateOxioEndUserBrand } = await import("./oxio-provisioning");
    const identityBrand = validateOxioEndUserBrand(verifiedIdentity, productionBrandId, true);
    if (!identityBrand.ok) throw new Error(identityBrand.error);
  }
  const remote = await listLinesFn(effectiveEndUserId);
  let upserted = 0;
  const lineCandidates: Array<{ line: OxioLineResponse; country: string | null }> = [];
  for (const line of remote.lines || []) {
    if (cfg.environment === "production") {
      const upstreamBrand = (line.brandId || "").trim();
      // `brandId` is optional on Dot line payloads. Production proof comes
      // from the verified end-user above; only an explicit conflicting line
      // value blocks local persistence.
      if (!productionBrandId || (upstreamBrand && upstreamBrand !== productionBrandId)) {
        throw new Error(
          "Dot returned a line for a different production brand; no line data was persisted.",
        );
      }
    }
    // Snapshot updated_at as ::text (neon-http parses timestamps as null) so
    // the update below can be optimistic-concurrency guarded against the
    // periodic sync writing the same row concurrently.
    const [existing] = await db
      .select({
        id: oxioLines.id,
        countryCode: oxioLines.countryCode,
        updatedAtText: sql<string | null>`${oxioLines.updatedAt}::text`,
        // Task #728: pre-write credential snapshot for stale-code detection.
        iccid: oxioLines.iccid,
        activationCode: oxioLines.activationCode,
        activationUrl: oxioLines.activationUrl,
      })
      .from(oxioLines)
      .where(eq(oxioLines.lineId, line.lineId))
      .limit(1);
    const details = extractLineDetails(line);
    const values = {
      phoneNumber: details.phoneNumber,
      iccid: details.iccid,
      activationUrl: details.activationUrl,
      activationCode: details.activationCode,
      qrCodeUrl: details.qrCodeUrl,
      status: line.status || null,
      planId: line.planId || null,
      // These lines came from the currently-configured Dot environment.
      oxioEnvironment: cfg.environment,
      rawPayload: line as unknown as Record<string, unknown>,
      updatedAt: new Date(),
    };
    if (existing) {
      // Guarded write loop: every attempt (a) takes a FRESH updated_at
      // snapshot immediately before its write and (b) applies only if the row
      // is still that exact version (IS NOT DISTINCT FROM predicate). On
      // conflict the line is re-fetched from Dot and the next attempt uses
      // that fresher payload with a fresh snapshot — a retry can therefore
      // never overwrite a post-fetch concurrent write. Bounded; if all
      // attempts conflict, the concurrent writer's data is kept.
      try {
        let lineForWrite: OxioLineResponse = line;
        let applied = false;
        let lastFaultSet: Record<string, unknown> = {};
        for (let attempt = 0; attempt < 3 && !applied; attempt++) {
          const snap =
            attempt === 0
              ? existing
              : (
                  await db
                    .select({ updatedAtText: sql<string | null>`${oxioLines.updatedAt}::text` })
                    .from(oxioLines)
                    .where(eq(oxioLines.id, existing.id))
                    .limit(1)
                )[0];
          if (!snap) break; // row deleted concurrently — nothing to update
          // Task #728: fault containment rides IN the same guarded canonical
          // UPDATE — a concurrent reader sees either the old valid row or the
          // new row already carrying sim_fault_reason, never stale creds
          // unflagged. Detection baseline is the pre-write DB snapshot.
          const { faultSetForWrite } = await import("./oxio-sim-fault");
          lastFaultSet = faultSetForWrite(existing, extractLineDetails(lineForWrite));
          const res: any = await db
            .update(oxioLines)
            .set({
              ...buildAuthoritativeLineSet(lineForWrite),
              ...lastFaultSet,
              oxioEnvironment: cfg.environment,
              rawPayload: lineForWrite as unknown as Record<string, unknown>,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(oxioLines.id, existing.id),
                sql`${oxioLines.updatedAt} IS NOT DISTINCT FROM ${snap.updatedAtText}::timestamp`,
              ),
            )
            .returning({ id: oxioLines.id });
          applied = (Array.isArray(res) ? res : []).length > 0;
          if (!applied && attempt < 2) {
            const getLineFn = inject?.getLineFn ?? (await import("./oxio-client")).getLine;
            lineForWrite = await getLineFn(line.lineId);
          }
        }
        if (!applied) {
          console.warn(
            `[oxio-line-refresh] line ${line.lineId}: repeated write conflicts; keeping concurrent writer's data`,
          );
        } else if (typeof lastFaultSet.simFaultReason === "string") {
          // Containment was persisted atomically in the guarded write above
          // (fault fields ride in the same UPDATE as the credentials); this
          // only claims the once-only operator notification. Clearing on a
          // PROVEN-new credential also happened in-write. Non-fatal.
          try {
            const { flagSimFault } = await import("./oxio-sim-fault");
            await flagSimFault(line.lineId, lastFaultSet.simFaultReason, { userId });
          } catch (faultErr) {
            console.warn(`[oxio-line-refresh] sim-fault notify claim failed for line ${line.lineId}:`, faultErr);
          }
        }
      } catch (conflictErr) {
        // Conflict retry failed — leave the concurrent writer's (newer)
        // data in place rather than overwriting with our older snapshot.
        console.warn(
          `[oxio-line-refresh] conflict re-fetch for line ${line.lineId} failed; keeping concurrent writer's data: ${(conflictErr as Error).message}`,
        );
      }
    } else {
      // Derive country from the Dot payload if present (varies by API
      // version), else fall back to the user's stored countryCode, else "US".
      const raw = line as unknown as Record<string, unknown>;
      const remoteCountry =
        (typeof raw.countryCode === "string" && raw.countryCode) ||
        (typeof raw.country === "string" && raw.country) ||
        (typeof raw.iso2 === "string" && raw.iso2) ||
        null;
      const derivedCountry =
        (remoteCountry && remoteCountry.toUpperCase()) ||
        ((user as unknown as { countryCode?: string }).countryCode || null) ||
        "US";
      await db.insert(oxioLines).values({
        userId: user.id,
        // subscriptionId intentionally omitted — a parameterized null on the
        // neon-http driver can be coerced to "" (integer syntax error).
        oxioEndUserId: effectiveEndUserId,
        lineId: line.lineId,
        countryCode: derivedCountry,
        ...values,
      });
    }
    upserted++;
    lineCandidates.push({
      line,
      country:
        (existing?.countryCode as string | undefined) ||
        ((line as unknown as Record<string, unknown>).countryCode as string | undefined) ||
        null,
    });
  }
  // Choose which line to mirror onto the user profile deterministically:
  // prefer the line already marked as the user's primary, then any ACTIVE
  // line, then the first returned. Never mirror an ARCHIVED (stale-env) line
  // (Task #655).
  //
  // The mirror/repoint is version-guarded and retried: every attempt (a)
  // re-reads the user's CURRENT primary pointer + oxio_line_updated_at
  // snapshot (as ::text — neon-http parses timestamps as null), (b)
  // recomputes the primary selection from that fresh pointer and a fresh
  // archived set, and (c) applies only if the snapshot is still current
  // (IS NOT DISTINCT FROM predicate). A concurrent refresh that mirrored a
  // newer line list first bumps oxio_line_updated_at, so a slower refresh
  // can never repoint the user back to an obsolete line — its retry
  // re-selects using the pointer the winner just set (which the "already
  // primary" preference then keeps). On repeated conflict, the concurrent
  // writer's (newer) mirror is kept.
  let mirroredPhone: string | null = null;
  let mirrorReconciled = false;
  if (lineCandidates.length) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const freshUser: any = await db.execute(sql`
        SELECT oxio_line_id AS line_id, oxio_line_updated_at::text AS mirror_version
        FROM users WHERE id = ${user.id}
      `);
      const freshRows = Array.isArray(freshUser) ? freshUser : freshUser?.rows ?? [];
      if (freshRows.length === 0) break; // user deleted concurrently
      const currentPointer: string | null = freshRows[0].line_id ?? null;
      const mirrorVersion: string | null = freshRows[0].mirror_version ?? null;
      const archivedRows = await db
        .select({ lineId: oxioLines.lineId })
        .from(oxioLines)
        .where(and(eq(oxioLines.userId, user.id), sql`${oxioLines.archivedAt} IS NOT NULL`));
      const archivedIds = new Set(archivedRows.map((r) => r.lineId));
      const eligible = lineCandidates.filter((c) => !archivedIds.has(c.line.lineId));
      const chosen =
        eligible.find((c) => currentPointer && c.line.lineId === currentPointer) ||
        eligible.find((c) => ["ACTIVE", "ACTIVATED"].includes((c.line.status || "").toUpperCase())) ||
        eligible[0] ||
        null;
      if (!chosen) break; // nothing eligible to mirror
      const country = chosen.country ? chosen.country.toUpperCase() : null;
      // Atomic guarded mirror: repoint at the chosen primary and copy the
      // detail fields FROM the canonical oxio_lines row in one statement.
      // Whatever is canonical at execution time is what lands on users — a
      // stale in-memory snapshot never can. Re-checks non-archived at write
      // time (fails closed) and the mirror version taken above.
      const mirrored: any = await db.execute(sql`
        UPDATE users u SET
          oxio_line_id = l.line_id,
          oxio_phone_number = l.phone_number,
          oxio_iccid = l.iccid,
          oxio_activation_url = l.activation_url,
          oxio_activation_code = l.activation_code,
          oxio_qr_code_url = l.qr_code_url,
          oxio_line_status = l.status,
          oxio_line_country = COALESCE(${country}, u.oxio_line_country),
          oxio_line_updated_at = CURRENT_TIMESTAMP,
          oxio_last_sync_at = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
        FROM oxio_lines l
        WHERE u.id = ${user.id}
          AND u.oxio_line_updated_at IS NOT DISTINCT FROM ${mirrorVersion}::timestamp
          AND l.line_id = ${chosen.line.lineId}
          AND l.user_id = u.id
          AND l.archived_at IS NULL
        RETURNING l.phone_number AS phone_number
      `);
      const mirroredRows = Array.isArray(mirrored) ? mirrored : mirrored?.rows ?? [];
      const mirrorApplied =
        (typeof mirrored?.rowCount === "number" ? mirrored.rowCount : mirroredRows.length) > 0;
      if (mirrorApplied) {
        mirrorReconciled = true;
        // RETURNING rows can be swallowed by neon-http even on success —
        // fall back to reading the canonical row's phone.
        mirroredPhone = mirroredRows[0]?.phone_number ?? null;
        if (!mirroredPhone) {
          const [ph] = await db
            .select({ phoneNumber: oxioLines.phoneNumber })
            .from(oxioLines)
            .where(eq(oxioLines.lineId, chosen.line.lineId))
            .limit(1);
          mirroredPhone = ph?.phoneNumber ?? null;
        }
        break;
      }
      if (attempt === 2) {
        console.warn(
          `[oxio-line-refresh] user ${user.id}: repeated mirror conflicts; keeping concurrent writer's primary line`,
        );
      }
    }
  }
  return {
    upserted,
    total: remote.totalCount ?? remote.lines?.length ?? 0,
    phoneNumber: mirroredPhone,
    mirrored: mirrorReconciled,
  };
}

/**
 * Production wrapper: uses the real Dot listLines call.
 * Task #739: tests use refreshOxioLinesForUserWithFetcher directly with a
 * mock fetcher so the real DB persistence path runs with controlled carrier data.
 */
export async function refreshOxioLinesForUser(userId: string): Promise<LineRefreshResult> {
  return refreshOxioLinesForUserWithFetcher(userId, listLinesForEndUser);
}

/**
 * Task #738: map a completed foreground refresh onto a served status. Only a
 * run that reconciled a current eligible line onto the mirror counts as
 * carrier-verified ("refreshed"); anything else (zero lines returned, all
 * lines archived, mirror write lost) means the old mirror is unverified and
 * the client must show the stale-details warning.
 */
export function foregroundStatusFromRefresh(result: LineRefreshResult): "refreshed" | "failed" {
  return result.mirrored ? "refreshed" : "failed";
}

/** Data older than this is considered stale for view-triggered refreshes. */
const STALE_AFTER_MS = 15 * 60 * 1000;
/** Per-user floor between background refresh attempts (avoids hammering Dot on rapid page loads). */
const BACKGROUND_MIN_INTERVAL_MS = 60 * 1000;
/** After a FAILED refresh (bad end-user id, upstream error), back off much longer per user. */
const FAILURE_BACKOFF_MS = 15 * 60 * 1000;
/** Global cap on concurrent view-triggered refreshes per process. */
const MAX_CONCURRENT_BACKGROUND = 3;

const inFlight = new Set<string>();
const lastAttemptAt = new Map<string, number>();
const backoffUntil = new Map<string, number>();

/** Record a failure backoff both in-memory (fast path) and in the DB (cross-instance). */
async function persistBackoff(userId: string): Promise<void> {
  backoffUntil.set(userId, Date.now() + FAILURE_BACKOFF_MS);
  await db.execute(
    sql`UPDATE users SET oxio_refresh_not_before = NOW() + make_interval(secs => ${FAILURE_BACKOFF_MS / 1000}) WHERE id = ${userId}`,
  );
}

/**
 * Task #738: bounded, throttled foreground refresh used by the subscriber
 * eSIM activation payload so the QR/LPA shown always matches Dot's current
 * details (post-swap mirrors can go stale). Semantics:
 *  - "refreshed": the live fetch completed and canonical/mirror rows are
 *    current (all Task #728 fault containment + env guards ran in-path).
 *  - "skipped": throttled (a recent refresh already succeeded) or Dot is
 *    not configured / user not provisioned — mirror data is trusted as-is.
 *  - "failed": Dot was unreachable or errored — mirror data may be stale.
 *  - "timeout": the fetch exceeded the bound; it keeps running in the
 *    background (next open will see the healed mirror). Treated as stale.
 * Never throws.
 */
const FOREGROUND_SUCCESS_TTL_MS = 30 * 1000;
const FOREGROUND_FORCE_FLOOR_MS = 5 * 1000;
const FOREGROUND_FAILURE_BACKOFF_MS = 15 * 1000;

// Module-level maps for the production bounded-refresh path.
const lastForegroundSuccess = new Map<string, number>();
const lastForegroundFailure = new Map<string, number>();
// Per-user in-flight dedupe: repeated requests (incl. ?refresh=1 hammering)
// share ONE upstream sync instead of stacking overlapping Dot calls.
const foregroundInFlight = new Map<string, Promise<"refreshed" | "failed">>();

export type BoundedRefreshStatus = "refreshed" | "skipped" | "failed" | "timeout";

// ---------------------------------------------------------------------------
// Task #739: isolated state container + shared core so both the production
// bounded refresh and the injectable test variant delegate to the SAME logic.
// ---------------------------------------------------------------------------

/** Isolated state container for one call context (module-level for production,
 *  fresh per test case for tests). */
export interface ForegroundRefreshState {
  inFlight: Map<string, Promise<"refreshed" | "failed">>;
  lastSuccess: Map<string, number>;
  lastFailure: Map<string, number>;
}

export function makeForegroundRefreshState(): ForegroundRefreshState {
  return { inFlight: new Map(), lastSuccess: new Map(), lastFailure: new Map() };
}

/**
 * Shared bounded-refresh core: throttle, failure-backoff, per-user in-flight
 * dedupe, and timeout race. Both refreshUserLinesBounded (production) and
 * refreshUserLinesBoundedWithFetcher (tests) delegate here — no logic is
 * duplicated between them.
 */
async function _runBoundedRefreshCore(
  userId: string,
  opts: { force?: boolean; timeoutMs?: number },
  refreshFn: (userId: string) => Promise<LineRefreshResult>,
  state: ForegroundRefreshState,
): Promise<BoundedRefreshStatus> {
  try {
    const now = Date.now();
    const last = state.lastSuccess.get(userId) ?? 0;
    const floor = opts.force ? FOREGROUND_FORCE_FLOOR_MS : FOREGROUND_SUCCESS_TTL_MS;
    if (now - last < floor) return "skipped";
    // Failure backoff (applies even to force) so a broken upstream can't be
    // hammered by repeated dialog opens / refresh clicks.
    if (now - (state.lastFailure.get(userId) ?? 0) < FOREGROUND_FAILURE_BACKOFF_MS) return "failed";
    const timeoutMs = opts.timeoutMs ?? 8000;
    let work = state.inFlight.get(userId);
    if (!work) {
      work = refreshFn(userId)
        .then((r) => {
          const status = foregroundStatusFromRefresh(r);
          if (status === "refreshed") {
            state.lastSuccess.set(userId, Date.now());
            state.lastFailure.delete(userId);
          } else {
            // Dot answered but no current eligible line was reconciled onto
            // the mirror (zero lines / all archived / mirror write lost):
            // the old mirror is UNVERIFIED — report failed so the client
            // shows the stale-details warning, and back off retries.
            state.lastFailure.set(userId, Date.now());
            console.warn(
              `[oxio-line-refresh] foreground refresh for user ${userId}: no eligible line reconciled (upserted=${r.upserted}, total=${r.total}); mirror left unverified`,
            );
          }
          return status;
        })
        .finally(() => state.inFlight.delete(userId));
      state.inFlight.set(userId, work);
      // Swallow a late rejection when the timeout wins the race, so an
      // abandoned in-flight refresh can never surface as an unhandled rejection.
      work.catch(() => {});
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race<BoundedRefreshStatus>([
        work,
        new Promise<BoundedRefreshStatus>((resolve) => {
          timer = setTimeout(() => resolve("timeout"), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    state.lastFailure.set(userId, Date.now());
    console.warn(
      `[oxio-line-refresh] foreground refresh for user ${userId} failed: ${(err as Error).message}`,
    );
    return "failed";
  }
}

// Production state wraps the module-level maps so _runBoundedRefreshCore
// receives a typed container without any Map duplication.
const _prodRefreshState: ForegroundRefreshState = {
  inFlight: foregroundInFlight,
  lastSuccess: lastForegroundSuccess,
  lastFailure: lastForegroundFailure,
};

/**
 * Task #738: bounded, throttled foreground refresh used by the subscriber
 * eSIM activation payload so the QR/LPA shown always matches Dot's current
 * details (post-swap mirrors can go stale). Semantics:
 *  - "refreshed": the live fetch completed and canonical/mirror rows are
 *    current (all Task #728 fault containment + env guards ran in-path).
 *  - "skipped": throttled (a recent refresh already succeeded) or Dot is
 *    not configured / user not provisioned — mirror data is trusted as-is.
 *  - "failed": Dot was unreachable or errored — mirror data may be stale.
 *  - "timeout": the fetch exceeded the bound; it keeps running in the
 *    background (next open will see the healed mirror). Treated as stale.
 * Never throws. Delegates throttle/dedupe/race to _runBoundedRefreshCore.
 */
export async function refreshUserLinesBounded(
  userId: string,
  opts: { force?: boolean; timeoutMs?: number } = {},
): Promise<BoundedRefreshStatus> {
  try {
    if (!getOxioConfig().configured) return "skipped";
    if (!opts.force) {
      // Cross-instance throttle: a mirror that was written moments ago (by
      // any process) is trusted without another upstream round-trip.
      // ::int cast — neon-http misparses booleans (always false).
      const freshRes: any = await db.execute(
        sql`SELECT (oxio_line_updated_at > NOW() - make_interval(secs => ${FOREGROUND_SUCCESS_TTL_MS / 1000}))::int AS fresh
            FROM users WHERE id = ${userId}`,
      );
      const freshRows = Array.isArray(freshRes) ? freshRes : freshRes?.rows ?? [];
      if (Number(freshRows[0]?.fresh) === 1) return "skipped";
    }
    return _runBoundedRefreshCore(userId, opts, refreshOxioLinesForUser, _prodRefreshState);
  } catch (err) {
    lastForegroundFailure.set(userId, Date.now());
    console.warn(
      `[oxio-line-refresh] foreground refresh for user ${userId} failed: ${(err as Error).message}`,
    );
    return "failed";
  }
}

/**
 * Task #739: testable/injectable variant of refreshUserLinesBounded.
 * Delegates to the same _runBoundedRefreshCore as the production function —
 * no logic is duplicated. Callers supply an explicit state container (fresh
 * per test case) and a refreshFn (mock fetcher for tests).
 *
 * Skips the Dot config and DB cross-instance checks; tests control those via
 * `oxioConfigured` and by pre-seeding `state.lastSuccess`.
 */
export async function refreshUserLinesBoundedWithFetcher(
  userId: string,
  opts: { force?: boolean; timeoutMs?: number; oxioConfigured?: boolean },
  refreshFn: (userId: string) => Promise<LineRefreshResult>,
  state: ForegroundRefreshState,
): Promise<BoundedRefreshStatus> {
  if (opts.oxioConfigured === false) return "skipped";
  return _runBoundedRefreshCore(userId, opts, refreshFn, state);
}

export interface BackgroundRefreshCandidate {
  id: string;
  oxioEndUserId?: string | null;
  /** Current-env, non-archived primary line row (or null when none). */
  phoneNumber?: string | null;
  updatedAt?: Date | string | null;
}

/**
 * Fire-and-forget refresh used by User Management / CRM detail views: when
 * the served line is missing its phone number, or its data is stale, kick a
 * refresh in the background so the view has fresh values on the next load.
 * Deduped per user; never throws.
 */
export function maybeBackgroundRefreshUserLines(candidate: BackgroundRefreshCandidate): boolean {
  if (!candidate.oxioEndUserId) return false;
  if (!getOxioConfig().configured) return false;
  const updatedMs = candidate.updatedAt ? new Date(candidate.updatedAt).getTime() : NaN;
  const stale = !Number.isFinite(updatedMs) || Date.now() - updatedMs > STALE_AFTER_MS;
  if (candidate.phoneNumber && !stale) return false;
  const userId = candidate.id;
  if (inFlight.has(userId)) return false;
  if (inFlight.size >= MAX_CONCURRENT_BACKGROUND) return false;
  const now = Date.now();
  if (now < (backoffUntil.get(userId) ?? 0)) return false;
  const last = lastAttemptAt.get(userId) ?? 0;
  if (now - last < BACKGROUND_MIN_INTERVAL_MS) return false;
  inFlight.add(userId);
  lastAttemptAt.set(userId, now);
  void (async () => {
    // Cross-instance atomic claim: a conditional UPDATE on the persisted
    // "do not attempt before" stamp. Exactly one replica's UPDATE matches the
    // predicate per window — losers see zero rows and skip. This is the
    // distributed dedupe; the in-memory maps above are only a cheap fast path.
    const claim: any = await db.execute(
      sql`UPDATE users
          SET oxio_refresh_not_before = NOW() + make_interval(secs => ${BACKGROUND_MIN_INTERVAL_MS / 1000})
          WHERE id = ${userId}
            AND (oxio_refresh_not_before IS NULL OR oxio_refresh_not_before <= NOW())
          RETURNING id`,
    );
    const claimedRows = Array.isArray(claim) ? claim : claim?.rows ?? [];
    if (claimedRows.length === 0) return; // another instance holds the window, or backoff active
    const r = await refreshOxioLinesForUser(userId);
    if (r.upserted > 0) {
      console.log(
        `[oxio-line-refresh] background refresh for user ${userId}: ${r.upserted} line(s), phone ${r.phoneNumber ?? "—"}`,
      );
    }
    // A refresh that found lines but still no phone number will keep looking
    // stale on every page load — back off (persisted, so every replica honors
    // it) instead of retrying every minute.
    if (!r.phoneNumber) await persistBackoff(userId);
  })()
    .catch(async (err) => {
      console.warn(`[oxio-line-refresh] background refresh for user ${userId} failed: ${(err as Error).message}`);
      await persistBackoff(userId).catch(() => {});
    })
    .finally(() => inFlight.delete(userId));
  return true;
}
