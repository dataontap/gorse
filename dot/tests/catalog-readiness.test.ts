import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { directTargetObservation, evaluateCatalogReadiness } from "../server/catalog-readiness";

const base = {
  commercialRevisionId: "commercial-1",
  commercialSnapshot: {
    name: "Global plan",
    price: "20.00",
    country: ["US"],
    recurrence: "Subscription",
    eligibility: "Individual",
  },
  technicalRevisionId: "technical-1",
  technicalActive: true,
  technicalSealed: true,
  technicalSuperseded: false,
  mappingActive: true,
  brandCompatible: true,
  contractCompatible: true,
  brandId: "brand-1",
  environment: "staging" as const,
};

describe("central catalog readiness rules", () => {
  it("is orderable only when every required dimension passes", () => {
    const result = evaluateCatalogReadiness(base);
    assert.equal(result.orderable, true);
    assert.deepEqual(result.blockers, []);
  });

  it("fails closed for missing mappings and stale direct target health", () => {
    const result = evaluateCatalogReadiness({
      ...base,
      mappingActive: false,
      requiredTargets: ["direct_ocs"],
      targetStates: {
        direct_ocs: { active: true, contractCompatible: true, healthy: false },
      },
    });
    assert.equal(result.orderable, false);
    assert.deepEqual(result.blockers.map((blocker) => blocker.code), [
      "TECHNICAL_MAPPING_MISSING",
      "TARGET_HEALTH_STALE",
    ]);
  });

  it("rejects removed, inactive, and version-mismatched BOSS offerings", () => {
    const result = evaluateCatalogReadiness({
      ...base,
      requiredTargets: ["boss"],
      targetStates: {
        boss: {
          active: true, contractCompatible: true, healthy: true,
          bossLive: false, bossActive: false, bossVersionCompatible: false,
        },
      },
    });
    assert.equal(result.orderable, false);
    assert.deepEqual(result.blockers.map((blocker) => blocker.code), [
      "BOSS_OFFERING_STALE", "BOSS_OFFERING_INACTIVE", "BOSS_VERSION_MISMATCH",
    ]);
  });

  it("does not silently accept a missing brand or contract permission", () => {
    const result = evaluateCatalogReadiness({
      ...base, brandCompatible: false, contractCompatible: false,
    });
    assert.equal(result.checks.compatible, false);
    assert.equal(result.orderable, false);
  });

  it("distinguishes a publication-ready draft from a currently orderable offer", () => {
    const current = evaluateCatalogReadiness({
      ...base,
      commercialPublished: false,
    });
    assert.equal(current.orderable, false);
    assert.ok(current.blockers.some((blocker) => blocker.code === "COMMERCIAL_NOT_PUBLISHED"));

    const candidate = evaluateCatalogReadiness({
      ...base,
      commercialPublished: false,
      publicationCandidate: true,
    });
    assert.equal(candidate.orderable, true);
  });
});

