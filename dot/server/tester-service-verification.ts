import { Router } from "express";
import type { PoolClient } from "pg";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, sessionPool } from "@shared/db";
import {
  plans,
  oxioLines,
  serviceProfiles,
  serviceVerificationCaseResults,
  serviceVerificationRuns,
  userSubscriptions,
} from "@shared/schema";
import { getEffectiveRole } from "./middleware/auth";
import { buildSubscriberNetworkServices } from "./subscriber-network-services";
import { getOxioConfig } from "./oxio-client";

export const TEST_CASE_KEYS = ["voicemail", "wifi_calling"] as const;
export const TEST_CASE_STATUSES = ["not_started", "passed", "failed", "blocked"] as const;

export const TEST_CATALOG = [
  {
    key: "voicemail",
    title: "Voicemail",
    serviceKey: "voicemail",
    prerequisites: [
      "Voicemail is configured on the plan.",
      "Use a second phone or ask someone to place a test call.",
      "Make sure the test device can place and receive calls.",
    ],
    steps: [
      { title: "Reach voicemail", instruction: "Do not answer a test call and confirm it reaches voicemail.", expected: "The caller hears the voicemail greeting and can leave a message.", why: "This confirms unanswered calls are routed to voicemail." },
      { title: "Leave a message", instruction: "Leave a short, non-sensitive test message.", expected: "The message is accepted without an error.", why: "This confirms the mailbox can record a message." },
      { title: "Retrieve the message", instruction: "Open or call voicemail on the test device and play the new message.", expected: "The test message appears and plays clearly.", why: "This confirms the subscriber can retrieve stored messages." },
      { title: "Review configured options", instruction: "Check any plan options listed in the configuration baseline.", expected: "Supported notifications, transcription, duration, storage, and roaming behavior match the plan where the device exposes them.", why: "Plan options are expectations, not proof of device behavior." },
    ],
  },
  {
    key: "wifi_calling",
    title: "Wi-Fi calling",
    serviceKey: "wifiCalling",
    prerequisites: [
      "Wi-Fi calling is configured on the plan.",
      "Connect the device to a stable Wi-Fi network.",
      "Complete any emergency-address prompt shown by the device.",
    ],
    steps: [
      { title: "Enable Wi-Fi calling", instruction: "Open the device calling settings and enable Wi-Fi calling.", expected: "The device accepts the setting without a service error.", why: "The handset must opt in before it can register." },
      { title: "Confirm registration", instruction: "Wait for the device to show a Wi-Fi calling indicator.", expected: "A Wi-Fi calling or carrier-over-Wi-Fi indicator appears.", why: "Configuration alone does not prove the device registered." },
      { title: "Place a call over Wi-Fi", instruction: "With Wi-Fi connected, place a short test call to a permitted number.", expected: "The call connects and audio works in both directions.", why: "Only tester confirmation can establish real-device call behavior." },
      { title: "Review fallback and limitations", instruction: "Review emergency-address and roaming limitations below. If safe, briefly weaken Wi-Fi and observe the device.", expected: "The device either falls back to mobile service or clearly ends the call; limitations match the plan.", why: "Fallback varies by handset, coverage, and carrier policy." },
    ],
  },
] as const;

const resultSchema = z.object({
  status: z.enum(TEST_CASE_STATUSES),
  notes: z.string().trim().max(4000).nullable().optional(),
  evidenceReference: z.string().trim().max(1000).nullable().optional(),
});

function publicDate(value: Date | string | null | undefined) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function serializeRun(run: typeof serviceVerificationRuns.$inferSelect, results: Array<typeof serviceVerificationCaseResults.$inferSelect>) {
  return {
    id: run.id,
    subscriptionId: run.subscriptionId,
    status: run.status,
    startedAt: publicDate(run.startedAt),
    completedAt: publicDate(run.completedAt),
    updatedAt: publicDate(run.updatedAt),
    progress: {
      completed: results.filter((item) => item.status !== "not_started").length,
      total: TEST_CASE_KEYS.length,
    },
    results: results.map((item) => ({
      caseKey: item.caseKey,
      status: item.status,
      notes: item.notes,
      evidenceReference: item.evidenceReference,
      testedAt: publicDate(item.testedAt),
      updatedAt: publicDate(item.updatedAt),
    })),
  };
}

async function ownedActiveSubscription(userId: string) {
  const [row] = await db.select({
    subscription: userSubscriptions,
    plan: plans,
    connectivity: serviceProfiles.connectivity,
  }).from(userSubscriptions)
    .innerJoin(plans, eq(userSubscriptions.planId, plans.id))
    .leftJoin(serviceProfiles, eq(plans.serviceProfileId, serviceProfiles.id))
    .where(and(
      eq(userSubscriptions.userId, userId),
      eq(userSubscriptions.status, "active"),
      eq(userSubscriptions.serviceType, "wireless"),
    ))
    .orderBy(desc(userSubscriptions.updatedAt))
    .limit(1);
  return row ?? null;
}

