// Task #549: Step-up security for sensitive settings.
//
// Certain self-service settings (recovery configuration, real geolocation)
// require verification beyond the session login. A successful step-up grants a
// short-lived, server-side elevated window on the session (30 min, mirroring
// the CPNI acknowledgement pattern); it expires automatically and dies with
// the session on logout.
//
// Methods:
//   - Email one-time code (baseline MFA) — 6-digit code mailed to the
//     account's primary email; stored only as a SHA-256 hash, 10-min TTL,
//     max 5 attempts, single-use.
//   - eSIM authentication (high assurance) — device-bound JWS
//     challenge/response against the user's registered eSIM auth keys
//     (reuses server/esim-auth-crypto.ts + esim_auth_keys).
//
// All routes are own-user only, audit-logged, and listed in
// SENSITIVE_LOG_PATH_RE (server/index.ts) so codes/tokens never hit the
// request log.
//
// NOTE: challenge expiry/consumption checks are done in SQL (NOW()
// comparisons) rather than by reading timestamp columns into JS — the
// neon-http driver misparses timestamp values (see memory: neon-http
// value misparse); SQL comparisons are reliable.

import { Router, type Request, type Response, type NextFunction } from "express";
import crypto from "crypto";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { db } from "@shared/db";
import { sql } from "drizzle-orm";
import { requireAuth } from "./middleware/auth";
import { logUserActivity } from "./middleware/activity-logger";
import { sendEmail, getMailerStatus } from "./mailer";
import { verifyJws, generateNonce } from "./esim-auth-crypto";
import { getSubscriberNetworkInfo } from "./wnoc-telemetry-source";
import * as storage from "./storage";

export const stepUpRouter = Router();
stepUpRouter.use(requireAuth);

const ELEVATION_TTL_MS = 30 * 60 * 1000; // 30 minutes, mirrors CPNI ack
const CODE_TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;

// ---------------------------------------------------------------------------
// Session elevation
// ---------------------------------------------------------------------------
interface StepUpElevation {
  expiresAt: number; // ms since epoch
  method: "email_otp" | "esim";
  userId: string; // defence-in-depth: bind the elevation to the user who earned it
}
interface StepUpSession {
  stepUpElevation?: StepUpElevation;
}

function getUserId(req: Request): string {
  return (req.user as any)?.id;
}

function readElevation(req: Request): StepUpElevation | null {
  const s = req.session as unknown as StepUpSession;
  const el = s.stepUpElevation;
  if (!el) return null;
  // Expired, or granted to a different user than the one now on the session
  // (passport regenerates sessions on login, so this is defence-in-depth).
  if (el.expiresAt < Date.now() || el.userId !== getUserId(req)) {
    delete s.stepUpElevation;
    return null;
  }
  return el;
}

function grantElevation(req: Request, method: StepUpElevation["method"]): StepUpElevation {
  const s = req.session as unknown as StepUpSession;
  const el: StepUpElevation = {
    expiresAt: Date.now() + ELEVATION_TTL_MS,
    method,
    userId: getUserId(req),
  };
  s.stepUpElevation = el;
  return el;
}

/**
 * Middleware: the request must hold a fresh step-up elevation. Responds with
 * 428 (Precondition Required) so the client can show the "verify it's you"
 * prompt — mirrors the CPNI acknowledgement gate.
 */
export function requireStepUp(req: Request, res: Response, next: NextFunction) {
  const el = readElevation(req);
  if (!el) {
    return res.status(428).json({
      message: "Step-up verification required",
      code: "STEP_UP_REQUIRED",
    });
  }
  next();
}

// ---------------------------------------------------------------------------
// Challenge helpers (raw SQL to sidestep neon-http timestamp parsing)
// ---------------------------------------------------------------------------
function hashCode(code: string): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

function generateCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

async function createChallenge(opts: {
  userId: string;
  purpose: string;
  codeHash?: string;
  target?: string;
  nonce?: string;
  ttlMinutes?: number;
}): Promise<string> {
  const ttl = opts.ttlMinutes ?? CODE_TTL_MINUTES;
  // Invalidate any outstanding challenge of the same purpose first.
  await db.execute(sql`
    UPDATE step_up_challenges SET consumed_at = NOW()
    WHERE user_id = ${opts.userId} AND purpose = ${opts.purpose} AND consumed_at IS NULL
  `);
  // App-side id: neon-http can return empty rows for INSERT ... RETURNING
  // (see memory: neon-http empty RETURNING), so don't rely on it.
  const id = crypto.randomUUID();
  await db.execute(sql`
    INSERT INTO step_up_challenges (id, user_id, purpose, code_hash, target, nonce, expires_at)
    VALUES (${id}, ${opts.userId}, ${opts.purpose}, ${opts.codeHash ?? null}, ${opts.target ?? null},
            ${opts.nonce ?? null}, NOW() + (${ttl} || ' minutes')::interval)
  `);
  return id;
}

