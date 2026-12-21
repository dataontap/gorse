#!/usr/bin/env tsx
import { randomUUID } from "crypto";
import express from "express";
import type { Server } from "http";
import { setupCustomGptEsimAction } from "../server/custom-gpt-esim-action";
import { db } from "../shared/db";
import { sql } from "drizzle-orm";

const secret = `test-${randomUUID()}`;
process.env.CUSTOM_GPT_ESIM_BEARER_SECRET = secret;
await db.execute(sql`
  CREATE TABLE IF NOT EXISTS custom_gpt_esim_rate_limits (
    key_digest TEXT PRIMARY KEY, scope TEXT NOT NULL, request_count INTEGER NOT NULL,
    window_ends_at TIMESTAMP NOT NULL
  )
`);
const calls: string[] = [];
const app = express();
app.use(express.json());
setupCustomGptEsimAction(app, async (email) => {
  calls.push(email);
  return {
    outcome: email.startsWith("yes")
      ? "delivery_requested"
      : email.startsWith("fail")
        ? "delivery_failed"
        : "ineligible",
  };
});
const server = await new Promise<Server>((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const address = server.address();
if (!address || typeof address === "string") throw new Error("No test port");
const url = `http://127.0.0.1:${address.port}/api/external/v1/custom-gpt/esim/resend`;
const post = (email: string, bearer = secret) => fetch(url, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
  body: JSON.stringify({ email }),
});
try {
  if ((await post("yes@example.com", "wrong")).status !== 401) throw new Error("Unauthorized request accepted");
  if ((await post("not-an-email")).status !== 400) throw new Error("Invalid email accepted");
  const ok = await post("YES@Example.com");
  const okText = await ok.text();
  if (ok.status !== 200 || calls[0] !== "yes@example.com") {
    throw new Error(`Normalized delivery failed: status=${ok.status} calls=${JSON.stringify(calls)} body=${okText}`);
  }
  if (/yes@example|qr|lpa|iccid|msisdn|activation.?code/i.test(okText)) throw new Error("Success response leaked data");
  const no = await post("no@example.com");
  const noText = await no.text();
  if (no.status !== 404 || !noText.includes("request an invitation")) throw new Error("Unsafe ineligible response");
  const failed = await post("fail@example.com");
  if (failed.status !== no.status || await failed.text() !== noText) {
    throw new Error("Delivery failure and ineligible responses must be indistinguishable");
  }
  for (let i = 0; i < 3; i++) await post("limit@example.com");
  if ((await post("limit@example.com")).status !== 429) throw new Error("Target throttling failed");
  // A second app instance must observe the same target quota from Postgres.
  const app2 = express();
  app2.use(express.json());
  setupCustomGptEsimAction(app2, async () => ({ outcome: "ineligible" }));
  const server2 = await new Promise<Server>((resolve) => {
    const s = app2.listen(0, "127.0.0.1", () => resolve(s));
  });
  const address2 = server2.address();
  if (!address2 || typeof address2 === "string") throw new Error("No second test port");
  const cross = await fetch(`http://127.0.0.1:${address2.port}/api/external/v1/custom-gpt/esim/resend`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: JSON.stringify({ email: "limit@example.com" }),
  });
  await new Promise<void>((resolve) => server2.close(() => resolve()));
  if (cross.status !== 429) throw new Error("Cross-instance target throttling failed");

  // Distinct targets isolate and exercise the source quota.
  let sourceStatus = 0;
  for (let i = 0; i < 31; i++) sourceStatus = (await post(`source-${i}@example.com`)).status;
  if (sourceStatus !== 429) throw new Error("Source throttling failed");
  const schema = await import("fs").then((fs) => fs.readFileSync("docs/custom-gpt-esim-resend-openapi.yaml", "utf8"));
  if ((schema.match(/operationId:/g) || []).length !== 1) throw new Error("OpenAPI must expose exactly one Action");
  console.log("Custom GPT eSIM Action auth, normalization, safe responses, throttling, and schema passed");
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}