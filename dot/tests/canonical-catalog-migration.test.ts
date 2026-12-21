import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { drizzle } from "drizzle-orm/neon-serverless";
import * as schema from "../shared/schema";
import { sessionPool } from "../shared/db";
import { recordCanonicalPlanRevision } from "../server/canonical-catalog";

test("canonical catalog migration enforces behavioral invariants", { timeout: 120_000 }, async () => {
  const client = await sessionPool.connect();
  try {
    await client.query("BEGIN");
    const candidates = await client.query<{ id: string }>(
      `SELECT id FROM plans WHERE service_profile_id IS NOT NULL ORDER BY id LIMIT 5`,
    );
    assert.ok(candidates.rows.length >= 5, "fixture needs five catalog plans");
    const [cycleA, cycleB, orphanParent, orphanChild] = candidates.rows;
    const baselineCycleLineage = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM catalog_plan_lineage
        WHERE plan_id IN ($1,$2)`,
      [cycleA.id, cycleB.id],
    );
    const baselineOrphanLineage = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM catalog_plan_lineage
        WHERE plan_id IN ($1,$2)`,
      [orphanParent.id, orphanChild.id],
    );
    await client.query(
      `UPDATE plans
          SET parent_plan_id=CASE WHEN id=$1 THEN $2 ELSE $1 END
        WHERE id IN ($1,$2)`,
      [cycleA.id, cycleB.id],
    );
    await client.query(
      `UPDATE plans SET parent_plan_id='task834-missing-parent'
        WHERE id=$1`,
      [orphanParent.id],
    );
    await client.query(
      `UPDATE plans SET parent_plan_id=$1 WHERE id=$2`,
      [orphanParent.id, orphanChild.id],
    );
    const templateFixture = await client.query<{ id: number }>(
      `INSERT INTO templates(name,plan_data,is_global)
       VALUES('Task 834 migration fixture','{}'::json,false)
       RETURNING id`,
    );
    await client.query(
      `INSERT INTO matrixx_service_configs(
         id,template_id,config_name,config_data,status
       ) VALUES(
         'task834-matrixx-fixture',$1,'Task 834 MATRIXX','{}'::jsonb,'setup'
       )`,
      [templateFixture.rows[0].id],
    );
    const bossFixture = await client.query(
      `INSERT INTO boss_catalog_offerings(
         id,brand_id,environment,external_offering_id,code,name,
         lifecycle_status,source_state,service_profile_id
       )
       SELECT 'task834-boss-fixture',b.id,'staging',
              'task834-offering','task834-code','Task 834 BOSS',
              'active','live',sp.id
         FROM brands b
         CROSS JOIN service_profiles sp
        LIMIT 1
       RETURNING id`,
    );
    assert.equal(bossFixture.rows.length, 1, "fixture needs one brand and service profile");

    const migration = await readFile("migrations/0022_canonical_catalog.sql", "utf8");
    await client.query(migration);
    const transactionalDb = drizzle(client, { schema });

    // Regression: a runtime-created revision can receive an operator mapping
    // before the next startup. The legacy backfill infers a different
    // technical revision; its old targeted ON CONFLICT clause did not catch
    // the partial one-primary index in that state.
    const operatorPlan = await client.query<{ id: string }>(
      `INSERT INTO plans
         SELECT (jsonb_populate_record(
           NULL::plans,
           to_jsonb(p) || jsonb_build_object(
             'id','task834-operator-rerun-plan',
             'name','Task 834 operator rerun fixture',
             'status','active',
             'version',1,
             'parent_plan_id',NULL,
             'ocs_enabled',false,
             'hss_enabled',false
           )
         )).*
           FROM plans p
          WHERE p.id=$1
        RETURNING id`,
      [candidates.rows[4].id],
    );
    assert.equal(operatorPlan.rows.length, 1);
    const operatorInitial = await recordCanonicalPlanRevision(operatorPlan.rows[0].id, {
      database: transactionalDb,
    });
    assert.ok(operatorInitial);
    // A technical-only change must replace a known inferred mapping even
    // though commercialPlanSnapshot intentionally excludes qci_priority.
    await client.query(
      `UPDATE plans
          SET qci_priority=COALESCE(qci_priority,0)+1
        WHERE id=$1`,
      [operatorPlan.rows[0].id],
    );
    const inferredTechnicalChange = await recordCanonicalPlanRevision(operatorPlan.rows[0].id, {
      database: transactionalDb,
    });
    assert.ok(inferredTechnicalChange);
    assert.equal(
      inferredTechnicalChange!.commercialRevision.id,
      operatorInitial!.commercialRevision.id,
    );
    assert.notEqual(
      inferredTechnicalChange!.technicalRevision.id,
      operatorInitial!.technicalRevision.id,
    );
    assert.notEqual(inferredTechnicalChange!.mapping.id, operatorInitial!.mapping.id);
    assert.equal(
      (inferredTechnicalChange!.mapping.constraints as { source?: string }).source,
      "plans.service_profile_id",
    );
    const operatorReplacementTechnical = await client.query<{ id: string }>(
      `SELECT id
         FROM catalog_technical_template_revisions
        WHERE lifecycle_status='active'
          AND effective_to IS NULL
          AND definition_sealed_at IS NOT NULL
          AND id<>$1
          AND NOT EXISTS (
            SELECT 1
              FROM catalog_technical_template_revisions successor
             WHERE successor.supersedes_revision_id=catalog_technical_template_revisions.id
          )
        ORDER BY id
        LIMIT 1`,
      [operatorInitial!.technicalRevision.id],
    );
    assert.equal(operatorReplacementTechnical.rows.length, 1, "fixture needs a replacement technical revision");
    await client.query(
      `UPDATE catalog_compatibility_mappings
          SET is_primary=false,status='deprecated',effective_to=NOW()
        WHERE commercial_revision_id=$1
          AND is_primary=true
          AND effective_to IS NULL`,
      [operatorInitial!.commercialRevision.id],
    );
    const latestOperatorMapping = await client.query<{ version: number }>(
      `SELECT compatibility_version AS version
         FROM catalog_compatibility_mappings
        WHERE commercial_revision_id=$1
        ORDER BY compatibility_version DESC
        LIMIT 1`,
      [operatorInitial!.commercialRevision.id],
    );
    const replacementMapping = await client.query<{ id: string }>(
      `INSERT INTO catalog_compatibility_mappings(
         commercial_revision_id,technical_revision_id,compatibility_version,
         mapping_kind,is_primary,status,constraints,reviewed_by_user_id
       ) VALUES(
         $1,$2,$3,'PRIMARY',true,'active','{}'::jsonb,
         (SELECT id FROM users ORDER BY id LIMIT 1)
       )
       RETURNING id`,
      [
        operatorInitial!.commercialRevision.id,
        operatorReplacementTechnical.rows[0].id,
        (latestOperatorMapping.rows[0]?.version ?? 0) + 1,
      ],
    );
    assert.equal(replacementMapping.rows.length, 1);
    await client.query(
      `UPDATE catalog_plan_lineage
          SET technical_revision_id=$1,compatibility_mapping_id=$2
        WHERE plan_id=$3`,
      [
        operatorReplacementTechnical.rows[0].id,
        replacementMapping.rows[0].id,
        operatorPlan.rows[0].id,
      ],
    );
    const rerecordedOperator = await recordCanonicalPlanRevision(operatorPlan.rows[0].id, {
      database: transactionalDb,
    });
    assert.ok(rerecordedOperator);
    assert.equal(rerecordedOperator!.mapping.id, replacementMapping.rows[0].id);
    assert.equal(rerecordedOperator!.technicalRevision.id, operatorReplacementTechnical.rows[0].id);
    const operatorLineage = await client.query<{
      technical_revision_id: string;
      compatibility_mapping_id: string;
    }>(
      `SELECT technical_revision_id,compatibility_mapping_id
         FROM catalog_plan_lineage
        WHERE plan_id=$1`,
      [operatorPlan.rows[0].id],
    );
    assert.deepEqual(operatorLineage.rows[0], {
      technical_revision_id: operatorReplacementTechnical.rows[0].id,
      compatibility_mapping_id: replacementMapping.rows[0].id,
    });
    await client.query(migration);
    const operatorMappingState = await client.query<{
      status: string;
      is_primary: number;
      effective_to: string | null;
    }>(
      `SELECT status,is_primary::int AS is_primary,effective_to::text
         FROM catalog_compatibility_mappings
        WHERE id=$1`,
      [replacementMapping.rows[0].id],
    );
    assert.deepEqual(operatorMappingState.rows[0], {
      status: "active",
      is_primary: 1,
      effective_to: null,
    });
    const operatorOriginalState = await client.query<{
      status: string;
      is_primary: number;
      effective_to: string | null;
    }>(
      `SELECT status,is_primary::int AS is_primary,effective_to::text
         FROM catalog_compatibility_mappings
        WHERE id=$1`,
      [operatorInitial!.mapping.id],
    );
    assert.equal(operatorOriginalState.rows[0]?.status, "deprecated");
    assert.equal(operatorOriginalState.rows[0]?.is_primary, 0);
    assert.ok(operatorOriginalState.rows[0]?.effective_to);
    const inferredOriginalState = await client.query<{
      status: string;
      is_primary: number;
      effective_to: string | null;
    }>(
      `SELECT status,is_primary::int AS is_primary,effective_to::text
         FROM catalog_compatibility_mappings
        WHERE id=$1`,
      [inferredTechnicalChange!.mapping.id],
    );
    assert.equal(inferredOriginalState.rows[0]?.status, "deprecated");
    assert.equal(inferredOriginalState.rows[0]?.is_primary, 0);
    assert.ok(inferredOriginalState.rows[0]?.effective_to);
    const operatorHistory = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM catalog_compatibility_mappings
        WHERE commercial_revision_id=$1`,
      [operatorInitial!.commercialRevision.id],
    );
    assert.equal(operatorHistory.rows[0].count, 3);

    const dynamicTemplate = await client.query<{ id: number; template_uid: string | null }>(
      `INSERT INTO templates(name,plan_data,is_global)
       VALUES('Task 834 dynamic canonical identity fixture','{}'::json,true)
       RETURNING id,template_uid`,
    );
    const dynamicTemplateRow = dynamicTemplate.rows[0];
    const dynamicStableKey =
      `legacy-template:${dynamicTemplateRow.template_uid ?? dynamicTemplateRow.id}`;
    const dynamicIdentity = await client.query<{ id: string }>(
      `INSERT INTO catalog_commercial_templates(
         stable_key,legacy_template_id,name,lifecycle_status
       ) VALUES($1,$2,'Task 834 dynamic canonical identity fixture','quarantined')
       RETURNING id`,
      [dynamicStableKey, dynamicTemplateRow.id],
    );
    await client.query(
      `INSERT INTO matrixx_service_configs(
         id,template_id,config_name,config_data,status
       ) VALUES(
         'task834-dynamic-matrixx-fixture',$1,'Task 834 dynamic MATRIXX','{}'::jsonb,'setup'
       )`,
      [dynamicTemplateRow.id],
    );
    const dynamicTechnicalIdentity = await client.query<{ id: string }>(
      `INSERT INTO catalog_technical_templates(
         stable_key,name,lifecycle_status
       ) VALUES('matrixx:task834-dynamic-matrixx-fixture',
                'Task 834 dynamic MATRIXX','quarantined')
       RETURNING id`,
    );
    await recordCanonicalPlanRevision(candidates.rows[4].id, {
      database: transactionalDb,
    });
    await client.query(migration);
    const dynamicRevision = await client.query<{ id: string; template_id: string }>(
      `SELECT id,template_id
         FROM catalog_commercial_template_revisions
        WHERE template_id=$1
        ORDER BY revision`,
      [dynamicIdentity.rows[0].id],
    );
    assert.equal(dynamicRevision.rows.length, 1);
    assert.equal(dynamicRevision.rows[0].template_id, dynamicIdentity.rows[0].id);
    const dynamicTechnicalRevision = await client.query<{ template_id: string }>(
      `SELECT template_id
         FROM catalog_technical_template_revisions
        WHERE template_id=$1
        ORDER BY revision`,
      [dynamicTechnicalIdentity.rows[0].id],
    );
    assert.equal(dynamicTechnicalRevision.rows.length, 1);
    assert.equal(
      dynamicTechnicalRevision.rows[0].template_id,
      dynamicTechnicalIdentity.rows[0].id,
    );

    const cycleReviews = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM catalog_migration_reviews
        WHERE source_table='plans'
          AND source_id IN ($1,$2)
          AND reason_code='PARENT_PLAN_CYCLE'
          AND status='pending'
          AND orderable=false`,
      [cycleA.id, cycleB.id],
    );
    assert.equal(cycleReviews.rows[0].count, 2);
    const cycleLineage = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM catalog_plan_lineage
        WHERE plan_id IN ($1,$2)`,
      [cycleA.id, cycleB.id],
    );
    assert.equal(cycleLineage.rows[0].count, baselineCycleLineage.rows[0].count);
    const orphanedDescendants = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM catalog_plan_lineage
        WHERE plan_id IN ($1,$2)`,
      [orphanParent.id, orphanChild.id],
    );
    assert.equal(
      orphanedDescendants.rows[0].count,
      baselineOrphanLineage.rows[0].count,
    );
    const orphanReviews = await client.query<{ count: number }>(
      `SELECT count(DISTINCT source_id)::int AS count
         FROM catalog_migration_reviews
        WHERE source_table='plans'
          AND source_id IN ($1,$2)
          AND reason_code IN (
            'PARENT_PLAN_MISSING','PARENT_ANCESTRY_INCOMPLETE'
          )
          AND status='pending'
          AND orderable=false`,
      [orphanParent.id, orphanChild.id],
    );
    assert.equal(orphanReviews.rows[0].count, 2);

    const invalidPublished = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM catalog_commercial_template_revisions cr
        WHERE cr.lifecycle_status='active'
          AND cr.orderable=true
          AND 1<>(
            SELECT count(*)
              FROM catalog_compatibility_mappings m
             WHERE m.commercial_revision_id=cr.id
               AND m.mapping_kind='PRIMARY'
               AND m.is_primary=true
               AND m.status='active'
          )`,
    );
    assert.equal(invalidPublished.rows[0].count, 0);

    const pollutedTechnicalRevisions = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM (
         SELECT l.technical_revision_id
           FROM catalog_plan_lineage l
           JOIN plans p ON p.id=l.plan_id
           JOIN service_profiles sp ON sp.id=p.service_profile_id
          GROUP BY l.technical_revision_id
         HAVING count(DISTINCT md5(
           catalog_legacy_plan_technical_snapshot(to_jsonb(p),to_jsonb(sp))::text
         ))>1
       ) polluted`,
    );
    assert.equal(pollutedTechnicalRevisions.rows[0].count, 0);

    const leakedCommercialSettings = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM catalog_commercial_template_revisions
        WHERE snapshot ?| ARRAY[
          'service_profile_id','sim_profile_id','ocs_enabled','hss_enabled',
          'qci_priority','network_slice_id','apn_config','network_steering_config',
          'status','created_at','updated_at'
        ]
           OR COALESCE(snapshot->'planData','{}'::jsonb) ?| ARRAY[
          'serviceProfileId','simProfileId','ocsEnabled','hssEnabled',
          'qciPriority','networkSliceId','apnConfig','networkSteeringConfig',
          'status','createdAt','updatedAt'
        ]`,
    );
    assert.equal(leakedCommercialSettings.rows[0].count, 0);

    const missingDirectMatrixxMappings = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM templates t
         JOIN LATERAL (
           SELECT min(id) AS id,count(*)::int AS count
             FROM matrixx_service_configs m
            WHERE m.template_id=t.id
         ) direct ON direct.count=1
         LEFT JOIN catalog_commercial_templates commercial
            ON commercial.stable_key='legacy-template:'||
               COALESCE(t.template_uid::text,t.id::text)
         LEFT JOIN catalog_commercial_template_revisions commercial_revision
            ON commercial_revision.template_id=commercial.id
           AND commercial_revision.revision=1
         LEFT JOIN catalog_technical_templates technical
            ON technical.stable_key='matrixx:'||direct.id
         LEFT JOIN catalog_technical_template_revisions technical_revision
            ON technical_revision.template_id=technical.id
           AND technical_revision.revision=1
         LEFT JOIN catalog_compatibility_mappings mapping
            ON mapping.commercial_revision_id=commercial_revision.id
           AND mapping.technical_revision_id=technical_revision.id
          AND mapping.mapping_kind='PRIMARY'
          AND mapping.is_primary=true
          AND mapping.status='active'
        WHERE mapping.id IS NULL`,
    );
    assert.equal(missingDirectMatrixxMappings.rows[0].count, 0);

    const technicalRevision = await client.query<{ id: string }>(
      `SELECT id FROM catalog_technical_template_revisions ORDER BY id LIMIT 1`,
    );
    await client.query(
      `UPDATE catalog_technical_template_revisions
          SET lifecycle_status=lifecycle_status
        WHERE id=$1`,
      [technicalRevision.rows[0].id],
    );
    await client.query("SAVEPOINT sealed_revision");
    await assert.rejects(
      client.query(
        `INSERT INTO catalog_technical_components(
           technical_revision_id,component_key,configuration,
           owner_target,delivery_mode,content_hash
         ) VALUES($1,'late-test','{}'::jsonb,
           'technical_catalog','internal_snapshot','late-test')`,
        [technicalRevision.rows[0].id],
      ),
      /technical revision .* is sealed/,
    );
    await client.query("ROLLBACK TO SAVEPOINT sealed_revision");

    const orderable = await client.query<{ plan_id: string; user_id: string }>(
      `SELECT l.plan_id,u.id AS user_id
         FROM catalog_plan_lineage l
         JOIN catalog_commercial_template_revisions cr
           ON cr.id=l.commercial_revision_id
         JOIN catalog_compatibility_mappings m
           ON m.id=l.compatibility_mapping_id
          AND m.commercial_revision_id=cr.id
          AND m.technical_revision_id=l.technical_revision_id
         JOIN catalog_technical_template_revisions tr
           ON tr.id=l.technical_revision_id
         CROSS JOIN LATERAL (SELECT id FROM users ORDER BY id LIMIT 1) u
        WHERE cr.lifecycle_status='active'
          AND cr.orderable=true
           AND cr.effective_from<=now()
           AND (cr.effective_to IS NULL OR cr.effective_to>now())
          AND m.status='active'
           AND m.mapping_kind='PRIMARY'
           AND m.is_primary=true
           AND m.effective_from<=now()
           AND (m.effective_to IS NULL OR m.effective_to>now())
           AND tr.lifecycle_status='active'
           AND tr.effective_from<=now()
           AND (tr.effective_to IS NULL OR tr.effective_to>now())
           AND NOT EXISTS (
             SELECT 1
               FROM catalog_migration_reviews review
              WHERE review.source_table='plans'
                AND review.source_id=l.plan_id
                AND review.status='pending'
                AND review.orderable=false
           )
        LIMIT 1`,
    );
    assert.equal(orderable.rows.length, 1, "fixture needs one orderable plan");
    const plan = orderable.rows[0];
    await client.query("SAVEPOINT orphan_subscription");
    await assert.rejects(
      client.query(
        `INSERT INTO user_subscriptions(user_id,plan_id,status)
         VALUES($1,$2,'active')`,
        [plan.user_id, orphanChild.id],
      ),
      /not orderable through the canonical catalog/,
    );
    await client.query("ROLLBACK TO SAVEPOINT orphan_subscription");
    const inserted = await client.query<{ id: number }>(
      `INSERT INTO user_subscriptions(user_id,plan_id,status)
       VALUES($1,$2,'active') RETURNING id`,
      [plan.user_id, plan.plan_id],
    );
    const assignment = await client.query<{ history_count: number }>(
      `SELECT count(h.id)::int AS history_count
         FROM catalog_assignments a
         JOIN catalog_assignment_history h ON h.assignment_id=a.id
        WHERE a.subscription_id=$1
        GROUP BY a.id`,
      [inserted.rows[0].id],
    );
    assert.equal(assignment.rows[0].history_count, 1);

    const replacement = await client.query<{ plan_id: string }>(
      `SELECT l.plan_id
         FROM catalog_plan_lineage l
         JOIN catalog_commercial_template_revisions cr
           ON cr.id=l.commercial_revision_id
         JOIN catalog_compatibility_mappings m
            ON m.id=l.compatibility_mapping_id
           AND m.commercial_revision_id=cr.id
           AND m.technical_revision_id=l.technical_revision_id
         JOIN catalog_technical_template_revisions tr
           ON tr.id=l.technical_revision_id
        WHERE cr.lifecycle_status='active'
          AND cr.orderable=true
           AND cr.effective_from<=now()
           AND (cr.effective_to IS NULL OR cr.effective_to>now())
          AND m.status='active'
           AND m.mapping_kind='PRIMARY'
           AND m.is_primary=true
           AND m.effective_from<=now()
           AND (m.effective_to IS NULL OR m.effective_to>now())
           AND tr.lifecycle_status='active'
           AND tr.effective_from<=now()
           AND (tr.effective_to IS NULL OR tr.effective_to>now())
           AND NOT EXISTS (
             SELECT 1
               FROM catalog_migration_reviews review
              WHERE review.source_table='plans'
                AND review.source_id=l.plan_id
                AND review.status='pending'
                AND review.orderable=false
           )
          AND l.plan_id<>$1
        LIMIT 1`,
      [plan.plan_id],
    );
    assert.equal(replacement.rows.length, 1, "fixture needs a second orderable plan");
    await client.query(
      `UPDATE user_subscriptions SET plan_id=$1 WHERE id=$2`,
      [replacement.rows[0].plan_id, inserted.rows[0].id],
    );
    const reassigned = await client.query<{
      revision: number;
      plan_id: string;
      history_count: number;
    }>(
      `SELECT a.revision,a.plan_id,count(h.id)::int AS history_count
         FROM catalog_assignments a
         JOIN catalog_assignment_history h ON h.assignment_id=a.id
        WHERE a.subscription_id=$1
        GROUP BY a.id`,
      [inserted.rows[0].id],
    );
    assert.equal(reassigned.rows[0].revision, 2);
    assert.equal(reassigned.rows[0].plan_id, replacement.rows[0].plan_id);
    assert.equal(reassigned.rows[0].history_count, 2);

    const replacementTechnical = await client.query<{ id: string }>(
      `SELECT technical_revision_id AS id
         FROM catalog_plan_lineage WHERE plan_id=$1`,
      [replacement.rows[0].plan_id],
    );
    await client.query("SAVEPOINT retired_technical");
    await client.query(
      `UPDATE catalog_technical_template_revisions
          SET lifecycle_status='retired'
        WHERE id=$1`,
      [replacementTechnical.rows[0].id],
    );
    await assert.rejects(
      client.query(
        `INSERT INTO user_subscriptions(user_id,plan_id,status)
         VALUES($1,$2,'active')`,
        [plan.user_id, replacement.rows[0].plan_id],
      ),
      /not orderable through the canonical catalog/,
    );
    await client.query("ROLLBACK TO SAVEPOINT retired_technical");

    await client.query(
      `INSERT INTO catalog_migration_reviews(
         source_table,source_id,reason_code,details,status,orderable
       ) VALUES('plans',$1,'TEST_BLOCK','{}'::jsonb,'pending',false)`,
      [plan.plan_id],
    );
    await client.query("SAVEPOINT blocked_subscription");
    await assert.rejects(
      client.query(
        `INSERT INTO user_subscriptions(user_id,plan_id,status)
         VALUES($1,$2,'active')`,
        [plan.user_id, plan.plan_id],
      ),
      /not orderable through the canonical catalog/,
    );
    await client.query("ROLLBACK TO SAVEPOINT blocked_subscription");

    const commercialRevision = await client.query<{ id: string }>(
      `SELECT id FROM catalog_commercial_template_revisions ORDER BY id LIMIT 1`,
    );
    await client.query("SAVEPOINT immutable_revision");
    await assert.rejects(
      client.query(
        `UPDATE catalog_commercial_template_revisions
            SET snapshot=snapshot||'{"forbiddenMutation":true}'::jsonb
          WHERE id=$1`,
        [commercialRevision.rows[0].id],
      ),
      /revision content is immutable/,
    );
    await client.query("ROLLBACK TO SAVEPOINT immutable_revision");
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
});