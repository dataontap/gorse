import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canonicalSatelliteTemplates,
  reconcileCanonicalSatelliteTemplates,
  SATELLITE_TEMPLATE_UIDS,
} from "../server/plan-seed";

describe("global satellite templates", () => {
  it("defines the four satellite boosters with the requested cadence, price, and hotspot policy", () => {
    const boosters = canonicalSatelliteTemplates.filter((template) => template.planData.planClass === "Booster");
    assert.equal(boosters.length, 4);

    const expected = [
      ["Satellite Premium Monthly", "CalendarMonth", "30.00", "Premium", true],
      ["Satellite Basic Monthly", "CalendarMonth", "10.00", "Basic", false],
      ["Satellite Premium Yearly", "365Days", "129.00", "Premium", true],
      ["Satellite Basic Yearly", "365Days", "69.00", "Basic", false],
    ];
    for (const [name, duration, price, tier, hotspot] of expected) {
      const template = boosters.find((candidate) => candidate.name === name);
      assert.ok(template);
      assert.equal(template.isGlobal, true);
      assert.equal(template.planData.recurrence, "Subscription");
      assert.equal(template.planData.duration, duration);
      assert.equal(template.planData.price, price);
      assert.equal(template.planData.enableSatellite, true);
      assert.equal(template.planData.satelliteTier, tier);
      assert.equal(template.planData.enableHotspot, hotspot);
      assert.equal(template.planData.hotspotPolicy, hotspot ? "Unrestricted" : "Blocked");
    }
  });

  it("defines both Premium Global Wireless base templates with included satellite service", () => {
    const bases = canonicalSatelliteTemplates.filter((template) => template.planData.planClass === "Base");
    assert.equal(bases.length, 2);

    for (const [amount, price] of [[50, "100.00"], [100, "200.00"]] as const) {
      const template = bases.find((candidate) => candidate.planData.generalDataAmount === amount);
      assert.ok(template);
      assert.equal(template.isGlobal, true);
      assert.equal(template.planData.duration, "CalendarMonth");
      assert.equal(template.planData.price, price);
      assert.equal(template.planData.enableHotspot, true);
      assert.equal(template.planData.hotspotPolicy, "Unrestricted");
      assert.equal(template.planData.voiceType, "Unlimited");
      assert.equal(template.planData.smsType, "Unlimited");
      assert.deepEqual(template.planData.country, ["US", "CA", "MX"]);
      assert.deepEqual(template.planData.roamingCountries, ["US", "CA", "MX"]);
      assert.equal(template.planData.satelliteTier, "Premium");
      assert.equal(template.planData.satellitePremiumPrice, "0.00");
      assert.deepEqual(template.associatedIds, [SATELLITE_TEMPLATE_UIDS.premiumMonthly]);
    }
  });

  it("inserts only missing stable identities and does not update existing templates", async () => {
    const existing = new Set([SATELLITE_TEMPLATE_UIDS.basicMonthly]);
    const inserts: unknown[][] = [];
    const client = {
      async query(_sql: string, params: unknown[]) {
        const uid = String(params[0]);
        if (existing.has(uid)) return { rowCount: 0 };
        existing.add(uid);
        inserts.push(params);
        return { rowCount: 1 };
      },
    };

    await reconcileCanonicalSatelliteTemplates(client);
    await reconcileCanonicalSatelliteTemplates(client);

    assert.equal(inserts.length, 5);
    assert.equal(existing.size, 6);
    assert.equal(inserts.some((params) => params[0] === SATELLITE_TEMPLATE_UIDS.basicMonthly), false);
  });
});