type ChallengeRow = {
  id: string;
  code_hash: string | null;
  target: string | null;
  nonce: string | null;
  attempts: number;
};

async function getActiveChallenge(userId: string, purpose: string): Promise<ChallengeRow | null> {
  const result = await db.execute(sql`
    SELECT id, code_hash, target, nonce, attempts::int AS attempts
    FROM step_up_challenges
    WHERE user_id = ${userId} AND purpose = ${purpose}
      AND consumed_at IS NULL AND expires_at > NOW()
    ORDER BY created_at DESC
    LIMIT 1
  `);
  return (result.rows[0] as ChallengeRow | undefined) ?? null;
}

async function recordFailedAttempt(id: string): Promise<void> {
  await db.execute(sql`
    UPDATE step_up_challenges
    SET attempts = attempts + 1,
        consumed_at = CASE WHEN attempts + 1 >= ${MAX_ATTEMPTS} THEN NOW() ELSE consumed_at END
    WHERE id = ${id}
  `);
}

async function consumeChallenge(id: string): Promise<void> {
  await db.execute(sql`UPDATE step_up_challenges SET consumed_at = NOW() WHERE id = ${id}`);
}

/**
 * Verify a submitted code against the active challenge for (user, purpose).
 * Constant-time comparison; failed attempts are counted and the challenge is
 * burned after MAX_ATTEMPTS.
 */
async function verifyCodeChallenge(
  userId: string,
  purpose: string,
  code: string,
): Promise<{ ok: boolean; target?: string | null; error?: string }> {
  const challenge = await getActiveChallenge(userId, purpose);
  if (!challenge || !challenge.code_hash) {
    return { ok: false, error: "No active verification code. Request a new one." };
  }
  const submitted = Buffer.from(hashCode(code), "hex");
  const expected = Buffer.from(challenge.code_hash, "hex");
  const match =
    submitted.length === expected.length && crypto.timingSafeEqual(submitted, expected);
  if (!match) {
    await recordFailedAttempt(challenge.id);
    const remaining = MAX_ATTEMPTS - (challenge.attempts + 1);
    return {
      ok: false,
      error:
        remaining > 0
          ? `Incorrect code. ${remaining} attempt${remaining === 1 ? "" : "s"} remaining.`
          : "Too many incorrect attempts. Request a new code.",
    };
  }
  await consumeChallenge(challenge.id);
  return { ok: true, target: challenge.target };
}

// Dev-only convenience: when no mail provider is configured (local/dev), the
// code would otherwise be unreachable. NEVER active in production.
function devCodeField(code: string): { devCode?: string } {
  if (process.env.NODE_ENV !== "production" && !getMailerStatus().configured) {
    return { devCode: code };
  }
  return {};
}

/**
 * Send a verification code email. Returns true when the code is reachable by
 * the user: either it was actually sent, or we are in the dev dry-run case
 * (no provider configured outside production, where devCodeField applies).
 */
async function sendCodeEmail(to: string, code: string, context: string): Promise<boolean> {
  // Keep the code OUT of the subject: the mailer's dry-run path logs the
  // subject line to console when no provider is configured.
  const result = await sendEmail({
    to,
    subject: "Your Dot verification code",
    text: `Your verification code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes.\n\nContext: ${context}\n\nIf you didn't request this, you can ignore this email.`,
    html: `<p>Your verification code is:</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p><p>It expires in ${CODE_TTL_MINUTES} minutes.</p><p>Context: ${context}</p><p>If you didn't request this, you can ignore this email.</p>`,
  });
  if (result.sent) return true;
  // Dev dry-run: the code is surfaced via devCodeField instead.
  return process.env.NODE_ENV !== "production" && !getMailerStatus().configured;
}

