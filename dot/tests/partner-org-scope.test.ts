import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express, { type Express, type Request, type Response, type NextFunction, type RequestHandler } from "express";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import {
  getEffectiveRole,
  requirePartner,
  requireAdmin,
  requireStaff,
  requireCurp,
  requireUserLookup,
  getPartnerOrgScope,
} from "../server/middleware/auth";
import {
  denyIfBlocked,
  makeEnsurePartnerCanAccessBrand,
} from "../server/middleware/partner-scope";

// =============================================================================
// Test plan (Task #204)
//
// Partner org-scoping is enforced by three pieces of code that this file
// covers end-to-end:
//
//   1. server/middleware/auth.ts            → requirePartner, getPartnerOrgScope,
//                                              getEffectiveRole
//   2. server/middleware/partner-scope.ts   → denyIfBlocked,
//                                              makeEnsurePartnerCanAccessBrand
//   3. server/routes-partner.ts             → registerPartnerScopedRoutes,
//                                              the production registrar that
//                                              owns every Partner-guarded route
//                                              (mounted by server/routes.ts in
//                                              production and by this test
//                                              file in CI)
//
// Sections below:
//   - Unit tests for the auth middleware (1) and partner-scope helpers (2)
//   - Integration tests that boot a real Express server, mount the SAME
//     `registerPartnerScopedRoutes` used in production against an in-memory
//     storage stub, and exercise every Partner-guarded endpoint family
//     listed in the task description. A regression in the real handlers
//     flips these tests immediately because there is no parallel
//     implementation to drift from.
// =============================================================================

// ----------------------------------------------------------------------------
// Test fixtures shared by both unit and integration tests
// ----------------------------------------------------------------------------

type Role = "owner" | "admin" | "agent" | "user" | "tester" | "partner";

type FakeUser = {
  id: string;
  email: string;
  role: Role;
  organizationId?: string | null;
};

const ORG_A = "org-aaa";
const ORG_B = "org-bbb";

const userOwner: FakeUser = { id: "u-owner", email: "owner@oxio.com", role: "owner", organizationId: null };
const userAdmin: FakeUser = { id: "u-admin", email: "admin@oxio.com", role: "admin", organizationId: null };
const userAgent: FakeUser = { id: "u-agent", email: "agent@oxio.com", role: "agent", organizationId: null };
const userPlain: FakeUser = { id: "u-plain", email: "user@oxio.com", role: "user", organizationId: null };
const userTester: FakeUser = { id: "u-tester", email: "tester@oxio.com", role: "tester", organizationId: null };
const userPartnerA: FakeUser = { id: "u-partner-a", email: "pa@oxio.com", role: "partner", organizationId: ORG_A };
const userPartnerB: FakeUser = { id: "u-partner-b", email: "pb@oxio.com", role: "partner", organizationId: ORG_B };
const userPartnerNoOrg: FakeUser = { id: "u-partner-x", email: "px@oxio.com", role: "partner", organizationId: null };

function fakeReq(opts: { user?: FakeUser; viewAs?: "agent" | "user" | "tester" } = {}): any {
  return {
    isAuthenticated: () => !!opts.user,
    user: opts.user,
    session: { viewAsRole: opts.viewAs },
  };
}

function makeResRecorder() {
  const res: any = {};
  res.statusCode = 200;
  res.body = undefined;
  res.headers = {} as Record<string, string>;
  res.headersSent = false;
  res.status = (n: number) => { res.statusCode = n; return res; };
  res.set = (k: string, v: string) => { res.headers[k] = v; return res; };
  res.json = (b: any) => { res.body = b; res.headersSent = true; return res; };
  res.end = () => { res.headersSent = true; return res; };
  return res;
}

// ============================================================================
// 1. Auth middleware unit tests
// ============================================================================

describe("getEffectiveRole", () => {
  it("returns the real role when no view-as override is set", () => {
    assert.equal(getEffectiveRole(fakeReq({ user: userPartnerA })), "partner");
    assert.equal(getEffectiveRole(fakeReq({ user: userAdmin })), "admin");
    assert.equal(getEffectiveRole(fakeReq({ user: userOwner })), "owner");
  });

  it("downgrades admin/owner to the session view-as role", () => {
    assert.equal(getEffectiveRole(fakeReq({ user: userAdmin, viewAs: "agent" })), "agent");
    assert.equal(getEffectiveRole(fakeReq({ user: userAdmin, viewAs: "user" })), "user");
    assert.equal(getEffectiveRole(fakeReq({ user: userOwner, viewAs: "agent" })), "agent");
    assert.equal(getEffectiveRole(fakeReq({ user: userOwner, viewAs: "user" })), "user");
    assert.equal(getEffectiveRole(fakeReq({ user: userAdmin, viewAs: "tester" })), "tester");
    assert.equal(getEffectiveRole(fakeReq({ user: userOwner, viewAs: "tester" })), "tester");
  });

  it("ignores view-as override for non-admin/owner users (no privilege escalation)", () => {
    // A partner with viewAsRole=user should still resolve to partner.
    // This is critical: an attacker with a writable session must not be
    // able to pretend to be a different non-admin role.
    assert.equal(getEffectiveRole(fakeReq({ user: userPartnerA, viewAs: "user" })), "partner");
    assert.equal(getEffectiveRole(fakeReq({ user: userAgent, viewAs: "user" })), "agent");
    assert.equal(getEffectiveRole(fakeReq({ user: userPlain, viewAs: "agent" })), "user");
    assert.equal(getEffectiveRole(fakeReq({ user: userTester, viewAs: "agent" })), "tester");
  });

  it("returns undefined for an unauthenticated request", () => {
    assert.equal(getEffectiveRole(fakeReq()), undefined);
  });
});

