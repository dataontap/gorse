import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { getDatabaseUrl } from "../shared/database-url";

test("application connection does not need either external database secret", () => {
  assert.equal(getDatabaseUrl({ DATABASE_URL: "managed-application-test" }), "managed-application-test");
  assert.equal(getDatabaseUrl({
    DATABASE_URL: "managed-application-test",
    EXTERNAL_DATABASE_URL: "unavailable-legacy-test",
    NEON_DATABASE_URL: "unavailable-source-test",
  }), "managed-application-test");
});

test("schema tooling uses the same managed-only resolver as the application", () => {
  const config = readFileSync(new URL("../drizzle.config.ts", import.meta.url), "utf8");
  assert.match(config, /import \{ getDatabaseUrl \} from ["']\.\/shared\/database-url["']/);
  assert.match(config, /url: getDatabaseUrl\(\)/);
  assert.doesNotMatch(config, /EXTERNAL_DATABASE_URL|NEON_DATABASE_URL/);
});

test("release checks require the managed database, not an external database", () => {
  const release = readFileSync(new URL("../server/release-gate.ts", import.meta.url), "utf8");
  assert.match(release, /name: "DATABASE_URL", category: "core", required: true/);
  assert.doesNotMatch(release, /name: "(EXTERNAL_DATABASE_URL|NEON_DATABASE_URL)"[^}\n]*required: true/);
});