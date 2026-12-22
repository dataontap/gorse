import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { sessionPool } from "../shared/db";
import { DEFAULT_TEMPLATE_UID } from "../shared/global-templates";
import { GLOBAL_TEMPLATE_UIDS, seedGlobalPlanTemplates } from "../server/plan-seed";
import { getGlobalTemplates } from "../server/storage";

describe("Dot global plan templates", () => {
  after(() => sessionPool.end());
  it("adds templates once and keeps later deletions", async () => {
    const client = await sessionPool.connect();
    try {
      await client.query("CREATE TEMP TABLE templates (LIKE public.templates INCLUDING DEFAULTS)");
      const count = async () => Number((await client.query("SELECT count(*) FROM templates")).rows[0].count);
      assert.equal(await seedGlobalPlanTemplates(client), 9);
      assert.equal(await seedGlobalPlanTemplates(client), 0);
      await client.query("DELETE FROM templates WHERE name = 'North America 45 Plan'");
      assert.equal(await seedGlobalPlanTemplates(client), 0);
      assert.equal(await count(), 8);
    } finally {
      await client.query("DROP TABLE IF EXISTS pg_temp.templates");
      client.release();
    }
  });
  it("shows them to users without a brand, GLOBAL PAYG first", async () => {
    const client = await sessionPool.connect();
    try { await seedGlobalPlanTemplates(client); } finally { client.release(); }
    const visible = await getGlobalTemplates({ brandIds: [] });
    assert.equal(visible[0].templateUid, DEFAULT_TEMPLATE_UID);
    assert.equal(visible[0].name, "GLOBAL PAYG");
    assert.ok(visible.every((t) => GLOBAL_TEMPLATE_UIDS.has(t.templateUid!)));
  });
});
