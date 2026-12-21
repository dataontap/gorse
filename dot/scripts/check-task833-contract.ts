import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import {
  activateStaff,
  activationCustomerLockKey,
  activationFingerprint,
  activationInput,
  claimMatchesExecution,
  classifyPortStatus,
  isIrreversibleCarrierStage,
  lineProvisionCanRetrySafely,
  portFailureRecovery,
  recoveryStageAfterFailure,
  safePlanAttachRetry,
  stageRequiresExistingLineRecovery,
  staffLineStageAfterProvision,
  staffPlanRequiresReadOnlyReconciliation,
  staffPlanStageAfterResult,
} from "../server/staff-activation";
import { executeStaffActivationPayment } from "../server/staff-activation-payment";
import { resolveCrmRoleScopeUpdate } from "../server/crm-role-scope";
import {
  STAFF_ACTIVATION_ORDER_PROVENANCE,
  withOrderPaymentProvenance,
} from "../server/order-payment-provenance";
import { completedOrderPurchaseAction } from "../server/reporting-capture";
import { topUpReservationRecoveryDecision } from "../server/topup";
import {
  canClearPlanSubmissionFence,
  countMatchingLivePlans,
  planAttachFailureDisposition,
  planAttachFailureMarkerCanReplace,
  planSubmissionIsFenced,
  topUpPostFailureOutcome,
  topUpUnexpectedFailureOutcome,
} from "../server/oxio-plan-attach";
import {
  carrierPostFailureDisposition,
  carrierPostStatusIsDefinitiveRejection,
} from "../server/carrier-submission-safety";
import {
  canRetryCreateAfterEndUserRebind,
  clearLineSubmissionFenceIfRecovered,
  emptyCreateLineResponseIsUncertain,
  recoveredLineOutsideBaseline,
} from "../server/oxio-line-provisioning";
import {
  carrierLockPool,
  sessionPool,
  staffActivationLockPool,
} from "../shared/db";
import { getOxioConfig, OxioError } from "../server/oxio-client";
import {
  findPortByReference,
  portAttemptReference,
  portPostFailureDisposition,
  portPostErrorIsDefinitive,
  portPreflightFailureDisposition,
  portRequestOutsideBaseline,
  portSubmissionFenceCanClear,
  portSubmissionLockKey,
  portSubmissionOutcome,
  portSubmissionReference,
  snapshotPortRequests,
  terminalPortFenceCanRetry,
} from "../server/oxio-agent-actions";

