import { sessionPool, db } from "@shared/db";
import * as schema from "@shared/schema";
import { getTableConfig } from "drizzle-orm/pg-core";
import { sql, SQL } from "drizzle-orm";
import { testConnection as testOxioConnection } from "./oxio-client";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import * as fs from "fs";
import * as path from "path";

// ---- Required secrets per environment ----
// Each entry describes one env var the platform reads. `required` means a
// missing value should hurt the score; `optional` is informational only.
type SecretCheck = {
  name: string;
  category: "core" | "oxio" | "ai" | "wnoc" | "auth" | "sso" | "stripe" | "external";
  required: boolean;
  description: string;
};

// Hand-curated catalogue of every env var the platform reads. Kept in sync
// with `process.env.*` references across server/ and shared/ — see
// `KNOWN_PLATFORM_SECRETS` below for the discovery list. Any env var present
// in the running process that isn't catalogued here will surface as an
// "uncatalogued" optional row so operators are never blind to a setting.
const SECRET_CHECKS: SecretCheck[] = [
  // Core
  { name: "DATABASE_URL", category: "core", required: true, description: "Replit-managed application database (provided automatically)" },
  { name: "SESSION_SECRET", category: "core", required: true, description: "Session signing secret" },
  { name: "PORT", category: "core", required: false, description: "HTTP port (defaults to 5000)" },
  { name: "NODE_ENV", category: "core", required: false, description: "Runtime mode" },
  { name: "APP_URL", category: "core", required: false, description: "Public URL of the app" },
  { name: "BASE_URL", category: "core", required: false, description: "Base URL alias" },

  // Dot
  { name: "OXIO_KEY", category: "oxio", required: true, description: "Dot X-API-Key header" },
  { name: "OXIO_AUTH_TOKEN", category: "oxio", required: true, description: "Dot bearer token" },
  { name: "OXIO_BASE_URL", category: "oxio", required: false, description: "Dot API base URL" },
  { name: "OXIO_BRAND_ID", category: "oxio", required: false, description: "Default Dot brand ID" },
  { name: "OXIO_ENV", category: "oxio", required: false, description: "Dot environment selector (set to 'production' in the prod deployment)" },
  { name: "OXIO_PROD_KEY", category: "oxio", required: false, description: "Dot production API key (used only when OXIO_ENV=production)" },
  { name: "OXIO_PROD_AUTH_TOKEN", category: "oxio", required: false, description: "Dot production auth token (used only when OXIO_ENV=production)" },
  { name: "OXIO_PROD_BASE_URL", category: "oxio", required: false, description: "Dot production base URL override" },
  { name: "OXIO_PROD_BRAND_ID", category: "oxio", required: false, description: "Dot production Brand ID" },
  { name: "OXIO_DEMO_REFERENCE_ALLOW_PRODUCTION", category: "oxio", required: false, description: "Escape hatch: allow the demo reference line in production (off by default)" },

  // AI integrations
  { name: "AI_INTEGRATIONS_GEMINI_API_KEY", category: "ai", required: true, description: "Gemini API key" },
  { name: "AI_INTEGRATIONS_GEMINI_BASE_URL", category: "ai", required: false, description: "Gemini base URL" },
  { name: "AI_INTEGRATIONS_OPENAI_API_KEY", category: "ai", required: true, description: "OpenAI API key" },
  { name: "AI_INTEGRATIONS_OPENAI_BASE_URL", category: "ai", required: false, description: "OpenAI base URL" },
  { name: "TAAS_GPT_API_KEY", category: "ai", required: false, description: "TaaS Help assistant key" },
  { name: "TAAS_ASSISTANT_ID", category: "ai", required: false, description: "TaaS Assistant ID" },

  // WNOC / MCP
  { name: "WNOC_API_KEY", category: "wnoc", required: true, description: "WNOC HMAC key" },
  { name: "WNOC_API_SECRET", category: "wnoc", required: true, description: "WNOC HMAC secret" },
  { name: "MCP_API_KEY", category: "wnoc", required: false, description: "MCP intelligence push key" },
  { name: "ORCHESTRATOR_URL", category: "wnoc", required: false, description: "World Monitor orchestrator URL" },

  // Auth
  { name: "API_BASIC_AUTH_PASSWORD", category: "auth", required: false, description: "Basic-auth fallback for API" },
  { name: "CREDENTIAL_ENCRYPTION_KEY", category: "auth", required: false, description: "Brand credential encryption key" },
  { name: "GITLAB_TOKEN", category: "auth", required: false, description: "GitLab CI/deploy token" },

  // SSO / OAuth / OIDC
  { name: "GOOGLE_CLIENT_ID", category: "sso", required: true, description: "Google OAuth client ID" },
  { name: "GOOGLE_CLIENT_SECRET", category: "sso", required: true, description: "Google OAuth client secret" },
  { name: "GOOGLE_REDIRECT_URI", category: "sso", required: false, description: "Google OAuth redirect URI override" },
  { name: "OIDC_ISSUER", category: "sso", required: false, description: "Generic OIDC issuer URL (if SSO is enabled)" },
  { name: "OIDC_CLIENT_ID", category: "sso", required: false, description: "Generic OIDC client ID" },
  { name: "OIDC_CLIENT_SECRET", category: "sso", required: false, description: "Generic OIDC client secret" },
  { name: "SAML_ENTRY_POINT", category: "sso", required: false, description: "SAML IdP entry point URL" },
  { name: "SAML_ISSUER", category: "sso", required: false, description: "SAML SP issuer/entity ID" },
  { name: "SAML_CERT", category: "sso", required: false, description: "SAML IdP signing certificate (PEM)" },

  // Stripe
  { name: "STRIPE_SECRET_KEY", category: "stripe", required: false, description: "Stripe server-side key" },
  { name: "VITE_STRIPE_PUBLIC_KEY", category: "stripe", required: false, description: "Stripe publishable key" },
  { name: "STRIPE_WEBHOOK_SECRET", category: "stripe", required: false, description: "Stripe webhook signing secret" },

  // External services
  { name: "IP_API_KEY", category: "external", required: false, description: "ip-api.com pro key for IP geolocation (falls back to free ipapi.co when unset)" },
];