describe("tester authorization parity and non-elevation", () => {
  for (const [name, middleware] of [
    ["admin", requireAdmin],
    ["staff", requireStaff],
    ["partner", requirePartner],
    ["CURP", requireCurp],
    ["user lookup", requireUserLookup],
  ] as const) {
    it(`denies Tester and User equally at the ${name} boundary`, () => {
      for (const user of [userPlain, userTester]) {
        const req = fakeReq({ user });
        const res = makeResRecorder();
        let nextCalled = false;
        middleware(req, res, () => { nextCalled = true; });
        assert.equal(nextCalled, false, `${user.role} must not pass ${name}`);
        assert.equal(res.statusCode, 403);
      }
    });

    it(`denies Admin/Owner previewing Tester at the ${name} boundary`, () => {
      for (const user of [userAdmin, userOwner]) {
        const req = fakeReq({ user, viewAs: "tester" });
        const res = makeResRecorder();
        let nextCalled = false;
        middleware(req, res, () => { nextCalled = true; });
        assert.equal(nextCalled, false, `${user.role} Tester preview must not pass ${name}`);
        assert.equal(res.statusCode, 403);
      }
    });
  }
});

describe("requirePartner middleware", () => {
  function run(user?: FakeUser, viewAs?: "agent" | "user" | "tester") {
    const req = fakeReq({ user, viewAs });
    const res = makeResRecorder();
    let nextCalled = false;
    requirePartner(req, res, () => { nextCalled = true; });
    return { req, res, nextCalled };
  }

  it("returns 401 for an unauthenticated request", () => {
    const { res, nextCalled } = run();
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
    assert.match(res.body.message, /Authentication required/);
  });

  it("allows admin, owner, and partner roles through", () => {
    for (const u of [userAdmin, userOwner, userPartnerA, userPartnerB, userPartnerNoOrg]) {
      const { res, nextCalled } = run(u);
      assert.equal(nextCalled, true, `expected next() for role=${u.role} (${u.id})`);
      assert.equal(res.statusCode, 200);
    }
  });

  it("rejects agent and user roles with 403", () => {
    for (const u of [userAgent, userPlain, userTester]) {
      const { res, nextCalled } = run(u);
      assert.equal(nextCalled, false, `expected reject for role=${u.role}`);
      assert.equal(res.statusCode, 403);
    }
  });

  it("respects view-as downgrades: admin viewing as user is rejected", () => {
    // If admin opts into "View as User" they lose partner access too — the
    // effective role is "user", which is not in the allow-list.
    const { res, nextCalled } = run(userAdmin, "user");
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 403);
  });
});

describe("getPartnerOrgScope", () => {
  it("returns null for admin/owner (= no scope filter)", () => {
    assert.equal(getPartnerOrgScope(fakeReq({ user: userAdmin })), null);
    assert.equal(getPartnerOrgScope(fakeReq({ user: userOwner })), null);
  });

  it("returns the partner's organizationId for a properly-provisioned partner", () => {
    assert.equal(getPartnerOrgScope(fakeReq({ user: userPartnerA })), ORG_A);
    assert.equal(getPartnerOrgScope(fakeReq({ user: userPartnerB })), ORG_B);
  });

  it("returns __BLOCKED__ for a partner with no organizationId", () => {
    assert.equal(getPartnerOrgScope(fakeReq({ user: userPartnerNoOrg })), "__BLOCKED__");
  });

  it("returns __BLOCKED__ for any other authenticated role", () => {
    assert.equal(getPartnerOrgScope(fakeReq({ user: userAgent })), "__BLOCKED__");
    assert.equal(getPartnerOrgScope(fakeReq({ user: userPlain })), "__BLOCKED__");
    assert.equal(getPartnerOrgScope(fakeReq({ user: userTester })), "__BLOCKED__");
  });

  it("returns __BLOCKED__ for an unauthenticated request", () => {
    assert.equal(getPartnerOrgScope(fakeReq()), "__BLOCKED__");
  });

  it("respects view-as downgrades on admin/owner (no longer treated as admin)", () => {
    // Admin viewing as user → effective role is "user" → blocked.
    assert.equal(getPartnerOrgScope(fakeReq({ user: userAdmin, viewAs: "user" })), "__BLOCKED__");
    // Owner viewing as agent → effective role is "agent" → blocked.
    assert.equal(getPartnerOrgScope(fakeReq({ user: userOwner, viewAs: "agent" })), "__BLOCKED__");
  });
});

// ============================================================================
// 2. Partner-scope helper unit tests
// ============================================================================

describe("denyIfBlocked", () => {
  it("returns true and writes nothing when scope is null (admin/owner)", () => {
    const res = makeResRecorder();
    assert.equal(denyIfBlocked(null, res), true);
    assert.equal(res.headersSent, false);
  });

  it("returns true and writes nothing when scope is a valid orgId string", () => {
    const res = makeResRecorder();
    assert.equal(denyIfBlocked(ORG_A, res), true);
    assert.equal(res.headersSent, false);
  });

  it("writes 403 and returns false on the __BLOCKED__ sentinel", () => {
    const res = makeResRecorder();
    assert.equal(denyIfBlocked("__BLOCKED__", res), false);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /not assigned to an organization/);
  });
});

