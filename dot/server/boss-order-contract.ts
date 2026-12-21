/**
 * The order validation and state tables are provider contract data.  Keep
 * these functions pure so a request can be rejected before a durable
 * acknowledgement or an upstream mutation.
 */

export type BossValidationIssue = {
  orderType: string;
  code: string;
  description: string;
  params?: string;
};

type AnyRecord = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ORDER_TYPES = new Set([
  "CREATE_LINE", "PLAN_PROVISIONING", "SUSPEND", "RESUME", "PAUSE",
  "REACTIVATE", "SIMSWAP", "CANCEL", "TERMINATE", "CHANGEMSISDN",
  "PORTIN", "PORTOUT", "ACTIVATE",
]);

const descriptions: Record<string, string> = {
  OXIO_ERR_COM_001: "Order payload must contain a valid orderType",
  OXIO_ERR_COM_002: "Order payload must contain at least one related party id",
  OXIO_ERR_COM_003: "Order payload must contain at least one service order item",
  OXIO_ERR_COM_004: "Order payload must contain a valid externalId",
  OXIO_ERR_COM_005: "Order payload must contain a transactionId",
  OXIO_ERR_COM_006: "Duplicate transactionId has been submitted",
  OXIO_ERR_COM_007: "Order payload must contain a transactionId in UUID format",
};

function issue(orderType: string, code: string, params?: string): BossValidationIssue {
  return { orderType, code, description: descriptions[code] ?? code, ...(params ? { params } : {}) };
}

function items(payload: AnyRecord): AnyRecord[] {
  return Array.isArray(payload.serviceOrderItem) ? payload.serviceOrderItem : [];
}

function service(item: AnyRecord): AnyRecord {
  return item && item.service && typeof item.service === "object" ? item.service : {};
}

function resources(value: AnyRecord): AnyRecord[] {
  return Array.isArray(value.supportingResource) ? value.supportingResource : [];
}

function hasResource(item: AnyRecord, names: string[], statuses?: string[]): boolean {
  return resources(service(item)).some((resource) =>
    names.includes(resource.name) &&
    typeof (resource.id ?? resource.value) === "string" &&
    (!statuses || statuses.includes(resource.status)),
  );
}

function itemWithService(itemsValue: AnyRecord[], id: string): AnyRecord | undefined {
  return itemsValue.find((item) => service(item).id === id);
}

function lineItem(itemsValue: AnyRecord[]): AnyRecord | undefined {
  return itemWithService(itemsValue, "SRV000035") ??
    itemsValue.find((item) => service(item).id === "SRV000050");
}

function simItem(itemsValue: AnyRecord[]): AnyRecord | undefined {
  return itemWithService(itemsValue, "SRV000034") ??
    itemsValue.find((item) => hasResource(item, ["ESIM", "PSIM"]));
}

function addIssue(
  result: BossValidationIssue[],
  orderType: string,
  code: string,
  description: string,
  params?: string,
) {
  result.push({ orderType, code, description, ...(params ? { params } : {}) });
}

const requiredMobilityCharacteristics = [
  "roamingService", "dataService", "messagingService", "voiceService",
  "conferenceCalling", "callDisplay", "callForwarding", "callWaiting",
  "callHold", "voiceMail",
];

function characteristicNames(item: AnyRecord): Set<string> {
  const values = service(item).serviceCharacteristic;
  return new Set(Array.isArray(values) ? values
    .map((entry) => entry && typeof entry.name === "string" ? entry.name : null)
    .filter((name): name is string => Boolean(name)) : []);
}

/**
 * Returns every workbook validation that fails, in workbook order.  A
 * duplicate transactionId can be supplied by the repository once it has
 * performed its atomic uniqueness check.
 */