// Names of every env var we know is referenced anywhere in the codebase
// (server + shared + client build). Used purely so the snapshot can flag
// uncatalogued env vars from `process.env` for operator awareness.
const KNOWN_PLATFORM_SECRETS = new Set<string>(SECRET_CHECKS.map((s) => s.name));

export type SecretResult = SecretCheck & { present: boolean };

export function snapshotSecrets(): SecretResult[] {
  const rows: SecretResult[] = SECRET_CHECKS.map((s) => ({
    ...s,
    present: !!process.env[s.name] && process.env[s.name]!.trim() !== "",
  }));

  // Surface any env var present in process.env that isn't catalogued so
  // operators don't get a false sense of completeness. We only consider
  // upper-case SNAKE_CASE keys (typical for secrets) and skip anything
  // that's clearly system noise (PATH, PWD, NIX_*, npm_*, etc.).
  const SYSTEM_PREFIXES = ["PATH", "PWD", "HOME", "USER", "SHELL", "LANG", "LC_", "TERM", "TZ", "_"];
  const SYSTEM_SKIP = new Set([
    "PATH", "PWD", "HOME", "USER", "SHELL", "LANG", "TERM", "TZ", "PS1", "PS2",
    "OLDPWD", "HOSTNAME", "EDITOR", "PAGER", "DISPLAY", "_",
  ]);
  for (const [name, val] of Object.entries(process.env)) {
    if (KNOWN_PLATFORM_SECRETS.has(name)) continue;
    if (!/^[A-Z][A-Z0-9_]+$/.test(name)) continue;
    if (SYSTEM_SKIP.has(name)) continue;
    if (name.startsWith("NIX_") || name.startsWith("npm_") || name.startsWith("NODE_")) continue;
    if (SYSTEM_PREFIXES.some((p) => name.startsWith(p) && p.endsWith("_"))) continue;
    rows.push({
      name,
      category: "external",
      required: false,
      description: "Uncatalogued env var present at runtime",
      present: !!val && val.trim() !== "",
    });
  }
  return rows;
}

// ---- Schema-drift check ----
type ColumnInfo = { name: string; type: string };
type TableInfo = { name: string; columns: ColumnInfo[] };

type SchemaDriftRow = {
  table: string;
  status: "ok" | "missing-table" | "missing-columns" | "extra-table";
  missingColumns: string[];
  extraColumns: string[];
  fixSQL?: string;
};

function declaredTables(): TableInfo[] {
  const out: TableInfo[] = [];
  const seen = new Set<string>();
  for (const v of Object.values(schema)) {
    if (!v || typeof v !== "object") continue;
    try {
      const cfg = getTableConfig(v as any);
      if (!cfg?.name) continue;
      if (seen.has(cfg.name)) continue;
      seen.add(cfg.name);
      out.push({
        name: cfg.name,
        columns: cfg.columns.map((c: any) => ({
          name: c.name,
          type: c.getSQLType?.() ?? "unknown",
        })),
      });
    } catch {
      // not a Drizzle table
    }
  }
  return out;
}

