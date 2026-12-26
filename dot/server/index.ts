import {checkoutRoutes} from "./checkout/routes";
import {checkinRoutes} from "./checkins";
import {stripeWebhook} from "./checkout/stripe";
import {acpCheckout} from "./checkout/acp";
import {accessRoutes} from "./checkout/access";
import {esimMcp} from "./checkout/mcp";
import {paygRoutes} from "./checkout/payg";
import {rewardRoutes} from "./checkout/rewards";
import {reconcile} from "./checkout/fulfill";
import {dotRoutes} from "./dot-routes";
import express, { type Request, Response, NextFunction } from "express";
import { createServer } from "http";
import { BRANDIQ_CANONICAL_CAPTURE_DDL } from "./brandiq-reporting-ddl";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { subscriberPortalBoundary } from "./portal-boundary";
import { registerAuthRoutes } from "./auth-routes";
import { brandWorkspaceBoundary, BRAND_WORKSPACE_DDL } from "./brand-workspace-access";
import { BRAND_NOTIFICATION_DDL } from "./brand-notifications";
import { registerDevTestLoginRoute } from "./dev-test-login";
import { seedWalkthroughScenarios } from "./walkthrough-scenarios";
import { walkthroughRecorderRouter } from "./walkthrough-recorder-routes";
import { installWalkthroughDefaults } from "./walkthrough-defaults";
import { expireWalkthroughClaims } from "./walkthrough-jobs";
import { setupVite, serveStatic, log } from "./vite";
import { sessionPool } from "@shared/db";
import { apiLogger } from "./middleware/api-logger";
import { scheduleLogCleanup, scheduleCoverageSync, scheduleMediaCleanup, scheduleCodexRegenerate, scheduleLeakageDetector, scheduleBrandMcpPull } from "./scheduler";
import { startOxioAlertNotificationService } from "./oxio-alert-notify";
import { startRiskAlertScheduler, ensureDefaultAlertConfigs } from "./risk-alerts";
import {
  ensureDefaultInvestigationSlaConfigs,
  startInvestigationSlaScheduler,
} from "./investigations-sla";
import { startBossReconciliationScheduler } from "./boss-reconciliation-scheduler";
import { startServiceFulfillmentWorker } from "./service-fulfillment-worker";
import { mountOxioUsageReceiver } from "./oxio-usage-receiver";
import { startAutoReloadWorker } from "./auto-reload-worker";
import { ensureMigrationInitialProjects } from "./migration/engine";
import { startMigrationWorker } from "./migration/worker";
import { startMigrationSimulationWorker } from "./migration/simulation-worker";
import { seedAiAgents } from "./storage";
import { seedGlobalPlanTemplates, seedPlansAndTemplates } from "./plan-seed";
import { PAYG_CATALOG_CORRECTION_SQL } from "./payg-catalog-correction";
import { seedDeveloperOnboardingMedia } from "./developer-onboarding-seed";
import { seedOxioInfographicMedia } from "./oxio-infographic-seed";
import { seedSecurityDocsMedia } from "./security-docs-seed";
import { seedRoamWebDesignSkill } from "./roam-skill-seed";
import { seedServiceProfiles } from "./service-profile-seed";
import { seedNetworkSliceCatalog } from "./network-slice-seed";
import { fixConnectionTypes } from "./fix-connection-types";
import {
  isRecoveryMode,
  shouldSkipAutomaticJobs,
  RECOVERY_MODE_MESSAGE,
  recoveryModeRequestGate,
} from "./recovery-mode";
import { DatabaseAvailability } from "./database-availability";
import { isDatabaseConnectionError, onDatabaseConnectionFailure, reportDatabaseConnectionFailure } from "../shared/database-errors";

import { CLERK_PROXY_PATH, clerkProxyMiddleware } from "./middlewares/clerkProxyMiddleware";
import { clerkRequestMiddleware, clerkIdentityBridge, cookieWriteOriginGuard, isClerkConfigured } from "./clerk-auth";
import { CLERK_AUTH_DDL } from "./clerk-auth-ddl";

const databaseAvailability = new DatabaseAvailability();
onDatabaseConnectionFailure(databaseAvailability.markUnavailable);
const probeDatabase = () => databaseAvailability.probe(async () => {
  const client = await sessionPool.connect();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.query("SELECT 1"),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error("Database readiness timeout"), { code: "08006" })), 5_000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    // Discard the dedicated probe client, including any still-running query.
    client.release(true);
  }
});

const PgSession = connectPgSimple(session);

// Process-level safety net: never let a stray async error take the site down
// silently. Unhandled rejections are logged and the process keeps running;
// uncaught exceptions are logged with a stack trace and the process exits
// gracefully so the platform restarts it cleanly.
process.on("unhandledRejection", (reason: any) => {
  if (isDatabaseConnectionError(reason)) {
    reportDatabaseConnectionFailure(reason);
    console.error("[db] asynchronous database connection failed; services paused");
    return;
  }
  console.error(
    "[fatal-guard] Unhandled promise rejection:",
    reason instanceof Error ? reason.stack || reason.message : reason,
  );
});
process.on("uncaughtException", (err: any) => {
  if (isDatabaseConnectionError(err)) {
    reportDatabaseConnectionFailure(err);
    console.error("[db] database transport disconnected; services paused");
    return;
  }
  console.error("[fatal-guard] Uncaught exception:", err?.stack || err);
  // Give the log a moment to flush, then exit so the platform restarts us.
  setTimeout(() => process.exit(1), 250).unref();
  process.exitCode = 1;
});

// Validate required environment variables at startup
if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET environment variable is required for secure session management");
}

if (!process.env.WNOC_API_KEY) {
  throw new Error("WNOC_API_KEY environment variable is required for HMAC authentication");
}

if (!process.env.WNOC_API_SECRET) {
  throw new Error("WNOC_API_SECRET environment variable is required for HMAC authentication");
}

const app = express();

// Trust proxy for production deployment (Replit load balancer)
app.set('trust proxy', 1);

// Managed Clerk Frontend API proxy. Mounted FIRST: it streams raw bytes to the
// identity provider and must sit in front of the recovery gate, availability
// gate and every body parser (parsed bodies cannot be re-streamed). It is a
// no-op outside production.
if (!isClerkConfigured()) {
  console.error("⚠️  CLERK_SECRET_KEY / CLERK_PUBLISHABLE_KEY are not configured. Browser sign-in will not work until they are.");
}
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());

// Recovery mode is a deliberately narrow auth/navigation posture. Install it
// before availability checks, sessions, and API logging so rejected requests
// cannot create audit rows, invoke route handlers, or contact integrations.
app.use(recoveryModeRequestGate);

// Reject unsupported provider traffic before general body parsers, session
// storage and logging. Recovery mode still takes precedence.
mountOxioUsageReceiver(app, () => process.env, () => Date.now(), async value => {
  const { observeBrandReload } = await import("./auto-reload-brands");
  return observeBrandReload(value);
});

// Public and database-free so the UI can state the restricted posture before
// a user signs in or while the database maintenance page is active.
app.get("/api/recovery-status", (_req, res) => {
  const recoveryMode = isRecoveryMode();
  const automaticJobsPaused = shouldSkipAutomaticJobs();
  res.json({
    recoveryMode,
    automaticJobsPaused,
    ...(recoveryMode
      ? { message: RECOVERY_MODE_MESSAGE }
      : automaticJobsPaused
        ? { message: "Automatic startup jobs are paused (APP_SKIP_AUTOMATIC_JOBS=1)." }
        : {}),
  });
});

// ---- Startup readiness gate (Task #591) ----
// The HTTP port is bound immediately at boot so deployment health checks on
// "/" get an answer within a couple of seconds, while startup migrations and
// route registration are still running in the background. Until the app is
// fully wired, this gate (registered FIRST, before body parsing / sessions /
// anything that touches the database) short-circuits every request:
//   - "/" and other browser GET/HEAD navigations get a tiny 200 "starting up"
//     page that auto-refreshes, so both the health checker and any early
//     visitor are satisfied without touching the DB.
//   - API / MCP / webhook callers get a 503 with Retry-After so well-behaved
//     clients retry instead of misinterpreting a half-initialized response.
// Once `appReady` flips to true this middleware is a single boolean check.
app.use(databaseAvailability.middleware);
stripeWebhook(app,reconcile);
acpCheckout(app);
accessRoutes(app);
import {inbound} from './inbox/receive';
inbound(app);
esimMcp(app);
// Machine protocol authenticates before parsing and never enters session or API logging middleware.
app.use("/api/walkthrough-recorder", walkthroughRecorderRouter);

// Skip the global JSON parser for endpoints which need their exact request
// bytes for HMAC verification. Their route-local parsers capture bytes without
// retaining or logging the raw payload.
// installs its OWN express.json with a `verify` hook that captures the
// raw bytes for HMAC verification. If the global parser ran first, the
// verify hook on the second parser would never fire (body-parser only
// processes once), and signed requests would be rejected.
app.use((req, res, next) => {
  if (
    req.path.startsWith("/mcp/brand-exclusions") ||
    req.path === "/api/boss/callback"
  ) return next();
  return express.json({ limit: "10mb" })(req, res, next);
});
app.use(express.urlencoded({ extended: false, limit: "10mb" }));

export const sessionMiddleware = session({
  store: new PgSession({
    pool: sessionPool as any,
    tableName: "session",
    // Recovery and jobs-paused boots must not issue CREATE TABLE against an
    // unknown/incomplete DB. Existing session storage is required for local
    // authentication to work.
    createTableIfMissing: !shouldSkipAutomaticJobs(),
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 30 * 24 * 60 * 60 * 1000,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
  },
});

app.use(sessionMiddleware);

// Verified identity (Clerk) → local application user. The express-session
// store above is retained ONLY for app context (role previews, brand
// workspace, step-up elevation) and is bound to the verified identity by the
// bridge; it never authenticates anyone on its own in Clerk mode.
app.use(clerkRequestMiddleware());
app.use(clerkIdentityBridge);
app.use(cookieWriteOriginGuard);
dotRoutes(app);
checkoutRoutes(app);
checkinRoutes(app);
paygRoutes(app);
rewardRoutes(app);
app.use(brandWorkspaceBoundary);
app.use(subscriberPortalBoundary);

// WNOC API logging middleware (logs all API calls with geolocation)
if (!isRecoveryMode()) {
  app.use(apiLogger);
}

// Endpoints whose response bodies contain sensitive activation/QR/key material.
// We avoid capturing their JSON bodies into the request log to prevent leakage.
const SENSITIVE_LOG_PATH_RE =
  /^\/api\/(boss\/callback|external\/v1\/(free-esim(\/.*)?|custom-gpt\/esim\/resend)|captive-portal(\/.*)?|(v1\/)?(auth\/(?:login|link|user)|invites\/accept|crm\/users(\/[^/]+\/(?:password|activate|signin(?:\/.*)?))?|agent-crm\/users\/[^/]+\/activate|admin\/oxio-lines|admin\/developer\/oxio\/(?:status|identity-repair)|admin\/users\/[^/]+\/oxio\/(resend-esim|activate-line|port-in)|admin\/acp-(?:keys|invitations)|admin\/brands\/[^/]+\/captive-portal(\/.*)?|me\/captive-portal(\/.*)?|me\/oxio\/(resend-esim|activate-line|port-in(?:-status)?)|me\/payg-offer(\/.*)?|me\/line|users\/[^/]+\/line|me\/subscriptions\/[^/]+\/esim-activation|me\/esim\/request|me\/advanced-routing(\/.*)?|me\/voice-assistant(\/.*)?|me\/connectivity-events(\/.*)?|curp\/lookup|curp\/cpni-ack|curp\/deactivation-requests|admin\/curp|admin\/access-requests\/[^/]+\/approve|wnoc\/subscriber\/[^/]+\/network-profile|user360\/(me|users\/[^/]+)|me\/network360(\/.*)?|agents\/(network360|brand-onboarding|my-network|lithelp)\/(chat|cpni-ack)|admin\/lithelp(\/.*)?|agents\/harness(\/.*)?|me\/security(\/.*)?|me\/referral|commons(\/.*)?|admin\/walkthroughs(\/.*)?|acp(\/.*)?))/;

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  const isSensitive = /^\/api\/(admin\/inbox|notifications|v1\/me\/tickets|crm\/tickets|support-agent\/tickets)(\/|$)/i.test(path) || SENSITIVE_LOG_PATH_RE.test(path) || path.startsWith("/api/portal/") ||
    /^\/api\/website(\/|$)/.test(path) ||
    /^\/api\/(?:brand-workspace|admin\/brandadmin)(\/|$)/.test(path) ||
    /^\/api\/(?:v1\/)?(?:me\/communications|me\/preferences|me\/plans|plans|admin\/plans|catalog\/plans|templates|subscribers)(\/|$)/.test(path) ||
    /^\/api\/(?:v1\/)?(?:me\/auto-reload|admin\/auto-reload-live-test|webhooks\/oxio\/usage)(\/|$)/.test(path) ||
    /^\/api\/(?:v1\/)?me\/plan-balances(?:\/|$)/.test(path) ||
    /^\/api\/admin\/users\/[^/]+\/api-logs$/.test(path) || /^\/api\/crm\/users\/[^/]+\/devices$/.test(path) ||
    /^\/api\/(?:v1\/)?(?:wnoc\/observability|admin\/mcp-oauth|admin\/migration|admin\/boss\/diagnostics)(\/|$)/.test(path);
  let capturedJsonResponse: Record<string, any> | undefined = undefined;

  const originalResJson = res.json;
  res.json = function (bodyJson, ...args) {
    if (!isSensitive) capturedJsonResponse = bodyJson;
    return originalResJson.apply(res, [bodyJson, ...args]);
  };

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      if (capturedJsonResponse) {
        logLine += ` :: ${JSON.stringify(capturedJsonResponse)}`;
      }

      if (logLine.length > 80) {
        logLine = logLine.slice(0, 79) + "…";
      }

      log(logLine);
    }
  });

  next();
});

