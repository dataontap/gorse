import type { Express } from "express";
import fs from "fs";
import path from "path";

export const AUTH_MIDDLEWARE_NAMES = new Set([
  "requireAuth",
  "requireAdmin",
  "requireOwner",
  "requireBasicAuth",
  "requireStaff",
  "authenticateAcpKey",
  "requireHmacAuth",
]);

export interface AuditedRoute {
  method: string;
  path: string;
  auth: string[];
  authLabel: string;
  source: string;
  capability: string;
  description: string;
  handler: string;
}

export interface ReadmeRef {
  path: string;
  section: string;
  raw: string;
  /** HTTP methods called out on the same line (e.g. "POST /api/foo"). Empty if unspecified. */
  methods: string[];
  /** Auth posture keywords detected on the same line. Empty if unspecified. */
  authHints: string[];
}

export interface AuditEntry {
  method: string;
  path: string;
  auth: string[];
  authLabel: string;
  source: string;
  capability: string;
  description: string;
  status: "documented" | "partial" | "undocumented" | "stale";
  matchedRefs: string[];
  notes: string;
}

export interface AuditSummary {
  totalRoutes: number;
  documented: number;
  partial: number;
  undocumented: number;
  staleRefs: number;
  totalReadmeRefs: number;
  generatedAt: string;
}

export interface AuditReport {
  summary: AuditSummary;
  entries: AuditEntry[];
  staleEntries: AuditEntry[];
  capabilities: string[];
  authLabels: string[];
  prefixes: string[];
}

/**
 * Maintenance note: when a new route module is added under `server/`, add a
 * corresponding entry here so the audit's `source` column attributes routes
 * to the right file. Order matters — more specific prefixes must come before
 * broader ones (e.g. `/api/admin/api-audit` before `/api/admin`). Without an
 * entry, routes fall back to `server/routes.ts`.
 */
const SOURCE_BY_PREFIX: Array<{ prefix: string; source: string; capability?: string }> = [
  { prefix: "/api/admin/api-audit", source: "server/routes-api-audit.ts", capability: "Admin Tooling" },
  { prefix: "/api/admin/media-content", source: "server/routes-media-content.ts", capability: "Help Center & CMS" },
  { prefix: "/api/media", source: "server/routes-media-content.ts", capability: "Help Center & CMS" },
  { prefix: "/api/cms/ai", source: "server/routes-cms-ai.ts", capability: "Help Center & CMS" },
  { prefix: "/api/cms/angular-export", source: "server/routes-angular-export.ts", capability: "Help Center & CMS" },
  { prefix: "/api/cms", source: "server/routes-cms.ts", capability: "Help Center & CMS" },
  { prefix: "/api/help", source: "server/routes-help-articles.ts", capability: "Help Center & CMS" },
  { prefix: "/api/crm", source: "server/routes-crm.ts", capability: "Subscriber Lifecycle & CRM" },
  { prefix: "/api/wnoc/intelligence", source: "server/routes-intelligence.ts", capability: "Network Intelligence & Alerting" },
  { prefix: "/api/admin/sso", source: "server/sso/sso-routes.ts", capability: "Identity & Access (SSO)" },
  { prefix: "/api/sso", source: "server/sso/sso-routes.ts", capability: "Identity & Access (SSO)" },
  { prefix: "/scim", source: "server/sso/scim-routes.ts", capability: "Identity & Access (SCIM)" },
  { prefix: "/api/scim", source: "server/sso/scim-routes.ts", capability: "Identity & Access (SCIM)" },
  { prefix: "/api/acp", source: "server/acp-routes.ts", capability: "eSIM / SIM Authentication" },
  { prefix: "/api/campaigns", source: "server/routes-campaigns.ts", capability: "Campaigns, Promotions & Promo Codes" },
  { prefix: "/api/admin/esim-auth", source: "server/routes-esim-auth.ts", capability: "eSIM / SIM Authentication" },
  { prefix: "/api/admin/risk", source: "server/routes-risk.ts", capability: "Risk Management" },
  { prefix: "/api/ai-assistant", source: "server/routes-ai-assistant.ts", capability: "AI Assistants & Agents" },
  { prefix: "/api/v1/subscribers", source: "server/routes-staff-subscriber.ts", capability: "Subscriber Lifecycle & CRM" },
  { prefix: "/api/v1", source: "server/routes-subscriber.ts", capability: "Subscriber Lifecycle & CRM" },
  { prefix: "/api/coverage", source: "server/routes-coverage-check.ts", capability: "Number Portability & Coverage" },
  { prefix: "/api/devices", source: "server/routes-device-intelligence.ts", capability: "Subscriber Lifecycle & CRM" },
  { prefix: "/uploads/cms", source: "server/routes.ts (static mount)", capability: "Help Center & CMS" },
  { prefix: "/api-docs", source: "server/routes.ts (swagger-ui)", capability: "Documentation" },
  { prefix: "/mcp/intelligence", source: "server/mcp-intelligence-server.ts", capability: "Network Intelligence & Alerting" },
  { prefix: "/mcp/stream", source: "server/http-stream.ts", capability: "AI Assistants & Agents" },
];