// ---- Remediation SQL generation ----
// We render best-effort CREATE/ALTER snippets straight from the Drizzle table
// configuration so operators can apply drift fixes without hand-writing SQL.
// Generation handles literal defaults, sql`...` defaults (when they have no
// runtime params), NOT NULL, single-column primary keys, composite primary
// keys, and FK references with ON DELETE/ON UPDATE actions.
function quotePgIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function renderDefault(col: any): string | null {
  if (!col?.hasDefault) return null;
  const def = col.default;
  if (def === undefined && col.defaultFn) {
    // Runtime default produced in JS — we can't safely materialise it as SQL.
    return null;
  }
  if (def && typeof def === "object" && def instanceof SQL) {
    try {
      const q = (db as any).dialect.sqlToQuery(def);
      if (!q?.sql) return null;
      // We can only safely inline if there are no params; otherwise show NULL
      // and rely on the operator to review the snippet before applying.
      if (Array.isArray(q.params) && q.params.length === 0) {
        return q.sql;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (typeof def === "string") return `'${def.replace(/'/g, "''")}'`;
  if (typeof def === "number" || typeof def === "boolean") return String(def);
  if (def === null) return "NULL";
  return null;
}

function renderColumnDefinition(col: any): string {
  const parts: string[] = [quotePgIdent(col.name), col.getSQLType?.() ?? "text"];
  if (col.primary) parts.push("PRIMARY KEY");
  if (col.notNull) parts.push("NOT NULL");
  const def = renderDefault(col);
  if (def !== null) parts.push(`DEFAULT ${def}`);
  return parts.join(" ");
}

function renderForeignKey(fk: any): string | null {
  try {
    const ref = fk.reference();
    if (!ref?.columns?.length || !ref?.foreignColumns?.length) return null;
    const localCols = ref.columns.map((c: any) => quotePgIdent(c.name)).join(", ");
    const fTable = getTableConfig(ref.foreignTable);
    const fName = quotePgIdent(fTable.name);
    const fCols = ref.foreignColumns.map((c: any) => quotePgIdent(c.name)).join(", ");
    let s = `FOREIGN KEY (${localCols}) REFERENCES ${fName} (${fCols})`;
    if (fk.onDelete) s += ` ON DELETE ${fk.onDelete.toUpperCase()}`;
    if (fk.onUpdate) s += ` ON UPDATE ${fk.onUpdate.toUpperCase()}`;
    return s;
  } catch {
    return null;
  }
}

function findDeclaredTable(name: string): any | null {
  for (const v of Object.values(schema)) {
    if (!v || typeof v !== "object") continue;
    try {
      const cfg = getTableConfig(v as any);
      if (cfg?.name === name) return cfg;
    } catch {
      // ignore
    }
  }
  return null;
}

export function generateRemediationSQL(
  tableName: string,
  status: "missing-table" | "missing-columns",
  missingColumns: string[],
): string | null {
  const cfg = findDeclaredTable(tableName);
  if (!cfg) return null;
  const tName = quotePgIdent(tableName);

  if (status === "missing-table") {
    const colDefs = cfg.columns.map((c: any) => `  ${renderColumnDefinition(c)}`);
    // Composite PKs (drizzle exposes them separately when more than one column
    // shares primary-key membership).
    for (const pk of cfg.primaryKeys ?? []) {
      try {
        const cols = (pk.columns as any[]).map((c) => quotePgIdent(c.name)).join(", ");
        if (cols) colDefs.push(`  PRIMARY KEY (${cols})`);
      } catch {
        // ignore
      }
    }
    for (const fk of cfg.foreignKeys ?? []) {
      const fkSql = renderForeignKey(fk);
      if (fkSql) colDefs.push(`  ${fkSql}`);
    }
    return `CREATE TABLE IF NOT EXISTS ${tName} (\n${colDefs.join(",\n")}\n);`;
  }

  // missing-columns: emit one ALTER TABLE per missing column
  const stmts: string[] = [];
  for (const colName of missingColumns) {
    const col = cfg.columns.find((c: any) => c.name === colName);
    if (!col) continue;
    stmts.push(
      `ALTER TABLE ${tName} ADD COLUMN IF NOT EXISTS ${renderColumnDefinition(col)};`,
    );
  }
  return stmts.length > 0 ? stmts.join("\n") : null;
}

// ---- Startup schema coverage ----
// Renders idempotent DDL (CREATE TABLE IF NOT EXISTS + ALTER TABLE ... ADD
// COLUMN IF NOT EXISTS for every declared column) for a set of tables, in
// FK-dependency order (only dependencies *within* the requested set are
// ordered — references to pre-existing tables like `users` are assumed to
// exist). Used by `runStartupMigrations()` to close production schema drift
// for tables that never got hand-written migration blocks.
export function generateSchemaCoverageStatements(tableNames: string[]): string[] {
  const requested = new Set(tableNames);
  // Build dependency edges (table -> tables it references) within the set.
  const deps = new Map<string, Set<string>>();
  for (const name of tableNames) {
    const cfg = findDeclaredTable(name);
    const set = new Set<string>();
    if (cfg) {
      for (const fk of cfg.foreignKeys ?? []) {
        try {
          const ref = fk.reference();
          const fName = getTableConfig(ref.foreignTable).name;
          if (fName !== name && requested.has(fName)) set.add(fName);
        } catch {
          // ignore
        }
      }
    }
    deps.set(name, set);
  }
  // Topological sort (Kahn); fall back to input order on cycles.
  const ordered: string[] = [];
  const remaining = new Set(tableNames);
  while (remaining.size > 0) {
    let progressed = false;
    for (const name of tableNames) {
      if (!remaining.has(name)) continue;
      const pending = Array.from(deps.get(name) ?? []).some((d) => remaining.has(d));
      if (!pending) {
        ordered.push(name);
        remaining.delete(name);
        progressed = true;
      }
    }
    if (!progressed) {
      for (const name of Array.from(remaining)) ordered.push(name);
      break;
    }
  }

  const statements: string[] = [];
  for (const name of ordered) {
    const cfg = findDeclaredTable(name);
    if (!cfg) continue;
    const createSQL = generateRemediationSQL(name, "missing-table", []);
    if (createSQL) statements.push(...splitStatements(createSQL));
    // Column coverage for tables that already exist but drifted.
    const alterSQL = generateRemediationSQL(
      name,
      "missing-columns",
      cfg.columns.map((c: any) => c.name),
    );
    if (alterSQL) statements.push(...splitStatements(alterSQL));
  }
  return statements;
}

// Split a multi-statement snippet on `;` boundaries while ignoring semicolons
// inside string literals. Good enough for the CREATE/ALTER snippets we emit
// — we never embed dollar-quoted blocks here.
function splitStatements(snippet: string): string[] {
  const out: string[] = [];
  let buf = "";
  let inSingle = false;
  for (let i = 0; i < snippet.length; i++) {
    const ch = snippet[i];
    if (ch === "'" && snippet[i - 1] !== "\\") inSingle = !inSingle;
    if (ch === ";" && !inSingle) {
      const s = buf.trim();
      if (s) out.push(s);
      buf = "";
    } else {
      buf += ch;
    }
  }
  const tail = buf.trim();
  if (tail) out.push(tail);
  return out;
}

async function liveSchema(): Promise<Map<string, Set<string>>> {
  const map = new Map<string, Set<string>>();
  const rows = (await db.execute(sql`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = current_schema()
  `)) as any;
  const list: any[] = Array.isArray(rows) ? rows : (rows.rows ?? []);
  for (const r of list) {
    const t = r.table_name as string;
    const c = r.column_name as string;
    if (!map.has(t)) map.set(t, new Set());
    map.get(t)!.add(c);
  }
  return map;
}

export function diffSchema(
  declared: TableInfo[],
  live: Map<string, Set<string>>,
): {
  declaredCount: number;
  liveCount: number;
  rows: SchemaDriftRow[];
  ok: boolean;
} {
  const rows: SchemaDriftRow[] = [];

  for (const t of declared) {
    const liveCols = live.get(t.name);
    if (!liveCols) {
      const missingCols = t.columns.map((c) => c.name);
      rows.push({
        table: t.name,
        status: "missing-table",
        missingColumns: missingCols,
        extraColumns: [],
        fixSQL: generateRemediationSQL(t.name, "missing-table", missingCols) ?? undefined,
      });
      continue;
    }
    const missing = t.columns.filter((c) => !liveCols.has(c.name)).map((c) => c.name);
    if (missing.length > 0) {
      rows.push({
        table: t.name,
        status: "missing-columns",
        missingColumns: missing,
        extraColumns: [],
        fixSQL: generateRemediationSQL(t.name, "missing-columns", missing) ?? undefined,
      });
    } else {
      rows.push({ table: t.name, status: "ok", missingColumns: [], extraColumns: [] });
    }
  }

  // Tables present in DB but not declared — informational only.
  const declaredNames = new Set(declared.map((d) => d.name));
  // Built-in tables we don't model in Drizzle but are part of operational
  // infrastructure (sessions, drizzle migration ledger, etc.).
  const ignoredExtras = new Set(["session", "__drizzle_migrations"]);
  for (const tName of Array.from(live.keys())) {
    if (!declaredNames.has(tName) && !ignoredExtras.has(tName)) {
      rows.push({ table: tName, status: "extra-table", missingColumns: [], extraColumns: Array.from(live.get(tName) ?? []) });
    }
  }

  const ok = rows.every((r) => r.status === "ok" || r.status === "extra-table");
  return { declaredCount: declared.length, liveCount: live.size, rows, ok };
}

export async function checkSchemaDrift(): Promise<{
  declaredCount: number;
  liveCount: number;
  rows: SchemaDriftRow[];
  ok: boolean;
}> {
  const declared = declaredTables();
  const live = await liveSchema();
  return diffSchema(declared, live);
}

// ---- Apply schema fix (Owner-only) ----
// Wraps the generated SQL in BEGIN/COMMIT, captures every executed statement
// to a JSONL audit log, and re-runs drift afterwards so the UI can refresh
// state in a single round-trip.

export type SchemaFixAuditEntry = {
  at: string;
  actorId: string | null;
  actorEmail: string | null;
  table: string;
  status: "missing-table" | "missing-columns";
  statements: string[];
  ok: boolean;
  error?: string;
  durationMs: number;
};

const AUDIT_LOG_DIR = path.resolve(process.cwd(), "logs");
const AUDIT_LOG_PATH = path.join(AUDIT_LOG_DIR, "release-gate-fixes.log");
const AUDIT_RING: SchemaFixAuditEntry[] = [];
const AUDIT_RING_LIMIT = 200;

function appendAudit(entry: SchemaFixAuditEntry): void {
  AUDIT_RING.push(entry);
  while (AUDIT_RING.length > AUDIT_RING_LIMIT) AUDIT_RING.shift();
  try {
    if (!fs.existsSync(AUDIT_LOG_DIR)) fs.mkdirSync(AUDIT_LOG_DIR, { recursive: true });
    fs.appendFileSync(AUDIT_LOG_PATH, JSON.stringify(entry) + "\n", "utf8");
  } catch (err) {
    console.error("[release-gate-fix] failed to persist audit entry:", (err as Error).message);
  }
  // Always log to stdout so production log aggregators capture it even if the
  // file write fails or the deploy is read-only.
  console.log(
    `[release-gate-fix] actor=${entry.actorEmail ?? entry.actorId ?? "unknown"} ` +
      `table=${entry.table} status=${entry.status} ok=${entry.ok} ` +
      `stmts=${entry.statements.length} durationMs=${entry.durationMs}` +
      (entry.error ? ` error=${entry.error}` : ""),
  );
}

export function listSchemaFixAudit(): SchemaFixAuditEntry[] {
  return AUDIT_RING.slice().reverse();
}

export async function applySchemaFix(args: {
  table: string;
  actorId: string | null;
  actorEmail: string | null;
}): Promise<{
  ok: boolean;
  applied: string[];
  error?: string;
  drift: Awaited<ReturnType<typeof checkSchemaDrift>>;
}> {
  const start = Date.now();
  // Always check current drift first so we apply the live remediation, never
  // a snapshot the operator might have been viewing.
  const driftBefore = await checkSchemaDrift();
  const row = driftBefore.rows.find((r) => r.table === args.table);
  if (!row) {
    throw new Error(`Table not tracked in schema drift: ${args.table}`);
  }
  if (row.status !== "missing-table" && row.status !== "missing-columns") {
    throw new Error(`No remediation needed for ${args.table} (status=${row.status})`);
  }
  const fixSQL = row.fixSQL ?? generateRemediationSQL(args.table, row.status, row.missingColumns);
  if (!fixSQL) {
    throw new Error(`Could not generate remediation SQL for ${args.table}`);
  }
  const statements = splitStatements(fixSQL);
  if (statements.length === 0) {
    throw new Error(`Generated remediation SQL was empty for ${args.table}`);
  }

  const client = await sessionPool.connect();
  let ok = false;
  let error: string | undefined;
  try {
    await client.query("BEGIN");
    try {
      for (const stmt of statements) {
        await client.query(stmt);
      }
      await client.query("COMMIT");
      ok = true;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* ignore */
      }
      error = (err as Error).message;
    }
  } finally {
    client.release();
  }

  // Bust the report cache so the next run reflects the change.
  cached = null;
  const driftAfter = ok ? await checkSchemaDrift() : driftBefore;

  const entry: SchemaFixAuditEntry = {
    at: new Date().toISOString(),
    actorId: args.actorId,
    actorEmail: args.actorEmail,
    table: args.table,
    status: row.status,
    statements,
    ok,
    error,
    durationMs: Date.now() - start,
  };
  appendAudit(entry);

  return { ok, applied: statements, error, drift: driftAfter };
}

// ---- Migration dry-run ----
export type MigrationDryRunRunner = (args: {
  client: any;
  capture: (sql: string) => void;
}) => Promise<void>;

export async function migrationDryRun(opts?: {
  pool?: { connect(): Promise<any> };
  runner?: MigrationDryRunRunner;
}): Promise<{
  ok: boolean;
  statementCount: number;
  statements: string[];
  error?: string;
  durationMs: number;
}> {
  const start = Date.now();
  const pool = opts?.pool ?? sessionPool;
  const runner: MigrationDryRunRunner =
    opts?.runner ??
    (async (args) => {
      const { runStartupMigrations } = await import("./index");
      await runStartupMigrations(args);
    });
  const client = await pool.connect();
  const captured: string[] = [];
  try {
    await client.query("BEGIN");
    try {
      await runner({ client, capture: (s) => captured.push(s.trim()) });
      await client.query("ROLLBACK");
      return {
        ok: true,
        statementCount: captured.length,
        statements: captured,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* ignore */
      }
      return {
        ok: false,
        statementCount: captured.length,
        statements: captured,
        error: (err as Error).message,
        durationMs: Date.now() - start,
      };
    }
  } finally {
    client.release();
  }
}

// ---- Integration smoke tests ----
export type IntegrationResult = {
  name: string;
  ok: boolean;
  latencyMs: number;
  message: string;
  skipped?: boolean;
};

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: any;
  const timeout = new Promise<never>((_, reject) => {
    t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(t);
  }
}

async function runOxioCheck(): Promise<IntegrationResult> {
  const start = Date.now();
  const { getOxioConfig } = await import("./oxio-client");
  const cfg = getOxioConfig();
  if (!cfg.configured) {
    return { name: "Dot API", ok: false, latencyMs: 0, message: "OXIO_KEY / OXIO_AUTH_TOKEN missing", skipped: true };
  }
  const envLabel = `env=${cfg.environment} base=${cfg.baseUrl}`;
  try {
    const res = await withTimeout(testOxioConnection(), 8000, "Dot");
    const warn = cfg.warning ? ` — WARNING: ${cfg.warning}` : "";
    return { name: "Dot API", ok: res.ok, latencyMs: Date.now() - start, message: `${res.message} (${envLabel})${warn}` };
  } catch (err) {
    return { name: "Dot API", ok: false, latencyMs: Date.now() - start, message: `${(err as Error).message} (${envLabel})` };
  }
}

async function runGeminiCheck(): Promise<IntegrationResult> {
  const start = Date.now();
  const key = process.env.AI_INTEGRATIONS_GEMINI_API_KEY;
  if (!key) {
    return { name: "Gemini", ok: false, latencyMs: 0, message: "AI_INTEGRATIONS_GEMINI_API_KEY missing", skipped: true };
  }
  try {
    const ai = new GoogleGenAI({
      apiKey: key,
      httpOptions: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL
        ? { apiVersion: "", baseUrl: process.env.AI_INTEGRATIONS_GEMINI_BASE_URL }
        : undefined,
    });
    const result = await withTimeout(
      ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [{ role: "user", parts: [{ text: "ping" }] }],
      }),
      10000,
      "Gemini",
    );
    const text = result.text || "";
    return {
      name: "Gemini",
      ok: text.length > 0,
      latencyMs: Date.now() - start,
      message: text.length > 0 ? `Reply: ${text.slice(0, 60).replace(/\n/g, " ")}` : "Empty response",
    };
  } catch (err) {
    return { name: "Gemini", ok: false, latencyMs: Date.now() - start, message: (err as Error).message };
  }
}

