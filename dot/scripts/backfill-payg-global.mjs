#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * Backfill Global PAYG subscriptions onto active lines (Task #689)
 * ----------------------------------------------------------------
 * Every existing active eSIM line (oxio_lines: not archived, tagged with the
 * CURRENT OXIO environment, status ACTIVE/ACTIVATED) must be tied to an
 * active subscription. This script:
 *
 *   1. Resolves the GLOBAL PAYG plan by its seeded plan identifier
 *      (PLAN-PAYG-GLOBAL-001) or by name ("GLOBAL PAYG") — never a hardcoded
 *      UUID, so it stays correct if Task #688 changes the plan's ID.
 *   2. For each qualifying line whose user has NO active subscription:
 *      creates an ACTIVE Global PAYG subscription with a real 30-day validity
 *      window (activated_at = now, expires_at / billing_cycle_end = now+30d)
 *      plus an audit subscription_events row.
 *   3. For the user's active subscription (existing or newly created) that is
 *      on the Global PAYG plan but missing expires_at, stamps the 30-day
 *      window from its activation time.
 *   4. Links the line's subscription_id / plan_id to the user's active
 *      subscription.
 *
 * Users who already hold an active subscription are never given a second one.
 * Archived lines and lines from the other OXIO environment are never touched.
 * The script is idempotent: re-running it finds nothing left to change.
 *
 * Usage
 * =====
 *     node scripts/backfill-payg-global.mjs            # dry run (default)
 *     node scripts/backfill-payg-global.mjs --apply    # write changes
 *     node scripts/backfill-payg-global.mjs --help
 *
 * Exit codes
 *   0  Success (with or without writes).
 *   1  CLI / config / validation error.
 *   2  Database error.
 */

const VALIDITY_DAYS = 30;

function parseArgs(argv) {
  const args = { apply: false, help: false, users: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--apply":
        args.apply = true;
        break;
      // Restrict to specific user id(s). Used by check-payg-validity.mjs so
      // the validation gate only ever writes to its own fixture rows.
      case "--user":
        if (!argv[i + 1]) {
          console.error("--user requires a user id argument");
          process.exit(1);
        }
        args.users.push(argv[++i]);
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        console.error(`Unknown argument: ${a}`);
        process.exit(1);
    }
  }
  return args;
}

