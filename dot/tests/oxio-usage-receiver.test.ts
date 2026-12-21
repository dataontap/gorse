import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { after, before, beforeEach, describe, it, type TestContext } from "node:test";
import express from "express";
import {
   mountOxioUsageReceiver, unavailableAutoReloadProvider, unavailableAutoReloadProviderResponse, usageReceiverReadiness, USAGE_BODY_LIMIT,
} from "../server/oxio-usage-receiver";

// Application-owned HTTP fixtures only; NONE of these is an OXIO payload.
const username = "offline-receiver";
const password = "synthetic-only-credential-not-a-secret-123";
const previousPassword = "synthetic-previous-credential-not-a-secret";
const auth = (user = username, pass = password) =>
  `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
const configured = (): NodeJS.ProcessEnv => ({
  OXIO_ENV: "staging",
  OXIO_USAGE_WEBHOOK_STAGING_USERNAME: username,
  OXIO_USAGE_WEBHOOK_STAGING_PASSWORD: password,
});
const productionAlias = (): NodeJS.ProcessEnv => ({
  OXIO_ENV: "production",
  WEBHOOKS_AUTH_USERNAME: username,
  WEBHOOKS_AUTH_PASSWORD: password,
});

describe("OXIO usage ingress is a blocked HTTP perimeter, not a delivery contract", { concurrency: false }, () => {
  let env = configured();
  let base: string;
  let downstream = 0;
  const app = express();
  mountOxioUsageReceiver(app, () => env);
  // Stand-ins for global parsing, session/DB/logging and purchase handlers.
  app.use((_req, res) => { downstream++; res.status(500).end(); });
  const server = app.listen(0, "127.0.0.1");
  before(async () => {
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  after(async () => {
    assert.equal(downstream, 0, "no request may reach database, loggers, fixtures or purchases");
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const post = (body = "{}", authorization = auth(), headers: Record<string, string> = {}) =>
    fetch(`${base}/api/webhooks/oxio/usage`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: authorization, ...headers }, body,
    });
  async function expectStatus(response: Response, status: number) {
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    assert.ok(!body.includes(password));
    assert.ok(!body.includes(username));
    return body;
  }

  it("requires explicit environment and complete dedicated credentials, never management fallback", async () => {
    for (const config of [
      {}, { OXIO_ENV: "staging" },
      { ...configured(), OXIO_ENV: undefined },
      { ...configured(), OXIO_ENV: "invalid" },
      { ...configured(), OXIO_USAGE_WEBHOOK_STAGING_PASSWORD: undefined },
      { ...configured(), OXIO_USAGE_WEBHOOK_STAGING_PASSWORD: "short" },
      { ...configured(), OXIO_USAGE_WEBHOOK_STAGING_USERNAME: "has:colon" },
      { OXIO_ENV: "staging", OXIO_KEY: username, OXIO_AUTH_TOKEN: password, API_BASIC_AUTH_PASSWORD: password },
    ]) {
      env = config;
      await expectStatus(await post(), 503);
      assert.equal(usageReceiverReadiness(env).authenticationConfigured, false);
    }
    env = configured();
  });

  it("rejects absent, wrong, malformed or ambiguous Basic credentials before parsing", async () => {
    for (const authorization of [
      "", "Bearer synthetic", "Basic !!!", auth("wrong"), auth(username, "wrong"),
      auth() + ", " + auth(), "Basic " + Buffer.from(`${username}:${password}`).toString("base64").replace(/=+$/, ""),
    ]) {
      const response = await post("{invalid-private-body", authorization);
      assert.equal(response.headers.get("www-authenticate"), 'Basic realm="oxio-usage", charset="UTF-8"');
      const body = await expectStatus(response, 401);
      assert.ok(!body.includes("invalid-private-body"));
    }
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${base}/api/webhooks/oxio/usage`, {
        method: "POST", headers: ["Host", new URL(base).host, "Authorization", auth(), "Authorization", auth(), "Content-Type", "application/json"],
      }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
      req.on("error", reject);
      req.end("{}");
    });
    assert.equal(status, 401);
  });

  it("uses the complete production-only alias without authorizing receipt or purchases", async () => {
    env = productionAlias();
    assert.equal(usageReceiverReadiness(env).authenticationConfigured, true);
    await expectStatus(await post("{private-invalid-syntax", auth("wrong")), 401);
    await expectStatus(await post("{private-invalid-syntax"), 400);
    const response = JSON.parse(await expectStatus(await post(), 503));
    assert.equal(response.authenticationConfigured, true);
    assert.equal(response.receiptReady, false);
    assert.equal(response.automaticPurchaseReady, false);
    assert.match(response.message, /Basic authentication is configured/);
    assert.match(response.message, /automatic carrier purchases are disabled/);
    assert.equal(downstream, 0);
    env = configured();
  });

  it("rejects partial or invalid aliases and never combines generic/scoped halves", async () => {
    for (const config of [
      { OXIO_ENV: "production", WEBHOOKS_AUTH_USERNAME: username },
      { OXIO_ENV: "production", WEBHOOKS_AUTH_PASSWORD: password },
      { ...productionAlias(), WEBHOOKS_AUTH_USERNAME: "has:colon" },
      { ...productionAlias(), WEBHOOKS_AUTH_PASSWORD: "short" },
      { ...productionAlias(), WEBHOOKS_AUTH_USERNAME: "has space" },
      { ...productionAlias(), WEBHOOKS_AUTH_PASSWORD: `${password} ` },
      { ...productionAlias(), WEBHOOKS_AUTH_PASSWORD: `${password}\u00e9` },
      { OXIO_ENV: "production", OXIO_USAGE_WEBHOOK_PRODUCTION_USERNAME: username, WEBHOOKS_AUTH_PASSWORD: password },
      { OXIO_ENV: "production", OXIO_USAGE_WEBHOOK_PRODUCTION_PASSWORD: password, WEBHOOKS_AUTH_USERNAME: username },
      { ...productionAlias(), OXIO_USAGE_WEBHOOK_PRODUCTION_USERNAME: "" },
      { ...productionAlias(), OXIO_USAGE_WEBHOOK_PRODUCTION_PASSWORD: "short" },
      { ...productionAlias(), OXIO_USAGE_WEBHOOK_PRODUCTION_PREVIOUS_USERNAME: username },
    ]) {
      env = config;
      assert.equal(usageReceiverReadiness(env).authenticationConfigured, false);
      const response = JSON.parse(await expectStatus(await post(), 503));
      assert.equal(response.code, "receiver_not_configured");
      assert.equal(response.receiptReady, false);
      assert.equal(response.automaticPurchaseReady, false);
    }
    env = configured();
  });

  it("keeps scoped current credentials authoritative and supports only scoped previous rotation", async () => {
    env = {
      ...productionAlias(),
      OXIO_USAGE_WEBHOOK_PRODUCTION_USERNAME: "scoped-production",
      OXIO_USAGE_WEBHOOK_PRODUCTION_PASSWORD: previousPassword,
    };
    assert.equal(usageReceiverReadiness(env).authenticationConfigured, true);
    await expectStatus(await post(), 401);
    await expectStatus(await post("{}", auth("scoped-production", previousPassword)), 503);
    env = {
      ...productionAlias(),
      OXIO_USAGE_WEBHOOK_PRODUCTION_PREVIOUS_USERNAME: "previous-production",
      OXIO_USAGE_WEBHOOK_PRODUCTION_PREVIOUS_PASSWORD: previousPassword,
    };
    await expectStatus(await post(), 503);
    await expectStatus(await post("{}", auth("previous-production", previousPassword)), 503);
    env = productionAlias();
    await expectStatus(await post("{}", auth("previous-production", previousPassword)), 401);
    env = configured();
  });

  it("never admits the generic production alias in staging or an unspecified environment", async () => {
    for (const OXIO_ENV of ["staging", undefined, "invalid"]) {
      env = { ...productionAlias(), OXIO_ENV };
      assert.equal(usageReceiverReadiness(env).authenticationConfigured, false);
      await expectStatus(await post(), 503);
    }
    env = {
      ...productionAlias(),
      ...configured(),
      WEBHOOKS_AUTH_USERNAME: "production-generic",
      WEBHOOKS_AUTH_PASSWORD: previousPassword,
    };
    assert.equal(usageReceiverReadiness(env).authenticationConfigured, true);
    await expectStatus(await post("{}", auth("production-generic", previousPassword)), 401);
    await expectStatus(await post(), 503);
    env = configured();
  });

  it("reports truthful sanitized auto-reload unavailability independently of authentication configuration", () => {
    for (const config of [productionAlias(), { OXIO_ENV: "production" }]) {
      const response = unavailableAutoReloadProviderResponse(config);
      const authenticationConfigured = usageReceiverReadiness(config).authenticationConfigured;
      assert.equal(response.authenticationConfigured, authenticationConfigured);
      assert.match(response.message, authenticationConfigured ? /Basic authentication is configured/ : /Basic authentication is not configured/);
      assert.equal(response.providerContract, "unverified");
      assert.equal(response.receiptReady, false);
      assert.equal(response.automaticPurchaseReady, false);
      assert.ok(!JSON.stringify(response).includes(username));
      assert.ok(!JSON.stringify(response).includes(password));
    }
  });

  it("isolates environment credential pairs and supports explicit bounded rotation configuration", async () => {
    env = { ...configured(), OXIO_ENV: "production" };
    await expectStatus(await post(), 503);
    env.OXIO_USAGE_WEBHOOK_PRODUCTION_USERNAME = "production-offline";
    env.OXIO_USAGE_WEBHOOK_PRODUCTION_PASSWORD = previousPassword;
    await expectStatus(await post(), 401);
    await expectStatus(await post("{}", auth("production-offline", previousPassword)), 503);
    env = { ...configured(), OXIO_USAGE_WEBHOOK_STAGING_PREVIOUS_USERNAME: username };
    await expectStatus(await post(), 503); // partial rotation invalidates configuration
    assert.equal(usageReceiverReadiness(env).authenticationConfigured, false);
    env.OXIO_USAGE_WEBHOOK_STAGING_PREVIOUS_PASSWORD = previousPassword;
    await expectStatus(await post("{}", auth(username, previousPassword)), 503);
    await expectStatus(await post(), 503);
    assert.equal(usageReceiverReadiness(env).authenticationConfigured, true);
    env = configured(); // revoked old pair must stop authenticating immediately
    await expectStatus(await post("{}", auth(username, previousPassword)), 401);
  });

  it("never ACKs even with credentials and fixture/live-sounding flags", async () => {
    env = { ...configured(), AUTO_RELOAD_FIXTURES: "true", AUTO_RELOAD_ENABLED: "true", OXIO_USAGE_WEBHOOK_ENABLED: "true" };
    const response = JSON.parse(await expectStatus(await post(), 503));
    assert.equal(response.authenticationConfigured, true);
    assert.equal(response.providerContract, "unverified");
    assert.equal(response.receiptReady, false);
    assert.equal(response.automaticPurchaseReady, false);
    assert.deepEqual(usageReceiverReadiness(env), {
      authenticationConfigured: true, providerContract: "unverified", receiptReady: false,
      diagnosticOnly: false, observationEnabled: false, observationExpiresAt: null,
      automaticPurchaseReady: false, durableReceipts: "not_enabled",
      blocker: "Provider payload, scope, stable identity and acknowledgement evidence required",
    });
    env = configured();
  });

  it("only allows POST, including case/trailing-slash/versioned aliases", async () => {
    for (const path of ["/api/webhooks/oxio/usage", "/API/WEBHOOKS/OXIO/USAGE/", "/api/v1/webhooks/oxio/usage"]) {
      for (const method of ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"]) {
        const response = await fetch(`${base}${path}`, { method });
        assert.equal(response.headers.get("allow"), "POST");
        await expectStatus(response, 405);
      }
      await expectStatus(await fetch(`${base}${path}?untrusted=not-retained`, {
        method: "POST", headers: { Authorization: auth(), "Content-Type": "application/json" }, body: "{}",
      }), 503);
    }
  });

  it("bounds bodies and rejects malformed JSON, unsupported encoding and invalid UTF-8 without echoing input", async () => {
    await expectStatus(await post("{sensitive-synthetic"), 400);
    await expectStatus(await post(""), 400);
    await expectStatus(await post("{}", auth(), { "Content-Type": "text/plain" }), 415);
    await expectStatus(await post("{}", auth(), { "Content-Encoding": "gzip" }), 415);
    await expectStatus(await post(`"${"x".repeat(USAGE_BODY_LIMIT - 2)}"`), 503);
    await expectStatus(await post(`"${"x".repeat(USAGE_BODY_LIMIT - 1)}"`), 413);
    await expectStatus(await fetch(`${base}/api/webhooks/oxio/usage`, {
      method: "POST", headers: { Authorization: auth(), "Content-Type": "application/json" },
      body: Buffer.from([0x22, 0xff, 0x22]),
    }), 400);
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${base}/api/webhooks/oxio/usage`, {
        method: "POST", headers: { Authorization: auth(), "Content-Type": "application/json" },
      }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode!)); });
      req.on("error", reject);
      req.write('"'); req.write("x".repeat(USAGE_BODY_LIMIT)); req.end('"');
    });
    assert.equal(status, 413, "chunked requests cannot bypass the body bound");
  });

  it("times out an incomplete authenticated body without waiting indefinitely", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${base}/api/webhooks/oxio/usage`, {
        method: "POST", headers: { Authorization: auth(), "Content-Type": "application/json" },
      }, (res) => {
        res.resume();
        res.on("end", () => { resolve(res.statusCode!); req.destroy(); });
      });
      req.on("error", reject);
      req.write("{");
    });
    assert.equal(status, 408);
  });

  it("rejects unknown/cross-scope, repeated, concurrent and reordered input without persistence or purchase authority", async () => {
    const unverifiedInputs = [
      { lineId: "unknown", brandId: "other-brand", environment: "production", eventId: "repeat" },
      { lineId: "claimed-owned", brandId: "claimed-brand", environment: "staging", sequence: 2 },
      { lineId: "claimed-owned", brandId: "claimed-brand", environment: "staging", sequence: 1 },
      { deliveryKey: "fixture", lineKey: "fixture", sequence: 1, remainingPercent: 20 },
    ];
    const responses = await Promise.all(Array.from({ length: 20 }, (_, i) =>
      post(JSON.stringify(unverifiedInputs[i % unverifiedInputs.length]))));
    for (const response of responses) await expectStatus(response, 503);
    assert.equal(downstream, 0);
    // Deliberately NOT a deduplication/ownership/durable ACK test: unsupported
    // events have no accepted identity and are all rejected.
  });

  it("keeps ingress before parser/session/DB/logging and has no processing dependency", () => {
    const index = readFileSync("server/index.ts", "utf8");
    const mount = index.indexOf("mountOxioUsageReceiver(app,");
    assert.ok(index.indexOf("app.use(recoveryModeRequestGate)") < mount);
    for (const later of ["app.use(databaseAvailability.middleware)", "return express.json(", "app.use(sessionMiddleware)", "app.use(apiLogger)"]) {
      assert.ok(mount > 0 && mount < index.indexOf(later), later);
    }
    const receiver = readFileSync("server/oxio-usage-receiver.ts", "utf8");
    const imports = receiver.split("\n").filter((line) => /^import /.test(line));
    assert.equal(imports.length, 2);
    assert.ok(imports.every((line) => /from "(express|node:crypto)"/.test(line)));
  });
});

