import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FulfillmentError,
  aggregateFulfillmentState,
  buildBossFulfillmentRequest,
  buildFulfillmentPlan,
  canTransitionFulfillmentState,
  isExactFulfillmentReplay,
  isVerifiedBossFulfillmentCallback,
  initialFulfillmentState,
  mergeWriteOnceEvidence,
  oxioPlanAttachCommandSchema,
  shouldActivateSubscriptionForFulfillment,
} from "../server/service-order-orchestrator";
import { bossPlanProvisioningSchema } from "../server/boss-contract";
import { isFulfillmentTargetRecoveryEnabled } from "../server/service-fulfillment-worker";

const base = {
  commercialRevisionId: "commercial-r1",
  technicalRevisionId: "technical-r1",
  compatibilityMappingId: "mapping-r1",
  brandId: "brand-1",
  environment: "staging" as const,
  commercialSnapshot: { name: "Plan", price: 10 },
  technicalSnapshot: { components: {} },
  components: [],
  dependencies: [],
};

describe("task 836 fulfillment planner", () => {
  it("does not let a disabled BOSS scheduler disable the generic target gate", () => {
    assert.equal(
      isFulfillmentTargetRecoveryEnabled("boss", { BOSS_RECONCILIATION_SCHEDULER: "disabled" }),
      false,
    );
    // The OXIO target has its own credential gate; it is intentionally not
    // coupled to BOSS_RECONCILIATION_SCHEDULER.
    assert.equal(
      isFulfillmentTargetRecoveryEnabled("oxio", {
        BOSS_RECONCILIATION_SCHEDULER: "disabled",
        OXIO_KEY: "test-key",
        OXIO_AUTH_TOKEN: "test-token",
      }),
      true,
    );
  });

  it("parses the case-sensitive PLAN_PROVISIONING package/component hierarchy", () => {
    const characteristic = (name: string, value: unknown) => ({ name, value });
    const payload = {
      "@type": "ServiceOrder_Create",
      "@schemaLocation": "http://www.kloudville.com/extension/tmf/serviceOrder/kvs",
      orderType: "PLAN_PROVISIONING",
      externalId: "58986f08-59de-4b6d-8f52-0b8193a66d35",
      serviceOrderItem: [{
        action: "ADD",
        service: {
          id: "SRV000067",
          serviceCharacteristic: [
            characteristic("planInstanceId", "75d4935a-2749-4e3b-961c-75c2559b8d44"),
            characteristic("planOfferingId", "75d4935a-2749-4e3b-961c-75c2559b8d55"),
            characteristic("planOfferingName", "CLE 20GB"),
            characteristic("planOfferingType", "SUBSCRIPTION"),
            characteristic("planOfferingRenewalType", "RECURRING"),
            characteristic("billingAccountId", "234235324"),
            characteristic("recurrenceInterval", 1),
            characteristic("recurrenceUnit", 4),
            characteristic("cycleAlignmentType", 3),
            characteristic("cycleAlignmentValue", 4),
            characteristic("activationTrigger", "IMMEDIATE"),
            characteristic("currencyCode", "USD"),
            characteristic("planChargeAmount", 20),
            characteristic("taxInclusive", true),
            characteristic("freeOfCharge", false),
          ],
          serviceOrderItem: [{
            action: "ADD",
            itemType: "ADDON",
            service: {
              id: "DATA_COMPONENT_ID",
              serviceCharacteristic: [
                characteristic("serviceType", "DATA_SERVICE"),
                characteristic("serviceTreatment", "LIMITED"),
                characteristic("allowanceAmount", 2048),
                characteristic("allowanceUnit", "MB"),
                characteristic("serviceBalanceId", "42423423425237"),
                characteristic("priority", 1),
                characteristic("serviceLocationsList", ["US"]),
                characteristic("trafficLabelId", "00000000-0000-0000-0000-000000000000"),
                characteristic("ratingGroupList", ["1", "500"]),
                characteristic("homeDataSpeed", "MAX"),
              ],
            },
          }],
        },
      }],
      externalReference: [{ externalReferenceType: "transactionId", id: "58986f08-59de-4b6d-8f52-0b8193a66d36" }],
      relatedParty: [{ id: "MTEL" }],
      contactMedium: [{
        "@type": "ContactMedium",
        "@schemaLocation": "http://www.kloudville.com/extension/tmf/partyRole/kvs",
        mediumType: "ADDRESS",
        characteristic: { country: "CA", stateOrProvince: "ON", postCode: "10001" },
      }],
    };
    assert.equal(bossPlanProvisioningSchema.safeParse(payload).success, true);
    assert.equal(bossPlanProvisioningSchema.safeParse({
      ...payload,
      serviceOrderItem: [{ ...payload.serviceOrderItem[0], action: "add" }],
    }).success, false);
  });

  it("enforces conditional recurrence and activation fields", () => {
    const basePayload: any = {
      "@type": "ServiceOrder_Create",
      "@schemaLocation": "http://www.kloudville.com/extension/tmf/serviceOrder/kvs",
      orderType: "PLAN_PROVISIONING",
      externalId: "58986f08-59de-4b6d-8f52-0b8193a66d35",
      serviceOrderItem: [{
        action: "ADD",
        service: {
          id: "line",
          serviceCharacteristic: [
            { name: "planInstanceId", value: "75d4935a-2749-4e3b-961c-75c2559b8d44" },
            { name: "planOfferingId", value: "75d4935a-2749-4e3b-961c-75c2559b8d55" },
            { name: "planOfferingName", value: "Plan" },
            { name: "planOfferingType", value: "SUBSCRIPTION" },
            { name: "planOfferingRenewalType", value: "RECURRING" },
            { name: "billingAccountId", value: "billing" },
            { name: "recurrenceInterval", value: 1 },
            { name: "recurrenceUnit", value: 4 },
            { name: "cycleAlignmentType", value: 3 },
            { name: "cycleAlignmentValue", value: 4 },
            { name: "activationTrigger", value: "SCHEDULED_TIME" },
            { name: "autoActivationTime", value: "2026-03-25T10:30:00.000Z" },
            { name: "currencyCode", value: "USD" },
            { name: "planChargeAmount", value: 20 },
            { name: "taxInclusive", value: true },
            { name: "freeOfCharge", value: false },
          ],
          serviceOrderItem: [],
        },
      }],
      externalReference: [{ externalReferenceType: "transactionId", id: "58986f08-59de-4b6d-8f52-0b8193a66d36" }],
      relatedParty: [{ id: "MTEL" }],
      contactMedium: [{
        "@type": "ContactMedium",
        "@schemaLocation": "http://www.kloudville.com/extension/tmf/partyRole/kvs",
        mediumType: "ADDRESS",
        characteristic: { country: "CA", stateOrProvince: "ON", postCode: "10001" },
      }],
    };
    assert.equal(bossPlanProvisioningSchema.safeParse(basePayload).success, false);
    assert.equal(bossPlanProvisioningSchema.safeParse({
      ...basePayload,
      serviceOrderItem: [{ ...basePayload.serviceOrderItem[0], service: {
        ...basePayload.serviceOrderItem[0].service,
        serviceOrderItem: [{
          action: "ADD", itemType: "ADDON",
          service: { id: "data", serviceCharacteristic: [
            { name: "serviceType", value: "DATA_SERVICE" },
            { name: "serviceTreatment", value: "LIMITED" },
            { name: "allowanceAmount", value: 1 },
            { name: "allowanceUnit", value: "GB" },
            { name: "serviceBalanceId", value: "balance" },
            { name: "priority", value: 1 },
            { name: "serviceLocationsList", value: ["US"] },
            { name: "trafficLabelId", value: "00000000-0000-0000-0000-000000000000" },
            { name: "ratingGroupList", value: ["1"] },
            { name: "homeDataSpeed", value: "MAX" },
          ] },
        }],
      } }],
    }).success, true);
  });

  it("pins one binding and one writer per BOSS setting", () => {
    const plan = buildFulfillmentPlan({
      ...base,
      settings: [{
        id: "s1", settingKey: "profile.voice", ownerTarget: "boss",
        deliveryMode: "boss_characteristic", required: true,
      }],
      bindings: [{
        id: "b1", target: "boss", externalTemplateId: "offer-1",
        externalVersion: "v7", status: "active", metadata: {
          bossIntent: {
            contractVersion: "tmf641-v4.1.0", orderType: "CREATE_LINE", serviceId: "SRV000035",
          },
        },
      }],
    });
    assert.deepEqual(plan.operations, [{
      key: "boss", target: "boss", settingKeys: ["profile.voice"], dependencyKeys: [],
      bindingId: "b1", contractVersion: null,
      request: {
        externalTemplateId: "offer-1", externalVersion: "v7", components: [],
        bossIntent: {
          contractVersion: "tmf641-v4.1.0", orderType: "CREATE_LINE", serviceId: "SRV000035",
        },
      },
    }]);
    assert.deepEqual(plan.snapshot.ownership, { "profile.voice": "boss" });
  });

  it("rejects dual ownership and unbound direct delivery before external mutation", () => {
    assert.throws(() => buildFulfillmentPlan({
      ...base,
      settings: [
        { id: "s1", settingKey: "profile.voice", ownerTarget: "boss", deliveryMode: "boss_characteristic", required: true },
        { id: "s2", settingKey: "profile.voice", ownerTarget: "direct_hss", deliveryMode: "direct_api", required: true },
      ],
      bindings: [],
    }), (error: unknown) => error instanceof FulfillmentError && error.code === "SETTING_OWNERSHIP_CONFLICT");
    assert.throws(() => buildFulfillmentPlan({
      ...base,
      settings: [{ id: "s1", settingKey: "charging.rating", ownerTarget: "direct_ocs", deliveryMode: "unbound", required: true }],
      bindings: [],
    }), (error: unknown) => error instanceof FulfillmentError && error.code === "SETTING_DELIVERY_UNBOUND");
  });

  it("fails closed for direct carrier targets with no verified command adapter", () => {
    assert.throws(() => buildFulfillmentPlan({
      ...base,
      settings: [
        { id: "s1", settingKey: "charging.wallet", ownerTarget: "direct_ocs", deliveryMode: "direct_api", required: true },
        { id: "s2", settingKey: "subscriber.qos", ownerTarget: "direct_hss", deliveryMode: "direct_api", required: true },
      ],
      bindings: [
        { id: "ocs", target: "direct_ocs", externalTemplateId: "ocs-template", externalVersion: "1", status: "active", metadata: { contractVersion: "ocs-v1" } },
        { id: "hss", target: "direct_hss", externalTemplateId: "hss-template", externalVersion: "2", status: "active", metadata: { contractVersion: "hss-v2" } },
      ],
      dependencies: [{ settingTargetId: "s2", dependsOnSettingTargetId: "s1" }],
    }), (error: unknown) => error instanceof FulfillmentError &&
      error.code === "DIRECT_ADAPTER_UNAVAILABLE" &&
      /no verified direct command adapter is available/.test(error.message));
    assert.equal(aggregateFulfillmentState(["confirmed", "failed"]), "partial");
    assert.equal(aggregateFulfillmentState(["acknowledged", "in_progress"]), "in_progress");
    assert.equal(aggregateFulfillmentState(["confirmed", "confirmed"]), "confirmed");
    assert.equal(aggregateFulfillmentState(["confirmed", "simulated"]), "simulated");
    assert.equal(aggregateFulfillmentState([]), "acknowledged");
    assert.equal(initialFulfillmentState(0), "remediation_required");
    assert.equal(initialFulfillmentState(1), "acknowledged");
  });

  it("accepts only the documented OXIO coexistence plan-attach command", () => {
    assert.equal(oxioPlanAttachCommandSchema.safeParse({
      operation: "attach_topup_plan",
      lineId: "line-1",
      planId: "plan-1",
    }).success, true);
    assert.equal(oxioPlanAttachCommandSchema.safeParse({
      operation: "attach_topup_plan",
      lineId: "line-1",
      planId: "plan-1",
      endpoint: "/v3/lines/line-1/user-plans",
    }).success, false);
    assert.equal(oxioPlanAttachCommandSchema.safeParse({
      operation: "direct_ocs_command",
      lineId: "line-1",
      planId: "plan-1",
    }).success, false);
  });

  it("requires tenant, environment, correlation, and a persisted BOSS id before callback outcomes", () => {
    const parent = {
      correlationId: "fulfillment:one",
      brandId: "brand-a",
      environment: "staging",
    };
    const operation = { target: "boss", externalOperationId: "boss-order-1" };
    const callback = {
      correlationId: "fulfillment:one",
      brandId: "brand-a",
      environment: "staging",
      externalOperationId: "boss-order-1",
    };
    assert.equal(isVerifiedBossFulfillmentCallback({ parent, operation, callback }), true);
    assert.equal(isVerifiedBossFulfillmentCallback({
      parent, operation, callback: { ...callback, brandId: "brand-b" },
    }), false);
    assert.equal(isVerifiedBossFulfillmentCallback({
      parent, operation, callback: { ...callback, environment: "production" },
    }), false);
    assert.equal(isVerifiedBossFulfillmentCallback({
      parent, operation: { ...operation, externalOperationId: null }, callback,
    }), false);
    assert.equal(isVerifiedBossFulfillmentCallback({
      parent, operation, callback: { ...callback, externalOperationId: "other-order" },
    }), false);
  });

  it("accepts only monotonic outcomes and treats an exact callback replay as a no-op", () => {
    assert.equal(canTransitionFulfillmentState("acknowledged", "confirmed"), true);
    assert.equal(canTransitionFulfillmentState("confirmed", "in_progress"), false);
    assert.equal(canTransitionFulfillmentState("failed", "confirmed"), false);
    assert.equal(isExactFulfillmentReplay({
      currentStatus: "confirmed",
      requestedStatus: "confirmed",
      currentExternalOperationId: "external-1",
      requestedExternalOperationId: "external-1",
      currentConfirmedSnapshot: { state: "completed" },
      requestedConfirmedSnapshot: { state: "completed" },
      currentConfirmedResources: { lineId: "line-1" },
      requestedConfirmedResources: { lineId: "line-1" },
    }), true);
    assert.equal(isExactFulfillmentReplay({
      currentStatus: "confirmed",
      requestedStatus: "confirmed",
      currentExternalOperationId: "external-1",
      requestedExternalOperationId: "external-1",
      currentConfirmedSnapshot: { state: "completed" },
      requestedConfirmedSnapshot: { state: "completed", changed: true },
    }), false);
  });

  it("keeps terminal evidence and resources write-once while allowing distinct keys", () => {
    assert.deepEqual(mergeWriteOnceEvidence(
      { lineId: "line-1" }, { iccid: "iccid-1" },
    ), { ok: true, value: { lineId: "line-1", iccid: "iccid-1" } });
    assert.deepEqual(mergeWriteOnceEvidence(
      { lineId: "line-1" }, { lineId: "line-1" },
    ), { ok: true, value: { lineId: "line-1" } });
    assert.deepEqual(mergeWriteOnceEvidence(
      { lineId: "line-1" }, { lineId: "line-2" },
    ), { ok: false, reason: "evidence_immutable" });
    assert.equal(shouldActivateSubscriptionForFulfillment({
      orderKind: "base_plan", parentStatus: "confirmed", subscriptionStatus: "pending_activation",
    }), false);
    assert.equal(shouldActivateSubscriptionForFulfillment({
      orderKind: "plan_change", parentStatus: "confirmed", subscriptionStatus: "active",
    }), false);
  });

  it("constructs case-sensitive pinned CREATE_LINE and PLAN_PROVISIONING intents", () => {
    const plan = buildFulfillmentPlan({
      ...base,
      technicalSnapshot: { serviceProfile: { country: "ca" } },
      settings: [{
        id: "s1", settingKey: "boss.voiceService", ownerTarget: "boss",
        deliveryMode: "boss_characteristic", required: true,
      }],
      components: [{
        componentKey: "boss",
        ownerTarget: "boss",
        deliveryMode: "boss_characteristic",
        externalBindingId: null,
        configuration: { characteristics: { voiceService: { value: true } } },
      }],
      bindings: [{
        id: "b1", target: "boss", externalTemplateId: "offer-1",
        externalVersion: "v7", status: "active",
        metadata: { bossIntent: {
          contractVersion: "tmf641-v4.1.0", orderType: "CREATE_LINE", serviceId: "SRV000035",
        } },
      }],
    });
    const payload = buildBossFulfillmentRequest({
      fulfillmentId: "fulfillment-1",
      correlationId: "correlation-1",
      brandId: "internal-brand-id",
      externalBossBrandId: "BRAND_1",
      intentSnapshot: plan.snapshot,
      requestedResources: {},
      operation: {
        requestSnapshot: plan.operations[0].request,
        idempotencyKey: "key",
        settingKeys: plan.operations[0].settingKeys,
      },
    });
    assert.equal(payload.orderType, "CREATE_LINE");
    assert.equal(payload.serviceOrderItem[0].service.id, "SRV000035");
    assert.equal(payload.relatedParty[0].id, "BRAND_1");
    assert.equal(payload.contactMedium[0].characteristic.country, "CA");
    assert.deepEqual(payload.serviceOrderItem[0].service.serviceCharacteristic, [
      { name: "voiceService", value: true },
      { name: "planOfferingId", value: "offer-1" },
    ]);

    const planProvisioningPayload = {
      "@type": "ServiceOrder_Create",
      "@schemaLocation": "http://www.kloudville.com/extension/tmf/serviceOrder/kvs",
      orderType: "PLAN_PROVISIONING",
      externalId: "58986f08-59de-4b6d-8f52-0b8193a66d35",
      serviceOrderItem: [{
        action: "ADD",
        service: {
          id: "PLAN_PACKAGE",
          serviceCharacteristic: [
            { name: "planInstanceId", value: "75d4935a-2749-4e3b-961c-75c2559b8d44" },
            { name: "planOfferingId", value: "75d4935a-2749-4e3b-961c-75c2559b8d55" },
            { name: "planOfferingName", value: "Plan" },
            { name: "planOfferingType", value: "SUBSCRIPTION" },
            { name: "planOfferingRenewalType", value: "RECURRING" },
            { name: "billingAccountId", value: "billing" },
            { name: "recurrenceInterval", value: 1 },
            { name: "recurrenceUnit", value: 4 },
            { name: "cycleAlignmentType", value: 3 },
            { name: "cycleAlignmentValue", value: 4 },
            { name: "activationTrigger", value: "IMMEDIATE" },
            { name: "currencyCode", value: "USD" },
            { name: "planChargeAmount", value: 20 },
            { name: "taxInclusive", value: true },
            { name: "freeOfCharge", value: false },
          ],
          serviceOrderItem: [{
            action: "ADD",
            itemType: "ADDON",
            service: {
              id: "DATA_COMPONENT",
              serviceCharacteristic: [
                { name: "serviceType", value: "DATA_SERVICE" },
                { name: "serviceTreatment", value: "LIMITED" },
                { name: "allowanceAmount", value: 1 },
                { name: "allowanceUnit", value: "GB" },
                { name: "serviceBalanceId", value: "balance" },
                { name: "priority", value: 1 },
                { name: "serviceLocationsList", value: ["CA"] },
                { name: "trafficLabelId", value: "00000000-0000-0000-0000-000000000000" },
                { name: "ratingGroupList", value: ["1"] },
                { name: "homeDataSpeed", value: "MAX" },
              ],
            },
          }],
        },
      }],
      externalReference: [{
        externalReferenceType: "transactionId",
        id: "58986f08-59de-4b6d-8f52-0b8193a66d36",
      }],
      relatedParty: [{ id: "CATALOG_BRAND" }],
      contactMedium: [{
        "@type": "ContactMedium",
        "@schemaLocation": "http://www.kloudville.com/extension/tmf/partyRole/kvs",
        mediumType: "ADDRESS",
        characteristic: { country: "CA", stateOrProvince: "ON", postCode: "10001" },
      }],
    };
    const supported = {
      ...plan.operations[0].request,
      bossIntent: {
        contractVersion: "tmf641-v4.1.0",
        orderType: "PLAN_PROVISIONING",
        payload: planProvisioningPayload,
      },
    };
    const planPayload = buildBossFulfillmentRequest({
      fulfillmentId: "58986f08-59de-4b6d-8f52-0b8193a66d37",
      correlationId: "58986f08-59de-4b6d-8f52-0b8193a66d38",
      brandId: "internal-brand-id", externalBossBrandId: "BRAND_1",
      intentSnapshot: plan.snapshot, requestedResources: {},
      operation: { requestSnapshot: supported, idempotencyKey: "key", settingKeys: [] },
    });
    assert.equal(planPayload.orderType, "PLAN_PROVISIONING");
    assert.equal(planPayload.externalId, "58986f08-59de-4b6d-8f52-0b8193a66d37");
    assert.equal(planPayload.externalReference[0].id, "58986f08-59de-4b6d-8f52-0b8193a66d38");
    assert.equal(planPayload.relatedParty[0].id, "BRAND_1");
    assert.equal(planPayload.serviceOrderItem[0].service.serviceOrderItem?.[0].itemType, "ADDON");
  });
});