// ---------------------------------------------------------------------------
// eSIM key lookup (any brand — keys are registered per (brand, userId))
// ---------------------------------------------------------------------------
type EsimKeyRow = { id: string; brand_id: string; public_key: string; algorithm: string };

async function getUserEsimKeys(userId: string): Promise<EsimKeyRow[]> {
  try {
    const result = await db.execute(sql`
      SELECT id, brand_id, public_key, algorithm
      FROM esim_auth_keys
      WHERE user_id = ${userId} AND is_active = true
      ORDER BY created_at DESC
    `);
    return result.rows as EsimKeyRow[];
  } catch (e: any) {
    // 42P01 = table missing on this deployment (eSIM auth not provisioned);
    // treat as "no keys" so the email-OTP baseline still works.
    if (e?.code === "42P01") return [];
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Rate limiting on issuance + verification
// ---------------------------------------------------------------------------
const issueLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many verification requests. Try again later." },
});
const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many verification attempts. Try again later." },
});

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------
stepUpRouter.get("/step-up/status", async (req, res) => {
  try {
    const userId = getUserId(req);
    const el = readElevation(req);
    const esimKeys = await getUserEsimKeys(userId);

    // Sensor-stream corroborating signal: is telemetry active for the user's
    // device? (online = a recent persisted network session says so)
    let sensorSignal: { active: boolean; lastConnected?: string; networkType?: string } = {
      active: false,
    };
    try {
      const net = await getSubscriberNetworkInfo(userId);
      sensorSignal = {
        active: net.connectionStatus === "online",
        lastConnected: net.lastConnected,
        networkType: net.networkType,
      };
    } catch {
      // best-effort; absence of telemetry is not an error
    }

    res.json({
      elevated: !!el,
      expiresAt: el?.expiresAt ?? null,
      method: el?.method ?? null,
      methods: {
        emailOtp: true,
        esim: esimKeys.length > 0,
      },
      sensorSignal,
    });
  } catch (e: any) {
    console.error("[step-up] status failed:", e);
    res.status(500).json({ message: "Failed to load step-up status" });
  }
});

// ---------------------------------------------------------------------------
// Email OTP
// ---------------------------------------------------------------------------
stepUpRouter.post("/step-up/email/start", issueLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const user = await storage.getUser(userId);
    if (!user?.email) return res.status(400).json({ message: "No email on account" });

    const code = generateCode();
    await createChallenge({ userId, purpose: "step_up_email", codeHash: hashCode(code) });
    const deliverable = await sendCodeEmail(user.email, code, "Step-up verification for sensitive settings");
    if (!deliverable) {
      return res.status(502).json({ message: "Could not send the verification email. Try again later or contact support." });
    }
    await logUserActivity(
      userId, "step_up_code_sent", "security",
      "Step-up verification code sent to primary email", req, "step_up", userId,
      { method: "email_otp" },
    );
    res.json({ ok: true, sentTo: maskEmail(user.email), expiresInMinutes: CODE_TTL_MINUTES, ...devCodeField(code) });
  } catch (e: any) {
    console.error("[step-up] email start failed:", e);
    res.status(500).json({ message: "Failed to send verification code" });
  }
});

stepUpRouter.post("/step-up/email/verify", verifyLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const { code } = z.object({ code: z.string().min(4).max(10) }).parse(req.body);
    const result = await verifyCodeChallenge(userId, "step_up_email", code);
    await logUserActivity(
      userId, result.ok ? "step_up_success" : "step_up_failed", "security",
      result.ok ? "Step-up verification succeeded (email code)" : "Step-up verification failed (email code)",
      req, "step_up", userId, { method: "email_otp" },
    );
    if (!result.ok) return res.status(400).json({ message: result.error });
    const el = grantElevation(req, "email_otp");
    res.json({ ok: true, elevated: true, expiresAt: el.expiresAt, method: el.method });
  } catch (e: any) {
    if (e?.name === "ZodError") return res.status(400).json({ message: "Invalid code format" });
    console.error("[step-up] email verify failed:", e);
    res.status(500).json({ message: "Verification failed" });
  }
});

