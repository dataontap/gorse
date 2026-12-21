import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { sessionPool } from "../shared/db";
import {
  canAccessLegacySource,
  legacyOrganizationScope,
  legacySourceCreate,
  legacySourceUpdate,
} from "../server/observability-source-access";

describe("legacy data-source observability guard", { concurrency: false }, () => {
  const originalQuery = sessionPool.query;
  afterEach(() => { (sessionPool as any).query = originalQuery; });

  it("refuses managed sources before a generic read/update/toggle/delete can mutate", async () => {
    const calls: string[] = [];
    (sessionPool as any).query = async (sql: string) => {
      calls.push(sql);
      return { rows: [{ organization_id: "org-a", observability_managed: true }] };
    };
    assert.equal(await canAccessLegacySource("managed-source", { role: "admin", organizationId: "org-a" }), false);
    assert.equal(await canAccessLegacySource("managed-source", { role: "owner" }), false);
    assert.equal(calls.every((sql) => /^SELECT\b/i.test(sql.trim())), true);
  });

  it("scopes a generic admin to its organization while preserving Owner global legacy access", async () => {
    (sessionPool as any).query = async () => ({ rows: [{ organization_id: "org-a", observability_managed: false }] });
    assert.equal(await canAccessLegacySource("legacy-source", { role: "admin", organizationId: "org-a" }), true);
    assert.equal(await canAccessLegacySource("legacy-source", { role: "admin", organizationId: "org-b" }), false);
    assert.equal(legacyOrganizationScope({ role: "admin", organizationId: "org-a" }, "org-b"), "org-a");
    assert.equal(legacyOrganizationScope({ role: "owner" }), undefined);
  });

  it("rejects observability/auth configuration injection rather than stripping it", () => {
    assert.equal(legacySourceUpdate({ name: "safe", authConfig: { token: "no" } }), null);
    assert.equal(legacySourceUpdate({ restrictedSource: true }), null);
    assert.equal(legacySourceUpdate({ freshnessSlaSeconds: 60 }), null);
    assert.equal(legacySourceCreate({ name: "safe", sourceType: "api_poll", observabilityManaged: true }), null);
    assert.equal(legacySourceCreate({ name: "safe", sourceType: "api_poll", authConfig: { token: "no" } }), null);
    assert.equal(legacySourceCreate({ name: "safe", sourceType: "api_poll", createdBy: "attacker" }), null);
    assert.deepEqual(legacySourceUpdate({ name: "safe", pollingInterval: 60 }), { name: "safe", pollingInterval: 60 });
  });
});