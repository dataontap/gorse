/**
 * Regression test for Task #655: archived / stale-environment OXIO line
 * credentials must never surface as the active line or block activation.
 *
 * Seeds a throwaway user with three oxio_lines rows:
 *   1. an ARCHIVED row (current env)     -> never displayed, never blocks
 *   2. a stale-env row (other env)       -> never displayed, never blocks
 *   3. a legacy NULL-env row             -> never blocks the create guard
 * and denormalized user fields pointing at the archived line.
 *
 * Asserts:
 *   - getEnvSafeUserLineFields blanks fields backed by an archived row
 *   - the create-line 409 guard predicate matches no row (activation unblocked)
 *   - after repointing user fields at a current-env active row, fields are served
 *   - archiveStaleLineCredentials archives stale rows + clears user fields
 *
 * Run: npx tsx scripts/test-line-env-gating.ts
 */
import { db } from "../shared/db";
import { users, oxioLines } from "../shared/schema";
import { eq, and, isNull, sql } from "drizzle-orm";
import { getEnvSafeUserLineFields } from "../server/oxio-line-fields";
import { archiveStaleLineCredentials } from "../server/oxio-provisioning";
import { getOxioConfig } from "../server/oxio-client";

const EMAIL = "env-gating-test@oxio.local"; // *.local => excluded from backfills
let failures = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : ` — ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

async function cleanup(userId?: string) {
  if (userId) {
    await db.delete(oxioLines).where(eq(oxioLines.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
  }
}

(async () => {
  const cfg = getOxioConfig();
  const otherEnv = cfg.environment === "production" ? "staging" : "production";

  // -- seed ------------------------------------------------------------------
  const [old] = await db.select({ id: users.id }).from(users).where(eq(users.email, EMAIL));
  await cleanup(old?.id);
  await db.insert(users).values({
    email: EMAIL,
    name: "[DEMO] Env Gating Test",
    role: "user",
  } as any);
  const [u0] = await db.select().from(users).where(eq(users.email, EMAIL));
  const uid = u0.id;
  const mk = (suffix: string, env: string | null, archived: boolean) =>
    db.insert(oxioLines).values({
      userId: uid,
      oxioEndUserId: "test-end-user",
      lineId: `test-line-${suffix}-${uid.slice(0, 8)}`,
      countryCode: "US",
      phoneNumber: `+1555000${suffix}`,
      iccid: `8910000000000000${suffix}F`,
      activationCode: `1$test.smdp$TEST${suffix}`,
      status: "INITIATING",
      ...(env ? { oxioEnvironment: env } : {}),
      ...(archived ? { archivedAt: sql`CURRENT_TIMESTAMP`, archiveReason: "test archive" } : {}),
    });
  await mk("0001", cfg.environment, true); // archived, current env
  await mk("0002", otherEnv, false); // stale env, not archived
  await mk("0003", null, false); // legacy NULL env, not archived
  const archivedLineId = `test-line-0001-${uid.slice(0, 8)}`;

  // user fields point at the ARCHIVED line
  await db
    .update(users)
    .set({
      oxioLineId: archivedLineId,
      oxioPhoneNumber: "+15550000001",
      oxioIccid: "89100000000000000001F",
      oxioActivationCode: "1$test.smdp$TEST0001",
      oxioLineStatus: "INITIATING",
    })
    .where(eq(users.id, uid));

  try {
    // -- 1. env-safe fields blank when backed by an archived row -------------
    let [u] = await db.select().from(users).where(eq(users.id, uid));
    let safe = await getEnvSafeUserLineFields(u);
    check("archived-backed user fields are blanked", safe.lineId === null && safe.phoneNumber === null, safe);

    // -- 2. create-line 409 guard: no blocking row ----------------------------
    const blocking = await db.query.oxioLines.findFirst({
      where: (t, { eq: e, and: a, isNull: n }) =>
        a(e(t.userId, uid), n(t.archivedAt), e(t.oxioEnvironment, cfg.environment)),
    });
    check("archived/stale/NULL-env rows do not 409-block activation", !blocking, blocking?.lineId);

    // -- 3. current-env active row IS served and DOES block -------------------
    await mk("0004", cfg.environment, false);
    const activeLineId = `test-line-0004-${uid.slice(0, 8)}`;
    await db
      .update(users)
      .set({ oxioLineId: activeLineId, oxioPhoneNumber: "+15550000004", oxioIccid: "89100000000000000004F" })
      .where(eq(users.id, uid));
    [u] = await db.select().from(users).where(eq(users.id, uid));
    safe = await getEnvSafeUserLineFields(u);
    check("current-env active line fields are served", safe.lineId === activeLineId && safe.phoneNumber === "+15550000004", safe);
    const blocking2 = await db.query.oxioLines.findFirst({
      where: (t, { eq: e, and: a, isNull: n }) =>
        a(e(t.userId, uid), n(t.archivedAt), e(t.oxioEnvironment, cfg.environment)),
    });
    check("current-env active line blocks duplicate activation", blocking2?.lineId === activeLineId, blocking2?.lineId);

    // -- 4. stale-env fields also blanked -------------------------------------
    const staleLineId = `test-line-0002-${uid.slice(0, 8)}`;
    await db.update(users).set({ oxioLineId: staleLineId }).where(eq(users.id, uid));
    [u] = await db.select().from(users).where(eq(users.id, uid));
    safe = await getEnvSafeUserLineFields(u);
    check("other-environment line fields are blanked", safe.lineId === null, safe);

    // -- 4b. legacy NULL-env backing row is stale by policy --------------------
    const nullEnvLineId = `test-line-0003-${uid.slice(0, 8)}`;
    await db.update(users).set({ oxioLineId: nullEnvLineId }).where(eq(users.id, uid));
    [u] = await db.select().from(users).where(eq(users.id, uid));
    safe = await getEnvSafeUserLineFields(u);
    check("legacy NULL-environment line fields are blanked", safe.lineId === null, safe);

    // -- 4c. missing backing row is stale by policy (fail closed) --------------
    await db.update(users).set({ oxioLineId: "test-line-missing-row" }).where(eq(users.id, uid));
    [u] = await db.select().from(users).where(eq(users.id, uid));
    safe = await getEnvSafeUserLineFields(u);
    check("missing backing row fields are blanked (fail closed)", safe.lineId === null, safe);

    // -- 5. archiveStaleLineCredentials archives stale rows + clears fields ---
    const res = await archiveStaleLineCredentials(uid, "test run");
    check("archiveStaleLineCredentials archives stale rows", res.archivedLines >= 2, res);
    check("archiveStaleLineCredentials clears stale user fields", res.clearedUserFields === true, res);
    const [remaining] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(oxioLines)
      .where(and(eq(oxioLines.userId, uid), isNull(oxioLines.archivedAt)));
    check("only current-env rows remain unarchived", remaining.n === 1, remaining);
  } finally {
    await cleanup(uid);
  }

  console.log(failures === 0 ? "\nline-env-gating: PASS" : `\nline-env-gating: FAIL (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
})().catch(async (e) => {
  console.error(e);
  process.exit(1);
});