export function validateBossOrderPayload(
  payload: unknown,
  options: { duplicateTransactionId?: boolean } = {},
): BossValidationIssue[] {
  const value = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as AnyRecord : {};
  const orderType = typeof value.orderType === "string" ? value.orderType : "";
  const result: BossValidationIssue[] = [];
  if (!ORDER_TYPES.has(orderType)) result.push(issue("COMMON", "OXIO_ERR_COM_001"));
  if (!Array.isArray(value.relatedParty) ||
    !value.relatedParty.some((party: AnyRecord) => typeof party?.id === "string" && party.id.length > 0)) {
    result.push(issue("COMMON", "OXIO_ERR_COM_002"));
  }
  const orderItems = items(value);
  if (!orderItems.length) result.push(issue("COMMON", "OXIO_ERR_COM_003"));
  if (typeof value.externalId !== "string" || !UUID.test(value.externalId)) {
    result.push(issue("COMMON", "OXIO_ERR_COM_004"));
  }
  const transaction = Array.isArray(value.externalReference)
    ? value.externalReference.find((reference: AnyRecord) => reference?.externalReferenceType === "transactionId")
    : undefined;
  const transactionId = transaction?.id;
  if (typeof transactionId !== "string" || !transactionId.length) {
    result.push(issue("COMMON", "OXIO_ERR_COM_005"));
  } else if (!UUID.test(transactionId)) {
    result.push(issue("COMMON", "OXIO_ERR_COM_007"));
  } else if (options.duplicateTransactionId) {
    result.push(issue("COMMON", "OXIO_ERR_COM_006"));
  }

  if (orderType === "CREATE_LINE") {
    const line = lineItem(orderItems);
    const sim = simItem(orderItems);
    if (orderItems.length !== 2) addIssue(result, "MOBILITY", "OXIO_ERR_MOB_001",
      "Line creation order must contain a mobility service and SIM resource");
    if (!line) addIssue(result, "MOBILITY", "OXIO_ERR_MOB_002",
      "Line creation order must contain mobility service");
    if (!sim) addIssue(result, "MOBILITY", "OXIO_ERR_MOB_003",
      "Line creation order must contain SIM service");
    if (orderItems.some((item) => item.action !== "add")) addIssue(result, "MOBILITY", "OXIO_ERR_MOB_004",
      "Line creation service items must use action add");
    if (line && requiredMobilityCharacteristics.some((name) => !characteristicNames(line).has(name))) {
      addIssue(result, "MOBILITY", "OXIO_ERR_MOB_005",
        "Mobility service is missing one or more required service characteristics");
    }
    if (line && resources(service(line)).some((resource) => resource.name === "MSISDN") &&
      !hasResource(line, ["MSISDN"])) {
      addIssue(result, "MOBILITY", "OXIO_ERR_MOB_006",
        "Provided MSISDN must be present under mobility supporting resource");
    }
    if (sim && resources(service(sim)).some((resource) => ["ESIM", "PSIM"].includes(resource.name)) &&
      !hasResource(sim, ["ESIM", "PSIM"])) {
      addIssue(result, "MOBILITY", "OXIO_ERR_MOB_007",
        "Provided ICCID must be present under SIM supporting resource");
    }
    if (orderItems.some((item) => resources(service(item)).length > 1)) addIssue(result, "MOBILITY", "OXIO_ERR_MOB_008",
      "Only 1 supportingResource per item is allowed");
  }

  if (orderType === "PORTIN") {
    const line = lineItem(orderItems);
    const sim = simItem(orderItems);
    if (orderItems.length !== 2) addIssue(result, "PORTIN", "OXIO_ERR_POR_001",
      "Port-in order must contain line service and SIM service");
    if (!line) addIssue(result, "PORTIN", "OXIO_ERR_POR_002", "Port-in order must contain line service");
    if (!sim) addIssue(result, "PORTIN", "OXIO_ERR_POR_003", "Port-in order must contain SIM service");
    if (orderItems.some((item) => item.action !== "add")) addIssue(result, "PORTIN", "OXIO_ERR_POR_004",
      "Port-in service items must use action add");
    if (line && ["donorNetwork", "donorAccountNumber", "portingPIN"]
      .some((name) => !characteristicNames(line).has(name))) addIssue(result, "PORTIN", "OXIO_ERR_POR_005",
      "Port-in order is missing one or more donor information attributes");
    const msisdns = line ? resources(service(line)).filter((resource) => resource.name === "MSISDN") : [];
    if (msisdns.length !== 2) addIssue(result, "PORTIN", "OXIO_ERR_POR_006",
      "Port-in order must contain current and target MSISDN resources");
    if (msisdns.length === 2 && !["ASSIGNED", "PORTIN"].every((status) =>
      msisdns.some((resource) => resource.status === status))) addIssue(result, "PORTIN", "OXIO_ERR_POR_007",
      "Port-in MSISDN resources must include statuses ASSIGNED and PORTIN");
    if (!line || !Array.isArray(service(line).relatedEntity) ||
      !service(line).relatedEntity.some((entity: AnyRecord) => entity.role === "SUBSCRIBER" &&
        typeof entity.name === "string" && entity.name.length > 0)) addIssue(result, "PORTIN", "OXIO_ERR_POR_008",
      "Port-in order must include subscriber related entity information");
    if (!sim || !hasResource(sim, ["ESIM", "PSIM"], undefined)) addIssue(result, "PORTIN", "OXIO_ERR_POR_009",
      "Port-in order must include assigned SIM resource");
  }

  const oneSimOrder: Record<string, [string, string, string]> = {
    SUSPEND: ["OXIO_ERR_SUS_001", "OXIO_ERR_SUS_002", "OXIO_ERR_SUS_003"],
    RESUME: ["OXIO_ERR_RES_001", "OXIO_ERR_RES_002", "OXIO_ERR_RES_003"],
    PAUSE: ["OXIO_ERR_PAU_001", "OXIO_ERR_PAU_002", "OXIO_ERR_PAU_003"],
    REACTIVATE: ["OXIO_ERR_REA_001", "OXIO_ERR_REA_002", "OXIO_ERR_REA_003"],
    CANCEL: ["OXIO_ERR_CAN_001", "OXIO_ERR_CAN_002", "OXIO_ERR_CAN_003"],
  };
  if (oneSimOrder[orderType]) {
    const [countCode, serviceCode, resourceCode] = oneSimOrder[orderType];
    if (orderItems.length !== 1) addIssue(result, orderType, countCode,
      `${orderType[0] + orderType.slice(1).toLowerCase()} order must contain exactly one service item`);
    const sim = simItem(orderItems);
    if (!sim) addIssue(result, orderType, serviceCode, "Order must contain SIM service");
    if (!sim || !hasResource(sim, ["ESIM", "PSIM"], ["ASSIGNED"])) addIssue(result, orderType, resourceCode,
      `${orderType[0] + orderType.slice(1).toLowerCase()} order must include assigned SIM resource`);
  }

  if (orderType === "CHANGEMSISDN") {
    const line = lineItem(orderItems);
    const sim = simItem(orderItems);
    if (orderItems.length !== 2) addIssue(result, "CHANGEMSISDN", "OXIO_ERR_CHM_001",
      "Change MSISDN order must contain line service and SIM service");
    if (!line) addIssue(result, "CHANGEMSISDN", "OXIO_ERR_CHM_002", "Change MSISDN order must contain line service");
    if (!sim) addIssue(result, "CHANGEMSISDN", "OXIO_ERR_CHM_003", "Change MSISDN order must contain SIM service");
    if (orderItems.some((item) => item.action !== "add")) addIssue(result, "CHANGEMSISDN", "OXIO_ERR_CHM_004",
      "Change MSISDN service items must use action add");
    const msisdns = line ? resources(service(line)).filter((resource) => resource.name === "MSISDN") : [];
    if (msisdns.length !== 2) addIssue(result, "CHANGEMSISDN", "OXIO_ERR_CHM_005",
      "Change MSISDN order must include current and new MSISDN resources");
    if (msisdns.length === 2 && !["ASSIGNED", "AVAILABLE"].every((status) =>
      msisdns.some((resource) => resource.status === status))) addIssue(result, "CHANGEMSISDN", "OXIO_ERR_CHM_006",
      "Change MSISDN order must include an assigned current number and an available new number");
    if (!sim || !hasResource(sim, ["ESIM", "PSIM"], ["ASSIGNED"])) addIssue(result, "CHANGEMSISDN", "OXIO_ERR_CHM_007",
      "Change MSISDN order must include assigned SIM resource");
  }

  if (orderType === "TERMINATE") {
    const line = lineItem(orderItems);
    const sim = simItem(orderItems);
    if (orderItems.length !== 2) addIssue(result, "TERMINATE", "OXIO_ERR_TER_001",
      "Terminate order must contain line service and SIM service");
    if (!line) addIssue(result, "TERMINATE", "OXIO_ERR_TER_002", "Terminate order must contain line service");
    if (!sim) addIssue(result, "TERMINATE", "OXIO_ERR_TER_003", "Terminate order must contain SIM service");
    if (orderItems.some((item) => item.action !== "delete")) addIssue(result, "TERMINATE", "OXIO_ERR_TER_004",
      "Terminate service items must use action delete");
    if (!line || !hasResource(line, ["MSISDN"], ["ASSIGNED"])) addIssue(result, "TERMINATE", "OXIO_ERR_TER_005",
      "Terminate order must include assigned MSISDN resource");
    if (!sim || !hasResource(sim, ["ESIM", "PSIM"], ["ASSIGNED"])) addIssue(result, "TERMINATE", "OXIO_ERR_TER_006",
      "Terminate order must include assigned SIM resource");
  }

  if (orderType === "SIMSWAP") {
    const line = lineItem(orderItems);
    const sim = simItem(orderItems);
    if (orderItems.length !== 2) addIssue(result, "SIMSWAP", "OXIO_ERR_SIM_001",
      "SIM swap order must contain line service and SIM service");
    if (!line) addIssue(result, "SIMSWAP", "OXIO_ERR_SIM_002", "SIM swap order must contain line service");
    if (!sim) addIssue(result, "SIMSWAP", "OXIO_ERR_SIM_003", "SIM swap order must contain SIM service");
    if (orderItems.some((item) => item.action !== "add")) addIssue(result, "SIMSWAP", "OXIO_ERR_SIM_004",
      "SIM swap service items must use action add");
    if (!line || !hasResource(line, ["MSISDN"], ["ASSIGNED"])) addIssue(result, "SIMSWAP", "OXIO_ERR_SIM_005",
      "SIM swap order must include assigned MSISDN");
    const sims = sim ? resources(service(sim)).filter((resource) => ["ESIM", "PSIM"].includes(resource.name)) : [];
    if (sims.length !== 2) addIssue(result, "SIMSWAP", "OXIO_ERR_SIM_006",
      "SIM swap order must include current and new SIM resources");
    if (sims.length === 2 && !sims.some((resource) => resource.status === "ASSIGNED")) addIssue(result, "SIMSWAP", "OXIO_ERR_SIM_007",
      "SIM swap must include assigned current SIM");
  }
  return result;
}

