import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import { mountOxioUsageReceiver } from "../server/oxio-usage-receiver";

// Transcribed screenshot shape; identifiers replaced. Never send live requests.
const fixture = () => JSON.parse(readFileSync("docs/examples/oxio-portal-usage-test.json", "utf8"));
const username = "offline-portal";
const password = "offline-only-portal-password-not-a-secret";
const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
describe("authenticated OXIO portal samples cannot become purchase cues", { concurrency: false }, () => {
  let env: NodeJS.ProcessEnv;
  let base: string;
  let observerCalls = 0;
  let observerResult = false;
  let reads = 0;
  let revoke = false;
  let now = Date.parse("2035-01-01T00:00:00Z");
  const app = express();
  mountOxioUsageReceiver(app, () => {
    if (++reads === 2 && revoke) env.WEBHOOKS_AUTH_PASSWORD = "revoked-offline-credential-not-a-secret";
    return env;
  }, () => now, async () => { observerCalls++; return observerResult; });
  app.use((_req, res) => res.status(599).end());
  const server = app.listen(0, "127.0.0.1");
  before(async () => {
    if (!server.listening) await new Promise<void>(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  beforeEach(() => {
    env = { OXIO_ENV: "production", WEBHOOKS_AUTH_USERNAME: username, WEBHOOKS_AUTH_PASSWORD: password,
      OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL: "2026-10-02T08:56:21.854Z" };
    observerCalls = 0; observerResult = false; reads = 0; revoke = false; now += 120_000;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const post = (body = fixture(), auth = authorization, path = "/api/webhooks/oxio/usage",
    contentType = "application/json") => {
    reads = 0;
    return fetch(`${base}${path}`, { method: "POST",
      headers: { Authorization: auth, "Content-Type": contentType }, body: JSON.stringify(body) });
  };
  it("acknowledges both aliases outside the expired diagnostic window without calling the live observer", async () => {
    observerResult = true; // Even an observer that would queue everything is bypassed.
    for (const path of ["/api/webhooks/oxio/usage", "/api/v1/webhooks/oxio/usage"]) {
      const response = await post(fixture(), authorization, path);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), {
        code: "portal_test_received", test: true, processed: false, stored: false,
        receiptReady: false, automaticPurchaseReady: false,
      });
    }
    assert.equal(observerCalls, 0);
  });
  it("requires authentication, configuration, JSON bounds and completion-time credentials", async () => {
    assert.equal((await post(fixture(), "Basic invalid")).status, 401);
    assert.equal((await post(fixture(), authorization, undefined, "text/plain")).status, 415);
    assert.equal((await post({ ...fixture(), huge: "x".repeat(17000) })).status, 413);
    revoke = true;
    assert.equal((await post()).status, 503);
    revoke = false; env = {};
    assert.equal((await post()).status, 503);
    assert.equal(observerCalls, 0);
  });
  it("does not acknowledge nonzero IDs, unknown variants, or malformed samples as portal tests", async () => {
    const mutations = [
      (p: any) => { p.eventId = "55555555-5555-4555-8555-555555555555"; },
      (p: any) => { p.extra = true; },
      (p: any) => { delete p.eventPayload.ownerId; },
      (p: any) => { p.eventPayload.percentCapacityThreshold = "90"; },
      (p: any) => { p.eventPayload.plan.planDisplayName = "Real plan"; },
      (p: any) => { p.eventPayload.usageTrigger = {}; },
    ];
    for (const mutate of mutations) {
      const payload = fixture(); mutate(payload);
      assert.equal((await post(payload)).status, 503);
    }
    assert.equal(observerCalls, mutations.length);
  });
  it("preserves the separately gated live observer's 202 response", async () => {
    observerResult = true;
    const payload = fixture(); payload.eventId = "55555555-5555-4555-8555-555555555555";
    const response = await post(payload);
    assert.equal(response.status, 202);
    assert.equal((await response.json()).code, "scoped_live_reload_wakeup_queued");
    assert.equal(observerCalls, 1);
  });
  it("logs only bounded arrival metadata, never body identifiers or credentials", async () => {
    const logs: string[] = [];
    const original = console.info;
    console.info = value => logs.push(String(value));
    try {
      for (let i = 0; i < 102; i++) assert.equal((await post()).status, 200);
    } finally { console.info = original; }
    assert.equal(logs.length, 101);
    const first = JSON.parse(logs[0].slice(logs[0].indexOf("{")));
    assert.deepEqual(Object.keys(first).sort(), ["timestamp", "environment", "classification", "bodyBytes", "jsonRootKind"].sort());
    assert.equal(first.classification, "portal_test_received");
    assert.equal(first.environment, "production");
    for (const value of [username, password, fixture().eventPayload.ownerId, "eventPayload", "Plan for testing"]) {
      assert.ok(!logs.join("\n").includes(value));
    }
    assert.match(logs[100], /diagnostic_logs_suppressed/);
    assert.equal(observerCalls, 0);
  });
});
