// Clerk identity migration / reconciliation (operator CLI).
//
// Prepares the EXISTING application population for the managed Clerk sign-in
// without recreating application users, roles, grants, subscriptions or
// carrier resources. It only writes two things, both idempotent and scoped to
// one identity store (issuer):
//
//   1. --apply-schema  the auth_identities / auth_signin_cohort tables and the
//                      brand-workspace prerequisites they reference (the same
//                      idempotent startup DDL the server runs when automatic
//                      jobs are not paused; environments with
//                      APP_SKIP_AUTOMATIC_JOBS=1 never run it on boot).
//   2. --apply         enrol every eligible, enabled account into the sign-in
//                      cohort for THIS environment's issuer. A cohort entry is
//                      what lets a verified Clerk sign-in with the exact same
//                      email claim the existing account exactly once
//                      (server/clerk-auth.ts linkVerifiedIdentity). Nothing is
//                      precreated in Clerk and no password is ever assigned.
//
// Without --apply / --apply-schema the run is a dry run: it prints counts and
// a conflict report and changes nothing. Re-running is safe: enrolment is an
// upsert that never touches claimed entries, so a partially completed run is
// simply resumed.
//
// Eligibility (explicit legacy population):
//   * users.enabled = true            (disabled accounts are never enrolled —
//                                      they stay refused; rollback never
//                                      reactivates them)
//   * a syntactically plausible email
//   * the lower-cased email is unique (case collisions are CONFLICTS and are
//     excluded until an operator resolves them)
//   * not a demo / system account (unless --include-demo)
//
// Usage (run inside the target runtime, never from a task workspace against
// production):
//   npx tsx scripts/clerk-identity-migration.ts                      # dry run
//   npx tsx scripts/clerk-identity-migration.ts --apply-schema
//   npx tsx scripts/clerk-identity-migration.ts --apply [--emails a@x,b@y]
//   npx tsx scripts/clerk-identity-migration.ts --status owner@x     # one account
//   Flags: --issuer <url> --actor <label> --include-demo --json --verbose
//          --confirm-production (required for --apply on a production issuer)

import { hostname } from "node:os";
import { sessionPool } from "@shared/db";
import { CLERK_AUTH_DDL } from "../server/clerk-auth-ddl";
import { BRAND_WORKSPACE_DDL } from "../server/brand-workspace-access";
import { clerkIssuer, clerkInstanceType, enrolSigninCohort, getSigninAccessStatus } from "../server/clerk-auth";
import { DEMO_OWNER_EMAIL } from "../server/special-access";
import { DEMO_EMAIL_DOMAIN } from "../server/demo-kpi-seed";

type Flags = {
  apply: boolean;
  applySchema: boolean;
  includeDemo: boolean;
  json: boolean;
  verbose: boolean;
  confirmProduction: boolean;
  issuer?: string;
  actor?: string;
  emails?: Set<string>;
  status?: string;
};

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { apply: false, applySchema: false, includeDemo: false, json: false, verbose: false, confirmProduction: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const v = argv[++i];
      if (!v || v.startsWith("--")) throw new Error(`${arg} requires a value`);
      return v;
    };
    switch (arg) {
      case "--apply": flags.apply = true; break;
      case "--apply-schema": flags.applySchema = true; break;
      case "--include-demo": flags.includeDemo = true; break;
      case "--json": flags.json = true; break;
      case "--verbose": flags.verbose = true; break;
      case "--confirm-production": flags.confirmProduction = true; break;
      case "--issuer": flags.issuer = next(); break;
      case "--actor": flags.actor = next(); break;
      case "--status": flags.status = next().toLowerCase().trim(); break;
      case "--emails":
        flags.emails = new Set(next().split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
        break;
      case "--help": case "-h":
        console.log(readUsage());
        process.exit(0);
      default:
        throw new Error(`Unknown flag ${arg} (see --help)`);
    }
  }
  return flags;
}