const newNumber = activationInput.parse({
  idempotencyKey: "activation-key-123456",
  planId: "plan-1",
  operation: "new_number",
  countryCode: "us",
});
assert.equal(newNumber.countryCode, "US");
assert.equal(newNumber.consentAcknowledged, undefined);
assert.throws(() => activationInput.parse({
  ...newNumber, operation: "port_in", phoneNumber: "+14155550123", pin: "1234",
}), /consent/i);
const port = activationInput.parse({
  ...newNumber, operation: "port_in", phoneNumber: "+14155550123",
  pin: "1234", accountNumber: "acct-9", consentAcknowledged: true,
});
const hash = activationFingerprint("target-1", port);
assert.equal(
  activationFingerprint("target-1", {
    ...port,
    pin: "corrected-pin",
    accountNumber: "corrected-account",
  }),
  hash,
);
assert.match(hash, /^[a-f0-9]{64}$/);
assert.ok(!hash.includes(port.pin!));
assert.ok(!hash.includes(port.accountNumber!));
assert.equal(
  activationCustomerLockKey("target-1", "staging"),
  activationCustomerLockKey("target-1", "staging"),
);
assert.notEqual(
  activationCustomerLockKey("target-1", "staging"),
  activationCustomerLockKey("target-2", "staging"),
);
assert.equal(classifyPortStatus("PORTING_REQUESTED"), "pending");
assert.equal(classifyPortStatus("PORTING_COMPLETED"), "succeeded");
assert.equal(classifyPortStatus("CARRIER_REJECTED"), "failed");
assert.equal(
  lineProvisionCanRetrySafely({
    ok: false,
    status: 500,
    body: { message: "OXIO createLine returned no line" },
  }),
  false,
);
assert.equal(
  lineProvisionCanRetrySafely({
    ok: false,
    status: 503,
    body: { reason: "provision_lock_unavailable" },
  }),
  true,
);
assert.equal(
  lineProvisionCanRetrySafely({
    ok: false,
    status: 502,
    body: {
      stage: "create-line",
      upstreamStatus: 500,
      submissionDisposition: "uncertain",
    },
  }),
  false,
);
assert.equal(
  lineProvisionCanRetrySafely({
    ok: false,
    status: 400,
    body: {
      stage: "create-line",
      upstreamStatus: 400,
      submissionDisposition: "definitive_rejection",
    },
  }),
  true,
);
for (const status of [408, 409, 425, 429]) {
  assert.equal(carrierPostStatusIsDefinitiveRejection(status), false);
  assert.equal(
    lineProvisionCanRetrySafely({
      ok: false,
      status,
      body: {
        stage: "create-line",
        upstreamStatus: status,
        submissionDisposition: carrierPostFailureDisposition(status),
      },
    }),
    false,
  );
}
assert.equal(recoveryStageAfterFailure("line_submitting", true), "line_submitting");
assert.equal(recoveryStageAfterFailure("plan_submitting", true), "plan_submitting");
assert.equal(recoveryStageAfterFailure("", true), "initializing");
assert.equal(recoveryStageAfterFailure("", false), null);
assert.equal(isIrreversibleCarrierStage("port_submitted"), true);
assert.equal(isIrreversibleCarrierStage("plan_submitting"), true);
assert.equal(isIrreversibleCarrierStage("eligibility_validated"), false);
assert.equal(stageRequiresExistingLineRecovery("plan_submitting"), true);
assert.equal(stageRequiresExistingLineRecovery("port_submitted"), true);
assert.equal(stageRequiresExistingLineRecovery("plan_retryable"), true);
assert.equal(stageRequiresExistingLineRecovery("port_credentials_required"), true);
assert.equal(stageRequiresExistingLineRecovery("line_retryable"), false);
assert.equal(portSubmissionOutcome("PORTING_REQUESTED"), "pending");
assert.equal(portSubmissionOutcome("PORTING_COMPLETED"), "succeeded");
assert.equal(portSubmissionOutcome("CARRIER_REJECTED"), "failed");
assert.equal(portPostErrorIsDefinitive(400), true);
assert.equal(portPostErrorIsDefinitive(409), false);
assert.equal(portPostErrorIsDefinitive(429), false);
assert.equal(portPostErrorIsDefinitive(500), false);
assert.equal(portPreflightFailureDisposition(false), "not_submitted_retryable");
assert.equal(portPreflightFailureDisposition(true), "uncertain");
assert.equal(portPostFailureDisposition(400), "definitive_rejection");
assert.equal(portPostFailureDisposition(503), "uncertain");
assert.deepEqual(portFailureRecovery("not_submitted_retryable"), {
  retryCredentials: true,
  advanceAttempt: false,
});
assert.deepEqual(portFailureRecovery("definitive_rejection"), {
  retryCredentials: true,
  advanceAttempt: true,
});
assert.deepEqual(portFailureRecovery("terminal_failed"), {
  retryCredentials: true,
  advanceAttempt: true,
});
assert.deepEqual(portFailureRecovery("uncertain"), {
  retryCredentials: false,
  advanceAttempt: false,
});
assert.equal(
  portSubmissionReference("+1 (415) 555-0123"),
  portSubmissionReference("14155550123"),
);
const firstPortAttempt = portAttemptReference("+14155550123", "attempt-1");
const correctedPortAttempt = portAttemptReference("+14155550123", "attempt-2");
assert.notEqual(firstPortAttempt, correctedPortAttempt);
assert.equal(
  terminalPortFenceCanRetry({
    carrierOutcome: "failed",
    allowTerminalRetry: true,
    existingAttemptReference: firstPortAttempt,
    requestedAttemptReference: correctedPortAttempt,
  }),
  true,
);
assert.equal(
  terminalPortFenceCanRetry({
    carrierOutcome: "failed",
    allowTerminalRetry: true,
    existingAttemptReference: firstPortAttempt,
    requestedAttemptReference: firstPortAttempt,
  }),
  false,
);
assert.equal(
  terminalPortFenceCanRetry({
    carrierOutcome: "pending",
    allowTerminalRetry: true,
    existingAttemptReference: firstPortAttempt,
    requestedAttemptReference: correctedPortAttempt,
  }),
  false,
);
const historicalFailedPort = {
  portingRequestId: "port-old",
  phoneNumber: "+14155550123",
  status: "CARRIER_REJECTED",
  type: "PORT_IN",
};
const portBaseline = snapshotPortRequests([historicalFailedPort]);
assert.equal(
  portRequestOutsideBaseline(
    [historicalFailedPort],
    portSubmissionReference("+14155550123"),
    portBaseline,
    true,
  ),
  null,
);
const anonymousFailedPort = {
  phoneNumber: "+14155550123",
  status: "CARRIER_REJECTED",
  type: "PORT_IN",
};
const anonymousPendingPort = {
  phoneNumber: "+14155550123",
  status: "PORTING_REQUESTED",
  type: "PORT_IN",
};
const anonymousBaseline = snapshotPortRequests([anonymousFailedPort]);
for (const current of [
  [anonymousPendingPort, anonymousFailedPort],
  [anonymousFailedPort, anonymousPendingPort],
]) {
  const matched = portRequestOutsideBaseline(
    current,
    portSubmissionReference("+14155550123"),
    anonymousBaseline,
    true,
  );
  assert.equal(matched?.status, "PORTING_REQUESTED");
  const outcome = portSubmissionOutcome(matched?.status);
  assert.equal(portSubmissionFenceCanClear(outcome), false);
  assert.equal(
    terminalPortFenceCanRetry({
      carrierOutcome: outcome,
      allowTerminalRetry: true,
      existingAttemptReference: firstPortAttempt,
      requestedAttemptReference: correctedPortAttempt,
    }),
    false,
  );
}
assert.equal(portSubmissionFenceCanClear("pending"), false);
assert.equal(portSubmissionFenceCanClear("failed"), false);
assert.equal(portSubmissionFenceCanClear("succeeded"), true);
assert.equal(
  portRequestOutsideBaseline(
    [
      historicalFailedPort,
      {
        portingRequestId: "port-new",
        phoneNumber: "+14155550123",
        status: "PORTING_REQUESTED",
        type: "PORT_IN",
      },
    ],
    portSubmissionReference("+14155550123"),
    portBaseline,
    true,
  )?.portingRequestId,
  "port-new",
);
assert.equal(
  portRequestOutsideBaseline(
    [{ ...historicalFailedPort, status: "PORTING_REQUESTED" }],
    portSubmissionReference("+14155550123"),
    portBaseline,
    true,
  ),
  null,
);
assert.equal(
  findPortByReference(
    [
      historicalFailedPort,
      {
        portingRequestId: "port-completed",
        phoneNumber: "+14155550123",
        status: "PORTING_COMPLETED",
        type: "PORT_IN",
      },
    ],
    portSubmissionReference("+14155550123"),
  )?.portingRequestId,
  "port-completed",
);
assert.equal(
  portSubmissionLockKey("line-1", "staging"),
  portSubmissionLockKey("line-1", "staging"),
);
assert.notEqual(
  portSubmissionLockKey("line-1", "staging"),
  portSubmissionLockKey("line-1", "production"),
);
assert.equal(planSubmissionIsFenced(null, "staff-claim", undefined), true);
assert.equal(planSubmissionIsFenced(null, "staff-claim", "staff-claim"), false);
assert.equal(planSubmissionIsFenced("plan attach submitting:plan-1", "staff-claim", "staff-claim"), true);
const carrier404 = new OxioError("not found", 404, {});
assert.equal(canClearPlanSubmissionFence(carrier404, true), true);
assert.equal(canClearPlanSubmissionFence(carrier404, false), false);
assert.equal(canClearPlanSubmissionFence(new Error("confirming GET failed"), false), false);
for (const status of [408, 409, 425, 429]) {
  assert.equal(
    canClearPlanSubmissionFence(
      new OxioError("ambiguous carrier response", status, {}),
      true,
    ),
    false,
  );
}
assert.equal(
  planAttachFailureDisposition({
    hasSubmissionMarker: false,
    hasInheritedFence: false,
  }),
  "not_submitted_retryable",
);
assert.equal(
  planAttachFailureDisposition({
    directPostStatus: 408,
    hasSubmissionMarker: true,
    hasInheritedFence: false,
  }),
  "uncertain",
);
assert.equal(
  planAttachFailureDisposition({
    directPostStatus: 409,
    hasSubmissionMarker: true,
    hasInheritedFence: false,
  }),
  "uncertain",
);
assert.equal(
  planAttachFailureDisposition({
    directPostStatus: 404,
    hasSubmissionMarker: true,
    hasInheritedFence: false,
  }),
  "definitive_rejection",
);
assert.equal(
  planAttachFailureMarkerCanReplace("plan attach submitting:plan-1"),
  false,
);
assert.equal(
  planAttachFailureMarkerCanReplace("plan attach failed: old failure"),
  true,
);
assert.equal(
  topUpPostFailureOutcome({
    status: 404,
    beforeCount: 1,
    afterCount: 1,
  }),
  "definitive_rejection",
);
assert.equal(
  topUpPostFailureOutcome({
    status: 408,
    beforeCount: 1,
    afterCount: 2,
  }),
  "confirmed",
);
for (const status of [408, 409, 425, 429]) {
  for (const afterCount of [1, null]) {
    let topUpPostCalls = 1;
    let reservationState = "reserved";
    const topUpOutcome = topUpPostFailureOutcome({
      status,
      beforeCount: 1,
      afterCount,
    });
    if (topUpOutcome === "definitive_rejection") {
      reservationState = "void";
      topUpPostCalls += 1;
    }
    assert.equal(topUpOutcome, "uncertain");
    assert.equal(reservationState, "reserved");
    assert.equal(topUpPostCalls, 1);
    assert.equal(
      planAttachFailureMarkerCanReplace(
        "plan attach submitting:primary-plan",
      ),
      false,
    );
  }
}
for (const status of [408, 409]) {
  let postCalls = 1;
  let replacementPostCalls = 0;
  let reservationState = "reserved";
  let malformedCount: number | null = null;
  assert.throws(
    () =>
      countMatchingLivePlans(
        { malformed: true },
        "plan-1",
      ),
    /not an array/,
  );
  try {
    malformedCount = countMatchingLivePlans(
      { malformed: true },
      "plan-1",
    );
  } catch {
    malformedCount = null;
  }
  const directDisposition = carrierPostFailureDisposition(status);
  const helperOutcome =
    topUpUnexpectedFailureOutcome({
      postAttempted: true,
      definitivePostRejection:
        directDisposition === "definitive_rejection",
    });
  if (helperOutcome === "failed") reservationState = "void";
  const recovery = topUpReservationRecoveryDecision({
    recordedOutcome:
      helperOutcome === "unknown" ? "unknown" : "definitive_rejection",
    baselineCount: 1,
    liveCount: malformedCount,
  });
  if (recovery.state === "void_no_post") replacementPostCalls += 1;
  assert.equal(helperOutcome, "unknown");
  assert.equal(recovery.state, "pending");
  assert.equal(reservationState, "reserved");
  assert.equal(postCalls, 1);
  assert.equal(replacementPostCalls, 0);
}
assert.equal(
  topUpUnexpectedFailureOutcome({
    postAttempted: true,
    definitivePostRejection: true,
  }),
  "failed",
);
for (const ageMs of [60_000, 11 * 60_000, 24 * 60 * 60_000]) {
  for (const currentCarrierMode of ["live", "disabled", "unverified"]) {
    let replacementPostCalls = 0;
    const recovery = topUpReservationRecoveryDecision({
      recordedOutcome: "unknown",
      baselineCount: 1,
      liveCount: currentCarrierMode === "live" ? 1 : null,
    });
    if (recovery.state === "void_no_post") replacementPostCalls += 1;
    assert.ok(ageMs > 0);
    assert.equal(recovery.state, "pending");
    assert.equal(replacementPostCalls, 0);
  }
}
assert.deepEqual(
  topUpReservationRecoveryDecision({
    recordedOutcome: undefined,
    baselineCount: 1,
    liveCount: 2,
  }),
  { state: "resume", outcome: "attached" },
);
assert.deepEqual(
  topUpReservationRecoveryDecision({
    recordedOutcome: undefined,
    baselineCount: null,
    liveCount: null,
  }),
  { state: "void_no_post" },
);
assert.deepEqual(
  topUpReservationRecoveryDecision({
    recordedOutcome: "attached",
    baselineCount: 1,
    liveCount: null,
  }),
  { state: "resume", outcome: "attached" },
);
assert.equal(
  safePlanAttachRetry({
    outcome: "failed",
    submissionDisposition: "not_submitted_retryable",
  }),
  true,
);