// ---------------------------------------------------------------------------
// eSIM challenge / response
// ---------------------------------------------------------------------------
stepUpRouter.post("/step-up/esim/challenge", issueLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const keys = await getUserEsimKeys(userId);
    if (keys.length === 0) {
      return res.status(400).json({ message: "No registered eSIM authentication key on this account" });
    }
    const nonce = generateNonce();
    await createChallenge({ userId, purpose: "esim", nonce, ttlMinutes: 5 });
    await logUserActivity(
      userId, "step_up_esim_challenge", "security",
      "Step-up eSIM challenge issued", req, "step_up", userId, { method: "esim" },
    );
    res.json({ nonce, expiresInSeconds: 300, algorithms: keys.map((k) => k.algorithm) });
  } catch (e: any) {
    console.error("[step-up] esim challenge failed:", e);
    res.status(500).json({ message: "Failed to issue eSIM challenge" });
  }
});

stepUpRouter.post("/step-up/esim/verify", verifyLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const { jws } = z.object({ jws: z.string().min(20) }).parse(req.body);

    const challenge = await getActiveChallenge(userId, "esim");
    if (!challenge?.nonce) {
      return res.status(400).json({ message: "No active eSIM challenge. Request a new one." });
    }
    const keys = await getUserEsimKeys(userId);
    if (keys.length === 0) {
      return res.status(400).json({ message: "No registered eSIM authentication key on this account" });
    }

    let verified = false;
    for (const key of keys) {
      const result = await verifyJws(jws, key.public_key, key.algorithm as "EdDSA" | "ES256");
      if (!result.valid) continue;
      const payloadNonce = result.payload?.nonce || result.payload?.challenge;
      if (payloadNonce !== challenge.nonce) continue; // nonce binding is mandatory
      verified = true;
      break;
    }

    if (!verified) {
      await recordFailedAttempt(challenge.id);
      await logUserActivity(
        userId, "step_up_failed", "security",
        "Step-up verification failed (eSIM signature invalid or nonce mismatch)",
        req, "step_up", userId, { method: "esim" },
      );
      return res.status(400).json({ message: "eSIM signature could not be verified" });
    }

    await consumeChallenge(challenge.id);
    await logUserActivity(
      userId, "step_up_success", "security",
      "Step-up verification succeeded (eSIM device signature)", req, "step_up", userId,
      { method: "esim" },
    );
    const el = grantElevation(req, "esim");
    res.json({ ok: true, elevated: true, expiresAt: el.expiresAt, method: el.method });
  } catch (e: any) {
    if (e?.name === "ZodError") return res.status(400).json({ message: "Invalid request" });
    console.error("[step-up] esim verify failed:", e);
    res.status(500).json({ message: "Verification failed" });
  }
});

// Explicitly drop the elevated window (client "lock again" button).
stepUpRouter.post("/step-up/clear", (req, res) => {
  delete (req.session as unknown as StepUpSession).stepUpElevation;
  res.json({ ok: true, elevated: false });
});

// ---------------------------------------------------------------------------
// Recovery configuration (elevated window required)
// ---------------------------------------------------------------------------
type RecoveryRow = {
  backup_email: string | null;
  backup_email_verified: boolean;
  backup_phone: string | null;
  backup_phone_verified: boolean;
};

async function readRecovery(userId: string): Promise<RecoveryRow> {
  const result = await db.execute(sql`
    SELECT backup_email,
           (backup_email_verified_at IS NOT NULL)::int AS backup_email_verified,
           backup_phone,
           (backup_phone_verified_at IS NOT NULL)::int AS backup_phone_verified
    FROM user_recovery_config WHERE user_id = ${userId}
  `);
  const row = result.rows[0] as any;
  if (!row) {
    return { backup_email: null, backup_email_verified: false, backup_phone: null, backup_phone_verified: false };
  }
  return {
    backup_email: row.backup_email ?? null,
    backup_email_verified: Number(row.backup_email_verified) === 1,
    backup_phone: row.backup_phone ?? null,
    backup_phone_verified: Number(row.backup_phone_verified) === 1,
  };
}

stepUpRouter.get("/recovery", requireStepUp, async (req, res) => {
  try {
    const r = await readRecovery(getUserId(req));
    res.json({
      backupEmail: r.backup_email,
      backupEmailVerified: r.backup_email_verified,
      backupPhone: r.backup_phone,
      backupPhoneVerified: r.backup_phone_verified,
    });
  } catch (e: any) {
    console.error("[step-up] recovery read failed:", e);
    res.status(500).json({ message: "Failed to load recovery configuration" });
  }
});

