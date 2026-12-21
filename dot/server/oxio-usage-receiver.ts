import express, { type Express, type Request, type Response } from "express";
import { createHash, timingSafeEqual } from "node:crypto";

// This is a local HTTP perimeter, NOT an Dot event contract. The explicit,
// expiring diagnostic mode acknowledges observation only. A separate injected,
// production-authorized observer can commit scoped wakeups, not general receipts.
export const USAGE_BODY_LIMIT = 16 * 1024;
const BODY_DEADLINE_MS = 5_000;
const OBSERVATION_LOG_LIMIT = 100;
const OBSERVATION_LOG_WINDOW_MS = 60_000;
const path = /^\/api\/(?:v1\/)?webhooks\/oxio\/usage\/?$/i;
type Credentials = { username: string; password: string };
type Config = { current: Credentials; previous: Credentials | null };
type JsonRootKind = "object" | "array" | "string" | "number" | "boolean" | "null";
// Only scalar counters are retained, globally bounded across receiver mounts.
let observationLogWindow = { startedAt: -Infinity, emitted: 0, suppressed: 0 };

function observationDeadline(env: NodeJS.ProcessEnv, now: number): number | null {
  const deadline = env.OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL;
  // Require an absolute UTC ISO timestamp, not Date.parse's permissive dates,
  // booleans, local times or rolling durations. Invalid configuration stays OFF.
  if (env.OXIO_ENV !== "production" || !deadline ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(deadline)) return null;
  const expiresAt = Date.parse(deadline);
  if (!Number.isFinite(expiresAt) || expiresAt <= now ||
      new Date(expiresAt).toISOString() !== deadline.replace(/Z$/, deadline.includes(".") ? "Z" : ".000Z")) return null;
  return expiresAt;
}

function jsonRootKind(value: unknown): JsonRootKind {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  switch (typeof value) {
    case "string": return "string";
    case "number": return "number";
    case "boolean": return "boolean";
    default: return "object";
  }
}

function logObservation(now: number, bodyBytes: number, rootKind: JsonRootKind,
  classification: "diagnostic_observed" | "portal_test_received" = "diagnostic_observed",
  environment = "production"): void {
  if (now < observationLogWindow.startedAt ||
      now - observationLogWindow.startedAt >= OBSERVATION_LOG_WINDOW_MS) {
    observationLogWindow = { startedAt: now, emitted: 0, suppressed: 0 };
  }
  const metadata = { timestamp: new Date(now).toISOString(), environment };
  if (observationLogWindow.emitted >= OBSERVATION_LOG_LIMIT) {
    observationLogWindow.suppressed++;
    // One notice at the first suppressed arrival, not one log per request.
    if (observationLogWindow.suppressed === 1) {
      console.info(`[oxio-usage-observation] ${JSON.stringify({
        ...metadata, classification: "diagnostic_logs_suppressed", suppressedCount: 1,
      })}`);
    }
    return;
  }
  observationLogWindow.emitted++;
  console.info(`[oxio-usage-observation] ${JSON.stringify({
    ...metadata, classification, bodyBytes, jsonRootKind: rootKind,
  })}`);
}

/** Local recognition of the portal sample shown on 2026-10-06, NOT a real-event
 * schema. Only the zero-ID test profile can be acknowledged without processing.
 * IDs and payload values are never logged, stored, or forwarded to the observer. */
function isPortalTest(value: unknown): boolean {
  const object = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === "object" && !Array.isArray(v);
  if (!object(value) || !object(value.eventPayload) || !object(value.eventPayload.plan)) return false;
  const p = value.eventPayload, plan = p.plan as Record<string, unknown>;
  const exact = (v: Record<string, unknown>, keys: string[]) =>
    Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const id = (v: unknown) => typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const nonnegative = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
  return exact(value, ["version", "timezone", "eventId", "retryLeft", "eventResource", "eventType", "eventTs", "eventPayload"]) &&
    exact(p, ["triggerId", "userPlanId", "ownerType", "ownerId", "capacityThreshold",
      "percentCapacityThreshold", "timeThreshold", "percentTimeThreshold", "plan"]) &&
    exact(plan, ["planId", "planClass", "duration", "capacity", "planDisplayName"]) &&
    value.eventId === "00000000-0000-0000-0000-000000000000" &&
    value.version === "1.0" && value.timezone === "UTC" &&
    value.eventResource === "USAGE_TRIGGER" && value.eventType === "USAGE_TRIGGER_HIT" &&
    typeof value.eventTs === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value.eventTs) &&
    Number.isFinite(Date.parse(value.eventTs)) && nonnegative(value.retryLeft) &&
    p.ownerType === "RESOURCE_TYPE_LINE" && id(p.ownerId) && id(p.triggerId) && id(p.userPlanId) &&
    nonnegative(p.capacityThreshold) && nonnegative(p.timeThreshold) &&
    nonnegative(p.percentCapacityThreshold) && Number(p.percentCapacityThreshold) <= 100 &&
    nonnegative(p.percentTimeThreshold) && Number(p.percentTimeThreshold) <= 100 &&
    id(plan.planId) && plan.planClass === "BASE" &&
    nonnegative(plan.duration) && nonnegative(plan.capacity) && plan.planDisplayName === "Plan for testing";
}

