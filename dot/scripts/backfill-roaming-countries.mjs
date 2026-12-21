#!/usr/bin/env node
const databaseUrl = process.env.DATABASE_URL;
/**
 * Backfill legacy roaming-country values on existing plans/templates (Task #322)
 * -----------------------------------------------------------------------------
 * Task #319 changed the roaming country picker values (ROAMING_COUNTRIES in
 * client/src/lib/constants.tsx) from space-less names like "UnitedKingdom",
 * "NewZealand", "BosniaHerzegovina" to canonical names ("United Kingdom",
 * "New Zealand", "Bosnia & Herzegovina") that match the coverage map's
 * `worldMapToFormCountry` dictionary (client/src/components/plan-wizard/
 * world-map.tsx) and the `supported_roaming_countries` table.
 *
 * Plans/templates saved BEFORE that change store the old space-less values, so
 * the coverage map (which highlights a country only when the stored value
 * exactly matches the canonical `formCountryName`) no longer turns those
 * countries green for existing plans.
 *
 * This one-time backfill rewrites the legacy values to the new canonical names:
 *   - plans.roaming_countries           (jsonb array of country names)
 *   - templates.plan_data               (JSON form snapshot; rewrites both the
 *                                        `selectedRoamingCountries` and the
 *                                        `roamingCountries` arrays inside)
 *
 * The old -> new mapping is DERIVED, at runtime, from the two sources the task
 * points at, so it stays honest even if the canonical list keeps growing:
 *   1. The canonical `value`s in ROAMING_COUNTRIES (constants.tsx).
 *   2. The `worldMapToFormCountry` dictionary (world-map.tsx) — its values are
 *      canonical names and its keys are world-atlas aliases.
 *
 * Matching is done on a normalized key (lowercased, with every non-alphanumeric
 * character stripped). Task #319 only added spaces / punctuation (e.g.
 * "BosniaHerzegovina" -> "Bosnia & Herzegovina"), so normalize(legacy) ===
 * normalize(canonical). Values that are already canonical are left untouched;
 * values that do not resolve to a canonical name (e.g. ISO codes such as "CA"
 * from seed plans) are left unchanged and reported so a human can review them.
 *
 * Usage
 * =====
 *     node scripts/backfill-roaming-countries.mjs            # dry run (default)
 *     node scripts/backfill-roaming-countries.mjs --apply    # write changes
 *     node scripts/backfill-roaming-countries.mjs --help
 *
 * Options
 *   --apply        Actually write changes. The script is dry-run by default and
 *                  prints exactly what it WOULD change.
 *   --help         Show this message.
 *
 * Exit codes
 *   0  Success (with or without writes).
 *   1  CLI / config / validation error.
 *   2  Database error.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONSTANTS_PATH = join(__dirname, "..", "client", "src", "lib", "constants.tsx");
const WORLD_MAP_PATH = join(
  __dirname,
  "..",
  "client",
  "src",
  "components",
  "plan-wizard",
  "world-map.tsx"
);

function parseArgs(argv) {
  const args = { apply: false, help: false };
  for (const a of argv) {
    switch (a) {
      case "--apply":
        args.apply = true;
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

function printHelp() {
  const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
  const banner = src.slice(0, src.indexOf("*/") + 2);
  console.log(banner.replace(/^\/\*\*?/, "").replace(/\*\//, "").replace(/^ \* ?/gm, ""));
}

// Turn "Bosnia & Herzegovina" / "BosniaHerzegovina" / "bosnia and herzegovina"
// all into the same comparison key.
function normalize(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function unescapeSingleQuoted(s) {
  return s.replace(/\\(['"\\])/g, "$1");
}

// Extract the canonical `value: '...'` strings from the ROAMING_COUNTRIES array
// in constants.tsx.
function loadCanonicalCountries() {
  const src = readFileSync(CONSTANTS_PATH, "utf8");
  const decl = src.indexOf("ROAMING_COUNTRIES");
  if (decl === -1) throw new Error("Could not find ROAMING_COUNTRIES in constants.tsx");
  const arrStart = src.indexOf("[", decl);
  const arrEnd = src.indexOf("];", arrStart);
  if (arrStart === -1 || arrEnd === -1) {
    throw new Error("Could not parse the ROAMING_COUNTRIES array bounds");
  }
  const block = src.slice(arrStart, arrEnd);
  const values = [...block.matchAll(/value:\s*'((?:[^'\\]|\\.)*)'/g)].map((m) =>
    unescapeSingleQuoted(m[1])
  );
  if (values.length === 0) throw new Error("Parsed zero canonical roaming countries");
  return values;
}

// Extract the { 'alias': 'Canonical', ... } pairs from worldMapToFormCountry in
// world-map.tsx.
function loadWorldMapAliases() {
  const src = readFileSync(WORLD_MAP_PATH, "utf8");
  const decl = src.indexOf("worldMapToFormCountry");
  if (decl === -1) throw new Error("Could not find worldMapToFormCountry in world-map.tsx");
  const objStart = src.indexOf("{", decl);
  const objEnd = src.indexOf("};", objStart);
  if (objStart === -1 || objEnd === -1) {
    throw new Error("Could not parse the worldMapToFormCountry object bounds");
  }
  const block = src.slice(objStart, objEnd);
  const pairs = [
    ...block.matchAll(/'((?:[^'\\]|\\.)*)'\s*:\s*'((?:[^'\\]|\\.)*)'/g),
  ].map((m) => [unescapeSingleQuoted(m[1]), unescapeSingleQuoted(m[2])]);
  return pairs;
}

// Build normalize(legacy) -> canonical lookup from both sources.
function buildLookup() {
  const canonical = loadCanonicalCountries();
  const canonicalSet = new Set(canonical);

  const lookup = new Map();
  const addAlias = (alias, target) => {
    const key = normalize(alias);
    if (!key) return;
    const existing = lookup.get(key);
    if (existing && existing !== target) {
      // Two different canonical names normalize to the same key — keep the
      // first and warn; this should not happen with the current data.
      console.warn(
        `[backfill-roaming] normalize collision for "${key}": "${existing}" vs "${target}" (keeping "${existing}")`
      );
      return;
    }
    lookup.set(key, target);
  };

  // 1. Every canonical name maps to itself (space-less legacy form resolves here).
  for (const name of canonical) addAlias(name, name);

  // 2. World-atlas aliases whose value is a canonical name (covers variants such
  //    as "Bosnia and Herzegovina" -> "Bosnia & Herzegovina").
  for (const [alias, target] of loadWorldMapAliases()) {
    if (canonicalSet.has(target)) addAlias(alias, target);
  }

  return { canonicalSet, lookup };
}

function makeMigrator({ canonicalSet, lookup }, unmapped) {
  // Returns { value, changed }.
  return function migrateValue(value) {
    if (typeof value !== "string") return { value, changed: false };
    if (canonicalSet.has(value)) return { value, changed: false };
    const target = lookup.get(normalize(value));
    if (target && target !== value) return { value: target, changed: true };
    if (!target) unmapped.set(value, (unmapped.get(value) || 0) + 1);
    return { value, changed: false };
  };
}

// Migrate an array of country names. Returns { array, changed } and de-dupes any
// duplicates introduced by the mapping while preserving order.
function migrateArray(arr, migrateValue) {
  if (!Array.isArray(arr)) return { array: arr, changed: false };
  let changed = false;
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const res = migrateValue(item);
    if (res.changed) changed = true;
    const key = typeof res.value === "string" ? res.value : JSON.stringify(res.value);
    if (seen.has(key)) {
      changed = true; // dropped a duplicate created by the mapping
      continue;
    }
    seen.add(key);
    out.push(res.value);
  }
  return { array: out, changed };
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

  let lookup;
  try {
    lookup = buildLookup();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
  console.log(
    `[backfill-roaming] Loaded ${lookup.canonicalSet.size} canonical countries and ${lookup.lookup.size} aliases.`
  );

  let pg;
  try {
    pg = await import("pg");
  } catch {
    console.error("The 'pg' module is required but not installed. Run inside the project root.");
    process.exit(1);
  }
  const Pool = pg.default?.Pool || pg.Pool;
  const pool = new Pool({ connectionString: databaseUrl });

  const unmapped = new Map();
  const migrateValue = makeMigrator(lookup, unmapped);

  let planChanged = 0;
  let planScanned = 0;
  let templateChanged = 0;
  let templateScanned = 0;

  try {
    // ---- plans.roaming_countries -------------------------------------------
    const planRows = await pool.query(
      `SELECT id, name, roaming_countries
         FROM plans
        WHERE roaming_countries IS NOT NULL`
    );
    for (const row of planRows.rows) {
      planScanned++;
      const { array, changed } = migrateArray(row.roaming_countries, migrateValue);
      if (!changed) continue;
      planChanged++;
      console.log(
        `  [plan] ${row.id} ${JSON.stringify(row.name)}\n` +
          `         ${JSON.stringify(row.roaming_countries)}\n` +
          `      -> ${JSON.stringify(array)}`
      );
      if (args.apply) {
        await pool.query(
          `UPDATE plans SET roaming_countries = $1::jsonb, updated_at = NOW() WHERE id = $2`,
          [JSON.stringify(array), row.id]
        );
      }
    }

    // ---- templates.plan_data (selectedRoamingCountries + roamingCountries) --
    const tplRows = await pool.query(
      `SELECT id, name, plan_data FROM templates WHERE plan_data IS NOT NULL`
    );
    for (const row of tplRows.rows) {
      templateScanned++;
      const planData = row.plan_data;
      if (!planData || typeof planData !== "object" || Array.isArray(planData)) continue;

      let changed = false;
      const next = { ...planData };
      for (const key of ["selectedRoamingCountries", "roamingCountries"]) {
        if (Array.isArray(planData[key])) {
          const res = migrateArray(planData[key], migrateValue);
          if (res.changed) {
            next[key] = res.array;
            changed = true;
          }
        }
      }
      if (!changed) continue;
      templateChanged++;
      console.log(
        `  [template] ${row.id} ${JSON.stringify(row.name)}\n` +
          `         selected=${JSON.stringify(planData.selectedRoamingCountries)} roaming=${JSON.stringify(planData.roamingCountries)}\n` +
          `      -> selected=${JSON.stringify(next.selectedRoamingCountries)} roaming=${JSON.stringify(next.roamingCountries)}`
      );
      if (args.apply) {
        await pool.query(
          `UPDATE templates SET plan_data = $1::json, updated_at = NOW() WHERE id = $2`,
          [JSON.stringify(next), row.id]
        );
      }
    }

    console.log(
      `\n[backfill-roaming] Plans: scanned=${planScanned}, ${args.apply ? "updated" : "would update"}=${planChanged}`
    );
    console.log(
      `[backfill-roaming] Templates: scanned=${templateScanned}, ${args.apply ? "updated" : "would update"}=${templateChanged}`
    );

    if (unmapped.size > 0) {
      console.log(
        `\n[backfill-roaming] ${unmapped.size} value(s) could not be mapped to a canonical country (left unchanged):`
      );
      for (const [value, count] of [...unmapped.entries()].sort((a, b) => b[1] - a[1])) {
        console.log(`  ${JSON.stringify(value)} ×${count}`);
      }
    }

    if (!args.apply) {
      console.log(
        `\n[backfill-roaming] Dry run only — no rows were written. Re-run with --apply to persist.`
      );
    }
  } catch (err) {
    console.error("[backfill-roaming] Database error:", err.message);
    await pool.end().catch(() => {});
    process.exit(2);
  }

  await pool.end().catch(() => {});
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
