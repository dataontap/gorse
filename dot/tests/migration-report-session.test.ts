import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { createMigrationReportsRouter } from "../server/routes-migration-reports";

const projectId = "11111111-1111-4111-8111-111111111111";

async function fixture(reload: (session: any, ownerId: string, callback: (error?: Error) => void) => void) {
  const ownerId = randomUUID();
  const app = express();
  let audits = 0;
  app.use((req, _res, next) => {
    (req as any).user = { id: ownerId, role: "owner" };
    const session: any = { clerkAuth: { clerkUserId: `clerk_${ownerId}`, clerkSessionId: "sess", boundAt: Date.now() } };
    session.reload = (callback: (error?: Error) => void) => reload(session, ownerId, callback);
    (req as any).session = session;
    (req as any).isAuthenticated = () => true;
    next();
  });
  app.use(createMigrationReportsRouter({
    collect: async () => ({
      projectId, projectName: "Synthetic", reportId: randomUUID(), templateVersion: "test",
      generatedAt: new Date().toISOString(), dataAsOf: new Date().toISOString(), sections: [],
    }),
    render: async () => Buffer.from("%PDF-1.7 fixture"),
    resolvePrincipal: async (session: any) => {
      const subject = session?.clerkAuth?.clerkUserId as string | undefined;
      return subject?.startsWith("clerk_") ? subject.slice("clerk_".length) : undefined;
    },
    query: async (sql) => {
      if (sql.includes("INSERT")) audits++;
      return { rows: sql.includes("FROM users") ? [{ id: ownerId }] : [] };
    },
  }));
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/projects/${projectId}/report.pdf`, { method: "POST" });
    return { response, audits };
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("download rechecks stored session for logout, role-view downgrade and changed principal", async () => {
  for (const reload of [
    (_session: any, _owner: string, done: (e?: Error) => void) => done(new Error("session missing")),
    (session: any, _owner: string, done: () => void) => { session.viewAsRole = "admin"; done(); },
    (session: any, _owner: string, done: () => void) => { session.clerkAuth.clerkUserId = "clerk_different-owner"; done(); },
  ]) {
    const { response, audits } = await fixture(reload);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "no-store, private");
    assert.equal(audits, 0);
  }
});

test("unchanged Owner session receives PDF with no-store headers", async () => {
  const { response, audits } = await fixture((_session, _owner, done) => done());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(audits, 2);
});