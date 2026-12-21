import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import express from "express";
import session from "express-session";

process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || "tester-subscriber-parity-test-secret";

const { subscriberRouter, getSubscriberActorRole } = await import(
  "../server/routes-subscriber"
);

let server: import("node:http").Server;
let baseUrl = "";

async function catalog(role: string, viewAsRole?: string): Promise<unknown> {
  const headers: Record<string, string> = {
    connection: "close",
    "x-test-real-role": role,
  };
  if (viewAsRole) headers["x-test-view-as"] = viewAsRole;
  const response = await fetch(`${baseUrl}/api/v1/catalog/plans`, { headers });
  assert.equal(response.status, 200);
  return response.json();
}

before(async () => {
  const app = express();
  app.use(
    session({
      secret: process.env.SESSION_SECRET!,
      resave: false,
      saveUninitialized: false,
    }),
  );
  app.use((req, _res, next) => {
    const role = req.header("x-test-real-role") || "user";
    (req as any).user = {
      id: `subscriber-parity-${role}`,
      email: `${role}@example.test`,
      role,
    };
    (req as any).isAuthenticated = () => true;
    const viewAsRole = req.header("x-test-view-as");
    if (viewAsRole) req.session.viewAsRole = viewAsRole as any;
    next();
  });
  app.use("/api/v1", subscriberRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

describe("Tester subscriber API parity", () => {
  it("returns the exact User plan catalog for direct Tester sessions and previews", async () => {
    const userCatalog = await catalog("user");
    assert.deepEqual(await catalog("tester"), userCatalog);
    assert.deepEqual(await catalog("admin", "tester"), userCatalog);
    assert.deepEqual(await catalog("owner", "tester"), userCatalog);
  });

  it("attributes subscriber operations to the effective Tester role", () => {
    const tester = {
      user: { role: "tester" },
      session: {},
    };
    const preview = {
      user: { role: "owner" },
      session: { viewAsRole: "tester" },
    };
    const blockedOverride = {
      user: { role: "tester" },
      session: { viewAsRole: "owner" },
    };
    assert.equal(getSubscriberActorRole(tester), "tester");
    assert.equal(getSubscriberActorRole(preview), "tester");
    assert.equal(getSubscriberActorRole(blockedOverride), "tester");
  });
});