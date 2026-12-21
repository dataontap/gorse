// Loopback-only data adapter for the separately built current application UI.
// No database, provider clients or network forwarding. Never mounted in server/index.
import express from "express";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import type { AddressInfo } from "node:net";
import { DEMO_OWNER_EMAIL } from "../../server/special-access";
const directory = path.resolve("generated-artifacts/walkthrough/site");
const person = {
  id: "demo-subscriber",
  name: "Demo Subscriber",
  email: "subscriber@example.invalid",
  role: "user",
  enabled: true,
  createdAt: "2026-01-01",
};
const plan = {
  id: "demo-plan",
  name: "Demo Mobile 5 GB",
  country: ["USA"],
  dataAmount: 5,
  price: "15.00",
  currency: "USD",
  status: "active",
  features: [],
};
const fixtures: Record<string, unknown> = {
  "/v1/me/plan-balances": {
    unit: "KB",
    lines: [
      {
        lineKey: "demo-line",
        status: "fresh",
        updatedAt: null,
        error: null,
        plans: [
          {
            userPlanId: "demo-allocation",
            planId: plan.id,
            displayName: plan.name,
            status: "active",
            dataBalances: [
              {
                labelId: "Data",
                initialKB: 5242880,
                remainingKB: 4194304,
                unlimited: false,
              },
            ],
          },
        ],
      },
    ],
  },
  "/crm/tickets/stats": {
    total: 1,
    open: 1,
    inProgress: 0,
    waitingOnCustomer: 0,
    resolved: 0,
    closed: 0,
    byPriority: { low: 1, medium: 0, high: 0, urgent: 0 },
    byCategory: { support: 1 },
    avgResolutionTimeHours: 0,
    slaBreached: 0,
    last7Days: 1,
    last30Days: 1,
    recentTickets: [],
  },
  "/admin/subscriber-analytics": null,
  "/v1/me/subscriptions": [
    {
      id: 1,
      planId: plan.id,
      planName: plan.name,
      planPrice: "15.00",
      planCurrency: "USD",
      status: "active",
      hasCurrentOxioLine: true,
      serviceType: "wireless",
      createdAt: "2026-01-01",
    },
  ],
  "/v1/me/usage/1/remaining": {
    data: { used: 1, limit: 5, remaining: 4, unit: "GB" },
    voice: { used: 0, limit: 100, remaining: 100, unit: "min" },
    sms: { used: 0, limit: 100, remaining: 100, unit: "SMS" },
    refresh: { status: "ready", stale: false, hasSavedUsage: true },
  },
  "/v1/me/line/plan-status": {
    lines: [
      {
        lineId: "demo-line",
        userPlans: [{ planId: plan.id, planName: plan.name, status: "active" }],
      },
    ],
  },
  "/wnoc/active-users": {
    demo: true,
    totalActive: 1,
    byRegion: [{ region: "Demo region", count: 1 }],
    byDevice: [],
    byOS: [],
    byConnectionType: [],
    trend: [],
  },
  "/wnoc/network-quality-status": null,
  "/wnoc/observability-scope-options": {
    organizations: [],
    brands: [],
    users: [],
  },
  "/v1/me/feedback/eligibility": {
    nps: { eligible: false },
    csat: { eligible: false },
  },
  "/admin/growth-kpis": null,
  "/admin/business-kpis": null,
  "/wnoc/core-observability": {
    layers: [
      {
        key: "core",
        title: "Demo core",
        entities: [],
        summary: "Synthetic network",
        description: "Demo environment",
      },
    ],
    matrix: [],
  },
  "/crm/users": [person],
  "/admin/brands": [
    {
      id: "demo-mobile",
      name: "Demo Mobile",
      status: "active",
      createdAt: "2026-01-01",
    },
  ],
  "/admin/oxio-lines": [
    {
      id: "demo-line",
      userId: person.id,
      lineId: "demo-line",
      status: "ACTIVATED",
      msisdn: "+12025550123",
      createdAt: "2026-01-01",
    },
  ],
  "/admin/developer/oxio-brand-id": {
    brandId: "demo-mobile",
    configured: true,
    source: "credential",
  },
  "/admin/catalog/technical-revisions": {
    technical: [
      {
        id: "demo-mobile-r1",
        name: "Demo Mobile Connectivity",
        revision: 1,
        lifecycleStatus: "active",
        definitionSealedAt: "2026-01-01",
      },
    ],
    components: [],
    settings: [],
    bindings: [],
  },
  "/admin/catalog/readiness": { items: [] },
  "/admin/catalog/reviews": { items: [] },
  "/business-plans": [
    {
      id: 1,
      name: "Demo Mobile Launch",
      country: "USA",
      launchMonth: "2026-01",
      yearsOfOperation: 5,
      inputs: {},
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    },
  ],
  "/v1/catalog/plans": [plan],
  "/v1/catalog/featured": [],
  "/me/line": {
    hasLine: true,
    line: { id: "demo-line", status: "ACTIVATED", phoneNumber: "+12025550123" },
  },
  "/notifications/unread-count": { count: 0 },
  "/recovery-status": { recoveryMode: false },
  "/auth/role-view": {},
};
export async function startFixture() {
  if (
    process.env.NODE_ENV === "production" ||
    process.env.ENABLE_TEST_LOGIN !== "1"
  )
    throw new Error("Fixture server is development only");
  const revision = fs
    .readFileSync(path.join(directory, "revision.txt"), "utf8")
    .trim();
  const app = express(),
    sessions = new Map<string, string>();
  app.use(express.json());
  app.post("/api/dev/test-login", (req, res) => {
    if (req.body.email !== DEMO_OWNER_EMAIL) return res.sendStatus(403);
    const id = randomUUID();
    sessions.set(id, "owner");
    res.cookie("connect.sid", id, { httpOnly: true }).json({ ok: true });
  });
  app.use("/api", (req, res) => {
    const sid = req.headers.cookie?.match(/connect\.sid=([\w-]+)/)?.[1] || "";
    const role = sessions.get(sid);
    if (!role) return res.sendStatus(401);
    if (
      req.method === "POST" &&
      req.path === "/auth/role-view" &&
      ["user", "tester", "admin"].includes(req.body.role)
    ) {
      sessions.set(sid, req.body.role);
      return res.json({ ok: true });
    }
    if (req.method !== "GET") return res.sendStatus(405);
    if (req.path === "/auth/user")
      return res.json({
        id: "demo-operator",
        name: "Demo Operator",
        email: DEMO_OWNER_EMAIL,
        role,
        realRole: "owner",
        viewAsRole: role === "owner" ? null : role,
        enabled: true,
      });
    return res.json(
      Object.hasOwn(fixtures, req.path) ? fixtures[req.path] : [],
    );
  });
  app.use((_, res, next) => {
    res.setHeader(
      "Content-Security-Policy",
      "connect-src 'self'; frame-src 'none'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'",
    );
    next();
  });
  app.use(express.static(directory));
  app.get("*", (_, res) => res.sendFile(path.join(directory, "index.html")));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const ws = new WebSocketServer({ server });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    revision,
    close: () => {
      for (const c of ws.clients) c.terminate();
      ws.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
