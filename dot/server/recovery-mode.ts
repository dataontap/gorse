import type { NextFunction, Request, Response } from "express";

/**
 * Emergency, read-only application posture for validating an existing Replit
 * database. It is deliberately opt-in: normal deployments are unaffected
 * unless APP_RECOVERY_MODE is exactly "1".
 */
export function isRecoveryMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.APP_RECOVERY_MODE === "1";
}

/**
 * Pauses every automatic startup action without changing route admission.
 *
 * APP_RECOVERY_MODE remains the narrower, read-only request posture. The
 * separate APP_SKIP_AUTOMATIC_JOBS flag is intended for deployments which
 * need the complete API/MCP surface while keeping startup writes and workers
 * dormant.
 */
export function shouldSkipAutomaticJobs(env: NodeJS.ProcessEnv = process.env): boolean {
  return isRecoveryMode(env) || env.APP_SKIP_AUTOMATIC_JOBS === "1";
}

export const RECOVERY_MODE_MESSAGE =
  "The application is in recovery mode. Database-changing and operational API requests are temporarily unavailable.";

export function isDevTestLoginAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV !== "production" && env.ENABLE_TEST_LOGIN === "1";
}

/**
 * Only the existing-session check and session lifecycle operations are safe in
 * recovery mode. All other API/MCP requests fail closed before route handlers,
 * API audit logging, carrier calls, or customer/catalog writes can run.
 */
export function isRecoveryRequestAllowed(
  method: string,
  path: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // Express routing is case-insensitive by default, so use the same canonical
  // form here. Otherwise `/API/AUTH/ROLE-VIEW` could miss this gate but
  // still match the mutating `/api/auth/role-view` route downstream.
  const normalizedPath = path.toLowerCase();
  if (!normalizedPath.startsWith("/api") && !normalizedPath.startsWith("/mcp")) {
    return true;
  }

  // The managed Clerk Frontend API proxy is a pure pass-through to the
  // identity provider (no database, no route handlers); sign-in cannot work
  // in production without it.
  if (normalizedPath === "/api/__clerk" || normalizedPath.startsWith("/api/__clerk/")) {
    return true;
  }

  const normalizedMethod = method.toUpperCase();
  if (
    normalizedMethod === "GET" &&
    (normalizedPath === "/api/auth/user" || normalizedPath === "/api/recovery-status")
  ) return true;

  // /api/auth/link only binds an already-verified Clerk identity to an
  // existing eligible account in recovery mode; invitation acceptance (which
  // creates accounts) is refused inside the handler while recovery is active.
  return (
    normalizedMethod === "POST" &&
    (normalizedPath === "/api/auth/link" ||
      normalizedPath === "/api/auth/logout" ||
      normalizedPath === "/api/auth/role-view" ||
      (normalizedPath === "/api/dev/test-login" && isDevTestLoginAllowed(env)))
  ) || (
    normalizedMethod === "DELETE" && normalizedPath === "/api/auth/role-view"
  );
}

export function recoveryModeRequestGate(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!isRecoveryMode() || isRecoveryRequestAllowed(req.method, req.path)) {
    next();
    return;
  }

  const normalizedPath = req.path.toLowerCase();
  if (normalizedPath.startsWith("/api") || normalizedPath.startsWith("/mcp")) {
    res.set("Retry-After", "60");
    res.status(503).json({
      code: "recovery_mode",
      message: RECOVERY_MODE_MESSAGE,
    });
    return;
  }

  next();
}