/**
 * PORTOUT and ACTIVATE are inbound integration messages rather than TMF641
 * create requests. Their workbook rows therefore have separate validators.
 * The optional inventory/association values are deliberately caller supplied:
 * this function does not pretend to query inventory.
 */
export function validateBossPortOutRequest(
  request: unknown,
  options: { duplicatePortingRequestId?: boolean; inventoryStatus?: string; associatedServiceOrder?: boolean; error?: string } = {},
): BossValidationIssue[] {
  const value = request && typeof request === "object" && !Array.isArray(request) ? request as AnyRecord : {};
  const result: BossValidationIssue[] = [];
  const requestId = typeof value.portingRequestId === "string" ? value.portingRequestId : "";
  const orderType = "PORTOUT";
  const msisdns = Array.isArray(value.msisdn) ? value.msisdn
    : typeof value.msisdn === "string" ? [value.msisdn]
    : Array.isArray(value.serviceOrderItem) ? value.serviceOrderItem.flatMap((item: AnyRecord) =>
      resources(service(item)).filter((resource) => resource.name === "MSISDN").map((resource) => resource.id)) : [];
  if (msisdns.length !== 1) addIssue(result, orderType, "OXIO_ERR_POU_001",
    "Port-Out request should only have one port-out MSISDN");
  if (!requestId || !UUID.test(requestId)) addIssue(result, orderType, "OXIO_ERR_POU_014",
    `Port-Out request portingRequestId must be in UUID format. Porting Request ID: '${requestId}'`, "portingRequestId");
  if (options.duplicatePortingRequestId) addIssue(result, orderType, "OXIO_ERR_POU_015",
    `Port-Out request duplicated portingRequestId has been submitted. Porting Request ID: '${requestId}'`, "portingRequestId");
  if (options.inventoryStatus === "NOT_FOUND") addIssue(result, orderType, "OXIO_ERR_POU_002",
    `Port-out MSISDN is not found in Resource Inventory. Porting Request ID: '${requestId}'. MSISDN: '${msisdns[0] ?? ""}'. Error: '${options.error ?? ""}'`, "portingRequestId, msisdn, error");
  if (options.inventoryStatus && options.inventoryStatus !== "ASSIGNED" && options.inventoryStatus !== "NOT_FOUND") {
    addIssue(result, orderType, "OXIO_ERR_POU_003",
      `Port-out MSISDN should have status ASSIGNED in Resource Inventory. Porting Request ID: '${requestId}'. MSISDN: '${msisdns[0] ?? ""}'`, "portingRequestId, msisdn");
  }
  if (options.associatedServiceOrder === false) addIssue(result, orderType, "OXIO_ERR_POU_004",
    `No associated Service Order is found with Port-out MSISDN. Porting Request ID: '${requestId}'. MSISDN: '${msisdns[0] ?? ""}'. Error: '${options.error ?? ""}'`, "portingRequestId, msisdn, error");
  if (typeof value.error === "string" && value.error.length) addIssue(result, orderType, "OXIO_ERR_POU_005",
    `Port-out order error. Porting Request ID: '${requestId}'. Error: '${value.error}'`, "portingRequestId, message.text");
  return result;
}