function credentialPair(username: string | undefined, password: string | undefined): Credentials | null {
  // Locally chosen ASCII policy keeps Basic encoding unambiguous. Provider
  // delivery/rotation behavior still requires confirmation before activation.
  if (!username || !/^[\x21-\x39\x3b-\x7e]{1,128}$/.test(username) ||
      !password || !/^[\x21-\x7e]{32,256}$/.test(password)) return null;
  return { username, password };
}

function configuration(env: NodeJS.ProcessEnv): Config | null {
  // Unlike the carrier client's development default, ingress requires an
  // explicit environment. No carrier-management credential fallback.
  if (env.OXIO_ENV !== "staging" && env.OXIO_ENV !== "production") return null;
  const prefix = `OXIO_USAGE_WEBHOOK_${env.OXIO_ENV.toUpperCase()}`;
  const scopedUsername = env[`${prefix}_USERNAME`];
  const scopedPassword = env[`${prefix}_PASSWORD`];
  // The shared names deliberately configure the production callback only.
  // Any scoped current field makes that pair authoritative, even if invalid:
  // a partial deployment/rotation must never silently use another credential.
  const hasScopedCurrent = scopedUsername !== undefined || scopedPassword !== undefined;
  const current = hasScopedCurrent
    ? credentialPair(scopedUsername, scopedPassword)
    : env.OXIO_ENV === "production"
      ? credentialPair(env.WEBHOOKS_AUTH_USERNAME, env.WEBHOOKS_AUTH_PASSWORD)
      : null;
  const previousUsername = env[`${prefix}_PREVIOUS_USERNAME`];
  const previousPassword = env[`${prefix}_PREVIOUS_PASSWORD`];
  const previous = credentialPair(previousUsername, previousPassword);
  if (!current || ((previousUsername !== undefined || previousPassword !== undefined) && !previous)) return null;
  return { current, previous };
}

function digest(pair: Credentials): Buffer {
  return createHash("sha256").update(`${pair.username}:${pair.password}`, "ascii").digest();
}

function authorized(req: Request, config: Config): boolean {
  // Node can collapse duplicate Authorization fields. Reject ambiguity before
  // inspecting its normalized header representation.
  const count = req.rawHeaders.filter((_, i) =>
    i % 2 === 0 && req.rawHeaders[i].toLowerCase() === "authorization").length;
  const header = req.headers.authorization;
  if (count !== 1 || !header || header.length > 1024) return false;
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(header);
  if (!match) return false;
  const bytes = Buffer.from(match[1], "base64");
  if (bytes.toString("base64") !== match[1] || bytes.some((byte) => byte < 0x21 || byte > 0x7e)) return false;
  const value = bytes.toString("ascii");
  const separator = value.indexOf(":");
  if (separator < 1) return false;
  const candidate = digest({ username: value.slice(0, separator), password: value.slice(separator + 1) });
  const currentMatches = timingSafeEqual(candidate, digest(config.current));
  // Always compare both fixed-size digests (no early success on current key).
  const previousMatches = timingSafeEqual(candidate, digest(config.previous ?? config.current));
  return currentMatches || (config.previous !== null && previousMatches);
}

export function usageReceiverReadiness(env: NodeJS.ProcessEnv = process.env, now: number = Date.now()) {
  const authenticationConfigured = configuration(env) !== null;
  const expiresAt = authenticationConfigured ? observationDeadline(env, now) : null;
  return {
    authenticationConfigured,
    diagnosticOnly: expiresAt !== null,
    observationEnabled: expiresAt !== null,
    observationExpiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString(),
    providerContract: "unverified" as const,
    receiptReady: false as const,
    automaticPurchaseReady: false as const,
    durableReceipts: "not_enabled" as const,
    blocker: "Provider payload, scope, stable identity and acknowledgement evidence required",
  };
}

export function unavailableAutoReloadProviderResponse(env: NodeJS.ProcessEnv = process.env) {
  const receiver = usageReceiverReadiness(env);
  return {
    code: "provider_contract_unverified",
    message: receiver.authenticationConfigured
      ? "Webhook Basic authentication is configured. Dot usage callback contract is unverified; general automatic carrier purchases are disabled"
      : "Webhook Basic authentication is not configured. Dot usage callback contract is unverified; general automatic carrier purchases are disabled",
    authenticationConfigured: receiver.authenticationConfigured,
    providerContract: receiver.providerContract,
    receiptReady: receiver.receiptReady,
    automaticPurchaseReady: receiver.automaticPurchaseReady,
  };
}

export function unavailableAutoReloadProvider(_req: Request, res: Response) {
  return res.status(503).json(unavailableAutoReloadProviderResponse());
}

