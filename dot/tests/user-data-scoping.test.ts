import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import { sessionPool } from "../shared/db";
import { registerRoutes } from "../server/routes";

type Actor = {
  id: string;
  email: string;
  name: string;
  role: string;
  brandId?: string | null;
  organizationId?: string | null;
  enabled?: boolean;
};

describe("User data scoping & Developers user-list removal (Task #1003)", { concurrency: false }, () => {
  let server: Server;
  let baseUrl: string;

  const userAId = `test-scope-a-${randomUUID()}`;
  const userBId = `test-scope-b-${randomUUID()}`;
  const adminId = `test-scope-admin-${randomUUID()}`;
  const ownerId = `test-scope-owner-${randomUUID()}`;
  const partnerId = `test-scope-partner-${randomUUID()}`;
  const planAId = randomUUID();
  const planBId = randomUUID();
  const templateAUid = `tpl-a-${randomUUID()}`;
  const templateBUid = `tpl-b-${randomUUID()}`;

  const actors: Record<string, Actor> = {
    userA: {
      id: userAId,
      email: `${userAId}@example.invalid`,
      name: "Scoped User A",
      role: "user",
      brandId: "brand-fake-for-user-test",
      enabled: true,
    },
    userB: {
      id: userBId,
      email: `${userBId}@example.invalid`,
      name: "Scoped User B",
      role: "user",
      enabled: true,
    },
    admin: {
      id: adminId,
      email: `${adminId}@example.invalid`,
      name: "Scoped Admin",
      role: "admin",
      enabled: true,
    },
    owner: {
      id: ownerId,
      email: `${ownerId}@example.invalid`,
      name: "Scoped Owner",
      role: "owner",
      enabled: true,
    },
    partner: {
      id: partnerId,
      email: `${partnerId}@example.invalid`,
      name: "Scoped Partner",
      role: "partner",
      brandId: "brand-partner-test",
      enabled: true,
    },
  };

  async function request(
    method: string,
    path: string,
    opts: { actor?: keyof typeof actors; viewAsRole?: string; body?: unknown } = {},
  ) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (opts.actor) headers["X-Test-Actor"] = opts.actor;
    if (opts.viewAsRole) headers["X-Test-View-As"] = opts.viewAsRole;
    return fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  }

  before(async () => {
    await sessionPool.query(
      `INSERT INTO users (id, email, name, role, enabled)
       VALUES ($1, $2, $3, 'user', true),
              ($4, $5, $6, 'user', true),
              ($7, $8, $9, 'admin', true),
              ($10, $11, $12, 'owner', true)`,
      [
        userAId, actors.userA.email, actors.userA.name,
        userBId, actors.userB.email, actors.userB.name,
        adminId, actors.admin.email, actors.admin.name,
        ownerId, actors.owner.email, actors.owner.name,
      ],
    );

    const spRes = await sessionPool.query(`SELECT id FROM service_profiles LIMIT 1`);
    const serviceProfileId = spRes.rows[0]?.id;
    assert.ok(serviceProfileId, "Expected at least one service_profiles row in database");

    await sessionPool.query(
      `INSERT INTO plans (id, user_id, name, eligibility, country, plan_class, recurrence, duration, price, currency, status, is_global, service_profile_id)
       VALUES ($1, $2, 'User A Private Plan', 'Individual', ARRAY['US'], 'Base', 'OneTime', '30Days', '25.00', 'USD', 'draft', false, $5),
              ($3, $4, 'User B Private Plan', 'Individual', ARRAY['US'], 'Base', 'OneTime', '30Days', '35.00', 'USD', 'draft', false, $5)`,
      [planAId, userAId, planBId, userBId, serviceProfileId],
    );

    await sessionPool.query(
      `INSERT INTO templates (template_uid, user_id, name, description, is_global, plan_data)
       VALUES ($1, $2, 'User A Private Template', 'Private A', false, '{}'::jsonb),
              ($3, $4, 'User B Private Template', 'Private B', false, '{}'::jsonb)`,
      [templateAUid, userAId, templateBUid, userBId],
    );

    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      const actorKey = req.get("X-Test-Actor") as keyof typeof actors | undefined;
      const actor = actorKey ? actors[actorKey] : undefined;
      req.user = actor;
      req.isAuthenticated = () => !!actor;
      req.session = { viewAsRole: req.get("X-Test-View-As") || undefined };
      next();
    });

    server = createServer(app);
    await registerRoutes(app, server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await sessionPool.query(`DELETE FROM plans WHERE id IN ($1, $2)`, [planAId, planBId]).catch(() => {});
    await sessionPool.query(`DELETE FROM templates WHERE template_uid IN ($1, $2)`, [templateAUid, templateBUid]).catch(() => {});
    await sessionPool.query(
      `DELETE FROM users WHERE id IN ($1, $2, $3, $4)`,
      [userAId, userBId, adminId, ownerId],
    ).catch(() => {});
  });

  describe("Developers OXIO Provisioned Users removal", () => {
    it("removes GET /api/admin/developer/oxio/users for all roles including admin and owner", async () => {
      const resAdmin = await request("GET", "/api/admin/developer/oxio/users", { actor: "admin" });
      assert.equal(resAdmin.status, 404);

      const resOwner = await request("GET", "/api/admin/developer/oxio/users", { actor: "owner" });
      assert.equal(resOwner.status, 404);

      const resUser = await request("GET", "/api/admin/developer/oxio/users", { actor: "userA" });
      assert.equal(resUser.status, 404);
    });

    it("retains OXIO status and per-user rebind endpoints gated to admin", async () => {
      const statusUser = await request("GET", "/api/admin/developer/oxio/status", { actor: "userA" });
      assert.equal(statusUser.status, 403);

      const statusAdmin = await request("GET", "/api/admin/developer/oxio/status", { actor: "admin" });
      assert.equal(statusAdmin.status, 200);

      const rebindUser = await request("POST", `/api/admin/developer/oxio/rebind/${userAId}`, { actor: "userA" });
      assert.equal(rebindUser.status, 403);
    });

    it("removes Provisioned Users card and user-list query from Developers UI", () => {
      const devPage = readFileSync("client/src/pages/admin-developers.tsx", "utf-8");
      assert.equal(devPage.includes("/api/admin/developer/oxio/users"), false);
      assert.equal(devPage.includes("Provisioned Users"), false);
      assert.equal(devPage.includes("oxio-search"), false);
      assert.equal(devPage.includes("oxio-status-filter"), false);
      assert.equal(devPage.includes("OXIO Connection"), true);
      assert.equal(devPage.includes("Identity Repair"), true);
      assert.equal(devPage.includes("Backfill"), true);

      const lineMgmtPage = readFileSync("client/src/pages/admin-line-management.tsx", "utf-8");
      assert.equal(lineMgmtPage.includes("/api/admin/developer/oxio/users"), false);
      assert.equal(lineMgmtPage.includes("/api/admin/developer/oxio/rebind/"), true);
    });
  });

  describe("Admin & Partner endpoint authorization for user role", () => {
    const adminEndpoints: Array<[string, string, unknown?]> = [
      ["GET", "/api/admin/service-templates"],
      ["GET", "/api/admin/device-history"],
      ["GET", `/api/admin/device-history/user/${userBId}`],
      ["GET", "/api/admin/device-history/imei/123456789012345"],
      ["GET", "/api/admin/device-history/1"],
      ["POST", "/api/admin/device-history", {}],
      ["PATCH", "/api/admin/device-history/1", {}],
      ["POST", "/api/admin/device-history/1/deactivate", { reason: "test" }],
      ["POST", "/api/admin/device-history/1/swap", { reason: "test" }],
      ["GET", "/api/admin/device-term-contracts"],
      ["GET", `/api/admin/device-term-contracts/user/${userBId}`],
      ["GET", "/api/admin/device-term-contracts/1"],
      ["POST", "/api/admin/device-term-contracts", {}],
      ["PATCH", "/api/admin/device-term-contracts/1", {}],
      ["POST", "/api/admin/device-term-contracts/1/terminate", { reason: "test" }],
      ["GET", "/api/admin/device-analytics"],
      ["GET", `/api/admin/device-analytics/plan/${planBId}`],
      ["GET", "/api/admin/device-analytics/term-stats"],
    ];

    it("denies user-role access (403) to all device intelligence and admin service template endpoints", async () => {
      for (const [method, path, body] of adminEndpoints) {
        const res = await request(method, path, { actor: "userA", body });
        assert.equal(res.status, 403, `Expected 403 for user on ${method} ${path}, got ${res.status}`);
      }
    });

    it("denies user-role access (403) to partner network slice and APN catalog endpoints even with brandId", async () => {
      const slicesRes = await request("GET", "/api/partner/network-slices", { actor: "userA" });
      assert.equal(slicesRes.status, 403);

      const apnRes = await request("GET", "/api/partner/apn-catalog", { actor: "userA" });
      assert.equal(apnRes.status, 403);

      const partnerSlices = await request("GET", "/api/partner/network-slices", { actor: "partner" });
      assert.notEqual(partnerSlices.status, 403);

      const partnerApns = await request("GET", "/api/partner/apn-catalog", { actor: "partner" });
      assert.notEqual(partnerApns.status, 403);
    });

    it("enforces effective-role middleware on port-requests and AI config/agent endpoints (blocks viewAsRole downgrade)", async () => {
      const staffAndAdminEndpoints: Array<[string, string, unknown?]> = [
        ["GET", "/api/admin/port-requests"],
        ["GET", "/api/admin/port-requests/stats"],
        ["POST", "/api/admin/port-requests", { targetSubscriptionId: 1 }],
        ["PATCH", "/api/admin/port-requests/1/status", { status: "cancelled" }],
        ["PATCH", "/api/admin/port-requests/1", {}],
        ["POST", "/api/admin/port-requests/1/resubmit"],
        ["POST", "/api/admin/port-requests/1/cancel"],
        ["GET", "/api/admin/ai-configs"],
        ["POST", "/api/admin/ai-configs", {}],
        ["PATCH", "/api/admin/ai-configs/1", {}],
        ["DELETE", "/api/admin/ai-configs/1"],
        ["GET", "/api/admin/ai-agents"],
        ["PATCH", "/api/admin/ai-agents/1", {}],
        ["PATCH", "/api/admin/ai-agents/1/toggle", { isActive: false }],
      ];

      for (const [method, path, body] of staffAndAdminEndpoints) {
        const resUser = await request(method, path, { actor: "userA", body });
        assert.equal(resUser.status, 403, `Expected 403 for user on ${method} ${path}, got ${resUser.status}`);

        const resDowngraded = await request(method, path, {
          actor: "owner",
          viewAsRole: "user",
          body,
        });
        assert.equal(
          resDowngraded.status,
          403,
          `Expected 403 for owner previewing as user on ${method} ${path}, got ${resDowngraded.status}`,
        );
      }
    });
  });

  describe("Own-data scoping on plans, FCC labels, templates, and user self-service routes", () => {
    it("allows a user to read their own private plan, FCC label, and template", async () => {
      const ownPlan = await request("GET", `/api/plans/${planAId}`, { actor: "userA" });
      assert.equal(ownPlan.status, 200);
      const ownPlanBody = await ownPlan.json();
      assert.equal(ownPlanBody.id, planAId);

      const ownFcc = await request("GET", `/api/plans/${planAId}/fcc-label`, { actor: "userA" });
      assert.equal(ownFcc.status, 200);

      const ownTemplate = await request("GET", `/api/templates/${templateAUid}`, { actor: "userA" });
      assert.equal(ownTemplate.status, 200);
      const ownTemplateBody = await ownTemplate.json();
      assert.equal(ownTemplateBody.templateUid, templateAUid);
    });

    it("blocks a user from reading another user's private plan, FCC label, or template", async () => {
      const otherPlan = await request("GET", `/api/plans/${planBId}`, { actor: "userA" });
      assert.equal(otherPlan.status, 404);

      const otherFcc = await request("GET", `/api/plans/${planBId}/fcc-label`, { actor: "userA" });
      assert.equal(otherFcc.status, 404);

      const otherTemplate = await request("GET", `/api/templates/${templateBUid}`, { actor: "userA" });
      assert.equal(otherTemplate.status, 404);
    });

    it("blocks a user from deleting another user's plan while allowing deletion of their own plan", async () => {
      const rationaleBody = { decision: { rationale: "Cleaning up private test plan during regression test." } };
      const deleteOther = await request("DELETE", `/api/plans/${planBId}`, { actor: "userA", body: rationaleBody });
      assert.equal(deleteOther.status, 403);

      // Confirm planB still exists for userB
      const checkPlanB = await request("GET", `/api/plans/${planBId}`, { actor: "userB" });
      assert.equal(checkPlanB.status, 200);

      // userA can delete their own plan
      const deleteOwn = await request("DELETE", `/api/plans/${planAId}`, { actor: "userA", body: rationaleBody });
      assert.equal(deleteOwn.status, 200);

      const checkPlanA = await request("GET", `/api/plans/${planAId}`, { actor: "userA" });
      assert.equal(checkPlanA.status, 404);

      // admin can delete another user's plan
      const deleteByAdmin = await request("DELETE", `/api/plans/${planBId}`, { actor: "admin", body: rationaleBody });
      assert.equal(deleteByAdmin.status, 200);
    });

    it("retains user access to own self-service endpoints", async () => {
      const profile = await request("GET", "/api/v1/me/profile", { actor: "userA" });
      assert.equal(profile.status, 200);

      const subs = await request("GET", "/api/v1/me/subscriptions", { actor: "userA" });
      assert.equal(subs.status, 200);

      const line = await request("GET", "/api/me/line", { actor: "userA" });
      assert.ok(line.status === 200 || line.status === 404, `Expected 200 or 404 for /api/me/line, got ${line.status}`);

      const notifications = await request("GET", "/api/notifications", { actor: "userA" });
      assert.equal(notifications.status, 200);

      const invoices = await request("GET", "/api/v1/me/invoices", { actor: "userA" });
      assert.equal(invoices.status, 200);
    });
  });
});
