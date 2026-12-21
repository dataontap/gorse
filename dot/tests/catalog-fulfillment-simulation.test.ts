import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { evaluateCatalogReadiness } from "../server/catalog-readiness";
import { BOSS_ORDER_STATE_SEQUENCES, parseBossOutcome } from "../server/boss-order-contract";
import {
  FulfillmentError,
  aggregateFulfillmentState,
  buildBossFulfillmentRequest,
  buildFulfillmentPlan,
  initialFulfillmentState,
  isVerifiedBossFulfillmentCallback,
} from "../server/service-order-orchestrator";
import { canonicalSatelliteTemplates } from "../server/plan-seed";

type GlobalTemplate = {
  name: string;
  planData: {
    eligibility: string;
    country: readonly string[];
    planClass: string;
    recurrence: string;
    price: string;
    currency: string;
    generalDataAmount?: number;
  };
};

const fixedIds = {
  fulfillment: "79a86f08-59de-4b6d-8f52-0b8193a66d35",
  correlation: "79a86f08-59de-4b6d-8f52-0b8193a66d36",
  offering: "79a86f08-59de-4b6d-8f52-0b8193a66d37",
  instance: "79a86f08-59de-4b6d-8f52-0b8193a66d38",
  trafficLabel: "79a86f08-59de-4b6d-8f52-0b8193a66d39",
} as const;

const seededNonSatelliteTemplates: GlobalTemplate[] = [
  {
    name: "GLOBAL PAYG",
    planData: {
      eligibility: "Individual", country: ["US"], planClass: "Base",
      recurrence: "PayAsYouGo", price: "10.00", currency: "USD", generalDataAmount: 1,
    },
  },
  {
    name: "Unlimited Smartphone 30GB + Roam Like Home",
    planData: {
      eligibility: "Individual", country: ["US"], planClass: "Base",
      recurrence: "Subscription", price: "55.00", currency: "USD", generalDataAmount: 30,
    },
  },
  {
    name: "North America 45 Plan",
    planData: {
      eligibility: "Individual", country: ["US", "CA", "MX"], planClass: "Base",
      recurrence: "Subscription", price: "45.00", currency: "USD", generalDataAmount: 45,
    },
  },
];

const globalTemplates: GlobalTemplate[] = [
  ...seededNonSatelliteTemplates,
  ...canonicalSatelliteTemplates,
];

function planProvisioningPayload(template: GlobalTemplate) {
  const recurring = template.planData.recurrence === "Subscription";
  const country = template.planData.country[0]!;
  const characteristics = [
    { name: "planInstanceId", value: fixedIds.instance },
    { name: "planOfferingId", value: fixedIds.offering },
    { name: "planOfferingName", value: template.name },
    { name: "planOfferingType", value: template.planData.planClass === "Booster" ? "BOOSTER" : "SUBSCRIPTION" },
    { name: "planOfferingRenewalType", value: recurring ? "RECURRING" : "ONETIME" },
    { name: "billingAccountId", value: "catalog-simulation-account" },
    { name: "activationTrigger", value: "IMMEDIATE" },
    { name: "currencyCode", value: template.planData.currency },
    { name: "planChargeAmount", value: Number(template.planData.price) },
    { name: "taxInclusive", value: true },
    { name: "freeOfCharge", value: false },
    ...(recurring ? [
      { name: "recurrenceInterval", value: 1 },
      { name: "recurrenceUnit", value: 4 },
      { name: "cycleAlignmentType", value: 3 },
      { name: "cycleAlignmentValue", value: 1 },
    ] : [
      { name: "validityDuration", value: 30 },
      { name: "validityDurationUnit", value: "DAYS" },
    ]),
    ...(country === "US" ? [
      { name: "dataChargeAllocationPercentage", value: 0.5 },
      { name: "voiceChargeAllocationPercentage", value: 0.4 },
      { name: "textChargeAllocationPercentage", value: 0.1 },
    ] : []),
  ];
  return {
    "@type": "ServiceOrder_Create" as const,
    "@schemaLocation": "http://www.kloudville.com/extension/tmf/serviceOrder/kvs" as const,
    orderType: "PLAN_PROVISIONING" as const,
    externalId: fixedIds.fulfillment,
    serviceOrderItem: [{
      action: "ADD" as const,
      service: {
        id: "CATALOG_PLAN_PACKAGE",
        serviceCharacteristic: characteristics,
        serviceOrderItem: [{
          action: "ADD" as const,
          itemType: "ADDON" as const,
          service: {
            id: "CATALOG_DATA_COMPONENT",
            serviceCharacteristic: [
              { name: "serviceType", value: "DATA_SERVICE" },
              { name: "serviceTreatment", value: "LIMITED" },
              { name: "allowanceAmount", value: template.planData.generalDataAmount ?? 1 },
              { name: "allowanceUnit", value: "GB" },
              { name: "serviceBalanceId", value: "catalog-simulation-balance" },
              { name: "priority", value: 1 },
              { name: "serviceLocationsList", value: [...template.planData.country] },
              { name: "trafficLabelId", value: fixedIds.trafficLabel },
              { name: "ratingGroupList", value: ["1"] },
              { name: "homeDataSpeed", value: "MAX" },
            ],
          },
        }],
      },
    }],
    externalReference: [{ externalReferenceType: "transactionId" as const, id: fixedIds.correlation }],
    relatedParty: [{ id: "CATALOG_SIMULATION_BRAND" }],
    contactMedium: [{
      "@type": "ContactMedium" as const,
      "@schemaLocation": "http://www.kloudville.com/extension/tmf/partyRole/kvs" as const,
      mediumType: "ADDRESS" as const,
      characteristic: { country, stateOrProvince: "CA", postCode: "94105" },
    }],
  };
}