// Mirror of server/oxio-client.ts getOxioConfig() environment resolution.
function currentOxioEnvironment() {
  const raw = (process.env.OXIO_BASE_URL || "").trim().toLowerCase();
  const isProd =
    (process.env.OXIO_ENV || "").toLowerCase() === "production" ||
    (!!raw && raw.includes("api.brandvno.com") && !raw.includes("staging"));
  return isProd ? "production" : "staging";
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("See the header of scripts/backfill-payg-global.mjs for usage.");
    return;
  }
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set; cannot connect to the database.");
    process.exit(1);
  }

  const env = currentOxioEnvironment();
  console.log(`[backfill-payg] Current OXIO environment: ${env}${args.apply ? " (APPLY)" : " (dry run)"}`);

  const pg = await import("pg");
  const Pool = pg.default?.Pool || pg.Pool;
  const pool = new Pool({ connectionString: databaseUrl });

  let created = 0;
  let stamped = 0;
  let linked = 0;
  let skippedExistingSub = 0;

  try {
    // 1. Resolve the Global PAYG plan by identifier or name (never UUID).
    const planRes = await pool.query(
      `SELECT id, name, plan_identifier
         FROM plans
        WHERE plan_identifier = 'PLAN-PAYG-GLOBAL-001' OR name = 'GLOBAL PAYG'
        ORDER BY (plan_identifier = 'PLAN-PAYG-GLOBAL-001') DESC, created_at ASC NULLS LAST
        LIMIT 1`,
    );
    if (planRes.rows.length === 0) {
      console.error("[backfill-payg] GLOBAL PAYG plan not found (identifier PLAN-PAYG-GLOBAL-001 / name GLOBAL PAYG).");
      process.exit(1);
    }
    const paygPlan = planRes.rows[0];
    console.log(`[backfill-payg] Global PAYG plan: ${paygPlan.id} (${paygPlan.plan_identifier || paygPlan.name})`);

    // 2. EVERY active line in the current environment (a user can hold more
    // than one line; all of them must end up linked).
    const userFilter = args.users.length ? ` AND user_id = ANY($2)` : "";
    const lineParams = args.users.length ? [env, args.users] : [env];
    const lineRes = await pool.query(
      `SELECT id, user_id, line_id, plan_id, subscription_id, status
         FROM oxio_lines
        WHERE archived_at IS NULL
          -- Legacy rows created before env-tagging have NULL oxio_environment;
          -- they were all created against staging, so they count as
          -- current-env ONLY when the deployment targets staging.
          -- Other-environment lines are never touched.
          AND (oxio_environment = $1 OR ($1 = 'staging' AND oxio_environment IS NULL))
          AND UPPER(COALESCE(status, '')) IN ('ACTIVE', 'ACTIVATED')${userFilter}
        ORDER BY user_id, created_at DESC NULLS LAST`,
      lineParams,
    );
    console.log(`[backfill-payg] Found ${lineRes.rows.length} active line(s)${args.users.length ? ` (restricted to ${args.users.length} user(s))` : ""}.`);

    // One PAYG subscription per user, shared across all of that user's lines.
    const subByUser = new Map();

    for (const line of lineRes.rows) {
      // The user's active GLOBAL PAYG subscription. Every active line must be
      // tied to Global PAYG specifically — an active subscription on ANOTHER
      // plan does not satisfy the requirement and never blocks creation (the
      // partial unique index is per (user, plan), so both can coexist).
      let sub = subByUser.get(line.user_id) ?? null;
      let firstVisit = !subByUser.has(line.user_id);
      if (firstVisit) {
        const subRes = await pool.query(
          `SELECT id, plan_id, activated_at::text AS activated_at_text, expires_at::text AS expires_at_text,
                  (expires_at IS NULL OR activated_at IS NULL
                   OR expires_at > activated_at + make_interval(days => $3 + 1)) AS needs_stamp
             FROM user_subscriptions
            WHERE user_id = $1 AND status = 'active' AND plan_id = $2
            ORDER BY id DESC
            LIMIT 1`,
          [line.user_id, paygPlan.id, VALIDITY_DAYS],
        );
        sub = subRes.rows[0] || null;
      }

      if (!sub && firstVisit) {
        console.log(`  [create] user=${line.user_id} line=${line.line_id}: new active Global PAYG subscription (+${VALIDITY_DAYS}d validity)`);
        created++;
        if (args.apply) {
          const ins = await pool.query(
            `INSERT INTO user_subscriptions
               (user_id, plan_id, status, activated_at, expires_at, billing_cycle_start, billing_cycle_end, auto_renew)
             VALUES ($1, $2, 'active', NOW(), NOW() + make_interval(days => $3),
                     NOW(), NOW() + make_interval(days => $3), true)
             RETURNING id, plan_id, activated_at::text AS activated_at_text, expires_at::text AS expires_at_text`,
            [line.user_id, paygPlan.id, VALIDITY_DAYS],
          );
          sub = ins.rows[0];
          await pool.query(
            `INSERT INTO subscription_events
               (subscription_id, user_id, event_type, from_state, to_state, actor_id, actor_role, metadata)
             VALUES ($1, $2, 'activated', NULL, 'active', $2, 'system',
                     jsonb_build_object('backfill', 'task-689', 'planId', $3::text,
                                        'validityDays', $4::int, 'lineId', $5::text))`,
            [sub.id, line.user_id, paygPlan.id, VALIDITY_DAYS, line.line_id],
          );
        }
      } else if (sub && firstVisit) {
        skippedExistingSub++;
        // 3. Existing active Global PAYG sub missing its validity window, or
        // carrying a legacy far-future placeholder expiry — restamp to
        // activation + 30 days.
        if (sub.needs_stamp) {
          console.log(`  [stamp]  user=${line.user_id} sub=${sub.id}: set ${VALIDITY_DAYS}d validity from activation`);
          stamped++;
          if (args.apply) {
            await pool.query(
              `UPDATE user_subscriptions
                  SET activated_at = COALESCE(activated_at, NOW()),
                      expires_at = COALESCE(activated_at, NOW()) + make_interval(days => $2),
                      billing_cycle_start = COALESCE(billing_cycle_start, activated_at, NOW()),
                      billing_cycle_end = COALESCE(activated_at, NOW()) + make_interval(days => $2),
                      updated_at = NOW()
                WHERE id = $1`,
              [sub.id, VALIDITY_DAYS],
            );
          }
        }
      }
      subByUser.set(line.user_id, sub);

      // 4. Link the line to the subscription/plan.
      const targetSubId = sub ? sub.id : null; // dry-run create → unknown id
      const targetPlanId = sub ? sub.plan_id : paygPlan.id;
      const needsLink =
        (targetSubId !== null && line.subscription_id !== targetSubId) ||
        (line.plan_id || null) !== targetPlanId ||
        (targetSubId === null && !args.apply); // would link after create
      if (needsLink) {
        console.log(`  [link]   line=${line.line_id}: subscription_id=${targetSubId ?? "(new)"} plan_id=${targetPlanId}`);
        linked++;
        if (args.apply && targetSubId !== null) {
          await pool.query(
            `UPDATE oxio_lines SET subscription_id = $1, plan_id = $2, updated_at = NOW() WHERE id = $3`,
            [targetSubId, targetPlanId, line.id],
          );
        }
      }
    }

    console.log(
      `\n[backfill-payg] Subscriptions ${args.apply ? "created" : "would create"}=${created}, ` +
        `validity ${args.apply ? "stamped" : "would stamp"}=${stamped}, ` +
        `lines ${args.apply ? "linked" : "would link"}=${linked}, ` +
        `users with existing active sub=${skippedExistingSub}`,
    );
    if (!args.apply) {
      console.log("[backfill-payg] Dry run only — no rows were written. Re-run with --apply to persist.");
    }
  } catch (err) {
    console.error("[backfill-payg] Database error:", err.message);
    await pool.end().catch(() => {});
    process.exit(2);
  }

  await pool.end().catch(() => {});
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
