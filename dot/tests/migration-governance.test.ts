import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("migration governance persistence is additive and history is immutable", () => {
  const ddl = source("migrations/0027_migration_governance_register.sql");
  assert.match(ddl, /migration_governance_entries/);
  assert.match(ddl, /migration_governance_entry_history/);
  assert.match(ddl, /migration_governance_history_immutable/);
  assert.match(ddl, /BEFORE UPDATE OR DELETE/);
  assert.match(ddl, /ON DELETE RESTRICT/);
  assert.doesNotMatch(ddl, /ON DELETE CASCADE/);
});

test("governance API is Owner-only, version-checked, and has no routing writer", () => {
  const route = source("server/routes-migration-governance.ts");
  const repository = source("server/migration/governance.ts");
  assert.match(route, /migrationGovernanceRouter\.use\(requireOwner\)/);
  assert.match(route, /expectedVersion/);
  assert.match(route, /routingWrites: false/);
  assert.match(route, /networkWrites: false/);
  assert.match(repository, /AND version=\$9/);
  assert.match(repository, /GOVERNANCE_VERSION_CONFLICT/);
  assert.match(repository, /ensureInitialMigrationGovernance/);
  assert.match(repository, /ON CONFLICT \(project_id,section,entry_key\) DO NOTHING/);
  assert.doesNotMatch(repository, /\bfetch\s*\(|from\s+["'][^"']*(?:routing|network|boss-client|oxio-client)/i);
});

test("governance sections retain separate cleanup, compensation, and platform boundaries", () => {
  const repository = source("server/migration/governance.ts");
  const component = source("client/src/components/migration-governance.tsx");
  for (const section of [
    "dependency", "open_decision", "lifecycle_ownership", "staged_runbook",
    "pre_cutover_cleanup", "post_cutover_compensation", "irreversible_boundary",
  ]) {
    assert.match(repository, new RegExp(`"${section}"`));
    assert.match(component, new RegExp(`"${section}"`));
  }
  assert.match(repository, /Legacy BrandVNO/);
  assert.match(repository, /"BOSS"/);
  assert.match(repository, /"Kloudville"/);
  assert.match(component, /Governance approvals do not certify adapters/);
});