const completedPlanOutcomes = new Set(["attached", "already_attached"]);
async function driveMockedStaffPlanStep(
  stage: string,
  operations: {
    attach: () => Promise<any>;
    reconcile: () => Promise<any>;
  },
) {
  const readOnly = staffPlanRequiresReadOnlyReconciliation(stage, false);
  const result = readOnly
    ? await operations.reconcile()
    : await operations.attach();
  return {
    result,
    stage: completedPlanOutcomes.has(String(result?.outcome || ""))
      ? "completed"
      : staffPlanStageAfterResult(stage, false, result),
  };
}

let preflightAttempts = 0;
let preflightPostCalls = 0;
const preflightOperations = {
  attach: async () => {
    preflightAttempts += 1;
    if (preflightAttempts === 1) {
      return {
        outcome: "failed",
        detail: "mocked carrier GET failed before POST",
        submissionDisposition: planAttachFailureDisposition({
          hasSubmissionMarker: false,
          hasInheritedFence: false,
        }),
      };
    }
    preflightPostCalls += 1;
    return {
      outcome: "attached",
      detail: "mocked attach confirmed",
      submissionDisposition: "confirmed",
    };
  },
  reconcile: async () => {
    throw new Error("retryable preflight failure must not enter read-only reconciliation");
  },
};
let preflightStep = await driveMockedStaffPlanStep(
  "line_provisioned",
  preflightOperations,
);
assert.equal(preflightStep.stage, "plan_retryable");
preflightStep = await driveMockedStaffPlanStep(
  preflightStep.stage,
  preflightOperations,
);
assert.equal(preflightStep.stage, "completed");
assert.equal(preflightAttempts, 2);
assert.equal(preflightPostCalls, 1);