async function runResults(runId: string) {
  return db.select().from(serviceVerificationCaseResults)
    .where(eq(serviceVerificationCaseResults.runId, runId));
}

export const testerServiceVerificationRouter = Router();
testerServiceVerificationRouter.use((req, res, next) => {
  if (getEffectiveRole(req) !== "tester") {
    return res.status(403).json({ message: "Tester access required" });
  }
  next();
});

testerServiceVerificationRouter.get("/", async (req, res) => {
  try {
    const userId = req.user!.id;
    const current = await ownedActiveSubscription(userId);
    if (!current) {
      return res.json({
        hasSubscription: false,
        subscription: null,
        baseline: [],
        catalog: TEST_CATALOG,
        currentRun: null,
        history: [],
        nextStep: "Activate a wireless subscription before starting service checks.",
      });
    }
    const environment = getOxioConfig().environment;
    const [line] = await db.select({
      status: oxioLines.status,
      updatedAt: oxioLines.updatedAt,
    }).from(oxioLines).where(and(
      eq(oxioLines.userId, userId),
      eq(oxioLines.subscriptionId, current.subscription.id),
      eq(oxioLines.oxioEnvironment, environment),
      isNull(oxioLines.archivedAt),
    )).orderBy(desc(oxioLines.updatedAt)).limit(1);
    const lineStatus = String(line?.status ?? "pending").toUpperCase();
    const syncedAt = line?.updatedAt ?? null;
    const stale = Boolean(syncedAt && Date.now() - new Date(syncedAt).getTime() > 24 * 60 * 60_000);
    const lineActivated = ["ACTIVE", "ACTIVATED"].includes(lineStatus);
    const lineState = !line
      ? "unavailable"
      : stale
        ? "stale"
        : lineActivated
          ? "unsupported"
            : ["FAILED", "ERROR", "CANCELLED", "DEACTIVATED"].includes(lineStatus)
              ? "unavailable"
              : "pending";
    const services = buildSubscriberNetworkServices(
      current.plan,
      Array.isArray(current.connectivity) ? current.connectivity as string[] : [],
    ).map((service) => ({
      ...service,
      configured: service.provisioned,
      // The line feed confirms line activation, not feature-level provisioning.
      // Never promote configured plan intent to carrier-confirmed service behavior.
      provisioned: service.provisioned ? null : false,
      state: !service.provisioned
        ? "unavailable"
        : lineActivated && !stale
          ? "device_verification_required"
          : lineState,
      nextStep: !service.provisioned
        ? "This service is disabled in the plan. Ask an administrator to review the plan."
        : lineState === "stale"
          ? "Refresh provisioning data before relying on this baseline."
          : lineState === "unavailable"
            ? "Provisioning could not be confirmed. Contact support before testing."
            : lineActivated
              ? "Feature-level provisioning is not exposed. Complete the guided device check to verify live behavior."
              : "Wait for line activation before completing the guided device check.",
      detailState: service.configuration
        ? "supported"
        : "not_applicable",
    }));
    const runs = await db.select().from(serviceVerificationRuns)
      .where(and(
        eq(serviceVerificationRuns.subscriptionId, current.subscription.id),
        eq(serviceVerificationRuns.testerId, userId),
      ))
      .orderBy(desc(serviceVerificationRuns.updatedAt));
    const serialized = await Promise.all(runs.map(async (run) => serializeRun(run, await runResults(run.id))));
    return res.json({
      hasSubscription: true,
      subscription: {
        id: current.subscription.id,
        status: current.subscription.status,
        planName: current.plan.name,
      },
      provisioning: {
        state: lineState,
        lastCheckedAt: publicDate(syncedAt),
        detailSupported: false,
        detailMessage: lineActivated
          ? "The carrier reports the line as active, but feature-level provisioning details are not exposed."
          : "Feature-level provisioning details are not available for this line state.",
      },
      baseline: services,
      catalog: TEST_CATALOG,
      currentRun: serialized.find((run) => run.status === "in_progress") ?? null,
      history: serialized,
      networkBeta: { href: "/me/network?tab=settings", label: "View staging network beta status" },
    });
  } catch {
    return res.status(503).json({ message: "Service verification data is unavailable" });
  }
});