describe("makeEnsurePartnerCanAccessBrand", () => {
  const brands = new Map([
    ["b-a1", { id: "b-a1", organizationId: ORG_A }],
    ["b-a2", { id: "b-a2", organizationId: ORG_A }],
    ["b-b1", { id: "b-b1", organizationId: ORG_B }],
    ["b-noorg", { id: "b-noorg", organizationId: null }],
  ]);
  const getBrand = async (id: string) => brands.get(id);
  const ensure = makeEnsurePartnerCanAccessBrand(getBrand);

  it("admin/owner (scope=null) bypasses brand fetch entirely", async () => {
    const res = makeResRecorder();
    let fetched = false;
    const ensureNoFetch = makeEnsurePartnerCanAccessBrand(async (id) => {
      fetched = true;
      return brands.get(id);
    });
    assert.equal(await ensureNoFetch(null, "anything", res), true);
    assert.equal(fetched, false, "must not call getBrand when scope is null");
  });

  it("returns true when brand belongs to partner's org", async () => {
    const res = makeResRecorder();
    assert.equal(await ensure(ORG_A, "b-a1", res), true);
    assert.equal(res.headersSent, false);
  });

  it("returns 403 when brand belongs to a different org (cross-org leak guard)", async () => {
    const res = makeResRecorder();
    assert.equal(await ensure(ORG_A, "b-b1", res), false);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /outside your organization scope/);
  });

  it("returns 404 when brand does not exist", async () => {
    const res = makeResRecorder();
    assert.equal(await ensure(ORG_A, "b-missing", res), false);
    assert.equal(res.statusCode, 404);
  });

  it("returns 403 when brand has no organizationId at all (defensive)", async () => {
    const res = makeResRecorder();
    assert.equal(await ensure(ORG_A, "b-noorg", res), false);
    assert.equal(res.statusCode, 403);
  });
});

// ============================================================================
// 3. Integration tests against an HTTP server
//
// We boot a real Express app and mount the SAME `registerPartnerScopedRoutes`
// registrar that production uses (via `server/routes.ts`). Storage is an
// in-memory mock injected through the registrar's dependency-injection
// surface, so tests stay hermetic and fast.
//
// The auth layer is faked with a header-driven middleware: each request
// passes an `x-test-user` header naming the fixture user to log in as.
//
// `beginDecision` is stubbed to bypass the rationale-gate (PUT/DELETE
// routes use it) since the rationale enforcement is covered separately.
// `documentUploadMiddleware` is stubbed to translate a JSON
// `{ filename: "x.pdf" }` body into a `req.file` object so we don't have
// to ship multipart payloads in tests. The Zod schemas are passthrough
// so we can hand-roll the request bodies without dragging the full
// drizzle-zod schema definitions into the test.
// ============================================================================

type MockStorage = {
  brands: Map<string, { id: string; name: string; organizationId: string }>;
  contracts: Map<string, { id: string; brandId: string; documentUrl: string | null; documentFilename: string | null }>;
  paymentMethods: Map<string, { id: string; brandId: string; label: string }>;
  networkConfigs: Map<string, { id: string; brandId: string; configType: string }>;
  organizations: Map<string, { id: string; name: string }>;
  activityFeed: Array<{ id: string; userId: string; type: string }>;
};

const FIXTURE_USERS: Record<string, FakeUser> = {
  owner: userOwner,
  admin: userAdmin,
  agent: userAgent,
  user: userPlain,
  tester: userTester,
  partnerA: userPartnerA,
  partnerB: userPartnerB,
  partnerNoOrg: userPartnerNoOrg,
};

function fakeAuthMiddleware(req: Request, _res: Response, next: NextFunction) {
  const header = req.header("x-test-user");
  const viewAs = req.header("x-test-view-as") as "agent" | "user" | "tester" | undefined;
  const user = header ? FIXTURE_USERS[header] : undefined;
  (req as any).user = user;
  (req as any).isAuthenticated = () => !!user;
  (req as any).session = { viewAsRole: viewAs };
  next();
}

function freshStore(): MockStorage {
  return {
    brands: new Map([
      ["b-a1", { id: "b-a1", name: "Brand A1", organizationId: ORG_A }],
      ["b-a2", { id: "b-a2", name: "Brand A2", organizationId: ORG_A }],
      ["b-b1", { id: "b-b1", name: "Brand B1", organizationId: ORG_B }],
    ]),
    contracts: new Map([
      ["c-a1", { id: "c-a1", brandId: "b-a1", documentUrl: null, documentFilename: null }],
      ["c-b1", { id: "c-b1", brandId: "b-b1", documentUrl: "/uploads/contracts/old.pdf", documentFilename: "old.pdf" }],
    ]),
    paymentMethods: new Map([
      ["pm-a1", { id: "pm-a1", brandId: "b-a1", label: "Visa A" }],
      ["pm-b1", { id: "pm-b1", brandId: "b-b1", label: "Visa B" }],
    ]),
    networkConfigs: new Map([
      ["nc-a1", { id: "nc-a1", brandId: "b-a1", configType: "esim" }],
      ["nc-b1", { id: "nc-b1", brandId: "b-b1", configType: "esim" }],
    ]),
    organizations: new Map([
      [ORG_A, { id: ORG_A, name: "Org A" }],
      [ORG_B, { id: ORG_B, name: "Org B" }],
    ]),
    activityFeed: [{ id: "f-1", userId: "u-anyone", type: "plan" }],
  };
}