async function runOpenAiCheck(): Promise<IntegrationResult> {
  const start = Date.now();
  const key = process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
  if (!key) {
    return { name: "OpenAI", ok: false, latencyMs: 0, message: "AI_INTEGRATIONS_OPENAI_API_KEY missing", skipped: true };
  }
  try {
    const client = new OpenAI({
      apiKey: key,
      ...(process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ? { baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL } : {}),
    });
    // Minimal chat-completion ping (mirrors the Gemini check). The Replit
    // AI-integrations proxy does not support GET /models (returns 405), so a
    // models.list() call would falsely fail even when the key/proxy work.
    const res = await withTimeout(
      client.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 5,
      }),
      10000,
      "OpenAI",
    );
    const text = res?.choices?.[0]?.message?.content ?? "";
    return {
      name: "OpenAI",
      ok: text.length > 0,
      latencyMs: Date.now() - start,
      message: text.length > 0 ? `Reply: ${text.slice(0, 60).replace(/\n/g, " ")}` : "Empty response",
    };
  } catch (err) {
    return { name: "OpenAI", ok: false, latencyMs: Date.now() - start, message: (err as Error).message };
  }
}

async function runMcpHealth(): Promise<IntegrationResult> {
  const start = Date.now();
  try {
    const port = process.env.PORT || "5000";
    const url = `http://127.0.0.1:${port}/mcp/intelligence/health`;
    const r = await withTimeout(fetch(url), 5000, "MCP");
    if (!r.ok) {
      return { name: "Network Intelligence MCP", ok: false, latencyMs: Date.now() - start, message: `HTTP ${r.status}` };
    }
    const body = (await r.json().catch(() => ({}))) as any;
    return {
      name: "Network Intelligence MCP",
      ok: body.status === "healthy",
      latencyMs: Date.now() - start,
      message: body.status === "healthy" ? `Healthy (${body.activeSessions ?? 0} sessions)` : "Unhealthy",
    };
  } catch (err) {
    return { name: "Network Intelligence MCP", ok: false, latencyMs: Date.now() - start, message: (err as Error).message };
  }
}

