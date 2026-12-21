import fs from "fs";
import path from "path";

/**
 * Codex Indexer (Task #170)
 *
 * Walks the repo and emits a structured catalog of every component, schema
 * table, API route, MCP tool/resource, integration, and env-var reference.
 * Uses lightweight regex/path-based parsing — no full AST is required.
 *
 * Output is consumed by:
 *   - server/routes-codex.ts (admin browser API)
 *   - server/routes-ai-assistant.ts (codex_search tool)
 */

const REPO_ROOT = process.cwd();
const EXCLUDE_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  ".git",
  "migrations",
  "uploads",
  "attached_assets",
  ".cache",
  ".local",
  "coverage",
]);

export interface CodexEntry {
  kind: "component" | "schema" | "api" | "mcp" | "integration" | "env";
  name: string;
  path: string;
  payload: Record<string, any>;
}

export interface CodexIndexResult {
  entries: CodexEntry[];
  generatedAt: string;
  stats: Record<string, number>;
}

function walk(dir: string, out: string[] = []): string[] {
  let items: fs.Dirent[];
  try {
    items = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const item of items) {
    if (EXCLUDE_DIRS.has(item.name)) continue;
    const full = path.join(dir, item.name);
    if (item.isDirectory()) {
      walk(full, out);
    } else if (item.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function relPath(absPath: string): string {
  return path.relative(REPO_ROOT, absPath).replace(/\\/g, "/");
}

function readSafe(absPath: string): string {
  try {
    return fs.readFileSync(absPath, "utf-8");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Components & Pages
// ---------------------------------------------------------------------------

function indexComponents(): CodexEntry[] {
  const dirs = ["client/src/components", "client/src/pages"];
  const componentFiles: string[] = [];
  for (const d of dirs) {
    const abs = path.join(REPO_ROOT, d);
    if (fs.existsSync(abs)) {
      walk(abs, componentFiles);
    }
  }
  const tsxFiles = componentFiles.filter((f) => /\.(tsx|jsx)$/.test(f));

  // Build importer index: who imports what
  const importerIndex = buildImporterIndex(tsxFiles);

  const entries: CodexEntry[] = [];
  for (const file of tsxFiles) {
    const rel = relPath(file);
    const content = readSafe(file);
    const exports = extractExports(content);
    const props = extractPropTypes(content);
    const usages = importerIndex.get(rel) || [];
    const isPage = rel.startsWith("client/src/pages/");
    const baseName = path.basename(rel, path.extname(rel));
    entries.push({
      kind: "component",
      name: baseName,
      path: rel,
      payload: {
        exports,
        props,
        kind: isPage ? "page" : "component",
        usageCount: usages.length,
        whereUsed: usages,
      },
    });
  }
  return entries;
}

function extractExports(content: string): string[] {
  const names = new Set<string>();
  const patterns = [
    /export\s+(?:default\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/g,
    /export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)/g,
    /export\s+class\s+([A-Za-z0-9_$]+)/g,
    /export\s+(?:type|interface)\s+([A-Za-z0-9_$]+)/g,
    /export\s+\{\s*([^}]+)\s*\}/g,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (re.source.includes("\\{")) {
        for (const part of m[1].split(",")) {
          const cleaned = part.trim().split(/\s+as\s+/i).pop()?.trim();
          if (cleaned) names.add(cleaned);
        }
      } else {
        names.add(m[1]);
      }
    }
  }
  if (/export\s+default\s+(?!function|class)/.test(content)) {
    names.add("default");
  }
  return Array.from(names).sort();
}

function extractPropTypes(content: string): string[] {
  // Best-effort: find Props interface/type and pull field names
  const props = new Set<string>();
  const interfaceRe = /(?:interface|type)\s+(\w*Props)\s*[=]?\s*\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = interfaceRe.exec(content)) !== null) {
    const body = m[2];
    const fieldRe = /^\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*[?:]/gm;
    let f: RegExpExecArray | null;
    while ((f = fieldRe.exec(body)) !== null) {
      props.add(f[1]);
    }
  }
  return Array.from(props).sort();
}

function buildImporterIndex(files: string[]): Map<string, string[]> {
  // Map of imported file (relative path) -> list of importers (relative paths)
  const allFiles = new Set(files.map(relPath));
  const index = new Map<string, string[]>();

  // Also include scripts under client/src that may import these
  const clientSrcAbs = path.join(REPO_ROOT, "client/src");
  const allClientFiles: string[] = [];
  if (fs.existsSync(clientSrcAbs)) {
    walk(clientSrcAbs, allClientFiles);
  }
  const scanFiles = allClientFiles.filter((f) => /\.(ts|tsx|js|jsx)$/.test(f));

  for (const file of scanFiles) {
    const rel = relPath(file);
    const content = readSafe(file);
    const importRe = /from\s+["']([^"']+)["']/g;
    let m: RegExpExecArray | null;
    while ((m = importRe.exec(content)) !== null) {
      const spec = m[1];
      const resolved = resolveImport(file, spec);
      if (resolved && allFiles.has(resolved) && resolved !== rel) {
        const list = index.get(resolved) || [];
        list.push(rel);
        index.set(resolved, list);
      }
    }
  }
  // dedupe
  for (const [k, v] of Array.from(index.entries())) {
    index.set(k, Array.from(new Set(v)).sort());
  }
  return index;
}

function resolveImport(fromFile: string, spec: string): string | null {
  let candidate: string | null = null;
  if (spec.startsWith("@/")) {
    candidate = path.join(REPO_ROOT, "client/src", spec.slice(2));
  } else if (spec.startsWith("./") || spec.startsWith("../")) {
    candidate = path.resolve(path.dirname(fromFile), spec);
  } else {
    return null;
  }
  const exts = [".tsx", ".ts", ".jsx", ".js"];
  for (const ext of exts) {
    if (fs.existsSync(candidate + ext)) return relPath(candidate + ext);
  }
  for (const ext of exts) {
    const idxFile = path.join(candidate, "index" + ext);
    if (fs.existsSync(idxFile)) return relPath(idxFile);
  }
  if (fs.existsSync(candidate)) return relPath(candidate);
  return null;
}

// ---------------------------------------------------------------------------
// Schema (Drizzle tables)
// ---------------------------------------------------------------------------

function indexSchema(): CodexEntry[] {
  const schemaFiles: string[] = [];
  const sharedAbs = path.join(REPO_ROOT, "shared");
  if (fs.existsSync(sharedAbs)) {
    walk(sharedAbs, schemaFiles);
  }
  const tsFiles = schemaFiles.filter((f) => /\.ts$/.test(f) && !f.endsWith(".d.ts"));

  // Find all server files for "where used" lookup
  const serverAbs = path.join(REPO_ROOT, "server");
  const allServerFiles: string[] = [];
  if (fs.existsSync(serverAbs)) {
    walk(serverAbs, allServerFiles);
  }
  const serverTsFiles = allServerFiles.filter((f) => /\.ts$/.test(f));

  const tables: Array<{ varName: string; tableName: string; defFile: string; columns: string[]; foreignKeys: string[] }> = [];

  for (const file of tsFiles) {
    const rel = relPath(file);
    const content = readSafe(file);
    const tableRe = /export\s+const\s+(\w+)\s*=\s*pgTable\s*\(\s*["']([^"']+)["']\s*,\s*\{([\s\S]*?)\n\}\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = tableRe.exec(content)) !== null) {
      const varName = m[1];
      const tableName = m[2];
      const body = m[3];
      const columns: string[] = [];
      const colRe = /^\s*(\w+)\s*:\s*(\w+)\s*\(/gm;
      let c: RegExpExecArray | null;
      while ((c = colRe.exec(body)) !== null) {
        columns.push(c[1]);
      }
      const fks: string[] = [];
      const fkRe = /references\s*\(\s*\(\s*\)\s*=>\s*([\w.]+)/g;
      let f: RegExpExecArray | null;
      while ((f = fkRe.exec(body)) !== null) {
        fks.push(f[1]);
      }
      tables.push({ varName, tableName, defFile: rel, columns, foreignKeys: fks });
    }
  }

  // Build "where used" mapping: which server files reference each table varName
  const usageMap = new Map<string, string[]>();
  for (const t of tables) usageMap.set(t.varName, []);
  for (const file of serverTsFiles) {
    const rel = relPath(file);
    const content = readSafe(file);
    for (const t of tables) {
      const wordRe = new RegExp(`\\b${t.varName}\\b`);
      if (wordRe.test(content)) {
        usageMap.get(t.varName)!.push(rel);
      }
    }
  }

  const entries: CodexEntry[] = tables.map((t) => ({
    kind: "schema",
    name: t.tableName,
    path: t.defFile,
    payload: {
      varName: t.varName,
      columnCount: t.columns.length,
      columns: t.columns,
      foreignKeys: t.foreignKeys,
      whereUsed: Array.from(new Set(usageMap.get(t.varName) || [])).sort(),
    },
  }));
  return entries;
}

// ---------------------------------------------------------------------------
// API routes
// ---------------------------------------------------------------------------

const AUTH_MW = ["requireAuth", "requireAdmin", "requireOwner", "requireBasicAuth", "requireStaff", "requireHmacAuth", "authenticateAcpKey"];

function indexApiRoutes(): CodexEntry[] {
  const serverAbs = path.join(REPO_ROOT, "server");
  if (!fs.existsSync(serverAbs)) return [];
  const all: string[] = [];
  walk(serverAbs, all);
  const routeFiles = all.filter((f) => /routes.*\.ts$/.test(path.basename(f)));

  const entries: CodexEntry[] = [];
  for (const file of routeFiles) {
    const rel = relPath(file);
    const content = readSafe(file);
    // Match any *.<httpMethod>("/path", ...) — covers app, router, and any
    // *Router variable. Captures middleware segment (everything between the
    // route string and the end of the registration call) so we can detect
    // requireAuth/requireAdmin/etc. We bound the middleware segment with a
    // line-based heuristic (stop at the first `=>`, `function`, or `(req`)
    // to avoid grabbing the whole handler body.
    const routeRe = /(\w+)\s*\.\s*(get|post|put|patch|delete)\s*\(\s*(["'`])([^"'`]+)\3\s*,([^]*?)(?:async\s*\(|\(\s*(?:req|_req|request)|function|=>)/g;
    let m: RegExpExecArray | null;
    while ((m = routeRe.exec(content)) !== null) {
      const objName = m[1];
      // Skip non-route calls (e.g., `array.get(0)`, `obj.post = ...`).
      if (!/^(app|router|.*[Rr]outer)$/.test(objName)) continue;
      const method = m[2].toUpperCase();
      const routePath = m[4];
      // Only catalog API paths; skip framework misuse where path is a regex.
      if (!routePath.startsWith("/")) continue;
      const middlewareSegment = m[5] || "";
      const auth = AUTH_MW.filter((mw) => new RegExp(`\\b${mw}\\b`).test(middlewareSegment));
      entries.push({
        kind: "api",
        name: `${method} ${routePath}`,
        path: rel,
        payload: {
          method,
          route: routePath,
          auth,
          authLabel: auth[0] || "public",
        },
      });
    }
  }

  // Deduplicate
  const seen = new Map<string, CodexEntry>();
  for (const e of entries) {
    const key = `${e.name}::${e.path}`;
    if (!seen.has(key)) seen.set(key, e);
  }
  return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// MCP tools / resources
// ---------------------------------------------------------------------------

function indexMcp(): CodexEntry[] {
  const serverAbs = path.join(REPO_ROOT, "server");
  if (!fs.existsSync(serverAbs)) return [];
  const all: string[] = [];
  walk(serverAbs, all);
  const mcpFiles = all.filter((f) => /mcp/i.test(path.basename(f)) && /\.ts$/.test(f));

  const entries: CodexEntry[] = [];
  for (const file of mcpFiles) {
    const rel = relPath(file);
    const content = readSafe(file);
    // server.tool("name", "desc", ...)
    const toolRe = /server\.tool\s*\(\s*["']([^"']+)["']\s*,\s*["']([^"']*)["']/g;
    let m: RegExpExecArray | null;
    while ((m = toolRe.exec(content)) !== null) {
      entries.push({
        kind: "mcp",
        name: m[1],
        path: rel,
        payload: { type: "tool", description: m[2] },
      });
    }
    const resourceRe = /server\.resource\s*\(\s*["']([^"']+)["']\s*,/g;
    let r: RegExpExecArray | null;
    while ((r = resourceRe.exec(content)) !== null) {
      entries.push({
        kind: "mcp",
        name: r[1],
        path: rel,
        payload: { type: "resource" },
      });
    }
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Integrations
// ---------------------------------------------------------------------------

interface IntegrationSpec {
  name: string;
  baseUrlEnv?: string;
  apiKeyEnv?: string;
  defaultBaseUrl?: string;
  source: string;
}

function indexIntegrations(): CodexEntry[] {
  const integrations: IntegrationSpec[] = [
    { name: "Dot API", baseUrlEnv: "OXIO_BASE_URL", apiKeyEnv: "OXIO_API_KEY", defaultBaseUrl: "https://staging.oxio.com", source: "server/oxio-client.ts" },
    { name: "Gemini AI", baseUrlEnv: "AI_INTEGRATIONS_GEMINI_BASE_URL", apiKeyEnv: "AI_INTEGRATIONS_GEMINI_API_KEY", source: "server/routes-ai-assistant.ts" },
    { name: "OpenAI", baseUrlEnv: "AI_INTEGRATIONS_OPENAI_BASE_URL", apiKeyEnv: "AI_INTEGRATIONS_OPENAI_API_KEY", source: "server/ai.ts" },
    { name: "Stripe", apiKeyEnv: "STRIPE_SECRET_KEY", source: "server/routes.ts" },
    { name: "Shopify", apiKeyEnv: "SHOPIFY_API_KEY", source: "server/routes.ts" },
    { name: "Replit Database", baseUrlEnv: "DATABASE_URL", source: "shared/db.ts" },
  ];

  const entries: CodexEntry[] = [];
  for (const spec of integrations) {
    const envsConsumed = [spec.baseUrlEnv, spec.apiKeyEnv].filter(Boolean) as string[];
    const reachable = envsConsumed.every((e) => !!process.env[e]);
    entries.push({
      kind: "integration",
      name: spec.name,
      path: spec.source,
      payload: {
        baseUrl: spec.baseUrlEnv ? process.env[spec.baseUrlEnv] || spec.defaultBaseUrl || null : spec.defaultBaseUrl || null,
        envVars: envsConsumed,
        reachable,
        source: spec.source,
      },
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Env vars
// ---------------------------------------------------------------------------

function indexEnvVars(): CodexEntry[] {
  const serverAbs = path.join(REPO_ROOT, "server");
  if (!fs.existsSync(serverAbs)) return [];
  const all: string[] = [];
  walk(serverAbs, all);
  const tsFiles = all.filter((f) => /\.ts$/.test(f));

  const usage = new Map<string, Set<string>>();
  for (const file of tsFiles) {
    const rel = relPath(file);
    const content = readSafe(file);
    const re = /process\.env\.([A-Z][A-Z0-9_]*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const name = m[1];
      const set = usage.get(name) || new Set<string>();
      set.add(rel);
      usage.set(name, set);
    }
  }

  const entries: CodexEntry[] = [];
  for (const [name, files] of Array.from(usage.entries())) {
    entries.push({
      kind: "env",
      name,
      path: "server/",
      payload: {
        whereUsed: Array.from(files).sort(),
        usageCount: files.size,
        present: !!process.env[name],
      },
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function generateCodexIndex(): Promise<CodexIndexResult> {
  const generatedAt = new Date().toISOString();
  const components = indexComponents();
  const schema = indexSchema();
  const api = indexApiRoutes();
  const mcp = indexMcp();
  const integrations = indexIntegrations();
  const env = indexEnvVars();

  const entries = [...components, ...schema, ...api, ...mcp, ...integrations, ...env];

  return {
    entries,
    generatedAt,
    stats: {
      component: components.length,
      schema: schema.length,
      api: api.length,
      mcp: mcp.length,
      integration: integrations.length,
      env: env.length,
      total: entries.length,
    },
  };
}