export async function runStartupMigrations(opts?: { client?: any; capture?: (sql: string) => void }) {
  const ownClient = !opts?.client;
  const client = opts?.client ?? (await sessionPool.connect());
  const capture = opts?.capture;
  // When a shared client is passed in (release-gate migration dry-run), the
  // whole run executes inside one BEGIN…ROLLBACK transaction. Any statement
  // that fails — even one whose error is deliberately swallowed by a
  // `.catch()` at the call site — would abort that transaction and make every
  // subsequent statement fail with "current transaction is aborted". Wrapping
  // each statement in a SAVEPOINT keeps a swallowed failure local. Normal
  // startup (own client, autocommit) is unchanged.
  let savepointSeq = 0;
  // Count every statement that fails — even ones whose errors are
  // deliberately swallowed by a `.catch()` at the call site. The caller
  // (runStartupMigrationsIfNeeded) refuses to record the "schema is
  // current" hash when any statement failed, so the next boot retries the
  // full self-healing pass instead of skipping it.
  let failedStatements = 0;
  const countFailure = (err: unknown): never => {
    failedStatements++;
    throw err;
  };
  const exec = ownClient
    ? capture
      ? async (sql: string, params?: any[]) => {
          capture(sql);
          return client.query(sql, params).catch(countFailure);
        }
      : (sql: string, params?: any[]) => client.query(sql, params).catch(countFailure)
    : async (sql: string, params?: any[]) => {
        const sp = `mig_sp_${++savepointSeq}`;
        await client.query(`SAVEPOINT ${sp}`);
        try {
          capture?.(sql);
          const result = await client.query(sql, params);
          await client.query(`RELEASE SAVEPOINT ${sp}`);
          return result;
        } catch (err) {
          failedStatements++;
          await client.query(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => {});
          throw err;
        }
      };
  try {
    for (const statement of BRAND_WORKSPACE_DDL) await exec(statement);
    for (const statement of CLERK_AUTH_DDL) await exec(statement);
    await exec(`
      CREATE TABLE IF NOT EXISTS business_plans (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        country TEXT NOT NULL DEFAULT 'USA',
        launch_month TEXT NOT NULL DEFAULT '2025-01',
        years_of_operation INTEGER NOT NULL DEFAULT 5,
        inputs JSONB NOT NULL DEFAULT '{}',
        scenarios JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    // Task #202: tag plans with the wholesale partner's organization (and
    // optional brand) so the Partner role only sees its own plans. Both
    // columns are nullable. Legacy rows are backfilled below to the oldest
    // (canonical "house") organization — the only deterministic owner since
    // the table has no `created_by`. See migrations/0009_business_plans_org_scope.sql.
    await exec(`ALTER TABLE business_plans ADD COLUMN IF NOT EXISTS organization_id VARCHAR REFERENCES organizations(id) ON DELETE CASCADE`);
    await exec(`ALTER TABLE business_plans ADD COLUMN IF NOT EXISTS brand_id VARCHAR REFERENCES brands(id) ON DELETE SET NULL`);
    await exec(`CREATE INDEX IF NOT EXISTS business_plans_organization_id_idx ON business_plans(organization_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS business_plans_brand_id_idx ON business_plans(brand_id)`);
    // Backfill: assign every un-scoped legacy plan to the canonical
    // "house" org (the unique brand-owning org for single-tenant
    // installs, or the oldest organization otherwise). Best-effort
    // attribution since `business_plans` has no `created_by` column.
    // Non-destructive: admin/owner can reassign in-app via the editor
    // (PUT /api/business-plans/:id accepts organizationId/brandId).
    // Idempotent — touches only NULL rows. Mirrors
    // migrations/0009_business_plans_org_scope.sql.
    await exec(`
      DO $$
      DECLARE
        brand_orgs INT;
        target_org VARCHAR;
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM organizations) THEN RETURN; END IF;
        SELECT COUNT(DISTINCT organization_id) INTO brand_orgs
          FROM brands WHERE organization_id IS NOT NULL;
        IF brand_orgs = 1 THEN
          SELECT DISTINCT organization_id INTO target_org
            FROM brands WHERE organization_id IS NOT NULL LIMIT 1;
        ELSE
          SELECT id INTO target_org
            FROM organizations ORDER BY created_at ASC NULLS LAST LIMIT 1;
        END IF;
        IF target_org IS NOT NULL THEN
          UPDATE business_plans SET organization_id = target_org WHERE organization_id IS NULL;
        END IF;
      END $$;
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS ai_assistant_threads (
        user_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        messages TEXT NOT NULL DEFAULT '[]',
        updated_at TIMESTAMP DEFAULT NOW() NOT NULL
      )
    `);
    // Task #505: Business Intelligence catalog + dedicated BI agent thread.
    // `points` / `powered_by` / `config` are JSON-encoded text (not text[]) to
    // dodge neon-http array parsing; `kind`/`route`/`config` keep the schema
    // extensible for future functional dashboards.
    await exec(`
      CREATE TABLE IF NOT EXISTS bi_semantic_layers (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        points TEXT NOT NULL DEFAULT '[]',
        created_by VARCHAR,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS bi_dashboards (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        powered_by TEXT NOT NULL DEFAULT '[]',
        kind TEXT NOT NULL DEFAULT 'catalog',
        route TEXT,
        config TEXT,
        created_by VARCHAR,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS bi_assistant_threads (
        user_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        messages TEXT NOT NULL DEFAULT '[]',
        updated_at TIMESTAMP DEFAULT NOW() NOT NULL
      )
    `);
    // Task #567: persisted monthly Subscribers & Revenues report snapshots
    // served on the BI page and via the BI agent tools. `metrics` is
    // JSON-encoded text (not jsonb) to dodge neon-http parsing quirks;
    // `is_demo` is INTEGER (0/1) because neon-http reads booleans as false.
    await exec(`
      CREATE TABLE IF NOT EXISTS subscriber_analytics_reports (
        month TEXT NOT NULL,
        brand_key TEXT NOT NULL DEFAULT 'all',
        is_demo INTEGER NOT NULL DEFAULT 0,
        metrics TEXT NOT NULL DEFAULT '{}',
        generated_at TIMESTAMP DEFAULT NOW() NOT NULL,
        PRIMARY KEY (month, brand_key)
      )
    `);
    // Task #600: persisted last-good Code & Deployments payloads so a cold
    // server can render the tab instantly while GitHub refreshes in the
    // background. generated_at is ISO text (neon-http reads timestamps as null).
    await exec(`
      CREATE TABLE IF NOT EXISTS git_activity_snapshots (
        cache_key TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        generated_at TEXT NOT NULL
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS scoped_agent_threads (
        agent_key TEXT NOT NULL,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        messages TEXT NOT NULL DEFAULT '[]',
        updated_at TIMESTAMP DEFAULT NOW() NOT NULL,
        PRIMARY KEY (agent_key, user_id)
      )
    `);
    // Task #635: org-wide AI Harness — QM-style named concurrent chat
    // sessions, per-user scoped memory notes, and the single-row org
    // security-posture setting.
    await exec(`
      CREATE TABLE IF NOT EXISTS ai_harness_sessions (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        messages TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMP DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW() NOT NULL
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS ai_harness_sessions_user_idx ON ai_harness_sessions(user_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS ai_harness_memory (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW() NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW() NOT NULL
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS ai_harness_memory_user_idx ON ai_harness_memory(user_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS ai_harness_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        posture TEXT NOT NULL DEFAULT 'auto',
        updated_by TEXT,
        updated_at TIMESTAMP DEFAULT NOW() NOT NULL
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS network_alerts (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        external_id TEXT,
        source_channel TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'info',
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        region TEXT,
        metric TEXT,
        baseline DECIMAL(12, 4),
        current DECIMAL(12, 4),
        unit TEXT,
        root_cause TEXT,
        recommendation TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        confidence INTEGER,
        fingerprint TEXT NOT NULL,
        recurrence_count INTEGER NOT NULL DEFAULT 1,
        first_seen_at TIMESTAMP DEFAULT NOW(),
        last_seen_at TIMESTAMP DEFAULT NOW(),
        novelty_score TEXT NOT NULL DEFAULT 'new',
        raw_payload JSONB,
        resolved_at TIMESTAMP,
        is_demo BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE network_alerts ADD COLUMN IF NOT EXISTS is_demo BOOLEAN DEFAULT FALSE`);
    await exec(`
      CREATE TABLE IF NOT EXISTS network_alert_occurrences (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        alert_id VARCHAR NOT NULL REFERENCES network_alerts(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL,
        severity TEXT NOT NULL,
        source_channel TEXT NOT NULL,
        type TEXT NOT NULL,
        region TEXT,
        detected_at TIMESTAMP DEFAULT NOW(),
        raw_payload JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE INDEX IF NOT EXISTS idx_alert_occurrences_fingerprint ON network_alert_occurrences(fingerprint)
    `);
    await exec(`
      CREATE INDEX IF NOT EXISTS idx_alert_occurrences_created_at ON network_alert_occurrences(created_at)
    `);
    // Risk Management tables
    await exec(`
      CREATE TABLE IF NOT EXISTS risk_events (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        category TEXT NOT NULL,
        severity TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        title TEXT NOT NULL,
        description TEXT,
        financial_impact_usd NUMERIC(12, 2) NOT NULL DEFAULT 0,
        subject_type TEXT,
        subject_id TEXT,
        subject_label TEXT,
        plan_id VARCHAR,
        country TEXT,
        region TEXT,
        isp TEXT,
        ip_address TEXT,
        rule_id VARCHAR,
        rule_name TEXT,
        context JSONB,
        assigned_to VARCHAR,
        detected_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(
      `CREATE INDEX IF NOT EXISTS idx_risk_events_detected_at ON risk_events(detected_at DESC)`,
    );
    await exec(`CREATE INDEX IF NOT EXISTS idx_risk_events_status ON risk_events(status)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_risk_events_subject ON risk_events(subject_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS risk_rules (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        description TEXT,
        category TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'medium',
        definition JSONB,
        action TEXT NOT NULL DEFAULT 'notify',
        financial_impact_per_event NUMERIC(12, 2) NOT NULL DEFAULT 0,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    // Task #546 — per-user policy & experience controls
    await exec(`
      CREATE TABLE IF NOT EXISTS user_policies (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        block_risky_destinations BOOLEAN DEFAULT FALSE,
        restrict_international BOOLEAN DEFAULT FALSE,
        require_verification_high_risk BOOLEAN DEFAULT TRUE,
        limit_action TEXT DEFAULT 'notify',
        network_priority TEXT DEFAULT 'standard',
        roaming_mode TEXT DEFAULT 'blocked',
        data_saver BOOLEAN DEFAULT FALSE,
        spend_cap_usd NUMERIC(10, 2),
        roaming_alert_usd NUMERIC(10, 2),
        category_budgets JSONB,
        language TEXT DEFAULT 'en',
        large_text BOOLEAN DEFAULT FALSE,
        reduce_motion BOOLEAN DEFAULT FALSE,
        support_level TEXT DEFAULT 'self_serve',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS risk_watchlist_entries (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        type TEXT NOT NULL,
        value TEXT NOT NULL,
        label TEXT,
        reason TEXT,
        created_by VARCHAR,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS risk_event_notes (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        event_id VARCHAR NOT NULL REFERENCES risk_events(id) ON DELETE CASCADE,
        author_id VARCHAR,
        author_name TEXT,
        body TEXT NOT NULL,
        action TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS risk_alert_configs (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        category TEXT NOT NULL UNIQUE,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        min_severity TEXT NOT NULL DEFAULT 'critical',
        spike_count INTEGER NOT NULL DEFAULT 5,
        spike_window_minutes INTEGER NOT NULL DEFAULT 15,
        financial_threshold_usd NUMERIC(12, 2) NOT NULL DEFAULT 1000,
        channels TEXT[] NOT NULL DEFAULT ARRAY['inapp']::TEXT[],
        email_recipients TEXT[],
        slack_webhook_url TEXT,
        cooldown_minutes INTEGER NOT NULL DEFAULT 30,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS risk_alert_dispatches (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        category TEXT NOT NULL,
        trigger TEXT NOT NULL,
        severity TEXT,
        channel TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'sent',
        event_id VARCHAR,
        message TEXT NOT NULL,
        metadata JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(
      `CREATE INDEX IF NOT EXISTS idx_risk_alert_dispatches_created_at ON risk_alert_dispatches(created_at DESC)`,
    );
    await exec(
      `CREATE INDEX IF NOT EXISTS idx_risk_alert_dispatches_category ON risk_alert_dispatches(category, trigger)`,
    );
    await exec(`
      CREATE TABLE IF NOT EXISTS groups (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS group_id VARCHAR REFERENCES groups(id) ON DELETE SET NULL
    `);
    // Dot end-user provisioning columns + first/last name split (Task #66)
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_end_user_id TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_sync_status TEXT NOT NULL DEFAULT 'pending'`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_last_sync_at TIMESTAMP`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_last_error TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_last_sync_env TEXT`);
    // Staging→production Dot switch: archived staging-era end-user IDs live in
    // a dedicated column so the active oxio_end_user_id only holds production IDs.
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_staging_end_user_id TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_staging_archived_at TIMESTAMP`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS esim_requested_at TIMESTAMP`);
    // View-triggered Dot background refresh: cross-instance attempt claim +
    // failure backoff ("do not attempt before"). Claimed atomically before
    // any Dot call so replicas never double-refresh the same user.
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_refresh_not_before TIMESTAMP`);
    // Email + password login: Argon2 hash + force-change flag for shared
    // initial passwords. Both are self-healing on prod via IF NOT EXISTS.
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false`);
    // Task #413: CURP self-service role & Mexico line lookup.
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS curp TEXT`);
    // Task #548: subscriber programmable connectivity preferences.
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS connectivity_prefs JSONB`);
    // Task #671: opaque personal referral code (public /r/:code page).
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code TEXT`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_users_referral_code ON users (referral_code) WHERE referral_code IS NOT NULL`);
    // Task #780: payment-free eSIM checkout pilot. Resume secrets are hashes.
    await exec(`
      CREATE TABLE IF NOT EXISTS free_esim_checkouts (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        api_version TEXT NOT NULL DEFAULT 'v1',
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'draft',
        create_idempotency_key TEXT NOT NULL,
        resume_token_hash TEXT NOT NULL UNIQUE,
        plan_id VARCHAR,
        country_code VARCHAR(4) NOT NULL DEFAULT 'US',
        preferred_area_code VARCHAR(3),
        quote_subtotal_cents INTEGER NOT NULL DEFAULT 0,
        quote_tax_cents INTEGER NOT NULL DEFAULT 0,
        quote_total_cents INTEGER NOT NULL DEFAULT 0,
        quote_currency VARCHAR(3) NOT NULL DEFAULT 'USD',
        subscription_id INTEGER,
        line_id TEXT,
        failure_code TEXT,
        failure_message TEXT,
        confirmed_at TIMESTAMP,
        completed_at TIMESTAMP,
        cancelled_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT free_esim_checkout_user_create_key_uniq UNIQUE (user_id, create_idempotency_key)
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS free_esim_checkouts_user_idx ON free_esim_checkouts(user_id, created_at DESC)`);
    await exec(`
      DO $$ BEGIN
        ALTER TABLE free_esim_checkouts ADD CONSTRAINT free_esim_checkout_zero_quote_chk
          CHECK (quote_subtotal_cents = 0 AND quote_tax_cents = 0 AND quote_total_cents = 0);
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);
    await exec(`
      DO $$ BEGIN
        ALTER TABLE free_esim_checkouts ADD CONSTRAINT free_esim_checkout_status_chk
          CHECK (status IN ('draft','quoted','awaiting_identity','awaiting_confirmation','confirmed',
            'subscription_creating','line_provisioning','esim_ready','completed','failed','cancelled'));
      EXCEPTION WHEN duplicate_object THEN NULL; END $$
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS free_esim_checkout_operations (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        checkout_id VARCHAR NOT NULL REFERENCES free_esim_checkouts(id) ON DELETE CASCADE,
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        operation TEXT NOT NULL,
        resulting_status TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT free_esim_checkout_user_operation_key_uniq UNIQUE (user_id, idempotency_key)
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS free_esim_checkout_operations_checkout_idx ON free_esim_checkout_operations(checkout_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS curp_records (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        curp TEXT NOT NULL UNIQUE,
        first_name TEXT,
        last_name TEXT,
        full_name TEXT,
        user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS curp_lines (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        curp_record_id VARCHAR NOT NULL REFERENCES curp_records(id) ON DELETE CASCADE,
        phone_number TEXT,
        iccid TEXT,
        line_status TEXT NOT NULL DEFAULT 'active',
        plan_name TEXT,
        country TEXT NOT NULL DEFAULT 'Mexico',
        subscription_id INTEGER,
        user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE curp_lines ADD COLUMN IF NOT EXISTS subscription_id INTEGER`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_curp_lines_record ON curp_lines(curp_record_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS curp_deactivation_requests (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        curp_line_id VARCHAR NOT NULL REFERENCES curp_lines(id) ON DELETE CASCADE,
        curp_record_id VARCHAR NOT NULL REFERENCES curp_records(id) ON DELETE CASCADE,
        requested_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        reason TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        reviewed_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        review_note TEXT,
        reviewed_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_curp_deact_status ON curp_deactivation_requests(status)`);
    // Operations Retrospectives & Eureka Log (Task #168)
    await exec(`
      CREATE TABLE IF NOT EXISTS retrospectives (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        source_type TEXT NOT NULL,
        source_id TEXT,
        source_label TEXT,
        brand_id VARCHAR REFERENCES brands(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        what_happened TEXT NOT NULL,
        root_cause TEXT,
        fix TEXT,
        eli10 TEXT,
        eureka TEXT,
        tags TEXT[] DEFAULT ARRAY[]::TEXT[],
        occurred_at TIMESTAMP,
        author_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_retrospectives_source ON retrospectives(source_type, source_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_retrospectives_brand ON retrospectives(brand_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_retrospectives_created_at ON retrospectives(created_at DESC)`);

    // StandUps & Meetings — Platform Change Digests (Task #764)
    await exec(`
      CREATE TABLE IF NOT EXISTS platform_change_digests (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        period_type TEXT NOT NULL,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        period_label TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'complete',
        headline JSONB NOT NULL DEFAULT '{}',
        source_data JSONB NOT NULL DEFAULT '{}',
        narrative TEXT,
        ai_generated BOOLEAN NOT NULL DEFAULT FALSE,
        generated_by TEXT NOT NULL DEFAULT 'scheduler',
        generated_at TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        CONSTRAINT uq_digest_period UNIQUE (period_type, period_start)
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_platform_digests_period ON platform_change_digests(period_type, period_start DESC)`);

    // Incident Investigation Workbench (Task #169)
    await exec(`
      CREATE TABLE IF NOT EXISTS investigations (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        severity TEXT NOT NULL DEFAULT 'medium',
        brand_id VARCHAR REFERENCES brands(id) ON DELETE SET NULL,
        owner_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        subscriber_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        subscriber_label TEXT,
        ticket_id INTEGER REFERENCES support_tickets(id) ON DELETE SET NULL,
        ticket_label TEXT,
        tags TEXT[] DEFAULT ARRAY[]::TEXT[],
        summary TEXT,
        expected_behavior TEXT,
        actual_behavior TEXT,
        environment TEXT,
        resolution TEXT,
        resolution_notes TEXT,
        retrospective_id VARCHAR REFERENCES retrospectives(id) ON DELETE SET NULL,
        created_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        closed_at TIMESTAMP,
        closed_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        last_activity_at TIMESTAMP DEFAULT NOW(),
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE investigations ADD COLUMN IF NOT EXISTS brand_id VARCHAR REFERENCES brands(id) ON DELETE SET NULL`);
    await exec(`ALTER TABLE investigations ADD COLUMN IF NOT EXISTS owner_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL`);
    await exec(`ALTER TABLE investigations ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMP DEFAULT NOW()`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_investigations_status ON investigations(status)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_investigations_subscriber ON investigations(subscriber_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_investigations_ticket ON investigations(ticket_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_investigations_brand ON investigations(brand_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_investigations_owner ON investigations(owner_user_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_investigations_last_activity ON investigations(last_activity_at DESC)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_investigations_created_at ON investigations(created_at DESC)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS investigation_snapshots (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        investigation_id VARCHAR NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
        kind TEXT NOT NULL DEFAULT 'initial',
        captured_at TIMESTAMP DEFAULT NOW(),
        captured_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        payload JSONB NOT NULL,
        summary TEXT
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_inv_snapshots_inv ON investigation_snapshots(investigation_id, captured_at DESC)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS investigation_repro_steps (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        investigation_id VARCHAR NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0,
        description TEXT NOT NULL,
        expected_result TEXT,
        actual_result TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE investigation_repro_steps ADD COLUMN IF NOT EXISTS expected_result TEXT`);
    await exec(`ALTER TABLE investigation_repro_steps ADD COLUMN IF NOT EXISTS actual_result TEXT`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_inv_repro_inv ON investigation_repro_steps(investigation_id, position)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS investigation_activity (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        investigation_id VARCHAR NOT NULL REFERENCES investigations(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        message TEXT,
        actor_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        payload JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE investigation_activity ADD COLUMN IF NOT EXISTS payload JSONB`);
    // Legacy backfill: only environments that ever had the old `metadata`
    // column need this. Guarded so it doesn't count as a failed statement
    // (which would block the migration-hash fast-skip) where the column
    // never existed.
    await exec(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'investigation_activity' AND column_name = 'metadata'
        ) THEN
          UPDATE investigation_activity SET payload = metadata WHERE payload IS NULL AND metadata IS NOT NULL;
        END IF;
      END $$;
    `).catch(() => {});
    await exec(`CREATE INDEX IF NOT EXISTS idx_inv_activity_inv ON investigation_activity(investigation_id, created_at DESC)`);

    // Task #127: Audit trail for invite resends. Mirrors
    // migrations/0006_invite_resend_audit.sql so production environments that
    // never ran that migration can still serve GET /api/admin/invites without
    // failing on "column resend_count does not exist".
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS resend_count INTEGER NOT NULL DEFAULT 0`);
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS last_resent_at TIMESTAMP`);
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS last_resent_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL`).catch(async (e: any) => {
      if (!String(e?.message || "").includes("already exists")) {
        await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS last_resent_by_user_id VARCHAR`);
      }
    });
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS last_resent_by_name TEXT`);

    // Real email invites: per-invite delivery audit + bulk-batch grouping.
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS email_delivery_status TEXT`);
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS email_last_sent_at TIMESTAMP`);
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS email_last_error TEXT`);
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS email_provider TEXT`);
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS bulk_batch_id VARCHAR`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_invites_bulk_batch ON invites(bulk_batch_id) WHERE bulk_batch_id IS NOT NULL`);
    // Partner invites must carry the wholesale org so the accepted user lands
    // in the right scope. Nullable for non-partner roles + legacy rows.
    await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS organization_id VARCHAR REFERENCES organizations(id) ON DELETE SET NULL`).catch(async (e: any) => {
      // Fallback for environments where organizations table FK can't be added retroactively.
      if (!String(e?.message || "").includes("already exists")) {
        await exec(`ALTER TABLE invites ADD COLUMN IF NOT EXISTS organization_id VARCHAR`);
      }
    });
    // DB-level guard against concurrent duplicate pending invites for the same email
    // (case-insensitive). Pairs with the in-app SELECT/INSERT check.
    // If legacy duplicates already exist, the unique index creation will fail —
    // log and move on rather than blocking startup. Admins can dedupe manually.
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_invites_pending_email ON invites (lower(email)) WHERE status = 'pending'`).catch((e: any) => {
      console.warn("[migrations] could not create uniq_invites_pending_email (likely pre-existing duplicates):", e?.message);
    });

    // Public "Request access" flow: visitors submit an email + short description
    // for an Owner to review, approve (creating an account), or reject.
    await exec(`
      CREATE TABLE IF NOT EXISTS access_requests (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        reviewed_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        reviewed_by_name TEXT,
        reviewed_at TIMESTAMP,
        assigned_role TEXT,
        created_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_access_requests_status ON access_requests(status)`);

    // Task #205: configurable per-severity SLA budgets for investigations.
    await exec(`
      CREATE TABLE IF NOT EXISTS investigation_sla_configs (
        severity TEXT PRIMARY KEY,
        budget_minutes INTEGER NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // ===== Agent Support Console =====
    await exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS escalated_investigation_id VARCHAR`);
    await exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMP`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_support_tickets_assigned_to ON support_tickets(assigned_to)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS agent_profiles (
        user_id VARCHAR PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        skills TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
        tier INTEGER NOT NULL DEFAULT 1,
        max_concurrent INTEGER NOT NULL DEFAULT 10,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS agent_presence (
        user_id VARCHAR PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'offline',
        last_heartbeat_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_agent_presence_heartbeat ON agent_presence(last_heartbeat_at DESC)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS ticket_events (
        id SERIAL PRIMARY KEY,
        ticket_id INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
        actor_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        event_type TEXT NOT NULL,
        from_value TEXT,
        to_value TEXT,
        note TEXT,
        payload JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_ticket_events_ticket ON ticket_events(ticket_id, created_at DESC)`);

    // Backfill missing users.organization_id (declared in schema but never
    // present in older DBs).
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS organization_id VARCHAR`);

    // Agent KPI tracking
    await exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS first_agent_response_at TIMESTAMP`);
    await exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS first_resolved_at TIMESTAMP`);
    await exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS csat_rating INTEGER`);
    await exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS csat_comment TEXT`);
    await exec(`ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS csat_submitted_at TIMESTAMP`);
    await exec(`
      CREATE TABLE IF NOT EXISTS agent_work_sessions (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        started_at TIMESTAMP NOT NULL DEFAULT NOW(),
        ended_at TIMESTAMP,
        duration_seconds INTEGER,
        end_reason TEXT
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_agent_work_sessions_user ON agent_work_sessions(user_id, started_at DESC)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_agent_work_sessions_open ON agent_work_sessions(user_id) WHERE ended_at IS NULL`);

    // Support Operations (Task #218): canned replies & SLA breach events
    await exec(`
      CREATE TABLE IF NOT EXISTS canned_replies (
        id SERIAL PRIMARY KEY,
        scope TEXT NOT NULL DEFAULT 'shared',
        owner_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        category TEXT NOT NULL DEFAULT 'general',
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        variables TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
        archived BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_canned_replies_scope ON canned_replies(scope, archived)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_canned_replies_owner ON canned_replies(owner_user_id) WHERE owner_user_id IS NOT NULL`);
    await exec(`
      CREATE TABLE IF NOT EXISTS sla_breach_events (
        id SERIAL PRIMARY KEY,
        ticket_id INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
        severity TEXT NOT NULL,
        breached_at TIMESTAMP NOT NULL DEFAULT NOW(),
        acknowledged_at TIMESTAMP,
        acknowledged_by VARCHAR REFERENCES users(id) ON DELETE SET NULL
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_sla_breach_events_ticket ON sla_breach_events(ticket_id, breached_at DESC)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_sla_breach_events_unacked ON sla_breach_events(breached_at DESC) WHERE acknowledged_at IS NULL`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_sla_breach_events_active ON sla_breach_events(ticket_id, severity) WHERE acknowledged_at IS NULL`);
    try {
      const supportOps = await import("./support-ops-sweep");
      setInterval(() => {
        supportOps.sweepSlaBreaches().catch(() => {});
      }, 60 * 1000);
    } catch (err) {
      console.error("[support-ops] sla sweep init failed", err);
    }
    // Periodic sweep: any open work session whose presence is stale (>5min)
    // gets closed at the last heartbeat so worked-hours stay accurate even
    // when an agent simply closes the browser.
    try {
      const storageMod = await import("./storage");
      setInterval(() => {
        storageMod.sweepStaleAgentWorkSessions().catch(() => {});
      }, 60 * 1000);
    } catch (err) {
      console.error("[agent-work-sessions] sweep init failed", err);
    }

    await exec(`
      CREATE TABLE IF NOT EXISTS network_alert_config (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        base_url TEXT NOT NULL,
        api_key TEXT,
        polling_interval_seconds INTEGER NOT NULL DEFAULT 300,
        is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        last_sync_at TIMESTAMP,
        last_sync_status TEXT,
        last_sync_alert_count INTEGER,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS roadmap_sections (
        id SERIAL PRIMARY KEY,
        section_number INTEGER NOT NULL,
        name TEXT NOT NULL,
        color TEXT DEFAULT '#3b82f6',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS roadmap_items (
        id SERIAL PRIMARY KEY,
        section_id INTEGER NOT NULL REFERENCES roadmap_sections(id) ON DELETE CASCADE,
        task_number TEXT NOT NULL,
        name TEXT NOT NULL,
        assigned_to TEXT,
        effort_weeks INTEGER,
        start_date TEXT,
        end_date TEXT,
        progress INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE roadmap_sections ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW()`);
    await exec(`ALTER TABLE roadmap_sections ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW()`);
    await exec(`ALTER TABLE roadmap_items ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW()`);
    await exec(`ALTER TABLE roadmap_items ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT NOW()`);

    await exec(`ALTER TABLE brands ADD COLUMN IF NOT EXISTS logo_url TEXT`);
    await exec(`ALTER TABLE brands ADD COLUMN IF NOT EXISTS primary_color TEXT`);
    await exec(`ALTER TABLE brands ADD COLUMN IF NOT EXISTS secondary_color TEXT`);
    await exec(`ALTER TABLE brands ADD COLUMN IF NOT EXISTS font_family TEXT`);
    await exec(`ALTER TABLE brands ADD COLUMN IF NOT EXISTS network_display_name VARCHAR(15)`);
    await exec(`ALTER TABLE brands ADD COLUMN IF NOT EXISTS esim_allowance INTEGER DEFAULT 0`);

    // Task #854: persisted, brand/environment-scoped captive portal policy.
    // The policy is deliberately separate from provider readiness: these
    // rows express desired behavior only and never imply carrier enforcement.
    await exec(`
      CREATE TABLE IF NOT EXISTS captive_portal_settings (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
        environment TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        intent TEXT NOT NULL DEFAULT 'stop_data',
        portal_url TEXT,
        allowed_hosts JSONB NOT NULL DEFAULT '[]'::jsonb,
        subscriber_sections JSONB NOT NULL DEFAULT '{"consumption":false,"plan":false,"actions":false,"history":false}'::jsonb,
        actions JSONB NOT NULL DEFAULT '{"top_up":false,"change_subscription":false}'::jsonb,
        refresh_interval_seconds INTEGER NOT NULL DEFAULT 300,
        stale_after_seconds INTEGER NOT NULL DEFAULT 900,
        webhook_preferences JSONB NOT NULL DEFAULT '{"enabled":false,"eventTypes":[]}'::jsonb,
        version INTEGER NOT NULL DEFAULT 1,
        updated_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT captive_portal_settings_environment_chk CHECK (environment IN ('staging','production')),
        CONSTRAINT captive_portal_settings_intent_chk CHECK (intent IN ('redirect','stop_data')),
        CONSTRAINT captive_portal_settings_refresh_interval_chk CHECK (refresh_interval_seconds BETWEEN 30 AND 3600),
        CONSTRAINT captive_portal_settings_stale_after_chk CHECK (stale_after_seconds BETWEEN 60 AND 86400),
        CONSTRAINT captive_portal_settings_version_chk CHECK (version > 0),
        CONSTRAINT captive_portal_settings_brand_environment_uniq UNIQUE (brand_id, environment)
      )
    `);
    await exec(`
      ALTER TABLE captive_portal_settings
        ADD COLUMN IF NOT EXISTS allowed_hosts JSONB NOT NULL DEFAULT '[]'::jsonb
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS captive_portal_settings_audit (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        settings_id VARCHAR REFERENCES captive_portal_settings(id) ON DELETE SET NULL,
        brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
        environment TEXT NOT NULL,
        version INTEGER NOT NULL,
        action TEXT NOT NULL DEFAULT 'update',
        snapshot JSONB NOT NULL,
        changed_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT captive_portal_settings_audit_environment_chk CHECK (environment IN ('staging','production')),
        CONSTRAINT captive_portal_settings_audit_version_chk CHECK (version > 0),
        CONSTRAINT captive_portal_settings_audit_action_chk CHECK (action IN ('create','update')),
        CONSTRAINT captive_portal_settings_audit_version_uniq UNIQUE (brand_id, environment, version)
      )
    `);
    await exec(`
      CREATE INDEX IF NOT EXISTS captive_portal_settings_brand_idx
        ON captive_portal_settings(brand_id)
    `);
    await exec(`
      CREATE INDEX IF NOT EXISTS captive_portal_settings_audit_scope_idx
        ON captive_portal_settings_audit(brand_id, environment, created_at)
    `);
    // Seed both environments without making GET/preview perform a write.
    // The audit snapshot records the version-1 disabled default atomically
    // with each newly seeded settings row.
    await exec(`
      WITH inserted AS (
        INSERT INTO captive_portal_settings (
          brand_id, environment, enabled, intent, portal_url,
          allowed_hosts, subscriber_sections, actions, refresh_interval_seconds,
          stale_after_seconds, webhook_preferences, version
        )
        SELECT b.id, env.environment, FALSE, 'stop_data', NULL, '[]'::jsonb,
               '{"consumption":false,"plan":false,"actions":false,"history":false}'::jsonb,
               '{"top_up":false,"change_subscription":false}'::jsonb,
               300, 900, '{"enabled":false,"eventTypes":[]}'::jsonb, 1
          FROM brands b
          CROSS JOIN (VALUES ('staging'::TEXT), ('production'::TEXT)) AS env(environment)
        ON CONFLICT (brand_id, environment) DO NOTHING
        RETURNING id, brand_id, environment, version
      )
      INSERT INTO captive_portal_settings_audit (
        settings_id, brand_id, environment, version, action, snapshot
      )
      SELECT inserted.id, inserted.brand_id, inserted.environment, inserted.version, 'create',
             jsonb_build_object(
               'enabled', FALSE,
               'intent', 'stop_data',
               'portalUrl', NULL,
               'allowedHosts', jsonb_build_array(),
               'subscriberSections', jsonb_build_object(
                 'consumption', FALSE, 'plan', FALSE, 'actions', FALSE, 'history', FALSE
               ),
               'actions', jsonb_build_object('top_up', FALSE, 'change_subscription', FALSE),
               'refresh', jsonb_build_object('intervalSeconds', 300, 'staleAfterSeconds', 900),
               'webhook', jsonb_build_object('enabled', FALSE, 'eventTypes', jsonb_build_array())
             )
        FROM inserted
      ON CONFLICT (brand_id, environment, version) DO NOTHING
    `);

    await exec(`
      CREATE TABLE IF NOT EXISTS wholesale_contracts (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id VARCHAR REFERENCES brands(id) ON DELETE CASCADE,
        supplier_id VARCHAR REFERENCES imsi_providers(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        contract_type TEXT NOT NULL DEFAULT 'standard',
        status TEXT DEFAULT 'active',
        effective_date TEXT,
        expiration_date TEXT,
        service_template_id INTEGER,
        cost_config JSONB NOT NULL DEFAULT '{}',
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    // Network Slices, APN Catalog, QoS Profiles & Bindings (Task #184)
    await exec(`
      CREATE TABLE IF NOT EXISTS qos_profiles (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id VARCHAR REFERENCES brands(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        five_qi INTEGER NOT NULL DEFAULT 9,
        arp INTEGER DEFAULT 8,
        gbr_ul_kbps INTEGER,
        gbr_dl_kbps INTEGER,
        mbr_ul_kbps INTEGER,
        mbr_dl_kbps INTEGER,
        latency_ms INTEGER,
        packet_error_rate TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS apn_catalog (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id VARCHAR REFERENCES brands(id) ON DELETE CASCADE,
        apn_name TEXT NOT NULL,
        display_name TEXT,
        description TEXT,
        pdp_type TEXT NOT NULL DEFAULT 'IPv4v6',
        auth_type TEXT DEFAULT 'none',
        username TEXT,
        password_ref TEXT,
        routing_policy JSONB DEFAULT '{}'::jsonb,
        is_private BOOLEAN NOT NULL DEFAULT FALSE,
        mtu INTEGER,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS network_slices (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id VARCHAR REFERENCES brands(id) ON DELETE CASCADE,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        sst INTEGER NOT NULL,
        sd TEXT,
        category TEXT NOT NULL DEFAULT 'eMBB',
        default_qos_profile_id VARCHAR REFERENCES qos_profiles(id) ON DELETE SET NULL,
        sla_latency_ms INTEGER,
        sla_jitter_ms INTEGER,
        sla_packet_loss_pct DECIMAL(5,3),
        sla_uptime_pct DECIMAL(5,3),
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_network_slices_brand_slug
        ON network_slices(COALESCE(brand_id, '00000000-0000-0000-0000-000000000000'), slug)
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS slice_apn_bindings (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        slice_id VARCHAR NOT NULL REFERENCES network_slices(id) ON DELETE CASCADE,
        apn_id VARCHAR NOT NULL REFERENCES apn_catalog(id) ON DELETE CASCADE,
        qos_profile_id VARCHAR REFERENCES qos_profiles(id) ON DELETE SET NULL,
        is_default_apn BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (slice_id, apn_id)
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS slice_group_bindings (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        slice_id VARCHAR NOT NULL REFERENCES network_slices(id) ON DELETE CASCADE,
        group_id VARCHAR NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (slice_id, group_id)
      )
    `);
    // Wire up plans.network_slice_id FK now that network_slices exists.
    // Ensure the column exists first — on fresh DBs the ADD COLUMN IF NOT EXISTS
    // pass below (around line ~734) hasn't run yet at this point.
    await exec(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS network_slice_id VARCHAR`);
    await exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.table_constraints
          WHERE constraint_name = 'plans_network_slice_id_fkey'
            AND table_name = 'plans'
        ) THEN
          ALTER TABLE plans
            ADD CONSTRAINT plans_network_slice_id_fkey
            FOREIGN KEY (network_slice_id)
            REFERENCES network_slices(id)
            ON DELETE SET NULL;
        END IF;
      END $$;
    `);

    await exec(`
      CREATE TABLE IF NOT EXISTS developer_api_credentials (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
        environment TEXT DEFAULT 'sandbox' NOT NULL,
        client_id TEXT DEFAULT '' NOT NULL,
        client_secret TEXT DEFAULT '' NOT NULL,
        api_key TEXT DEFAULT '' NOT NULL,
        auth_token TEXT DEFAULT '' NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS developer_test_checklists (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS developer_test_cases (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        checklist_id VARCHAR NOT NULL REFERENCES developer_test_checklists(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        name TEXT NOT NULL,
        endpoint TEXT DEFAULT '' NOT NULL,
        method TEXT DEFAULT '' NOT NULL,
        expected_result TEXT DEFAULT '' NOT NULL,
        status TEXT DEFAULT 'not_tested' NOT NULL,
        last_tested_at TIMESTAMP,
        tester_notes TEXT DEFAULT ''
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS campaign_templates (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        description TEXT,
        type TEXT NOT NULL,
        category TEXT NOT NULL,
        channel TEXT DEFAULT 'sms',
        default_content TEXT,
        metadata JSONB,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS campaigns (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        description TEXT,
        type TEXT NOT NULL,
        status TEXT DEFAULT 'draft' NOT NULL,
        channel TEXT DEFAULT 'sms',
        content TEXT,
        target_audience TEXT,
        metadata JSONB,
        template_id VARCHAR REFERENCES campaign_templates(id) ON DELETE SET NULL,
        created_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        valid_from TIMESTAMP,
        valid_to TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS git_instructions (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        description TEXT,
        sort_order INTEGER DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    // Task #304: skill body, kind, version, source metadata. Idempotent
    // for production redeploys (drizzle push is never run in prod).
    await exec(`ALTER TABLE git_instructions ALTER COLUMN url DROP NOT NULL`);
    await exec(`ALTER TABLE git_instructions ADD COLUMN IF NOT EXISTS body TEXT`);
    await exec(`ALTER TABLE git_instructions ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'git'`);
    await exec(`ALTER TABLE git_instructions ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1`);
    await exec(`ALTER TABLE git_instructions ADD COLUMN IF NOT EXISTS source_filename TEXT`);
    await exec(`ALTER TABLE git_instructions ADD COLUMN IF NOT EXISTS source_mime_type TEXT`);
    await exec(`
      INSERT INTO git_instructions (name, url, description, sort_order)
      SELECT 'Gstack', 'https://github.com/garrytan/gstack',
        'Garry Tan''s comprehensive guide covering problem solving, design approach, security practices, documentation standards, and engineering culture.', 0
      WHERE NOT EXISTS (SELECT 1 FROM git_instructions WHERE name = 'Gstack')
    `);
    await exec(`
      INSERT INTO git_instructions (name, url, description, sort_order)
      SELECT 'Roam Design Guidelines',
        'attached_assets/ROAM-guidelines-main_1773264586645.zip',
        'Source of truth for the Roam brand finish applied by the Media & Content Studio — palette (#2e92f8 / #02002e / #f7f7f9 / #03c574 / #f1b538 / #e5295d / #a36ef7), Figtree typography, 8 px corner radius, Clear/Helpful/Professional voice, Title Case en-US / sentence case es-MX with formal "usted", and 1–3 word CTAs.',
        1
      WHERE NOT EXISTS (SELECT 1 FROM git_instructions WHERE name = 'Roam Design Guidelines')
    `);
    // Ensure all plans table columns exist (schema may have evolved after initial production deploy)
    const planColumns = [
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS session_uid VARCHAR DEFAULT gen_random_uuid()`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS max_pooled_lines INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS max_shared_lines INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS external_sku TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS roaming_coverage TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS fcc_unique_plan_id TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS mex_regulator_id TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS custom_duration INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS grace_period_type TEXT DEFAULT '1Day'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS custom_grace_period INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS webhook_url TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS grace_actions JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS expiry_actions JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS general_data_unit TEXT DEFAULT 'GB'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_hotspot BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_data_sharing BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS fup_threshold INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS fup_speed TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS overage_charges DECIMAL(10,4)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS data_blocks JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS traffic_labels JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_type TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_minutes INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_overage_rate DECIMAL(10,4)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_fup_threshold INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_fup_action TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS mark_voice_unlimited BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_voicemail BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voicemail_storage_duration INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voicemail_max_duration INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voicemail_transcription BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voicemail_notification BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voicemail_apply_in_roaming BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_advanced_call_routing BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS advanced_call_routing_endpoint TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_hunt_group BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hunt_group_destinations JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hunt_group_fallback_to_agent BOOLEAN DEFAULT TRUE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_ai_voice_agent BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ai_voice_agent_trigger TEXT DEFAULT 'unanswered'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ai_voice_agent_greeting TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ai_voice_agent_language TEXT DEFAULT 'en-US'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ai_voice_agent_tone TEXT DEFAULT 'professional'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ai_voice_agent_instructions TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_voice_clone BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_clone_id TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_clone_name TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_clone_status TEXT DEFAULT 'pending'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS sms_type TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS sms_count INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS sms_overage_rate DECIMAL(10,4)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS mark_sms_unlimited BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_advanced_message_routing BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS advanced_message_routing_endpoint TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS supported_recurrence TEXT[]`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS prevent_resubscribe BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS fixed_term_cycles INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS fixed_term_duration TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_idd BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_zones JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_custom_zone JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_rate DECIMAL(10,4)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_minutes INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_overage_policy TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_overage_rate DECIMAL(10,4)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_deny_ivr_audio_url TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_deny_sms_message TEXT DEFAULT 'Sorry this call cannot be completed. Contact your service provider.'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_deny_notify_ivr BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_deny_notify_sms BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_after_call_summary BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_after_call_delivery TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_after_call_webhook_url TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_after_call_email TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_integrate_pricing_mcp BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_integrate_product_catalog BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_product_catalog_provider TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_high_rate_notification BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_high_rate_threshold DECIMAL(10,4) DEFAULT 1.00`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_high_rate_notify_method TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_high_rate_webhook_url TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS roaming_type TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS roaming_countries JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS roaming_networks JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS roaming_hotspot BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS roaming_fup INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS send_welcome_sms BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS welcome_sms_message TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS send_pricing_sms BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS pricing_sms_message TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS rlh_enabled BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS daily_data_limit DECIMAL(10,2)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS rlh_webhook_url TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS rlh_track_talk_usage BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS rlh_track_text_usage BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS rlh_track_data_usage BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS rlh_usage_timeframe TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS rlh_price_per_timeframe DECIMAL(10,2)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS payg_copy_talk BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS payg_copy_text BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS payg_copy_data BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS payg_talk_rate DECIMAL(10,4)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS payg_text_rate DECIMAL(10,4)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS payg_data_rate DECIMAL(10,4)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS qci_priority INTEGER DEFAULT 9`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS network_slice TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS network_slice_id VARCHAR`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS apn_config TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS tax_included BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS data_tax_percent INTEGER DEFAULT 40`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS access_tax_percent INTEGER DEFAULT 30`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_tax_percent INTEGER DEFAULT 15`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS sms_tax_percent INTEGER DEFAULT 10`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS idd_tax_percent INTEGER DEFAULT 5`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS telecom_taxes_included BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS data_arpu_percent INTEGER DEFAULT 40`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS access_arpu_percent INTEGER DEFAULT 30`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS voice_arpu_percent INTEGER DEFAULT 15`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ild_voice_arpu_percent INTEGER DEFAULT 5`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS sms_arpu_percent INTEGER DEFAULT 10`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS tax_estimation_state TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS channels JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS bill_on TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS bill_to TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS kyc_required BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS kyc_real_name_required BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS kyc_verified_id_required BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS kyc_verified_address_required BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS kyc_verify_biometrics BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS kyc_esim_authenticate BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS kyc_register_nfc_card BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS deployment_type TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS scheduled_date TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_wifi_calling BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS require_911_address BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS restrict_service_in_roam_countries BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS send_welcome_sms_on_first_attach BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS welcome_sms_on_first_attach_message TEXT DEFAULT 'Welcome to your mobile service! Your plan is now active.'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS device_management_sms_text TEXT DEFAULT 'Your service using this device will be disconnected due to policy. Please contact customer service.'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS device_management_webhook_url TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_satellite BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS satellite_premium_required BOOLEAN DEFAULT TRUE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS satellite_premium_price DECIMAL(10,2)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS satellite_data_allowance INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS enable_shortcodes BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_611 TEXT DEFAULT '1111111111'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_611_endpoint TEXT DEFAULT 'msisdn'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_611_enabled BOOLEAN DEFAULT TRUE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_411 TEXT DEFAULT ''`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_411_endpoint TEXT DEFAULT 'msisdn'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_411_enabled BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_311 TEXT DEFAULT ''`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_311_endpoint TEXT DEFAULT 'msisdn'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_311_enabled BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_988 TEXT DEFAULT ''`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_988_endpoint TEXT DEFAULT 'msisdn'`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS shortcode_988_enabled BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS network_steering_config JSONB`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS plan_identifier VARCHAR`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS group_id VARCHAR`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS parent_plan_id VARCHAR`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS version_notes TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS sim_profile_id VARCHAR`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_enabled BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_shared_wallet_enabled BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_shared_wallet_id TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_balance_threshold DECIMAL(10,2)`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_balance_webhook_url TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_top_up_webhook_url TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_deduction_webhook_url TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_rating_group TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_quota_management TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS ocs_reservation_units INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_enabled BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_apn_profile_id TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_apn_name TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_qos_profile_id TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_qci_value INTEGER DEFAULT 9`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_arp_priority INTEGER DEFAULT 8`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_arp_preemption_capability BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_arp_preemption_vulnerability BOOLEAN DEFAULT TRUE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_ambr_uplink INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_ambr_downlink INTEGER`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_network_access_3g BOOLEAN DEFAULT TRUE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_network_access_4g BOOLEAN DEFAULT TRUE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_network_access_5g BOOLEAN DEFAULT FALSE`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS hss_roaming_restriction TEXT`,
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS is_global BOOLEAN DEFAULT FALSE`,
      // Owning Brand (Task #136). Nullable for back-compat; populated for
      // pre-existing plans via scripts/backfill-plan-brand.mjs (Task #144).
      `ALTER TABLE plans ADD COLUMN IF NOT EXISTS brand_id VARCHAR REFERENCES brands(id) ON DELETE SET NULL`,
    ];
    for (const q of planColumns) {
      await exec(q);
    }

    await exec(`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        order_number TEXT NOT NULL UNIQUE,
        user_id VARCHAR NOT NULL REFERENCES users(id),
        subscription_id INTEGER REFERENCES user_subscriptions(id),
        plan_id VARCHAR REFERENCES plans(id),
        order_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        source TEXT NOT NULL DEFAULT 'self_service',
        actor_id VARCHAR REFERENCES users(id),
        actor_role TEXT,
        previous_state TEXT,
        new_state TEXT,
        previous_plan_id VARCHAR,
        new_plan_id VARCHAR,
        metadata JSONB,
        notes TEXT,
        completed_at TIMESTAMP,
        failed_at TIMESTAMP,
        failure_reason TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS brand_network_configs (
        id SERIAL PRIMARY KEY,
        brand_id VARCHAR NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
        config_type TEXT NOT NULL,
        name TEXT NOT NULL,
        config JSONB NOT NULL DEFAULT '{}',
        status TEXT DEFAULT 'active',
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE SEQUENCE IF NOT EXISTS mop_number_seq START 1`);
    await exec(`
      CREATE TABLE IF NOT EXISTS maintenance_operations (
        id SERIAL PRIMARY KEY,
        mop_number TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        description TEXT,
        brand_id VARCHAR REFERENCES brands(id) ON DELETE SET NULL,
        change_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        changes JSONB NOT NULL DEFAULT '{}',
        rollback_plan TEXT,
        initiated_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        initiated_at TIMESTAMP DEFAULT NOW(),
        approved_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        approved_at TIMESTAMP,
        executed_at TIMESTAMP,
        completed_at TIMESTAMP,
        rejected_at TIMESTAMP,
        rejection_reason TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE maintenance_operations ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMP`);
    await exec(`ALTER TABLE maintenance_operations ADD COLUMN IF NOT EXISTS babysitter_enabled BOOLEAN DEFAULT false`);
    await exec(`ALTER TABLE maintenance_operations ADD COLUMN IF NOT EXISTS babysitter_duration_hours INTEGER DEFAULT 12`);
    await exec(`ALTER TABLE maintenance_operations ADD COLUMN IF NOT EXISTS babysitter_interval_minutes INTEGER DEFAULT 30`);

    await exec(`
      CREATE TABLE IF NOT EXISTS ai_configurations (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        provider TEXT NOT NULL,
        model_id TEXT NOT NULL,
        aws_secret_arn TEXT,
        aws_region TEXT DEFAULT 'us-east-1',
        parameters JSONB DEFAULT '{}',
        is_active BOOLEAN DEFAULT true,
        agent_type TEXT DEFAULT 'generic',
        mcp_endpoint TEXT,
        mcp_auth_type TEXT DEFAULT 'none',
        mcp_auth_config JSONB DEFAULT '{}',
        mcp_stream_format TEXT DEFAULT 'json',
        mcp_polling_interval INTEGER DEFAULT 30,
        mcp_connection_status TEXT DEFAULT 'disconnected',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE ai_configurations ADD COLUMN IF NOT EXISTS agent_type TEXT DEFAULT 'generic'`);
    await exec(`ALTER TABLE ai_configurations ADD COLUMN IF NOT EXISTS mcp_endpoint TEXT`);
    await exec(`ALTER TABLE ai_configurations ADD COLUMN IF NOT EXISTS mcp_auth_type TEXT DEFAULT 'none'`);
    await exec(`ALTER TABLE ai_configurations ADD COLUMN IF NOT EXISTS mcp_auth_config JSONB DEFAULT '{}'`);
    await exec(`ALTER TABLE ai_configurations ADD COLUMN IF NOT EXISTS mcp_stream_format TEXT DEFAULT 'json'`);
    await exec(`ALTER TABLE ai_configurations ADD COLUMN IF NOT EXISTS mcp_polling_interval INTEGER DEFAULT 30`);
    await exec(`ALTER TABLE ai_configurations ADD COLUMN IF NOT EXISTS mcp_connection_status TEXT DEFAULT 'disconnected'`);

    await exec(`
      CREATE TABLE IF NOT EXISTS restricted_destinations (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        restriction_type TEXT NOT NULL,
        value TEXT NOT NULL,
        country_code TEXT,
        reason TEXT,
        is_active BOOLEAN DEFAULT true,
        created_by VARCHAR REFERENCES users(id),
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE restricted_destinations ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'calling'`);

    await exec(`
      CREATE TABLE IF NOT EXISTS agent_action_events (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        action_id TEXT NOT NULL,
        category TEXT NOT NULL,
        actor_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        target_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        brand_id VARCHAR,
        status TEXT NOT NULL DEFAULT 'succeeded',
        metadata JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_agent_action_events_action_created ON agent_action_events(action_id, created_at DESC)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_agent_action_events_created ON agent_action_events(created_at DESC)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS custom_gpt_esim_resend_audit (
        id BIGSERIAL PRIMARY KEY,
        service_principal TEXT NOT NULL,
        outcome TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        throttled BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE custom_gpt_esim_resend_audit ADD COLUMN IF NOT EXISTS throttled BOOLEAN NOT NULL DEFAULT FALSE`);
    await exec(`CREATE INDEX IF NOT EXISTS custom_gpt_esim_resend_audit_created_idx ON custom_gpt_esim_resend_audit(created_at DESC)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS custom_gpt_esim_rate_limits (
        key_digest TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        request_count INTEGER NOT NULL,
        window_ends_at TIMESTAMP NOT NULL
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS custom_gpt_esim_rate_limits_expiry_idx ON custom_gpt_esim_rate_limits(window_ends_at)`);

    await exec(`
      CREATE TABLE IF NOT EXISTS lifecycle_configurations (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        description TEXT,
        trigger_event TEXT NOT NULL,
        conditions JSONB,
        actions JSONB,
        priority INTEGER DEFAULT 0,
        is_active BOOLEAN DEFAULT true,
        plan_id VARCHAR REFERENCES plans(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS lifecycle_config_id VARCHAR`);

    await exec(`
      CREATE TABLE IF NOT EXISTS subscription_events (
        id SERIAL PRIMARY KEY,
        subscription_id INTEGER NOT NULL REFERENCES user_subscriptions(id) ON DELETE CASCADE,
        user_id VARCHAR NOT NULL REFERENCES users(id),
        event_type TEXT NOT NULL,
        from_state TEXT,
        to_state TEXT,
        actor_id VARCHAR REFERENCES users(id),
        actor_role TEXT,
        metadata JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Subscription snapshots: point-in-time copies of a subscription row used
    // by the subscriber portal's change-history (compare + roll back). Mirrors
    // shared/schema.ts subscriptionSnapshots.
    await exec(`
      CREATE TABLE IF NOT EXISTS subscription_snapshots (
        id SERIAL PRIMARY KEY,
        subscription_id INTEGER NOT NULL REFERENCES user_subscriptions(id) ON DELETE CASCADE,
        user_id VARCHAR NOT NULL REFERENCES users(id),
        name TEXT NOT NULL,
        description TEXT,
        snapshot_data JSONB NOT NULL,
        created_by VARCHAR REFERENCES users(id),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS subscription_snapshots_subscription_id_idx ON subscription_snapshots(subscription_id)`);

    // Task #84: Dot line management + MCP inventory sync
    await exec(`
      CREATE TABLE IF NOT EXISTS oxio_lines (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        oxio_end_user_id TEXT NOT NULL,
        line_id TEXT NOT NULL UNIQUE,
        brand_id TEXT,
        country_code VARCHAR(4) NOT NULL,
        phone_number TEXT,
        iccid TEXT,
        activation_url TEXT,
        activation_code TEXT,
        qr_code_url TEXT,
        status TEXT,
        plan_id TEXT,
        last_error TEXT,
        raw_payload JSONB,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    // Backfill in case the table existed before last_error was added.
    await exec(`ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS last_error TEXT`);
    await exec(`ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS oxio_environment TEXT`);
    // Task #655: archived stale-environment line credentials (kept as history).
    await exec(`ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP`);
    await exec(`ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS archive_reason TEXT`);
    await exec(`ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS subscription_id INTEGER REFERENCES user_subscriptions(id) ON DELETE SET NULL`);
    // Task #728: known-bad SIM credential flag (stale activation code after swap).
    await exec(`ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS sim_fault_at TIMESTAMP`);
    await exec(`ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS sim_fault_reason TEXT`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_oxio_lines_user_id ON oxio_lines(user_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_oxio_lines_subscription_id ON oxio_lines(subscription_id)`);
    await exec(`ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider TEXT`);
    await exec(`ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider_environment TEXT`);
    await exec(`ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider_line_key TEXT`);
    await exec(`ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider_event_key TEXT`);
    await exec(`ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS provider_payload JSONB`);
    // Retain legacy report-import rows for audit/history, but keep only rows
    // with the complete report signature out of the line-endpoint namespace.
    // Partial payloads are not guessed or rewritten.
    await exec(`UPDATE usage_records AS legacy
      SET provider = 'oxio-data-share'
      WHERE legacy.provider = 'oxio'
        AND legacy.provider_payload IS NOT NULL
        AND legacy.provider_payload ?& ARRAY['lineId', 'consumptionDate', 'isBalanceDeducted']
        AND jsonb_typeof(legacy.provider_payload->'lineId') = 'string'
        AND jsonb_typeof(legacy.provider_payload->'consumptionDate') = 'string'
        AND jsonb_typeof(legacy.provider_payload->'isBalanceDeducted') IN ('boolean', 'string')
        AND NULLIF(BTRIM(legacy.provider_payload->>'lineId'), '') IS NOT NULL
        AND NULLIF(BTRIM(legacy.provider_payload->>'consumptionDate'), '') IS NOT NULL
        AND (
          jsonb_typeof(legacy.provider_payload->'isBalanceDeducted') = 'boolean'
          OR LOWER(legacy.provider_payload->>'isBalanceDeducted') IN ('true', 'false')
        )
        AND NOT EXISTS (
          SELECT 1
          FROM usage_records AS existing
          WHERE existing.id <> legacy.id
            AND existing.provider = 'oxio-data-share'
            AND existing.provider_environment = legacy.provider_environment
            AND existing.provider_line_key = legacy.provider_line_key
            AND existing.provider_event_key = legacy.provider_event_key
        )`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS usage_records_provider_event_unique ON usage_records(provider, provider_environment, provider_line_key, provider_event_key) WHERE provider IS NOT NULL`);
    await exec(`CREATE TABLE IF NOT EXISTS usage_sync_checkpoints (
      id SERIAL PRIMARY KEY, provider TEXT NOT NULL, provider_environment TEXT NOT NULL,
      provider_line_id TEXT NOT NULL, user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subscription_id INTEGER NOT NULL REFERENCES user_subscriptions(id) ON DELETE CASCADE,
      cursor_time TIMESTAMP, last_success_at TIMESTAMP, last_attempt_at TIMESTAMP,
      direct_success_at TIMESTAMP, last_error TEXT, updated_at TIMESTAMP DEFAULT NOW()
    )`);
    await exec(`ALTER TABLE usage_sync_checkpoints ADD COLUMN IF NOT EXISTS direct_success_at TIMESTAMP`);
    await exec(`CREATE TABLE IF NOT EXISTS oxio_usage_checkpoint_migrations (
      migration_key TEXT PRIMARY KEY, applied_at TIMESTAMP NOT NULL DEFAULT NOW()
    )`);
    await exec(`DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM oxio_usage_checkpoint_migrations
          WHERE migration_key = 'reset-ambiguous-cursors-v2'
        ) THEN
          UPDATE usage_sync_checkpoints
          SET cursor_time = NULL
          WHERE provider = 'oxio';
          INSERT INTO oxio_usage_checkpoint_migrations (migration_key)
          VALUES ('reset-ambiguous-cursors-v2');
        END IF;
      END $$`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS usage_sync_checkpoints_provider_line_unique ON usage_sync_checkpoints(provider, provider_environment, provider_line_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS usage_sync_checkpoints_owner_idx ON usage_sync_checkpoints(user_id, subscription_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_oxio_lines_oxio_end_user_id ON oxio_lines(oxio_end_user_id)`);
    // Backfill: link existing oxio_lines rows to the user's most recent subscription
    // when the subscription_id is NULL. This ensures self-serve SIM swap/number
    // change resolve correctly for existing single-line users.
    await exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'oxio_lines' AND column_name = 'subscription_id') THEN RETURN; END IF;
        UPDATE oxio_lines ol
        SET subscription_id = (
          SELECT id FROM user_subscriptions
          WHERE user_id = ol.user_id
          ORDER BY created_at DESC NULLS LAST
          LIMIT 1
        )
        WHERE ol.subscription_id IS NULL;
      END $$;
    `);

    // Active Dot line denormalized onto the user record (1 user = 1 EMBEDDED line).
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_line_id TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_phone_number TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_iccid TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_activation_url TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_activation_code TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_qr_code_url TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_line_status TEXT`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_line_country VARCHAR(4)`);
    await exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS oxio_line_updated_at TIMESTAMP`);
    // Note: legacy mcp_inventory_config table is no longer used; left in place
    // (if present) for historical records. External inventory feed has been
    // dropped for now since EMBEDDED eSIM provisioning needs no inventory pool.

    // Auth lockdown (Task #122) — idempotent cleanup that runs on every boot
    // so existing deployments converge to the invite-only model:
    //   1. Add `users.enabled` boolean column (default true) used by the
    //      OAuth callback to refuse disabled accounts.
    //   3. Make the `invites.role` column accept the new `owner` value. The
    //      column is plain text in shared/schema.ts so this is a no-op when
    //      no DB-level CHECK constraint is present, but we drop any legacy
    //      check constraint named like `invites_role_check` defensively.
    try {
      await exec(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE`
      );
    } catch (err) {
      console.warn('[startup migration] users.enabled column add skipped:', (err as Error).message);
    }
    try {
      await exec(`
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.table_constraints
            WHERE table_name = 'invites' AND constraint_name = 'invites_role_check'
          ) THEN
            ALTER TABLE invites DROP CONSTRAINT invites_role_check;
          END IF;
        END$$;
      `);
    } catch (err) {
      console.warn('[startup migration] invites role constraint cleanup skipped:', (err as Error).message);
    }

    // Media & Content Studio assets (Task #79). The Drizzle model exists in
    // shared/schema.ts but no migration shipped at launch, so production DBs
    // were missing this table. Safe no-op in dev where it already exists.
    await exec(`
      CREATE TABLE IF NOT EXISTS media_assets (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        title TEXT NOT NULL,
        description TEXT,
        prompt TEXT NOT NULL,
        media_type TEXT NOT NULL,
        provider TEXT NOT NULL,
        storage_key TEXT,
        mime_type TEXT,
        thumbnail_key TEXT,
        duration_seconds INTEGER,
        size_bytes INTEGER,
        status TEXT NOT NULL DEFAULT 'generating',
        error_message TEXT,
        job_id TEXT,
        generation_params JSONB,
        is_published BOOLEAN NOT NULL DEFAULT FALSE,
        created_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        published_at TIMESTAMP,
        expires_at TIMESTAMP
      )
    `);
    // Task #134: relax expires_at to nullable so evergreen seeded assets
    // (e.g., the developer onboarding deck) can be stored without an
    // expiration date. Idempotent: no-op if already nullable.
    await exec(`ALTER TABLE media_assets ALTER COLUMN expires_at DROP NOT NULL`);

    // Production deploys have an ephemeral filesystem, so the on-disk copy of
    // a generated media asset is lost on every redeploy. Persist the bytes in
    // the database so the file/thumbnail endpoints can serve from the blob
    // when disk is empty. PK on (asset_id, kind) so writes upsert; ON DELETE
    // CASCADE keeps blobs tied to their parent media_assets row.
    await exec(`
      CREATE TABLE IF NOT EXISTS media_blobs (
        asset_id VARCHAR NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        content BYTEA NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (asset_id, kind)
      )
    `);

    // Task #766: walkthrough capture engine — scenario catalog + capture runs.
    // Must run AFTER media_assets DDL: walkthrough_runs has an FK to it, and a
    // fresh database would otherwise reject this statement.
    await exec(`
      CREATE TABLE IF NOT EXISTS walkthrough_scenarios (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        description TEXT,
        role TEXT NOT NULL DEFAULT 'owner',
        feature_area TEXT NOT NULL DEFAULT 'general',
        steps JSONB NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS walkthrough_runs (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        scenario_id VARCHAR NOT NULL REFERENCES walkthrough_scenarios(id) ON DELETE CASCADE,
        version INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'queued',
        error_message TEXT,
        superseded BOOLEAN NOT NULL DEFAULT false,
        video_asset_id VARCHAR REFERENCES media_assets(id) ON DELETE SET NULL,
        screenshot_asset_ids JSONB,
        cms_asset_ids JSONB,
        routes JSONB,
        app_version TEXT,
        demo_email TEXT,
        requested_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        started_at TIMESTAMP,
        finished_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE walkthrough_runs ADD COLUMN IF NOT EXISTS scenario_snapshot jsonb,
 ADD COLUMN IF NOT EXISTS request_key text, ADD COLUMN IF NOT EXISTS claim_id uuid,
 ADD COLUMN IF NOT EXISTS lease_until timestamptz, ADD COLUMN IF NOT EXISTS recorder_revision text;
CREATE UNIQUE INDEX IF NOT EXISTS walkthrough_request_key_uq ON walkthrough_runs(scenario_id,requested_by_user_id,request_key) WHERE request_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS walkthrough_recorder_presence (revision text PRIMARY KEY, seen_at timestamptz NOT NULL);`);
    await exec(`CREATE INDEX IF NOT EXISTS walkthrough_runs_scenario_idx ON walkthrough_runs(scenario_id)`);
    // Concurrency guards: no duplicate version numbers per scenario, and at
    // most one in-flight (queued/recording/transcoding) run per scenario.
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS walkthrough_runs_scenario_version_uq ON walkthrough_runs(scenario_id, version)`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS walkthrough_runs_one_active_uq ON walkthrough_runs(scenario_id) WHERE status IN ('queued','recording','transcoding')`);

    // Task #767: walkthrough → KB article provenance. Nullable columns on
    // cms_articles linking a generated article to its source scenario/run so
    // regeneration versions the same article instead of creating duplicates.
    await exec(`ALTER TABLE cms_articles ADD COLUMN IF NOT EXISTS origin TEXT`);
    await exec(`ALTER TABLE cms_articles ADD COLUMN IF NOT EXISTS source_scenario_id VARCHAR`);
    await exec(`ALTER TABLE cms_articles ADD COLUMN IF NOT EXISTS source_run_id VARCHAR`);
    // At most ONE walkthrough article per scenario — concurrent generate
    // requests can otherwise both create+link, breaking the regeneration
    // contract. Route-level 23505 recovery folds the loser into the canonical
    // article.
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS cms_articles_walkthrough_scenario_uq ON cms_articles(source_scenario_id) WHERE origin = 'walkthrough'`);

    // Task #170: Developer Codex internal pattern catalog. Populated by the
    // codex-indexer (nightly + on-demand) and queried by /admin/codex and the
    // AI Assistant's codex_search tool.
    await client.query(`
      CREATE TABLE IF NOT EXISTS codex_index (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        generated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS codex_index_kind_idx ON codex_index(kind)`);
    await client.query(`CREATE INDEX IF NOT EXISTS codex_index_name_idx ON codex_index(name)`);

    // Decision Log (Task 171): rationale + completeness for high-impact actions.
    await client.query(`
      CREATE TABLE IF NOT EXISTS decision_log (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        action_kind TEXT NOT NULL,
        target_kind TEXT NOT NULL,
        target_id TEXT,
        target_label TEXT,
        actor_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        rationale TEXT NOT NULL,
        completeness_score INTEGER,
        diff JSONB,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS decision_log_created_at_idx ON decision_log (created_at DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS decision_log_action_kind_idx ON decision_log (action_kind)`);
    await client.query(`CREATE INDEX IF NOT EXISTS decision_log_actor_idx ON decision_log (actor_user_id)`);

    // Task #210: Market Research news portal
    await exec(`
      CREATE TABLE IF NOT EXISTS market_research_articles (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        title TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        snippet TEXT NOT NULL,
        body TEXT NOT NULL,
        cover_image_url TEXT,
        source_url TEXT,
        source_name TEXT,
        category TEXT NOT NULL,
        tags TEXT[] NOT NULL DEFAULT '{}'::text[],
        us_relevance INTEGER NOT NULL DEFAULT 0,
        mx_relevance INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'draft',
        generated_by_ai BOOLEAN NOT NULL DEFAULT FALSE,
        published_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS market_research_articles_category_idx ON market_research_articles(category)`);
    await exec(`CREATE INDEX IF NOT EXISTS market_research_articles_status_idx ON market_research_articles(status)`);
    await exec(`CREATE INDEX IF NOT EXISTS market_research_articles_created_at_idx ON market_research_articles(created_at DESC)`);

    // Task #230: Home Internet (Broadband) tables and serviceType discriminator.
    await exec(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS service_type TEXT NOT NULL DEFAULT 'wireless'`);
    await exec(`ALTER TABLE user_subscriptions ADD COLUMN IF NOT EXISTS service_type TEXT NOT NULL DEFAULT 'wireless'`);
    await exec(`
      CREATE TABLE IF NOT EXISTS broadband_availability_checks (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        address_id INTEGER REFERENCES user_addresses(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        max_down_mbps INTEGER,
        max_up_mbps INTEGER,
        provider_ref TEXT,
        checked_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS broadband_avail_user_idx ON broadband_availability_checks(user_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS broadband_subscriptions (
        id SERIAL PRIMARY KEY,
        subscription_id INTEGER NOT NULL UNIQUE REFERENCES user_subscriptions(id) ON DELETE CASCADE,
        address_id INTEGER REFERENCES user_addresses(id) ON DELETE SET NULL,
        contract_term_months INTEGER NOT NULL DEFAULT 0,
        contract_start_date TIMESTAMP DEFAULT NOW(),
        install_status TEXT NOT NULL DEFAULT 'pending',
        install_scheduled_at TIMESTAMP,
        install_completed_at TIMESTAMP,
        installation_notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS broadband_devices (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        subscription_id INTEGER NOT NULL REFERENCES broadband_subscriptions(id) ON DELETE CASCADE,
        model TEXT NOT NULL DEFAULT 'Dot Home Gateway G1',
        mac_address TEXT,
        serial_number TEXT,
        status TEXT NOT NULL DEFAULT 'offline',
        low_power_mode BOOLEAN DEFAULT FALSE,
        firmware_version TEXT,
        last_seen_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS broadband_device_configs (
        id SERIAL PRIMARY KEY,
        device_id VARCHAR NOT NULL UNIQUE REFERENCES broadband_devices(id) ON DELETE CASCADE,
        ssid TEXT NOT NULL DEFAULT 'Dot-Home',
        encrypted_wifi_password TEXT,
        guest_network_enabled BOOLEAN DEFAULT FALSE,
        parental_controls JSONB,
        qos_profile TEXT DEFAULT 'balanced',
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Task #231: Broadband-specific catalog fields and admin-managed
    // coverage areas. Idempotent so existing deployments come up clean.
    await exec(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS download_mbps INTEGER`);
    await exec(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS upload_mbps INTEGER`);
    await exec(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS contract_term_months INTEGER`);
    await exec(`
      CREATE TABLE IF NOT EXISTS broadband_coverage_areas (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        country VARCHAR(4) NOT NULL DEFAULT 'US',
        postal_code TEXT NOT NULL,
        city TEXT,
        region TEXT,
        max_down_mbps INTEGER NOT NULL DEFAULT 1000,
        max_up_mbps INTEGER NOT NULL DEFAULT 1000,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS broadband_coverage_postal_idx ON broadband_coverage_areas(country, postal_code)`);

    // Task #246 — Exclusion Zones tables (categories, RAN, MCP)
    const { ensureExclusionTables } = await import("./coverage-exclusions");
    await ensureExclusionTables(async (sqlText: string) => {
      await exec(sqlText);
    });

    // Task #300 — Admin RFI/RFQ Workspace
    await exec(`
      CREATE TABLE IF NOT EXISTS tenders (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        title TEXT NOT NULL,
        customer TEXT NOT NULL,
        due_date TIMESTAMP,
        status TEXT NOT NULL DEFAULT 'draft',
        description TEXT,
        owner_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        extraction_status TEXT NOT NULL DEFAULT 'pending',
        extraction_error TEXT,
        submitted_at TIMESTAMP,
        outcome TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS organization_id VARCHAR`);
    // Task #304: per-tender strategic context fields backing the
    // RFI/RFQ doctrine "Minimum Context Set". Each is nullable; the AI
    // prompts fall through to customer defaults / global skill body
    // when missing.
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS strategic_goal TEXT`);
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS deal_size TEXT`);
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS buyer_persona TEXT`);
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS competitors TEXT[]`);
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS differentiators TEXT[]`);
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS constraints TEXT[]`);
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS tone TEXT`);
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS optimization_objective TEXT`);
    await exec(`ALTER TABLE tenders ADD COLUMN IF NOT EXISTS success_criteria TEXT`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tenders_status ON tenders(status)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tenders_customer ON tenders(customer)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tenders_org ON tenders(organization_id)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tenders_outcome ON tenders(outcome)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_documents (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        tender_id VARCHAR NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        filename TEXT NOT NULL,
        original_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        storage_key TEXT NOT NULL,
        uploaded_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        extracted_text TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tender_documents_tender ON tender_documents(tender_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_document_blobs (
        document_id VARCHAR PRIMARY KEY REFERENCES tender_documents(id) ON DELETE CASCADE,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        content BYTEA NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_questions (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        tender_id VARCHAR NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        document_id VARCHAR REFERENCES tender_documents(id) ON DELETE SET NULL,
        position INTEGER NOT NULL DEFAULT 0,
        section TEXT,
        question TEXT NOT NULL,
        answer TEXT,
        citations JSONB,
        status TEXT NOT NULL DEFAULT 'draft',
        owner_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        model TEXT,
        prompt_hash TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tender_questions_tender ON tender_questions(tender_id, position)`);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tender_questions_status ON tender_questions(status)`);
    // Task #309: admin-supplied category override (canonical slug or `custom:<slug>`).
    await exec(`ALTER TABLE tender_questions ADD COLUMN IF NOT EXISTS category_override TEXT`);
    // Task #342: preserve the original document answer separately from the
    // working answer so it can be shown first by default and reverted to.
    await exec(`ALTER TABLE tender_questions ADD COLUMN IF NOT EXISTS source_answer TEXT`);
    await exec(`ALTER TABLE tender_questions ADD COLUMN IF NOT EXISTS source_citations JSONB`);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_answer_versions (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        question_id VARCHAR NOT NULL REFERENCES tender_questions(id) ON DELETE CASCADE,
        answer TEXT NOT NULL,
        citations JSONB,
        source TEXT NOT NULL DEFAULT 'ai',
        model TEXT,
        prompt_hash TEXT,
        author_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tender_answer_versions_q ON tender_answer_versions(question_id, created_at DESC)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_artifacts (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        tender_id VARCHAR NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        question_id VARCHAR REFERENCES tender_questions(id) ON DELETE SET NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        content JSONB NOT NULL,
        model TEXT,
        prompt_hash TEXT,
        created_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tender_artifacts_tender ON tender_artifacts(tender_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_chat_messages (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        tender_id VARCHAR NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        citations JSONB,
        model TEXT,
        author_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tender_chat_tender ON tender_chat_messages(tender_id, created_at)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_approvals (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        tender_id VARCHAR NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        from_status TEXT NOT NULL,
        to_status TEXT NOT NULL,
        decision TEXT,
        notes TEXT,
        actor_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_audit_log (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        tender_id VARCHAR NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        event TEXT NOT NULL,
        message TEXT,
        actor_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        payload JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tender_audit_tender ON tender_audit_log(tender_id, created_at DESC)`);
    // Task #304: associations + post-tender survey + per-customer defaults
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_links (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        tender_id VARCHAR NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        ref_id VARCHAR NOT NULL,
        label TEXT,
        summary TEXT,
        created_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tender_links_tender ON tender_links(tender_id)`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_tender_links_unique ON tender_links(tender_id, kind, ref_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_surveys (
        tender_id VARCHAR PRIMARY KEY REFERENCES tenders(id) ON DELETE CASCADE,
        outcome TEXT,
        win_loss_reason TEXT,
        what_worked TEXT,
        what_didnt TEXT,
        evaluator_feedback TEXT,
        lessons_learned TEXT,
        score_received TEXT,
        completed_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        completed_at TIMESTAMP,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    // Task #304 follow-up: §10 survey expansion — reported deal size,
    // explicit "lost to" competitor field, and supporting attachments
    // (debrief decks, evaluator feedback PDFs).
    await exec(`ALTER TABLE tender_surveys ADD COLUMN IF NOT EXISTS deal_size_reported TEXT`);
    await exec(`ALTER TABLE tender_surveys ADD COLUMN IF NOT EXISTS lost_to_competitor TEXT`);
    await exec(`ALTER TABLE tender_surveys ADD COLUMN IF NOT EXISTS attachments JSONB DEFAULT '[]'::jsonb`);
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_customer_defaults (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id VARCHAR,
        customer TEXT NOT NULL,
        tone TEXT,
        optimization_objective TEXT,
        differentiators TEXT[],
        preferred_narrative TEXT,
        updated_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_tender_customer_defaults_org_customer ON tender_customer_defaults(COALESCE(organization_id, ''), lower(customer))`);
    // Task #325: per-tender knowledge-source selection for RFI/RFQ answer
    // generation. Defaults to every "Active (Feeding AI)" doc; rows here only
    // record deviations (a deselected active doc) and added asset/url sources.
    await exec(`
      CREATE TABLE IF NOT EXISTS tender_knowledge_sources (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        tender_id VARCHAR NOT NULL REFERENCES tenders(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        ref TEXT NOT NULL,
        label TEXT,
        included BOOLEAN NOT NULL DEFAULT TRUE,
        created_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_tender_knowledge_sources_tender ON tender_knowledge_sources(tender_id)`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_tender_knowledge_sources_unique ON tender_knowledge_sources(tender_id, kind, ref)`);
    // Seed the RFI/RFQ Response Strategy doctrine as a first-class skill
    // (kind='rfi_rfq'). Lazy import keeps cold-boot startup linear.
    try {
      const { seedRfiRfqStrategySkill } = await import("./rfi-rfq-skill-seed");
      await seedRfiRfqStrategySkill(client);
    } catch (err) {
      console.error("[rfi-rfq-skill-seed] failed:", err);
    }

    // Task #316: admin-configurable carrier catalog per country. Replaces the
    // hardcoded CARRIER_NETWORKS constant in client/src/lib/constants.tsx so the
    // business can onboard new carriers without an engineering change.
    await exec(`
      CREATE TABLE IF NOT EXISTS country_carriers (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        country TEXT NOT NULL,
        name TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS country_carriers_country_idx ON country_carriers(country)`);
    // Seed the legacy hardcoded carrier list once, only when the table is empty,
    // so existing plan-wizard behaviour is preserved out of the box.
    {
      const { rows } = await client.query(`SELECT COUNT(*)::int AS count FROM country_carriers`);
      if (!rows?.[0]?.count) {
        const defaults: Array<[string, string[]]> = [
          ["United States", ["AT&T", "Verizon"]],
          ["Mexico", ["Altan", "Telcel", "Movistar"]],
          ["Canada", ["Rogers"]],
        ];
        for (const [country, carriers] of defaults) {
          for (let i = 0; i < carriers.length; i++) {
            await exec(
              `INSERT INTO country_carriers (country, name, is_active, sort_order) VALUES ($1, $2, TRUE, $3)`,
              [country, carriers[i], i],
            );
          }
        }
      }
    }

    // ---------------------------------------------------------------------
    // Partner Billing (Task #442) — wholesale B2B billing tables (Phase 1).
    // Amounts are integer cents; spec/metric/snapshot payloads are jsonb.
    // All idempotent: CREATE TABLE IF NOT EXISTS, ADD COLUMN IF NOT EXISTS.
    // ---------------------------------------------------------------------
    await exec(`
      CREATE TABLE IF NOT EXISTS billing_role_assignments (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        billing_role TEXT NOT NULL,
        assigned_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_role_assignments ON billing_role_assignments(user_id, billing_role)`);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_models (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        description TEXT,
        required_inputs JSONB NOT NULL DEFAULT '[]'::jsonb,
        proration_strategy TEXT NOT NULL DEFAULT 'none',
        overage_behavior TEXT NOT NULL DEFAULT 'none',
        validation_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
        handler_ref TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_specs (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id VARCHAR REFERENCES brands(id) ON DELETE CASCADE,
        contract_id VARCHAR REFERENCES wholesale_contracts(id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        spec JSONB NOT NULL DEFAULT '{}'::jsonb,
        amendment_policy TEXT NOT NULL DEFAULT 'next_cycle',
        effective_from TEXT,
        effective_to TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        version INTEGER NOT NULL DEFAULT 1,
        parent_spec_id VARCHAR,
        ai_confidence JSONB,
        ai_citations JSONB,
        approved_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        approved_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_billing_specs_brand ON billing_specs(brand_id)`);

    await exec(`
      CREATE TABLE IF NOT EXISTS rate_tables (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        table_type TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'USD',
        rates JSONB NOT NULL DEFAULT '[]'::jsonb,
        version INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'draft',
        effective_from TEXT,
        effective_to TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_runs (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        billing_period TEXT NOT NULL,
        snapshot_at TIMESTAMP,
        status TEXT NOT NULL DEFAULT 'queued',
        parent_run_id VARCHAR,
        dry_run BOOLEAN NOT NULL DEFAULT FALSE,
        triggered_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        notes TEXT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_run_jobs (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        run_id VARCHAR NOT NULL REFERENCES billing_runs(id) ON DELETE CASCADE,
        brand_id VARCHAR REFERENCES brands(id) ON DELETE SET NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        gate_result JSONB,
        hold_reason TEXT,
        usage_snapshot JSONB,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_billing_run_jobs_run ON billing_run_jobs(run_id)`);

    await exec(`
      CREATE TABLE IF NOT EXISTS wholesale_invoices (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        run_id VARCHAR REFERENCES billing_runs(id) ON DELETE SET NULL,
        brand_id VARCHAR REFERENCES brands(id) ON DELETE SET NULL,
        billing_period TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'DRAFT',
        currency TEXT NOT NULL DEFAULT 'USD',
        subtotal_cents INTEGER NOT NULL DEFAULT 0,
        adjustments_cents INTEGER NOT NULL DEFAULT 0,
        total_cents INTEGER NOT NULL DEFAULT 0,
        invoice_number TEXT,
        external_ref TEXT,
        pdf_url TEXT,
        committed_at TIMESTAMP,
        delivered_at TIMESTAMP,
        reconciled_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_wholesale_invoices_brand ON wholesale_invoices(brand_id)`);

    await exec(`
      CREATE TABLE IF NOT EXISTS wholesale_invoice_line_items (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id VARCHAR NOT NULL REFERENCES wholesale_invoices(id) ON DELETE CASCADE,
        model_code TEXT,
        description TEXT NOT NULL,
        quantity NUMERIC(18,6) NOT NULL DEFAULT 0,
        unit TEXT,
        unit_rate_cents INTEGER NOT NULL DEFAULT 0,
        subtotal_cents INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_wholesale_invoice_line_items_invoice ON wholesale_invoice_line_items(invoice_id)`);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_adjustments (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id VARCHAR NOT NULL REFERENCES wholesale_invoices(id) ON DELETE CASCADE,
        adjustment_type TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        amount_cents INTEGER NOT NULL DEFAULT 0,
        note TEXT,
        requires_dual_approval BOOLEAN NOT NULL DEFAULT FALSE,
        status TEXT NOT NULL DEFAULT 'applied',
        applied_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        approved_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        approved_at TIMESTAMP,
        applied_at TIMESTAMP DEFAULT NOW(),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    // Dual-approval columns for installs created before Task #444.
    await exec(`ALTER TABLE billing_adjustments ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'applied'`);
    await exec(`ALTER TABLE billing_adjustments ADD COLUMN IF NOT EXISTS approved_by_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL`);
    await exec(`ALTER TABLE billing_adjustments ADD COLUMN IF NOT EXISTS approved_at TIMESTAMP`);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_invoice_approvals (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id VARCHAR NOT NULL REFERENCES wholesale_invoices(id) ON DELETE CASCADE,
        reviewer_role TEXT NOT NULL,
        reviewer_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        decision TEXT NOT NULL,
        reason TEXT,
        decided_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_anomaly_flags (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id VARCHAR NOT NULL REFERENCES wholesale_invoices(id) ON DELETE CASCADE,
        flag_type TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'info',
        metric JSONB,
        resolved BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_disputes (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id VARCHAR NOT NULL REFERENCES wholesale_invoices(id) ON DELETE CASCADE,
        line_item_id VARCHAR REFERENCES wholesale_invoice_line_items(id) ON DELETE SET NULL,
        amount_cents INTEGER NOT NULL DEFAULT 0,
        reason_category TEXT NOT NULL,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'OPEN',
        assigned_am_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        resolved_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_audit_events (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        actor_user_id VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        actor_role TEXT,
        billing_role TEXT,
        event_type TEXT NOT NULL,
        entity_type TEXT,
        entity_id VARCHAR,
        detail JSONB,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_billing_audit_events_entity ON billing_audit_events(entity_type, entity_id)`);

    await exec(`
      CREATE TABLE IF NOT EXISTS billing_delivery_log (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        invoice_id VARCHAR NOT NULL REFERENCES wholesale_invoices(id) ON DELETE CASCADE,
        channel TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        recipient TEXT,
        failure_reason TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        delivered_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);

    // Advanced Routing (Task #537): AI voice agent voice selection + scheduled
    // outbound calls for the subscriber Advanced Routing section.
    await exec(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS ai_voice_agent_voice TEXT DEFAULT 'alloy'`);
    await exec(`
      CREATE TABLE IF NOT EXISTS scheduled_outbound_calls (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        recipient TEXT NOT NULL,
        scheduled_at TIMESTAMP NOT NULL,
        purpose TEXT,
        recurrence TEXT NOT NULL DEFAULT 'none',
        status TEXT NOT NULL DEFAULT 'scheduled',
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_scheduled_outbound_calls_user ON scheduled_outbound_calls(user_id)`);
    // Subscriber My Network contextual events. These are durable, user-scoped
    // intents; settings actions remain explicitly planned/simulated.
    await exec(`
      CREATE TABLE IF NOT EXISTS connectivity_events (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        schedule_mode TEXT NOT NULL,
        title TEXT NOT NULL,
        schedule_start TIMESTAMP NOT NULL,
        schedule_end TIMESTAMP,
        recurrence TEXT,
        location_label TEXT,
        target_definition JSONB,
        target_progress INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'upcoming',
        origin TEXT NOT NULL DEFAULT 'manual',
        scheduled_call_id INTEGER REFERENCES scheduled_outbound_calls(id) ON DELETE SET NULL,
        acr_rule_key TEXT,
        details JSONB,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS idx_connectivity_events_user ON connectivity_events(user_id, schedule_start)`);

    // Seed the M01–M11 billing model registry idempotently. Lazy import keeps
    // cold-boot startup linear (mirrors the rfi-rfq skill seed pattern).
    try {
      const { seedBillingModels, BILLING_MODEL_SEEDS } = await import("./billing-model-seed");
      await seedBillingModels(client);
      // Drift guard: verify every canonical model code persisted with its
      // expected name. Logs a warning rather than crashing boot.
      const expected = BILLING_MODEL_SEEDS;
      const { rows } = await client.query(
        `SELECT code, name FROM billing_models WHERE code = ANY($1)`,
        [expected.map((m) => m.code)],
      );
      const byCode = new Map(rows.map((r: any) => [r.code, r.name]));
      const problems = expected
        .filter((m) => byCode.get(m.code) !== m.name)
        .map((m) => `${m.code} (expected "${m.name}", got ${JSON.stringify(byCode.get(m.code) ?? null)})`);
      if (byCode.size !== expected.length || problems.length > 0) {
        console.warn(
          `[billing-model-seed] registry drift detected: have ${byCode.size}/${expected.length} canonical models.` +
            (problems.length ? ` Mismatches: ${problems.join("; ")}` : ""),
        );
      }
    } catch (err) {
      console.error("[billing-model-seed] failed:", err);
    }

    // Seed the Partner Billing Skill/Instruction (kind='partner_billing').
    try {
      const { seedPartnerBillingSkill } = await import("./partner-billing-skill-seed");
      await seedPartnerBillingSkill(client);
    } catch (err) {
      console.error("[partner-billing-skill-seed] failed:", err);
    }

    // Task #549: step-up security — recovery configuration + verification
    // challenges (email OTP hashes / eSIM nonces). Idempotent CREATEs per the
    // project's production-migration convention.
    await exec(`
      CREATE TABLE IF NOT EXISTS user_recovery_config (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        backup_email TEXT,
        backup_email_verified_at TIMESTAMP,
        backup_phone TEXT,
        backup_phone_verified_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS step_up_challenges (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL,
        code_hash TEXT,
        target TEXT,
        nonce TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TIMESTAMP NOT NULL,
        consumed_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS step_up_challenges_user_purpose_idx ON step_up_challenges(user_id, purpose)`);

    // Seed a few demo draft invoices so the Finance / Revenue Assurance review
    // queue is usable before the calculation engine ships (Task #444).
    try {
      const { seedDemoInvoices } = await import("./billing-invoice-seed");
      await seedDemoInvoices(client);
    } catch (err) {
      console.error("[billing-invoice-seed] failed:", err);
    }

    // Task #547: Consented data monetization & value exchange.
    // Per-user per-category consent registry + append-only audit trail +
    // admin-managed offers catalog + subscriber offer responses.
    await exec(`
      CREATE TABLE IF NOT EXISTS data_consents (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'revoked',
        purpose_text TEXT,
        granted_at TIMESTAMP,
        revoked_at TIMESTAMP,
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (user_id, category)
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS data_consent_events (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        action TEXT NOT NULL,
        purpose_text TEXT,
        actor_user_id VARCHAR,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`CREATE INDEX IF NOT EXISTS data_consent_events_user_idx ON data_consent_events(user_id)`);
    await exec(`
      CREATE TABLE IF NOT EXISTS value_offers (
        id VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
        brand_id VARCHAR REFERENCES brands(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'perk',
        required_consent_category TEXT,
        eligible_plan_ids TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        created_by VARCHAR,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS value_offer_responses (
        id SERIAL PRIMARY KEY,
        offer_id VARCHAR NOT NULL REFERENCES value_offers(id) ON DELETE CASCADE,
        user_id VARCHAR NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        response TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE (offer_id, user_id)
      )
    `);

    // Task #659 — the sequence backing generateOrderNumber() (ORD-YYYYMMDD-NNNNNN)
    // was never created in production, so subscriber plan orders failed with
    // `relation "order_number_seq" does not exist`. Idempotent create here so
    // every environment has it; generateOrderNumber also self-heals on demand.
    await exec(`CREATE SEQUENCE IF NOT EXISTS order_number_seq`);
    // Task #660 — if the sequence is (re)created while orders already exist,
    // it restarts at 1 and the next order collides with
    // orders_order_number_key (duplicate ORD-YYYYMMDD-NNNNNN on the same
    // day). Align it past the highest existing numeric suffix; never lower
    // an already-advanced sequence.
    await exec(`
      DO $$
      DECLARE mx BIGINT;
      BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'orders') THEN
          SELECT COALESCE(MAX(split_part(order_number, '-', 3)::BIGINT), 0) INTO mx
            FROM orders WHERE order_number ~ '^ORD-\\d{8}-\\d+$';
          IF mx > 0 THEN
            PERFORM setval('order_number_seq',
              GREATEST(mx, (SELECT COALESCE(last_value, 0) FROM order_number_seq)));
          END IF;
        END IF;
      END $$;
    `);

    // Task #659 — prevent duplicate subscriptions at the data layer. First
    // cancel any legacy duplicate non-cancelled rows (keep the OLDEST row per
    // user+plan — the original subscription), then enforce uniqueness with a
    // partial unique index so concurrent subscribe requests can't both insert.
    await exec(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'user_subscriptions') THEN
          -- Task #713: top-up subscriptions (metadata.topUp = true) are
          -- DELIBERATE additional same-plan rows — never dedupe or cancel
          -- them, and exclude them from the uniqueness rule below.
          UPDATE user_subscriptions s
          SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
          WHERE s.status <> 'cancelled'
            AND (s.metadata->>'topUp') IS DISTINCT FROM 'true'
            AND EXISTS (
              SELECT 1 FROM user_subscriptions k
              WHERE k.user_id = s.user_id AND k.plan_id = s.plan_id
                AND k.status <> 'cancelled' AND k.id < s.id
                AND (k.metadata->>'topUp') IS DISTINCT FROM 'true'
            );
          -- v2 index (Task #713): same guarantee as before for ordinary
          -- subscriptions, but top-up rows are exempt so a subscriber can
          -- hold several Global PAYG top-ups at once.
          DROP INDEX IF EXISTS user_subscriptions_active_plan_uniq;
          CREATE UNIQUE INDEX IF NOT EXISTS user_subscriptions_active_plan_uniq_v2
            ON user_subscriptions (user_id, plan_id)
            WHERE status <> 'cancelled' AND (metadata->>'topUp') IS DISTINCT FROM 'true';
          -- Top-up purchase reservation guard: at most ONE pending
          -- ('created') top-up reservation per user+plan, enforced by the
          -- database so concurrent requests on DIFFERENT app instances
          -- cannot both reserve (the second insert gets 23505 and turns
          -- into a duplicate-purchase 409).
          CREATE UNIQUE INDEX IF NOT EXISTS user_subscriptions_topup_reservation_uniq
            ON user_subscriptions (user_id, plan_id)
            WHERE status = 'created' AND (metadata->>'topUp') = 'true';
          -- Cross-instance top-up purchase guard: one row per user+plan,
          -- claimed via an atomic conditional upsert. Unlike the pending-
          -- reservation index above, the guard row PERSISTS after the sale
          -- completes, so the dedupe window is DB-enforced across instances
          -- (a racer can't slip in the moment the reservation activates).
          CREATE TABLE IF NOT EXISTS topup_purchase_guards (
            user_id VARCHAR NOT NULL,
            plan_id VARCHAR NOT NULL,
            claimed_at TIMESTAMP NOT NULL DEFAULT NOW(),
            claim_token VARCHAR NOT NULL,
            PRIMARY KEY (user_id, plan_id)
          );
          -- Ownership flag: TRUE while a request is actively processing a
          -- purchase. Takeover of a HELD guard is only allowed after a long
          -- staleness horizon (crashed holder), never inside a live request.
          ALTER TABLE topup_purchase_guards ADD COLUMN IF NOT EXISTS held BOOLEAN NOT NULL DEFAULT FALSE;
          -- Task #715: audit log for admin top-up reconciliation actions.
          CREATE TABLE IF NOT EXISTS topup_reconcile_notes (
            id          SERIAL PRIMARY KEY,
            line_id     VARCHAR NOT NULL,
            user_id     VARCHAR NOT NULL,
            acknowledged_by   VARCHAR NOT NULL,
            live_count_at_note  INT NOT NULL DEFAULT 0,
            local_count_at_note INT NOT NULL DEFAULT 0,
            note_text   TEXT,
            created_at  TIMESTAMP NOT NULL DEFAULT NOW()
          );
          -- Exactly one completed activation order per top-up subscription,
          -- enforced by the database so racing order-repair/activation
          -- paths cannot double-bill. Remediate any duplicates first (keep
          -- the earliest), then create the index; a failure here is LOUD —
          -- the migration statement fails and the purchase endpoint
          -- independently refuses to sell until the index exists.
          IF NOT EXISTS (
            SELECT 1 FROM pg_indexes WHERE indexname = 'orders_topup_activated_uniq'
          ) THEN
            UPDATE orders o SET status = 'cancelled'
             WHERE o.order_type = 'topup_activated' AND o.status = 'completed'
               AND EXISTS (
                 SELECT 1 FROM orders k
                  WHERE k.subscription_id = o.subscription_id
                    AND k.order_type = 'topup_activated' AND k.status = 'completed'
                    AND k.id < o.id
               );
            CREATE UNIQUE INDEX orders_topup_activated_uniq
              ON orders (subscription_id)
              WHERE order_type = 'topup_activated' AND status = 'completed';
          END IF;
        END IF;
      END $$;
    `);

    // Task #688 — the GLOBAL PAYG plan was seeded with a placeholder UUID;
    // the real Dot plan now exists as 07e0b1a8-9958-4417-9571-b7d1c1bfa2c8.
    // Rename the plan's primary key in place: clone the plans row under the
    // new id, repoint every stored reference (FK columns, non-FK text/varchar
    // *plan_id columns, eligible_plan_ids JSON text, and any jsonb payloads
    // that embed the old id), then drop the old row. One DO block = atomic;
    // every branch is guarded so it is a strict no-op when the old id is
    // absent (fresh deploys seed the real id directly), per the
    // startup-migration hash-skip rules.
    await exec(`
      DO $$
      DECLARE
        old_id CONSTANT text := 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
        new_id CONSTANT text := '07e0b1a8-9958-4417-9571-b7d1c1bfa2c8';
        r record;
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.tables
                        WHERE table_schema = 'public' AND table_name = 'plans') THEN
          RETURN;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM plans WHERE id = old_id) THEN
          RETURN;
        END IF;

        -- 1) Clone the plans row under the real id (no-op if it already exists).
        INSERT INTO plans
        SELECT (jsonb_populate_record(NULL::plans,
                  to_jsonb(p) || jsonb_build_object('id', new_id))).*
          FROM plans p WHERE p.id = old_id
        ON CONFLICT (id) DO NOTHING;

        -- 2) Repoint every text/varchar column that looks like a plan-id
        --    reference (covers FK and non-FK stored references alike).
        FOR r IN
          SELECT c.table_name, c.column_name
            FROM information_schema.columns c
            JOIN information_schema.tables t
              ON t.table_schema = c.table_schema AND t.table_name = c.table_name
           WHERE c.table_schema = 'public'
             AND t.table_type = 'BASE TABLE'
             AND c.data_type IN ('text', 'character varying')
             AND (c.column_name LIKE '%plan\\_id' OR c.column_name = 'eligible_plan_ids')
             AND NOT (c.table_name = 'plans' AND c.column_name = 'id')
        LOOP
          IF r.column_name = 'eligible_plan_ids' THEN
            EXECUTE format(
              'UPDATE %I SET %I = replace(%I, %L, %L) WHERE %I LIKE %L',
              r.table_name, r.column_name, r.column_name, old_id, new_id,
              r.column_name, '%' || old_id || '%');
          ELSE
            EXECUTE format(
              'UPDATE %I SET %I = %L WHERE %I = %L',
              r.table_name, r.column_name, new_id, r.column_name, old_id);
          END IF;
        END LOOP;

        -- 3) Rewrite any jsonb payload that embeds the old id.
        FOR r IN
          SELECT c.table_name, c.column_name
            FROM information_schema.columns c
            JOIN information_schema.tables t
              ON t.table_schema = c.table_schema AND t.table_name = c.table_name
           WHERE c.table_schema = 'public'
             AND t.table_type = 'BASE TABLE'
             AND c.data_type = 'jsonb'
        LOOP
          EXECUTE format(
            'UPDATE %I SET %I = replace(%I::text, %L, %L)::jsonb WHERE %I::text LIKE %L',
            r.table_name, r.column_name, r.column_name, old_id, new_id,
            r.column_name, '%' || old_id || '%');
        END LOOP;

        -- 4) Drop the placeholder row — nothing references it anymore.
        DELETE FROM plans WHERE id = old_id;
        RAISE NOTICE '[startup migration] GLOBAL PAYG plan id migrated to real Dot id';
      END $$;
    `);

    // One-time data fix: legacy GLOBAL PAYG subscriptions carried a
    // century-long placeholder expiry (year 2126). Restamp them to a real
    // 30-day validity window from now. Idempotent — matches only far-future
    // placeholders, so already-fixed rows are untouched.
    await exec(`
      UPDATE user_subscriptions us
         SET expires_at = NOW() + INTERVAL '30 days',
             billing_cycle_start = NOW(),
             billing_cycle_end = NOW() + INTERVAL '30 days',
             updated_at = NOW()
        FROM plans p
       WHERE p.id = us.plan_id
         AND UPPER(COALESCE(p.name, '')) = 'GLOBAL PAYG'
         AND us.status = 'active'
         AND us.expires_at > NOW() + INTERVAL '50 years';
    `);

    // GLOBAL PAYG is data-only. Match only its stable seed identifier: plan
    // names are not unique, so same-name operator plans must remain untouched.
    await exec(PAYG_CATALOG_CORRECTION_SQL);

    // ACP invitations are independently controlled per Dot environment and
    // default closed. Compensate safely for the deployed singleton schema:
    // retain its cap values as disabled environment rows, without inventing
    // organization or brand authorization.
    await exec(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
           WHERE table_schema='public' AND table_name='acp_invitation_policies'
             AND column_name='id'
        ) THEN
          ALTER TABLE acp_invitation_policies RENAME TO acp_invitation_policies_global_legacy;
          CREATE TABLE acp_invitation_policies (
            environment TEXT PRIMARY KEY,
            enabled BOOLEAN NOT NULL DEFAULT FALSE,
            organization_id VARCHAR REFERENCES organizations(id) ON DELETE RESTRICT,
            brand_id VARCHAR REFERENCES brands(id) ON DELETE RESTRICT,
            expires_in_hours INTEGER NOT NULL DEFAULT 24 CHECK (expires_in_hours BETWEEN 1 AND 720),
            per_key_hourly_cap INTEGER NOT NULL DEFAULT 0 CHECK (per_key_hourly_cap >= 0),
            per_key_daily_cap INTEGER NOT NULL DEFAULT 0 CHECK (per_key_daily_cap >= 0),
            updated_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
            created_at TIMESTAMP NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMP NOT NULL DEFAULT NOW()
          );
          INSERT INTO acp_invitation_policies
            (environment, enabled, expires_in_hours, per_key_hourly_cap, per_key_daily_cap,
             updated_by, created_at, updated_at)
          SELECT env.environment, FALSE, expires_in_hours, per_key_hourly_cap,
                 per_key_daily_cap, updated_by, created_at, updated_at
          FROM acp_invitation_policies_global_legacy
          CROSS JOIN (VALUES ('staging'::TEXT), ('production'::TEXT)) AS env(environment)
          WHERE id = 'global';
          DROP TABLE acp_invitation_policies_global_legacy;
        END IF;
      END $$;
    `);
    await exec(`
      CREATE TABLE IF NOT EXISTS acp_invitation_policies (
        environment TEXT PRIMARY KEY,
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        organization_id VARCHAR REFERENCES organizations(id) ON DELETE RESTRICT,
        brand_id VARCHAR REFERENCES brands(id) ON DELETE RESTRICT,
        expires_in_hours INTEGER NOT NULL DEFAULT 24 CHECK (expires_in_hours BETWEEN 1 AND 720),
        per_key_hourly_cap INTEGER NOT NULL DEFAULT 0 CHECK (per_key_hourly_cap >= 0),
        per_key_daily_cap INTEGER NOT NULL DEFAULT 0 CHECK (per_key_daily_cap >= 0),
        updated_by VARCHAR REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await exec(`ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS environment TEXT`);
    await exec(`ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS organization_id VARCHAR`);
    await exec(`ALTER TABLE acp_invitation_requests ADD COLUMN IF NOT EXISTS brand_id VARCHAR`);
    await exec(`UPDATE acp_invitation_requests SET environment = 'legacy_unscoped' WHERE environment IS NULL`);
    await exec(`ALTER TABLE acp_invitation_requests ALTER COLUMN environment SET NOT NULL`);

    const { generateSchemaCoverageStatements } = await import("./release-gate");
    for (const stmt of generateSchemaCoverageStatements(SCHEMA_COVERAGE_TABLES)) {
      await exec(stmt).catch((e: any) => {
        console.error(`[startup-migrations] schema coverage statement failed: ${String(e?.message || e)}`);
      });
    }
    // The canonical catalog migration includes revision immutability guards,
    // lineage backfills, and subscription enforcement that schema coverage
    // cannot derive from Drizzle. Run it as one atomic, idempotent statement
    // batch after its BOSS dependencies have been covered above.
    await exec(CANONICAL_CATALOG_DDL);
    // Task #836 depends on the canonical catalog tables created immediately
    // above, so it runs after that aggregate rather than generic coverage.
    await exec(SERVICE_FULFILLMENT_DDL);
    await exec(SUBSCRIPTION_PLAN_CHANGE_DDL);
    // Isolated additive tables survive migration-only code rollback.
    await exec(COHORT_MIGRATION_DDL);
    await exec(MIGRATION_SIMULATION_DDL);
    await exec(MIGRATION_CONTROLLED_KNOWLEDGE_DDL);
    await exec(MIGRATION_GOVERNANCE_DDL);
    await exec(CATALOG_FULFILLMENT_INTEGRITY_DDL);
    // Tester verification tables need invariants omitted by the generic schema
    // coverage renderer. Keep these in lockstep with migration 0021.
    await exec(`CREATE INDEX IF NOT EXISTS service_verification_runs_subscription_tester_idx ON service_verification_runs(subscription_id, tester_id, updated_at)`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS service_verification_runs_one_active_uniq ON service_verification_runs(subscription_id, tester_id) WHERE status = 'in_progress'`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS service_verification_case_results_run_case_uniq ON service_verification_case_results(run_id, case_key)`);
    await exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'service_verification_runs_status_chk') THEN
          ALTER TABLE service_verification_runs ADD CONSTRAINT service_verification_runs_status_chk
            CHECK (status IN ('in_progress', 'completed'));
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'service_verification_case_results_status_chk') THEN
          ALTER TABLE service_verification_case_results ADD CONSTRAINT service_verification_case_results_status_chk
            CHECK (status IN ('not_started', 'passed', 'failed', 'blocked'));
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'service_verification_case_results_case_key_chk') THEN
          ALTER TABLE service_verification_case_results ADD CONSTRAINT service_verification_case_results_case_key_chk
            CHECK (case_key IN ('voicemail', 'wifi_calling'));
        END IF;
      END $$
    `);
    // Task #792: schema coverage creates/self-heals the BOSS tables above.
    // Drizzle's lightweight coverage renderer intentionally omits table-level
    // checks and uniqueness, so install those invariants explicitly as well.
    // Each ALTER is independently idempotent and savepoint-safe.
    for (const [table, constraint] of [
      ["boss_brand_configs", "boss_brand_configs_rollout_stage_chk"],
      ["boss_service_orders", "boss_service_orders_status_chk"],
      ["boss_service_order_items", "boss_service_order_items_status_chk"],
      ["boss_resource_holds", "boss_resource_holds_status_chk"],
    ]) {
      await exec(`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${constraint}`);
    }
    await exec(`
      UPDATE boss_brand_configs SET rollout_stage = CASE rollout_stage
        WHEN 'disabled' THEN 'simulation' WHEN 'observe' THEN 'staging_readonly'
        WHEN 'pilot' THEN 'beta' WHEN 'enabled' THEN 'cutover'
        WHEN 'paused' THEN 'killed' ELSE rollout_stage END
      WHERE rollout_stage IN ('disabled','observe','pilot','enabled','paused')
    `);
    await exec(`
      UPDATE boss_service_orders SET status = CASE status
        WHEN 'accepted' THEN 'pending' WHEN 'completed' THEN 'confirmed'
        WHEN 'cancelled' THEN 'failed' ELSE status END
      WHERE status IN ('accepted','completed','cancelled')
    `);
    await exec(`
      UPDATE boss_service_order_items SET status = CASE status
        WHEN 'completed' THEN 'confirmed' WHEN 'cancelled' THEN 'failed' ELSE status END
      WHERE status IN ('completed','cancelled')
    `);
    await exec(`UPDATE boss_resource_inventory SET status = UPPER(status) WHERE status IN ('available','reserved','assigned','quarantined','retired')`);
    await exec(`UPDATE boss_resource_holds SET status = UPPER(status) WHERE status IN ('active','held','consumed','released','expired')`);
    await exec(`UPDATE boss_resource_holds SET status = 'HELD' WHERE status = 'ACTIVE'`);
    await exec(`ALTER TABLE boss_brand_configs ALTER COLUMN rollout_stage SET DEFAULT 'simulation'`);
    await exec(`ALTER TABLE boss_service_orders ALTER COLUMN status SET DEFAULT 'simulated'`);
    await exec(`ALTER TABLE boss_resource_inventory ALTER COLUMN status SET DEFAULT 'AVAILABLE'`);
    await exec(`ALTER TABLE boss_resource_holds ALTER COLUMN status SET DEFAULT 'HELD'`);
    const bossConstraints = [
      `ALTER TABLE user_service_template_assignments ADD CONSTRAINT user_service_template_assignments_user_uniq UNIQUE (user_id)`,
      `ALTER TABLE user_service_template_assignments ADD CONSTRAINT user_service_template_assignments_revision_chk CHECK (revision > 0)`,
      `ALTER TABLE user_service_template_assignment_history ADD CONSTRAINT user_service_template_assignment_history_revision_uniq UNIQUE (assignment_id, revision)`,
      `ALTER TABLE user_service_template_assignment_history ADD CONSTRAINT user_service_template_assignment_history_revision_chk CHECK (revision > 0)`,
      `ALTER TABLE boss_brand_configs ADD CONSTRAINT boss_brand_configs_brand_environment_uniq UNIQUE (brand_id, environment)`,
      `ALTER TABLE boss_brand_configs ADD CONSTRAINT boss_brand_configs_environment_chk CHECK (environment IN ('staging','production'))`,
      `ALTER TABLE boss_brand_configs ADD CONSTRAINT boss_brand_configs_rollout_stage_chk CHECK (rollout_stage IN ('simulation','staging_readonly','shadow','staging_writes','beta','cutover','killed'))`,
      `ALTER TABLE boss_catalog_offerings ADD CONSTRAINT boss_catalog_offerings_external_uniq UNIQUE (brand_id, environment, external_offering_id)`,
      `ALTER TABLE boss_catalog_offerings ADD CONSTRAINT boss_catalog_offerings_code_uniq UNIQUE (brand_id, environment, code)`,
      `ALTER TABLE boss_catalog_offerings ADD CONSTRAINT boss_catalog_offerings_environment_chk CHECK (environment IN ('staging','production'))`,
      `ALTER TABLE boss_catalog_offerings ADD CONSTRAINT boss_catalog_offerings_source_state_chk CHECK (source_state IN ('live','stale','unavailable','simulated'))`,
      `ALTER TABLE boss_catalog_offering_characteristics ADD CONSTRAINT boss_catalog_offering_characteristics_name_uniq UNIQUE (offering_id, name)`,
      `ALTER TABLE boss_catalog_offering_characteristics ADD CONSTRAINT boss_catalog_offering_characteristics_sort_chk CHECK (sort_order >= 0)`,
      `ALTER TABLE boss_service_orders ADD CONSTRAINT boss_service_orders_idempotency_uniq UNIQUE (brand_id, environment, idempotency_key)`,
      `ALTER TABLE boss_service_orders ADD CONSTRAINT boss_service_orders_external_id_uniq UNIQUE (brand_id, environment, external_id)`,
      `ALTER TABLE boss_service_orders ADD CONSTRAINT boss_service_orders_transaction_id_uniq UNIQUE (brand_id, environment, transaction_id)`,
      `ALTER TABLE boss_service_orders ADD CONSTRAINT boss_service_orders_environment_chk CHECK (environment IN ('staging','production'))`,
      `ALTER TABLE boss_service_orders ADD CONSTRAINT boss_service_orders_status_chk CHECK (status IN ('simulated','pending','in_progress','confirmed','failed','partial'))`,
      `ALTER TABLE boss_service_orders ADD CONSTRAINT boss_service_orders_profile_revision_chk CHECK (profile_revision IS NULL OR profile_revision > 0)`,
      `ALTER TABLE boss_service_orders ADD CONSTRAINT boss_service_orders_poll_attempt_count_chk CHECK (poll_attempt_count >= 0)`,
      `ALTER TABLE boss_service_order_items ADD CONSTRAINT boss_service_order_items_line_uniq UNIQUE (order_id, line_number)`,
      `ALTER TABLE boss_service_order_items ADD CONSTRAINT boss_service_order_items_external_item_uniq UNIQUE (order_id, external_item_id)`,
      `ALTER TABLE boss_service_order_items ADD CONSTRAINT boss_service_order_items_line_chk CHECK (line_number > 0)`,
      `ALTER TABLE boss_service_order_items ADD CONSTRAINT boss_service_order_items_quantity_chk CHECK (quantity > 0)`,
      `ALTER TABLE boss_service_order_items ADD CONSTRAINT boss_service_order_items_status_chk CHECK (status IN ('simulated','pending','in_progress','confirmed','failed','partial'))`,
      `ALTER TABLE boss_service_order_status_history ADD CONSTRAINT boss_service_order_status_history_event_uniq UNIQUE (order_id, external_event_id)`,
      `ALTER TABLE boss_service_order_status_history ADD CONSTRAINT boss_service_order_status_history_status_chk CHECK (status IN ('simulated','pending','in_progress','confirmed','failed','partial'))`,
      `ALTER TABLE boss_service_order_external_refs ADD CONSTRAINT boss_service_order_external_refs_provider_uniq UNIQUE (provider, reference_type, external_id)`,
      `ALTER TABLE boss_service_order_external_refs ADD CONSTRAINT boss_service_order_external_refs_order_uniq UNIQUE (order_id, provider, reference_type)`,
      `ALTER TABLE boss_resource_inventory ADD CONSTRAINT boss_resource_inventory_owner_resource_uniq UNIQUE (brand_id, environment, resource_type, external_resource_id)`,
      `ALTER TABLE boss_resource_inventory ADD CONSTRAINT boss_resource_inventory_owner_identity_uniq UNIQUE (id, brand_id, environment)`,
      `ALTER TABLE boss_resource_inventory ADD CONSTRAINT boss_resource_inventory_environment_chk CHECK (environment IN ('staging','production'))`,
      `ALTER TABLE boss_resource_inventory ADD CONSTRAINT boss_resource_inventory_status_chk CHECK (status IN ('AVAILABLE','RESERVED','ASSIGNED','QUARANTINED','RETIRED'))`,
      `ALTER TABLE boss_resource_holds ADD CONSTRAINT boss_resource_holds_idempotency_uniq UNIQUE (brand_id, environment, idempotency_key)`,
      `ALTER TABLE boss_resource_holds ADD CONSTRAINT boss_resource_holds_environment_chk CHECK (environment IN ('staging','production'))`,
      `ALTER TABLE boss_resource_holds ADD CONSTRAINT boss_resource_holds_status_chk CHECK (status IN ('HELD','CONSUMED','RELEASED','EXPIRED'))`,
      `ALTER TABLE boss_resource_holds ADD CONSTRAINT boss_resource_holds_owner_fk FOREIGN KEY (resource_id, brand_id, environment) REFERENCES boss_resource_inventory(id, brand_id, environment) ON DELETE CASCADE`,
      `ALTER TABLE boss_callback_events ADD CONSTRAINT boss_callback_events_dedup_uniq UNIQUE (brand_id, environment, provider, external_event_id)`,
      `ALTER TABLE boss_callback_events ADD CONSTRAINT boss_callback_events_environment_chk CHECK (environment IN ('staging','production'))`,
      `ALTER TABLE boss_callback_events ADD CONSTRAINT boss_callback_events_attempt_count_chk CHECK (attempt_count >= 0)`,
      `ALTER TABLE boss_callback_events ADD CONSTRAINT boss_callback_events_duplicate_count_chk CHECK (duplicate_count >= 0)`,
      `ALTER TABLE boss_callback_events ADD CONSTRAINT boss_callback_events_profile_revision_chk CHECK (profile_revision IS NULL OR profile_revision > 0)`,
      `ALTER TABLE boss_callback_events ADD CONSTRAINT boss_callback_events_status_chk CHECK (status IN ('received','processing','processed','failed','ignored'))`,
      `ALTER TABLE boss_reconciliation_runs ADD CONSTRAINT boss_reconciliation_runs_environment_chk CHECK (environment IN ('staging','production'))`,
      `ALTER TABLE boss_reconciliation_runs ADD CONSTRAINT boss_reconciliation_runs_status_chk CHECK (status IN ('pending','running','completed','failed','partial'))`,
      `ALTER TABLE boss_reconciliation_runs ADD CONSTRAINT boss_reconciliation_runs_counts_chk CHECK (scanned_count >= 0 AND drift_count >= 0)`,
      `ALTER TABLE boss_reconciliation_observations ADD CONSTRAINT boss_reconciliation_observations_key_uniq UNIQUE (brand_id, environment, observation_key)`,
      `ALTER TABLE boss_reconciliation_observations ADD CONSTRAINT boss_reconciliation_observations_environment_chk CHECK (environment IN ('staging','production'))`,
      `ALTER TABLE boss_reconciliation_observations ADD CONSTRAINT boss_reconciliation_observations_type_chk CHECK (observation_type IN ('reconciliation','legacy_drift'))`,
      `ALTER TABLE boss_reconciliation_observations ADD CONSTRAINT boss_reconciliation_observations_severity_chk CHECK (severity IN ('info','warning','error','critical'))`,
      `ALTER TABLE boss_reconciliation_observations ADD CONSTRAINT boss_reconciliation_observations_status_chk CHECK (status IN ('open','acknowledged','resolved','ignored'))`,
    ];
    for (const constraint of bossConstraints) {
      // Schema coverage may already have emitted a same-named UNIQUE INDEX.
      // PostgreSQL reports that relation collision as duplicate_table (42P07),
      // while an existing table constraint is duplicate_object (42710).
      await exec(
        `DO $$ BEGIN ${constraint}; EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;`,
      );
    }
    // Predicate changed from the pre-contract lowercase status model.
    await exec(`DROP INDEX IF EXISTS boss_resource_holds_one_active_idx`);
    const bossIndexes = [
      `CREATE INDEX IF NOT EXISTS user_service_template_assignments_profile_idx ON user_service_template_assignments(service_profile_id)`,
      `CREATE INDEX IF NOT EXISTS user_service_template_assignment_history_user_idx ON user_service_template_assignment_history(user_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS boss_catalog_offerings_status_idx ON boss_catalog_offerings(brand_id, environment, lifecycle_status)`,
      `CREATE INDEX IF NOT EXISTS boss_catalog_offerings_freshness_idx ON boss_catalog_offerings(fresh_until)`,
      `CREATE INDEX IF NOT EXISTS boss_service_orders_user_idx ON boss_service_orders(user_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS boss_service_orders_status_idx ON boss_service_orders(brand_id, environment, status, updated_at)`,
      `CREATE INDEX IF NOT EXISTS boss_service_order_status_history_order_idx ON boss_service_order_status_history(order_id, occurred_at)`,
      `CREATE INDEX IF NOT EXISTS boss_resource_inventory_availability_idx ON boss_resource_inventory(brand_id, environment, resource_type, status)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS boss_resource_holds_one_active_idx ON boss_resource_holds(resource_id) WHERE status = 'HELD'`,
      `CREATE INDEX IF NOT EXISTS boss_resource_holds_expiry_idx ON boss_resource_holds(status, held_until)`,
      `CREATE INDEX IF NOT EXISTS boss_callback_events_processing_idx ON boss_callback_events(status, next_attempt_at)`,
      `CREATE INDEX IF NOT EXISTS boss_reconciliation_runs_status_idx ON boss_reconciliation_runs(brand_id, environment, status, created_at)`,
      `CREATE INDEX IF NOT EXISTS boss_reconciliation_observations_open_idx ON boss_reconciliation_observations(brand_id, environment, status, severity, last_observed_at)`,
    ];
    for (const bossIndex of bossIndexes) await exec(bossIndex);
    // Task #808: OAuth/MCP credentials are durable and only hashed values are stored.
    await exec(`CREATE TABLE IF NOT EXISTS mcp_oauth_clients (id varchar PRIMARY KEY, owner_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT, acp_api_key_id varchar NOT NULL REFERENCES acp_api_keys(id) ON DELETE RESTRICT, name text NOT NULL, redirect_uris jsonb NOT NULL DEFAULT '[]', scopes jsonb NOT NULL DEFAULT '[]', organization_id varchar REFERENCES organizations(id) ON DELETE SET NULL, brand_id varchar REFERENCES brands(id) ON DELETE SET NULL, secret_hash text, is_active boolean NOT NULL DEFAULT true, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now())`);
    await exec(`CREATE TABLE IF NOT EXISTS mcp_oauth_authorization_codes (id varchar PRIMARY KEY, code_hash text NOT NULL UNIQUE, client_id varchar NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE, user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE, resource text NOT NULL, redirect_uri text NOT NULL, scope text NOT NULL, code_challenge text NOT NULL, expires_at timestamp NOT NULL, consumed_at timestamp, created_at timestamp NOT NULL DEFAULT now())`);
    await exec(`CREATE TABLE IF NOT EXISTS mcp_oauth_access_tokens (id varchar PRIMARY KEY, token_hash text NOT NULL UNIQUE, client_id varchar NOT NULL REFERENCES mcp_oauth_clients(id) ON DELETE CASCADE, user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE, resource text NOT NULL, scope text NOT NULL, expires_at timestamp NOT NULL, revoked_at timestamp, created_at timestamp NOT NULL DEFAULT now(), last_used_at timestamp)`);
    await exec(`CREATE TABLE IF NOT EXISTS mcp_tool_audits (id varchar PRIMARY KEY DEFAULT gen_random_uuid(), client_id varchar REFERENCES mcp_oauth_clients(id) ON DELETE SET NULL, user_id varchar REFERENCES users(id) ON DELETE SET NULL, organization_id varchar REFERENCES organizations(id) ON DELETE SET NULL, brand_id varchar REFERENCES brands(id) ON DELETE SET NULL, tool text NOT NULL, outcome text NOT NULL, status_code integer NOT NULL, latency_ms integer NOT NULL, target_digest text, created_at timestamp NOT NULL DEFAULT now())`);
    await exec(`ALTER TABLE mcp_tool_audits ADD COLUMN IF NOT EXISTS target_digest text`);
    await exec(`CREATE INDEX IF NOT EXISTS mcp_oauth_codes_hash_idx ON mcp_oauth_authorization_codes(code_hash)`);
    await exec(`CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_hash_idx ON mcp_oauth_access_tokens(token_hash)`);
    await exec(`CREATE INDEX IF NOT EXISTS mcp_oauth_clients_owner_idx ON mcp_oauth_clients(owner_user_id, created_at DESC)`);
    await exec(`CREATE INDEX IF NOT EXISTS mcp_oauth_codes_client_idx ON mcp_oauth_authorization_codes(client_id, expires_at DESC)`);
    await exec(`CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_client_idx ON mcp_oauth_access_tokens(client_id, expires_at DESC)`);
    await exec(`CREATE INDEX IF NOT EXISTS mcp_tool_audits_client_idx ON mcp_tool_audits(client_id, created_at DESC)`);
    await exec(`CREATE INDEX IF NOT EXISTS mcp_tool_audits_target_idx ON mcp_tool_audits(client_id, tool, target_digest, created_at DESC)`);
    await exec(`CREATE INDEX IF NOT EXISTS mcp_tool_audits_created_idx ON mcp_tool_audits(created_at DESC)`);
    // Task #833: production does not execute standalone migrations, so keep
    // staff activation/payment provenance self-healing here.
    await exec(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_mode text NOT NULL DEFAULT 'live'`);
    await exec(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS settlement_status text NOT NULL DEFAULT 'settled'`);
    await exec(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS simulation_reference text`);
    await exec(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'self_service'`);
    await exec(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS actor_id varchar REFERENCES users(id) ON DELETE SET NULL`);
    await exec(`ALTER TABLE payments ADD COLUMN IF NOT EXISTS actor_role text`);
    await exec(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_mode text NOT NULL DEFAULT 'live'`);
    await exec(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS settlement_status text NOT NULL DEFAULT 'settled'`);
    await exec(`DO $$ BEGIN ALTER TABLE payments ADD CONSTRAINT payments_payment_mode_chk CHECK (payment_mode IN ('live','test')); EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    await exec(`DO $$ BEGIN ALTER TABLE payments ADD CONSTRAINT payments_settlement_status_chk CHECK (settlement_status IN ('pending','settled','failed','simulated')); EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    await exec(`DO $$ BEGIN ALTER TABLE orders ADD CONSTRAINT orders_payment_mode_chk CHECK (payment_mode IN ('live','test')); EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    await exec(`DO $$ BEGIN ALTER TABLE orders ADD CONSTRAINT orders_settlement_status_chk CHECK (settlement_status IN ('pending','settled','failed','simulated')); EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS payments_simulation_reference_uniq ON payments(simulation_reference) WHERE simulation_reference IS NOT NULL`);
    await exec(`CREATE TABLE IF NOT EXISTS activation_idempotency (
      idempotency_key text PRIMARY KEY,
      actor_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      target_user_id varchar NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      source text NOT NULL CHECK (source IN ('admin_crm','agent_crm')),
      request_hash varchar(64) NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
      response jsonb, order_id integer REFERENCES orders(id) ON DELETE SET NULL,
      payment_id integer REFERENCES payments(id) ON DELETE SET NULL,
      subscription_id integer REFERENCES user_subscriptions(id) ON DELETE SET NULL,
      oxio_environment text, request_plan_id varchar, request_operation text,
      request_country_code text, request_area_code text,
      carrier_stage text, carrier_reference varchar(64),
      port_attempt_number integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz, failed_at timestamptz
    )`);
    await exec(`ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS carrier_stage text`);
    await exec(`ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS carrier_reference varchar(64)`);
    await exec(`ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS oxio_environment text`);
    await exec(`ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS request_plan_id varchar`);
    await exec(`ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS request_operation text`);
    await exec(`ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS request_country_code text`);
    await exec(`ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS request_area_code text`);
    await exec(`ALTER TABLE activation_idempotency ADD COLUMN IF NOT EXISTS port_attempt_number integer NOT NULL DEFAULT 0`);
    await exec(`CREATE INDEX IF NOT EXISTS activation_idempotency_pending_target_env_idx
      ON activation_idempotency(target_user_id, oxio_environment, updated_at)
      WHERE status = 'pending'`);
    await exec(`CREATE TABLE IF NOT EXISTS oxio_line_submission_fences (
      target_user_id varchar NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      oxio_environment text NOT NULL,
      fence_id uuid NOT NULL DEFAULT gen_random_uuid(),
      country_code text NOT NULL,
      preferred_area_code text,
      baseline_line_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
      baseline_known boolean NOT NULL DEFAULT false,
      force_requested boolean NOT NULL DEFAULT false,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (target_user_id, oxio_environment)
    )`);
    await exec(`ALTER TABLE oxio_line_submission_fences ADD COLUMN IF NOT EXISTS fence_id uuid NOT NULL DEFAULT gen_random_uuid()`);
    await exec(`ALTER TABLE oxio_line_submission_fences ADD COLUMN IF NOT EXISTS baseline_line_ids jsonb NOT NULL DEFAULT '[]'::jsonb`);
    await exec(`ALTER TABLE oxio_line_submission_fences ADD COLUMN IF NOT EXISTS baseline_known boolean NOT NULL DEFAULT false`);
    await exec(`ALTER TABLE oxio_line_submission_fences ADD COLUMN IF NOT EXISTS force_requested boolean NOT NULL DEFAULT false`);
    await exec(`CREATE TABLE IF NOT EXISTS oxio_port_submission_fences (
      line_id text NOT NULL,
      oxio_environment text NOT NULL,
      fence_id uuid NOT NULL DEFAULT gen_random_uuid(),
      phone_reference varchar(64) NOT NULL,
      attempt_reference varchar(64),
      baseline_requests jsonb NOT NULL DEFAULT '[]'::jsonb,
      baseline_known boolean NOT NULL DEFAULT false,
      submission_owner text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (line_id, oxio_environment)
    )`);
    await exec(`ALTER TABLE oxio_port_submission_fences ADD COLUMN IF NOT EXISTS attempt_reference varchar(64)`);
    await exec(`ALTER TABLE oxio_port_submission_fences ADD COLUMN IF NOT EXISTS baseline_requests jsonb NOT NULL DEFAULT '[]'::jsonb`);
    await exec(`ALTER TABLE oxio_port_submission_fences ADD COLUMN IF NOT EXISTS baseline_known boolean NOT NULL DEFAULT false`);
    // Task #811: production currently self-heals schema at boot. Keep this in
    // lockstep with migrations/0020 so report reads work before db:push.
    await exec(`ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS last_sim_type text`);
    await exec(`ALTER TABLE oxio_lines ADD COLUMN IF NOT EXISTS activation_observed_at timestamptz`);
    await exec(`ALTER TABLE port_requests ADD COLUMN IF NOT EXISTS target_subscription_id integer REFERENCES user_subscriptions(id) ON DELETE SET NULL`);
    await exec(`ALTER TABLE port_requests ADD COLUMN IF NOT EXISTS target_brand_id varchar REFERENCES brands(id) ON DELETE SET NULL`);
    await exec(`
      CREATE TABLE IF NOT EXISTS reporting_facts (
        id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id varchar NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
        brand_id varchar NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
        event_type text NOT NULL, occurred_at timestamptz NOT NULL,
        source_system text NOT NULL, source_event_id text NOT NULL,
        source_entity_digest text, provenance text NOT NULL DEFAULT 'live',
        action text, category text, reason_code text, outcome text, feature text,
        sim_type text, device_type text, purchase_type text, activation_type text,
        disconnection_type text, feedback_type text, plan_code text,
        plan_name_snapshot text, charge_type text, amount_minor numeric(20,0),
        currency varchar(3), metric_value numeric(12,4),
        recorded_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT reporting_facts_provenance_chk CHECK (provenance IN ('live','backfill','demo')),
        CONSTRAINT reporting_facts_currency_chk CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
        CONSTRAINT reporting_facts_money_chk CHECK (
          (amount_minor IS NULL AND currency IS NULL) OR
          (amount_minor IS NOT NULL AND currency IS NOT NULL)
        )
      )
    `);
    await exec(`CREATE UNIQUE INDEX IF NOT EXISTS reporting_facts_source_event_uniq ON reporting_facts(organization_id, brand_id, source_system, source_event_id, event_type)`);
    await exec(`CREATE INDEX IF NOT EXISTS reporting_facts_report_window_idx ON reporting_facts(organization_id, brand_id, event_type, occurred_at)`);
    await exec(`
      CREATE OR REPLACE FUNCTION reject_reporting_fact_mutation() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' AND (OLD.provenance = 'demo' OR OLD.event_type = 'coverage_started') THEN RETURN OLD; END IF;
        IF TG_OP = 'DELETE'
          AND current_setting('app.brandiq_demo_cleanup', true) = 'on'
          AND OLD.source_system IN (
            'orders','payments','user_subscriptions','subscription_events','device_history',
            'csat_responses','nps_responses','port_requests','oxio_lines'
          ) THEN
          RETURN OLD;
        END IF;
        RAISE EXCEPTION 'reporting_facts is append-only; write a compensating fact';
      END $$
    `);
    await exec(`DROP TRIGGER IF EXISTS reporting_facts_append_only ON reporting_facts`);
    await exec(`CREATE TRIGGER reporting_facts_append_only BEFORE UPDATE OR DELETE ON reporting_facts FOR EACH ROW EXECUTE FUNCTION reject_reporting_fact_mutation()`);
    await exec(BRANDIQ_CANONICAL_CAPTURE_DDL);
    await exec(`
      INSERT INTO reporting_facts (
        organization_id, brand_id, event_type, occurred_at, source_system,
        source_event_id, provenance, category
      )
      SELECT
        b.organization_id, b.id, 'coverage_started', CURRENT_TIMESTAMP,
        'brandiq-reporting-v1', report.coverage_key, 'live', report.coverage_key
      FROM brands b
      CROSS JOIN (VALUES
        ('feature_change:subscriber-preference-v1'), ('device_line_pair'), ('sim_swap'), ('imei_change:verified-hardware-v2'),
        ('purchase'), ('renewal'), ('disconnection:service-cancellation-v3'), ('customer_feedback'),
        ('activation:pending-attribution-v2'), ('revenue')
      ) AS report(coverage_key)
      WHERE b.organization_id IS NOT NULL
      ON CONFLICT DO NOTHING
    `);
    // Additive producer schema, independent of any migration consumer.
    await exec(UNIVERSAL_OBSERVABILITY_DDL);
    await exec(OBSERVABILITY_IDENTITY_DDL);
    await exec(OBSERVABILITY_CONNECTIONS_DDL);
    await exec(OBSERVABILITY_COLLECTION_JOBS_DDL);
    await exec(OBSERVABILITY_HISTORY_GUARDS_DDL);
    await exec(COMMUNICATIONS_POLICY_DDL);
    // Install after schema coverage/legacy table creation, never before contracts
    // exist on a fresh database, while the migration client is still held.
    for (const statement of BRAND_NOTIFICATION_DDL) await exec(statement);
  } finally {
    if (ownClient) client.release();
  }
  return { failedStatements };
}

// Task #568: Close production schema drift. These tables/columns exist in
// shared/schema.ts but never got hand-written migration blocks above, so
// production databases (which only run runStartupMigrations, never
// `drizzle push`) were missing them. The DDL is rendered straight from the
// Drizzle schema (CREATE TABLE IF NOT EXISTS + ALTER TABLE ... ADD COLUMN
// IF NOT EXISTS per column) in FK-dependency order, so it is idempotent
// and self-heals both missing tables and missing columns.
const SCHEMA_COVERAGE_TABLES = [
      "wallets",
      "cfo_estimates",
      "token_configs",
      "imei_blacklist",
      "imei_audit_log",
      "subscriber_network_events",
      "subscriber_data_sessions",
      "subscriber_signaling_events",
      "campaigns",
      "campaign_deliveries",
      "campaign_audiences",
      "campaign_audit_log",
      "ota_pushes",
      "ota_lifecycle_flows",
      "cell_broadcasts",
      "promotions",
      "promo_codes",
      "esim_auth_users",
      "esim_auth_keys",
      "esim_auth_transactions",
      "esim_auth_config",
      "esim_auth_nonces",
      "esim_inventory",
      "invoice_reminders",
      "investigation_attachments",
      "investigation_attachment_blobs",
      "cdrs",
      "revenue_assurance_findings",
      "revenue_assurance_finding_comments",
      "csat_responses",
      "nps_responses",
      "cms_articles",
      "conversations",
      "messages",
      // Commons — shared human & AI workspace (Task #611)
      "commons_conversations",
      "commons_conversation_members",
      "commons_messages",
      // Autonomous agent proposals (Task #623)
      "commons_agent_proposals",
       // Controlled ACP activation.
       "acp_activation_policies",
       "acp_activation_approval_challenges",
       "acp_activation_requests",
       "acp_activation_audits",
       // Controlled ACP invitations (independent policy and redacted claims).
       "acp_invitation_policies",
       "acp_invitation_requests",
       // Tester-only, subscription-scoped guided service verification.
       "service_verification_runs",
       "service_verification_case_results",
      // BOSS integration persistence foundation (Task #792). Existing
      // user/profile/line records remain canonical; these tables retain
      // assignments, orchestration, inventory snapshots and integration drift.
      // Kept in FK dependency order so schema coverage emits safe, idempotent
      // CREATE/ALTER DDL on every migration-hash change.
      "user_service_template_assignments",
      "user_service_template_assignment_history",
      "boss_brand_configs",
      "boss_catalog_offerings",
      "boss_catalog_offering_characteristics",
      "boss_service_orders",
      "boss_service_order_items",
      "boss_service_order_status_history",
      "boss_service_order_external_refs",
      "boss_resource_inventory",
      "boss_resource_holds",
      "boss_callback_events",
      "boss_reconciliation_runs",
      "boss_reconciliation_observations",
       "catalog_fulfillment_integrity_checkpoints",
       "observability_observations",
       "observability_segments",
       "observability_reports",
       "observability_evidence_snapshots",
       "observability_identity_source_authorizers",
       "observability_identity_crosswalks",
       "observability_collector_connections",
       "observability_collector_checkpoints",
       "observability_collector_nonces",
       "observability_collector_events",
       "observability_collection_jobs",
       // Brand captive portal policy + append-only revisions (Task #854).
       "captive_portal_settings",
       "captive_portal_settings_audit",
    ];

const CANONICAL_CATALOG_DDL = readFileSync(
  new URL("../migrations/0022_canonical_catalog.sql", import.meta.url),
  "utf8",
);
const SERVICE_FULFILLMENT_DDL = readFileSync(
  new URL("../migrations/0023_service_fulfillment_orchestration.sql", import.meta.url),
  "utf8",
);
const SUBSCRIPTION_PLAN_CHANGE_DDL = readFileSync(
  new URL("../migrations/0024_subscription_plan_change_intents.sql", import.meta.url),
  "utf8",
);

const CATALOG_FULFILLMENT_INTEGRITY_DDL = readFileSync(
  new URL("../migrations/0025_catalog_fulfillment_integrity.sql", import.meta.url),
  "utf8",
);

const COHORT_MIGRATION_DDL = readFileSync(
  new URL("../migrations/0025_cohort_migration_workspace.sql", import.meta.url), "utf8",
);
const MIGRATION_SIMULATION_DDL = readFileSync(
  new URL("../migrations/0030_migration_simulation.sql", import.meta.url), "utf8",
);
const UNIVERSAL_OBSERVABILITY_DDL = readFileSync(new URL("../migrations/0025_universal_observability.sql", import.meta.url), "utf8");
const OBSERVABILITY_IDENTITY_DDL = readFileSync(new URL("../migrations/0026_observability_identity.sql", import.meta.url), "utf8");
const OBSERVABILITY_CONNECTIONS_DDL = readFileSync(new URL("../migrations/0027_observability_connections.sql", import.meta.url), "utf8");
const OBSERVABILITY_COLLECTION_JOBS_DDL = readFileSync(new URL("../migrations/0028_observability_collection_jobs.sql", import.meta.url), "utf8");
const OBSERVABILITY_HISTORY_GUARDS_DDL = readFileSync(new URL("../migrations/0029_observability_history_guards.sql", import.meta.url), "utf8");
const COMMUNICATIONS_POLICY_DDL = readFileSync(new URL("../migrations/0033_communications_policy.sql", import.meta.url), "utf8");
const STARTUP_MIGRATION_META_DDL = `
  CREATE TABLE IF NOT EXISTS startup_migration_meta (
    id INTEGER PRIMARY KEY,
    statement_hash TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`;
const STARTUP_MIGRATION_REVISION =
  "walkthrough-recorder-v1-2026-11-12-clerk-auth-identities-v1-brand-notifications-v1-native-topup-reservation-v2-communications-policy-v1-migration-simulation-v4-universal-observability-v6-captive-cohort-migration-v4";

async function computeStartupMigrationHash(): Promise<string | null> {
  try {
    const { generateSchemaCoverageStatements } = await import("./release-gate");
    const coverage = generateSchemaCoverageStatements(SCHEMA_COVERAGE_TABLES);
    return createHash("sha256")
      .update(STARTUP_MIGRATION_REVISION)
      .update("\u0000")
      .update(runStartupMigrations.toString())
      .update("\u0000")
      .update(BRANDIQ_CANONICAL_CAPTURE_DDL)
      .update("\u0000")
      .update(CLERK_AUTH_DDL.join("\u0000"))
      .update("\u0000")
      .update(CANONICAL_CATALOG_DDL)
      .update("\u0000")
      .update(SERVICE_FULFILLMENT_DDL)
      .update(SUBSCRIPTION_PLAN_CHANGE_DDL)
      .update(CATALOG_FULFILLMENT_INTEGRITY_DDL)
      .update(UNIVERSAL_OBSERVABILITY_DDL)
      .update("\u0000")
      .update(OBSERVABILITY_IDENTITY_DDL)
      .update("\u0000")
      .update(OBSERVABILITY_CONNECTIONS_DDL)
      .update("\u0000")
      .update(OBSERVABILITY_COLLECTION_JOBS_DDL)
      .update("\u0000")
      .update(OBSERVABILITY_HISTORY_GUARDS_DDL)
      .update(COMMUNICATIONS_POLICY_DDL)
      .update("\u0000")
      .update(COHORT_MIGRATION_DDL)
      .update("\u0000")
       .update(MIGRATION_SIMULATION_DDL)
       .update("\u0000")
      .update(MIGRATION_CONTROLLED_KNOWLEDGE_DDL)
      .update("\u0000")
      .update(MIGRATION_GOVERNANCE_DDL)
      .update("\u0000")
      .update(coverage.join("\n"))
      .digest("hex");
  } catch (err: any) {
    console.error(
      "[startup-migrations] could not compute migration hash — will run full pass:",
      err?.message || err,
    );
    return null;
  }
}

export async function runStartupMigrationsIfNeeded(): Promise<{
  skipped: boolean;
  durationMs: number;
}> {
  const t0 = Date.now();
  if (shouldSkipAutomaticJobs()) {
    if (isRecoveryMode()) {
      log("startup migrations skipped (APP_RECOVERY_MODE=1)");
    } else {
      log("startup migrations skipped (APP_SKIP_AUTOMATIC_JOBS=1)");
    }
    return { skipped: true, durationMs: Date.now() - t0 };
  }
  const force = process.env.FORCE_STARTUP_MIGRATIONS === "1";
  const hash = await computeStartupMigrationHash();

  if (hash && !force) {
    let client: any = null;
    try {
      client = await sessionPool.connect();
      await client.query(STARTUP_MIGRATION_META_DDL);
      const r = await client.query(
        `SELECT statement_hash FROM startup_migration_meta WHERE id = 1`,
      );
      if (r?.rows?.[0]?.statement_hash === hash) {
        const durationMs = Date.now() - t0;
        log(`startup migrations skipped (schema already current) in ${durationMs}ms`);
        return { skipped: true, durationMs };
      }
    } catch (err: any) {
      console.error(
        "[startup-migrations] meta check failed — running full pass:",
        err?.message || err,
      );
    } finally {
      client?.release();
    }
  }

  const { failedStatements } = await runStartupMigrations();

  if (failedStatements > 0) {
    // Don't bake a transient failure into the "schema is current" marker —
    // the next boot must retry the full self-healing pass.
    console.error(
      `[startup-migrations] ${failedStatements} statement(s) failed — not recording migration hash; next boot will run the full pass again`,
    );
  } else if (hash) {
    let client: any = null;
    try {
      client = await sessionPool.connect();
      await client.query(STARTUP_MIGRATION_META_DDL);
      await client.query(
        `INSERT INTO startup_migration_meta (id, statement_hash, applied_at)
         VALUES (1, $1, NOW())
         ON CONFLICT (id) DO UPDATE SET statement_hash = EXCLUDED.statement_hash, applied_at = NOW()`,
        [hash],
      );
    } catch (err: any) {
      // Non-fatal: the next boot simply runs the full (idempotent) pass again.
      console.error(
        "[startup-migrations] failed to record migration hash:",
        err?.message || err,
      );
    } finally {
      client?.release();
    }
  }

  const durationMs = Date.now() - t0;
  log(`startup migrations full pass completed in ${durationMs}ms${force ? " (forced)" : ""}`);
  return { skipped: false, durationMs };
}

(async () => {
  const bootStart = Date.now();

  // Task #591: bind the port IMMEDIATELY so deployment health checks on "/"
  // succeed while migrations and route registration are still running. The
  // readiness gate registered at the top of the middleware chain answers all
  // requests until `appReady` flips below.
  // ALWAYS serve the app on the port specified in the environment variable
  // PORT (default 5000) — other ports are firewalled. This single port serves
  // both the API and the client.
  const port = parseInt(process.env.PORT || '5000', 10);
  const server = createServer(app);

  const recoveryMode = isRecoveryMode();
  const automaticJobsPaused = shouldSkipAutomaticJobs();
  server.listen({
    port,
    host: "0.0.0.0",
    reusePort: true,
  }, () => {
    log(`listening on port ${port} after ${Date.now() - bootStart}ms (app still starting)`);
  });

  const retryDelay = () => new Promise(resolve => setTimeout(resolve, 30_000));
  // Only retry before route/worker registration. Retrying partially registered
  // routes could duplicate handlers or dispatch the same background work twice.
  let migrations: Awaited<ReturnType<typeof runStartupMigrationsIfNeeded>>;

  for (;;) {
    try {
      if (!await probeDatabase()) {
        console.error("[db] startup waiting for database connection; retry in 30 seconds");
        await retryDelay();
        continue;
      }
      migrations = await runStartupMigrationsIfNeeded();
      break;
    } catch (error) {
      if (!isDatabaseConnectionError(error)) throw error;
      databaseAvailability.markUnavailable();
      console.error("[db] startup database connection interrupted; retry in 30 seconds");
      await retryDelay();
    }
  }

  registerAuthRoutes(app);
  // No development login in Dot.

  // These modules have startup side effects. Recovery serves only local
  // authentication and static navigation, so it must not import or activate
  // operational transports, routes, workers, or integration calls.
  if (!recoveryMode) {
    const [
      { setupHTTPStreamTransport },
      { setupMcpIntelligenceServer },
      { setupMcpBrandExclusionsServer },
      { setupInternalTestMcpGateway },
      { setupOxioMcpOAuth },
      { setupCustomGptEsimAction },
    ] = await Promise.all([
      import("./http-stream"),
      import("./mcp-intelligence-server"),
      import("./mcp-brand-exclusions"),
      import("./mcp-internal-test-gateway"),
      import("./mcp-oxio-oauth"),
      import("./custom-gpt-esim-action"),
    ]);
    setupHTTPStreamTransport(app);
    setupMcpIntelligenceServer(app);
    setupMcpBrandExclusionsServer(app);
    setupInternalTestMcpGateway(app);
    setupOxioMcpOAuth(app);
    setupCustomGptEsimAction(app);

    const { autoReloadLiveTestRouter, autoReloadLiveSelfRouter } = await import("./auto-reload-live-test-routes");
    app.use("/api/v1/admin/auto-reload-live-test", (_req,res) => res.status(410).json({
      message:"Use brand-scoped automatic top-up settings. The singleton live-test API has been retired.",
    }));
    const { autoReloadBrandRouter } = await import("./auto-reload-brand-routes");
    app.use("/api/v1/admin/auto-reload-brands", autoReloadBrandRouter);
    app.use("/api/v1/me/auto-reload/live-status", autoReloadLiveSelfRouter);
    const { registerRoutes } = await import("./routes");
    // registerRoutes admits the full API surface even when automatic jobs are
    // paused. Its optional recoveryMode switch only suppresses its own
    // observability worker, so use the shared startup pause predicate here.
    await registerRoutes(app, server, { recoveryMode: automaticJobsPaused });
    // This service enforces its own narrow deployment authorization, including
    // RUN_WHILE_JOBS_PAUSED. It never resumes any worker below.
    if (!automaticJobsPaused) void import("./auto-reload-brands").then(({ startBrandReloadService }) => startBrandReloadService())
      .catch(() => console.warn("[live-auto-reload] scoped startup unavailable"));
    if (!automaticJobsPaused) {
      void import("./observability")
        .then(({ ensureObservabilityRegistryDescriptors }) => ensureObservabilityRegistryDescriptors())
        .catch(() => console.error("[observability] registry descriptor synchronization failed"));
      startBossReconciliationScheduler();
      startServiceFulfillmentWorker();
      startAutoReloadWorker();
      ensureMigrationInitialProjects().catch(() =>
        console.error("[migration] initial project setup failed"));
      startMigrationWorker();
      startMigrationSimulationWorker();
      import("./staff-activation")
        .then(({ startStaffActivationReconciliation }) => startStaffActivationReconciliation())
        .catch((err) => console.error("[staff-activation] failed to start reconciliation:", err));
    }
  }

  // Task #696: any unmatched /api/* path must return JSON 404, never fall
  // through to the static/SPA catch-all (which returns index.html and makes
  // clients fail with "Unexpected token '<' ... is not valid JSON").
  app.use("/api", (req: Request, res: Response) => {
    res.status(404).json({
      message: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    });
  });

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (isDatabaseConnectionError(err)) {
      databaseAvailability.markUnavailable();
      if (res.headersSent) return _next(err);
      return databaseAvailability.respond(_req, res);
    }
    const status = err.status || err.statusCode || 500;
    const message = err.message || "Internal Server Error";

    res.status(status).json({ message });
    // Log (don't rethrow) — rethrowing here escalates to an uncaught
    // exception and kills the process for every route error.
    if (status >= 500) {
      console.error("[express] request error:", err?.stack || err);
    }
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (app.get("env") === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  while (!await probeDatabase()) await retryDelay();
  // Everything is wired — open the gate. From here on, all requests flow
  // through the normal middleware/route chain.
  databaseAvailability.ready = true;
  // Expiry only: never requeue, render a page or call AI on a timer.
  if (!recoveryMode) setInterval(() => { void expireWalkthroughClaims().catch(() => log("Walkthrough lease maintenance unavailable")); }, 60_000).unref();
  // A single bounded probe per interval, never one per visitor. Recovery opens
  // the existing route stack; it does not replay migrations, requests or workers.
  let probeRunning = false;
  setInterval(async () => {
    if (probeRunning) return;
    probeRunning = true;
    try { await probeDatabase(); }
    catch {
      databaseAvailability.markUnavailable();
      console.error("[db] database readiness probe failed");
    } finally { probeRunning = false; }
  }, 30_000).unref();
  log(
    `serving on port ${port} — ready in ${Date.now() - bootStart}ms ` +
      `(migrations ${migrations.skipped ? "skipped" : "ran"} in ${migrations.durationMs}ms)`,
  );

  // Dot keeps the older startup seeds off; this adds only the global templates.
  if (!recoveryMode) {
    sessionPool.connect()
      .then(async (client) => {
        try {
          const added = await seedGlobalPlanTemplates(client);
          if (added) log(`Added ${added} global plan templates`);
        } finally { client.release(); }
      })
      .catch((err) => console.error("[templates] global templates not added:", err?.message));
  }

  if (automaticJobsPaused) {
    if (recoveryMode) {
      log("APP_RECOVERY_MODE=1: startup seeds, backfills, workers, and schedulers are disabled");
    } else {
      log("APP_SKIP_AUTOMATIC_JOBS=1: startup seeds, backfills, workers, schedulers, and background repair are disabled");
    }
  } else {
    seedPlansAndTemplates()
    .then(() => seedServiceProfiles())
    .then(() => seedNetworkSliceCatalog())
    .then(() => seedAiAgents())
    .then(() => fixConnectionTypes())
    .then(() => seedDeveloperOnboardingMedia())
    .then(() => seedOxioInfographicMedia())
    .then(() => seedSecurityDocsMedia())
    .then(() => seedRoamWebDesignSkill())
    .then(() => seedWalkthroughScenarios())
    .then(() => installWalkthroughDefaults())
    .catch(err => console.error("[Seed] Error:", err));

  // Bounded and intentionally detached: historic facts are recovered from
  // trustworthy persisted timestamps, but report recovery never delays
  // readiness or normal startup.
  import("./reporting-capture")
    .then(({ backfillReportingFacts }) => backfillReportingFacts())
    .catch((err) => console.error("[reporting] startup backfill failed:", err));

  // Start background jobs
  scheduleLogCleanup();
  scheduleCoverageSync();
  scheduleMediaCleanup();
  scheduleCodexRegenerate();
  scheduleLeakageDetector();
  scheduleBrandMcpPull();
  // Task #693: keep oxio_lines.status in sync with the Dot API so lines
  // don't stay stuck showing INITIATING after upstream activation completes.
  import("./oxio-line-status-sync")
    .then(({ scheduleOxioLineStatusSync }) => scheduleOxioLineStatusSync())
    .catch((err) => console.error("[oxio-line-sync] failed to start:", err));
  import("./oxio-usage-sync")
    .then(({ scheduleOxioUsageRefresh }) => scheduleOxioUsageRefresh())
    .catch((err) => console.error("[oxio-usage-sync] failed to start:", err));
  // Production-only, idempotent repair for legacy identities whose
  // environment provenance is missing/stale. The runner performs upstream
  // GETs only (no end-user or line creation) and persists a durable summary.
  import("./oxio-provisioning")
    .then(({ maybeStartProductionIdentityRepair }) => maybeStartProductionIdentityRepair())
    .catch((err) => console.error("[Dot repair] failed to evaluate startup repair:", err));
  // Autonomous agent channels in Commons (Task #623): seed each addressable
  // agent's home channel, then arm the staggered suggestion runs.
  import("./commons-agent-autonomy")
    .then(async ({ seedAgentHomeChannels, scheduleCommonsAgentSuggestions }) => {
      await seedAgentHomeChannels();
      scheduleCommonsAgentSuggestions();
    })
    .catch((err) => console.error("[commons-autonomy] failed to start:", err));
  import("./routes-market-research")
    .then(({ scheduleMarketResearchCuration }) => scheduleMarketResearchCuration())
    .catch((err) => console.error("[market-research] failed to schedule:", err));
  startOxioAlertNotificationService();
  ensureDefaultAlertConfigs().catch((err) =>
    console.error("[risk-alerts] failed to seed default configs", err),
  );
  startRiskAlertScheduler();
  ensureDefaultInvestigationSlaConfigs().catch((err) =>
    console.error("[investigations-sla] failed to seed default configs", err),
  );
  startInvestigationSlaScheduler();
  // Task #764: weekly/monthly Platform Change Digest generation + owner/admin notification
  import("./platform-digest-scheduler")
    .then(({ startPlatformDigestScheduler }) => startPlatformDigestScheduler())
    .catch((err) => console.error("[platform-digest] failed to start:", err));
  }
})().catch((err: any) => {
  if (isDatabaseConnectionError(err)) {
    databaseAvailability.markUnavailable();
    console.error("[db] initialization interrupted; maintenance page available while awaiting recovery");
    // Route initialization may be partial: never register it a second time in
    // this process. Restart only once connectivity returns, not in an outage loop.
    const recovery = setInterval(async () => {
      try {
        if (!await probeDatabase()) return;
        clearInterval(recovery);
        process.exit(1);
      } catch { /* Keep serving maintenance until the connection is repaired. */ }
    }, 30_000);
    recovery.unref();
    return;
  }
  // If startup fails after the port is already bound, do NOT keep serving the
  // "starting up" page forever — exit so the platform restarts the process.
  console.error("[fatal-guard] startup failed:", err?.stack || err);
  setTimeout(() => process.exit(1), 250).unref();
  process.exitCode = 1;
});

const MIGRATION_CONTROLLED_KNOWLEDGE_DDL = readFileSync(
  new URL("../migrations/0026_migration_controlled_knowledge_lifecycle.sql", import.meta.url), "utf8",
);

const MIGRATION_GOVERNANCE_DDL = readFileSync(
  new URL("../migrations/0027_migration_governance_register.sql", import.meta.url), "utf8",
);