async function buildTestApp(store: MockStorage): Promise<Express> {
  // Set a stub DATABASE_URL before importing routes-partner — its dependency
  // chain (decision-log → @shared/db) reads the variable at module
  // load time. The stub is fine because the tests inject `beginDecision`
  // below, so no real DB connection is ever opened.
  process.env.DATABASE_URL ||= "postgres://stub:stub@127.0.0.1:5432/stub";

  const { registerPartnerScopedRoutes } = await import("../server/routes-partner");
  const { z } = await import("zod");

  const app = express();
  app.use(express.json());
  app.use(fakeAuthMiddleware);

  // Permissive Zod schemas: the production registrar calls `.parse()` and
  // `.partial().parse()` on the brand/contract/payment-method bodies. A
  // passthrough object lets us send whatever properties the test needs while
  // still satisfying the registrar's `z.ZodTypeAny` contract.
  const passthroughSchema = z.object({}).passthrough();

  // Stubbed beginDecision: skips the rationale gate (covered by a dedicated
  // test) and turns `record()` into a no-op so the decision-log writer never
  // tries to talk to Postgres.
  const stubBeginDecision = ((req: Request) => ({
    decision: { rationale: "test", completeness: null },
    body: (req.body ?? {}) as Record<string, unknown>,
    record: async () => {},
  })) as any;

  // Multer simulator: the production handler uses `multer.single("document")`
  // which writes a file to disk and populates `req.file`. We emulate that by
  // copying `req.body.filename` into `req.file` so the partner-scope checks
  // run against realistic data.
  const fakeDocUpload: RequestHandler = (req, _res, next) => {
    const body = (req.body ?? {}) as { filename?: string };
    if (body.filename) {
      (req as any).file = {
        filename: `mock-${body.filename}`,
        originalname: body.filename,
        mimetype: "application/pdf",
      };
    }
    next();
  };

  registerPartnerScopedRoutes(app, {
    // Brands
    getBrand: async (id: string) => store.brands.get(id),
    getBrands: async () => Array.from(store.brands.values()),
    getBrandsByOrganization: async (orgId: string) =>
      Array.from(store.brands.values()).filter((b) => b.organizationId === orgId),
    createBrand: async (data: any) => {
      const id = `b-new-${store.brands.size + 1}`;
      const created = {
        id,
        name: data.name ?? "?",
        organizationId: data.organizationId,
        ...data,
      };
      store.brands.set(id, created);
      return created;
    },
    updateBrand: async (id: string, data: any) => {
      const existing = store.brands.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...data };
      store.brands.set(id, updated);
      return updated;
    },
    deleteBrand: async (id: string) => {
      store.brands.delete(id);
      return { success: true };
    },
    setBrandServiceProfiles: async () => undefined,
    getProfileIdsAllowedByBrandContracts: async () => [],

    // Wholesale contracts
    getWholesaleContract: async (id: string) => store.contracts.get(id),
    getWholesaleContracts: async () => Array.from(store.contracts.values()),
    getWholesaleContractsByBrand: async (brandId: string) =>
      Array.from(store.contracts.values()).filter((c) => c.brandId === brandId),
    createWholesaleContract: async (data: any) => {
      const id = `c-new-${store.contracts.size + 1}`;
      const created = {
        id,
        brandId: data.brandId,
        documentUrl: null,
        documentFilename: null,
        ...data,
      };
      store.contracts.set(id, created);
      return created;
    },
    updateWholesaleContract: async (id: string, data: any) => {
      const existing = store.contracts.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...data };
      store.contracts.set(id, updated);
      return updated;
    },
    deleteWholesaleContract: async (id: string) => {
      store.contracts.delete(id);
      return { success: true };
    },
    setWholesaleContractDocument: async (id: string, doc) => {
      const existing = store.contracts.get(id);
      if (!existing) return undefined;
      const updated = doc
        ? { ...existing, documentUrl: doc.documentUrl, documentFilename: doc.documentFilename }
        : { ...existing, documentUrl: null, documentFilename: null };
      store.contracts.set(id, updated);
      return updated;
    },
    setContractServiceProfiles: async () => undefined,

    // Brand network configs (partner-readable subset)
    getBrandNetworkConfigs: async (brandId?: string) =>
      brandId
        ? Array.from(store.networkConfigs.values()).filter((c) => c.brandId === brandId)
        : Array.from(store.networkConfigs.values()),
    getBrandNetworkConfigsByType: async (brandId: string, configType: string) =>
      Array.from(store.networkConfigs.values()).filter(
        (c) => c.brandId === brandId && c.configType === configType,
      ),

    // Brand payment methods
    getBrandPaymentMethod: async (id: string) => store.paymentMethods.get(id),
    getBrandPaymentMethods: async () => Array.from(store.paymentMethods.values()),
    getBrandPaymentMethodsByBrand: async (brandId: string) =>
      Array.from(store.paymentMethods.values()).filter((p) => p.brandId === brandId),
    createBrandPaymentMethod: async (data: any) => {
      const id = `pm-new-${store.paymentMethods.size + 1}`;
      const created = { id, brandId: data.brandId, label: data.label ?? "?", ...data };
      store.paymentMethods.set(id, created);
      return created;
    },
    updateBrandPaymentMethod: async (id: string, data: any) => {
      const existing = store.paymentMethods.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...data };
      store.paymentMethods.set(id, updated);
      return updated;
    },
    deleteBrandPaymentMethod: async (id: string) => {
      store.paymentMethods.delete(id);
      return { success: true };
    },

    // Organizations
    getOrganizations: async () => Array.from(store.organizations.values()),

    // Activity dashboard (the registrar wraps these as plain async lookups)
    getActivityFeed: async () => ({ items: store.activityFeed }),
    getActivityLeaderboard: async () => [],
    getActivityStats: async () => ({}),
    getActivityCreators: async () => [],

    // Document upload (multer in production; JSON-driven simulator in tests)
    documentUploadMiddleware: fakeDocUpload,
    safeUnlinkInContractsDir: () => {},

    // Permissive Zod schemas
    insertBrandSchema: passthroughSchema,
    insertBrandPaymentMethodSchema: passthroughSchema,
    insertWholesaleContractSchema: passthroughSchema,

    // Decision-log gate stub (skips rationale requirement; record is no-op)
    beginDecision: stubBeginDecision,
  });

  return app;
}

