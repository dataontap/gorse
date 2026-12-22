// A returning visitor (session cookie expired, client_uat present) is sent to
// Clerk to refresh. In production that redirect must stay on the app's own
// domain. No network, database or real credentials are used.
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";

async function refreshRedirect(nodeEnv: string, keyType: "live" | "test") {
  // Import first: the database module validates its own production settings.
  const { clerkRequestMiddleware } = await import("../server/clerk-auth");
  const saved = { ...process.env };
  process.env.NODE_ENV = nodeEnv;
  process.env.CLERK_PUBLISHABLE_KEY = `pk_${keyType}_` + Buffer.from("clerk.app.example.com$").toString("base64");
  process.env.CLERK_SECRET_KEY = `sk_${keyType}_placeholder`;
  delete process.env.CLERK_PROXY_URL;
  const app = express();
  app.use(clerkRequestMiddleware());
  app.get("*", (_req, res) => { res.send("page"); });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    return await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/home`, {
      redirect: "manual",
      headers: {
        "x-forwarded-host": "app.example.com", "x-forwarded-proto": "https",
        "sec-fetch-dest": "document", accept: "text/html", cookie: "__client_uat=1700000000",
      },
    });
  } finally {
    server.close();
    process.env = saved;
  }
}

test("production session refresh uses the app's own Clerk proxy", async () => {
  const res = await refreshRedirect("production", "live");
  assert.equal(res.status, 307);
  const target = new URL(res.headers.get("location")!);
  assert.equal(target.origin + target.pathname, "https://app.example.com/api/__clerk/v1/client/handshake");
});