// Start backup-email change: code is sent to the NEW address (proves control
// of the new contact before it becomes active).
stepUpRouter.post("/recovery/backup-email", requireStepUp, issueLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const { email } = z.object({ email: z.string().email() }).parse(req.body);
    const user = await storage.getUser(userId);
    if (user?.email && email.toLowerCase() === user.email.toLowerCase()) {
      return res.status(400).json({ message: "Backup email must differ from your primary email" });
    }
    const code = generateCode();
    await createChallenge({ userId, purpose: "recovery_email", codeHash: hashCode(code), target: email });
    const deliverable = await sendCodeEmail(email, code, "Confirm this address as your backup email");
    if (!deliverable) {
      return res.status(502).json({ message: "Could not send the verification email. Try again later or contact support." });
    }
    await logUserActivity(
      userId, "recovery_email_change_started", "security",
      "Backup email change started (verification pending)", req, "recovery_config", userId,
      { field: "backup_email", stepUpMethod: readElevation(req)?.method ?? "unknown" },
    );
    res.json({ ok: true, sentTo: maskEmail(email), expiresInMinutes: CODE_TTL_MINUTES, ...devCodeField(code) });
  } catch (e: any) {
    if (e?.name === "ZodError") return res.status(400).json({ message: "Invalid email address" });
    console.error("[step-up] backup-email start failed:", e);
    res.status(500).json({ message: "Failed to start backup email verification" });
  }
});

stepUpRouter.post("/recovery/backup-email/verify", requireStepUp, verifyLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const { code } = z.object({ code: z.string().min(4).max(10) }).parse(req.body);
    const result = await verifyCodeChallenge(userId, "recovery_email", code);
    if (!result.ok || !result.target) {
      await logUserActivity(
        userId, "recovery_email_verify_failed", "security",
        "Backup email verification failed (incorrect or expired code)", req, "recovery_config", userId,
        { field: "backup_email", stepUpMethod: readElevation(req)?.method ?? "unknown" },
      );
      return res.status(400).json({ message: result.error || "Verification failed" });
    }
    await db.execute(sql`
      INSERT INTO user_recovery_config (user_id, backup_email, backup_email_verified_at, updated_at)
      VALUES (${userId}, ${result.target}, NOW(), NOW())
      ON CONFLICT (user_id) DO UPDATE
      SET backup_email = ${result.target}, backup_email_verified_at = NOW(), updated_at = NOW()
    `);
    await logUserActivity(
      userId, "recovery_email_changed", "security",
      "Backup email verified and activated", req, "recovery_config", userId,
      { field: "backup_email", stepUpMethod: readElevation(req)?.method ?? "unknown" },
    );
    res.json({ ok: true, backupEmail: result.target, backupEmailVerified: true });
  } catch (e: any) {
    if (e?.name === "ZodError") return res.status(400).json({ message: "Invalid code format" });
    console.error("[step-up] backup-email verify failed:", e);
    res.status(500).json({ message: "Verification failed" });
  }
});

// Start backup-phone change: no SMS provider is wired, so the confirmation
// code is sent to the account's PRIMARY email (still proves account control).
stepUpRouter.post("/recovery/backup-phone", requireStepUp, issueLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const { phone } = z
      .object({ phone: z.string().regex(/^\+?[0-9\s\-().]{7,20}$/, "Invalid phone number") })
      .parse(req.body);
    const user = await storage.getUser(userId);
    if (!user?.email) return res.status(400).json({ message: "No email on account" });
    const code = generateCode();
    await createChallenge({ userId, purpose: "recovery_phone", codeHash: hashCode(code), target: phone.trim() });
    const deliverable = await sendCodeEmail(user.email, code, `Confirm ${phone.trim()} as your backup phone number`);
    if (!deliverable) {
      return res.status(502).json({ message: "Could not send the verification email. Try again later or contact support." });
    }
    await logUserActivity(
      userId, "recovery_phone_change_started", "security",
      "Backup phone change started (verification pending)", req, "recovery_config", userId,
      { field: "backup_phone", stepUpMethod: readElevation(req)?.method ?? "unknown" },
    );
    res.json({ ok: true, sentTo: maskEmail(user.email), expiresInMinutes: CODE_TTL_MINUTES, ...devCodeField(code) });
  } catch (e: any) {
    if (e?.name === "ZodError") return res.status(400).json({ message: "Invalid phone number" });
    console.error("[step-up] backup-phone start failed:", e);
    res.status(500).json({ message: "Failed to start backup phone verification" });
  }
});

