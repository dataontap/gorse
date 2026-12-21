import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sessionPool } from "../shared/db";
import { cancelUserSubscription, createBrand, deleteBrand } from "../server/storage";
import { captureSubscriptionTransition } from "../server/reporting-capture";
import { clearAllDemoData, getDemoDataStatus } from "../server/demo-data-service";

describe("BrandIQ canonical database capture", () => {
  it("classifies demo facts, waits for confirmed activation, and deletes an unused brand", async () => {
    const client = await sessionPool.connect();
    const suffix = randomUUID();
    const lineId = `reporting-test-${suffix}`;
    const activationAt = new Date("2026-01-15T12:34:56.000Z");
    let organizationId = "";
    let createdBrandId: string | undefined;
    let cancellationUserId: string | undefined;
    let cancellationSubscriptionId: number | undefined;
    let restoredPlan: { id: string; brandId: string | null } | undefined;

    try {
      await client.query("BEGIN");
      const scope = await client.query<{
        user_id: string;
        subscription_id: number;
        plan_id: string;
        original_brand_id: string | null;
        brand_id: string;
        organization_id: string;
      }>(`
        SELECT u.id AS user_id, s.id AS subscription_id, p.id AS plan_id,
               p.brand_id AS original_brand_id,
               target_brand.id AS brand_id, target_brand.organization_id
        FROM user_subscriptions s
        JOIN users u ON u.id = s.user_id
        JOIN plans p ON p.id = s.plan_id
        CROSS JOIN LATERAL (
          SELECT id, organization_id
          FROM brands
          WHERE organization_id IS NOT NULL
          ORDER BY id
          LIMIT 1
        ) target_brand
        WHERE lower(u.email) NOT LIKE '%@wnoc-demo.example'
        LIMIT 1
      `);
      assert.equal(scope.rowCount, 1, "requires one live subscription fixture");
      const row = scope.rows[0];
      organizationId = row.organization_id;
      await client.query(`UPDATE plans SET brand_id = $1 WHERE id = $2`, [row.brand_id, row.plan_id]);
      const operator = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE id <> $1 ORDER BY id LIMIT 1`,
        [row.user_id],
      );
      assert.equal(operator.rowCount, 1);

      await client.query(
        `UPDATE users SET email = $1 WHERE id = $2`,
        [`reporting-trigger-${suffix}@wnoc-demo.example`, row.user_id],
      );
      const payment = await client.query<{ id: number }>(
        `INSERT INTO payments
           (user_id, subscription_id, amount, currency, status, payment_method, paid_at, created_at)
         VALUES ($1, $2, 12.34, 'USD', 'completed', 'test', now(), now())
         RETURNING id`,
        [row.user_id, row.subscription_id],
      );
      const demoFact = await client.query<{ provenance: string }>(
        `SELECT provenance
         FROM reporting_facts
         WHERE source_system = 'payments' AND source_event_id = $1 AND event_type = 'revenue'`,
        [String(payment.rows[0].id)],
      );
      assert.deepEqual(demoFact.rows, [{ provenance: "demo" }]);
      const deletedDemo = await client.query(
        `DELETE FROM reporting_facts
         WHERE source_system = 'payments' AND source_event_id = $1 AND event_type = 'revenue'`,
        [String(payment.rows[0].id)],
      );
      assert.equal(deletedDemo.rowCount, 1, "explicit demo facts remain lifecycle-clearable");

      const featureCountBefore = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n
         FROM reporting_facts
         WHERE source_system = 'users'
           AND source_event_id LIKE $1
           AND event_type = 'feature_change'`,
        [`${row.user_id}:roaming_enabled:%`],
      );
      const currentPreference = await client.query<{ enabled: string | null }>(
        `SELECT connectivity_prefs->>'roamingEnabled' AS enabled FROM users WHERE id = $1`,
        [row.user_id],
      );
      const nextPreference = currentPreference.rows[0].enabled !== "true";
      await client.query(
        `UPDATE users
         SET connectivity_prefs = jsonb_set(COALESCE(connectivity_prefs, '{}'::jsonb), '{roamingEnabled}', to_jsonb($1::boolean), true)
         WHERE id = $2`,
        [nextPreference, row.user_id],
      );
      const featureFacts = await client.query<{ feature: string; action: string; n: number }>(
        `SELECT feature, action, count(*)::int AS n
         FROM reporting_facts
         WHERE source_system = 'users'
           AND source_event_id LIKE $1
           AND event_type = 'feature_change'
         GROUP BY feature, action`,
        [`${row.user_id}:roaming_enabled:%`],
      );
      assert.equal(
        featureFacts.rows.reduce((sum, fact) => sum + fact.n, 0),
        featureCountBefore.rows[0].n + 1,
        "one canonical subscriber preference update emits exactly one feature fact",
      );
      assert.ok(featureFacts.rows.some((fact) =>
        fact.feature === "roaming_enabled" && fact.action === (nextPreference ? "added" : "removed")));

      const topUpUserId = randomUUID();
      await client.query(
        `INSERT INTO users (id, email, role) VALUES ($1, $2, 'user')`,
        [topUpUserId, `reporting-topup-${suffix}@wnoc-demo.example`],
      );
      const voidedTopUp = await client.query<{ id: number }>(
        `INSERT INTO user_subscriptions (user_id, plan_id, status, metadata)
         VALUES ($1, $2, 'created', '{"topUp":true,"reservationToken":"reporting-test"}'::jsonb)
         RETURNING id`,
        [topUpUserId, row.plan_id],
      );
      await client.query(
        `UPDATE user_subscriptions
         SET status = 'cancelled', cancelled_at = now(),
             metadata = metadata || '{"voidReason":"carrier attach failed"}'::jsonb
         WHERE id = $1`,
        [voidedTopUp.rows[0].id],
      );
      const voidedTopUpFact = await client.query(
        `SELECT 1 FROM reporting_facts
         WHERE source_system = 'user_subscriptions'
           AND source_event_id = $1
           AND event_type = 'disconnection'`,
        [`${voidedTopUp.rows[0].id}:cancelled`],
      );
      assert.equal(voidedTopUpFact.rowCount, 0, "failed top-up reservations are not service disconnections");

      const browserDevice = await client.query<{ id: number }>(
        `INSERT INTO device_history
           (user_id, subscription_id, imei, device_type, metadata)
         VALUES ($1, $2, 'aaaaaaaaaaaaaaaaaaaa', 'phone',
                 '{"identitySource":"browser_fingerprint","userAgent":"Browser A"}'::jsonb)
         RETURNING id`,
        [row.user_id, row.subscription_id],
      );
      await client.query(
        `UPDATE device_history SET imei = 'bbbbbbbbbbbbbbbbbbbb', updated_at = now() WHERE id = $1`,
        [browserDevice.rows[0].id],
      );
      const browserImeiFacts = await client.query(
        `SELECT 1 FROM reporting_facts
         WHERE source_system = 'device_history'
           AND source_event_id LIKE $1
           AND event_type = 'imei_change'`,
        [`${browserDevice.rows[0].id}:imei_change:%`],
      );
      assert.equal(browserImeiFacts.rowCount, 0, "browser/User-Agent changes are not trusted IMEI changes");

      const verifiedDevice = await client.query<{ id: number }>(
        `INSERT INTO device_history
           (user_id, subscription_id, imei, device_type, metadata)
         VALUES ($1, $2, 'cccccccccccccccccccc', 'phone',
                 '{"identitySource":"carrier_verified"}'::jsonb)
         RETURNING id`,
        [row.user_id, row.subscription_id],
      );
      await client.query(
        `UPDATE device_history SET imei = 'dddddddddddddddddddd', updated_at = now() WHERE id = $1`,
        [verifiedDevice.rows[0].id],
      );
      const verifiedImeiFacts = await client.query(
        `SELECT 1 FROM reporting_facts
         WHERE source_system = 'device_history'
           AND source_event_id LIKE $1
           AND event_type = 'imei_change'`,
        [`${verifiedDevice.rows[0].id}:imei_change:%`],
      );
      assert.equal(verifiedImeiFacts.rowCount, 1, "verified hardware identity changes remain reportable");

      const planFeatureFactsBefore = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM reporting_facts WHERE source_system = 'plans' AND event_type = 'feature_change'`,
      );
      await client.query(
        `UPDATE plans SET shortcode_611_enabled = NOT COALESCE(shortcode_611_enabled, false) WHERE id = $1`,
        [row.plan_id],
      );
      const planFeatureFactsAfter = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM reporting_facts WHERE source_system = 'plans' AND event_type = 'feature_change'`,
      );
      assert.equal(planFeatureFactsAfter.rows[0].n, planFeatureFactsBefore.rows[0].n, "catalogue shortcode edits do not masquerade as subscriber lifecycle changes");

      const supportedPort = await client.query<{ id: string }>(
        `INSERT INTO port_requests
           (direction, phone_number, status, requestor_name, submitted_by,
            target_subscription_id, target_brand_id, created_at, updated_at)
         VALUES ('inbound', '+15550000001', 'completed', 'Reporting test',
                 $1, $2, $3, $4, $4)
         RETURNING id`,
        [operator.rows[0].id, row.subscription_id, row.brand_id, activationAt],
      );
      const attributedPort = await client.query<{ brand_id: string }>(
        `SELECT brand_id
         FROM reporting_facts
         WHERE source_system = 'port_requests' AND source_event_id = $1 AND event_type = 'activation'`,
        [`${supportedPort.rows[0].id}:completed`],
      );
      assert.deepEqual(attributedPort.rows, [{ brand_id: row.brand_id }], "port fact follows the target subscription, not the staff submitter");

      const unsupportedPort = await client.query<{ id: string }>(
        `INSERT INTO port_requests
           (direction, phone_number, status, requestor_name, submitted_by, created_at, updated_at)
         VALUES ('outbound', '+15550000002', 'completed', 'Unsupported reporting test', $1, $2, $2)
         RETURNING id`,
        [operator.rows[0].id, activationAt],
      );
      const unsupportedFact = await client.query(
        `SELECT 1 FROM reporting_facts
         WHERE source_system = 'port_requests' AND source_event_id = $1`,
        [`${unsupportedPort.rows[0].id}:completed`],
      );
      assert.equal(unsupportedFact.rowCount, 0, "ports without a verified target remain unavailable");

      await client.query(
        `INSERT INTO oxio_lines
           (user_id, subscription_id, oxio_end_user_id, line_id, country_code, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'US', 'PENDING', $5, $5)`,
        [row.user_id, row.subscription_id, `end-user-${suffix}`, lineId, activationAt],
      );
      const beforeActivation = await client.query(
        `SELECT 1 FROM reporting_facts
         WHERE source_system = 'oxio_lines' AND source_event_id = $1 AND event_type = 'activation'`,
        [`${lineId}:activation`],
      );
      assert.equal(beforeActivation.rowCount, 0, "pending lines are not completed activations");

      await client.query(
        `UPDATE oxio_lines SET status = 'ACTIVATED', updated_at = $1 WHERE line_id = $2`,
        [activationAt, lineId],
      );
      const afterActivation = await client.query<{ occurred_at: string }>(
        `SELECT occurred_at::text
         FROM reporting_facts
         WHERE source_system = 'oxio_lines' AND source_event_id = $1 AND event_type = 'activation'`,
        [`${lineId}:activation`],
      );
      assert.equal(afterActivation.rowCount, 1);
      assert.equal(new Date(afterActivation.rows[0].occurred_at).toISOString(), activationAt.toISOString());

      const legacyReactivationLineId = `reporting-legacy-reactivation-${suffix}`;
      await client.query(
        `INSERT INTO oxio_lines
           (user_id, subscription_id, oxio_end_user_id, line_id, country_code, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'US', 'ACTIVATED', $5, $5)`,
        [row.user_id, row.subscription_id, `end-user-reactivation-${suffix}`, legacyReactivationLineId, activationAt],
      );
      await client.query(
        `UPDATE oxio_lines SET activation_observed_at = NULL WHERE line_id = $1`,
        [legacyReactivationLineId],
      );
      await client.query(
        `DELETE FROM reporting_facts
         WHERE source_system = 'oxio_lines' AND source_event_id = $1 AND provenance = 'demo'`,
        [`${legacyReactivationLineId}:activation`],
      );
      await client.query(
        `UPDATE oxio_lines SET status = 'PAUSED', updated_at = now() WHERE line_id = $1`,
        [legacyReactivationLineId],
      );
      await client.query(
        `UPDATE oxio_lines SET status = 'ACTIVATED', updated_at = now() WHERE line_id = $1`,
        [legacyReactivationLineId],
      );
      const legacyReactivation = await client.query(
        `SELECT 1 FROM reporting_facts
         WHERE source_system = 'oxio_lines'
           AND source_event_id = $1
           AND event_type = 'activation'`,
        [`${legacyReactivationLineId}:activation`],
      );
      const legacyReactivationEvidence = await client.query(
        `SELECT activation_observed_at::text
         FROM oxio_lines
         WHERE line_id = $1`,
        [legacyReactivationLineId],
      );
      assert.equal(legacyReactivation.rowCount, 0, "legacy reactivation is not counted as a new-number activation");
      assert.equal(
        legacyReactivationEvidence.rows[0].activation_observed_at,
        null,
        "reactivation does not invent first-activation evidence",
      );

      const lateLineId = `reporting-late-link-${suffix}`;
      await client.query(
        `INSERT INTO oxio_lines
           (user_id, oxio_end_user_id, line_id, country_code, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'US', 'ACTIVATED', $4, $4)`,
        [row.user_id, `end-user-late-${suffix}`, lateLineId, activationAt],
      );
      await client.query(
        `UPDATE oxio_lines SET status = 'PAUSED', updated_at = now() WHERE line_id = $1`,
        [lateLineId],
      );
      await client.query(
        `UPDATE oxio_lines SET subscription_id = $1, updated_at = now() WHERE line_id = $2`,
        [row.subscription_id, lateLineId],
      );
      const lateActivation = await client.query<{ occurred_at: string }>(
        `SELECT occurred_at::text FROM reporting_facts
         WHERE source_system = 'oxio_lines'
           AND source_event_id = $1
           AND event_type = 'activation'`,
        [`${lateLineId}:activation`],
      );
      assert.equal(lateActivation.rowCount, 1, "late subscription linkage emits preserved activation evidence");
      assert.equal(new Date(lateActivation.rows[0].occurred_at).toISOString(), activationAt.toISOString());

      const legacyLineId = `reporting-legacy-link-${suffix}`;
      const legacyLine = await client.query<{ id: string }>(
        `INSERT INTO oxio_lines
           (user_id, oxio_end_user_id, line_id, country_code, status, created_at, updated_at)
         VALUES ($1, $2, $3, 'US', 'ACTIVATED', $4, $4)
         RETURNING id`,
        [row.user_id, `end-user-legacy-${suffix}`, legacyLineId, activationAt],
      );
      await client.query(
        `UPDATE oxio_lines SET activation_observed_at = NULL WHERE line_id = $1`,
        [legacyLineId],
      );
      await client.query(
        `UPDATE oxio_lines SET status = 'DEACTIVATED', updated_at = now() WHERE line_id = $1`,
        [legacyLineId],
      );
      await client.query(
        `UPDATE oxio_lines SET subscription_id = $1, updated_at = now() WHERE line_id = $2`,
        [row.subscription_id, legacyLineId],
      );
      const legacyActivation = await client.query(
        `SELECT 1 FROM reporting_facts
         WHERE source_system = 'oxio_lines'
           AND source_event_id = $1
           AND event_type = 'activation'`,
        [`${legacyLineId}:activation`],
      );
      assert.equal(legacyActivation.rowCount, 0, "legacy active lines never invent an activation timestamp at link time");
      const legacyGap = await client.query(
        `SELECT 1 FROM reporting_facts
         WHERE source_system = 'oxio_lines'
           AND source_event_id = $1
           AND event_type = 'coverage_gap'
           AND category = 'activation:pending-attribution-v2'`,
        [`${legacyLine.rows[0].id}:activation-attribution-gap`],
      );
      assert.equal(legacyGap.rowCount, 1, "unknown late attribution explicitly invalidates activation coverage");
      await client.query("ROLLBACK");

      restoredPlan = { id: row.plan_id, brandId: row.original_brand_id };
      await sessionPool.query(`UPDATE plans SET brand_id = $1 WHERE id = $2`, [row.brand_id, row.plan_id]);
      cancellationUserId = randomUUID();
      await sessionPool.query(
        `INSERT INTO users (id, email, role) VALUES ($1, $2, 'user')`,
        [cancellationUserId, `crm-cancel-${suffix}@wnoc-demo.example`],
      );
      const cancellationSub = await sessionPool.query<{ id: number }>(
        `INSERT INTO user_subscriptions (user_id, plan_id, status)
         VALUES ($1, $2, 'active') RETURNING id`,
        [cancellationUserId, row.plan_id],
      );
      cancellationSubscriptionId = cancellationSub.rows[0].id;
      await cancelUserSubscription(cancellationSubscriptionId);
      const cancellationFact = await sessionPool.query<{ provenance: string }>(
        `SELECT provenance FROM reporting_facts
         WHERE source_system = 'user_subscriptions'
           AND source_event_id = $1
           AND event_type = 'disconnection'`,
        [`${cancellationSubscriptionId}:cancelled`],
      );
      assert.deepEqual(cancellationFact.rows, [{ provenance: "demo" }], "CRM/storage cancellation is visible before any restart backfill");
      await sessionPool.query(
        `DELETE FROM reporting_facts
         WHERE source_system = 'user_subscriptions' AND source_event_id = $1`,
        [`${cancellationSubscriptionId}:cancelled`],
      );
      await sessionPool.query(`DELETE FROM user_subscriptions WHERE id = $1`, [cancellationSubscriptionId]);
      cancellationSubscriptionId = undefined;
      await sessionPool.query(`DELETE FROM users WHERE id = $1`, [cancellationUserId]);
      cancellationUserId = undefined;
      await sessionPool.query(`UPDATE plans SET brand_id = $1 WHERE id = $2`, [restoredPlan.brandId, restoredPlan.id]);
      restoredPlan = undefined;

      const brand = await createBrand({
        name: `Reporting deletion test ${suffix}`,
        organizationId,
      });
      createdBrandId = brand.id;
      const markerCount = await sessionPool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM reporting_facts
         WHERE brand_id = $1 AND event_type = 'coverage_started'`,
        [createdBrandId],
      );
      assert.equal(markerCount.rows[0].n, 10);
      await deleteBrand(createdBrandId);
      const remaining = await sessionPool.query(
        `SELECT 1 FROM brands WHERE id = $1`,
        [createdBrandId],
      );
      assert.equal(remaining.rowCount, 0);
      createdBrandId = undefined;
    } finally {
      try {
        await client.query("ROLLBACK");
      } catch {}
      client.release();
      if (createdBrandId) {
        await sessionPool.query(
          `DELETE FROM reporting_facts WHERE brand_id = $1 AND event_type = 'coverage_started'`,
          [createdBrandId],
        );
        await sessionPool.query(`DELETE FROM brands WHERE id = $1`, [createdBrandId]);
      }
      if (cancellationSubscriptionId) {
        await sessionPool.query(
          `DELETE FROM reporting_facts
           WHERE source_system = 'user_subscriptions' AND source_event_id = $1`,
          [`${cancellationSubscriptionId}:cancelled`],
        ).catch(() => undefined);
        await sessionPool.query(`DELETE FROM user_subscriptions WHERE id = $1`, [cancellationSubscriptionId]).catch(() => undefined);
      }
      if (cancellationUserId) {
        await sessionPool.query(`DELETE FROM users WHERE id = $1`, [cancellationUserId]).catch(() => undefined);
      }
      if (restoredPlan) {
        await sessionPool.query(`UPDATE plans SET brand_id = $1 WHERE id = $2`, [restoredPlan.brandId, restoredPlan.id]).catch(() => undefined);
      }
    }
  });

  it("labels demo subscription transitions and removes legacy contamination through unified clear", async () => {
    const suffix = randomUUID();
    const userId = randomUUID();
    let subscriptionId: number | undefined;
    let planRestore: { id: string; brandId: string | null } | undefined;
    const eventIds: number[] = [];
    try {
      const scope = await sessionPool.query<{
        plan_id: string;
        original_brand_id: string | null;
        brand_id: string;
        organization_id: string;
      }>(`
        SELECT p.id AS plan_id, p.brand_id AS original_brand_id,
               target_brand.id AS brand_id, target_brand.organization_id
        FROM plans p
        CROSS JOIN LATERAL (
          SELECT id, organization_id
          FROM brands
          WHERE organization_id IS NOT NULL
          ORDER BY id
          LIMIT 1
        ) target_brand
        ORDER BY p.id
        LIMIT 1
      `);
      assert.equal(scope.rowCount, 1);
      const row = scope.rows[0];
      planRestore = { id: row.plan_id, brandId: row.original_brand_id };
      await sessionPool.query(`UPDATE plans SET brand_id = $1 WHERE id = $2`, [row.brand_id, row.plan_id]);
      await sessionPool.query(
        `INSERT INTO users (id, email, role) VALUES ($1, $2, 'user')`,
        [userId, `reporting-transition-${suffix}@wnoc-demo.example`],
      );
      const subscription = await sessionPool.query<{ id: number }>(
        `INSERT INTO user_subscriptions (user_id, plan_id, status)
         VALUES ($1, $2, 'active') RETURNING id`,
        [userId, row.plan_id],
      );
      subscriptionId = subscription.rows[0].id;
      const event = await sessionPool.query<{ id: number; created_at: Date }>(
        `INSERT INTO subscription_events
           (subscription_id, user_id, event_type, from_state, to_state)
         VALUES ($1, $2, 'service_suspended', 'active', 'suspended')
         RETURNING id, created_at`,
        [subscriptionId, userId],
      );
      eventIds.push(event.rows[0].id);
      await captureSubscriptionTransition(
        {
          id: subscriptionId,
          userId,
          planId: row.plan_id,
          status: "suspended",
          activatedAt: null,
          cancelledAt: null,
        },
        {
          id: event.rows[0].id,
          eventType: "service_suspended",
          fromState: "active",
          toState: "suspended",
          createdAt: new Date(event.rows[0].created_at),
        },
      );
      const helperFact = await sessionPool.query<{ provenance: string }>(
        `SELECT provenance FROM reporting_facts
         WHERE source_system = 'subscription_events'
           AND source_event_id = $1
           AND event_type = 'subscription_state_transition'`,
        [String(event.rows[0].id)],
      );
      assert.deepEqual(helperFact.rows, [{ provenance: "demo" }]);

      const legacyEvent = await sessionPool.query<{ id: number }>(
        `INSERT INTO subscription_events
           (subscription_id, user_id, event_type, from_state, to_state)
         VALUES ($1, $2, 'legacy_demo_transition', 'active', 'suspended')
         RETURNING id`,
        [subscriptionId, userId],
      );
      eventIds.push(legacyEvent.rows[0].id);
      await sessionPool.query(
        `INSERT INTO reporting_facts (
           organization_id, brand_id, event_type, occurred_at, source_system,
           source_event_id, provenance, action
         ) VALUES ($1, $2, 'subscription_state_transition', now(),
                   'subscription_events', $3, 'live', 'legacy_demo_transition')`,
        [row.organization_id, row.brand_id, String(legacyEvent.rows[0].id)],
      );

      const status = await getDemoDataStatus();
      assert.ok(status.areas.reportingFacts >= 2, "status includes demo and legacy live-labelled transition facts");
      const cleared = await clearAllDemoData();
      assert.ok(cleared.reportingFacts >= 2, "unified clear removes both transition fact variants");
      const residue = await sessionPool.query(
        `SELECT 1 FROM reporting_facts
         WHERE source_system = 'subscription_events'
           AND source_event_id = ANY($1::text[])`,
        [eventIds.map(String)],
      );
      assert.equal(residue.rowCount, 0);
      subscriptionId = undefined;
      await sessionPool.query(`UPDATE plans SET brand_id = $1 WHERE id = $2`, [planRestore.brandId, planRestore.id]);
      planRestore = undefined;
    } finally {
      const cleanup = await sessionPool.connect();
      try {
        await cleanup.query("BEGIN");
        await cleanup.query(`SET LOCAL app.brandiq_demo_cleanup = 'on'`);
        if (eventIds.length > 0) {
          await cleanup.query(
            `DELETE FROM reporting_facts
             WHERE source_system = 'subscription_events'
               AND source_event_id = ANY($1::text[])`,
            [eventIds.map(String)],
          );
        }
        await cleanup.query("COMMIT");
      } catch {
        await cleanup.query("ROLLBACK").catch(() => undefined);
      } finally {
        cleanup.release();
      }
      if (subscriptionId) {
        await sessionPool.query(`DELETE FROM user_subscriptions WHERE id = $1`, [subscriptionId]).catch(() => undefined);
      }
      await sessionPool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => undefined);
      if (planRestore) {
        await sessionPool.query(`UPDATE plans SET brand_id = $1 WHERE id = $2`, [planRestore.brandId, planRestore.id]).catch(() => undefined);
      }
    }
  });
});