/**
 * Real-pool coverage for the captive portal store.
 *
 * Set CAPTIVE_PORTAL_DB_TESTS=1 to run this against a disposable database.
 * The fixture uses a dedicated pool connection and session-local shadow
 * tables, so no persistent production rows are inserted, updated, or deleted.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

if (process.env.CAPTIVE_PORTAL_DB_TESTS !== "1") {
  describe("captive portal database integration", () => {
    it("requires CAPTIVE_PORTAL_DB_TESTS=1 and a disposable database", { skip: "opt-in isolated-pool test" }, () => {});
  });
} else {
  const { Pool } = await import("@neondatabase/serverless");
  const { drizzle } = await import("drizzle-orm/neon-serverless");
  const schema = await import("../shared/schema");
  const {
    CaptivePortalScopeError,
    getCaptivePortalSettings,
    resolveCanonicalPortalLine,
    saveCaptivePortalSettings,
  } = await import("../server/captive-portal-store");
  const { defaultCaptivePortalPolicy } = await import("../shared/captive-portal");

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("CAPTIVE_PORTAL_DB_TESTS=1 requires a database URL");

  describe("transactionDb-backed captive portal persistence and resolver", () => {
    it("round-trips enabled values and binds a carrier-branded line to its local plan brand", async () => {
      const pool = new Pool({ connectionString: databaseUrl, max: 1 });
      const client = await pool.connect();
      const isolatedDb = drizzle(client as any, { schema });
      const tempTables = [
        "users",
        "brands",
        "plans",
        "user_subscriptions",
        "oxio_lines",
        "captive_portal_settings",
        "captive_portal_settings_audit",
      ];

      try {
        // CTAS shadow tables preserve the real column names/types while
        // keeping every fixture row session-local and constraint-free.
        for (const table of tempTables) {
          await client.query(`CREATE TEMP TABLE ${table} AS TABLE public.${table} WITH NO DATA`);
        }
        const userId = "portal-isolated-user";
        const localBrandId = "local-tenant-brand";
        const carrierBrandId = "carrier-vno-brand";
        const planId = "local-wireless-plan";
        const subscriptionId = 900001;
        const lineId = "carrier-line-production";

        await client.query(
          `INSERT INTO users (id, email, role) VALUES ($1, $2, 'user')`,
          [userId, `${userId}@example.test`],
        );
        await client.query(
          `INSERT INTO brands (id, name, status) VALUES ($1, 'Local Tenant', 'active')`,
          [localBrandId],
        );
        await client.query(
          `INSERT INTO plans (id, name, eligibility, country, plan_class, recurrence, duration, price, service_type, status, brand_id)
           VALUES ($1, 'Local Wireless', 'Individual', ARRAY['US'], 'Base', 'Subscription', '30Days', '10.00', 'wireless', 'active', $2)`,
          [planId, localBrandId],
        );
        await client.query(
          `INSERT INTO user_subscriptions (id, user_id, plan_id, status, service_type)
           VALUES ($1, $2, $3, 'active', 'wireless')`,
          [subscriptionId, userId, planId],
        );
        await client.query(
          `INSERT INTO oxio_lines
             (user_id, subscription_id, oxio_end_user_id, line_id, brand_id, oxio_environment, status)
           VALUES ($1, $2, 'carrier-end-user', $3, $4, 'production', 'ACTIVATED')`,
          [userId, subscriptionId, lineId, carrierBrandId],
        );

        const resolved = await resolveCanonicalPortalLine(
          userId,
          "production",
          lineId,
          localBrandId,
          isolatedDb,
        );
        assert.equal(resolved.brandId, localBrandId);
        assert.equal(resolved.carrierBrandId, carrierBrandId);
        assert.equal(resolved.environment, "production");

        const saved = await saveCaptivePortalSettings({
          brandId: localBrandId,
          environment: "production",
          actorUserId: userId,
          policy: {
            ...defaultCaptivePortalPolicy,
            enabled: true,
            intent: "redirect",
            portalUrl: "https://portal.example.test",
          },
        }, isolatedDb);
        const loaded = await getCaptivePortalSettings(localBrandId, "production", isolatedDb);
        assert.equal(saved.enabled, true);
        assert.equal(loaded.enabled, true);
        assert.equal(loaded.portalUrl, "https://portal.example.test");
        assert.equal(loaded.version, saved.version);

        await client.query(
          `UPDATE oxio_lines SET archived_at = NOW() WHERE line_id = $1`,
          [lineId],
        );
        await assert.rejects(
          resolveCanonicalPortalLine(userId, "production", lineId, localBrandId, isolatedDb),
          (error: unknown) => error instanceof CaptivePortalScopeError && error.code === "line_not_owned",
        );
      } finally {
        client.release();
        await pool.end();
      }
    });
  });
}