async function runWorldMonitor(): Promise<IntegrationResult> {
  const start = Date.now();
  const url = process.env.ORCHESTRATOR_URL;
  if (!url) {
    return {
      name: "World Monitor",
      ok: false,
      latencyMs: 0,
      message: "ORCHESTRATOR_URL not set",
      skipped: true,
    };
  }
  try {
    const r = await withTimeout(fetch(url, { method: "GET" }), 6000, "World Monitor");
    return {
      name: "World Monitor",
      ok: r.status < 500,
      latencyMs: Date.now() - start,
      message: `HTTP ${r.status}`,
    };
  } catch (err) {
    return { name: "World Monitor", ok: false, latencyMs: Date.now() - start, message: (err as Error).message };
  }
}

async function runIpapiCheck(): Promise<IntegrationResult> {
  const start = Date.now();
  const proKey = process.env.IP_API_KEY;
  const name = proKey ? "IP geolocation (pro.ip-api.com)" : "IP geolocation (ipapi.co)";
  try {
    const url = proKey
      ? `https://pro.ip-api.com/json/8.8.8.8?key=${encodeURIComponent(proKey)}`
      : "https://ipapi.co/8.8.8.8/json/";
    const r = await withTimeout(
      fetch(url, { headers: { "User-Agent": "OXIO-WNOC/1.0" } }),
      6000,
      "IP geolocation",
    );
    if (r.status === 429) {
      // Upstream tier rate limit — the integration itself is wired correctly,
      // so report it as a graceful warning rather than a hard failure.
      return { name, ok: true, latencyMs: Date.now() - start, message: "Rate-limited by provider (external tier limit) — geolocation degrades to cache" };
    }
    if (!r.ok) {
      return { name, ok: false, latencyMs: Date.now() - start, message: `HTTP ${r.status}` };
    }
    const body = (await r.json().catch(() => ({}))) as any;
    if (proKey) {
      const ok = body.status === "success" && !!body.countryCode;
      return {
        name,
        ok,
        latencyMs: Date.now() - start,
        message: ok ? `Resolved 8.8.8.8 → ${body.countryCode}` : `Provider status: ${body.status ?? "unknown"}${body.message ? ` — ${body.message}` : ""}`,
      };
    }
    return {
      name,
      ok: !!body.country_code,
      latencyMs: Date.now() - start,
      message: body.country_code ? `Resolved 8.8.8.8 → ${body.country_code}` : "Unexpected response",
    };
  } catch (err) {
    // Never echo the key: only report the error message, which fetch/timeout
    // errors do not include the URL query string in.
    const msg = (err as Error).message.replace(proKey ?? "\u0000", "***");
    return { name, ok: false, latencyMs: Date.now() - start, message: msg };
  }
}

