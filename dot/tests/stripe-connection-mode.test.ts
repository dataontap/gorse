// The preview must never pick up the live Stripe account, or the live site the
// sandbox, whatever order the connections are listed in. No network is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ReplitConnectors } from "@replit/connectors-sdk";

process.env.REPLIT_CONNECTORS_HOSTNAME = "connectors.example.com";
ReplitConnectors.prototype.getProxyHeaders = async () => ({}) as any;
const { getUncachableStripeClient } = await import("../server/stripeClient");

async function connect(nodeEnv: string, keyFor: (environment: string | null) => string) {
  const savedFetch = globalThis.fetch, savedEnv = process.env.NODE_ENV;
  let asked: string | null = null;
  process.env.NODE_ENV = nodeEnv;
  globalThis.fetch = (async (url: any) => {
    asked = new URL(String(url)).searchParams.get("environment");
    return Response.json({ items: [{ settings: { secret: keyFor(asked) } }] });
  }) as any;
  try { await getUncachableStripeClient(); return asked; }
  finally { globalThis.fetch = savedFetch; process.env.NODE_ENV = savedEnv; }
}
const correct = (e: string | null) => (e === "production" ? "sk_live_x" : "sk_test_x");

test("each environment asks for its own Stripe connection", async () => {
  assert.equal(await connect("production", correct), "production");
  assert.equal(await connect("development", correct), "development");
});
test("a key of the wrong mode is refused", async () => {
  await assert.rejects(connect("development", () => "sk_live_x"), /not in test mode/);
  await assert.rejects(connect("production", () => "sk_test_x"), /not in live mode/);
});