testerServiceVerificationRouter.post("/runs", async (req, res) => {
  let client: PoolClient | undefined;
  try {
    const userId = req.user!.id;
    const current = await ownedActiveSubscription(userId);
    if (!current) return res.status(409).json({ message: "An active wireless subscription is required" });
    const id = crypto.randomUUID();
    client = await sessionPool.connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `service-verification:${current.subscription.id}:${userId}`,
    ]);
    let run = (await client.query(
      `SELECT id, subscription_id AS "subscriptionId", tester_id AS "testerId",
              status, started_at AS "startedAt", completed_at AS "completedAt",
              updated_at AS "updatedAt"
         FROM service_verification_runs
        WHERE subscription_id = $1 AND tester_id = $2 AND status = 'in_progress'
        ORDER BY updated_at DESC LIMIT 1`,
      [current.subscription.id, userId],
    )).rows[0];
    let wasCreated = false;
    if (!run) {
      run = (await client.query(
        `INSERT INTO service_verification_runs (id, subscription_id, tester_id)
         VALUES ($1, $2, $3)
         RETURNING id, subscription_id AS "subscriptionId", tester_id AS "testerId",
                   status, started_at AS "startedAt", completed_at AS "completedAt",
                   updated_at AS "updatedAt"`,
        [id, current.subscription.id, userId],
      )).rows[0];
      wasCreated = true;
    }
    for (const caseKey of TEST_CASE_KEYS) {
      await client.query(
        `INSERT INTO service_verification_case_results (id, run_id, case_key, status)
         VALUES ($1, $2, $3, 'not_started')
         ON CONFLICT (run_id, case_key) DO NOTHING`,
        [crypto.randomUUID(), run.id, caseKey],
      );
    }
    const results = (await client.query(
      `SELECT id, run_id AS "runId", case_key AS "caseKey", status, notes,
              evidence_reference AS "evidenceReference", tested_at AS "testedAt",
              created_at AS "createdAt", updated_at AS "updatedAt"
         FROM service_verification_case_results WHERE run_id = $1`,
      [run.id],
    )).rows;
    await client.query("COMMIT");
    const created = { run, results, wasCreated };
    return res.status(created.wasCreated ? 201 : 200).json(serializeRun(created.run, created.results));
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("[tester-service-verification] start failed:", error instanceof Error ? error.message : error);
    return res.status(503).json({ message: "A verification run could not be started" });
  } finally {
    client?.release();
  }
});

testerServiceVerificationRouter.patch("/runs/:runId/cases/:caseKey", async (req, res) => {
  let client: PoolClient | undefined;
  try {
    const userId = req.user!.id;
    const caseKey = z.enum(TEST_CASE_KEYS).parse(req.params.caseKey);
    const input = resultSchema.parse(req.body);
    client = await sessionPool.connect();
    await client.query("BEGIN");
    const run = (await client.query(
      `SELECT r.id, r.subscription_id AS "subscriptionId", r.tester_id AS "testerId",
              r.status, r.started_at AS "startedAt", r.completed_at AS "completedAt",
              r.updated_at AS "updatedAt"
         FROM service_verification_runs r
         JOIN user_subscriptions s ON s.id = r.subscription_id
        WHERE r.id = $1 AND r.tester_id = $2 AND s.user_id = $2
        FOR UPDATE`,
      [req.params.runId, userId],
    )).rows[0];
    if (!run) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "Verification run not found" });
    }
    if (run.status !== "in_progress") {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "Completed verification runs cannot be changed" });
    }
    for (const item of TEST_CASE_KEYS) {
      await client.query(
        `INSERT INTO service_verification_case_results (id, run_id, case_key, status)
         VALUES ($1, $2, $3, 'not_started')
         ON CONFLICT (run_id, case_key) DO NOTHING`,
        [crypto.randomUUID(), run.id, item],
      );
    }
    await client.query(
      `UPDATE service_verification_case_results
          SET status = $1, notes = $2, evidence_reference = $3,
              tested_at = CASE WHEN $1 = 'not_started' THEN NULL ELSE NOW() END,
              updated_at = NOW()
        WHERE run_id = $4 AND case_key = $5`,
      [input.status, input.notes || null, input.evidenceReference || null, run.id, caseKey],
    );
    const results = (await client.query(
      `SELECT id, run_id AS "runId", case_key AS "caseKey", status, notes,
              evidence_reference AS "evidenceReference", tested_at AS "testedAt",
              created_at AS "createdAt", updated_at AS "updatedAt"
         FROM service_verification_case_results WHERE run_id = $1`,
      [run.id],
    )).rows;
    const complete = results.length === TEST_CASE_KEYS.length
      && TEST_CASE_KEYS.every((key) => results.some((item: any) => item.caseKey === key && item.status !== "not_started"));
    const saved = (await client.query(
      `UPDATE service_verification_runs
          SET status = $1, completed_at = CASE WHEN $1 = 'completed' THEN NOW() ELSE NULL END,
              updated_at = NOW()
        WHERE id = $2
        RETURNING id, subscription_id AS "subscriptionId", tester_id AS "testerId",
                  status, started_at AS "startedAt", completed_at AS "completedAt",
                  updated_at AS "updatedAt"`,
      [complete ? "completed" : "in_progress", run.id],
    )).rows[0];
    await client.query("COMMIT");
    return res.json(serializeRun(saved, results));
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error instanceof z.ZodError) return res.status(400).json({ message: "Invalid case result" });
    console.error("[tester-service-verification] save failed:", error instanceof Error ? error.message : error);
    return res.status(503).json({ message: "The case result could not be saved" });
  } finally {
    client?.release();
  }
});