async function runDbPing(): Promise<IntegrationResult> {
  const start = Date.now();
  try {
    await withTimeout(db.execute(sql`SELECT 1`), 5000, "Neon DB");
    return { name: "Neon Postgres", ok: true, latencyMs: Date.now() - start, message: "SELECT 1 OK" };
  } catch (err) {
    return { name: "Neon Postgres", ok: false, latencyMs: Date.now() - start, message: (err as Error).message };
  }
}

export const INTEGRATION_CHECKS: Array<{ key: string; label: string; fn: () => Promise<IntegrationResult> }> = [
  { key: "int-db", label: "Neon Postgres", fn: runDbPing },
  { key: "int-oxio", label: "Dot API", fn: runOxioCheck },
  { key: "int-gemini", label: "Gemini", fn: runGeminiCheck },
  { key: "int-openai", label: "OpenAI", fn: runOpenAiCheck },
  { key: "int-mcp", label: "Network Intelligence MCP", fn: runMcpHealth },
  { key: "int-world-monitor", label: "World Monitor", fn: runWorldMonitor },
  { key: "int-ipapi", label: "IP geolocation", fn: runIpapiCheck },
];

export type SectionProgressFn = (key: string, phase: "start" | "done" | "failed", error?: string) => void;

export async function runIntegrationChecks(onProgress?: SectionProgressFn): Promise<IntegrationResult[]> {
  const results = await Promise.allSettled(
    INTEGRATION_CHECKS.map(async (c) => {
      onProgress?.(c.key, "start");
      try {
        const res = await c.fn();
        onProgress?.(c.key, res.ok || res.skipped ? "done" : "failed", res.ok || res.skipped ? undefined : res.message);
        return res;
      } catch (err) {
        onProgress?.(c.key, "failed", (err as Error).message);
        throw err;
      }
    }),
  );
  return results.map((r, i) => {
    const labels = INTEGRATION_CHECKS.map((c) => c.label);
    if (r.status === "fulfilled") return r.value;
    return {
      name: labels[i],
      ok: false,
      latencyMs: 0,
      message: (r.reason as Error)?.message || "Unknown error",
    };
  });
}