const CAPABILITY_BY_PATTERN: Array<{ pattern: RegExp; capability: string }> = [
  { pattern: /^\/api\/(plans|templates|lifecycle|data-configurations|tax|restricted-destinations|specialized-shortcodes|advanced-(call|message)-routing)/, capability: "Plan Design & Catalog" },
  { pattern: /^\/api\/admin\/(invites|users|role-management|leave|privacy|notifications|activity-dashboard|ai-config|secrets|ethos|roadmap)/, capability: "Admin Tooling" },
  { pattern: /^\/api\/admin\//, capability: "Admin Tooling" },
  { pattern: /^\/api\/(brands|organizations|suppliers|wholesale|brand-network|ims|peering|sbc)/, capability: "Brand, Organization & Supplier Management" },
  { pattern: /^\/api\/(payments|payment-methods|orders|invoices|statements|tax)/, capability: "Billing, Payments & Orders" },
  { pattern: /^\/api\/(wnoc|api-health|insights|world-monitor|user-lookup|cpni)/, capability: "Network Operations (WNOC)" },
  { pattern: /^\/api\/(intelligence|alerts|situation-reports)/, capability: "Network Intelligence & Alerting" },
  { pattern: /^\/api\/(mops|change-requests)/, capability: "Maintenance Operations (MOPs)" },
  { pattern: /^\/api\/(ota|cell-broadcasts|broadcast)/, capability: "OTA & Cell Broadcast" },
  { pattern: /^\/api\/(coverage|portability|number-port)/, capability: "Number Portability & Coverage" },
  { pattern: /^\/api\/(campaigns|promotions|promo-codes)/, capability: "Campaigns, Promotions & Promo Codes" },
  { pattern: /^\/api\/(business-planning|wholesale-contracts|valuation)/, capability: "Business Planning & Wholesale Contracts" },
  { pattern: /^\/api\/(ai|agents|ai-assistant)/, capability: "AI Assistants & Agents" },
  { pattern: /^\/api\/(help|cms|knowledge|articles)/, capability: "Help Center & CMS" },
  { pattern: /^\/api\/(subscribers|subscription|users|groups|tickets|activity-logs|devices)/, capability: "Subscriber Lifecycle & CRM" },
  { pattern: /^\/api\/(auth|login|logout|callback|sso|scim)/, capability: "Identity & Access" },
  { pattern: /^\/api\/v1\/subscribers/, capability: "Subscriber Lifecycle & CRM" },
  { pattern: /^\/api\/v1\//, capability: "Subscriber Lifecycle & CRM" },
  { pattern: /^\/uploads\//, capability: "Help Center & CMS" },
  { pattern: /^\/mcp\//, capability: "Network Intelligence & Alerting" },
  { pattern: /^\/ws/, capability: "Realtime / WebSocket" },
];

export function inferSource(routePath: string): string {
  for (const entry of SOURCE_BY_PREFIX) {
    if (routePath === entry.prefix || routePath.startsWith(entry.prefix + "/")) {
      return entry.source;
    }
  }
  return "server/routes.ts";
}

export function inferCapability(routePath: string): string {
  for (const entry of SOURCE_BY_PREFIX) {
    if ((routePath === entry.prefix || routePath.startsWith(entry.prefix + "/")) && entry.capability) {
      return entry.capability;
    }
  }
  for (const { pattern, capability } of CAPABILITY_BY_PATTERN) {
    if (pattern.test(routePath)) return capability;
  }
  return "Other";
}

export function describeRoute(method: string, routePath: string): string {
  const segments = routePath.split("/").filter(Boolean);
  const meaningful = segments
    .filter((s) => !/^[:{]/.test(s) && !["api", "v1", "v2", "admin"].includes(s))
    .map((s) => s.replace(/[-_]/g, " "));
  const noun = meaningful.length > 0 ? meaningful.join(" / ") : routePath;
  switch (method.toUpperCase()) {
    case "GET":
      return /\/(:|\{)/.test(routePath) ? `Fetch ${noun}` : `List or fetch ${noun}`;
    case "POST":
      return `Create or trigger action on ${noun}`;
    case "PUT":
      return `Replace ${noun}`;
    case "PATCH":
      return `Update ${noun}`;
    case "DELETE":
      return `Delete ${noun}`;
    default:
      return `${method} ${noun}`;
  }
}

export function authLabelFromList(auth: string[]): string {
  if (auth.length === 0) return "public";
  // Order: pick the most restrictive
  const order = ["requireOwner", "requireAdmin", "requireStaff", "requireAuth", "requireBasicAuth", "authenticateAcpKey", "requireHmacAuth"];
  for (const name of order) {
    if (auth.includes(name)) {
      switch (name) {
        case "requireOwner": return "owner";
        case "requireAdmin": return "admin";
        case "requireStaff": return "staff";
        case "requireAuth": return "session";
        case "requireBasicAuth": return "basic-auth";
        case "authenticateAcpKey": return "acp-key";
        case "requireHmacAuth": return "hmac";
      }
    }
  }
  return "custom";
}

function getMountPath(layer: any): string {
  const re = layer?.regexp;
  if (!re) return "";
  if (re.fast_slash) return "";
  if (re.fast_star) return "";
  const src: string = re.source;
  // Patterns: ^\/api\/foo\/?(?=\/|$)  OR  ^\/api\/foo\/?$
  const m = src.match(/^\^?\\\/(.+?)\\\/\?(?:\(\?\=\\\/\|\$\)|\$)?/);
  if (!m) return "";
  let p = "/" + m[1].replace(/\\\//g, "/");
  // Strip any remaining regex artifacts at end
  p = p.replace(/\(\?:.*$/, "");
  return p;
}

interface CollectorState {
  routes: AuditedRoute[];
  staticMounts: Set<string>;
}

function walkLayer(stack: any[], basePath: string, inheritedAuth: string[], state: CollectorState) {
  const pendingAuthByPath: Map<string, string[]> = new Map();
  const seenRouterAtPath: Set<string> = new Set();

  for (const layer of stack) {
    if (layer.route) {
      const fullPath = basePath + layer.route.path;
      const methods = Object.keys(layer.route.methods || {}).filter((m) => layer.route.methods[m] && m !== "_all");
      const routeStack = layer.route.stack || [];
      const handlerLayer = routeStack[routeStack.length - 1];
      const handlerName = handlerLayer?.name || "anonymous";
      const routeAuth = routeStack.map((s: any) => s.name).filter((n: string) => AUTH_MIDDLEWARE_NAMES.has(n));
      const allAuth = dedupe([...inheritedAuth, ...routeAuth]);
      for (const m of methods) {
        const method = m.toUpperCase();
        const route: AuditedRoute = {
          method,
          path: fullPath,
          auth: allAuth,
          authLabel: authLabelFromList(allAuth),
          source: inferSource(fullPath),
          capability: inferCapability(fullPath),
          description: describeRoute(method, fullPath),
          handler: handlerName,
        };
        state.routes.push(route);
      }
    } else if (layer.name === "router" && layer.handle?.stack) {
      const mountPath = getMountPath(layer);
      const fullBase = basePath + mountPath;
      const pending = pendingAuthByPath.get(mountPath) || [];
      seenRouterAtPath.add(mountPath);
      walkLayer(layer.handle.stack, fullBase, dedupe([...inheritedAuth, ...pending]), state);
    } else if (typeof layer.handle === "function") {
      const name = layer.name;
      const mountPath = getMountPath(layer);
      if (AUTH_MIDDLEWARE_NAMES.has(name)) {
        if (mountPath === "") {
          // Router-level use(requireAuth) - applies to all subsequent routes in this stack
          inheritedAuth.push(name);
        } else {
          const list = pendingAuthByPath.get(mountPath) || [];
          list.push(name);
          pendingAuthByPath.set(mountPath, list);
        }
      } else if (name === "serveStatic" || name === "static" || name === "bound dispatch") {
        // Track static mounts so we can flag them
        if (mountPath) {
          const auth = dedupe([...inheritedAuth, ...(pendingAuthByPath.get(mountPath) || [])]);
          const fullPath = basePath + mountPath + "/*";
          state.staticMounts.add(`${fullPath}::${auth.join(",")}`);
          state.routes.push({
            method: "STATIC",
            path: fullPath,
            auth,
            authLabel: authLabelFromList(auth),
            source: inferSource(basePath + mountPath),
            capability: inferCapability(basePath + mountPath),
            description: `Static file mount ${basePath + mountPath}`,
            handler: name || "static",
          });
        }
      } else if (name === "swaggerInitFn" || name === "<anonymous>" || name === "" || !name) {
        // Possibly swagger - if we are at /api-docs, register as a virtual route
        if (mountPath === "" && basePath === "/api-docs") {
          // already handled at top level
        }
      }
    }
  }
}

function dedupe<T>(arr: T[]): T[] {
  return Array.from(new Set(arr));
}

export function walkExpressApp(app: Express): AuditedRoute[] {
  const state: CollectorState = { routes: [], staticMounts: new Set() };
  const router = (app as any)._router;
  if (!router?.stack) return [];
  walkLayer(router.stack, "", [], state);

  // Inject known mounts that aren't represented as routes (e.g. /api-docs swagger UI, /mcp/intelligence MCP)
  // Detect them by scanning the top-level stack for path prefixes.
  for (const layer of router.stack) {
    const mp = getMountPath(layer);
    if (mp === "/api-docs" && !state.routes.some((r) => r.path.startsWith("/api-docs"))) {
      state.routes.push({
        method: "GET",
        path: "/api-docs",
        auth: ["requireBasicAuth"],
        authLabel: "basic-auth",
        source: "server/routes.ts (swagger-ui)",
        capability: "Documentation",
        description: "Swagger UI for Dot API",
        handler: "swaggerUi",
      });
    }
  }

  // Add MCP and websocket routes that are mounted outside the standard router stack
  if (!state.routes.some((r) => r.path.startsWith("/mcp/intelligence"))) {
    state.routes.push({
      method: "POST",
      path: "/mcp/intelligence",
      auth: [],
      authLabel: "public",
      source: "server/mcp-intelligence-server.ts",
      capability: "Network Intelligence & Alerting",
      description: "MCP Streamable HTTP transport for network intelligence ingestion",
      handler: "mcpServer",
    });
  }
  if (!state.routes.some((r) => r.path.startsWith("/mcp/stream"))) {
    state.routes.push({
      method: "POST",
      path: "/mcp/stream",
      auth: [],
      authLabel: "public",
      source: "server/http-stream.ts",
      capability: "AI Assistants & Agents",
      description: "HTTP streaming transport for AI agent interactions",
      handler: "httpStream",
    });
  }
  if (!state.routes.some((r) => r.path === "/ws")) {
    state.routes.push({
      method: "WS",
      path: "/ws",
      auth: [],
      authLabel: "public",
      source: "server/websocket.ts",
      capability: "Realtime / WebSocket",
      description: "WebSocket broadcast of plan creation events",
      handler: "wsManager",
    });
  }

  // Deduplicate routes by (method + normalized path + authLabel + source).
  // Express occasionally double-registers the same route (e.g. via aliased
  // mount paths or repeated app.use calls) which inflates inventory counts
  // and creates noisy duplicate rows in the audit report.
  const seen = new Map<string, AuditedRoute>();
  for (const r of state.routes) {
    const key = `${r.method}::${normalizePath(r.path)}::${r.authLabel}::${r.source}`;
    if (!seen.has(key)) seen.set(key, r);
  }
  const unique = Array.from(seen.values());

  // Sort: by path, then method
  unique.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));
  return unique;
}

// =============================
// README parsing
// =============================

const README_PATH_RE = /\/(?:api|mcp|uploads|ws|api-docs|scim)(?:[\/\w\-{}*:.\?=&]+)?/g;
const METHOD_RE = /\b(GET|POST|PUT|PATCH|DELETE|WS|STATIC)\b/g;

const AUTH_HINT_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bowner[- ]only\b|\bowner\b/i, label: "owner" },
  { re: /\badmin[- ]only\b|\badmin\b/i, label: "admin" },
  { re: /\bstaff\b/i, label: "staff" },
  { re: /\bsession\b|\blogged[- ]in\b|\bauthenticated\s+user\b/i, label: "session" },
  { re: /\bbasic[- ]auth(?:entication)?\b/i, label: "basic-auth" },
  { re: /\bACP[- ]?key\b|\bauthenticateAcpKey\b/i, label: "acp-key" },
  { re: /\bHMAC\b|\brequireHmacAuth\b/i, label: "hmac" },
  { re: /\bpublic\b|\bunauthenticated\b|\bno\s+auth\b/i, label: "public" },
];

function detectMethods(line: string): string[] {
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  METHOD_RE.lastIndex = 0;
  while ((m = METHOD_RE.exec(line)) !== null) {
    found.add(m[1].toUpperCase());
  }
  return Array.from(found);
}

function detectAuthHints(line: string): string[] {
  const found = new Set<string>();
  for (const { re, label } of AUTH_HINT_PATTERNS) {
    if (re.test(line)) found.add(label);
  }
  return Array.from(found);
}

export function parseReadmeRefs(readmePath?: string): ReadmeRef[] {
  const filepath = readmePath || path.join(process.cwd(), "README.md");
  if (!fs.existsSync(filepath)) return [];
  const content = fs.readFileSync(filepath, "utf-8");
  const lines = content.split("\n");
  const refs: ReadmeRef[] = [];
  let currentSection = "Top";
  let sectionAuthHints: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      currentSection = headingMatch[1].trim();
      sectionAuthHints = detectAuthHints(currentSection);
      continue;
    }
    let m: RegExpExecArray | null;
    README_PATH_RE.lastIndex = 0;
    const lineMethods = detectMethods(line);
    const lineAuth = detectAuthHints(line);
    // Look at the immediately preceding non-blank line as well — auth/method
    // are often on a heading or label just above the path.
    let context = "";
    for (let j = i - 1; j >= 0 && j >= i - 2; j--) {
      if (lines[j].trim()) { context = lines[j]; break; }
    }
    const contextMethods = detectMethods(context);
    const contextAuth = detectAuthHints(context);
    const methods = dedupe([...lineMethods, ...contextMethods]);
    const authHints = dedupe([...lineAuth, ...contextAuth, ...sectionAuthHints]);

    while ((m = README_PATH_RE.exec(line)) !== null) {
      let raw = m[0];
      raw = raw.replace(/[).,;:>]+$/, "");
      if (!raw.startsWith("/")) continue;
      const normalized = normalizePath(raw);
      refs.push({ path: normalized, section: currentSection, raw, methods, authHints });
    }
  }

  // Deduplicate by (path, section, methods, authHints)
  const seen = new Set<string>();
  return refs.filter((r) => {
    const key = `${r.path}::${r.section}::${r.methods.join(",")}::${r.authHints.join(",")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Whether a route's auth label is compatible with a README hint. */
export function authHintMatches(routeLabel: string, hint: string): boolean {
  if (routeLabel === hint) return true;
  // Owner is more restrictive than admin; admin satisfies "admin" hint
  if (hint === "session" && (routeLabel === "owner" || routeLabel === "admin" || routeLabel === "staff")) return true;
  return false;
}

export function normalizePath(p: string): string {
  // Convert :param to {param}, lowercase, strip trailing slash
  let n = p.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
  if (n.length > 1 && n.endsWith("/")) n = n.slice(0, -1);
  return n;
}

// =============================
// OpenAPI spec generation (driven by the route walker)
// =============================

const OPENAPI_HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "head",
  "options",
]);

/** Map an Dot auth label to an OpenAPI security requirement list. */
function securityForAuthLabel(authLabel: string): Array<Record<string, string[]>> {
  switch (authLabel) {
    case "public":
      return [];
    case "basic-auth":
      return [{ basicAuth: [] }];
    case "hmac":
      return [{ hmacAuth: [] }];
    case "api-key":
    case "sensor-key":
      return [{ apiKeyAuth: [] }];
    case "acp-key":
      return [{ acpKey: [] }];
    // session / admin / owner / staff / agent / partner all ride the session cookie
    default:
      return [{ sessionAuth: [] }];
  }
}

/** Extract `{param}` path parameters from a normalized path. */
function openApiPathParams(normalized: string): Array<Record<string, unknown>> {
  const params: Array<Record<string, unknown>> = [];
  const re = /\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    params.push({ name: m[1], in: "path", required: true, schema: { type: "string" } });
  }
  return params;
}

/**
 * Build the OpenAPI `paths` object (plus the `tags` list and a coverage key
 * set) directly from the walked Express routes. This guarantees the published
 * spec documents *every* registered route — no hand-maintained list to drift.
 *
 * - WebSocket and static-mount "methods" are surfaced as `get` operations with
 *   a transport note (OpenAPI only models real HTTP verbs).
 * - `coveredKeys` is keyed by the ORIGINAL route method + normalized path so
 *   the audit reconciler can confirm spec coverage without re-deriving it.
 */
export function buildOpenApiPaths(routes: AuditedRoute[]): {
  paths: Record<string, Record<string, unknown>>;
  tags: Array<{ name: string }>;
  coveredKeys: Set<string>;
} {
  const paths: Record<string, Record<string, unknown>> = {};
  const tagSet = new Set<string>();
  const coveredKeys = new Set<string>();

  for (const route of routes) {
    const normalized = normalizePath(route.path);
    let httpMethod = route.method.toLowerCase();
    let transportNote = "";
    if (route.method === "WS") {
      httpMethod = "get";
      transportNote = " (WebSocket upgrade endpoint)";
    } else if (route.method === "STATIC") {
      httpMethod = "get";
      transportNote = " (static file mount)";
    }
    if (!OPENAPI_HTTP_METHODS.has(httpMethod)) continue;

    coveredKeys.add(`${route.method}::${normalized}`);
    tagSet.add(route.capability);

    const authMiddleware = route.auth.length ? route.auth.join(", ") : "none";
    const operation: Record<string, unknown> = {
      tags: [route.capability],
      summary: (route.description || `${route.method} ${normalized}`) + transportNote,
      description: [
        `**Auth:** ${route.authLabel} (middleware: ${authMiddleware})`,
        `**Source:** ${route.source}`,
        `**Capability:** ${route.capability}`,
      ].join("\n\n"),
      operationId: `${route.method}_${normalized}`
        .replace(/[^A-Za-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, ""),
      security: securityForAuthLabel(route.authLabel),
      responses: {
        "200": { description: "Success" },
        ...(route.authLabel !== "public"
          ? {
              "401": { description: "Authentication required" },
              "403": { description: "Forbidden — insufficient role or scope" },
            }
          : {}),
      },
    };

    const params = openApiPathParams(normalized);
    if (params.length) operation.parameters = params;

    paths[normalized] = paths[normalized] || {};
    // First writer wins (e.g. a STATIC get shouldn't clobber a real GET).
    if (!(httpMethod in paths[normalized])) {
      paths[normalized][httpMethod] = operation;
    }
  }

  const tags = Array.from(tagSet)
    .sort()
    .map((name) => ({ name }));

  return { paths, tags, coveredKeys };
}

// =============================
// Reconciliation
// =============================

export function reconcileAudit(
  routes: AuditedRoute[],
  refs: ReadmeRef[],
  openApiKeys?: Set<string>,
): AuditReport {
  const refByPath = new Map<string, ReadmeRef[]>();
  for (const ref of refs) {
    const list = refByPath.get(ref.path) || [];
    list.push(ref);
    refByPath.set(ref.path, list);
  }

  const matchedRefPaths = new Set<string>();
  const entries: AuditEntry[] = [];

  for (const route of routes) {
    const norm = normalizePath(route.path);
    const normBase = norm.replace(/\/\*$/, "");
    let status: AuditEntry["status"] = "undocumented";
    let matchedRefs: string[] = [];
    const noteParts: string[] = [];

    // Direct match (try both with and without trailing /*)
    const directKeys = [norm, normBase];
    const directHits: ReadmeRef[] = [];
    for (const key of directKeys) {
      const hit = refByPath.get(key);
      if (hit) {
        directHits.push(...hit);
        matchedRefPaths.add(key);
      }
    }

    if (directHits.length > 0) {
      // Default to documented; downgrade to partial if method/auth mismatches
      const methodMismatch = directHits.some(
        (r) => r.methods.length > 0 && !r.methods.includes(route.method),
      );
      const authMismatch = directHits.some(
        (r) =>
          r.authHints.length > 0 &&
          !r.authHints.some((h) => authHintMatches(route.authLabel, h)),
      );
      const anyMethodMatch = directHits.some(
        (r) => r.methods.length === 0 || r.methods.includes(route.method),
      );
      const anyAuthMatch = directHits.some(
        (r) =>
          r.authHints.length === 0 ||
          r.authHints.some((h) => authHintMatches(route.authLabel, h)),
      );

      matchedRefs = directHits.map((r) => `${r.raw} — ${r.section}`);

      if (anyMethodMatch && anyAuthMatch && !methodMismatch && !authMismatch) {
        status = "documented";
      } else {
        status = "partial";
        if (methodMismatch && !anyMethodMatch) {
          const declared = dedupe(directHits.flatMap((r) => r.methods)).join(", ");
          noteParts.push(`README documents method(s) ${declared} for this path; code exposes ${route.method}.`);
        }
        if (authMismatch && !anyAuthMatch) {
          const declared = dedupe(directHits.flatMap((r) => r.authHints)).join(", ");
          noteParts.push(`README implies auth posture (${declared}); code requires ${route.authLabel}.`);
        }
        if (noteParts.length === 0) {
          noteParts.push("README mentions this path but specifics (method/auth) only partially align.");
        }
      }
    } else {
      // Wildcard / prefix match: README mentions parent like /api/help/public/*
      const partials: ReadmeRef[] = [];
      for (const [refPath, refList] of Array.from(refByPath.entries())) {
        const refStripped = refPath.replace(/\/\*$/, "");
        if (refPath.endsWith("/*") && (normBase === refStripped || normBase.startsWith(refStripped + "/"))) {
          partials.push(...refList);
          matchedRefPaths.add(refPath);
        } else if (normBase.startsWith(refPath + "/") && refPath.split("/").length >= 3) {
          // README documents a parent path; treat as partial
          partials.push(...refList);
          matchedRefPaths.add(refPath);
        }
      }
      if (partials.length > 0) {
        status = "partial";
        matchedRefs = partials.map((r) => `${r.raw} — ${r.section}`);
        noteParts.push("README documents a parent or wildcard path; specific path/method not listed.");
      }
    }

    // OpenAPI coverage: the published spec is generated from this same route
    // walk, so every registered route is documented there. Treat spec coverage
    // as authoritative for the "documented" status while preserving any README
    // cross-references for richer context.
    if (openApiKeys && openApiKeys.has(`${route.method}::${norm}`)) {
      status = "documented";
      matchedRefs = dedupe([...matchedRefs, "OpenAPI spec (auto-generated) — GET /api/docs/openapi"]);
      if (directHits.length === 0 && noteParts.length === 0) {
        noteParts.push("Documented in the auto-generated OpenAPI spec covering the full route surface.");
      }
    }

    entries.push({
      method: route.method,
      path: route.path,
      auth: route.auth,
      authLabel: route.authLabel,
      source: route.source,
      capability: route.capability,
      description: route.description,
      status,
      matchedRefs: dedupe(matchedRefs),
      notes: noteParts.join(" "),
    });
  }

  // Stale refs: README paths that didn't match any route
  const staleEntries: AuditEntry[] = [];
  for (const [refPath, refList] of Array.from(refByPath.entries())) {
    if (matchedRefPaths.has(refPath)) continue;
    // Skip top-level documentation/feature URLs that aren't really endpoints
    if (refPath === "/api" || refPath === "/api/" || refPath === "/api-docs") {
      // /api-docs is real but already handled
      continue;
    }
    // Strip wildcard for final entry display
    const displayPath = refPath;
    const ref = refList[0];
    staleEntries.push({
      method: "—",
      path: displayPath,
      auth: [],
      authLabel: "—",
      source: "README.md",
      capability: ref.section || "Other",
      description: `Referenced in README section: ${ref.section}`,
      status: "stale",
      matchedRefs: refList.map((r) => `${r.raw} — ${r.section}`),
      notes: "Referenced in README but not implemented in code.",
    });
  }

  const documented = entries.filter((e) => e.status === "documented").length;
  const partial = entries.filter((e) => e.status === "partial").length;
  const undocumented = entries.filter((e) => e.status === "undocumented").length;

  const summary: AuditSummary = {
    totalRoutes: entries.length,
    documented,
    partial,
    undocumented,
    staleRefs: staleEntries.length,
    totalReadmeRefs: refByPath.size,
    generatedAt: new Date().toISOString(),
  };

  const capabilities = dedupe([...entries, ...staleEntries].map((e) => e.capability)).sort();
  const authLabels = dedupe(entries.map((e) => e.authLabel)).sort();
  const prefixes = dedupe(entries.flatMap((e) => meaningfulPrefixesOf(e.path))).sort();

  return { summary, entries, staleEntries, capabilities, authLabels, prefixes };
}

/**
 * Return the 1-level and (where useful) 2-level prefixes for a route path.
 * `/api/admin/foo/bar` → ["/api", "/api/admin"]
 * `/api/v1/subscribers/123` → ["/api", "/api/v1"]
 * `/api/wnoc/alerts` → ["/api", "/api/wnoc"]
 * `/mcp/intelligence` → ["/mcp", "/mcp/intelligence"]
 * `/ws` → ["/ws"]
 */
export function meaningfulPrefixesOf(routePath: string): string[] {
  const segs = routePath.split("/").filter(Boolean);
  if (segs.length === 0) return ["/"];
  const out: string[] = ["/" + segs[0]];
  if (segs.length >= 2 && !segs[1].startsWith(":") && !segs[1].startsWith("{")) {
    out.push("/" + segs[0] + "/" + segs[1]);
  }
  return out;
}

// =============================
// Markdown report
// =============================

export function generateMarkdownReport(report: AuditReport): string {
  const { summary, entries, staleEntries } = report;
  const lines: string[] = [];

  lines.push("# Dot — API Audit");
  lines.push("");
  lines.push(`Generated: ${summary.generatedAt}`);
  lines.push("");
  lines.push("This report compares every Express route registered by the running");
  lines.push("server against the API surface referenced in `README.md`. It is");
  lines.push("produced by the **API Audit** tab in the Developers (Dot API) admin");
  lines.push("page (`/admin/developers` → API Audit) and by the");
  lines.push("`/api/admin/api-audit/report` endpoint.");
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(`- **Total routes inventoried**: ${summary.totalRoutes}`);
  lines.push(`- **Documented in README**: ${summary.documented}`);
  lines.push(`- **Partially documented** (parent/wildcard match): ${summary.partial}`);
  lines.push(`- **Undocumented in README**: ${summary.undocumented}`);
  lines.push(`- **Stale README references** (in docs but not in code): ${summary.staleRefs}`);
  lines.push(`- **Distinct README path references**: ${summary.totalReadmeRefs}`);
  lines.push("");
  lines.push("Status legend:");
  lines.push("- `documented` — README mentions this exact path.");
  lines.push("- `partial` — README mentions a parent or wildcard path (e.g. `/api/help/public/*`).");
  lines.push("- `undocumented` — Route exists in code but the README does not mention it.");
  lines.push("- `stale` — README mentions a path that no longer (or does not yet) exist in code.");
  lines.push("");
  lines.push("## Recommended README Fixes");
  lines.push("");
  if (summary.undocumented === 0 && summary.partial === 0 && summary.staleRefs === 0) {
    lines.push("- README is in sync with the registered API surface. No fixes required.");
  } else {
    if (summary.undocumented > 0) {
      lines.push(`- Add ${summary.undocumented} undocumented route(s) to the appropriate Capabilities section, or explicitly mark them as internal.`);
    }
    if (summary.partial > 0) {
      lines.push(`- Reconcile ${summary.partial} partially documented route(s) — listed below with the specific mismatch (method, auth, or only covered by a wildcard).`);
    }
    if (summary.staleRefs > 0) {
      lines.push(`- Remove or update ${summary.staleRefs} README reference(s) that point to paths that no longer exist in the code.`);
    }
  }
  lines.push("");

  // ============================================================
  // Gap-focused sections (one-line recommendation per gap)
  // ============================================================
  const undocumented = entries.filter((e) => e.status === "undocumented");
  const partials = entries.filter((e) => e.status === "partial");

  const groupByCapability = (items: AuditEntry[]) => {
    const map = new Map<string, AuditEntry[]>();
    for (const it of items) {
      const list = map.get(it.capability) || [];
      list.push(it);
      map.set(it.capability, list);
    }
    return map;
  };

  const recommendForUndocumented = (e: AuditEntry): string =>
    `Add a ${e.method} \`${e.path}\` entry under **${e.capability}** in README.md (auth: ${e.authLabel}, source: ${e.source}).`;

  const recommendForPartial = (e: AuditEntry): string => {
    if (e.notes) return `${e.notes} → Update README to match (method=${e.method}, auth=${e.authLabel}).`;
    return `Clarify README coverage for ${e.method} \`${e.path}\` (auth=${e.authLabel}).`;
  };

  const recommendForStale = (e: AuditEntry): string =>
    `Remove or update README reference \`${e.path}\` (mentioned in **${e.capability}**) — no matching route is registered.`;

  if (partials.length > 0) {
    lines.push("## Partially Documented Routes");
    lines.push("");
    lines.push("Each row pairs the gap with a one-line recommendation.");
    lines.push("");
    const grouped = groupByCapability(partials);
    for (const cap of Array.from(grouped.keys()).sort()) {
      lines.push(`### ${cap}`);
      lines.push("");
      lines.push("| Method | Path | Auth | Recommendation |");
      lines.push("|---|---|---|---|");
      for (const e of grouped.get(cap)!) {
        lines.push(`| ${e.method} | \`${e.path}\` | ${e.authLabel} | ${recommendForPartial(e)} |`);
      }
      lines.push("");
    }
  }

  if (undocumented.length > 0) {
    lines.push("## Undocumented Routes");
    lines.push("");
    lines.push("Each row pairs the gap with a one-line recommendation.");
    lines.push("");
    const grouped = groupByCapability(undocumented);
    for (const cap of Array.from(grouped.keys()).sort()) {
      lines.push(`### ${cap}`);
      lines.push("");
      lines.push("| Method | Path | Auth | Recommendation |");
      lines.push("|---|---|---|---|");
      for (const e of grouped.get(cap)!) {
        lines.push(`| ${e.method} | \`${e.path}\` | ${e.authLabel} | ${recommendForUndocumented(e)} |`);
      }
      lines.push("");
    }
  }

  if (staleEntries.length > 0) {
    lines.push("## Stale README References");
    lines.push("");
    lines.push("These paths appear in `README.md` but no matching route is registered in the running server.");
    lines.push("");
    lines.push("| Path | Mentioned In | Recommendation |");
    lines.push("|---|---|---|");
    for (const s of staleEntries) {
      lines.push(`| \`${s.path}\` | ${s.capability} | ${recommendForStale(s)} |`);
    }
    lines.push("");
  }

  // Full inventory grouped by capability
  const grouped = new Map<string, AuditEntry[]>();
  for (const e of entries) {
    const list = grouped.get(e.capability) || [];
    list.push(e);
    grouped.set(e.capability, list);
  }
  const capabilities = Array.from(grouped.keys()).sort();

  lines.push("## Routes by Capability Area");
  lines.push("");
  for (const capability of capabilities) {
    const items = grouped.get(capability)!;
    items.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));
    const docCount = items.filter((i) => i.status === "documented").length;
    const partCount = items.filter((i) => i.status === "partial").length;
    const undocCount = items.filter((i) => i.status === "undocumented").length;
    lines.push(`### ${capability}`);
    lines.push("");
    lines.push(`*${items.length} route(s) — ${docCount} documented, ${partCount} partial, ${undocCount} undocumented*`);
    lines.push("");
    lines.push("| Method | Path | Auth | Source | Status | README Refs |");
    lines.push("|---|---|---|---|---|---|");
    for (const item of items) {
      const refs = item.matchedRefs.length > 0 ? item.matchedRefs.map((r) => `\`${r}\``).join("<br>") : "—";
      lines.push(
        `| ${item.method} | \`${item.path}\` | ${item.authLabel} | ${item.source} | ${item.status} | ${refs} |`
      );
    }
    lines.push("");
  }

  lines.push("---");
  lines.push("");
  lines.push("Regenerate this report by either:");
  lines.push("");
  lines.push("- Clicking **Export Markdown** on the Developers → API Audit tab");
  lines.push("  (the endpoint `GET /api/admin/api-audit/report?format=markdown`");
  lines.push("  is gated by `requireAdmin` session auth, so it must be called");
  lines.push("  from a logged-in admin browser session — `curl -u …` will not");
  lines.push("  work).");
  lines.push("- Or running the offline generator from the project root:");
  lines.push("");
  lines.push("```bash");
  lines.push("npx tsx scripts/generate-api-audit.ts");
  lines.push("```");
  lines.push("");
  return lines.join("\n");
}

export function buildAudit(app: Express): AuditReport {
  const routes = walkExpressApp(app);
  const refs = parseReadmeRefs();
  const { coveredKeys } = buildOpenApiPaths(routes);
  return reconcileAudit(routes, refs, coveredKeys);
}
