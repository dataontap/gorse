import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";
import { normalizePlanBalancePage } from "../server/oxio-plan-balances";
import { formatDataBalanceKB, planBalanceEndpoint } from "../client/src/lib/plan-balances";

const guidePath = "attached_assets/OXIO_API_QUICKSTART_GUIDE_1775017508485.md";
const sections = [
  readFileSync("README.md", "utf8").split("### OXIO Remaining Plan Data\n")[1]?.split("\n### AI / LLM")[0],
  readFileSync(guidePath, "utf8").split("## 5. Read Remaining Plan Data\n")[1]?.split("\n## Complete Python Example")[0],
];

test("remaining-balance documentation examples match the real normalization and binary formatter", () => {
  for (const section of sections) {
    assert.ok(section, "remaining-data section must exist");
    assert.equal((section.match(/^```/gm) ?? []).length % 2, 0, "closed code fences");
    const examples = [...section.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => JSON.parse(match[1]));
    assert.equal(examples.length, 2, "one carrier and one matching application response");
    const [carrier, app] = examples;
    const scope = { lineId: "example-carrier-line", brandId: "example-carrier-brand" };
    assert.deepEqual(app.lines[0].plans, normalizePlanBalancePage(carrier, scope));
    assert.equal(app.unit, "KB");
    assert.equal(app.lines[0].status, "fresh");
    assert.equal(app.lines[0].error, null);
    assert.ok(Number.isFinite(Date.parse(app.lines[0].updatedAt)));
    const bucket = app.lines[0].plans[0].dataBalances[0];
    assert.equal(bucket.labelId, "00000000-0000-0000-0000-000000000000");
    assert.equal(formatDataBalanceKB(bucket.initialKB), "1 GB");
    assert.equal(formatDataBalanceKB(bucket.remainingKB), "512 MB");
    assert.equal(bucket.unlimited, false);
    assert.ok(section.includes(planBalanceEndpoint()));
    assert.ok(section.includes(planBalanceEndpoint("{id}").replace("%7Bid%7D", "{id}")));
    for (const endpoint of [
      "/api/v1/me/plan-balances?refresh=1",
      "/api/user360/users/{id}/plan-balances?refresh=1",
      "/v3/lines/{lineId}/user-plans?page=1&perPage=50",
    ]) assert.ok(section.includes(endpoint), endpoint);
    assert.match(section, /unverified/);
    assert.match(section, /user-confirmed allocation contract/);
  }
});

test("documentation references the existing protected sources and links", () => {
  const routes = readFileSync("server/routes.ts", "utf8");
  assert.match(routes, /app\.get\("\/api\/admin\/docs\/readme", requireAdmin/);
  assert.match(routes, /app\.get\("\/api\/admin\/developer\/docs\/quickstart", requireAdmin/);
  assert.ok(routes.includes('"README.md"'));
  assert.ok(routes.includes(`"${guidePath.split("/")[1]}"`));
  const portal = readFileSync("client/src/pages/admin-developers.tsx", "utf8");
  assert.ok(portal.includes('queryKey: ["/api/admin/developer/docs/quickstart"]'));
  const readme = readFileSync("README.md", "utf8");
  assert.ok(readme.includes("[OXIO Remaining Plan Data](#oxio-remaining-plan-data)"));
  assert.ok(readme.includes(`](${guidePath})`));
  assert.ok(existsSync(guidePath));
});