// ---- Scoring + release-note draft ----
export type ReleaseGateReport = {
  generatedAt: string;
  environment: string;
  secrets: SecretResult[];
  schema: Awaited<ReturnType<typeof checkSchemaDrift>>;
  migration: Awaited<ReturnType<typeof migrationDryRun>>;
  integrations: IntegrationResult[];
  score: {
    total: number;
    max: number;
    secrets: { points: number; max: number };
    schema: { points: number; max: number };
    integrations: { points: number; max: number };
    migration: { points: number; max: number };
    verdict: "green" | "yellow" | "red";
  };
  releaseNote: string;
};

export function computeScore(args: {
  secrets: SecretResult[];
  schema: Awaited<ReturnType<typeof checkSchemaDrift>>;
  migration: Awaited<ReturnType<typeof migrationDryRun>>;
  integrations: IntegrationResult[];
}): ReleaseGateReport["score"] {
  // Secrets (weight 3): proportion of REQUIRED secrets present.
  const required = args.secrets.filter((s) => s.required);
  const requiredPresent = required.filter((s) => s.present).length;
  const secretsRatio = required.length === 0 ? 1 : requiredPresent / required.length;
  const secretsPoints = +(secretsRatio * 3).toFixed(2);

  // Schema (weight 3): proportion of declared tables matching live DB.
  const total = args.schema.declaredCount || 1;
  const matched = args.schema.rows.filter((r) => r.status === "ok").length;
  const schemaRatio = matched / total;
  const schemaPoints = +(schemaRatio * 3).toFixed(2);

  // Integrations (weight 3): proportion of non-skipped checks that passed.
  const live = args.integrations.filter((i) => !i.skipped);
  const passed = live.filter((i) => i.ok).length;
  const intRatio = live.length === 0 ? 1 : passed / live.length;
  const intPoints = +(intRatio * 3).toFixed(2);

  // Migration dry-run (weight 1): ok or not.
  const migPoints = args.migration.ok ? 1 : 0;

  const totalScore = +(secretsPoints + schemaPoints + intPoints + migPoints).toFixed(2);

  let verdict: "green" | "yellow" | "red" = "red";
  if (totalScore >= 9) verdict = "green";
  else if (totalScore >= 7) verdict = "yellow";

  return {
    total: totalScore,
    max: 10,
    secrets: { points: secretsPoints, max: 3 },
    schema: { points: schemaPoints, max: 3 },
    integrations: { points: intPoints, max: 3 },
    migration: { points: migPoints, max: 1 },
    verdict,
  };
}