describe("temporary OXIO receive-only diagnostics, not durable receipt or processing", { concurrency: false }, () => {
  let time = Date.parse("2034-01-01T00:00:00.000Z");
  let clockValues: number[] = [];
  let env: NodeJS.ProcessEnv;
  let envReads = 0;
  let changeEnvOnCompletion: (() => void) | null = null;
  let base: string;
  let downstream = 0;
  const observing = (): NodeJS.ProcessEnv => ({
    ...productionAlias(),
    OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL: new Date(time + 3_600_000).toISOString(),
  });
  const app = express();
  mountOxioUsageReceiver(app, () => {
    envReads++;
    if (envReads === 2) changeEnvOnCompletion?.();
    return env;
  }, () => clockValues.shift() ?? time);
  app.use((_req, res) => { downstream++; res.status(500).end(); });
  const server = app.listen(0, "127.0.0.1");
  before(async () => {
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  beforeEach(() => {
    time += 120_000; // Independent synthetic log windows, never real credentials.
    env = observing();
    envReads = 0;
    changeEnvOnCompletion = null;
    clockValues = [];
  });
  after(async () => {
    assert.equal(downstream, 0, "diagnostic requests never reach purchases, DB, loggers or global parsers");
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const post = (body = "{}", authorization = auth(), headers: Record<string, string> = {}, path = "/api/webhooks/oxio/usage") =>
    fetch(`${base}${path}`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: authorization, ...headers }, body,
    });
  const capture = (t: TestContext) => {
    const logs: string[] = [];
    t.mock.method(console, "info", (...args: unknown[]) => {
      assert.equal(args.length, 1);
      logs.push(String(args[0]));
    });
    return logs;
  };
  const metadata = (line: string) => {
    assert.ok(line.startsWith("[oxio-usage-observation] "));
    return JSON.parse(line.slice("[oxio-usage-observation] ".length));
  };

  it("observes authenticated production JSON on both aliases with a diagnostic-only 200", async (t) => {
    const logs = capture(t);
    for (const path of ["/api/webhooks/oxio/usage", "/api/v1/webhooks/oxio/usage"]) {
      const response = await post("{}", auth(), {}, path);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), {
        code: "diagnostic_observed", processed: false, receiptReady: false, automaticPurchaseReady: false,
      });
    }
    assert.equal(logs.length, 2);
    assert.deepEqual(metadata(logs[0]), {
      timestamp: new Date(time).toISOString(), environment: "production",
      classification: "diagnostic_observed", bodyBytes: 2, jsonRootKind: "object",
    });
    const readiness = usageReceiverReadiness(env, time);
    assert.equal(readiness.authenticationConfigured, true);
    assert.equal(readiness.diagnosticOnly, true);
    assert.equal(readiness.observationEnabled, true);
    assert.equal(readiness.observationExpiresAt, env.OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL);
    assert.equal(readiness.receiptReady, false);
    assert.equal(readiness.automaticPurchaseReady, false);
    assert.equal(readiness.providerContract, "unverified");
    assert.equal(readiness.durableReceipts, "not_enabled");
    assert.equal(downstream, 0);
  });

  it("never logs payload values, field names, identifiers, credentials or request metadata", async (t) => {
    const logs = capture(t);
    const privateBody = JSON.stringify({
      private_field_name: "synthetic-person@example.invalid",
      lineId: "synthetic-line-123", brandId: "synthetic-brand-123",
      credentials: password, nested: { username, sample: "\n[forged-log] private" },
    });
    const response = await post(privateBody, auth(), {
      "User-Agent": "private-agent", "X-Forwarded-For": "192.0.2.23",
    }, "/api/webhooks/oxio/usage?privateQuery=synthetic-private");
    assert.equal(response.status, 200);
    assert.equal(logs.length, 1);
    assert.equal(metadata(logs[0]).bodyBytes, Buffer.byteLength(privateBody));
    assert.deepEqual(Object.keys(metadata(logs[0])).sort(),
      ["timestamp", "environment", "classification", "bodyBytes", "jsonRootKind"].sort());
    const output = logs.join("\n") + await response.text();
    for (const forbidden of [
      "private_field_name", "synthetic-person", "lineId", "brandId", "synthetic-line",
      "synthetic-brand", "credentials", password, username, auth(), "private-agent",
      "192.0.2.23", "privateQuery", "synthetic-private", "forged-log",
    ]) assert.ok(!output.includes(forbidden), forbidden);
  });

  it("reports only a fixed root-kind enum even for scalar and array JSON", async (t) => {
    const logs = capture(t);
    const inputs = [["[]", "array"], ['"private-scalar"', "string"], ["123", "number"], ["true", "boolean"], ["null", "null"]];
    for (const [body, kind] of inputs) {
      assert.equal((await post(body)).status, 200);
      assert.equal(metadata(logs.at(-1)!).jsonRootKind, kind);
    }
    assert.ok(!logs.join("").includes("private-scalar"));
  });

  it("retains mandatory valid Basic auth before parsing or observation logging", async (t) => {
    const logs = capture(t);
    for (const authorization of ["", "Bearer synthetic", "Basic !!!", auth("wrong"), auth(username, "wrong")]) {
      const response = await post("{private-malformed", authorization);
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("www-authenticate"), 'Basic realm="oxio-usage", charset="UTF-8"');
    }
    env.WEBHOOKS_AUTH_PASSWORD = "short";
    assert.equal((await post()).status, 503);
    assert.equal(usageReceiverReadiness(env, time).observationEnabled, false);
    assert.equal(logs.length, 0);
  });

  it("does not relax malformed, UTF-8, content, method or body-limit controls", async (t) => {
    const logs = capture(t);
    assert.equal((await post("{private-malformed")).status, 400);
    assert.equal((await post("")).status, 400);
    assert.equal((await post("{}", auth(), { "Content-Type": "text/plain" })).status, 415);
    assert.equal((await post("{}", auth(), { "Content-Encoding": "gzip" })).status, 415);
    assert.equal((await post(`"${"x".repeat(USAGE_BODY_LIMIT - 1)}"`)).status, 413);
    assert.equal((await fetch(`${base}/api/webhooks/oxio/usage`, {
      method: "POST", headers: { Authorization: auth(), "Content-Type": "application/json" },
      body: Buffer.from([0x22, 0xff, 0x22]),
    })).status, 400);
    assert.equal((await fetch(`${base}/api/webhooks/oxio/usage`)).status, 405);
    assert.equal(logs.length, 0);
    assert.equal((await post(`"${"x".repeat(USAGE_BODY_LIMIT - 2)}"`)).status, 200);
    assert.equal(metadata(logs[0]).bodyBytes, USAGE_BODY_LIMIT);
  });

  it("keeps missing, invalid, expired and non-production modes OFF with 503", async (t) => {
    const logs = capture(t);
    for (const deadline of [
      undefined, "", "true", "24h", "2034-01-01", "2034-02-30T00:00:00.000Z",
      "2034-01-01T01:00:00", "9999-99-99T99:99:99.000Z",
      new Date(time - 1).toISOString(), new Date(time).toISOString(),
    ]) {
      env = { ...productionAlias(), OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL: deadline };
      assert.equal((await post()).status, 503);
      assert.equal(usageReceiverReadiness(env, time).observationEnabled, false);
    }
    env = { ...configured(), OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL: new Date(time + 60_000).toISOString() };
    assert.equal((await post()).status, 503);
    assert.equal(usageReceiverReadiness(env, time).observationEnabled, false);
    assert.equal(logs.length, 0);
  });

  it("rechecks expiry after parsing and never enables requests already in progress", async (t) => {
    const logs = capture(t);
    const deadline = Date.parse(env.OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL!);
    clockValues = [time, deadline];
    assert.equal((await post()).status, 503, "expiry exactly at completion fails closed");
    envReads = 0;
    env = productionAlias();
    changeEnvOnCompletion = () => { env.OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL = new Date(time + 60_000).toISOString(); };
    assert.equal((await post()).status, 503, "activating during body arrival cannot retroactively authorize observation");
    envReads = 0;
    env = observing();
    changeEnvOnCompletion = () => { delete env.OXIO_USAGE_WEBHOOK_OBSERVE_UNTIL; };
    assert.equal((await post()).status, 503, "disabling before completion stops observation");
    envReads = 0;
    env = observing();
    changeEnvOnCompletion = () => { env.WEBHOOKS_AUTH_PASSWORD = previousPassword; };
    assert.equal((await post()).status, 503, "revoked credentials cannot finish diagnostic observation");
    assert.equal(logs.length, 0);
  });

  it("caps logs at 100 observations plus one suppression notice per process window, without changing responses", async (t) => {
    const logs = capture(t);
    const responses = await Promise.all(Array.from({ length: 110 }, () => post()));
    for (const response of responses) assert.equal(response.status, 200);
    assert.equal(logs.length, 101);
    assert.equal(logs.filter((line) => metadata(line).classification === "diagnostic_observed").length, 100);
    assert.deepEqual(metadata(logs[100]), {
      timestamp: new Date(time).toISOString(), environment: "production",
      classification: "diagnostic_logs_suppressed", suppressedCount: 1,
    });
    time += 60_000;
    assert.equal((await post()).status, 200);
    assert.equal(logs.length, 102);
    assert.equal(metadata(logs[101]).classification, "diagnostic_observed");
  });
  it("does not bridge environments during body handling even with identical credentials", async (t) => {
    const logs = capture(t);
    changeEnvOnCompletion = () => {
      env.OXIO_ENV = "staging";
      env.OXIO_USAGE_WEBHOOK_STAGING_USERNAME = username;
      env.OXIO_USAGE_WEBHOOK_STAGING_PASSWORD = password;
    };
    const response = await post();
    assert.equal(response.status, 503);
    assert.equal((await response.json() as any).code, "receiver_environment_changed");
    assert.equal(logs.length, 0);
  });

  it("does not enable the separate auto-reload provider handler", (t) => {
    const logs = capture(t);
    let status = 0;
    let result: ReturnType<typeof unavailableAutoReloadProviderResponse> | undefined;
    const response = {
      status(value: number) { status = value; return this; },
      json(value: ReturnType<typeof unavailableAutoReloadProviderResponse>) { result = value; return this; },
    };
    const originalEnv = process.env;
    try {
      process.env = observing(); // Never use workspace secrets in this handler test.
      unavailableAutoReloadProvider({} as Parameters<typeof unavailableAutoReloadProvider>[0],
        response as unknown as Parameters<typeof unavailableAutoReloadProvider>[1]);
    } finally {
      process.env = originalEnv;
    }
    assert.equal(status, 503);
    assert.equal(result!.receiptReady, false);
    assert.equal(result!.automaticPurchaseReady, false);
    assert.equal(logs.length, 0);
  });
});