import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  evaluateTesterNetworkBetaPolicy,
  toTesterNetworkBetaStatus,
} from "../server/tester-network-beta";

const openPolicy = {
  effectiveRole: "tester",
  cohort: "direct_tester" as const,
  globalEnabled: true,
  globalKillSwitch: false,
  environment: "staging",
  brandPresent: true,
  brandEnabled: true,
  rolloutStage: "beta",
  allowedCohorts: ["direct_tester"],
  allowedOperations: ["suspend", "resume"],
  healthy: true,
};

describe("Tester network beta policy", () => {
  it("opens only when every server gate is open", () => {
    assert.deepEqual(evaluateTesterNetworkBetaPolicy(openPolicy), {
      eligible: true,
      actionsAllowed: true,
      allowedOperations: ["suspend", "resume"],
      reason: null,
    });
    for (const input of [
      { effectiveRole: "user" },
      { globalEnabled: false },
      { globalKillSwitch: true },
      { environment: "production" },
      { brandPresent: false },
      { targetPresent: false },
      { brandEnabled: false },
      { allowedCohorts: [] },
      { allowedOperations: ["delete_line"] },
      { healthy: false },
    ]) {
      assert.equal(evaluateTesterNetworkBetaPolicy({ ...openPolicy, ...input }).actionsAllowed, false);
    }
  });

  it("supports admin/owner Tester preview only as the effective Tester role and preview cohort", () => {
    assert.equal(evaluateTesterNetworkBetaPolicy({
      ...openPolicy,
      cohort: "staff_preview",
      allowedCohorts: ["staff_preview"],
    }).eligible, true);
    assert.equal(evaluateTesterNetworkBetaPolicy({
      ...openPolicy,
      effectiveRole: "owner",
      cohort: "staff_preview",
      allowedCohorts: ["staff_preview"],
    }).eligible, false);
  });
});

describe("Tester network beta source contract", () => {
  it("returns pending as pending and exposes no provider identifiers", () => {
    const value = toTesterNetworkBetaStatus({
      id: "local-order",
      orderType: "SUSPEND",
      status: "pending",
      requestedState: { lifecycleState: "suspended" },
      confirmedState: {},
      failureCode: null,
      lastPolledAt: null,
      submittedAt: null,
      updatedAt: new Date("2025-01-01T00:00:00.000Z"),
    }, { fresh: true, lastCheckedAt: new Date("2025-01-01T00:00:00.000Z") });
    assert.equal(value.order?.pending, true);
    assert.equal(value.order?.state, "pending");
    assert.deepEqual(value.confirmedState, {});
    assert.equal(JSON.stringify(value).includes("external"), false);
    assert.deepEqual(value.source, {
      name: "boss",
      freshness: "fresh",
      lastCheckedAt: "2025-01-01T00:00:00.000Z",
    });
  });
});

describe("Tester network beta BOSS submission contracts", () => {
  const repository = readFileSync(new URL("../server/boss-repository.ts", import.meta.url), "utf8");
  const routes = readFileSync(new URL("../server/routes-boss.ts", import.meta.url), "utf8");

  it("submits canonical staging TMF641 suspend/resume orders from a confirmed owned item", () => {
    assert.match(repository, /submitTesterNetworkBetaAction/);
    assert.match(repository, /responsePayload: bossServiceOrders\.responsePayload/);
    assert.match(repository, /eq\(bossServiceOrders\.userId, input\.userId\)/);
    assert.match(repository, /eq\(bossServiceOrders\.status, "confirmed"\)/);
    assert.match(repository, /id: target\.serviceId/);
    assert.match(repository, /bossServiceOrderCreateSchema\.parse/);
    assert.match(repository, /orderType = input\.operation === "suspend" \? "SUSPEND" : "RESUME"/);
    assert.match(repository, /bossServiceOrderSchema\.parse\(response\.data\)/);
    assert.match(repository, /failureCode: "SUBMISSION_UNKNOWN"/);
    assert.match(repository, /serviceIds\.length !== 1/);
    assert.match(repository, /confirmed BOSS service state is stale/);
    assert.match(repository, /pg_advisory_xact_lock/);
    assert.match(repository, /\.for\("update"\)/);
    assert.match(repository, /Tester network beta was disabled before submission/);
    assert.match(repository, /requestPayload: payload/);
    assert.match(repository, /eq\(bossServiceOrders\.failureCode, "SUBMISSION_UNKNOWN"\)/);
    assert.match(repository, /bossServiceOrderCreateSchema\.parse\(order\.requestPayload\)/);
    assert.match(repository, /RETRY_BLOCKED_BY_BETA_GATE/);
    assert.match(repository, /Ambiguous Tester beta submission retry blocked by current safety gates/);
    assert.match(repository, /payloadExternalBrandId !== currentConfig\.externalBrandId/);
    assert.doesNotMatch(repository, /TESTER_BETA_SUSPEND|TESTER_BETA_RESUME/);
  });

  it("keeps beta controls admin-gated and config-sanitized", () => {
    assert.match(routes, /get\("\/tester-network-beta", requireAdmin/);
    assert.match(routes, /patch\("\/tester-network-beta\/:brandId", requireAdmin/);
    assert.match(routes, /emergencyDisable/);
    assert.match(routes, /sanitizedTesterBetaConfig/);
    assert.match(routes, /tester_network_beta_config_updated/);
    assert.match(routes, /healthy: current\.healthy/);
  });
});