for (const status of [408, 409]) {
  let ambiguousPostCalls = 0;
  let staleReconcileReads = 0;
  const ambiguousOperations = {
    attach: async () => {
      ambiguousPostCalls += 1;
      return {
        outcome: "pending",
        detail: `mocked ambiguous ${status} with stale confirmation read`,
        submissionDisposition: carrierPostFailureDisposition(status),
      };
    },
    reconcile: async () => {
      staleReconcileReads += 1;
      return {
        outcome: "pending",
        detail: "mocked stale carrier read after uncertain POST",
        submissionDisposition: "uncertain",
      };
    },
  };
  let ambiguousStep = await driveMockedStaffPlanStep(
    "line_provisioned",
    ambiguousOperations,
  );
  assert.equal(ambiguousStep.stage, "plan_submitting");
  ambiguousStep = await driveMockedStaffPlanStep(
    ambiguousStep.stage,
    ambiguousOperations,
  );
  assert.equal(ambiguousStep.stage, "plan_submitting");
  assert.equal(ambiguousPostCalls, 1);
  assert.equal(staleReconcileReads, 1);
}

async function driveMockedStaffLineStep(
  stage: string,
  operations: {
    provision: () => Promise<any>;
    reconcile: () => Promise<any>;
  },
) {
  if (stageRequiresExistingLineRecovery(stage)) {
    return {
      line: await operations.reconcile(),
      stage,
    };
  }
  const provision = await operations.provision();
  return {
    line: provision.ok ? provision.body : null,
    stage: provision.ok ? "completed" : staffLineStageAfterProvision(provision),
  };
}

