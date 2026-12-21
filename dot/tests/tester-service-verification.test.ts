import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { sessionPool } from "../shared/db";
import { buildSubscriberNetworkServices } from "../server/subscriber-network-services";
import {
  TEST_CATALOG,
  TEST_CASE_KEYS,
  TEST_CASE_STATUSES,
  testerServiceVerificationRouter,
} from "../server/tester-service-verification";
import { getOxioConfig } from "../server/oxio-client";

describe("Tester service verification projection", () => {
  it("projects detailed voicemail and Wi-Fi calling configuration without credentials", () => {
    const services = buildSubscriberNetworkServices({
      generalDataAmount: 20,
      voiceType: "Unlimited",
      smsType: "Unlimited",
      enableHotspot: true,
      enableWifiCalling: true,
      enableVoicemail: true,
      voicemailStorageDuration: 14,
      voicemailMaxDuration: 120,
      voicemailTranscription: true,
      voicemailNotification: true,
      voicemailApplyInRoaming: false,
      roamingType: "RoamLikeHome",
      require911Address: true,
      restrictServiceInRoamCountries: true,
    }, ["LTE", "5G"]);

    assert.deepEqual(
      services.find((service) => service.key === "voicemail")?.configuration,
      {
        storageDays: 14,
        maximumMessageSeconds: 120,
        transcription: true,
        notifications: true,
        availableWhileRoaming: false,
      },
    );
    assert.deepEqual(
      services.find((service) => service.key === "wifiCalling")?.configuration,
      { requires911Address: true, restrictedWhileRoaming: true },
    );
    assert.equal(JSON.stringify(services).match(/msisdn|iccid|imsi|activation.?code/i), null);
  });

  it("defines only the first-release guided cases and explicit outcomes", () => {
    assert.deepEqual(TEST_CASE_KEYS, ["voicemail", "wifi_calling"]);
    assert.deepEqual(TEST_CASE_STATUSES, ["not_started", "passed", "failed", "blocked"]);
    assert.equal(TEST_CATALOG[0].steps.length, 4);
    assert.equal(TEST_CATALOG[1].steps.length, 4);
    for (const item of TEST_CATALOG) {
      assert.ok(item.prerequisites.length > 0);
      assert.ok(item.steps.every((step) => step.instruction && step.expected && step.why));
    }
  });
});

