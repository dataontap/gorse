import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { sessionPool } from "../shared/db";
import { observabilityRouter } from "../server/routes-observability";

// Exercise the actual HTTP authorization boundary without touching network
// data or making a database connection.
describe("observability HTTP authorization", { concurrency: false }, () => {
  const org = "11111111-1111-4111-8111-111111111111";
  const otherOrg = "22222222-2222-4222-8222-222222222222";
  const id = "33333333-3333-4333-8333-333333333333";
  const originalQuery = sessionPool.query;
  let server: Server;
  let base: string;
  let calls: Array<{ sql: string; args: unknown[] }> = [];
  let snapshot: any;
  let segments: any[] = [];
  let immutableSourceChange = false;
  before(async () => {
    (sessionPool as any).query = async (sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (/immutable_source_metadata/.test(sql)) return { rows: immutableSourceChange ? [{ exists: true }] : [] };
      if (/FROM brands/.test(sql)) return { rows: [{ organization_id: otherOrg }] };
      if (/FROM observability_evidence_snapshots/.test(sql)) return { rows: [{ payload: snapshot }] };
      if (/INSERT INTO observability_segments/.test(sql)) {
        assert.match(sql, /environment/);
        const segment = { id: `${segments.length}`, name: args[0], organizationId: args[2], brandId: args[3], filters: JSON.parse(String(args[4])), environment: args[6] };
        segments.push(segment);
        return { rows: [segment] };
      }
      if (/FROM observability_segments/.test(sql)) {
        assert.match(sql, /environment = \$3/);
        return { rows: segments.filter(segment => !args[2] || segment.environment === args[2]) };
      }
      return { rows: [] };
    };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as any).session = {};
      (req as any).user = { id, role: req.header("x-test-role") || "user", organizationId: org };
      (req as any).isAuthenticated = () => req.header("x-test-auth") !== "no";
      next();
    });
    app.use("/obs", observabilityRouter);
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    base = `http://127.0.0.1:${(server.address() as any).port}/obs`;
  });
  beforeEach(() => {
    calls = [];
    segments = [];
    immutableSourceChange = false;
    snapshot = { evidenceId: id, evidenceVersion: "1.0", scope: {}, restrictedConsumerContext: false };
  });
  after(async () => {
    (sessionPool as any).query = originalQuery;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  const get = (path: string, role = "admin") => fetch(base + path, { headers: { "x-test-role": role } });

  it("denies unauthenticated and subscriber access before querying", async () => {
    assert.equal((await fetch(base + "/sources", { headers: { "x-test-auth": "no" } })).status, 401);
    assert.equal((await get("/sources", "user")).status, 403);
    assert.equal(calls.length, 0);
  });
  it("global means the operational caller organization", async () => {
    for (const role of ["admin", "agent"]) {
      const response = await get("/sources", role);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).scope.organizationId, org);
      assert.ok(calls.some((call) => /FROM data_sources/.test(call.sql) && call.args.includes(org)));
    }
  });
  it("denies cross-organization and cross-brand queries", async () => {
    assert.equal((await get(`/sources?organizationId=${otherOrg}`)).status, 403);
    assert.equal((await get(`/sources?brandId=${id}`)).status, 403);
    assert.equal(calls.filter((call) => /FROM data_sources/.test(call.sql)).length, 0);
  });
  it("does not return a global stored snapshot to scoped staff", async () => {
    assert.equal((await get(`/evidence/${id}`)).status, 403);
  });
  it("keeps restricted consumer snapshots Owner-only", async () => {
    snapshot.scope = { organizationId: org };
    snapshot.restrictedConsumerContext = true;
    assert.equal((await get(`/evidence/${id}`)).status, 403);
    const owner = await get(`/evidence/${id}`, "owner");
    assert.equal(owner.status, 200);
    assert.match(owner.headers.get("cache-control") ?? "", /no-store/);
  });
  it("denies operational source writes and consumer requests", async () => {
    for (const path of ["/sources", "/consumer/evidence"]) {
      const response = await fetch(base + path, {
        method: "POST", headers: { "x-test-role": "admin", "content-type": "application/json" }, body: "{}",
      });
      assert.equal(response.status, 403);
    }
    assert.equal(calls.length, 0);
  });
  it("round-trips staging and production segment scope without broadening", async () => {
    for (const environment of ["staging", "production"]) {
      const response = await fetch(base + "/segments", {
        method: "POST", headers: { "x-test-role": "admin", "content-type": "application/json" },
        body: JSON.stringify({ name: `${environment} segment`, scope: { organizationId: org, environment }, filters: [] }),
      });
      assert.equal(response.status, 201);
      assert.equal((await response.json()).segment.environment, environment);
    }
    for (const environment of ["staging", "production"]) {
      const response = await get(`/segments?environment=${environment}`);
      assert.equal(response.status, 200);
      const listed = (await response.json()).segments;
      assert.equal(listed.length, 1);
      assert.equal(listed[0].environment, environment);
    }
    const all = await (await get("/segments")).json();
    assert.deepEqual(all.segments.map((segment: any) => segment.environment), ["staging", "production"]);
  });
  it("refuses collection method changes after connection or history exists", async () => {
    immutableSourceChange = true;
    const response = await fetch(base + `/sources/${id}`, {
      method: "PATCH", headers: { "x-test-role": "owner", "content-type": "application/json" },
      body: JSON.stringify({ collectionMethod: "collector_bridge" }),
    });
    assert.equal(response.status, 409);
    const guard = calls.find(call => /immutable_source_metadata/.test(call.sql));
    assert.ok(guard);
    assert.match(guard.sql, /collection_method IS DISTINCT FROM/);
    assert.match(guard.sql, /observability_collector_connections/);
    assert.equal(calls.some(call => /^UPDATE data_sources/.test(call.sql)), false);
  });
});