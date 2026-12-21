// Task #680 regression check — NPS/CSAT feedback must never be lost to a
// missing/stale brand reference.
//
// Verifies, directly against the storage layer (same code the routes call):
//   1. createNpsResponse / createCsatResponse with brandId: null succeed and
//      store a true SQL NULL (neon-http would coerce a param-null varchar to
//      "" and violate the FK if the key were passed through).
//   2. createNpsResponse / createCsatResponse with a stale brandId (no such
//      brand row) succeed via the FK-violation fallback and store NULL.
//   3. resolveUserBrandId returns null (not the stale id) when the plan's
//      brand row does not exist.
//
// Run: npx tsx scripts/check-feedback-brand-fallback.ts
import { createNpsResponse, createCsatResponse, resolveUserBrandId } from "../server/storage";
import { sessionPool } from "@shared/db";

const STALE_BRAND_ID = "task680-stale-brand-0000";
const MARKER = `task680-check-${Date.now()}`;

let failures = 0;
function check(label: string, ok: boolean, extra?: unknown) {
  if (ok) {
    console.log(`  ✓ ${label}`);
  } else {
    failures++;
    console.error(`  ✗ ${label}`, extra ?? "");
  }
}

(async () => {
  const c = await sessionPool.connect();
  try {
    const { rows: userRows } = await c.query(`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`);
    const userId: string | undefined = userRows[0]?.id;
    check("found a user to attribute feedback to", !!userId);
    if (!userId) process.exit(1);

    const staleBrand = await c.query(`SELECT 1 FROM brands WHERE id = $1`, [STALE_BRAND_ID]);
    check("stale brand id is genuinely absent from brands", staleBrand.rowCount === 0);

    // 1) explicit null brandId (what the routes send when no brand resolves)
    await createNpsResponse({ score: 9, comment: MARKER, respondentId: userId, brandId: null } as any);
    await createCsatResponse({ score: 5, comment: MARKER, respondentId: userId, brandId: null } as any);

    // 2) stale brandId (brand row deleted between resolution and insert)
    await createNpsResponse({ score: 8, comment: MARKER, respondentId: userId, brandId: STALE_BRAND_ID } as any);
    await createCsatResponse({ score: 4, comment: MARKER, respondentId: userId, brandId: STALE_BRAND_ID } as any);

    const nps = await c.query(
      `SELECT brand_id, respondent_id FROM nps_responses WHERE comment = $1`, [MARKER]);
    const csat = await c.query(
      `SELECT brand_id, respondent_id FROM csat_responses WHERE comment = $1`, [MARKER]);
    check("both NPS inserts succeeded", nps.rowCount === 2, nps.rows);
    check("both CSAT inserts succeeded", csat.rowCount === 2, csat.rows);
    check("all NPS brand_id are true NULL", nps.rows.every((r) => r.brand_id === null), nps.rows);
    check("all CSAT brand_id are true NULL", csat.rows.every((r) => r.brand_id === null), csat.rows);
    check("NPS respondent attribution kept", nps.rows.every((r) => r.respondent_id === userId));
    check("CSAT respondent attribution kept", csat.rows.every((r) => r.respondent_id === userId));

    // 3) resolveUserBrandId never returns a brand id that doesn't exist.
    const resolved = await resolveUserBrandId(userId);
    if (resolved !== null) {
      const exists = await c.query(`SELECT 1 FROM brands WHERE id = $1`, [resolved]);
      check("resolveUserBrandId only returns an existing brand", exists.rowCount === 1, resolved);
    } else {
      check("resolveUserBrandId returned null (no verified brand)", true);
    }
  } finally {
    await c.query(`DELETE FROM nps_responses WHERE comment = $1`, [MARKER]);
    await c.query(`DELETE FROM csat_responses WHERE comment = $1`, [MARKER]);
    c.release();
  }

  if (failures > 0) {
    console.error(`feedback-brand-fallback: FAIL — ${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log("feedback-brand-fallback: PASS — feedback survives missing/stale brand references.");
  process.exit(0);
})().catch((err) => {
  console.error("feedback-brand-fallback: FAIL —", err?.message || err);
  process.exit(1);
});