function renderReleaseNote(report: Omit<ReleaseGateReport, "releaseNote">): string {
  const { score, secrets, schema, migration, integrations, environment, generatedAt } = report;
  const missingRequired = secrets.filter((s) => s.required && !s.present);
  const driftRows = schema.rows.filter((r) => r.status !== "ok" && r.status !== "extra-table");
  const failedIntegrations = integrations.filter((i) => !i.ok && !i.skipped);

  const lines: string[] = [];
  lines.push(`## Release Gate — ${score.verdict.toUpperCase()} (${score.total}/${score.max})`);
  lines.push(`_Generated ${generatedAt} · environment: ${environment}_`);
  lines.push("");
  lines.push("### Score breakdown");
  lines.push(`- Secrets: ${score.secrets.points} / ${score.secrets.max}`);
  lines.push(`- Schema:  ${score.schema.points} / ${score.schema.max}`);
  lines.push(`- Integrations: ${score.integrations.points} / ${score.integrations.max}`);
  lines.push(`- Migration dry-run: ${score.migration.points} / ${score.migration.max}`);
  lines.push("");
  lines.push("### Checks passed");
  lines.push(`- ${secrets.filter((s) => s.required && s.present).length}/${secrets.filter((s) => s.required).length} required secrets present`);
  lines.push(`- ${schema.declaredCount - driftRows.length}/${schema.declaredCount} schema tables match live DB`);
  // Mirror computeScore: only count attempted (non-skipped) integrations so
  // ratios like "0/0" don't appear as "0/N" when the environment lacks
  // optional integrations.
  const attemptedIntegrations = integrations.filter((i) => !i.skipped);
  const skippedCount = integrations.length - attemptedIntegrations.length;
  const passedCount = attemptedIntegrations.filter((i) => i.ok).length;
  const skippedSuffix = skippedCount > 0 ? ` (${skippedCount} skipped)` : "";
  lines.push(`- ${passedCount}/${attemptedIntegrations.length} integration smoke tests passed${skippedSuffix}`);
  lines.push(`- Migration dry-run: ${migration.ok ? "OK" : "FAILED"} (${migration.statementCount} statements)`);
  if (missingRequired.length || driftRows.length || failedIntegrations.length || !migration.ok) {
    lines.push("");
    lines.push("### Issues");
    for (const s of missingRequired) lines.push(`- Missing required secret: \`${s.name}\` (${s.description})`);
    for (const d of driftRows) {
      if (d.status === "missing-table") lines.push(`- Missing table in live DB: \`${d.table}\``);
      else if (d.status === "missing-columns") lines.push(`- Missing columns on \`${d.table}\`: ${d.missingColumns.map((c) => `\`${c}\``).join(", ")}`);
    }
    for (const i of failedIntegrations) lines.push(`- Integration failure: ${i.name} — ${i.message}`);
    if (!migration.ok) lines.push(`- Migration dry-run failed: ${migration.error}`);
  }
  lines.push("");
  return lines.join("\n");
}

// ---- Cached runner ----
type CacheEntry = { at: number; report: ReleaseGateReport };
let cached: CacheEntry | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000;

export function getLastReport(): ReleaseGateReport | null {
  return cached?.report ?? null;
}

export async function runReleaseGate(opts?: {
  force?: boolean;
  onProgress?: SectionProgressFn;
}): Promise<ReleaseGateReport> {
  const onProgress = opts?.onProgress;
  if (!opts?.force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.report;
  }

  const generatedAt = new Date().toISOString();
  const environment = process.env.NODE_ENV || "development";

  const track = async <T>(key: string, p: Promise<T>): Promise<T> => {
    onProgress?.(key, "start");
    try {
      const v = await p;
      onProgress?.(key, "done");
      return v;
    } catch (err) {
      onProgress?.(key, "failed", (err as Error).message);
      throw err;
    }
  };

  // Run schema, integrations, migration in parallel.
  const [schemaCheck, integrations, migration] = await Promise.all([
    track(
      "schema",
      checkSchemaDrift().catch((err) => ({
        declaredCount: 0,
        liveCount: 0,
        rows: [] as SchemaDriftRow[],
        ok: false,
        _err: (err as Error).message,
      })),
    ),
    runIntegrationChecks(onProgress),
    track("migration", migrationDryRun()),
  ]);

  onProgress?.("secrets", "start");
  const secrets = snapshotSecrets();
  onProgress?.("secrets", "done");
  const score = computeScore({
    secrets,
    schema: schemaCheck as any,
    migration,
    integrations,
  });

  const partial: Omit<ReleaseGateReport, "releaseNote"> = {
    generatedAt,
    environment,
    secrets,
    schema: schemaCheck as any,
    migration,
    integrations,
    score,
  };
  const releaseNote = renderReleaseNote(partial);
  const report: ReleaseGateReport = { ...partial, releaseNote };

  cached = { at: Date.now(), report };
  return report;
}

// ---- Async run lifecycle (Task #596) ----
// The full release-gate run can take 90+ seconds (dominated by the migration
// dry-run), which strands browsers and proxies on a single blocking request.
// Instead, runs are started in the background and observed via a status
// endpoint that reports per-section progress plus the last completed report.

export type RunSectionStatus = "pending" | "running" | "done" | "failed";

export type RunSectionState = {
  key: string;
  label: string;
  status: RunSectionStatus;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  error?: string;
};

export type ReleaseGateRunState = {
  status: "idle" | "running" | "done" | "failed";
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  sections: RunSectionState[];
};

const SECTION_DEFS: Array<{ key: string; label: string }> = [
  { key: "secrets", label: "Secrets snapshot" },
  { key: "schema", label: "Schema drift" },
  { key: "migration", label: "Migration dry-run" },
  ...INTEGRATION_CHECKS.map((c) => ({ key: c.key, label: c.label })),
];

function freshSections(): RunSectionState[] {
  return SECTION_DEFS.map((s) => ({ key: s.key, label: s.label, status: "pending" as const }));
}

let runState: ReleaseGateRunState = { status: "idle", sections: [] };
let runInFlight: Promise<void> | null = null;

const DEFAULT_RUN_TIMEOUT_MS = 4 * 60 * 1000;

export type ReleaseGateExecutor = (onProgress: SectionProgressFn) => Promise<ReleaseGateReport>;

function applyProgress(state: ReleaseGateRunState): SectionProgressFn {
  return (key, phase, error) => {
    const section = state.sections.find((s) => s.key === key);
    if (!section) return;
    const now = new Date();
    if (phase === "start") {
      section.status = "running";
      section.startedAt = now.toISOString();
    } else {
      section.status = phase === "done" ? "done" : "failed";
      section.finishedAt = now.toISOString();
      if (section.startedAt) {
        section.durationMs = now.getTime() - new Date(section.startedAt).getTime();
      }
      if (error) section.error = error;
    }
  };
}

/**
 * Start a release-gate run in the background. Returns immediately.
 * Deduplicates: if a run is already in flight, no new run is started.
 */
export function startReleaseGateRun(opts?: {
  force?: boolean;
  timeoutMs?: number;
  executor?: ReleaseGateExecutor;
}): { started: boolean; state: ReleaseGateRunState } {
  if (runState.status === "running" && runInFlight) {
    return { started: false, state: runState };
  }

  const state: ReleaseGateRunState = {
    status: "running",
    startedAt: new Date().toISOString(),
    sections: freshSections(),
  };
  runState = state;

  const onProgress = applyProgress(state);
  const executor: ReleaseGateExecutor =
    opts?.executor ?? ((progress) => runReleaseGate({ force: opts?.force ?? true, onProgress: progress }));
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;

  runInFlight = (async () => {
    try {
      await withTimeout(executor(onProgress), timeoutMs, "Release gate run");
      state.status = "done";
    } catch (err) {
      state.status = "failed";
      state.error = (err as Error).message;
      // Any section still pending/running when the run dies is marked failed
      // so the UI never shows a perpetually-running step.
      for (const s of state.sections) {
        if (s.status === "running" || s.status === "pending") {
          s.status = "failed";
          s.error = s.error ?? "Run aborted: " + (err as Error).message;
        }
      }
      console.error("[release-gate] background run failed:", (err as Error).message);
    } finally {
      state.finishedAt = new Date().toISOString();
      runInFlight = null;
    }
  })();

  return { started: true, state };
}

/** Current run state plus the last completed report (if any). */
export function getReleaseGateStatus(): {
  run: ReleaseGateRunState;
  report: ReleaseGateReport | null;
} {
  return { run: runState, report: getLastReport() };
}

/** Test-only helper: reset the async run state and cached report. */
export function __resetReleaseGateRunStateForTests(): void {
  runState = { status: "idle", sections: [] };
  runInFlight = null;
  cached = null;
}
