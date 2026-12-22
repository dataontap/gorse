/**
 * check-platform-digest — regression check for Task #764 (Platform Change Digests).
 *
 * Verifies, without touching real digest rows:
 *   1. ET period math: weekly periods are Mon 00:00 ET → Mon 00:00 ET, exactly
 *      7 ET days, including across the March and November DST transitions;
 *      monthly periods span the whole ET month; previous* helpers pick the
 *      period immediately before the given instant.
 *   2. Concurrent scheduler claims: N parallel claimPeriod() calls for the same
 *      period yield exactly ONE winner (DB unique-key atomic claim), so only
 *      one instance ever generates + notifies.
 *   3. Idempotent generation: generating the same period twice produces one row
 *      with a stable id (upsert, never duplicates).
 *   4. Period-bounded collection: every commit/deployment returned for a period
 *      falls inside [start, end), and two consecutive weeks share no commits
 *      (no fixed recent-history cap leaking items across periods).
 */
import { sessionPool } from "../shared/db";
import {
  weeklyPeriodContaining,
  monthlyPeriod,
  previousWeeklyPeriod,
  previousMonthlyPeriod,
  claimPeriod,
  releaseClaim,
  generateDigest,
  collectPeriodData,
  isMirrorStaleDigest,
  regenerationWouldHelp,
  regenerateStaleDigests,
  getMirrorStatus,
} from "../server/platform-digest";
import { isGithubConfigured } from "../server/github-activity";

let failures = 0;
const ok = (msg: string) => console.log(`  \u2713 ${msg}`);
const fail = (msg: string, detail?: string) => {
  failures++;
  console.log(`  \u2717 ${msg}${detail ? ` — ${detail}` : ""}`);
};
const assert = (cond: boolean, msg: string, detail?: string) => (cond ? ok(msg) : fail(msg, detail));

function etHour(d: Date): { hour: number; weekday: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    hour12: false,
    weekday: "short",
  }).formatToParts(d);
  return {
    hour: parseInt(parts.find((p) => p.type === "hour")!.value) % 24,
    weekday: parts.find((p) => p.type === "weekday")!.value,
  };
}