for (const status of [408, 409]) {
  let linePostCalls = 0;
  let staleLineReads = 0;
  const lineOperations = {
    provision: async () => {
      linePostCalls += 1;
      return {
        ok: false,
        status,
        body: {
          stage: "create-line",
          upstreamStatus: status,
          submissionDisposition: carrierPostFailureDisposition(status),
        },
      };
    },
    reconcile: async () => {
      staleLineReads += 1;
      return null;
    },
  };
  let lineStep = await driveMockedStaffLineStep(
    "eligibility_validated",
    lineOperations,
  );
  assert.equal(lineStep.stage, "line_submitting");
  assert.equal(lineStep.line, null);
  lineStep = await driveMockedStaffLineStep(lineStep.stage, lineOperations);
  assert.equal(lineStep.stage, "line_submitting");
  assert.equal(lineStep.line, null);
  assert.equal(linePostCalls, 1);
  assert.equal(staleLineReads, 1);
}
assert.equal(recoveredLineOutsideBaseline(["line-a"], ["line-a"]), null);
assert.equal(
  recoveredLineOutsideBaseline(["line-a"], ["line-a", "line-b"]),
  "line-b",
);
assert.equal(canRetryCreateAfterEndUserRebind("end_user", 404), true);
assert.equal(canRetryCreateAfterEndUserRebind("end_user", 500), false);
for (const status of [408, 409, 425, 429]) {
  let createPostCalls = 1;
  let staleRecoveryReads = 1;
  let identityRebindCalls = 0;
  let fenceClears = 0;
  let disposition = carrierPostFailureDisposition(status);
  if (canRetryCreateAfterEndUserRebind("end_user", status)) {
    identityRebindCalls += 1;
    createPostCalls += 1;
    disposition = carrierPostFailureDisposition(404);
    if (disposition === "definitive_rejection") fenceClears += 1;
  }
  if (disposition === "definitive_rejection") fenceClears += 1;
  assert.equal(createPostCalls, 1);
  assert.equal(staleRecoveryReads, 1);
  assert.equal(identityRebindCalls, 0);
  assert.equal(fenceClears, 0);
  assert.equal(disposition, "uncertain");
}
assert.equal(emptyCreateLineResponseIsUncertain(null), true);
assert.equal(emptyCreateLineResponseIsUncertain({ lineId: "line-b" }), false);
const ownedClaim = {
  request_hash: hash,
  actor_user_id: "actor-1",
  target_user_id: "target-1",
  source: "agent_crm",
  oxio_environment: "staging",
};
assert.equal(claimMatchesExecution(ownedClaim, {
  requestHash: hash,
  actorId: "actor-1",
  targetId: "target-1",
  source: "agent_crm",
  environment: "staging",
}), true);
assert.equal(claimMatchesExecution(ownedClaim, {
  requestHash: `${hash.slice(0, -1)}${hash.endsWith("0") ? "1" : "0"}`,
  actorId: "actor-1",
  targetId: "target-1",
  source: "agent_crm",
  environment: "staging",
}), false);
const simulated = await executeStaffActivationPayment({
  amount: "29.00",
  currency: "USD",
  reference: `staff-activation-${hash}`,
});
assert.deepEqual(
  {
    mode: simulated.paymentMode,
    settlement: simulated.settlementStatus,
    providerCalled: simulated.providerCalled,
    reference: simulated.reference,
  },
  {
    mode: "test",
    settlement: "simulated",
    providerCalled: false,
    reference: `staff-activation-${hash}`,
  },
);
assert.deepEqual(
  resolveCrmRoleScopeUpdate({
    currentRole: "agent",
    currentOrganizationId: "org-existing",
    requestedRole: "agent",
    organizationProvided: false,
    requestedOrganizationId: undefined,
  }),
  {
    effectiveRole: "agent",
    organizationId: "org-existing",
    shouldWriteOrganization: true,
    error: null,
  },
);
assert.match(
  resolveCrmRoleScopeUpdate({
    currentRole: "user",
    currentOrganizationId: null,
    requestedRole: "agent",
    organizationProvided: false,
    requestedOrganizationId: undefined,
  }).error ?? "",
  /organization is required/i,
);
assert.deepEqual(
  resolveCrmRoleScopeUpdate({
    currentRole: "agent",
    currentOrganizationId: "org-existing",
    requestedRole: "agent",
    organizationProvided: true,
    requestedOrganizationId: "org-reassigned",
  }),
  {
    effectiveRole: "agent",
    organizationId: "org-reassigned",
    shouldWriteOrganization: true,
    error: null,
  },
);
const freshSimulatedActivationOrders = [
  "subscription_created",
  "staff_activated",
  "plan_order_staff_activation",
].map((orderType) =>
  withOrderPaymentProvenance(
    {
      orderType,
      metadata: { fixture: true },
    },
    STAFF_ACTIVATION_ORDER_PROVENANCE,
  ),
);
for (const orderRecord of freshSimulatedActivationOrders) {
  assert.equal(orderRecord.paymentMode, "test");
  assert.equal(orderRecord.settlementStatus, "simulated");
  assert.equal(orderRecord.metadata?.provenance, "staff_activation");
  assert.equal(
    completedOrderPurchaseAction(orderRecord.paymentMode),
    "simulated_test_purchase",
  );
}