export function validateBossActivateRequest(
  request: unknown,
  options: { inventoryStatus?: string; associatedServiceOrder?: boolean; simProduct?: boolean; assignedSim?: boolean; mobileProduct?: boolean; assignedMobile?: boolean; error?: string; duplicateMessageId?: boolean } = {},
): BossValidationIssue[] {
  const value = request && typeof request === "object" && !Array.isArray(request) ? request as AnyRecord : {};
  const result: BossValidationIssue[] = [];
  const messageId = typeof value.messageId === "string" ? value.messageId : "";
  const imsi = typeof value.imsi === "string" ? value.imsi : "";
  if (!UUID.test(messageId)) addIssue(result, "ACTIVATE", "OXIO_ERR_ACT_001",
    `Activate Order: messageId must be in UUID format. MessageId: '${messageId}'`, "messageId");
  if (options.duplicateMessageId) addIssue(result, "ACTIVATE", "OXIO_ERR_ACT_009",
    `Activate Order: duplicated messageId has been submitted. MessageId: '${messageId}'`, "messageId");
  if (options.inventoryStatus && options.inventoryStatus !== "ASSIGNED") addIssue(result, "ACTIVATE", "OXIO_ERR_ACT_002",
    `Activate Order: Resource should have status ASSIGNED in Resource Inventory. IMSI: '${imsi}'. MessageId: '${messageId}'`, "imsi, messageId");
  if (options.associatedServiceOrder === false) addIssue(result, "ACTIVATE", "OXIO_ERR_ACT_003",
    `Activate Order: No associated Service Order is found with IMSI. IMSI: '${imsi}'. MessageId: '${messageId}'`, "imsi, messageId");
  if (options.simProduct === false) addIssue(result, "ACTIVATE", "OXIO_ERR_ACT_004",
    `Activate Order: No SIM product found in associated Service Order. IMSI: '${imsi}'. MessageId: '${messageId}'`, "imsi, messageId");
  if (options.assignedSim === false) addIssue(result, "ACTIVATE", "OXIO_ERR_ACT_005",
    `Activate Order: No ASSIGNED resource found in SIM product. IMSI: '${imsi}'. MessageId: '${messageId}'`, "imsi, messageId");
  if (typeof value.error === "string" || options.error) addIssue(result, "ACTIVATE", "OXIO_ERR_ACT_006",
    `Activate Order order error: IMSI: '${imsi}'. MessageId: '${messageId}'. Error: '${value.error ?? options.error ?? ""}'`, "imsi, messageId, error");
  if (options.mobileProduct === false) addIssue(result, "ACTIVATE", "OXIO_ERR_ACT_007",
    `Activate Order: No Mobile Service product found in associated Service Order. IMSI: '${imsi}'. MessageId: '${messageId}'`, "imsi, messageId");
  if (options.assignedMobile === false) addIssue(result, "ACTIVATE", "OXIO_ERR_ACT_008",
    `Activate Order: No ASSIGNED resource found in Mobile Service product. IMSI: '${imsi}'. MessageId: '${messageId}'`, "imsi, messageId");
  return result;
}