describe("Tester service verification isolation and persistence contracts", () => {
  const routes = readFileSync(new URL("../server/tester-service-verification.ts", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../client/src/components/SubscriberLayout.tsx", import.meta.url), "utf8");
  const app = readFileSync(new URL("../client/src/App.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../client/src/pages/me-service-tests.tsx", import.meta.url), "utf8");
  const migration = readFileSync(new URL("../migrations/0021_tester_service_verification.sql", import.meta.url), "utf8");
  const startup = readFileSync(new URL("../server/index.ts", import.meta.url), "utf8");

  it("gates every API and client entry by effective Tester role", () => {
    assert.match(routes, /getEffectiveRole\(req\) !== "tester"/);
    assert.match(layout, /viewAsRole \?\? user\?\.role/);
    assert.match(layout, /isTester \? \[\{ href: "\/me\/service-tests"/);
    assert.match(app, /<TesterRoute>[\s\S]*<MeServiceTests \/>/);
  });

  it("scopes reads and writes to the tester and their subscription", () => {
    assert.match(routes, /eq\(serviceVerificationRuns\.testerId, userId\)/);
    assert.match(routes, /eq\(userSubscriptions\.userId, userId\)/);
    assert.match(routes, /Completed verification runs cannot be changed/);
    assert.match(routes, /z\.enum\(TEST_CASE_KEYS\)/);
    assert.match(routes, /FOR UPDATE/);
    assert.match(routes, /pg_advisory_xact_lock/);
    assert.match(routes, /results\.length === TEST_CASE_KEYS\.length/);
    assert.match(migration, /UNIQUE \(run_id, case_key\)/);
    assert.match(migration, /service_verification_runs_one_active_uniq/);
    assert.match(migration, /REFERENCES user_subscriptions\(id\) ON DELETE CASCADE/);
    assert.match(startup, /"service_verification_runs"/);
    assert.match(startup, /"service_verification_case_results"/);
    assert.match(startup, /service_verification_runs_one_active_uniq/);
    assert.match(startup, /service_verification_case_results_case_key_chk/);
  });

  it("keeps sensitive identifiers out of API and UI contracts", () => {
    const publicSource = `${routes}\n${page}`;
    assert.doesNotMatch(publicSource, /[.](msisdn|iccid|imsi|activationCode)\b/);
    assert.match(page, /sensitive line identifiers are never shown/);
    assert.match(page, /passed", "failed", "blocked"/);
    assert.match(page, /Evidence reference/);
    assert.match(page, /Current run progress/);
    assert.match(page, /Manually verified/);
    assert.match(page, /<RadioGroup/);
    assert.match(page, /Staging network evidence/);
  });
});

describe("Tester service verification API lifecycle", () => {
  const testerId = randomUUID();
  const otherTesterId = randomUUID();
  const emailSuffix = randomUUID();
  let subscriptionId: number;
  let lineRowId: string;
  let server: import("node:http").Server;
  let baseUrl = "";

  async function request(path: string, options: {
    method?: string;
    userId?: string;
    role?: string;
    body?: unknown;
  } = {}) {
    return fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers: {
        "connection": "close",
        "x-test-user-id": options.userId ?? testerId,
        "x-test-role": options.role ?? "tester",
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  }

  before(async () => {
    const client = await sessionPool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO users (id, email, name, role, enabled)
         VALUES ($1, $2, 'Verification Tester', 'tester', true),
                ($3, $4, 'Other Verification Tester', 'tester', true)`,
        [
          testerId,
          `verification-${emailSuffix}@example.test`,
          otherTesterId,
          `verification-other-${emailSuffix}@example.test`,
        ],
      );
      const plan = (await client.query(`SELECT id FROM plans ORDER BY created_at ASC LIMIT 1`)).rows[0];
      assert.ok(plan?.id, "a seeded plan is required for verification API tests");
      subscriptionId = (await client.query(
        `INSERT INTO user_subscriptions (user_id, plan_id, status, service_type, updated_at)
         VALUES ($1, $2, 'active', 'wireless', NOW()) RETURNING id`,
        [testerId, plan.id],
      )).rows[0].id;
      lineRowId = randomUUID();
      await client.query(
        `INSERT INTO oxio_lines
           (id, user_id, subscription_id, oxio_end_user_id, line_id, country_code,
            oxio_environment, status, plan_id, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'US', $6, 'ACTIVATED', 'verification-provider-plan', NOW())`,
        [
          lineRowId,
          testerId,
          subscriptionId,
          `verification-end-${randomUUID()}`,
          `verification-line-${randomUUID()}`,
          getOxioConfig().environment,
        ],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).user = {
        id: req.header("x-test-user-id") ?? testerId,
        role: req.header("x-test-role") ?? "tester",
      };
      (req as any).session = {};
      next();
    });
    app.use("/", testerServiceVerificationRouter);
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    server?.closeAllConnections?.();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const client = await sessionPool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM oxio_lines WHERE id = $1`, [lineRowId]);
      await client.query(`DELETE FROM user_subscriptions WHERE id = $1`, [subscriptionId]);
      await client.query(`DELETE FROM users WHERE id = ANY($1::varchar[])`, [[testerId, otherTesterId]]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  it("enforces role, ownership, concurrent resume, and persisted completion", async () => {
    assert.equal((await request("/", { role: "user" })).status, 403);

    const baselineResponse = await request("/");
    assert.equal(baselineResponse.status, 200);
    const baseline = await baselineResponse.json();
    assert.equal(baseline.hasSubscription, true);
    assert.equal(baseline.provisioning.state, "unsupported");
    assert.equal(baseline.provisioning.detailSupported, false);
    assert.ok(baseline.baseline.filter((service: any) => service.configured).every((service: any) => service.provisioned === null));
    assert.ok(baseline.baseline.filter((service: any) => service.configured).every((service: any) => service.state === "device_verification_required"));
    assert.equal(baseline.baseline.length, 9);
    assert.equal(/msisdn|iccid|imsi|activationCode/i.test(JSON.stringify(baseline)), false);

    await sessionPool.query(`UPDATE oxio_lines SET plan_id = NULL WHERE id = $1`, [lineRowId]);
    const emptyLinePlanBaseline = await (await request("/")).json();
    assert.equal(emptyLinePlanBaseline.provisioning.state, "unsupported");
    assert.ok(emptyLinePlanBaseline.baseline.filter((service: any) => service.configured).every((service: any) => service.provisioned === null));

    const starts = await Promise.all([
      request("/runs", { method: "POST", body: {} }),
      request("/runs", { method: "POST", body: {} }),
    ]);
    assert.deepEqual(starts.map((response) => response.status).sort(), [200, 201]);
    const runIds = await Promise.all(starts.map(async (response) => (await response.json()).id));
    assert.equal(new Set(runIds).size, 1);
    const runId = runIds[0];

    assert.equal((await request(`/runs/${runId}/cases/voicemail`, {
      method: "PATCH",
      userId: otherTesterId,
      body: { status: "passed" },
    })).status, 404);

    assert.equal((await request(`/runs/${runId}/cases/voicemail`, {
      method: "PATCH",
      body: { status: "passed", notes: "Persisted voicemail note", evidenceReference: "test-evidence" },
    })).status, 200);
    const completionResponse = await request(`/runs/${runId}/cases/wifi_calling`, {
      method: "PATCH",
      body: { status: "blocked", notes: "Device setting unavailable" },
    });
    assert.equal(completionResponse.status, 200);
    const completed = await completionResponse.json();
    assert.equal(completed.status, "completed");

    const reloaded = await (await request("/")).json();
    const persisted = reloaded.history.find((run: any) => run.id === runId);
    assert.equal(persisted.status, "completed");
    assert.deepEqual(
      persisted.results.map((result: any) => [result.caseKey, result.status]).sort(),
      [["voicemail", "passed"], ["wifi_calling", "blocked"]],
    );
    assert.equal(persisted.results.find((result: any) => result.caseKey === "voicemail").notes, "Persisted voicemail note");
  });
});