const service = fs.readFileSync("server/staff-activation.ts", "utf8");
const agentRoutes = fs.readFileSync("server/routes-agent-crm.ts", "utf8");
const crmRoutes = fs.readFileSync("server/routes-crm.ts", "utf8");
const reporting = fs.readFileSync("server/reporting-capture.ts", "utf8");
const reportingDdl = fs.readFileSync("server/brandiq-reporting-ddl.ts", "utf8");
const storage = fs.readFileSync("server/storage.ts", "utf8");
const risk = fs.readFileSync("server/storage-risk.ts", "utf8");
const startup = fs.readFileSync("server/index.ts", "utf8");
const lineProvisioning = fs.readFileSync("server/oxio-line-provisioning.ts", "utf8");
const oxioActions = fs.readFileSync("server/oxio-agent-actions.ts", "utf8");
const subscriptionCreate = fs.readFileSync("server/subscription-create.ts", "utf8");
assert.match(service, /userHasCurrentEnvLine/);
assert.match(service, /staffActivationLockPool/);
assert.match(service, /SELECT pg_try_advisory_lock/);
assert.match(service, /pg_advisory_unlock/);
assert.doesNotMatch(service, /SELECT pg_advisory_lock\(/);
assert.doesNotMatch(service, /pg_advisory_xact_lock/);
assert.match(service, /provisionUser/);
assert.match(service, /attachPlanForUserLines/);
assert.match(service, /paymentMode: "test"/);
assert.match(service, /simulationReference/);
assert.match(service, /orderProvenance: STAFF_ACTIVATION_ORDER_PROVENANCE/);
assert.match(service, /ST[AFF_]+ACTIVATION_ORDER_PROVENANCE/);
assert.match(subscriptionCreate, /withOrderPaymentProvenance/);
assert.match(storage, /withOrderPaymentProvenance/);
assert.match(
  storage,
  /userData\.role !== "partner" &&\s+userData\.role !== "agent"/,
);
assert.match(crmRoutes, /resolveCrmRoleScopeUpdate/);
assert.match(service, /carrier_stage='port_submitting'/);
assert.match(service, /prior port submission may still be propagating/i);
assert.match(service, /executionClaimOwned && claim/);
assert.match(service, /Another activation for this customer is still pending/);
assert.match(service, /startStaffActivationReconciliation/);
assert.match(service, /requiresPortCredentials/);
assert.match(service, /claim\.subscription_id/);
assert.match(service, /carrier_stage='port_submitted',carrier_reference=\$2/);
assert.match(service, /reconcileExistingPlanForUserLines/);
assert.match(service, /lineProvisionCanRetrySafely/);
assert.match(service, /eligibility_validated/);
assert.match(fs.readFileSync("server/oxio-plan-attach.ts", "utf8"), /PLAN_SUBMISSION_FENCE_PREFIX/);
assert.match(fs.readFileSync("server/oxio-plan-attach.ts", "utf8"), /pendingStaffPlanFence/);
assert.match(fs.readFileSync("server/oxio-plan-attach.ts", "utf8"), /inheritedSubmissionFence/);
assert.doesNotMatch(service, /requests\.length === 1/);
assert.doesNotMatch(fs.readFileSync("server/oxio-agent-actions.ts", "utf8"), /portingRequests\?\.\[0\]/);
assert.match(service, /Agent has no verified organization scope/);
assert.match(service, /actor\.organizationId \?\? null/);
assert.doesNotMatch(service, /resolveUserBrandId\(actor\.id\)/);
assert.match(agentRoutes, /ackValid\(actor\.id, req\.params\.id\)/);
for (const text of [reporting, storage, risk]) {
  assert.match(text, /paymentMode|payment_mode/);
  assert.match(text, /settlementStatus|settlement_status/);
}
assert.match(startup, /CREATE TABLE IF NOT EXISTS activation_idempotency/);
assert.match(startup, /payments_simulation_reference_uniq/);
assert.match(startup, /carrier_stage/);
assert.match(startup, /CREATE TABLE IF NOT EXISTS oxio_line_submission_fences/);
assert.match(startup, /CREATE TABLE IF NOT EXISTS oxio_port_submission_fences/);
assert.match(startup, /port_attempt_number/);
assert.match(startup, /attempt_reference/);
assert.match(startup, /baseline_requests/);
assert.match(oxioActions, /carrierLockPool/);
assert.match(oxioActions, /portPreflightFailureDisposition/);
assert.match(oxioActions, /terminalPortFenceCanRetry/);
assert.match(lineProvisioning, /claimLineSubmissionFence/);
assert.match(lineProvisioning, /readLineSubmissionFence/);
assert.match(lineProvisioning, /baseline_line_ids/);
assert.match(lineProvisioning, /baseline_known/);
const lineFenceClaim = lineProvisioning.indexOf("const fenceId = await claimLineSubmissionFence");
const lineCreateCall = lineProvisioning.indexOf("line = await tryCreate", lineFenceClaim);
assert.ok(lineFenceClaim >= 0 && lineCreateCall > lineFenceClaim);
const portFenceClaim = oxioActions.indexOf(
  "const fenceId = await claimPortSubmissionFence",
);
const portLock = oxioActions.indexOf(
  "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
  oxioActions.indexOf("export async function portIn"),
);
const portFenceRead = oxioActions.indexOf(
  "existingFence = await readPortSubmissionFence",
  portLock,
);
const portCreateCall = oxioActions.indexOf(
  "submitted = await portInNumber",
  portFenceClaim,
);
assert.ok(
  portLock >= 0 &&
    portFenceRead > portLock &&
    portFenceClaim > portFenceRead &&
    portCreateCall > portFenceClaim,
);
assert.match(oxioActions, /readPortSubmissionFence/);
assert.match(oxioActions, /getPortingRequests\(lineId\)/);
assert.match(oxioActions, /portPostErrorIsDefinitive/);
assert.match(service, /stageRequiresExistingLineRecovery\(carrierStage\)/);
assert.match(service, /selected plan is no longer eligible/i);
assert.match(startup, /agent-crm\\\/users\\\/\[\^\/\]\+\\\/activate/);
assert.match(startup, /port-in/);
assert.match(reportingDdl, /COALESCE\(NEW\.payment_mode, 'live'\) = 'live'/);
assert.match(reportingDdl, /COALESCE\(NEW\.settlement_status, 'settled'\) = 'settled'/);
assert.match(reportingDdl, /simulated_test_purchase/);
assert.match(crmRoutes, /p\.paymentMode !== "live" \|\| p\.settlementStatus !== "settled"/);
assert.match(crmRoutes, /Staff activation orders can only change status through carrier reconciliation/);

const dbClient = await sessionPool.connect();
const createdKeys: string[] = [];
let createdLineFence: { targetId: string; environment: string } | null = null;
let createdPortFence: { lineId: string; environment: string } | null = null;
try {
  const actorResult = await dbClient.query(
    "SELECT id,role,organization_id FROM users WHERE role IN ('owner','admin') ORDER BY CASE WHEN role='owner' THEN 0 ELSE 1 END LIMIT 1",
  );
  const targetResult = await dbClient.query(
    "SELECT id FROM users WHERE id<>$1 ORDER BY created_at ASC LIMIT 1",
    [actorResult.rows[0]?.id ?? ""],
  );
  const actor = actorResult.rows[0];
  const targetId = targetResult.rows[0]?.id;
  assert.ok(actor?.id && targetId, "behavioral claim checks need two existing users");
  const environment = getOxioConfig().environment;
  const suffix = crypto.randomUUID().replace(/-/g, "");
  const contractFenceEnvironment = `contract-${suffix}`;
  const contractPortLockKey = portSubmissionLockKey(
    `contract-lock-line-${suffix}`,
    contractFenceEnvironment,
  );
  const primaryPortLockClient = await carrierLockPool.connect();
  const contender = await carrierLockPool.connect();
  let primaryPortLockHeld = false;
  let contenderPortLockHeld = false;
  try {
    const primaryLock = await primaryPortLockClient.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [contractPortLockKey],
    );
    primaryPortLockHeld = primaryLock.rows[0]?.locked === true;
    assert.equal(primaryPortLockHeld, true);
    const blockedContender = await contender.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [contractPortLockKey],
    );
    assert.equal(blockedContender.rows[0]?.locked, false);
    await primaryPortLockClient.query("SELECT pg_advisory_unlock(hashtext($1))", [
      contractPortLockKey,
    ]);
    primaryPortLockHeld = false;
    const acquiredAfterRelease = await contender.query(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [contractPortLockKey],
    );
    contenderPortLockHeld = acquiredAfterRelease.rows[0]?.locked === true;
    assert.equal(contenderPortLockHeld, true);
  } finally {
    if (primaryPortLockHeld) {
      await primaryPortLockClient
        .query("SELECT pg_advisory_unlock(hashtext($1))", [
          contractPortLockKey,
        ])
        .catch(() => undefined);
    }
    if (contenderPortLockHeld) {
      await contender
        .query("SELECT pg_advisory_unlock(hashtext($1))", [
          contractPortLockKey,
        ])
        .catch(() => undefined);
    }
    primaryPortLockClient.release();
    contender.release();
  }
  const saturatedStaffClients = await Promise.all(
    Array.from({ length: 4 }, () => staffActivationLockPool.connect()),
  );
  let nestedCarrierClient: Awaited<ReturnType<typeof carrierLockPool.connect>> | null =
    null;
  try {
    let timeout: NodeJS.Timeout | undefined;
    const [sessionProbe, carrierProbeClient] = await Promise.all([
      Promise.race([
        sessionPool.query("SELECT 1::int AS ok"),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("session pool was starved by staff locks")),
            2_000,
          );
        }),
      ]),
      carrierLockPool.connect(),
    ]);
    nestedCarrierClient = carrierProbeClient;
    if (timeout) clearTimeout(timeout);
    assert.equal(sessionProbe.rows[0]?.ok, 1);
    const carrierProbe = await nestedCarrierClient.query(
      "SELECT 1::int AS ok",
    );
    assert.equal(carrierProbe.rows[0]?.ok, 1);
  } finally {
    nestedCarrierClient?.release();
    for (const client of saturatedStaffClients) client.release();
  }
  createdLineFence = { targetId, environment: contractFenceEnvironment };
  const contractPortLine = `contract-line-${suffix}`;
  createdPortFence = {
    lineId: contractPortLine,
    environment: contractFenceEnvironment,
  };
  const portReference = portSubmissionReference("+14155550123");
  const portAttempt = portAttemptReference("+14155550123", "contract-attempt");
  const firstPortFence = await dbClient.query(
    `INSERT INTO oxio_port_submission_fences
      (line_id,oxio_environment,phone_reference,attempt_reference,
       baseline_requests,baseline_known,submission_owner)
     VALUES($1,$2,$3,$4,$5::jsonb,true,'contract-owner')
     ON CONFLICT (line_id,oxio_environment) DO NOTHING
     RETURNING line_id`,
    [
      contractPortLine,
      contractFenceEnvironment,
      portReference,
      portAttempt,
      JSON.stringify(portBaseline),
    ],
  );
  const duplicatePortFence = await dbClient.query(
    `INSERT INTO oxio_port_submission_fences
      (line_id,oxio_environment,phone_reference,submission_owner)
     VALUES($1,$2,$3,'competing-owner')
     ON CONFLICT (line_id,oxio_environment) DO NOTHING
     RETURNING line_id`,
    [
      contractPortLine,
      contractFenceEnvironment,
      portSubmissionReference("+16475550123"),
    ],
  );
  assert.equal(firstPortFence.rowCount, 1);
  assert.equal(duplicatePortFence.rowCount, 0);
  const storedPortFence = await dbClient.query(
    `SELECT phone_reference,attempt_reference,baseline_requests,baseline_known,submission_owner
       FROM oxio_port_submission_fences
      WHERE line_id=$1 AND oxio_environment=$2`,
    [contractPortLine, contractFenceEnvironment],
  );
  assert.equal(storedPortFence.rows[0]?.phone_reference, portReference);
  assert.equal(storedPortFence.rows[0]?.attempt_reference, portAttempt);
  assert.equal(storedPortFence.rows[0]?.baseline_known, true);
  assert.deepEqual(storedPortFence.rows[0]?.baseline_requests, portBaseline);
  assert.equal(storedPortFence.rows[0]?.submission_owner, "contract-owner");
  assert.notEqual(storedPortFence.rows[0]?.phone_reference, "14155550123");
  const firstFence = await dbClient.query(
    `INSERT INTO oxio_line_submission_fences
      (target_user_id,oxio_environment,country_code,baseline_line_ids,force_requested)
     VALUES($1,$2,'US','["line-a"]'::jsonb,true)
     ON CONFLICT (target_user_id,oxio_environment) DO NOTHING
     RETURNING target_user_id`,
    [targetId, contractFenceEnvironment],
  );
  const duplicateFence = await dbClient.query(
    `INSERT INTO oxio_line_submission_fences
      (target_user_id,oxio_environment,country_code)
     VALUES($1,$2,'CA')
     ON CONFLICT (target_user_id,oxio_environment) DO NOTHING
     RETURNING target_user_id`,
    [targetId, contractFenceEnvironment],
  );
  assert.equal(firstFence.rowCount, 1);
  assert.equal(duplicateFence.rowCount, 0);
  assert.equal(
    await clearLineSubmissionFenceIfRecovered(
      targetId,
      contractFenceEnvironment,
      ["line-a", "line-b"],
    ),
    false,
  );
  await dbClient.query(
    `UPDATE oxio_line_submission_fences
        SET baseline_known=true
      WHERE target_user_id=$1 AND oxio_environment=$2`,
    [targetId, contractFenceEnvironment],
  );
  assert.equal(
    await clearLineSubmissionFenceIfRecovered(
      targetId,
      contractFenceEnvironment,
      ["line-a"],
    ),
    false,
  );
  const retainedFence = await dbClient.query(
    `SELECT count(*)::int AS count
       FROM oxio_line_submission_fences
      WHERE target_user_id=$1 AND oxio_environment=$2`,
    [targetId, contractFenceEnvironment],
  );
  assert.equal(retainedFence.rows[0]?.count, 1);
  assert.equal(
    await clearLineSubmissionFenceIfRecovered(
      targetId,
      contractFenceEnvironment,
      ["line-a", "line-b"],
    ),
    true,
  );
  const conflictKey = `task833-conflict-${suffix}`;
  const originalInput = activationInput.parse({
    idempotencyKey: conflictKey,
    planId: "contract-plan-original",
    operation: "new_number",
    countryCode: "US",
  });
  const originalHash = activationFingerprint(targetId, originalInput);
  createdKeys.push(conflictKey);
  await dbClient.query(
    `INSERT INTO activation_idempotency
      (idempotency_key,actor_user_id,target_user_id,source,request_hash,status,response,
       oxio_environment,request_plan_id,request_operation,request_country_code)
     VALUES($1,$2,$3,'admin_crm',$4,'succeeded',$5::jsonb,$6,$7,'new_number','US')`,
    [
      conflictKey,
      actor.id,
      targetId,
      originalHash,
      JSON.stringify({ status: "succeeded", marker: "must-survive-conflict" }),
      environment,
      originalInput.planId,
    ],
  );
  const conflictingReq = {
    user: actor,
    body: { ...originalInput, planId: "contract-plan-changed" },
  } as any;
  await assert.rejects(
    () => activateStaff(conflictingReq, targetId, "admin_crm"),
    (error: any) =>
      error?.statusCode === 409 &&
      /different activation/i.test(String(error?.message || "")),
  );
  const preserved = await dbClient.query(
    "SELECT status,response FROM activation_idempotency WHERE idempotency_key=$1",
    [conflictKey],
  );
  assert.equal(preserved.rows[0]?.status, "succeeded");
  assert.equal(preserved.rows[0]?.response?.marker, "must-survive-conflict");

  const pendingKey = `task833-pending-${suffix}`;
  const competingKey = `task833-competing-${suffix}`;
  createdKeys.push(pendingKey, competingKey);
  await dbClient.query(
    `INSERT INTO activation_idempotency
      (idempotency_key,actor_user_id,target_user_id,source,request_hash,status,response,
       oxio_environment,request_plan_id,request_operation,request_country_code)
     VALUES($1,$2,$3,'admin_crm',$4,'pending',$5::jsonb,$6,$7,'new_number','US')`,
    [
      pendingKey,
      actor.id,
      targetId,
      "a".repeat(64),
      JSON.stringify({ status: "pending", marker: "existing-customer-operation" }),
      environment,
      "contract-plan-pending",
    ],
  );
  const competingReq = {
    user: actor,
    body: {
      idempotencyKey: competingKey,
      planId: "contract-plan-competing",
      operation: "new_number",
      countryCode: "US",
    },
  } as any;
  await assert.rejects(
    () => activateStaff(competingReq, targetId, "admin_crm"),
    (error: any) =>
      error?.statusCode === 409 &&
      /another activation for this customer is still pending/i.test(String(error?.message || "")),
  );
  const competingCount = await dbClient.query(
    "SELECT count(*)::int AS count FROM activation_idempotency WHERE idempotency_key=$1",
    [competingKey],
  );
  assert.equal(competingCount.rows[0]?.count, 0);
  const pendingPreserved = await dbClient.query(
    "SELECT status,response FROM activation_idempotency WHERE idempotency_key=$1",
    [pendingKey],
  );
  assert.equal(pendingPreserved.rows[0]?.status, "pending");
  assert.equal(pendingPreserved.rows[0]?.response?.marker, "existing-customer-operation");
} finally {
  if (createdPortFence) {
    await dbClient.query(
      `DELETE FROM oxio_port_submission_fences
        WHERE line_id=$1 AND oxio_environment=$2`,
      [createdPortFence.lineId, createdPortFence.environment],
    );
  }
  if (createdLineFence) {
    await dbClient.query(
      `DELETE FROM oxio_line_submission_fences
        WHERE target_user_id=$1 AND oxio_environment=$2`,
      [createdLineFence.targetId, createdLineFence.environment],
    );
  }
  if (createdKeys.length) {
    await dbClient.query(
      "DELETE FROM activation_idempotency WHERE idempotency_key = ANY($1::text[])",
      [createdKeys],
    );
  }
  dbClient.release();
}
console.log("Task #833 contract checks passed (no carrier calls made).");
process.exit(0);