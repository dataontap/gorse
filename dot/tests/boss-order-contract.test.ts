import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BOSS_ORDER_STATE_SEQUENCES,
  isBossStateTransitionAllowed,
  parseBossOutcome,
  validateBossOrderPayload,
} from "../server/boss-order-contract";

const externalId = "3f9a1c72-8d4e-4b0f-92e7-6c1b8f34d5a2";
const transactionId = "9eacb3ab-6d7d-474e-9433-b7a881e62203";

function common(orderType: string, serviceOrderItem: any[]) {
  return {
    orderType,
    externalId,
    serviceOrderItem,
    externalReference: [{ externalReferenceType: "transactionId", id: transactionId }],
    relatedParty: [{ id: "SERENCO" }],
  };
}

describe("BOSS Task 836 order contract", () => {
  it("enforces the workbook common validations and UUID transaction correlation", () => {
    const errors = validateBossOrderPayload({
      orderType: "SUSPEND",
      externalId: "not-a-uuid",
      externalReference: [{ externalReferenceType: "transactionId", id: "12345" }],
      relatedParty: [],
      serviceOrderItem: [],
    });
    assert.deepEqual(errors.map((error) => error.code), [
      "OXIO_ERR_COM_002", "OXIO_ERR_COM_003", "OXIO_ERR_COM_004", "OXIO_ERR_COM_007",
      "OXIO_ERR_SUS_001", "OXIO_ERR_SUS_002", "OXIO_ERR_SUS_003",
    ]);
    assert.equal(validateBossOrderPayload({
      ...common("SUSPEND", []),
      serviceOrderItem: [{
        action: "add",
        service: {
          id: "SRV000034",
          supportingResource: [{ name: "ESIM", id: "8988303000000615227", status: "ASSIGNED" }],
        },
      }],
    }).some((error) => error.code === "OXIO_ERR_COM_006"), false);
    assert.equal(validateBossOrderPayload({
      ...common("SUSPEND", []),
      serviceOrderItem: [],
    }, { duplicateTransactionId: true }).some((error) => error.code === "OXIO_ERR_COM_006"), true);
  });

  it("requires mobility line and SIM resources exactly as documented", () => {
    const payload = common("CREATE_LINE", [
      {
        action: "add",
        service: {
          id: "SRV000035",
          serviceCharacteristic: [
            "roamingService", "dataService", "messagingService", "voiceService",
            "conferenceCalling", "callDisplay", "callForwarding", "callWaiting",
            "callHold", "voiceMail",
          ].map((name) => ({ name, value: true })),
          supportingResource: [{ name: "MSISDN", id: "13323010227", status: "ALLOCATED" }],
        },
      },
      {
        action: "add",
        service: {
          id: "SRV000034",
          supportingResource: [{ name: "ESIM", id: "8988303000000615227", status: "ALLOCATED" }],
        },
      },
    ]);
    assert.deepEqual(validateBossOrderPayload(payload), []);
    assert.equal(validateBossOrderPayload({
      ...payload,
      serviceOrderItem: payload.serviceOrderItem.slice(0, 1),
    }).some((error) => error.code === "OXIO_ERR_MOB_001"), true);
  });

  it("keeps the state workbook monotonic and treats parenthesized failures as terminal", () => {
    assert.equal(BOSS_ORDER_STATE_SEQUENCES.CREATE_LINE[0], "SUBMITTED");
    assert.equal(isBossStateTransitionAllowed("CREATE_LINE", undefined, "SUBMITTED"), true);
    assert.equal(isBossStateTransitionAllowed("CREATE_LINE", "SUBMITTED", "HSS_FULFILLMENT"), true);
    assert.equal(isBossStateTransitionAllowed("CREATE_LINE", "HSS_FULFILLMENT_FAILURE", "COMPLETED"), false);
    assert.equal(isBossStateTransitionAllowed("CREATE_LINE", "HSS_FULFILLMENT", "HSS_FULFILLMENT"), true);
    assert.equal(isBossStateTransitionAllowed("PORTIN", "PORTER_FULFILLMENT", "PORTED"), true);
    assert.equal(isBossStateTransitionAllowed("PORTIN", "PORTED", "HSS_FULFILLMENT"), true);
    assert.equal(isBossStateTransitionAllowed("PORTIN", "PORTED", "PORTIN_FAILED"), false);
  });

  it("parses terminal and intermediate callback envelopes without inventing resources", () => {
    const completed = parseBossOutcome({
      messageId: "41a98275-afb2-443c-8114-e606f643031e",
      externalId,
      notification: {
        eventId: "13268f73-b242-40da-a90c-138ccc83bf07",
        eventTime: "2026-06-22T12:39:34.041-04:00",
        eventType: "ServiceOrderStateChangeEvent",
        event: {
          serviceOrder: {
            id: "471",
            externalId,
            state: "COMPLETED",
            serviceOrderItem: [{
              id: "line-item",
              state: "COMPLETED",
              service: {
                id: "SRV000035",
                supportingResource: [{ name: "MSISDN", id: "13323010227", status: "ALLOCATED" }],
              },
            }],
          },
        },
      },
    });
    assert.equal(completed?.status, "confirmed");
    assert.equal(completed?.eventId, "13268f73-b242-40da-a90c-138ccc83bf07");
    assert.deepEqual(completed?.resources, [{ name: "MSISDN", id: "13323010227", status: "ALLOCATED" }]);

    const intermediate = parseBossOutcome({
      eventId: "intermediate-event",
      eventTime: "2026-06-22T12:39:34.041-04:00",
      eventType: "ServiceOrderMilestoneEvent",
      event: { serviceOrder: { id: "462", externalId, state: "PORTER_FULFILLMENT", serviceOrderItem: [] } },
    });
    assert.equal(intermediate?.status, "in_progress");
    assert.equal(parseBossOutcome({ eventType: "ServiceOrderStateChangeEvent" }), null);
  });
});
