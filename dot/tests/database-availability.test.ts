import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { DatabaseAvailability } from "../server/database-availability";
import { isDatabaseConnectionError, observeDatabaseQueries } from "../shared/database-errors";

test("database outage gates sessions and mutations and recovers without replay", async () => {
  const availability = new DatabaseAvailability();
  const app = express();
  let downstreamCalls = 0;
  app.use(availability.middleware);
  app.use((_req, res) => { downstreamCalls++; res.json({ ok: true }); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    assert.equal((await fetch(base + "/health/live")).status, 200);
    assert.equal((await fetch(base + "/health/ready")).status, 503);
    const error = Object.assign(new Error("password authentication failed PRIVATE_PROVIDER_DETAIL"), { code: "28P01" });
    assert.equal(await availability.probe(async () => { throw error; }), false);
    availability.ready = true; // runtime outage after successful initialization
    const page = await fetch(base + "/", { headers: { Accept: "text/html" } });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.match(await page.text(), /Temporarily unavailable/);
    for (const [path, method] of [
      ["/api/auth/link", "POST"], ["/mcp", "POST"], ["/webhook", "POST"],
      ["/api/admin/migration/projects", "GET"],
    ]) {
      const response = await fetch(base + path, { method });
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("retry-after"), "30");
      const body = await response.text();
      assert.match(body, /database_unavailable/);
      assert.doesNotMatch(body, /PRIVATE_PROVIDER_DETAIL|password|neondb_owner/);
    }
    assert.equal((await fetch(base + "/", { method: "HEAD" })).status, 200);
    assert.equal(downstreamCalls, 0);
    assert.equal(await availability.probe(async () => ({ rows: [{ ok: 1 }] })), true);
    assert.equal((await fetch(base + "/health/ready")).status, 200);
    assert.equal((await fetch(base + "/api/auth/user")).status, 200);
    assert.equal(downstreamCalls, 1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("recovering database does not expose a partially initialized app", async () => {
  const availability = new DatabaseAvailability();
  availability.markUnavailable();
  await availability.probe(async () => undefined);
  assert.equal(availability.ready, false);
});

test("database classification does not suppress unrelated fatal errors", async () => {
  assert.equal(isDatabaseConnectionError(new TypeError("Cannot read properties of undefined")), false);
  assert.equal(isDatabaseConnectionError(Object.assign(new Error("missing table"), { code: "42P01" })), false);
  assert.equal(isDatabaseConnectionError(new Error("Connection terminated unexpectedly")), true);
  assert.equal(isDatabaseConnectionError(Object.assign(new Error("bad password"), { code: "28P01" })), true);
  await assert.rejects(new DatabaseAvailability().probe(async () => { throw new Error("programming bug"); }), /programming bug/);
});

test("first failing asynchronous query completes its request with 503", async () => {
  const availability = new DatabaseAvailability();
  availability.ready = true;
  const pool = { query: async () => { throw Object.assign(new Error("PRIVATE_PROVIDER_DETAIL"), { code: "28P01" }); } };
  observeDatabaseQueries(pool);
  const app = express();
  app.use(availability.middleware);
  app.get("/api/data", (_req, _res, next) => { pool.query().catch(next); });
  app.use((error: any, _req: any, res: any, _next: any) => {
    if (!res.headersSent) res.status(500).json({ message: error.message });
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  try {
    const result = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/data`, { signal: AbortSignal.timeout(2000) });
    assert.equal(result.status, 503);
    assert.doesNotMatch(await result.text(), /PRIVATE_PROVIDER_DETAIL/);
    assert.equal(availability.unavailable, true);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});