describe("catalog sync and route safety contracts", () => {
  const repository = readFileSync(new URL("../server/boss-repository.ts", import.meta.url), "utf8");
  const routes = readFileSync(new URL("../server/routes-catalog-readiness.ts", import.meta.url), "utf8");
  const lifecycleRoutes = readFileSync(new URL("../server/routes.ts", import.meta.url), "utf8");
  const storage = readFileSync(new URL("../server/storage.ts", import.meta.url), "utf8");

  it("uses a cross-instance sync lock, bounded pagination, and explicit snapshots", () => {
    assert.match(repository, /pg_try_advisory_lock/);
    assert.match(repository, /maxPages[\s\S]{0,200}100/);
    assert.match(repository, /fullSnapshot/);
    assert.match(repository, /absent_from_verified_full_snapshot/);
    assert.match(repository, /Preserve the last-good mirror during outages/);
  });

  it("admin-gates mapping mutations and readiness-gates lifecycle changes", () => {
    assert.match(routes, /catalogReadinessRouter\.use\(requireStaff\)/);
    assert.match(routes, /post\("\/compatibility-mappings", requireAdmin/);
    assert.match(routes, /post\("\/external-bindings", requireAdmin/);
    assert.match(routes, /catalog_compatibility_mapping_changed/);
    assert.match(routes, /catalog_external_binding_changed/);
    assert.match(lifecycleRoutes, /plans\/:id\/deploy", requireAdmin/);
    assert.match(lifecycleRoutes, /assertPlanPublishable/);
    assert.match(lifecycleRoutes, /storage\.updateTemplate\([\s\S]*publication/);
    assert.match(lifecycleRoutes, /Create the commercial template as a draft/);
    assert.match(lifecycleRoutes, /Unpublish the template before changing its commercial definition/);
    assert.match(lifecycleRoutes, /catalogReadiness/);
    assert.match(lifecycleRoutes, /commercialRevisionId: readiness/);
  });

  it("validates direct contracts/health and BOSS ownership without weak mapping heuristics", () => {
    const readiness = readFileSync(new URL("../server/catalog-readiness.ts", import.meta.url), "utf8");
    const canonical = readFileSync(new URL("../server/canonical-catalog.ts", import.meta.url), "utf8");
    assert.match(readiness, /directTargetObservation/);
    assert.match(readiness, /No verified direct-target health adapter is configured/);
    assert.equal(directTargetObservation().status, "unavailable");
    assert.equal(directTargetObservation().checkedAt, null);
    assert.match(readiness, /BOSS offering is not owned by this brand\/environment/);
    assert.match(readiness, /BOSS offering is not mapped to this technical service profile/);
    assert.match(readiness, /NOT EXISTS \(\s*SELECT 1\s*FROM catalog_technical_template_revisions successor/);
    assert.match(canonical, /matrixxServiceConfigs\.templateId/);
    assert.match(canonical, /config\.status === "deployed" && Boolean\(config\.deployedAt\)/);
    assert.match(canonical, /operator_explicit_mapping/);
    assert.match(canonical, /commercialRevisionCreated/);
    assert.match(canonical, /catalogPlanLineage/);
    assert.match(canonical, /publicationCandidate: false/);
    const start = canonical.indexOf("reconcileCanonicalGlobalTemplates");
    const reconciliation = canonical.slice(start, canonical.indexOf("recordCanonicalPlanRevision", start));
    assert.doesNotMatch(reconciliation, /candidate\.(name|description|planData)/);
  });

  it("keeps catalog environment selection server-controlled and technical pages on real APIs", () => {
    const subscriber = readFileSync(new URL("../server/routes-subscriber.ts", import.meta.url), "utf8");
    const servicePage = readFileSync(new URL("../client/src/pages/admin-service-templates.tsx", import.meta.url), "utf8");
    const detailPage = readFileSync(new URL("../client/src/pages/admin-template-details.tsx", import.meta.url), "utf8");
    assert.match(lifecycleRoutes, /storage\.getRuntimeCatalogEnvironment\(\)/);
    assert.match(subscriber, /storage\.getRuntimeCatalogEnvironment\(\)/);
    assert.doesNotMatch(subscriber, /z\.enum\(\["staging", "production"\]\)/);
    assert.match(servicePage, /\/api\/admin\/catalog\/technical-revisions/);
    assert.match(servicePage, /\/api\/admin\/catalog\/compatibility-mappings/);
    assert.match(detailPage, /\/api\/admin\/boss\/catalog\/offerings/);
    assert.match(detailPage, /\/api\/admin\/catalog\/external-bindings/);
    assert.doesNotMatch(servicePage + detailPage, /\/api\/admin\/technical-templates/);
  });

  it("keeps lifecycle environments runtime-scoped and rejects publication bypasses", () => {
    const deployStart = lifecycleRoutes.indexOf('app.post("/api/plans/:id/deploy"');
    const activateStart = lifecycleRoutes.indexOf('app.post("/api/admin/plans/:id/activate"');
    const assignStart = lifecycleRoutes.indexOf('app.post("/api/admin/plans/:id/assign"');
    for (const start of [deployStart, activateStart, assignStart]) {
      assert.ok(start >= 0);
      const route = lifecycleRoutes.slice(start, start + 2200);
      assert.match(route, /storage\.getRuntimeCatalogEnvironment\(\)/);
      assert.doesNotMatch(route, /req\.body\??\.environment/);
    }

    const templateStart = lifecycleRoutes.indexOf('app.patch("/api/templates/:id"');
    const templateRoute = lifecycleRoutes.slice(templateStart, templateStart + 5000);
    assert.match(templateRoute, /persisted target brand|authorized explicit brandId/);
    assert.match(templateRoute, /storage\.getRuntimeCatalogEnvironment\(\)/);
    assert.match(templateRoute, /readinessEnvironment/);
    assert.match(templateRoute, /publishing && contentKeys\.length > 0/);
    assert.match(templateRoute, /storage\.updateTemplate\([\s\S]*publication/);
  });

  it("serializes activation readiness with order creation and preserves explicit plan mappings", () => {
    const transitionStart = storage.indexOf("export async function transitionSubscriptionState");
    const transition = storage.slice(transitionStart, transitionStart + 12000);
    assert.match(transition, /transactionDb\.transaction/);
    assert.match(transition, /publicationCandidate: false/);
    assert.match(transition, /FROM plans WHERE id=\$\{sub\.planId\} FOR SHARE/);
    assert.ok(
      transition.indexOf("publicationCandidate: false") <
      transition.indexOf("tx.insert(orders)"),
      "the activation gate must precede order creation",
    );

    const deployStart = storage.indexOf("export async function deployPlan");
    const deploy = storage.slice(deployStart, deployStart + 9000);
    assert.match(deploy, /explicitMapping/);
    assert.match(deploy, /catalogPlanLineage/);
    assert.match(deploy, /catalog-compat:/);
    assert.match(deploy, /mappingKind, "PRIMARY"/);
    assert.match(deploy, /isNull\(catalogCompatibilityMappings\.effectiveTo\)/);
    assert.match(deploy, /technicalRevisionId: explicitMapping\.technicalRevisionId/);
    assert.match(deploy, /compatibilityMappingId: explicitMapping\.id/);
    assert.match(deploy, /publicationCandidate: false/);
  });

  it("keeps generic plan edits and subscription writes behind lifecycle gates", () => {
    const planPatchStart = lifecycleRoutes.indexOf('app.patch("/api/plans/:id"');
    const planPatch = lifecycleRoutes.slice(planPatchStart, planPatchStart + 2500);
    assert.match(planPatch, /requireAdmin/);
    assert.match(planPatch, /existingPlan\.status === "active"/);
    assert.match(planPatch, /explicitly unpublish to pending or draft/);

    const createStart = storage.indexOf("async function insertUserSubscriptionWithReadinessTx");
    const createEnd = storage.indexOf("export async function updateUserSubscription", createStart);
    const create = storage.slice(createStart, createEnd);
    assert.match(create, /transactionDb\.transaction/);
    assert.match(create, /publicationCandidate: false/);
    assert.ok(
      create.indexOf("publicationCandidate: false") <
      create.indexOf("tx.insert(userSubscriptions)"),
      "subscription readiness must precede the subscription write",
    );

    const changeStart = storage.indexOf("export async function changeSubscriptionPlan");
    const change = storage.slice(changeStart, changeStart + 8500);
    assert.match(change, /transactionDb\.transaction/);
    assert.match(change, /publicationCandidate: false/);
    assert.match(change, /tx\.insert\(subscriptionEvents\)/);
    assert.match(storage, /Direct subscription \$\{attemptedLifecycleChange\} updates are not supported/);

    const broadband = readFileSync(new URL("../server/routes-broadband.ts", import.meta.url), "utf8");
    const broadbandAdmin = readFileSync(new URL("../server/routes-broadband-admin.ts", import.meta.url), "utf8");
    assert.doesNotMatch(broadband + broadbandAdmin, /UPDATE user_subscriptions SET status = 'active'/);
    assert.match(broadband + broadbandAdmin, /transitionSubscriptionState/);
  });

  it("keeps template publication gate and canonical publication state in one transaction", () => {
    const updateStart = storage.indexOf("export async function updateTemplate");
    const update = storage.slice(updateStart, updateStart + 8500);
    assert.match(update, /pg_advisory_xact_lock/);
    assert.match(update, /recordCanonicalLegacyTemplate/);
    assert.match(update, /assertLegacyTemplatePublishable/);
    assert.match(update, /database: tx/);
    assert.ok(
      update.indexOf("assertLegacyTemplatePublishable") <
      update.indexOf("recordLegacyTemplatePublicationState"),
      "publication readiness must be evaluated before canonical visibility is enabled",
    );
  });

  it("keeps carrier plan attachment after the local activation readiness gate", () => {
    const subscriber = readFileSync(new URL("../server/routes-subscriber.ts", import.meta.url), "utf8");
    const payg = readFileSync(new URL("../server/payg-offer.ts", import.meta.url), "utf8");
    const staff = readFileSync(new URL("../server/staff-activation.ts", import.meta.url), "utf8");

    const subscriberActivation = subscriber.slice(
      subscriber.indexOf('post("/me/subscriptions/:id/activate"'),
    );
    assert.ok(
      subscriberActivation.indexOf("transitionSubscriptionState") <
      subscriberActivation.indexOf("attachPlanForUserLines"),
      "subscriber carrier attachment must follow the activation gate",
    );
    const paygActivation = payg.slice(payg.indexOf("export async function acceptGlobalPaygOffer"));
    assert.ok(
      paygActivation.indexOf("transitionSubscriptionState") <
      paygActivation.indexOf("attachPlanForUserLines"),
      "PAYG carrier attachment must follow the activation gate",
    );
    const staffMarker = 'if (subscription.status !== "active")';
    let searchFrom = 0;
    while (true) {
      const start = staff.indexOf(staffMarker, searchFrom);
      if (start < 0) break;
      const branch = staff.slice(start, start + 3500);
      assert.ok(
        branch.indexOf("transitionSubscriptionState") < branch.indexOf("attachPlanForUserLines"),
        "staff carrier attachment must follow the activation gate",
      );
      searchFrom = start + staffMarker.length;
    }
  });
});