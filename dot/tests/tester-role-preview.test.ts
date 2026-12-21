import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import session from "express-session";

process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || "tester-role-preview-test-secret";

let server: import("node:http").Server;
let baseUrl = "";
const testUserIds: Record<string, string> = {
  admin: randomUUID(),
  owner: randomUUID(),
  tester: randomUUID(),
};

function cookieFrom(response: Response): string {
  const raw = response.headers.get("set-cookie") || "";
  return raw.split(";")[0] || "";
}

async function request(
  path: string,
  options: {
    method?: string;
    role?: string;
    cookie?: string;
    body?: unknown;
  } = {},
) {
  const headers: Record<string, string> = {};
  headers.connection = "close";
  if (options.role) headers["x-test-real-role"] = options.role;
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  return fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

before(async () => {
  const { registerAuthRoutes } = await import("../server/auth-routes");
  const { sessionPool } = await import("../shared/db");
  await sessionPool.query(
    `INSERT INTO users (id, email, name, role, enabled)
     VALUES
       ($1, $2, 'Preview Admin', 'admin', true),
       ($3, $4, 'Preview Owner', 'owner', true),
       ($5, $6, 'Preview Tester', 'tester', true)`,
    [
      testUserIds.admin,
      `preview-admin-${testUserIds.admin}@example.test`,
      testUserIds.owner,
      `preview-owner-${testUserIds.owner}@example.test`,
      testUserIds.tester,
      `preview-tester-${testUserIds.tester}@example.test`,
    ],
  );
  const app = express();
  app.use(express.json());
  app.use(
    session({
      secret: process.env.SESSION_SECRET!,
      resave: false,
      saveUninitialized: false,
    }),
  );
  app.use((req, _res, next) => {
    const role = req.header("x-test-real-role");
    (req as any).user = role
      ? {
          id: testUserIds[role] || randomUUID(),
          email: `${role}@example.test`,
          role,
        }
      : undefined;
    (req as any).isAuthenticated = () => Boolean((req as any).user);
    (req as any).logout = (callback: (error?: Error) => void) => {
      (req as any).user = undefined;
      callback();
    };
    next();
  });
  app.get("/test/session-view", (req, res) => {
    res.json({ viewAsRole: req.session.viewAsRole ?? null });
  });
  registerAuthRoutes(app);

  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  try {
    const { sessionPool } = await import("../shared/db");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await sessionPool.query(
      `DELETE FROM users WHERE id = ANY($1::varchar[])`,
      [Object.values(testUserIds)],
    );
    await sessionPool.end();
  } catch {
    // Best-effort cleanup for modules imported by auth-routes.
  }
});

describe("Tester role preview session contract", () => {
  it("lets Admins preview Tester without changing their real role", async () => {
    const set = await request("/api/auth/role-view", {
      method: "POST",
      role: "admin",
      body: { role: "tester" },
    });
    assert.equal(set.status, 200);
    const payload = await set.json();
    assert.deepEqual(payload, {
      viewAsRole: "tester",
      realRole: "admin",
      role: "tester",
    });

    const cookie = cookieFrom(set);
    assert.ok(cookie, "role preview must be stored in a session cookie");
    const sessionView = await request("/test/session-view", { cookie });
    assert.deepEqual(await sessionView.json(), { viewAsRole: "tester" });
  });

  it("cannot elevate a Tester or let an Admin preview Owner/Admin", async () => {
    const testerAttempt = await request("/api/auth/role-view", {
      method: "POST",
      role: "tester",
      body: { role: "admin" },
    });
    assert.equal(testerAttempt.status, 403);

    const adminAttempt = await request("/api/auth/role-view", {
      method: "POST",
      role: "admin",
      body: { role: "admin" },
    });
    assert.equal(adminAttempt.status, 403);
  });

  it("destroys the Tester preview on logout", async () => {
    const set = await request("/api/auth/role-view", {
      method: "POST",
      role: "owner",
      body: { role: "tester" },
    });
    assert.equal(set.status, 200);
    const cookie = cookieFrom(set);

    const logout = await request("/api/auth/logout", {
      method: "POST",
      cookie,
    });
    assert.equal(logout.status, 200);

    const afterLogout = await request("/test/session-view", { cookie });
    assert.deepEqual(
      await afterLogout.json(),
      { viewAsRole: null },
      "destroyed sessions must not retain Tester preview state",
    );
  });
});