function readyInput(template: GlobalTemplate) {
  return {
    commercialRevisionId: `simulation:${template.name}`,
    commercialSnapshot: { name: template.name, planData: template.planData },
    commercialPublished: true,
    technicalRevisionId: `technical:${template.name}`,
    technicalActive: true,
    technicalSealed: true,
    technicalSuperseded: false,
    mappingActive: true,
    brandCompatible: true,
    contractCompatible: true,
    brandId: "catalog-simulation-brand",
    environment: "staging" as const,
    requiredTargets: ["boss" as const],
    targetStates: {
      boss: {
        active: true, contractCompatible: true, healthy: true,
        bossLive: true, bossActive: true, bossVersionCompatible: true,
      },
    },
    now: new Date("2026-01-01T00:00:00.000Z"),
  };
}

describe("catalog fulfillment deterministic simulation", () => {
  it("keeps the every-global-template manifest synchronized with the seed catalog", () => {
    const seedSource = readFileSync(new URL("../server/plan-seed.ts", import.meta.url), "utf8");
    const sourceGlobalCount = (seedSource.match(/\bisGlobal: true\b/g) ?? []).length;
    // Two Premium Global Wireless bases are generated from one `isGlobal`
    // source literal in the mapped seed expression.
    assert.equal(globalTemplates.length, sourceGlobalCount + 1,
      "add each new global seed template to this deterministic fulfillment manifest");
    assert.equal(new Set(globalTemplates.map((template) => template.name)).size, globalTemplates.length);
    for (const template of globalTemplates.filter((candidate) =>
      !candidate.name.startsWith("Premium Global Wireless "))) {
      assert.match(seedSource, new RegExp(`name: "${template.name.replace(/[+]/g, "\\+")}"`));
    }
    assert.match(seedSource, /name: `Premium Global Wireless \$\{amount\}GB`/);
  });

  it("resolves readiness and constructs a pinned BOSS plan for every global template", () => {
    for (const template of globalTemplates) {
      const readiness = evaluateCatalogReadiness(readyInput(template));
      assert.equal(readiness.orderable, true, template.name);
      assert.deepEqual(readiness.blockers, [], template.name);

      const plan = buildFulfillmentPlan({
        commercialRevisionId: `commercial:${template.name}`,
        technicalRevisionId: `technical:${template.name}`,
        compatibilityMappingId: `mapping:${template.name}`,
        brandId: "catalog-simulation-brand",
        environment: "staging",
        commercialSnapshot: { name: template.name, planData: template.planData },
        technicalSnapshot: { serviceProfile: { country: template.planData.country[0] } },
        settings: [{
          id: "boss-plan", settingKey: "boss.planOfferingId", ownerTarget: "boss",
          deliveryMode: "boss_characteristic", required: true,
        }],
        components: [{
          componentKey: "boss-plan", ownerTarget: "boss", deliveryMode: "boss_characteristic",
          externalBindingId: null,
          configuration: { characteristics: { planOfferingId: { value: fixedIds.offering } } },
        }],
        bindings: [{
          id: `binding:${template.name}`, target: "boss", externalTemplateId: fixedIds.offering,
          externalVersion: "simulation-v1", status: "active",
          metadata: {
            bossIntent: {
              contractVersion: "tmf641-v4.1.0",
              orderType: "PLAN_PROVISIONING",
              payload: planProvisioningPayload(template),
            },
          },
        }],
        dependencies: [],
      });
      assert.equal(plan.operations.length, 1, template.name);
      assert.deepEqual(plan.operations[0]?.settingKeys, ["boss.planOfferingId"], template.name);

      const request = buildBossFulfillmentRequest({
        fulfillmentId: fixedIds.fulfillment,
        correlationId: fixedIds.correlation,
        brandId: "catalog-simulation-brand",
        externalBossBrandId: "CATALOG_SIMULATION_BRAND",
        intentSnapshot: plan.snapshot,
        requestedResources: {},
        operation: {
          requestSnapshot: plan.operations[0]!.request,
          idempotencyKey: `simulation:${template.name}`,
          settingKeys: plan.operations[0]!.settingKeys,
        },
      });
      assert.equal(request.orderType, "PLAN_PROVISIONING", template.name);
      assert.equal(request.externalId, fixedIds.fulfillment, template.name);
      assert.equal(request.externalReference[0]?.id, fixedIds.correlation, template.name);
      assert.equal(request.relatedParty[0]?.id, "CATALOG_SIMULATION_BRAND", template.name);
    }
  });

  it("maps BOSS callback and poll evidence to monotonic local outcomes without external I/O", () => {
    const states = ["SUBMITTED", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE", "COMPLETED"] as const;
    assert.deepEqual(BOSS_ORDER_STATE_SEQUENCES.PLAN_PROVISIONING.slice(0, 4), states);
    let localStatus = initialFulfillmentState(1);
    for (const state of states.filter((state) => state !== "MATRIXX_FULFILLMENT_FAILURE")) {
      const outcome = parseBossOutcome({
        eventId: `event-${state}`,
        event: {
          serviceOrder: {
            id: "boss-simulation-order",
            externalId: fixedIds.fulfillment,
            state,
            externalReference: [{ externalReferenceType: "transactionId", id: fixedIds.correlation }],
            serviceOrderItem: [],
          },
        },
      });
      assert.ok(outcome);
      localStatus = aggregateFulfillmentState([outcome.status]);
    }
    assert.equal(localStatus, "confirmed");
    assert.equal(isVerifiedBossFulfillmentCallback({
      parent: { correlationId: fixedIds.correlation, brandId: "brand-1", environment: "staging" },
      operation: { target: "boss", externalOperationId: "boss-simulation-order" },
      callback: {
        correlationId: fixedIds.correlation, brandId: "brand-1", environment: "staging",
        externalOperationId: "boss-simulation-order",
      },
    }), true);

    const failed = parseBossOutcome({
      event: { serviceOrder: { id: "boss-simulation-order", state: "HSS_FULFILLMENT_FAILURE", serviceOrderItem: [] } },
    });
    assert.equal(failed?.status, "failed");
    assert.equal(aggregateFulfillmentState([failed!.status]), "failed");
  });

  it("turns unverified direct OCS/HSS delivery into local remediation rather than an external call", () => {
    for (const target of ["direct_ocs", "direct_hss"] as const) {
      assert.throws(() => buildFulfillmentPlan({
        commercialRevisionId: "commercial-direct",
        technicalRevisionId: "technical-direct",
        compatibilityMappingId: "mapping-direct",
        brandId: "catalog-simulation-brand",
        environment: "staging",
        commercialSnapshot: { name: "Direct target simulation", price: "1.00" },
        technicalSnapshot: {},
        settings: [{
          id: `${target}-setting`, settingKey: `${target}.setting`, ownerTarget: target,
          deliveryMode: "direct_api", required: true,
        }],
        components: [],
        bindings: [{
          id: `${target}-binding`, target, externalTemplateId: "declared-only",
          externalVersion: "v1", status: "active", metadata: { contractVersion: "declared-v1" },
        }],
        dependencies: [],
      }), (error: unknown) => error instanceof FulfillmentError &&
        error.code === "DIRECT_ADAPTER_UNAVAILABLE");
    }
    assert.equal(initialFulfillmentState(0), "remediation_required");
  });
});