function readUsage(): string {
  return `clerk-identity-migration — dry run by default.
  --apply-schema        apply the idempotent auth DDL (required where APP_SKIP_AUTOMATIC_JOBS=1)
  --apply               enrol the eligible population into the sign-in cohort for this issuer
  --emails a@x,b@y      restrict --apply / the report to these accounts
  --status <email>      print the sign-in access status of one account and exit
  --issuer <url>        override the issuer (default: derived from CLERK_PUBLISHABLE_KEY)
  --actor <label>       enrolled_by label (default: migration:<hostname>)
  --include-demo        also enrol demo/system accounts (excluded by default)
  --confirm-production  acknowledge an --apply against a production identity store
  --json                machine-readable summary
  --verbose             list eligible accounts by id (never emails) in the report`;
}

const isDemoEmail = (emailLower: string, name: string | null) =>
  emailLower === DEMO_OWNER_EMAIL.toLowerCase() ||
  emailLower.endsWith(".local") ||
  emailLower.endsWith(`@${DEMO_EMAIL_DOMAIN.toLowerCase()}`) ||
  (name ?? "").startsWith("[DEMO]");

const plausibleEmail = (emailLower: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailLower);

type UserRow = { id: string; email: string; name: string | null; role: string; enabled: boolean };

async function tableExists(name: string): Promise<boolean> {
  const r = await sessionPool.query(`SELECT to_regclass($1) AS oid`, [name]);
  return r.rows[0]?.oid != null;
}
async function columnExists(table: string, column: string): Promise<boolean> {
  const r = await sessionPool.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2`,
    [table, column],
  );
  return r.rows.length > 0;
}

async function schemaPreflight() {
  return {
    auth_identities: await tableExists("auth_identities"),
    auth_signin_cohort: await tableExists("auth_signin_cohort"),
    brand_admin_assignments: await tableExists("brand_admin_assignments"),
    invites_brand_id: await columnExists("invites", "brand_id"),
  };
}

async function applySchema() {
  // Both sets are CREATE ... IF NOT EXISTS / ADD COLUMN IF NOT EXISTS.
  for (const stmt of [...BRAND_WORKSPACE_DDL, ...CLERK_AUTH_DDL]) await sessionPool.query(stmt);
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const issuer = flags.issuer ?? clerkIssuer();
  const instance = flags.issuer ? "override" : clerkInstanceType();
  const actor = flags.actor ?? `migration:${hostname()}`;
  const log = (line: string) => { if (!flags.json) console.log(line); };

  log(`clerk-identity-migration`);
  log(`  issuer:    ${issuer} (${instance} identity store)`);
  log(`  database:  ${(await sessionPool.query(`SELECT current_database() AS db`)).rows[0].db}`);
  log(`  mode:      ${flags.apply ? "APPLY (cohort enrolment)" : flags.applySchema ? "APPLY SCHEMA ONLY" : "dry run"}`);

  if (flags.apply && instance === "production" && !flags.confirmProduction) {
    throw new Error("Refusing --apply against a production identity store without --confirm-production (run inside the approved production runtime).");
  }

  let schema = await schemaPreflight();
  if (flags.applySchema) {
    await applySchema();
    schema = await schemaPreflight();
    log(`  schema:    applied idempotent auth + brand-workspace DDL`);
  }
  const schemaReady = Object.values(schema).every(Boolean);
  log(`  schema:    ${schemaReady ? "ready" : "MISSING " + Object.entries(schema).filter(([, ok]) => !ok).map(([k]) => k).join(", ") + " (run with --apply-schema)"}`);

  if (flags.status) {
    if (!schemaReady) throw new Error("schema not ready");
    const u = await sessionPool.query<UserRow>(`SELECT id, email, name, role, enabled FROM users WHERE lower(email)=$1`, [flags.status]);
    if (!u.rows.length) { console.log(JSON.stringify({ email: flags.status, found: false }, null, 2)); return; }
    const out = [];
    for (const row of u.rows) {
      out.push({ userId: row.id, role: row.role, enabled: row.enabled, ...(await getSigninAccessStatus(issuer, row.id)) });
    }
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  // ---- population census -------------------------------------------------
  const all = (await sessionPool.query<UserRow>(`SELECT id, email, name, role, enabled FROM users ORDER BY created_at ASC`)).rows;
  const byLower = new Map<string, UserRow[]>();
  for (const u of all) {
    const key = (u.email ?? "").toLowerCase().trim();
    byLower.set(key, [...(byLower.get(key) ?? []), u]);
  }
  const collisions = [...byLower.entries()].filter(([, rows]) => rows.length > 1);
  const collidingIds = new Set(collisions.flatMap(([, rows]) => rows.map((r) => r.id)));

  const malformed: UserRow[] = [];
  const demo: UserRow[] = [];
  const disabled: UserRow[] = [];
  const eligible: UserRow[] = [];
  for (const u of all) {
    const lower = (u.email ?? "").toLowerCase().trim();
    if (flags.emails && !flags.emails.has(lower)) continue;
    if (!u.enabled) { disabled.push(u); continue; }
    if (collidingIds.has(u.id)) continue; // reported separately
    if (!plausibleEmail(lower)) { malformed.push(u); continue; }
    if (!flags.includeDemo && isDemoEmail(lower, u.name)) { demo.push(u); continue; }
    eligible.push(u);
  }

  // ---- current binding state for this issuer ----------------------------
  let cohort = { enrolledUnclaimed: 0, claimed: 0, withdrawn: 0 };
  let identities = { active: 0, revoked: 0, activeForDisabledUsers: 0, otherIssuers: 0 };
  if (schemaReady) {
    const c = await sessionPool.query(
      `SELECT count(*) FILTER (WHERE claimed_at IS NULL AND withdrawn_at IS NULL)::int AS unclaimed,
              count(*) FILTER (WHERE claimed_at IS NOT NULL)::int AS claimed,
              count(*) FILTER (WHERE withdrawn_at IS NOT NULL AND claimed_at IS NULL)::int AS withdrawn
         FROM auth_signin_cohort WHERE issuer=$1`, [issuer]);
    cohort = { enrolledUnclaimed: c.rows[0].unclaimed, claimed: c.rows[0].claimed, withdrawn: c.rows[0].withdrawn };
    const i = await sessionPool.query(
      `SELECT count(*) FILTER (WHERE issuer=$1 AND revoked_at IS NULL)::int AS active,
              count(*) FILTER (WHERE issuer=$1 AND revoked_at IS NOT NULL)::int AS revoked,
              count(*) FILTER (WHERE issuer=$1 AND revoked_at IS NULL AND u.enabled=false)::int AS active_disabled,
              count(*) FILTER (WHERE issuer<>$1)::int AS other
         FROM auth_identities ai JOIN users u ON u.id=ai.user_id`, [issuer]);
    identities = { active: i.rows[0].active, revoked: i.rows[0].revoked, activeForDisabledUsers: i.rows[0].active_disabled, otherIssuers: i.rows[0].other };
  }

  // ---- plan: which eligible accounts still need enrolment ---------------
  let toEnrol: UserRow[] = eligible;
  let alreadyEnrolled = 0, alreadyClaimed = 0;
  if (schemaReady && eligible.length) {
    const ids = eligible.map((u) => u.id);
    const existing = await sessionPool.query(
      `SELECT user_id, email_lower, claimed_at, withdrawn_at FROM auth_signin_cohort WHERE issuer=$1 AND user_id = ANY($2::varchar[])`,
      [issuer, ids],
    );
    const state = new Map(existing.rows.map((r) => [r.user_id, r]));
    toEnrol = eligible.filter((u) => {
      const row = state.get(u.id);
      if (!row) return true;
      if (row.claimed_at) { alreadyClaimed++; return false; }
      // Unclaimed: re-upsert only when the stored email drifted or it was withdrawn
      // (withdrawals are operator decisions; a plain migration rerun does NOT undo them).
      if (row.withdrawn_at) return false;
      if (row.email_lower === u.email.toLowerCase().trim()) { alreadyEnrolled++; return false; }
      return true;
    });
  }
  const withdrawnEligible = eligible.length - toEnrol.length - alreadyEnrolled - alreadyClaimed;

  // ---- apply -------------------------------------------------------------
  let enrolled = 0;
  if (flags.apply) {
    if (!schemaReady) throw new Error("schema not ready — run --apply-schema first");
    const client = await sessionPool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`clerk-identity-migration:${issuer}`]);
      for (const u of toEnrol) {
        // Re-check enabled inside the transaction: an account disabled since
        // the census must not be enrolled.
        const fresh = await client.query(`SELECT enabled, email FROM users WHERE id=$1 FOR UPDATE`, [u.id]);
        if (!fresh.rows[0]?.enabled) continue;
        const result = await enrolSigninCohort({ issuer, userId: u.id, email: fresh.rows[0].email, enrolledBy: actor }, client);
        if (result === "enrolled") enrolled++;
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  const summary = {
    issuer,
    instance,
    mode: flags.apply ? "apply" : flags.applySchema ? "apply-schema" : "dry-run",
    schema,
    population: {
      total: all.length,
      enabled: all.filter((u) => u.enabled).length,
      disabled: disabled.length,
      eligible: eligible.length,
      excludedDemo: demo.length,
      excludedMalformedEmail: malformed.length,
      excludedCaseCollision: collidingIds.size,
      ...(flags.emails ? { restrictedTo: flags.emails.size } : {}),
    },
    cohort: { ...cohort, alreadyEnrolledEligible: alreadyEnrolled, alreadyClaimedEligible: alreadyClaimed, withdrawnEligible },
    identities,
    plan: { toEnrol: toEnrol.length, enrolledThisRun: enrolled },
    conflicts: {
      caseCollisions: collisions.map(([emailLower, rows]) => ({ emailLower, userIds: rows.map((r) => r.id), roles: rows.map((r) => r.role), enabled: rows.map((r) => r.enabled) })),
      malformedEmails: malformed.map((u) => ({ userId: u.id, role: u.role })),
      activeIdentitiesForDisabledUsers: identities.activeForDisabledUsers,
    },
    ...(flags.verbose ? { eligibleUserIds: eligible.map((u) => u.id) } : {}),
  };

  if (flags.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`\nPopulation`);
    console.log(`  total ${summary.population.total} · enabled ${summary.population.enabled} · disabled ${summary.population.disabled} (never enrolled)`);
    console.log(`  eligible ${summary.population.eligible} · demo/system excluded ${summary.population.excludedDemo} · malformed email ${summary.population.excludedMalformedEmail} · case-collision ${summary.population.excludedCaseCollision}`);
    console.log(`Cohort (${issuer})`);
    console.log(`  enrolled-unclaimed ${cohort.enrolledUnclaimed} · claimed ${cohort.claimed} · withdrawn ${cohort.withdrawn}`);
    console.log(`  of eligible: already enrolled ${alreadyEnrolled} · already claimed ${alreadyClaimed} · withdrawn (left alone) ${withdrawnEligible} · to enrol ${toEnrol.length}`);
    console.log(`Identities (${issuer})`);
    console.log(`  active ${identities.active} · revoked ${identities.revoked} · active-for-disabled-users ${identities.activeForDisabledUsers} · rows for other issuers ${identities.otherIssuers}`);
    if (collisions.length) {
      console.log(`\nCONFLICTS — case-colliding emails (excluded until resolved by an Owner):`);
      for (const c of summary.conflicts.caseCollisions) console.log(`  ${c.emailLower}: ${c.userIds.join(", ")} (${c.roles.join("/")})`);
    }
    if (malformed.length) console.log(`\nCONFLICTS — malformed emails: ${malformed.map((u) => u.id).join(", ")}`);
    if (identities.activeForDisabledUsers) console.log(`\nNOTE — ${identities.activeForDisabledUsers} active identity row(s) belong to disabled users; sign-in is refused at the bridge, no action required.`);
    if (flags.verbose) console.log(`\nEligible user ids: ${summary.eligibleUserIds!.join(", ")}`);
    console.log(flags.apply ? `\nEnrolled ${enrolled} account(s) this run.` : `\nDry run — nothing written. Re-run with --apply to enrol ${toEnrol.length} account(s).`);
  }
}

main()
  .catch((err) => {
    console.error(`clerk-identity-migration: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  })
  .finally(() => sessionPool.end().catch(() => undefined));
