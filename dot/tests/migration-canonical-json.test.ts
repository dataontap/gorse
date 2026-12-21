import assert from "node:assert/strict";
import test from "node:test";
import { canonicalMigrationJson } from "../shared/migration";

test("migration checksums ignore object key order, preserve arrays, and exclude omitted optional keys", () => {
  const first = [{ sourceKey: "synthetic", attributes: { z: 1, a: true }, provenance: { synthetic: true } }];
  const reordered = [{ provenance: { synthetic: true }, observedAt: undefined, attributes: { a: true, z: 1 }, sourceKey: "synthetic" }];
  assert.equal(canonicalMigrationJson(first), canonicalMigrationJson(reordered));
  assert.notEqual(canonicalMigrationJson([1, 2]), canonicalMigrationJson([2, 1]));
  assert.notEqual(canonicalMigrationJson({ n: 1 }), canonicalMigrationJson({ n: "1" }));
});