stepUpRouter.post("/recovery/backup-phone/verify", requireStepUp, verifyLimiter, async (req, res) => {
  try {
    const userId = getUserId(req);
    const { code } = z.object({ code: z.string().min(4).max(10) }).parse(req.body);
    const result = await verifyCodeChallenge(userId, "recovery_phone", code);
    if (!result.ok || !result.target) {
      await logUserActivity(
        userId, "recovery_phone_verify_failed", "security",
        "Backup phone verification failed (incorrect or expired code)", req, "recovery_config", userId,
        { field: "backup_phone", stepUpMethod: readElevation(req)?.method ?? "unknown" },
      );
      return res.status(400).json({ message: result.error || "Verification failed" });
    }
    // The confirmation code proved account-owner intent (delivered to the
    // primary email), NOT possession of the new phone. Until an SMS channel
    // exists to prove control of the number itself, the phone is stored but
    // remains UNVERIFIED (backup_phone_verified_at stays NULL).
    await db.execute(sql`
      INSERT INTO user_recovery_config (user_id, backup_phone, backup_phone_verified_at, updated_at)
      VALUES (${userId}, ${result.target}, NULL, NOW())
      ON CONFLICT (user_id) DO UPDATE
      SET backup_phone = ${result.target}, backup_phone_verified_at = NULL, updated_at = NOW()
    `);
    await logUserActivity(
      userId, "recovery_phone_changed", "security",
      "Backup phone updated (stored unverified — no SMS proof of possession yet)", req, "recovery_config", userId,
      { field: "backup_phone", verified: false, stepUpMethod: readElevation(req)?.method ?? "unknown" },
    );
    res.json({ ok: true, backupPhone: result.target, backupPhoneVerified: false });
  } catch (e: any) {
    if (e?.name === "ZodError") return res.status(400).json({ message: "Invalid code format" });
    console.error("[step-up] backup-phone verify failed:", e);
    res.status(500).json({ message: "Verification failed" });
  }
});

// ---------------------------------------------------------------------------
// Real geolocation (elevated window required; own data only)
// ---------------------------------------------------------------------------
stepUpRouter.get("/geolocation", requireStepUp, async (req, res) => {
  try {
    const userId = getUserId(req);
    const user = await storage.getUser(userId);

    // Precise device position: latest completed eSIM auth transaction with
    // location data (the device attested its own position via signed JWS).
    let devicePosition: { lat: number; lon: number; at: string | null } | null = null;
    try {
      const result = await db.execute(sql`
        SELECT location_data, created_at::text AS created_at_text
        FROM esim_auth_transactions
        WHERE user_id = ${userId} AND status = 'completed' AND location_data IS NOT NULL
        ORDER BY created_at DESC LIMIT 1
      `);
      const row = result.rows[0] as any;
      const loc = row?.location_data;
      if (loc && typeof loc.lat === "number" && typeof loc.lon === "number") {
        devicePosition = { lat: loc.lat, lon: loc.lon, at: row.created_at_text ?? null };
      }
    } catch {
      // optional source
    }

    // Sensor-stream trust signal + coarse network location.
    let sensorSignal: any = { active: false };
    let networkLocation: any = null;
    try {
      const net = await getSubscriberNetworkInfo(userId);
      sensorSignal = {
        active: net.connectionStatus === "online",
        lastConnected: net.lastConnected,
        networkType: net.networkType,
        currentNetwork: net.currentNetwork,
      };
      networkLocation = net.location ?? null;
    } catch {
      // best-effort
    }

    await logUserActivity(
      userId, "geolocation_viewed", "security",
      "User viewed their own real geolocation (step-up elevated)", req, "geolocation", userId,
      { scope: "self", stepUpMethod: readElevation(req)?.method ?? "unknown" },
    );

    res.json({
      devicePosition,
      networkLocation,
      ipLocation: {
        ip: user?.lastIp ?? null,
        city: user?.lastCity ?? null,
        country: user?.lastCountry ?? null,
        isp: user?.lastIsp ?? null,
      },
      sensorSignal,
    });
  } catch (e: any) {
    console.error("[step-up] geolocation failed:", e);
    res.status(500).json({ message: "Failed to load geolocation" });
  }
});

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "•••";
  const visible = local.slice(0, 2);
  return `${visible}${"•".repeat(Math.max(local.length - 2, 3))}@${domain}`;
}