async function main() {
  console.log("platform-digest-check: starting");

  // ---- 1. period math ------------------------------------------------------
  console.log("\n[1] ET period math");
  // 2026 DST: starts Sun Mar 8, ends Sun Nov 1.
  for (const probe of ["2026-03-11", "2026-11-04", "2026-08-19", "2026-01-02"]) {
    const p = weeklyPeriodContaining(new Date(`${probe}T12:00:00Z`));
    const s = etHour(p.start);
    const e = etHour(p.end);
    assert(s.weekday === "Mon" && s.hour === 0, `week containing ${probe} starts Monday 00:00 ET`, `${s.weekday} ${s.hour}h`);
    assert(e.weekday === "Mon" && e.hour === 0, `week containing ${probe} ends Monday 00:00 ET`, `${e.weekday} ${e.hour}h`);
    const days = (p.end.getTime() - p.start.getTime()) / 86_400_000;
    assert(Math.abs(days - 7) <= 1 / 24 + 1e-9, `week containing ${probe} spans 7 ET days (±DST hour)`, `${days}`);
    assert(new Date(`${probe}T12:00:00Z`) >= p.start && new Date(`${probe}T12:00:00Z`) < p.end, `probe ${probe} inside its own week`);
  }
  const mar = monthlyPeriod(2026, 3);
  assert(etHour(mar.start).hour === 0 && etHour(mar.end).hour === 0, "March 2026 monthly bounds at ET midnight");
  assert(mar.start.toISOString() === "2026-03-01T05:00:00.000Z", "March 2026 starts Mar 1 00:00 EST", mar.start.toISOString());
  assert(mar.end.toISOString() === "2026-04-01T04:00:00.000Z", "March 2026 ends Apr 1 00:00 EDT (DST-aware)", mar.end.toISOString());

  const mondayNoon = new Date("2026-08-24T16:00:00Z"); // Mon Aug 24 noon ET
  const prevW = previousWeeklyPeriod(mondayNoon);
  assert(prevW.end.getTime() <= mondayNoon.getTime(), "previousWeeklyPeriod already ended");
  assert(prevW.start.toISOString() === "2026-08-17T04:00:00.000Z", "previousWeeklyPeriod(Mon Aug 24) = week of Aug 17", prevW.start.toISOString());
  const prevM = previousMonthlyPeriod(mondayNoon);
  assert(prevM.label === "July 2026", "previousMonthlyPeriod(Aug 24 2026) = July 2026", prevM.label);

  // ---- 2. concurrent claims ------------------------------------------------
  console.log("\n[2] concurrent scheduler claims (atomic, one winner)");
  const testPeriod = weeklyPeriodContaining(new Date("2019-06-05T12:00:00Z")); // far past, never real
  await sessionPool.query(`DELETE FROM platform_change_digests WHERE period_type = $1 AND period_start = $2`, [
    testPeriod.periodType,
    testPeriod.start.toISOString(),
  ]);
  const results = await Promise.all(Array.from({ length: 5 }, () => claimPeriod(testPeriod)));
  const winners = results.filter(Boolean).length;
  assert(winners === 1, "exactly one of 5 concurrent claims wins", `winners=${winners}`);
  const again = await claimPeriod(testPeriod);
  assert(again === false, "re-claim after a win is refused (fresh claim not stealable)");
  await releaseClaim(testPeriod);
  const afterRelease = await claimPeriod(testPeriod);
  assert(afterRelease === true, "claim succeeds again after releaseClaim (failed-run retry path)");
  await releaseClaim(testPeriod);

  // ---- 3. idempotent generation --------------------------------------------
  console.log("\n[3] idempotent generation (upsert, never duplicates)");
  const d1 = await generateDigest(testPeriod, { generatedBy: "manual", useAi: false });
  const d2 = await generateDigest(testPeriod, { generatedBy: "manual", useAi: false });
  assert(d1.id === d2.id, "regenerating returns the same row id", `${d1.id} vs ${d2.id}`);
  const cnt = await sessionPool.query(
    `SELECT COUNT(*)::int AS n FROM platform_change_digests WHERE period_type = $1 AND period_start = $2`,
    [testPeriod.periodType, testPeriod.start.toISOString()],
  );
  assert(cnt.rows[0].n === 1, "exactly one row for the period after two generations", `n=${cnt.rows[0].n}`);
  assert(d2.status === "complete", "generated digest status is complete", d2.status);
  assert(typeof d2.narrative === "string" && d2.narrative.length > 0, "non-AI structured narrative present (AI-unavailable fallback)");
  await sessionPool.query(`DELETE FROM platform_change_digests WHERE id = $1`, [d1.id]);
  ok("test digest row cleaned up");

  // ---- 4. period-bounded collection ----------------------------------------
  console.log("\n[4] period-bounded commit/deployment collection");
  const wA = weeklyPeriodContaining(new Date("2026-07-08T12:00:00Z"));
  const wB = weeklyPeriodContaining(new Date("2026-07-15T12:00:00Z"));
  const [dataA, dataB] = await Promise.all([collectPeriodData(wA), collectPeriodData(wB)]);
  for (const [label, w, data] of [
    ["week A", wA, dataA],
    ["week B", wB, dataB],
  ] as const) {
    const inRange = (iso: string) => {
      const t = new Date(iso).getTime();
      return t >= w.start.getTime() && t < w.end.getTime();
    };
    assert(data.commits.every((c) => inRange(c.date)), `${label}: every commit inside [start, end)`, `${data.commits.length} commits`);
    assert(data.deployments.every((d) => inRange(d.date)), `${label}: every deployment inside [start, end)`, `${data.deployments.length} deployments`);
  }
  const shasA = new Set(dataA.commits.map((c) => c.sha));
  const overlap = dataB.commits.filter((c) => shasA.has(c.sha)).length;
  assert(overlap === 0, "consecutive weeks share no commits (no cross-period leakage)", `overlap=${overlap}`);
  ok(`week A: ${dataA.commits.length} commits / ${dataA.deployments.length} deploys; week B: ${dataB.commits.length} / ${dataB.deployments.length}`);

  // ---- 5. mirror staleness classification (Task #771) -----------------------
  console.log("\n[5] mirror-stale digest classification");
  const end = "2026-08-24T04:00:00.000Z";
  // New-style digest with coverage metadata short of period end → stale.
  assert(
    isMirrorStaleDigest({ periodEnd: end, commitCount: 0, commitDataFrom: "github", commitCoverageThrough: "2026-07-21T10:00:00Z" }),
    "github digest with coverage < periodEnd is stale",
  );
  // Full coverage → not stale even with 0 commits (genuinely quiet week).
  assert(
    !isMirrorStaleDigest({ periodEnd: end, commitCount: 0, commitDataFrom: "github", commitCoverageThrough: end }),
    "github digest fully covered is not stale even with 0 commits",
  );
  // Local-git digests are never mirror-stale.
  assert(
    !isMirrorStaleDigest({ periodEnd: end, commitCount: 0, commitDataFrom: "local-git", commitCoverageThrough: null }),
    "local-git digest is never mirror-stale",
  );
  // Legacy digest (no metadata): flagged only when it shows 0 commits.
  assert(
    isMirrorStaleDigest({ periodEnd: end, commitCount: 0, commitDataFrom: null, commitCoverageThrough: null }),
    "legacy digest with 0 commits is flagged stale",
  );
  assert(
    !isMirrorStaleDigest({ periodEnd: end, commitCount: 12, commitDataFrom: null, commitCoverageThrough: null }),
    "legacy digest with commits is not flagged",
  );
  // Regeneration helps only when the mirror moved past recorded coverage.
  const staleD = { periodEnd: end, commitCount: 0, commitDataFrom: "github", commitCoverageThrough: "2026-07-21T10:00:00Z" };
  assert(regenerationWouldHelp(staleD, "2026-08-23T00:00:00Z"), "mirror past coverage → regeneration helps");
  assert(!regenerationWouldHelp(staleD, "2026-07-21T10:00:00Z"), "mirror unchanged since coverage → regeneration pointless");
  assert(!regenerationWouldHelp(staleD, null), "unknown mirror state → no regeneration");
  assert(regenerationWouldHelp({ ...staleD, commitCoverageThrough: null }, "2026-07-01T00:00:00Z"), "legacy stale digest always regenerable when mirror reachable");

  // ---- 6. generation records coverage metadata ------------------------------
  console.log("\n[6] generation records mirror coverage metadata");
  const metaPeriod = weeklyPeriodContaining(new Date("2019-06-12T12:00:00Z")); // far past, never real
  const dm = await generateDigest(metaPeriod, { generatedBy: "manual", useAi: false });
  assert(
    dm.sourceData.commitDataFrom === "github" || dm.sourceData.commitDataFrom === "local-git",
    "digest records commitDataFrom",
    String(dm.sourceData.commitDataFrom),
  );
  assert(
    dm.sourceData.commitCoverageThrough !== undefined,
    "digest records commitCoverageThrough (possibly null when mirror unreachable)",
  );
  await sessionPool.query(`DELETE FROM platform_change_digests WHERE id = $1`, [dm.id]);
  ok("metadata test digest cleaned up");

  // ---- 7. batch continuation: one-click repair covers ALL stale digests -----
  console.log("\n[7] regenerate-stale batch continuation (more stale digests than one batch)");
  if (!isGithubConfigured()) {
    ok("skipped — GitHub not configured in this environment");
  } else {
    // Seed 7 legacy-shaped stale digests (0 commits, no coverage metadata) in
    // far-past 2018 weeks that can never collide with real digests.
    const seeded: string[] = [];
    for (let i = 0; i < 7; i++) {
      const p = weeklyPeriodContaining(new Date(Date.UTC(2018, 2, 7 + i * 7, 12)));
      const r = await sessionPool.query(
        `INSERT INTO platform_change_digests
           (period_type, period_start, period_end, period_label, status, headline, source_data,
            narrative, ai_generated, generated_by, generated_at)
         VALUES ($1, $2, $3, $4, 'complete',
                 '{"deployCount":0,"commitCount":0,"mopCount":0,"retroCount":0,"alertOccurrences":0}',
                 '{"commits":[],"deployments":[],"mops":[],"retrospectives":[],"alerts":{"occurrenceCount":0,"distinctAlerts":0,"criticalCount":0}}',
                 'seed', false, 'manual', $5)
         ON CONFLICT (period_type, period_start) DO UPDATE SET headline = EXCLUDED.headline, source_data = EXCLUDED.source_data
         RETURNING id`,
        [p.periodType, p.start.toISOString(), p.end.toISOString(), p.label, new Date().toISOString()],
      );
      seeded.push(r.rows[0].id);
    }
    ok(`seeded ${seeded.length} legacy stale digests`);
    // batchSize 3 < 7 seeded → at least 3 continuation calls are needed.
    let totalRepaired = 0;
    let calls = 0;
    let lastRemaining = Infinity;
    let sawRemaining = false;
    while (calls < 20) {
      const res = await regenerateStaleDigests({ batchSize: 3, useAi: false, fresh: calls === 0 });
      calls++;
      totalRepaired += res.repaired;
      if (res.remaining > 0) sawRemaining = true;
      assert(res.remaining <= lastRemaining, `call ${calls}: remaining monotonically decreases`, `${res.remaining} > ${lastRemaining}`);
      lastRemaining = res.remaining;
      if (res.remaining === 0) break;
      if (res.repaired + res.partial === 0) {
        fail(`call ${calls}: batch made no progress`, JSON.stringify(res.results.slice(0, 3)));
        break;
      }
    }
    assert(sawRemaining, "a batch smaller than the stale set reports remaining > 0 (continuation contract)");
    assert(lastRemaining === 0, "continuing until remaining=0 repairs every actionable stale digest", `remaining=${lastRemaining} after ${calls} calls`);
    assert(totalRepaired >= seeded.length, "all seeded stale digests were fully repaired", `${totalRepaired} < ${seeded.length}`);
    assert(calls >= 3, "at least ceil(7/3)=3 batches ran", `calls=${calls}`);
    // Regenerated seeds now carry coverage metadata and are no longer stale.
    const chk = await sessionPool.query(
      `SELECT COUNT(*)::int AS n FROM platform_change_digests
        WHERE id = ANY($1) AND source_data->>'commitCoverageThrough' IS NOT NULL`,
      [seeded],
    );
    assert(chk.rows[0].n === seeded.length, "regenerated digests record coverage metadata (no longer flagged)", `n=${chk.rows[0].n}`);
    await sessionPool.query(`DELETE FROM platform_change_digests WHERE id = ANY($1)`, [seeded]);
    ok("seeded digests cleaned up");

    // ---- 8. partial repair: mirror advanced past old coverage but ends before
    // periodEnd — the digest must NOT be reported as repaired, and the
    // response must show it as pending mirror catch-up (not silently done).
    console.log("\n[8] partial repair stays flagged (mirror behind period end)");
    // Anchor on the LIVE mirror tip so the scenario is always "mirror advanced
    // past old coverage but still ends before periodEnd": the seeded digest's
    // week is chosen to end after the tip, old coverage well before it, and
    // the simulated regeneration lands coverage exactly at the tip.
    const mirrorNow = await getMirrorStatus();
    if (!mirrorNow.latestCommitDate) throw new Error("mirror tip unavailable for partial-repair test");
    const tipMs = new Date(mirrorNow.latestCommitDate).getTime();
    const pp = weeklyPeriodContaining(new Date(tipMs + 10 * 86_400_000)); // week ending after the tip
    const oldCoverage = new Date(tipMs - 20 * 86_400_000).toISOString();
    const midCoverage = new Date(mirrorNow.latestCommitDate).toISOString(); // == tip, still < periodEnd
    const seedRes = await sessionPool.query(
      `INSERT INTO platform_change_digests
         (period_type, period_start, period_end, period_label, status, headline, source_data,
          narrative, ai_generated, generated_by, generated_at)
       VALUES ($1, $2, $3, $4, 'complete',
               '{"deployCount":0,"commitCount":0,"mopCount":0,"retroCount":0,"alertOccurrences":0}',
               $5, 'seed', false, 'manual', $6)
       ON CONFLICT (period_type, period_start) DO UPDATE SET headline = EXCLUDED.headline, source_data = EXCLUDED.source_data
       RETURNING id`,
      [
        pp.periodType,
        pp.start.toISOString(),
        pp.end.toISOString(),
        pp.label,
        JSON.stringify({ commits: [], deployments: [], mops: [], retrospectives: [], alerts: { occurrenceCount: 0, distinctAlerts: 0, criticalCount: 0 }, commitDataFrom: "github", mirrorLatestCommitAt: oldCoverage, commitCoverageThrough: oldCoverage }),
        new Date().toISOString(),
      ],
    );
    const partialId = seedRes.rows[0].id;
    // Deterministic generator seam: simulates a github-sourced regeneration
    // where the (caught-up-so-far) mirror still ends before periodEnd.
    const fakeGenerate = async (period: { periodType: string; start: Date; end: Date; label: string }) => {
      const sourceData = { commits: [], deployments: [], mops: [], retrospectives: [], alerts: { occurrenceCount: 0, distinctAlerts: 0, criticalCount: 0 }, commitDataFrom: "github", mirrorLatestCommitAt: midCoverage, commitCoverageThrough: midCoverage };
      const upd = await sessionPool.query(
        `UPDATE platform_change_digests SET source_data = $2, generated_at = $3 WHERE id = $1 RETURNING *`,
        [partialId, JSON.stringify(sourceData), new Date().toISOString()],
      );
      const r = upd.rows[0];
      return {
        id: r.id, periodType: r.period_type, periodStart: r.period_start, periodEnd: r.period_end,
        periodLabel: r.period_label, status: r.status,
        headline: typeof r.headline === "string" ? JSON.parse(r.headline) : r.headline,
        sourceData, narrative: r.narrative, aiGenerated: false, generatedBy: r.generated_by, generatedAt: r.generated_at,
      } as any;
    };
    const partialRes = await regenerateStaleDigests({ batchSize: 50, useAi: false, fresh: false, generate: fakeGenerate as any });
    const mine = partialRes.results.find((r) => r.id === partialId);
    assert(!!mine && mine.action === "partial", "coverage short of periodEnd is reported as partial, not repaired", JSON.stringify(mine));
    assert(partialRes.repaired === 0, "partial refresh is never counted as repaired", `repaired=${partialRes.repaired}`);
    assert(partialRes.pendingMirrorCatchup >= 1, "still-flagged digest is reported as pending mirror catch-up", `pending=${partialRes.pendingMirrorCatchup}`);
    assert(partialRes.remaining === 0, "digest awaiting the mirror is NOT in remaining (no infinite continuation)", `remaining=${partialRes.remaining}`);
    // And it must still classify as stale for the list UI.
    assert(
      isMirrorStaleDigest({ periodEnd: pp.end.toISOString(), commitCount: 0, commitDataFrom: "github", commitCoverageThrough: midCoverage }),
      "partially refreshed digest still classifies as mirror-stale",
    );
    await sessionPool.query(`DELETE FROM platform_change_digests WHERE id = $1`, [partialId]);
    ok("partial-repair test digest cleaned up");
  }

  console.log("");
  if (failures > 0) {
    console.log(`platform-digest-check: FAILED (${failures} assertion${failures === 1 ? "" : "s"})`);
    process.exit(1);
  }
  console.log("platform-digest-check: PASS");
  process.exit(0);
}

main().catch((err) => {
  console.error("platform-digest-check: ERROR", err);
  process.exit(1);
});