// ----------------------------------------------------------------------------
// Live HTTP server harness
// ----------------------------------------------------------------------------

let server: Server;
let baseUrl: string;
let store: MockStorage;

before(async () => {
  store = freshStore();
  const app = await buildTestApp(store);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

type CallOpts = {
  as?: keyof typeof FIXTURE_USERS | "anon";
  viewAs?: "agent" | "user" | "tester";
  body?: any;
  query?: Record<string, string>;
};

async function call(method: string, path: string, opts: CallOpts = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.as && opts.as !== "anon") headers["x-test-user"] = opts.as;
  if (opts.viewAs) headers["x-test-view-as"] = opts.viewAs;
  let url = baseUrl + path;
  if (opts.query) {
    const qs = new URLSearchParams(opts.query).toString();
    url += (path.includes("?") ? "&" : "?") + qs;
  }
  const init: RequestInit = { method, headers };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  const r = await fetch(url, init);
  const text = await r.text();
  let json: any = undefined;
  try { json = text ? JSON.parse(text) : undefined; } catch { /* non-json */ }
  return { status: r.status, body: json, raw: text };
}

// ============================================================================
// Brands
// ============================================================================

describe("[integration] /api/admin/brands — partner org-scoping", () => {
  it("partnerA sees only org-A brands", async () => {
    const r = await call("GET", "/api/admin/brands", { as: "partnerA" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((b: any) => b.id).sort(), ["b-a1", "b-a2"]);
  });

  it("partnerB sees only org-B brands", async () => {
    const r = await call("GET", "/api/admin/brands", { as: "partnerB" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((b: any) => b.id), ["b-b1"]);
  });

  it("admin sees all brands across orgs (no scope filter)", async () => {
    const r = await call("GET", "/api/admin/brands", { as: "admin" });
    assert.equal(r.status, 200);
    const ids = r.body.map((b: any) => b.id);
    assert.ok(ids.includes("b-a1"));
    assert.ok(ids.includes("b-b1"));
  });

  it("owner sees all brands across orgs", async () => {
    const r = await call("GET", "/api/admin/brands", { as: "owner" });
    assert.equal(r.status, 200);
    assert.ok(r.body.length >= 3);
  });

  it("partner with no organizationId is rejected with 403", async () => {
    const r = await call("GET", "/api/admin/brands", { as: "partnerNoOrg" });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /not assigned to an organization/);
  });

  it("agent / user roles are rejected with 403 by requirePartner", async () => {
    assert.equal((await call("GET", "/api/admin/brands", { as: "agent" })).status, 403);
    assert.equal((await call("GET", "/api/admin/brands", { as: "user" })).status, 403);
  });

  it("anonymous is rejected with 401", async () => {
    assert.equal((await call("GET", "/api/admin/brands", { as: "anon" })).status, 401);
  });

  it("partnerA POST forces organizationId to ORG_A even if payload tries to override", async () => {
    const r = await call("POST", "/api/admin/brands", {
      as: "partnerA",
      body: { name: "New A", organizationId: ORG_B }, // attempt to plant in B
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.organizationId, ORG_A);
  });

  it("partnerA PUT cannot edit a brand in ORG_B (403)", async () => {
    const r = await call("PUT", "/api/admin/brands/b-b1", {
      as: "partnerA",
      body: { name: "hijack" },
    });
    assert.equal(r.status, 403);
    assert.equal(store.brands.get("b-b1")!.name, "Brand B1", "store must be unchanged");
  });

  it("partnerA PUT cannot move their own brand to a different org", async () => {
    const r = await call("PUT", "/api/admin/brands/b-a1", {
      as: "partnerA",
      body: { name: "renamed", organizationId: ORG_B },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.organizationId, ORG_A, "scope override must clamp organizationId back to partner's org");
  });

  it("partnerA DELETE on ORG_B brand returns 403 and does not delete", async () => {
    const r = await call("DELETE", "/api/admin/brands/b-b1", { as: "partnerA" });
    assert.equal(r.status, 403);
    assert.ok(store.brands.has("b-b1"), "store must still hold the cross-org brand");
  });

  it("admin DELETE on any brand succeeds", async () => {
    // Use a brand created earlier so we don't break cross-test state.
    const created = await call("POST", "/api/admin/brands", {
      as: "admin",
      body: { name: "tmp", organizationId: ORG_B },
    });
    const r = await call("DELETE", `/api/admin/brands/${created.body.id}`, { as: "admin" });
    assert.equal(r.status, 200);
    assert.ok(!store.brands.has(created.body.id));
  });
});

// ============================================================================
// Brand network configs
// ============================================================================

describe("[integration] /api/admin/brand-network-configs — partner org-scoping", () => {
  it("partnerA sees only configs for ORG_A brands when no brandId is passed", async () => {
    const r = await call("GET", "/api/admin/brand-network-configs", { as: "partnerA" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((c: any) => c.id), ["nc-a1"]);
  });

  it("partnerA cannot fetch configs filtered by an ORG_B brand (403)", async () => {
    const r = await call("GET", "/api/admin/brand-network-configs", {
      as: "partnerA",
      query: { brandId: "b-b1" },
    });
    assert.equal(r.status, 403);
  });

  it("partnerA can fetch configs filtered by their own brand", async () => {
    const r = await call("GET", "/api/admin/brand-network-configs", {
      as: "partnerA",
      query: { brandId: "b-a1" },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((c: any) => c.id), ["nc-a1"]);
  });

  it("admin sees all configs across orgs", async () => {
    const r = await call("GET", "/api/admin/brand-network-configs", { as: "admin" });
    assert.equal(r.status, 200);
    assert.ok(r.body.length >= 2);
  });

  it("partner with no organizationId is rejected with 403", async () => {
    const r = await call("GET", "/api/admin/brand-network-configs", { as: "partnerNoOrg" });
    assert.equal(r.status, 403);
  });

  it("by-type endpoint enforces brand scope too: partnerA fetching a B brand is 403", async () => {
    const r = await call("GET", "/api/admin/brand-network-configs/by-type", {
      as: "partnerA",
      query: { brandId: "b-b1", configType: "esim" },
    });
    assert.equal(r.status, 403);
  });

  it("by-type endpoint requires both brandId and configType (400)", async () => {
    const r = await call("GET", "/api/admin/brand-network-configs/by-type", {
      as: "admin",
      query: { brandId: "b-a1" },
    });
    assert.equal(r.status, 400);
  });
});

// ============================================================================
// Wholesale contracts (incl. document upload/delete)
// ============================================================================

describe("[integration] /api/admin/wholesale-contracts — partner org-scoping", () => {
  it("partnerA list returns only contracts for ORG_A brands", async () => {
    const r = await call("GET", "/api/admin/wholesale-contracts", { as: "partnerA" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((c: any) => c.id), ["c-a1"]);
  });

  it("partnerA cannot fetch a contract whose brand is ORG_B (403)", async () => {
    const r = await call("GET", "/api/admin/wholesale-contracts/c-b1", { as: "partnerA" });
    assert.equal(r.status, 403);
  });

  it("partnerA can fetch their own org's contract", async () => {
    const r = await call("GET", "/api/admin/wholesale-contracts/c-a1", { as: "partnerA" });
    assert.equal(r.status, 200);
    assert.equal(r.body.id, "c-a1");
  });

  it("admin sees all contracts and any single contract", async () => {
    assert.equal((await call("GET", "/api/admin/wholesale-contracts", { as: "admin" })).body.length, store.contracts.size);
    assert.equal((await call("GET", "/api/admin/wholesale-contracts/c-b1", { as: "admin" })).status, 200);
  });

  it("partnerA POST cannot create a contract for an ORG_B brand", async () => {
    const r = await call("POST", "/api/admin/wholesale-contracts", {
      as: "partnerA",
      body: { brandId: "b-b1" },
    });
    assert.equal(r.status, 403);
  });

  it("partnerA POST can create a contract for their own brand", async () => {
    const r = await call("POST", "/api/admin/wholesale-contracts", {
      as: "partnerA",
      body: { brandId: "b-a1" },
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.brandId, "b-a1");
  });

  it("partnerA PUT on an ORG_B contract is rejected with 403", async () => {
    const before = { ...store.contracts.get("c-b1")! };
    const r = await call("PUT", "/api/admin/wholesale-contracts/c-b1", {
      as: "partnerA",
      body: { brandId: "b-a1" },
    });
    assert.equal(r.status, 403);
    assert.deepEqual(store.contracts.get("c-b1"), before);
  });

  it("partnerA PUT cannot reassign their contract to an ORG_B brand", async () => {
    const r = await call("PUT", "/api/admin/wholesale-contracts/c-a1", {
      as: "partnerA",
      body: { brandId: "b-b1" },
    });
    assert.equal(r.status, 403);
  });

  it("partnerA DELETE on cross-org contract is rejected with 403", async () => {
    const r = await call("DELETE", "/api/admin/wholesale-contracts/c-b1", { as: "partnerA" });
    assert.equal(r.status, 403);
    assert.ok(store.contracts.has("c-b1"), "cross-org contract must remain");
  });

  it("partner with no organizationId is rejected with 403 on any contract route", async () => {
    assert.equal((await call("GET", "/api/admin/wholesale-contracts", { as: "partnerNoOrg" })).status, 403);
    assert.equal((await call("GET", "/api/admin/wholesale-contracts/c-a1", { as: "partnerNoOrg" })).status, 403);
    assert.equal((await call("POST", "/api/admin/wholesale-contracts", { as: "partnerNoOrg", body: { brandId: "b-a1" } })).status, 403);
  });
});

describe("[integration] /api/admin/wholesale-contracts/:id/document — partner org-scoping", () => {
  it("partnerA cannot upload a document to an ORG_B contract (403)", async () => {
    const r = await call("POST", "/api/admin/wholesale-contracts/c-b1/document", {
      as: "partnerA",
      body: { filename: "evil.pdf" },
    });
    assert.equal(r.status, 403);
    assert.equal(store.contracts.get("c-b1")!.documentFilename, "old.pdf", "ORG_B doc must be untouched");
  });

  it("partnerA can upload a document to their own contract", async () => {
    const r = await call("POST", "/api/admin/wholesale-contracts/c-a1/document", {
      as: "partnerA",
      body: { filename: "newA.pdf" },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.documentFilename, "newA.pdf");
  });

  it("partnerA cannot delete an ORG_B contract document (403)", async () => {
    const r = await call("DELETE", "/api/admin/wholesale-contracts/c-b1/document", { as: "partnerA" });
    assert.equal(r.status, 403);
    assert.ok(store.contracts.get("c-b1")!.documentUrl, "ORG_B doc URL must remain");
  });

  it("admin can delete any contract document", async () => {
    const r = await call("DELETE", "/api/admin/wholesale-contracts/c-b1/document", { as: "admin" });
    assert.equal(r.status, 200);
    assert.equal(r.body.documentUrl, null);
  });

  it("partner with no organizationId is rejected with 403 on document upload", async () => {
    const r = await call("POST", "/api/admin/wholesale-contracts/c-a1/document", {
      as: "partnerNoOrg",
      body: { filename: "x.pdf" },
    });
    assert.equal(r.status, 403);
  });
});

// ============================================================================
// Brand payment methods
// ============================================================================

describe("[integration] /api/admin/brand-payment-methods — partner org-scoping", () => {
  it("partnerA list returns only payment methods for ORG_A brands", async () => {
    const r = await call("GET", "/api/admin/brand-payment-methods", { as: "partnerA" });
    assert.equal(r.status, 200);
    assert.ok(r.body.every((p: any) => p.brandId === "b-a1" || p.brandId === "b-a2"));
    assert.ok(!r.body.some((p: any) => p.id === "pm-b1"));
  });

  it("partnerA cannot list payment methods filtered by an ORG_B brand", async () => {
    const r = await call("GET", "/api/admin/brand-payment-methods", {
      as: "partnerA",
      query: { brandId: "b-b1" },
    });
    assert.equal(r.status, 403);
  });

  it("partnerA cannot fetch an ORG_B payment method by id", async () => {
    const r = await call("GET", "/api/admin/brand-payment-methods/pm-b1", { as: "partnerA" });
    assert.equal(r.status, 403);
  });

  it("partnerA can fetch their own payment method by id", async () => {
    const r = await call("GET", "/api/admin/brand-payment-methods/pm-a1", { as: "partnerA" });
    assert.equal(r.status, 200);
    assert.equal(r.body.id, "pm-a1");
  });

  it("partnerA POST cannot attach a payment method to an ORG_B brand", async () => {
    const r = await call("POST", "/api/admin/brand-payment-methods", {
      as: "partnerA",
      body: { brandId: "b-b1", label: "stolen" },
    });
    assert.equal(r.status, 403);
  });

  it("partnerA PUT cannot update an ORG_B payment method", async () => {
    const r = await call("PUT", "/api/admin/brand-payment-methods/pm-b1", {
      as: "partnerA",
      body: { label: "renamed" },
    });
    assert.equal(r.status, 403);
    assert.equal(store.paymentMethods.get("pm-b1")!.label, "Visa B");
  });

  it("partnerA PUT cannot move their own payment method to an ORG_B brand", async () => {
    const r = await call("PUT", "/api/admin/brand-payment-methods/pm-a1", {
      as: "partnerA",
      body: { brandId: "b-b1" },
    });
    assert.equal(r.status, 403);
    assert.equal(store.paymentMethods.get("pm-a1")!.brandId, "b-a1");
  });

  it("partnerA DELETE on ORG_B payment method is rejected", async () => {
    const r = await call("DELETE", "/api/admin/brand-payment-methods/pm-b1", { as: "partnerA" });
    assert.equal(r.status, 403);
    assert.ok(store.paymentMethods.has("pm-b1"));
  });

  it("admin can read/write any payment method", async () => {
    assert.equal((await call("GET", "/api/admin/brand-payment-methods/pm-b1", { as: "admin" })).status, 200);
    const created = await call("POST", "/api/admin/brand-payment-methods", {
      as: "admin",
      body: { brandId: "b-b1", label: "admin-add" },
    });
    assert.equal(created.status, 201);
  });

  it("partner with no organizationId is rejected with 403", async () => {
    assert.equal((await call("GET", "/api/admin/brand-payment-methods", { as: "partnerNoOrg" })).status, 403);
    assert.equal((await call("POST", "/api/admin/brand-payment-methods", { as: "partnerNoOrg", body: { brandId: "b-a1" } })).status, 403);
  });
});

// ============================================================================
// Activity dashboard
//
// Task #204 spec: every Partner-guarded route family — including the activity
// dashboard — must 403 a partner without an organizationId. The registrar in
// `server/routes-partner.ts` enforces this with a `denyIfBlocked` call before
// the handler proper, so partners-without-org can no longer see global staff
// activity.
// ============================================================================

describe("[integration] /api/admin/activity-dashboard/* — partner reachability", () => {
  for (const path of [
    "/api/admin/activity-dashboard/feed",
    "/api/admin/activity-dashboard/leaderboard",
    "/api/admin/activity-dashboard/stats",
    "/api/admin/activity-dashboard/creators",
  ]) {
    it(`${path}: partnerA, admin, owner all 200`, async () => {
      assert.equal((await call("GET", path, { as: "partnerA" })).status, 200);
      assert.equal((await call("GET", path, { as: "admin" })).status, 200);
      assert.equal((await call("GET", path, { as: "owner" })).status, 200);
    });

    it(`${path}: agent/user → 403, anon → 401, partner-no-org → 403`, async () => {
      assert.equal((await call("GET", path, { as: "agent" })).status, 403);
      assert.equal((await call("GET", path, { as: "user" })).status, 403);
      assert.equal((await call("GET", path, { as: "anon" })).status, 401);
      // Per Task #204, partners without an org are blocked from every
      // partner-scoped route family — the registrar calls denyIfBlocked
      // up-front so they can't observe global staff activity.
      assert.equal((await call("GET", path, { as: "partnerNoOrg" })).status, 403);
    });
  }
});

// ============================================================================
// WNOC organizations / brands pickers
// ============================================================================

describe("[integration] /api/wnoc/organizations — partner org-scoping", () => {
  it("partnerA sees only their own org", async () => {
    const r = await call("GET", "/api/wnoc/organizations", { as: "partnerA" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((o: any) => o.id), [ORG_A]);
  });

  it("partnerB sees only their own org", async () => {
    const r = await call("GET", "/api/wnoc/organizations", { as: "partnerB" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.map((o: any) => o.id), [ORG_B]);
  });

  it("admin/owner see all organizations", async () => {
    const a = await call("GET", "/api/wnoc/organizations", { as: "admin" });
    assert.equal(a.status, 200);
    assert.ok(a.body.some((o: any) => o.id === ORG_A));
    assert.ok(a.body.some((o: any) => o.id === ORG_B));
    const o = await call("GET", "/api/wnoc/organizations", { as: "owner" });
    assert.equal(o.status, 200);
    assert.equal(o.body.length, a.body.length);
  });

  it("partner with no organizationId is rejected with 403", async () => {
    assert.equal((await call("GET", "/api/wnoc/organizations", { as: "partnerNoOrg" })).status, 403);
  });

  it("agent/user/anon are rejected", async () => {
    assert.equal((await call("GET", "/api/wnoc/organizations", { as: "agent" })).status, 403);
    assert.equal((await call("GET", "/api/wnoc/organizations", { as: "user" })).status, 403);
    assert.equal((await call("GET", "/api/wnoc/organizations", { as: "anon" })).status, 401);
  });
});

describe("[integration] /api/wnoc/brands — partner org-scoping", () => {
  it("partnerA sees only ORG_A brands", async () => {
    const r = await call("GET", "/api/wnoc/brands", { as: "partnerA" });
    assert.equal(r.status, 200);
    assert.ok(r.body.every((b: any) => b.organizationId === ORG_A));
    assert.ok(!r.body.some((b: any) => b.organizationId === ORG_B));
  });

  it("partnerB sees only ORG_B brands", async () => {
    const r = await call("GET", "/api/wnoc/brands", { as: "partnerB" });
    assert.equal(r.status, 200);
    assert.ok(r.body.every((b: any) => b.organizationId === ORG_B));
  });

  it("admin sees brands across orgs", async () => {
    const r = await call("GET", "/api/wnoc/brands", { as: "admin" });
    assert.equal(r.status, 200);
    const orgs = new Set(r.body.map((b: any) => b.organizationId));
    assert.ok(orgs.has(ORG_A) && orgs.has(ORG_B));
  });

  it("partner with no organizationId is rejected with 403", async () => {
    assert.equal((await call("GET", "/api/wnoc/brands", { as: "partnerNoOrg" })).status, 403);
  });
});

// ============================================================================
// Cross-cutting: admin "View as user" downgrade revokes Partner access
// ============================================================================

describe("[integration] view-as downgrade revokes Partner access", () => {
  it("admin viewing-as user is rejected from /api/admin/brands (effective role = user)", async () => {
    const r = await call("GET", "/api/admin/brands", { as: "admin", viewAs: "user" });
    assert.equal(r.status, 403);
  });

  it("admin viewing-as agent is rejected from /api/wnoc/brands (effective role = agent)", async () => {
    const r = await call("GET", "/api/wnoc/brands", { as: "admin", viewAs: "agent" });
    assert.equal(r.status, 403);
  });

  it("partner viewing-as user is still treated as partner (override only downgrades admin/owner)", async () => {
    const r = await call("GET", "/api/admin/brands", { as: "partnerA", viewAs: "user" });
    assert.equal(r.status, 200);
    assert.ok(r.body.every((b: any) => b.organizationId === ORG_A));
  });
});