/** Mount after recovery gating, BEFORE global parsers, sessions and loggers. */
export function mountOxioUsageReceiver(
  app: Express,
  env: () => NodeJS.ProcessEnv = () => process.env,
  now: () => number = () => Date.now(),
  authenticatedJsonObserver?: (value: unknown) => Promise<boolean>,
): void {
  const parse = express.raw({ type: () => true, limit: USAGE_BODY_LIMIT, inflate: false });
  app.all(path, (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.method !== "POST") {
      res.set("Allow", "POST");
      res.status(405).json({ code: "method_not_allowed" });
      return;
    }
    const requestEnv = env();
    const arrivalEnvironment = requestEnv.OXIO_ENV;
    const config = configuration(requestEnv);
    if (!config) {
      res.status(503).json({ code: "receiver_not_configured", receiptReady: false, automaticPurchaseReady: false });
      return;
    }
    if (!authorized(req, config)) {
      res.set("WWW-Authenticate", 'Basic realm="oxio-usage", charset="UTF-8"');
      res.status(401).json({ code: "unauthorized" });
      return;
    }
    // A deadline must be active at arrival AND after parsing. A request cannot
    // become diagnostic by enabling the flag while its body is still arriving.
    const arrivalDeadline = observationDeadline(requestEnv, now());
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") ||
        (req.headers["content-encoding"] && req.headers["content-encoding"].toLowerCase() !== "identity")) {
      res.status(415).json({ code: "unsupported_representation" });
      return;
    }
    // Do not inherit a previously parsed object: this mount must remain early.
    if (req.body !== undefined) {
      res.status(503).json({ code: "receiver_mount_unavailable" });
      return;
    }
    const timer = setTimeout(() => {
      res.set("Connection", "close");
      res.once("finish", () => req.destroy());
      res.status(408).json({ code: "body_timeout" });
    }, BODY_DEADLINE_MS);
    timer.unref();
    res.once("close", () => clearTimeout(timer));
    parse(req, res, async (error?: { type?: string }) => {
      clearTimeout(timer);
      if (res.headersSent || res.destroyed) { req.body = undefined; return; }
      if (error) {
        req.body = undefined;
        res.status(error.type === "entity.too.large" ? 413 : 400).json({
          code: error.type === "entity.too.large" ? "body_too_large" : "invalid_body",
        });
        return;
      }
      const bodyBytes = Buffer.isBuffer(req.body) ? req.body.length : 0;
      let rootKind: JsonRootKind;
      let parsed: unknown;
      try {
        // Syntax validation only. Never extract event/line/brand identifiers or
        // reinterpret a fixture as provider evidence.
        const text = new TextDecoder("utf-8", { fatal: true }).decode(req.body);
        req.body = undefined;
        parsed = JSON.parse(text);
        rootKind = jsonRootKind(parsed);
      } catch {
        req.body = undefined;
        res.status(400).json({ code: "invalid_body" });
        return;
      }
      req.body = undefined; // discard unverified input; never log or persist it
      const completedAt = now();
      const completedEnv = env();
      const completionConfig = configuration(completedEnv);
      const completionDeadline = observationDeadline(completedEnv, completedAt);
      // Even equal credential values must not bridge carrier environments while
      // a body is arriving. Capture the scalar: env() may return a mutable object.
      if (completedEnv.OXIO_ENV !== arrivalEnvironment) {
        parsed = undefined;
        res.status(503).json({ code: "receiver_environment_changed", receiptReady: false, automaticPurchaseReady: false });
        return;
      }
      // Portal tests have no purchase authority even if a live observer is active.
      // This narrow non-purchasing ACK does not reopen general diagnostic receipt.
      if (completionConfig !== null && authorized(req, completionConfig) && isPortalTest(parsed)) {
        parsed = undefined;
        logObservation(completedAt, bodyBytes, rootKind, "portal_test_received", arrivalEnvironment);
        res.status(200).json({
          code: "portal_test_received", test: true, processed: false, stored: false,
          receiptReady: false, automaticPurchaseReady: false,
        });
        return;
      }
      // The injected observer has its own production authorization gate and
      // may persist only a scoped wakeup, not payload/credentials or a general
      // provider-contract receipt. Diagnostic expiry is NOT purchase authority.
      if (authenticatedJsonObserver && completionConfig !== null && authorized(req, completionConfig)) {
        try {
          const queued = await authenticatedJsonObserver(parsed);
          parsed = undefined;
          if (queued) {
            res.status(202).json({ code: "scoped_live_reload_wakeup_queued", processed: false,
              receiptReady: false, automaticPurchaseReady: false });
            return;
          }
        } catch {
          parsed = undefined;
          res.status(503).json({ code: "scoped_wakeup_unavailable", receiptReady: false, automaticPurchaseReady: false });
          return;
        }
      }
      parsed = undefined;
      if (arrivalDeadline !== null && completedAt < arrivalDeadline &&
          completionDeadline !== null && completionConfig !== null && authorized(req, completionConfig)) {
        logObservation(completedAt, bodyBytes, rootKind);
        res.status(200).json({
          code: "diagnostic_observed", processed: false,
          receiptReady: false, automaticPurchaseReady: false,
        });
        return;
      }
      res.status(503).json(unavailableAutoReloadProviderResponse(completedEnv));
    });
  });
}