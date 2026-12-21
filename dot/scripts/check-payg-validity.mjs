#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * Global PAYG 30-day validity check (Task #689)
 * ---------------------------------------------
 * Database-backed CI-style gate for the Global PAYG validity guarantees:
 *
 *   1. Static: the plan seed no longer stamps a century-long placeholder
 *      expiry — it uses the 30-day window (no "2126" literal).
 *   2. A user with an active line but only an active NON-PAYG subscription
 *      gets a Global PAYG subscription created with a ~30-day validity
 *      window by the backfill, and the line is linked to it.
 *   3. An active Global PAYG subscription carrying a legacy far-future
 *      expiry is restamped to activation + 30 days.
 *
 * All synthetic rows are tagged with a unique marker and removed in a
 * finally block — the check leaves no residue.
 *
 * Run: node scripts/check-payg-validity.mjs   (requires DATABASE_URL)
 * Exit code 0 = pass, 1 = any assertion failed.
 */

import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

let failures = 0;
const ok = (label) => console.log(`  ✓ ${label}`);
const fail = (label, detail) => {
  failures++;
  console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
};
const assert = (cond, label, detail) => (cond ? ok(label) : fail(label, detail));

const DAY = 24 * 60 * 60 * 1000;
const parseTs = (t) => (t ? new Date(t.replace(" ", "T") + "Z") : null);
// Mirror of the backfill's environment resolution so fixtures always land in
// the environment the backfill will actually select (works in prod too).
function currentOxioEnvironment() {
  const raw = (process.env.OXIO_BASE_URL || "").trim().toLowerCase();
  const isProd =
    (process.env.OXIO_ENV || "").toLowerCase() === "production" ||
    (!!raw && raw.includes("api.brandvno.com") && !raw.includes("staging"));
  return isProd ? "production" : "staging";
}

const isAbout30Days = (fromText, toText) => {
  const from = parseTs(fromText);
  const to = parseTs(toText);
  if (!from || !to) return false;
  const days = (to.getTime() - from.getTime()) / DAY;
  return days > 29 && days < 31.1;
};

