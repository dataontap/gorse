import assert from "node:assert/strict";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import express from "express";
import {
  isRecoveryMode,
  shouldSkipAutomaticJobs,
  isRecoveryRequestAllowed,
  isDevTestLoginAllowed,
  recoveryModeRequestGate,
} from "../server/recovery-mode";

describe("APP_RECOVERY_MODE safeguards", () => {
  it("is opt-in only when the value is exactly 1", () => {
    assert.equal(isRecoveryMode({}), false);
    assert.equal(isRecoveryMode({ APP_RECOVERY_MODE: "0" }), false);
    assert.equal(isRecoveryMode({ APP_RECOVERY_MODE: "true" }), false);
    assert.equal(isRecoveryMode({ APP_RECOVERY_MODE: "1" }), true);
  });

  it("separates recovery request posture from the automatic-jobs pause flag", () => {
    assert.equal(shouldSkipAutomaticJobs({}), false);
    assert.equal(shouldSkipAutomaticJobs({ APP_SKIP_AUTOMATIC_JOBS: "0" }), false);
    assert.equal(shouldSkipAutomaticJobs({ APP_SKIP_AUTOMATIC_JOBS: "true" }), false);
    assert.equal(shouldSkipAutomaticJobs({ APP_SKIP_AUTOMATIC_JOBS: "1" }), true);
    assert.equal(shouldSkipAutomaticJobs({ APP_RECOVERY_MODE: "1" }), true);
    assert.equal(isRecoveryMode({ APP_SKIP_AUTOMATIC_JOBS: "1" }), false);
  });

  it("allows only session-authentication API operations", () => {
    assert.equal(isRecoveryRequestAllowed("GET", "/api/auth/user"), true);
    assert.equal(isRecoveryRequestAllowed("GET", "/api/recovery-status"), true);
    assert.equal(isRecoveryRequestAllowed("POST", "/api/auth/link"), true);
    assert.equal(isRecoveryRequestAllowed("POST", "/api/auth/login"), false);
    assert.equal(isRecoveryRequestAllowed("GET", "/api/__clerk/v1/client"), true);
    assert.equal(isRecoveryRequestAllowed("POST", "/api/auth/logout"), true);
    assert.equal(isRecoveryRequestAllowed("POST", "/api/auth/role-view"), true);
    assert.equal(isRecoveryRequestAllowed("DELETE", "/api/auth/role-view"), true);
  });

  it("allows dev test login only under its existing non-production opt-in", () => {
    assert.equal(isDevTestLoginAllowed({ NODE_ENV: "production", ENABLE_TEST_LOGIN: "1" }), false);
    assert.equal(isDevTestLoginAllowed({ NODE_ENV: "development", ENABLE_TEST_LOGIN: "0" }), false);
    assert.equal(isDevTestLoginAllowed({ NODE_ENV: "development", ENABLE_TEST_LOGIN: "1" }), true);
    assert.equal(
      isRecoveryRequestAllowed("POST", "/api/dev/test-login", {
        NODE_ENV: "development",
        ENABLE_TEST_LOGIN: "1",
      }),
      true,
    );
    assert.equal(
      isRecoveryRequestAllowed("POST", "/api/dev/test-login", {
        NODE_ENV: "production",
        ENABLE_TEST_LOGIN: "1",
      }),
      false,
    );
  });

  it("fails closed for mutation, operational, OAuth, and MCP paths", () => {
    assert.equal(isRecoveryRequestAllowed("POST", "/api/plans"), false);
    assert.equal(isRecoveryRequestAllowed("GET", "/api/admin/users"), false);
    assert.equal(isRecoveryRequestAllowed("POST", "/api/auth/set-password"), false);
    assert.equal(isRecoveryRequestAllowed("GET", "/api/auth/google"), false);
    assert.equal(isRecoveryRequestAllowed("POST", "/mcp/brand-exclusions"), false);
    assert.equal(isRecoveryRequestAllowed("POST", "/API/AUTH/SET-PASSWORD"), false);
    assert.equal(isRecoveryRequestAllowed("POST", "/MCP/BRAND-EXCLUSIONS"), false);
  });

  it("blocks mixed-case Express auth and MCP routes before their handlers", async () => {
    const previous = process.env.APP_RECOVERY_MODE;
    const app = express();
    let authHandlerCalls = 0;
    let mcpHandlerCalls = 0;
    app.use(recoveryModeRequestGate);
    // Express's default case-insensitive routing makes these routes a direct
    // regression check for the gate's canonical path handling.
    app.post("/api/auth/set-password", (_req, res) => {
      authHandlerCalls += 1;
      res.status(204).end();
    });
    app.post("/mcp/brand-exclusions", (_req, res) => {
      mcpHandlerCalls += 1;
      res.status(204).end();
    });

    const server = createServer(app);
    try {
      process.env.APP_RECOVERY_MODE = "1";
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const authResponse = await fetch(`${baseUrl}/API/AUTH/SET-PASSWORD`, {
        method: "POST",
      });
      const mcpResponse = await fetch(`${baseUrl}/MCP/BRAND-EXCLUSIONS`, {
        method: "POST",
      });
      assert.equal(authResponse.status, 503);
      assert.equal(mcpResponse.status, 503);
      assert.equal(authHandlerCalls, 0);
      assert.equal(mcpHandlerCalls, 0);

      // The middleware remains a no-op outside recovery mode, including for
      // Express's usual case-insensitive route matching.
      process.env.APP_RECOVERY_MODE = "0";
      const normalResponse = await fetch(`${baseUrl}/API/AUTH/SET-PASSWORD`, {
        method: "POST",
      });
      assert.equal(normalResponse.status, 204);
      assert.equal(authHandlerCalls, 1);
    } finally {
      if (server.listening) {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => error ? reject(error) : resolve()),
        );
      }
      if (previous === undefined) delete process.env.APP_RECOVERY_MODE;
      else process.env.APP_RECOVERY_MODE = previous;
    }
  });

  it("returns 503 without invoking downstream routes while recovery is enabled", () => {
    const previous = process.env.APP_RECOVERY_MODE;
    process.env.APP_RECOVERY_MODE = "1";
    try {
      let nextCalled = false;
      let status: number | undefined;
      let payload: unknown;
      const response = {
        set() { return this; },
        status(value: number) {
          status = value;
          return this;
        },
        json(value: unknown) {
          payload = value;
          return this;
        },
      };

      recoveryModeRequestGate(
        { method: "POST", path: "/api/plans" } as any,
        response as any,
        () => { nextCalled = true; },
      );

      assert.equal(nextCalled, false);
      assert.equal(status, 503);
      assert.deepEqual(payload, {
        code: "recovery_mode",
        message:
          "The application is in recovery mode. Database-changing and operational API requests are temporarily unavailable.",
      });
    } finally {
      if (previous === undefined) delete process.env.APP_RECOVERY_MODE;
      else process.env.APP_RECOVERY_MODE = previous;
    }
  });

  it("admits the complete downstream route surface when only jobs are paused", () => {
    const previousRecovery = process.env.APP_RECOVERY_MODE;
    const previousJobs = process.env.APP_SKIP_AUTOMATIC_JOBS;
    delete process.env.APP_RECOVERY_MODE;
    process.env.APP_SKIP_AUTOMATIC_JOBS = "1";
    try {
      for (const [method, path] of [
        ["GET", "/api/auth/google"],
        ["POST", "/api/plans"],
        ["POST", "/mcp/brand-exclusions"],
      ] as const) {
        let nextCalled = false;
        let responseStatus: number | undefined;
        recoveryModeRequestGate(
          { method, path } as any,
          {
            set() { return this; },
            status(value: number) {
              responseStatus = value;
              return this;
            },
            json() { return this; },
          } as any,
          () => { nextCalled = true; },
        );
        assert.equal(nextCalled, true, `${method} ${path} should reach its registered route`);
        assert.equal(responseStatus, undefined);
      }
    } finally {
      if (previousRecovery === undefined) delete process.env.APP_RECOVERY_MODE;
      else process.env.APP_RECOVERY_MODE = previousRecovery;
      if (previousJobs === undefined) delete process.env.APP_SKIP_AUTOMATIC_JOBS;
      else process.env.APP_SKIP_AUTOMATIC_JOBS = previousJobs;
    }
  });
});