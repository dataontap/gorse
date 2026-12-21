import assert from "node:assert/strict";
import { test } from "node:test";
import { getDatabaseUrl } from "../shared/database-url";

test("application storage always selects the managed database", () => {
  assert.equal(getDatabaseUrl({
    DATABASE_URL: "managed-test-value",
    EXTERNAL_DATABASE_URL: "legacy-test-value",
    NEON_DATABASE_URL: "source-test-value",
  }), "managed-test-value");
});

test("application storage never falls back to migration sources", () => {
  assert.throws(() => getDatabaseUrl({
    EXTERNAL_DATABASE_URL: "legacy-test-value",
    NEON_DATABASE_URL: "source-test-value",
  }), /Replit-managed DATABASE_URL is required/);
});