async function main() {
  if (!databaseUrl) {
    fail("DATABASE_URL is not set");
    process.exit(1);
  }

  console.log("[1] plan seed uses the 30-day validity window");
  const seedSrc = readFileSync("server/plan-seed.ts", "utf8");
  const correctionSrc = readFileSync("server/payg-catalog-correction.ts", "utf8");
  assert(!seedSrc.includes("2126"), "plan-seed.ts contains no century-long placeholder expiry (2126)");
  assert(/VALIDITY_DAYS\s*=\s*30/.test(seedSrc), "plan-seed.ts stamps a 30-day validity window");
  assert(/name:\s*"GLOBAL PAYG"[\s\S]*general_data_amount:\s*1[\s\S]*voice_type:\s*"NoVoice"[\s\S]*voice_minutes:\s*0[\s\S]*sms_type:\s*"NoSMS"[\s\S]*sms_count:\s*0/.test(seedSrc),
    "GLOBAL PAYG seed is data-only (1 GB, 0 voice, 0 SMS)");
  assert(/name:\s*"GLOBAL PAYG"[\s\S]*generalDataAmount:\s*1[\s\S]*voiceType:\s*"NoVoice"[\s\S]*smsType:\s*"NoSMS"/.test(seedSrc),
    "GLOBAL PAYG template uses valid disabled voice and SMS types");
  assert(correctionSrc.includes("WHERE plan_identifier = '${PAYG_PLAN_IDENTIFIER}'")
      && !correctionSrc.includes("UPPER(COALESCE(name"),
    "catalog correction targets only the stable GLOBAL PAYG identifier");
  assert(correctionSrc.includes("plan_data::jsonb->>'oxioPlanId' = $1")
      && !correctionSrc.includes("UPPER(name) = 'GLOBAL PAYG'"),
    "template correction targets only the canonical OXIO plan mapping");

  const pg = await import("pg");
  const Pool = pg.default?.Pool || pg.Pool;
  const pool = new Pool({ connectionString: databaseUrl });

  const marker = `payg-check-${randomUUID().slice(0, 8)}`;
  const emailA = `${marker}-a@test.local`;
  const emailB = `${marker}-b@test.local`;
  const createdUserIds = [];
  const createdLineIds = [];

  try {
    const planRes = await pool.query(
      `SELECT id, general_data_amount, general_data_unit, voice_type, voice_minutes, sms_type, sms_count FROM plans
        WHERE plan_identifier = 'PLAN-PAYG-GLOBAL-001' OR name = 'GLOBAL PAYG'
        ORDER BY (plan_identifier = 'PLAN-PAYG-GLOBAL-001') DESC LIMIT 1`,
    );
    const paygId = planRes.rows[0]?.id;
    assert(!!paygId, "Global PAYG plan resolvable by identifier/name");
    assert(Number(planRes.rows[0]?.general_data_amount) === 1 && planRes.rows[0]?.general_data_unit === "GB",
      "existing GLOBAL PAYG catalog has 1 GB");
    assert(Number(planRes.rows[0]?.voice_minutes) === 0 && Number(planRes.rows[0]?.sms_count) === 0,
      "existing GLOBAL PAYG catalog has no voice or SMS allowance");
    assert(planRes.rows[0]?.voice_type === "NoVoice" && planRes.rows[0]?.sms_type === "NoSMS",
      "existing GLOBAL PAYG catalog marks voice and SMS unprovisioned");
    const otherPlanRes = await pool.query(`SELECT id FROM plans WHERE id <> $1 AND status = 'active' LIMIT 1`, [paygId]);
    const otherPlanId = otherPlanRes.rows[0]?.id;
    assert(!!otherPlanId, "a non-PAYG plan exists for the conflict scenario");
    if (!paygId || !otherPlanId) throw new Error("prerequisite plans missing");

    const mkUser = async (email) => {
      const r = await pool.query(
        `INSERT INTO users (id, email, name, role) VALUES (gen_random_uuid(), $1, $2, 'user') RETURNING id`,
        [email, marker],
      );
      createdUserIds.push(r.rows[0].id);
      return r.rows[0].id;
    };
    const fixtureEnv = currentOxioEnvironment();
    const mkLine = async (userId) => {
      const lineId = `${marker}-line-${createdLineIds.length}`;
      await pool.query(
        `INSERT INTO oxio_lines (user_id, oxio_end_user_id, line_id, status, oxio_environment, country_code)
         VALUES ($1, $2, $3, 'ACTIVE', $4, 'US')`,
        [userId, marker, lineId, fixtureEnv],
      );
      createdLineIds.push(lineId);
      return lineId;
    };

    // Scenario A: user with TWO active lines + active NON-PAYG subscription
    // only — must get one PAYG sub and BOTH lines linked to it.
    const userA = await mkUser(emailA);
    const lineA = await mkLine(userA);
    const lineA2 = await mkLine(userA);
    await pool.query(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, expires_at, billing_cycle_start, billing_cycle_end)
       VALUES ($1, $2, 'active', NOW(), NOW() + interval '30 days', NOW(), NOW() + interval '30 days')`,
      [userA, otherPlanId],
    );

    // Scenario B: active line + active PAYG subscription with a legacy
    // far-future placeholder expiry.
    const userB = await mkUser(emailB);
    const lineB = await mkLine(userB);
    await pool.query(
      `INSERT INTO user_subscriptions (user_id, plan_id, status, activated_at, expires_at, billing_cycle_start, billing_cycle_end)
       VALUES ($1, $2, 'active', NOW() - interval '2 days', '2126-04-01', NOW() - interval '2 days', '2126-04-01')`,
      [userB, paygId],
    );

    console.log("[2] backfill (apply, scoped to fixture users only)");
    execFileSync(
      "node",
      ["scripts/backfill-payg-global.mjs", "--apply", "--user", userA, "--user", userB],
      { stdio: "pipe" },
    );
    ok("backfill-payg-global.mjs --apply --user … ran (no writes outside fixture rows)");

    // Scenario A assertions.
    const subsA = await pool.query(
      `SELECT id, plan_id, status, activated_at::text AS a, expires_at::text AS e
         FROM user_subscriptions WHERE user_id = $1 AND status = 'active'`,
      [userA],
    );
    const paygSubA = subsA.rows.find((s) => s.plan_id === paygId);
    assert(!!paygSubA, "non-PAYG user got an active Global PAYG subscription");
    assert(subsA.rows.some((s) => s.plan_id === otherPlanId), "existing non-PAYG subscription untouched");
    assert(paygSubA && isAbout30Days(paygSubA.a, paygSubA.e), "new PAYG subscription has ~30-day validity", paygSubA && `${paygSubA.a} → ${paygSubA.e}`);
    assert(subsA.rows.filter((s) => s.plan_id === paygId).length === 1, "exactly one PAYG subscription created for the multi-line user");
    for (const [label, lid] of [["first", lineA], ["second", lineA2]]) {
      const lineRow = await pool.query(`SELECT subscription_id, plan_id FROM oxio_lines WHERE line_id = $1`, [lid]);
      assert(paygSubA && lineRow.rows[0]?.subscription_id === paygSubA.id, `${label} line linked to the Global PAYG subscription`);
      assert(lineRow.rows[0]?.plan_id === paygId, `${label} line plan_id set to the Global PAYG plan`);
    }

    // Scenario B assertions.
    const subsB = await pool.query(
      `SELECT id, activated_at::text AS a, expires_at::text AS e, billing_cycle_end::text AS bce
         FROM user_subscriptions WHERE user_id = $1 AND status = 'active' AND plan_id = $2`,
      [userB, paygId],
    );
    const subB = subsB.rows[0];
    assert(subsB.rows.length === 1, "far-future PAYG user still has exactly one active PAYG subscription");
    assert(subB && isAbout30Days(subB.a, subB.e), "far-future expiry restamped to activation + 30 days", subB && `${subB.a} → ${subB.e}`);
    assert(subB && isAbout30Days(subB.a, subB.bce), "billing_cycle_end restamped to activation + 30 days");
    const lineRowB = await pool.query(`SELECT subscription_id FROM oxio_lines WHERE line_id = $1`, [lineB]);
    assert(subB && lineRowB.rows[0]?.subscription_id === subB.id, "line linked to the restamped PAYG subscription");
  } catch (err) {
    fail("check ran to completion", err.message);
  } finally {
    try {
      if (createdLineIds.length) await pool.query(`DELETE FROM oxio_lines WHERE line_id = ANY($1)`, [createdLineIds]);
      if (createdUserIds.length) {
        await pool.query(`DELETE FROM subscription_events WHERE user_id = ANY($1)`, [createdUserIds]);
        await pool.query(`DELETE FROM user_subscriptions WHERE user_id = ANY($1)`, [createdUserIds]);
        await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [createdUserIds]);
      }
      const residue = await pool.query(
        `SELECT (SELECT COUNT(*) FROM users WHERE email LIKE $1) +
                (SELECT COUNT(*) FROM oxio_lines WHERE line_id LIKE $1) AS n`,
        [`${marker}%`],
      );
      assert(Number(residue.rows[0].n) === 0, "cleanup left zero test residue");
    } catch (err) {
      fail("cleanup succeeded", err.message);
    }
    await pool.end().catch(() => {});
  }

  if (failures > 0) {
    console.error(`\npayg-validity-check: FAIL — ${failures} assertion(s) failed.`);
    process.exit(1);
  }
  console.log("\npayg-validity-check: PASS — Global PAYG 30-day validity guarantees hold.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
