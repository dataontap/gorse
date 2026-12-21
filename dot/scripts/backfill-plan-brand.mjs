#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * Backfill `plans.brand_id` for existing plans (Task #144)
 * --------------------------------------------------------
 * The new `brand_id` column on `plans` (added in Task #136) is nullable
 * for back-compat: every plan that pre-dates brand scoping currently has
 * `brand_id IS NULL`, so the contract-aware checks (which restrict a
 * plan's `service_profile_id` to the profiles permitted by the owning
 * brand's wholesale contracts) do not apply when those plans are edited.
 *
 * Once the org figures out which plan belongs to which brand, this
 * one-off script writes the mappings in. It is intentionally a script
 * (not an admin UI) because:
 *   - The mapping is human-curated and small (one row per legacy plan).
 *   - It needs to be re-runnable safely against staging then prod.
 *   - It can be diffed and reviewed in PRs.
 *
 * Usage
 * =====
 *     node scripts/backfill-plan-brand.mjs [options]
 *
 * Options
 *   --mapping <file>          JSON file with explicit plan -> brand mappings.
 *                             Defaults to scripts/plan-brand-mapping.json
 *                             when that file exists.
 *   --default-brand <ref>     Brand id OR exact brand name; applied to any
 *                             plan that is still NULL after the explicit
 *                             mapping has been processed.
 *   --apply                   Actually write changes. The script is dry-run
 *                             by default.
 *   --list-unmapped           Print plans currently lacking a brand_id and
 *                             exit (no writes).
 *   --allow-incompatible      Apply mappings even when the chosen brand's
 *                             wholesale contracts do not permit the plan's
 *                             service_profile_id. Off by default — those
 *                             rows are skipped with a loud warning so the
 *                             contract-aware invariant stays honest.
 *   --skip-existing           Do not touch plans that already have a
 *                             brand_id, even if the mapping disagrees.
 *                             ON by default; pass --no-skip-existing to
 *                             allow overwrites (you almost never want to).
 *   --no-skip-existing        Allow overwrites of plans that already have
 *                             a brand_id (must match an explicit mapping
 *                             entry — the default brand is never used to
 *                             overwrite).
 *   --help                    Show this message.
 *
 * Mapping file format
 *   Two equivalent shapes are accepted; pick whichever you find easier to
 *   curate. Keys/values may use a brand id (UUID) OR the brand's exact
 *   `name` — names are resolved case-sensitively against the `brands`
 *   table.
 *
 *     {
 *       "<plan-uuid>": "<brand-uuid-or-name>",
 *       ...
 *     }
 *
 *   or
 *
 *     {
 *       "mappings": [
 *         { "planId": "<plan-uuid>", "brand": "<brand-uuid-or-name>" },
 *         ...
 *       ],
 *       "defaultBrand": "<brand-uuid-or-name>"   // optional; same as
 *                                                // --default-brand
 *     }
 *
 * Exit codes
 *   0  Success (with or without writes).
 *   1  CLI / config / validation error.
 *   2  Database error.
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MAPPING_PATH = join(__dirname, "plan-brand-mapping.json");

function parseArgs(argv) {
  const args = {
    mapping: null,
    defaultBrand: null,
    apply: false,
    listUnmapped: false,
    allowIncompatible: false,
    skipExisting: true,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--mapping":
        args.mapping = argv[++i];
        break;
      case "--default-brand":
        args.defaultBrand = argv[++i];
        break;
      case "--apply":
        args.apply = true;
        break;
      case "--list-unmapped":
        args.listUnmapped = true;
        break;
      case "--allow-incompatible":
        args.allowIncompatible = true;
        break;
      case "--skip-existing":
        args.skipExisting = true;
        break;
      case "--no-skip-existing":
        args.skipExisting = false;
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        if (a.startsWith("--")) {
          console.error(`Unknown option: ${a}`);
          process.exit(1);
        }
    }
  }
  return args;
}

function printHelp() {
  // The header comment doubles as the help text; print it.
  const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
  const block = src.match(/\/\*\*[\s\S]*?\*\//)?.[0] ?? "";
  process.stdout.write(block.replace(/^\s*\*\s?/gm, "") + "\n");
}

function loadMapping(path) {
  if (!path) return { entries: [], defaultBrand: null };
  if (!existsSync(path)) {
    throw new Error(`Mapping file not found: ${path}`);
  }
  const raw = readFileSync(path, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Mapping file is not valid JSON: ${err.message}`);
  }
  const entries = [];
  let defaultBrand = null;

  if (parsed && typeof parsed === "object" && Array.isArray(parsed.mappings)) {
    for (const row of parsed.mappings) {
      if (!row || typeof row !== "object") continue;
      const planId = row.planId ?? row.plan_id ?? row.id;
      const brand = row.brand ?? row.brandId ?? row.brand_id;
      if (!planId || !brand) {
        throw new Error(
          `Mapping row missing planId/brand: ${JSON.stringify(row)}`
        );
      }
      entries.push({ planId: String(planId), brand: String(brand) });
    }
    if (parsed.defaultBrand) defaultBrand = String(parsed.defaultBrand);
  } else if (parsed && typeof parsed === "object") {
    for (const [planId, brand] of Object.entries(parsed)) {
      if (planId === "defaultBrand" || planId === "default_brand") {
        defaultBrand = String(brand);
        continue;
      }
      if (typeof brand !== "string") {
        throw new Error(
          `Mapping value for ${planId} is not a string: ${JSON.stringify(brand)}`
        );
      }
      entries.push({ planId, brand });
    }
  } else {
    throw new Error("Mapping file root must be an object.");
  }
  return { entries, defaultBrand };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  if (!databaseUrl) {
    console.error("DATABASE_URL is not set; cannot connect to the database.");
    process.exit(1);
  }

  let mappingPath = args.mapping;
  if (!mappingPath && existsSync(DEFAULT_MAPPING_PATH)) {
    mappingPath = DEFAULT_MAPPING_PATH;
  }
  let mapping;
  try {
    mapping = loadMapping(mappingPath);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  const defaultBrandRef = args.defaultBrand ?? mapping.defaultBrand ?? null;

  let pg;
  try {
    pg = await import("pg");
  } catch {
    console.error(
      "The 'pg' module is required but not installed. Run inside the project root."
    );
    process.exit(1);
  }
  const Pool = pg.default?.Pool || pg.Pool;
  const pool = new Pool({ connectionString: databaseUrl });

  try {
    // Resolve every brand reference (id or exact name) -> brand id, up-front.
    const allBrandRefs = new Set();
    for (const e of mapping.entries) allBrandRefs.add(e.brand);
    if (defaultBrandRef) allBrandRefs.add(defaultBrandRef);

    const brandRefToId = new Map();
    if (allBrandRefs.size > 0) {
      const refs = Array.from(allBrandRefs);
      const res = await pool.query(
        `SELECT id, name FROM brands WHERE id = ANY($1::text[]) OR name = ANY($1::text[])`,
        [refs]
      );
      for (const ref of refs) {
        const match = res.rows.find((r) => r.id === ref || r.name === ref);
        if (!match) {
          console.error(`Brand not found (no id or name match): ${ref}`);
          process.exit(1);
        }
        brandRefToId.set(ref, match.id);
      }
    }

    // Snapshot current state.
    const totals = await pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(brand_id)::int AS with_brand,
         COUNT(*) FILTER (WHERE brand_id IS NULL)::int AS without_brand
       FROM plans`
    );
    const t = totals.rows[0];
    console.log(
      `[backfill-plan-brand] Plans: total=${t.total}, with_brand=${t.with_brand}, without_brand=${t.without_brand}`
    );

    if (args.listUnmapped) {
      const rows = await pool.query(
        `SELECT id, name, country, service_profile_id, user_id, created_at
           FROM plans
          WHERE brand_id IS NULL
       ORDER BY created_at NULLS LAST, name`
      );
      for (const r of rows.rows) {
        console.log(
          `  ${r.id}  ${JSON.stringify(r.name)}  country=${r.country ?? ""}  profile=${r.service_profile_id ?? ""}`
        );
      }
      console.log(
        `[backfill-plan-brand] Listed ${rows.rows.length} plan(s) with NULL brand_id.`
      );
      return;
    }

    if (mapping.entries.length === 0 && !defaultBrandRef) {
      console.error(
        "Nothing to do: no mapping file entries and no --default-brand provided."
      );
      console.error(
        `Hint: create ${DEFAULT_MAPPING_PATH} or pass --mapping <file> and/or --default-brand <ref>.`
      );
      process.exit(1);
    }

    // Validate every plan id in the mapping actually exists, and capture
    // its current state for compatibility checks and skip-existing logic.
    const planIds = mapping.entries.map((e) => e.planId);
    let plansById = new Map();
    if (planIds.length > 0) {
      const res = await pool.query(
        `SELECT id, name, brand_id, service_profile_id
           FROM plans WHERE id = ANY($1::text[])`,
        [planIds]
      );
      for (const row of res.rows) plansById.set(row.id, row);
    }

    // Pre-compute brand -> allowed service_profile_ids (union across the
    // brand's wholesale contracts). Empty array means "no contracts yet"
    // and is treated as incompatible with any non-null profile.
    const brandIdsInPlay = new Set(brandRefToId.values());
    const allowedByBrand = new Map();
    for (const brandId of brandIdsInPlay) {
      const res = await pool.query(
        `SELECT DISTINCT csp.service_profile_id AS profile_id
           FROM wholesale_contracts wc
           JOIN contract_service_profiles csp
             ON csp.contract_id = wc.id
          WHERE wc.brand_id = $1`,
        [brandId]
      );
      allowedByBrand.set(
        brandId,
        new Set(res.rows.map((r) => r.profile_id))
      );
    }

    const planned = []; // { planId, brandId, source, plan }
    const skipped = []; // { planId, reason }

    // 1) Explicit mappings.
    for (const entry of mapping.entries) {
      const plan = plansById.get(entry.planId);
      if (!plan) {
        skipped.push({
          planId: entry.planId,
          reason: "plan id not found in plans table",
        });
        continue;
      }
      const brandId = brandRefToId.get(entry.brand);
      if (plan.brand_id && args.skipExisting) {
        skipped.push({
          planId: entry.planId,
          reason: `already has brand_id=${plan.brand_id}; --skip-existing in effect`,
        });
        continue;
      }
      if (plan.brand_id === brandId) {
        skipped.push({
          planId: entry.planId,
          reason: `already set to target brand`,
        });
        continue;
      }
      const allowed = allowedByBrand.get(brandId) ?? new Set();
      if (
        plan.service_profile_id &&
        !allowed.has(plan.service_profile_id) &&
        !args.allowIncompatible
      ) {
        skipped.push({
          planId: entry.planId,
          reason: `brand ${brandId} has no wholesale contract permitting service_profile_id=${plan.service_profile_id} (use --allow-incompatible to force)`,
        });
        continue;
      }
      planned.push({
        planId: entry.planId,
        brandId,
        source: "mapping",
        plan,
      });
    }

    // 2) Default brand for whatever still has NULL brand_id. Plans that
    //    appeared in the explicit mapping are excluded from this pass
    //    even if they were skipped — a skipped explicit mapping is a
    //    signal the operator needs to address, not something to paper
    //    over by silently falling back to the default brand.
    if (defaultBrandRef) {
      const defaultBrandId = brandRefToId.get(defaultBrandRef);
      const allowed = allowedByBrand.get(defaultBrandId) ?? new Set();
      const explicitlyMentioned = Array.from(
        new Set(mapping.entries.map((e) => e.planId))
      );
      const remaining = await pool.query(
        `SELECT id, name, service_profile_id, brand_id
           FROM plans
          WHERE brand_id IS NULL
            AND id <> ALL($1::text[])`,
        [explicitlyMentioned]
      );
      for (const row of remaining.rows) {
        if (
          row.service_profile_id &&
          !allowed.has(row.service_profile_id) &&
          !args.allowIncompatible
        ) {
          skipped.push({
            planId: row.id,
            reason: `default brand ${defaultBrandId} has no contract permitting profile=${row.service_profile_id} (use --allow-incompatible to force)`,
          });
          continue;
        }
        planned.push({
          planId: row.id,
          brandId: defaultBrandId,
          source: "default-brand",
          plan: row,
        });
      }
    }

    // Summary preview.
    console.log(
      `[backfill-plan-brand] Planned updates: ${planned.length} (${planned.filter((p) => p.source === "mapping").length} explicit, ${planned.filter((p) => p.source === "default-brand").length} via default brand)`
    );
    for (const p of planned) {
      console.log(
        `  UPDATE  plan=${p.planId}  ${JSON.stringify(p.plan.name)}  ->  brand=${p.brandId}  [${p.source}]`
      );
    }
    if (skipped.length > 0) {
      console.log(`[backfill-plan-brand] Skipped: ${skipped.length}`);
      for (const s of skipped) {
        console.log(`  SKIP    plan=${s.planId}  reason=${s.reason}`);
      }
    }

    if (!args.apply) {
      console.log(
        `[backfill-plan-brand] DRY-RUN — no rows written. Re-run with --apply to commit.`
      );
      return;
    }

    if (planned.length === 0) {
      console.log("[backfill-plan-brand] Nothing to apply.");
      return;
    }

    // Apply inside a single transaction so partial failures roll back.
    const client = await pool.connect();
    let updated = 0;
    try {
      await client.query("BEGIN");
      for (const p of planned) {
        const res = await client.query(
          `UPDATE plans
              SET brand_id = $1, updated_at = now()
            WHERE id = $2
              AND ($3::boolean OR brand_id IS NULL OR brand_id = $1)`,
          [p.brandId, p.planId, !args.skipExisting]
        );
        updated += res.rowCount ?? 0;
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    console.log(`[backfill-plan-brand] Applied ${updated} update(s).`);

    const after = await pool.query(
      `SELECT COUNT(*) FILTER (WHERE brand_id IS NULL)::int AS still_null FROM plans`
    );
    console.log(
      `[backfill-plan-brand] Plans still without brand_id: ${after.rows[0].still_null}`
    );
  } catch (err) {
    console.error(`[backfill-plan-brand] FAILED: ${err.message}`);
    if (err.stack) console.error(err.stack);
    process.exitCode = 2;
  } finally {
    await pool.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