export type BossProviderOrderType =
  | "CREATE_LINE" | "PORTIN" | "SUSPEND" | "RESUME" | "CHANGEMSISDN"
  | "REACTIVATE" | "PAUSE" | "SIMSWAP" | "CANCEL" | "TERMINATE"
  | "PORTOUT" | "ACTIVATE" | "PLAN_PROVISIONING";

/** Exact non-empty cells from 4_Order_States, preserving their order. */
export const BOSS_ORDER_STATE_SEQUENCES: Readonly<Record<BossProviderOrderType, readonly string[]>> = {
  CREATE_LINE: ["SUBMITTED", "HSS_FULFILLMENT", "HSS_FULFILLMENT_FAILURE", "HSS_SS_FULFILLMENT", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE", "COMPLETED", "CANCELLED", "22", "26", "29"],
  PORTIN: ["SUBMITTED", "PORTER_FULFILLMENT", "PORTIN_FAILED", "PORTIN_CANCELED", "PORTED", "HSS_FULFILLMENT", "HSS_FULFILLMENT_FAILURE", "MATRIXX_FULFILLMENT"],
  SUSPEND: ["SUBMITTED", "HSS_FULFILLMENT", "HSS_FULFILLMENT_FAILURE", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE", "COMPLETED", "CANCELLED", "26", "29"],
  RESUME: ["SUBMITTED", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE", "COMPLETED", "CANCELLED"],
  CHANGEMSISDN: ["SUBMITTED", "HSS_FULFILLMENT", "HSS_FULFILLMENT_FAILURE", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE"],
  REACTIVATE: ["SUBMITTED", "HSS_FULFILLMENT", "HSS_FULFILLMENT_FAILURE", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE", "COMPLETED", "CANCELLED"],
  PAUSE: ["SUBMITTED", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE", "COMPLETED", "CANCELLED", "26", "29"],
  SIMSWAP: ["SUBMITTED", "HSS_FULFILLMENT", "HSS_FULFILLMENT_FAILURE", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE"],
  CANCEL: ["SUBMITTED", "HSS_FULFILLMENT", "HSS_FULFILLMENT_FAILURE", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE", "COMPLETED", "CANCELLED"],
  TERMINATE: ["SUBMITTED", "HSS_FULFILLMENT", "HSS_FULFILLMENT_FAILURE", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE", "NGOTA_FULFILLMENT", "NGOTA_FULFILLMENT_FAILURE"],
  PORTOUT: ["SUBMITTED", "NOTIFIED_BSS", "PORTER_FULFILLMENT", "PORTOUT_FAILED", "PORTOUT_CANCELED", "PORTED", "COMPLETED", "CANCELLED"],
  ACTIVATE: ["SUBMITTED", "SIMARTIS_FULFILLMENT", "SIMARTIS_FULFILLMENT_FAILURE", "COMPLETED", "CANCELLED"],
  PLAN_PROVISIONING: ["SUBMITTED", "MATRIXX_FULFILLMENT", "MATRIXX_FULFILLMENT_FAILURE", "COMPLETED", "CANCELLED"],
};

const terminalProviderStates = new Set([
  "COMPLETED", "CANCELLED", "HSS_FULFILLMENT_FAILURE", "MATRIXX_FULFILLMENT_FAILURE",
  "PORTIN_FAILED", "PORTIN_CANCELED", "PORTOUT_FAILED", "PORTOUT_CANCELED",
  "SIMARTIS_FULFILLMENT_FAILURE", "NGOTA_FULFILLMENT_FAILURE",
]);

export function isBossProviderStateTerminal(state: string): boolean {
  return terminalProviderStates.has(state);
}

/**
 * Allows a repeated state (at-least-once callback) and a forward transition
 * only. Failure cells are terminal, as indicated by the parentheses in the
 * workbook.
 */
export function isBossStateTransitionAllowed(
  orderType: BossProviderOrderType,
  currentState: string | null | undefined,
  nextState: string,
): boolean {
  const sequence = BOSS_ORDER_STATE_SEQUENCES[orderType];
  if (!sequence || !sequence.includes(nextState)) return false;
  if (!currentState) return nextState === "SUBMITTED";
  if (currentState === nextState) return true;
  if (isBossProviderStateTerminal(currentState)) return false;
  const currentIndex = sequence.indexOf(currentState);
  return currentIndex >= 0 && sequence.indexOf(nextState) > currentIndex;
}

export type ParsedBossOutcome = {
  eventId: string | null;
  orderId: string;
  externalId: string | null;
  transactionId: string | null;
  rawState: string;
  status: "acknowledged" | "in_progress" | "confirmed" | "failed" | "partial";
  failureReason: string | null;
  resources: Array<{ name: string; id: string; status?: string }>;
  items: Array<{ itemId: string | null; state: string | null; serviceId: string }>;
};

function findServiceOrder(value: AnyRecord): AnyRecord | null {
  if (value.serviceOrder && typeof value.serviceOrder === "object") return value.serviceOrder;
  if (value.notification && typeof value.notification === "object") return findServiceOrder(value.notification);
  if (value.event && typeof value.event === "object") return findServiceOrder(value.event);
  return null;
}

function findString(value: AnyRecord, key: string): string | null {
  return typeof value[key] === "string" ? value[key] : null;
}

export function bossOutcomeStatus(state: string): ParsedBossOutcome["status"] {
  if (state === "completed" || state === "COMPLETED") return "confirmed";
  if (state === "failed" || state === "FAILED" || state === "CANCELLED" ||
    state.endsWith("_FAILURE") || state.endsWith("_FAILED") ||
    state.endsWith("_CANCELED")) return "failed";
  if (state === "partial") return "partial";
  if (state === "acknowledged" || state === "SUBMITTED") return "acknowledged";
  return "in_progress";
}

/**
 * Normalizes both the guide envelope and the sample notification envelopes.
 * No state or resource is guessed: only fields present in the provider
 * response are returned.
 */
export function parseBossOutcome(input: unknown): ParsedBossOutcome | null {
  const root = input && typeof input === "object" && !Array.isArray(input) ? input as AnyRecord : {};
  const order = findServiceOrder(root);
  if (!order || typeof order.id !== "string" || typeof order.state !== "string") return null;
  const itemPayload = Array.isArray(order.serviceOrderItem) ? order.serviceOrderItem
    : Array.isArray(order.orderItem) ? order.orderItem : [];
  const resources: ParsedBossOutcome["resources"] = [];
  const items: ParsedBossOutcome["items"] = itemPayload.map((item: AnyRecord) => {
    const currentService = service(item);
    for (const resource of resourcesOf(currentService)) {
      if (typeof resource.id === "string" && typeof resource.name === "string") {
        resources.push({ name: resource.name, id: resource.id, ...(typeof resource.status === "string" ? { status: resource.status } : {}) });
      }
    }
    return {
      itemId: typeof item.id === "string" ? item.id : null,
      state: typeof item.state === "string" ? item.state : null,
      serviceId: typeof currentService.id === "string" ? currentService.id : "",
    };
  });
  const externalReference = Array.isArray(order.externalReference)
    ? order.externalReference.find((reference: AnyRecord) => reference?.externalReferenceType === "transactionId")
    : undefined;
  const rawState = order.state;
  const wrapperExternalId = findString(root, "externalId");
  const reason = typeof order.failureReason === "string" ? order.failureReason
    : Array.isArray(order.note) ? order.note.map((note: AnyRecord) => note?.text)
      .filter((text: unknown): text is string => typeof text === "string").join("; ") || null : null;
  return {
    eventId: findString(root, "eventId") ?? findString(root.event ?? {}, "eventId") ??
      findString(root.notification ?? {}, "eventId"),
    orderId: order.id,
    externalId: typeof order.externalId === "string" ? order.externalId : wrapperExternalId,
    transactionId: typeof externalReference?.id === "string" ? externalReference.id : null,
    rawState,
    status: bossOutcomeStatus(rawState),
    failureReason: reason,
    resources,
    items,
  };
}

function resourcesOf(value: AnyRecord): AnyRecord[] {
  return Array.isArray(value.supportingResource) ? value.supportingResource : [];
}
