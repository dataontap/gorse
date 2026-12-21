import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("managed application storage uses native PostgreSQL, not a Neon proxy", () => {
  const source = readFileSync(new URL("../shared/db.ts", import.meta.url), "utf8");
  assert.match(source, /from "drizzle-orm\/node-postgres"/);
  assert.match(source, /import \{ Pool \} from "pg"/);
  assert.doesNotMatch(source, /from ["'](?:@neondatabase|drizzle-orm\/neon|ws)/);
  assert.match(source, /export const db = drizzle\(applicationPool, \{ schema \}\)/);
  assert.match(source, /export const transactionDb = drizzle\(sessionPool, \{ schema \}\)/);
  assert.doesNotMatch(source, /fields: \[\]|rowCount: 0/);
});

test("native PostgreSQL is a direct runtime dependency", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(pkg.dependencies.pg);
});