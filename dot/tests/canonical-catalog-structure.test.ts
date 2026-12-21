import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";

const schema = readFileSync(new URL("../shared/schema.ts", import.meta.url), "utf8");
const migration = readFileSync(
  new URL("../migrations/0022_canonical_catalog.sql", import.meta.url),
  "utf8",
);
const runtime = readFileSync(new URL("../server/canonical-catalog.ts", import.meta.url), "utf8");
const boss = readFileSync(new URL("../server/boss-repository.ts", import.meta.url), "utf8");
const subscriptions = readFileSync(new URL("../server/subscription-create.ts", import.meta.url), "utf8");
const startup = readFileSync(new URL("../server/index.ts", import.meta.url), "utf8");

describe("Task 834 canonical catalog structural invariants", () => {
  it("separates commercial and technical identity from immutable revisions", () => {
    for (const table of [
      "catalog_commercial_templates",
      "catalog_commercial_template_revisions",
      "catalog_technical_templates",
      "catalog_technical_template_revisions",
    ]) {
      assert.match(schema, new RegExp(`"${table}"`));
      assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`));
    }
    assert.match(migration, /catalog_reject_immutable_change/);
    assert.match(migration, /BEFORE UPDATE OR DELETE/);
  });

  it("makes compatibility versioned and setting ownership/dependencies explicit", () => {
    assert.match(schema, /catalogCompatibilityMappings[\s\S]*compatibilityVersion/);
    assert.match(schema, /catalogSettingTargets[\s\S]*ownerTarget[\s\S]*deliveryMode/);
    assert.match(schema, /catalogSettingDependencies[\s\S]*dependsOnSettingTargetId/);
    assert.match(migration, /UNIQUE\(commercial_revision_id, technical_revision_id, compatibility_version\)/);
    assert.match(migration, /mapping_kind text NOT NULL DEFAULT 'PRIMARY'/);
    assert.match(migration, /WHERE is_primary = true AND status = 'active'/);
    assert.match(migration, /requires exactly one active PRIMARY mapping/);
    assert.match(migration, /owner_target IN \('technical_catalog','boss','direct_ocs','direct_hss','direct_other'\)/);
    assert.match(migration, /delivery_mode IN \('internal_snapshot','boss_characteristic','direct_api','unbound'\)/);
    assert.match(migration, /'matrixx\.'\|\|k,'direct_ocs','unbound'/);
    assert.match(migration, /'boss','boss_characteristic',c\.is_required/);
  });

  it("scopes external identities by brand, environment, revision, and target", () => {
    assert.match(schema, /catalogExternalBindings[\s\S]*technicalRevisionId[\s\S]*brandId[\s\S]*environment[\s\S]*target/);
    assert.match(migration, /target IN \('boss','direct_ocs','direct_hss','direct_other'\)/);
    assert.match(migration, /environment IN \('staging','production','legacy_unknown'\)/);
    assert.match(migration, /'legacy_unknown','direct_hss'/);
    assert.match(boss, /source: "explicit_mapping"/);
    assert.match(boss, /catalogTechnicalComponents/);
    assert.match(boss, /catalogSettingTargets/);
    assert.match(migration, /FROM boss_catalog_offerings b[\s\S]*JOIN service_profiles sp ON sp\.id=b\.service_profile_id/);
  });

  it("preserves lineage and subscription/service-instance assignment history", () => {
    assert.match(schema, /catalogPlanLineage[\s\S]*parentPlanId[\s\S]*rootPlanId[\s\S]*lineageDepth/);
    assert.match(schema, /catalogAssignments[\s\S]*subscriptionId[\s\S]*serviceInstanceKey/);
    assert.match(schema, /catalogAssignments[\s\S]*originatingOrderId[\s\S]*externalServiceId/);
    assert.match(schema, /catalogAssignmentHistory[\s\S]*assignmentId[\s\S]*revision[\s\S]*snapshot/);
    assert.match(runtime, /serviceInstanceKey = `subscription:\$\{subscription\.id\}`/);
    assert.match(subscriptions, /await assignCanonicalSubscription\(sub\.id/);
    assert.match(runtime, /samePinnedPlan/);
    assert.match(migration, /user_id varchar REFERENCES users/);
    assert.match(migration, /originating_order_id integer REFERENCES orders/);
    assert.match(migration, /CREATE TRIGGER user_subscriptions_catalog_assignment/);
    assert.match(runtime, /pg_advisory_xact_lock/);
    assert.match(runtime, /canonicalDb\.transaction/);
  });

  it("quarantines ambiguous legacy mappings and never manufactures provider IDs", () => {
    assert.match(migration, /TECHNICAL_MAPPING_MISSING/);
    assert.match(migration, /EXTERNAL_TEMPLATE_UNVERIFIED/);
    assert.match(migration, /CANONICAL_ASSIGNMENT_MISSING/);
    assert.match(migration, /'quarantined',\s*false/);
    assert.match(migration, /Quarantined MATRIXX/);
    assert.doesNotMatch(migration, /binding:direct_ocs/);
    assert.match(migration, /'direct_ocs','unbound',NULL/);
    assert.match(migration, /catalog_technical_components/);
    assert.match(migration, /DIRECT_TARGET_BINDING_UNVERIFIED/);
  });

  it("has one concrete primary-writer rule and deterministic migration keys", () => {
    const primaryIndex = "catalog_compatibility_mapping_one_primary_idx";
    assert.equal(migration.split(primaryIndex).length - 1, 1);
    assert.ok(migration.includes("WHERE is_primary = true AND status = 'active'"));
    assert.ok(migration.includes("mapping_kind='PRIMARY' AND m.is_primary=true"));
    assert.ok(migration.includes("md5('commercial:plan:'||p.id)"));
    assert.ok(migration.includes("md5('technical:matrixx:'||m.id)"));
    assert.ok(migration.includes("md5('assignment:subscription:'||s.id)"));
    assert.ok(migration.includes("catalog_legacy_plan_technical_revision_id"));
    assert.ok(migration.includes("catalog_plan_parent_cycle"));
  });

  it("makes component writers unique and assignment history cardinality explicit", () => {
    const componentDdl = migration.slice(
      migration.indexOf("CREATE TABLE IF NOT EXISTS catalog_technical_components"),
      migration.indexOf("CREATE TABLE IF NOT EXISTS catalog_plan_lineage"),
    );
    assert.ok(componentDdl.includes("UNIQUE(technical_revision_id,component_key)"));
    assert.ok(componentDdl.includes("UNIQUE(technical_revision_id,component_key,owner_target,delivery_mode)"));
    assert.ok(componentDdl.includes("external_binding_id"));
    const assignmentDdl = migration.slice(
      migration.indexOf("CREATE TABLE IF NOT EXISTS catalog_assignments"),
      migration.indexOf("CREATE TABLE IF NOT EXISTS catalog_assignment_history"),
    );
    assert.ok(assignmentDdl.includes("subscription_id"));
    assert.ok(assignmentDdl.includes("originating_order_id"));
    assert.ok(assignmentDdl.includes("external_service_id"));
    assert.ok(migration.includes("UNIQUE(assignment_id, revision)"));
    assert.ok(migration.includes("catalog_require_open_technical_revision"));
    assert.ok(migration.includes("CREATE TRIGGER user_subscriptions_catalog_orderable"));
  });

  it("applies and hashes the canonical catalog migration during application startup", () => {
    assert.match(
      startup,
      /await exec\(CANONICAL_CATALOG_DDL\)/,
      "startup must execute the canonical migration after schema coverage",
    );
    assert.equal(
      startup.split(".update(CANONICAL_CATALOG_DDL)").length - 1,
      1,
      "startup migration hashing must include the canonical migration contents",
    );
    assert.match(
      startup,
      /new URL\("\.\.\/migrations\/0022_canonical_catalog\.sql", import\.meta\.url\)/,
    );
  });
});