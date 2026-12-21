import assert from "node:assert/strict";
import fs from "node:fs";

// shared/db validates this at module load; this script never opens a connection.
process.env.DATABASE_URL ||= "postgres://validation.invalid/task780";

const { serializeFreeEsimCheckout } = await import("../server/free-esim-checkout");
const { FREE_ESIM_CHECKOUT_STATUSES } = await import("../shared/schema");

const secret = "your_opaque_resume_token_here";
const checkout = serializeFreeEsimCheckout({
  id: "checkout-1",
  apiVersion: "v1",
  userId: "current-user",
  status: "quoted",
  createIdempotencyKey: "create-key",
  resumeTokenHash: secret,
  planId: null,
  countryCode: "US",
  preferredAreaCode: null,
  quoteSubtotalCents: 0,
  quoteTaxCents: 0,
  quoteTotalCents: 0,
  quoteCurrency: "USD",
  subscriptionId: null,
  lineId: null,
  failureCode: null,
  failureMessage: null,
  confirmedAt: null,
  completedAt: null,
  cancelledAt: null,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
});

assert.deepEqual(checkout.quote, {
  subtotalCents: 0,
  taxCents: 0,
  totalCents: 0,
  currency: "USD",
  paymentRequired: false,
});
const output = JSON.stringify(checkout);
assert(!output.includes(secret), "resume digest leaked from checkout model");
assert(!output.includes("Idempotency"), "idempotency key leaked from checkout model");
assert.deepEqual(FREE_ESIM_CHECKOUT_STATUSES, [
  "draft", "quoted", "awaiting_identity", "awaiting_confirmation", "confirmed",
  "subscription_creating", "line_provisioning", "esim_ready", "completed", "failed", "cancelled",
]);

const serviceSource = fs.readFileSync("server/free-esim-checkout.ts", "utf8");
assert(!/from\s+["']\.\/oxio-client["']/.test(serviceSource), "pilot imports carrier client");
assert(!/from\s+["']\.\/oxio-line-provisioning["']/.test(serviceSource), "pilot imports carrier provisioner");
assert(serviceSource.includes("INTERNAL_FREE_ESIM_ENABLE_CANONICAL_PROVISIONING"));
assert(serviceSource.includes("retryFreeEsimCheckout"));
assert(serviceSource.includes("eq(freeEsimCheckouts.userId, userId)"), "ownership scope missing");

const routesSource = fs.readFileSync("server/routes-free-esim-checkout.ts", "utf8");
assert(routesSource.includes("INTERNAL_TEST_MCP_USER_ID"), "internal pilot principal gate missing");

const indexSource = fs.readFileSync("server/index.ts", "utf8");
assert(indexSource.includes("external\\/v1\\/free-esim"), "sensitive-log exclusion missing");

console.log("Task #780 free eSIM checkout validation passed");
process.exit(0);