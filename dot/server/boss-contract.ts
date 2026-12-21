import { z } from "zod";

/** TMF641/Kloudville values are case-sensitive. Do not normalize them. */
export const TMF641_SERVICE_ORDER_TYPE = "ServiceOrder_Create" as const;
export const TMF641_SCHEMA_LOCATION =
  "http://www.kloudville.com/extension/tmf/serviceOrder/kvs" as const;
export const TMF641_CONTACT_SCHEMA_LOCATION =
  "http://www.kloudville.com/extension/tmf/partyRole/kvs" as const;

export const bossOrderTypeSchema = z.enum([
  "CREATE_LINE",
  "PLAN_PROVISIONING",
  "PLAN_CHANGE",
  "PLAN_CANCEL",
  "PLAN_ACTIVATE",
  "PLAN_SUSPEND",
  "PLAN_RESUME",
  "SUSPEND",
  "PAUSE",
  "RESUME",
  "REACTIVATE",
  "CANCEL",
  "TERMINATE",
  "SIMSWAP",
  "CHANGEMSISDN",
  "PORTIN",
  "PORTOUT",
  "ACTIVATE",
]);

export const bossOrderActionSchema = z.enum([
  "ADD",
  "add",
  "REMOVE",
  "delete",
  "CANCEL",
  "DISCONNECT",
  "NOCHANGE",
  "RENEWAL",
  "SUSPEND",
  "RESUME",
  "CHANGE",
  "UPGRADE",
  "DOWNGRADE",
  "ACCTRANSFER",
]);

export const bossOrderStateSchema = z.enum([
  "acknowledged",
  "inProgress",
  "completed",
  "failed",
  "partial",
]);

/**
 * Kloudville emits the fulfillment milestones shown in the supplied Order
 * States workbook.  They are deliberately enumerated rather than accepted as
 * arbitrary strings: an unknown state must not be treated as completion.
 */
export const bossProviderOrderStateSchema = z.enum([
  "SUBMITTED",
  "HSS_FULFILLMENT",
  "HSS_FULFILLMENT_FAILURE",
  "HSS_SS_FULFILLMENT",
  "MATRIXX_FULFILLMENT",
  "MATRIXX_FULFILLMENT_FAILURE",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "PORTER_FULFILLMENT",
  "PORTER_FULFILLMENT_FAILURE",
  "PORTIN_FAILED",
  "PORTIN_CANCELED",
  "PORTED",
  "NOTIFIED_BSS",
  "PORTOUT_FAILED",
  "PORTOUT_CANCELED",
  "SIMARTIS_FULFILLMENT",
  "SIMARTIS_FULFILLMENT_FAILURE",
  "NGOTA_FULFILLMENT",
  "NGOTA_FULFILLMENT_FAILURE",
  "22",
  "26",
  "29",
]);

export const bossResourceTypeSchema = z.enum(["MSISDN", "ESIM", "PSIM"]);
export const bossResourceStatusSchema = z.enum([
  "AVAILABLE",
  "HOLD",
  "ALLOCATED",
  "ASSIGNED",
  "SUSPENDED",
  "PORTIN",
  "PORTOUT",
  "DISCONTINUED",
]);

const jsonScalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const bossCharacteristicSchema = z.object({
  name: z.string().min(1),
  value: z.union([jsonScalarSchema, z.array(jsonScalarSchema), z.record(jsonScalarSchema)]),
});

export const bossSupportingResourceSchema = z.object({
  name: bossResourceTypeSchema,
  id: z.string().min(1),
  status: bossResourceStatusSchema,
}).superRefine((value, context) => {
  if (value.id.startsWith(`${value.name}.`)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["id"],
      message: "TMF641 supportingResource.id must be the unprefixed concrete resource ID",
    });
  }
});

export const bossServiceSchema = z.object({
  id: z.string().min(1),
  state: z.string().min(1).optional(),
  serviceCharacteristic: z.array(bossCharacteristicSchema).optional(),
  supportingResource: z.array(bossSupportingResourceSchema).optional(),
  // A package service may carry one level of nested component items for the
  // PLAN_PROVISIONING contract. The dedicated schema below narrows this from
  // unknown to ADDON items; the generic mirror preserves it for repository
  // round-tripping without accepting it as a validated plan.
  serviceOrderItem: z.array(z.unknown()).optional(),
  relatedEntity: z
    .array(z.object({ role: z.string().min(1), name: z.string().min(1) }))
    .optional(),
});

export const bossServiceOrderItemSchema: z.ZodTypeAny = z.object({
  id: z.string().min(1).optional(),
  action: bossOrderActionSchema.optional(),
  itemType: z.literal("ADDON").optional(),
  state: z.union([bossOrderStateSchema, bossProviderOrderStateSchema]).optional(),
  service: bossServiceSchema,
});

export const bossContactMediumSchema = z.object({
  "@type": z.literal("ContactMedium"),
  "@schemaLocation": z.literal(TMF641_CONTACT_SCHEMA_LOCATION),
  mediumType: z.literal("ADDRESS"),
  characteristic: z.object({
    country: z.string().regex(/^[A-Z]{2}$/),
    city: z.string().optional(),
    stateOrProvince: z.string().optional(),
    postCode: z.string().optional(),
    street1: z.string().optional(),
    street2: z.string().optional(),
    contactType: z.literal("SHIPPING").default("SHIPPING"),
  }),
});

export const bossServiceOrderCreateSchema = z.object({
  "@type": z.literal(TMF641_SERVICE_ORDER_TYPE),
  "@schemaLocation": z.literal(TMF641_SCHEMA_LOCATION),
  orderType: bossOrderTypeSchema,
  externalId: z.string().min(1),
  requestedStartDate: z.string().datetime({ offset: true }).optional(),
  serviceOrderItem: z.array(bossServiceOrderItemSchema).min(1),
  externalReference: z
    .array(
      z.object({
        externalReferenceType: z.enum(["transactionId", "Channel", "Reason"]),
        id: z.string().min(1),
      }),
    )
    .min(1),
  relatedParty: z.array(z.object({ id: z.string().min(1) })).min(1),
  contactMedium: z.array(bossContactMediumSchema).min(1),
});

const uuidSchema = z.string().regex(
  /^(?:00000000-0000-0000-0000-000000000000|[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i,
  "must be an RFC 4122 UUID",
);
const isoDateTimeSchema = z.string().datetime({ offset: true });
const planValueSchema = z.union([
  z.string(), z.number(), z.boolean(), z.null(),
  z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
]);
const planCharacteristicSchema = z.object({
  name: z.string().min(1),
  value: planValueSchema,
});

const planComponentItemSchema = z.object({
  action: z.literal("ADD"),
  itemType: z.literal("ADDON"),
  service: bossServiceSchema,
}).strict();

const planPackageItemSchema = z.object({
  action: z.literal("ADD"),
  service: bossServiceSchema.extend({
    serviceOrderItem: z.array(planComponentItemSchema).min(1),
  }),
}).strict();

const planCharacteristicNames = new Set([
  "planInstanceId", "planOfferingId", "planOfferingName", "planOfferingType",
  "planOfferingRenewalType", "billingAccountId", "recurrenceInterval",
  "recurrenceUnit", "cycleAlignmentType", "cycleAlignmentValue", "cycleStartType",
  "cycleStartTime", "activationTrigger", "startTime", "autoActivationTime",
  "autoActivationDuration", "autoActivationDurationUnit", "activationExpirationTime",
  "activationExpirationDuration", "activationExpirationDurationUnit", "validityDuration",
  "validityDurationUnit", "validityEndTime", "noExpiration", "endAfterCycleCount",
  "currencyCode", "planChargeAmount", "discountAmount", "discountType", "freeOfCharge",
  "chargeProrationMode", "taxInclusive", "dataChargeAllocationPercentage",
  "voiceChargeAllocationPercentage", "textChargeAllocationPercentage", "serviceType",
  "serviceTreatment", "allowanceAmount", "allowanceUnit", "allowanceProrationMode",
  "serviceBalanceId", "priority", "serviceLocationsList", "trafficLabelId",
  "trafficLabelName", "ratingGroupList", "homeDataSpeed", "dailyRoamingAllowanceLimit",
  "roamingDataSpeed", "roamingSpeedAfterLimit", "dataAllowanceIncludesTethering",
  "homeDestinationList", "roamingDestinationList", "messageType",
  // These legacy profile flags are present in the v14 sample collection; the
  // released hierarchy still permits them as package characteristics.
  "voiceService", "dataService", "messagingService",
]);

function planCharacteristics(item: { service: { serviceCharacteristic?: Array<{ name: string; value: unknown }> } }) {
  return new Map((item.service.serviceCharacteristic ?? []).map((characteristic) => [
    characteristic.name, characteristic.value,
  ]));
}

function duplicatePlanCharacteristics(item: {
  service: { serviceCharacteristic?: Array<{ name: string; value: unknown }> };
}): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const characteristic of item.service.serviceCharacteristic ?? []) {
    if (seen.has(characteristic.name)) duplicates.add(characteristic.name);
    seen.add(characteristic.name);
  }
  return [...duplicates];
}

function addPlanIssue(context: z.RefinementCtx, path: (string | number)[], message: string) {
  context.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

function hasOwn(map: Map<string, unknown>, name: string): boolean {
  return map.has(name);
}

function requireString(
  map: Map<string, unknown>, name: string, context: z.RefinementCtx, path: (string | number)[],
) {
  const value = map.get(name);
  if (typeof value !== "string" || !value.length) addPlanIssue(context, [...path, name], `${name} is required`);
  return value;
}

/**
 * The released Plan Provisioning companion contract. This is deliberately
 * separate from the permissive TMF service-order mirror: PLAN_PROVISIONING
 * has a nested package/component hierarchy and conditional characteristic
 * rules that do not apply to CREATE_LINE.
 */
export const bossPlanProvisioningSchema = z.object({
  "@type": z.literal(TMF641_SERVICE_ORDER_TYPE),
  "@schemaLocation": z.literal(TMF641_SCHEMA_LOCATION),
  orderType: z.literal("PLAN_PROVISIONING"),
  externalId: uuidSchema,
  serviceOrderItem: z.array(planPackageItemSchema).length(1),
  externalReference: z.array(z.object({
    externalReferenceType: z.enum(["transactionId", "Channel", "Reason"]),
    id: z.string().min(1),
  }).strict()).min(1),
  relatedParty: z.array(z.object({ id: z.string().min(1) }).strict()).length(1),
  contactMedium: z.array(z.object({
    "@type": z.literal("ContactMedium"),
    "@schemaLocation": z.literal(TMF641_CONTACT_SCHEMA_LOCATION),
    mediumType: z.literal("ADDRESS"),
    characteristic: z.object({
      country: z.string().regex(/^[A-Z]{2}$/),
      postCode: z.string().min(1),
      stateOrProvince: z.string().optional(),
      city: z.string().optional(),
      street1: z.string().optional(),
      street2: z.string().optional(),
      contactType: z.literal("SHIPPING").default("SHIPPING"),
    }).strict(),
  }).strict()).min(1),
}).strict().superRefine((order, context) => {
  const transactionRefs = order.externalReference.filter((ref) => ref.externalReferenceType === "transactionId");
  if (transactionRefs.length !== 1) {
    addPlanIssue(context, ["externalReference"], "exactly one transactionId external reference is required");
  }
  const contact = order.contactMedium[0]?.characteristic;
  if (contact && ["US", "CA", "MX"].includes(contact.country) && !contact.stateOrProvince) {
    addPlanIssue(context, ["contactMedium", 0, "characteristic", "stateOrProvince"],
      "stateOrProvince is required for US, CA, and MX subscribers");
  }
  const parent = order.serviceOrderItem[0];
  if (!parent) return;
  const packageValues = planCharacteristics(parent);
  const packagePath = ["serviceOrderItem", 0, "service", "serviceCharacteristic"];
  for (const name of duplicatePlanCharacteristics(parent)) {
    addPlanIssue(context, [...packagePath, name], `duplicate characteristic '${name}'`);
  }
  for (const name of packageValues.keys()) {
    if (!planCharacteristicNames.has(name)) {
      addPlanIssue(context, [...packagePath, name], `unknown PLAN_PROVISIONING characteristic '${name}'`);
    }
  }
  const requiredPackage = [
    "planInstanceId", "planOfferingId", "planOfferingName", "planOfferingType",
    "planOfferingRenewalType", "billingAccountId", "activationTrigger",
    "currencyCode", "planChargeAmount", "taxInclusive", "freeOfCharge",
  ];
  for (const name of requiredPackage) {
    if (!hasOwn(packageValues, name)) addPlanIssue(context, [...packagePath, name], `${name} is required`);
  }
  for (const name of planCharacteristicNames) {
    if (packageValues.has(name) && name !== "planInstanceId" && name.endsWith("Id") &&
      typeof packageValues.get(name) !== "string") {
      addPlanIssue(context, [...packagePath, name], `${name} must be a string`);
    }
  }
  for (const name of ["planInstanceId", "planOfferingId"]) {
    const value = packageValues.get(name);
    if (typeof value === "string" && !uuidSchema.safeParse(value).success) {
      addPlanIssue(context, [...packagePath, name], `${name} must be an RFC 4122 UUID`);
    }
  }
  const offeringType = packageValues.get("planOfferingType");
  if (offeringType !== undefined && !["SUBSCRIPTION", "BOOSTER", "ADDON"].includes(String(offeringType))) {
    addPlanIssue(context, [...packagePath, "planOfferingType"], "unknown planOfferingType");
  }
  const renewal = packageValues.get("planOfferingRenewalType");
  if (renewal !== "RECURRING" && renewal !== "ONETIME") {
    if (renewal !== undefined) addPlanIssue(context, [...packagePath, "planOfferingRenewalType"],
      "planOfferingRenewalType must be RECURRING or ONETIME");
  }
  const recurringFields = ["recurrenceInterval", "recurrenceUnit", "cycleAlignmentType"];
  if (renewal === "RECURRING") {
    for (const name of recurringFields) {
      if (!hasOwn(packageValues, name)) addPlanIssue(context, [...packagePath, name], `${name} is required for RECURRING plans`);
    }
    const alignment = packageValues.get("cycleAlignmentType");
    if (![1, 2, 3, 4].includes(alignment as number)) {
      addPlanIssue(context, [...packagePath, "cycleAlignmentType"], "cycleAlignmentType must be 1, 2, 3, or 4");
    }
    if (alignment === 3 && !hasOwn(packageValues, "cycleAlignmentValue")) {
      addPlanIssue(context, [...packagePath, "cycleAlignmentValue"],
        "cycleAlignmentValue is required for FIXED_OFFSET");
    }
    if (alignment !== 3 && hasOwn(packageValues, "cycleAlignmentValue")) {
      addPlanIssue(context, [...packagePath, "cycleAlignmentValue"],
        "cycleAlignmentValue is only valid for FIXED_OFFSET");
    }
    if (packageValues.get("cycleStartType") === "ABSOLUTE" && !hasOwn(packageValues, "cycleStartTime")) {
      addPlanIssue(context, [...packagePath, "cycleStartTime"], "cycleStartTime is required for ABSOLUTE");
    }
    if (hasOwn(packageValues, "cycleStartType") &&
      !["ABSOLUTE", "PURCHASE_TIME"].includes(String(packageValues.get("cycleStartType")))) {
      addPlanIssue(context, [...packagePath, "cycleStartType"], "cycleStartType must be ABSOLUTE or PURCHASE_TIME");
    }
  } else if (renewal === "ONETIME") {
    for (const name of recurringFields) {
      if (hasOwn(packageValues, name)) addPlanIssue(context, [...packagePath, name],
        `${name} must be omitted for ONETIME plans`);
    }
  }
  const trigger = packageValues.get("activationTrigger");
  if (!["IMMEDIATE", "FIRST_USAGE", "EXTERNAL_API", "SCHEDULED_TIME"].includes(String(trigger))) {
    if (trigger !== undefined) addPlanIssue(context, [...packagePath, "activationTrigger"], "unknown activationTrigger");
  }
  const autoTime = hasOwn(packageValues, "autoActivationTime");
  const autoDuration = hasOwn(packageValues, "autoActivationDuration");
  const autoDurationUnit = hasOwn(packageValues, "autoActivationDurationUnit");
  if (trigger === "SCHEDULED_TIME" && autoTime === autoDuration) {
    addPlanIssue(context, [...packagePath, "activationTrigger"],
      "SCHEDULED_TIME requires exactly one of autoActivationTime or autoActivationDuration + autoActivationDurationUnit");
  }
  if (autoDuration !== autoDurationUnit) {
    addPlanIssue(context, [...packagePath, "autoActivationDurationUnit"],
      "autoActivationDuration and autoActivationDurationUnit must be supplied together");
  }
  if (trigger !== "SCHEDULED_TIME" && (autoTime || autoDuration || autoDurationUnit)) {
    addPlanIssue(context, [...packagePath, "activationTrigger"],
      "auto-activation fields are only valid for SCHEDULED_TIME");
  }
  for (const name of ["autoActivationTime", "activationExpirationTime", "validityEndTime", "startTime", "cycleStartTime"]) {
    if (hasOwn(packageValues, name) && (typeof packageValues.get(name) !== "string" ||
      !isoDateTimeSchema.safeParse(packageValues.get(name)).success)) {
      addPlanIssue(context, [...packagePath, name], `${name} must be an ISO 8601 datetime with offset`);
    }
  }
  const validityDuration = hasOwn(packageValues, "validityDuration");
  const validityUnit = hasOwn(packageValues, "validityDurationUnit");
  const validityEnd = hasOwn(packageValues, "validityEndTime");
  const noExpiration = packageValues.get("noExpiration") === true;
  if (validityDuration !== validityUnit) {
    addPlanIssue(context, [...packagePath, "validityDurationUnit"],
      "validityDuration and validityDurationUnit must be supplied together");
  }
  if ((validityDuration && validityEnd) || (noExpiration && (validityDuration || validityEnd))) {
    addPlanIssue(context, [...packagePath, "validityDuration"],
      "validity duration, validityEndTime, and noExpiration are mutually exclusive");
  }
  if (renewal === "ONETIME" && !(validityDuration || validityEnd || noExpiration)) {
    addPlanIssue(context, [...packagePath, "validityDuration"],
      "ONETIME plans require validityDuration + validityDurationUnit, validityEndTime, or noExpiration=true");
  }
  for (const name of ["recurrenceInterval", "cycleAlignmentValue", "autoActivationDuration",
    "activationExpirationDuration", "validityDuration", "endAfterCycleCount"]) {
    if (hasOwn(packageValues, name) &&
      (typeof packageValues.get(name) !== "number" || !Number.isInteger(packageValues.get(name)))) {
      addPlanIssue(context, [...packagePath, name], `${name} must be an integer`);
    }
  }
  if (hasOwn(packageValues, "currencyCode") &&
    (typeof packageValues.get("currencyCode") !== "string" || !/^[A-Z]{3}$/.test(String(packageValues.get("currencyCode"))))) {
    addPlanIssue(context, [...packagePath, "currencyCode"], "currencyCode must be an ISO 4217 code");
  }
  for (const name of ["chargeProrationMode"]) {
    if (hasOwn(packageValues, name) &&
      (typeof packageValues.get(name) !== "number" || ![0, 1, 2, 3].includes(packageValues.get(name) as number))) {
      addPlanIssue(context, [...packagePath, name], `${name} must be 0, 1, 2, or 3`);
    }
  }
  if (hasOwn(packageValues, "discountType") &&
    !["PERCENTAGE", "ABSOLUTE"].includes(String(packageValues.get("discountType")))) {
    addPlanIssue(context, [...packagePath, "discountType"], "discountType must be PERCENTAGE or ABSOLUTE");
  }
  if (hasOwn(packageValues, "discountAmount") !== hasOwn(packageValues, "discountType")) {
    addPlanIssue(context, [...packagePath, "discountType"],
      "discountAmount and discountType must be supplied together");
  }
  const percentages = ["dataChargeAllocationPercentage", "voiceChargeAllocationPercentage", "textChargeAllocationPercentage"];
  const suppliedPercentages = percentages.filter((name) => hasOwn(packageValues, name));
  if (contact?.country === "US" && suppliedPercentages.length !== 3) {
    addPlanIssue(context, [...packagePath, percentages[0]],
      "US plans require all three charge allocation percentages");
  } else if (suppliedPercentages.length && suppliedPercentages.length !== 3) {
    addPlanIssue(context, [...packagePath, percentages[0]], "all three charge allocation percentages are required together");
  } else if (suppliedPercentages.length === 3) {
    const values = percentages.map((name) => packageValues.get(name));
    if (values.some((value) => typeof value !== "number" || value < 0 || value > 1) ||
      Math.abs((values as number[]).reduce((sum, value) => sum + value, 0) - 1) > 1e-9) {
      addPlanIssue(context, [...packagePath, percentages[0]], "charge allocation percentages must be 0-1 and total 1.0");
    }
  }
  const priorities: unknown[] = [];
  parent.service.serviceOrderItem.forEach((component, index) => {
    const values = planCharacteristics(component);
    const path = ["serviceOrderItem", 0, "serviceOrderItem", index, "service", "serviceCharacteristic"];
    for (const name of duplicatePlanCharacteristics(component)) {
      addPlanIssue(context, [...path, name], `duplicate characteristic '${name}'`);
    }
    for (const name of values.keys()) {
      if (!planCharacteristicNames.has(name)) {
        addPlanIssue(context, [...path, name], `unknown PLAN_PROVISIONING characteristic '${name}'`);
      }
    }
    for (const name of ["serviceType", "serviceTreatment", "allowanceUnit", "serviceBalanceId",
      "priority", "serviceLocationsList"]) {
      if (!hasOwn(values, name)) addPlanIssue(context, [...path, name], `${name} is required`);
    }
    const serviceType = values.get("serviceType");
    if (!["DATA_SERVICE", "VOICE_SERVICE", "TEXT_SERVICE"].includes(String(serviceType))) {
      addPlanIssue(context, [...path, "serviceType"], "unknown serviceType");
    }
    if (!["LIMITED", "UNLIMITED", "BLOCKED"].includes(String(values.get("serviceTreatment")))) {
      addPlanIssue(context, [...path, "serviceTreatment"], "unknown serviceTreatment");
    }
    if (values.get("serviceTreatment") === "LIMITED" && !hasOwn(values, "allowanceAmount")) {
      addPlanIssue(context, [...path, "allowanceAmount"], "allowanceAmount is required for LIMITED");
    }
    priorities.push(values.get("priority"));
    if (serviceType === "DATA_SERVICE") {
      for (const name of ["trafficLabelId", "ratingGroupList", "homeDataSpeed"]) {
        if (!hasOwn(values, name)) addPlanIssue(context, [...path, name], `${name} is required for DATA_SERVICE`);
      }
      if (hasOwn(values, "trafficLabelId") && typeof values.get("trafficLabelId") === "string" &&
        !uuidSchema.safeParse(values.get("trafficLabelId")).success) {
        addPlanIssue(context, [...path, "trafficLabelId"], "trafficLabelId must be an RFC 4122 UUID");
      }
      if (!["MAX", "5Mbps", "512Kbps", "128Kbps"].includes(String(values.get("homeDataSpeed")))) {
        addPlanIssue(context, [...path, "homeDataSpeed"], "unknown homeDataSpeed");
      }
      for (const name of ["roamingDataSpeed", "roamingSpeedAfterLimit"]) {
        if (hasOwn(values, name) && !["MAX", "5Mbps", "512Kbps", "128Kbps"].includes(String(values.get(name)))) {
          addPlanIssue(context, [...path, name], `unknown ${name}`);
        }
      }
    } else if (serviceType === "VOICE_SERVICE" || serviceType === "TEXT_SERVICE") {
      if (!hasOwn(values, "homeDestinationList")) addPlanIssue(context, [...path, "homeDestinationList"],
        "homeDestinationList is required for voice/text components");
      if (serviceType === "TEXT_SERVICE" && hasOwn(values, "messageType") &&
        !["SMS", "MMS", "BOTH"].includes(String(values.get("messageType")))) {
        addPlanIssue(context, [...path, "messageType"], "unknown messageType");
      }
    }
    for (const name of ["serviceLocationsList", "homeDestinationList", "roamingDestinationList"]) {
      const value = values.get(name);
      if (value !== undefined && (!Array.isArray(value) || value.some((country) =>
        typeof country !== "string" || !/^[A-Z]{2}$/.test(country)))) {
        addPlanIssue(context, [...path, name], `${name} must be an array of ISO 3166-1 alpha-2 country codes`);
      }
    }
  });
  const comparablePriorities = priorities.filter((value): value is number => typeof value === "number");
  if (new Set(comparablePriorities).size !== comparablePriorities.length) {
    addPlanIssue(context, ["serviceOrderItem", 0, "serviceOrderItem"], "component priorities must be unique");
  }
});

export type BossPlanProvisioning = z.infer<typeof bossPlanProvisioningSchema>;

/** Immutable binding declaration for a PLAN_PROVISIONING operation. */
export const bossPlanProvisioningCatalogIntentSchema = z.object({
  contractVersion: z.literal("tmf641-v4.1.0"),
  orderType: z.literal("PLAN_PROVISIONING"),
  payload: bossPlanProvisioningSchema,
}).strict();

/**
 * The catalog may elect the verified TMF641 create-line contract, but it may
 * not invent an operation name.  This small declaration is stored with the
 * immutable binding snapshot and is deliberately case-sensitive.
 *
 * PLAN_PROVISIONING uses the released package/component declaration above and
 * is never treated as a flat CREATE_LINE template.
 */
export const bossCreateLineCatalogIntentSchema = z.object({
  contractVersion: z.literal("tmf641-v4.1.0"),
  orderType: z.literal("CREATE_LINE"),
  serviceId: z.literal("SRV000035"),
}).strict();

export const bossServiceOrderSchema = z.object({
  id: z.string().min(1),
  href: z.string().optional(),
  externalId: z.string().min(1),
  state: z.union([bossOrderStateSchema, bossProviderOrderStateSchema]),
  orderType: bossOrderTypeSchema.optional(),
  externalReference: z.array(z.object({
    externalReferenceType: z.string(),
    id: z.string().min(1),
  })).optional(),
  serviceOrderItem: z.array(bossServiceOrderItemSchema).optional(),
  orderItem: z.array(bossServiceOrderItemSchema).optional(),
  completionDate: z.string().datetime({ offset: true }).optional(),
  note: z
    .array(
      z.object({
        id: z.string().optional(),
        author: z.string().optional(),
        date: z.string().datetime({ offset: true }).optional(),
        text: z.string(),
      }),
    )
    .optional(),
  "@type": z.literal("ServiceOrder").optional(),
});

/** A read-only mirror of an offering authored and owned by BOSS. */
export const bossCatalogOfferingSchema = z.object({
  id: z.string().min(1),
  brandId: z.string().min(1),
  name: z.string().min(1),
  status: z.string().min(1),
  version: z.string().optional(),
  lastUpdated: z.string().datetime({ offset: true }).optional(),
  characteristics: z.array(bossCharacteristicSchema).default([]),
  source: z.literal("BOSS"),
});

/** Gateway catalog ingestion envelope; these are references, never templates authored by this app. */
export const bossCatalogSyncResponseSchema = z.object({
  brandId: z.string().min(1),
  /**
   * The catalog endpoint's only supported continuation contract is an opaque
   * cursor.  A URL/path is intentionally not accepted: following an
   * unverified upstream URL would turn a read-only mirror into an SSRF
   * primitive and would invent pagination semantics that are not in the
   * contract.
   */
  nextCursor: z.string().min(1).max(1000).optional(),
  /**
   * BOSS must explicitly identify both the snapshot semantics and the exact
   * content revision.  Missing values are not treated as an incremental
   * response or as a stable version.
   */
  fullSnapshot: z.boolean(),
  contentVersion: z.string().trim().min(1).max(200),
  offerings: z.array(z.object({
    id: z.string().min(1),
    code: z.string().min(1),
    name: z.string().min(1),
    description: z.string().optional(),
    offeringType: z.string().optional(),
    lifecycleStatus: z.string().min(1),
    version: z.string().optional(),
    sourceUpdatedAt: z.string().datetime({ offset: true }).optional(),
    characteristics: z.array(z.object({
      name: z.string().min(1),
      value: z.unknown(),
      valueType: z.string().optional(),
      unit: z.string().optional(),
      isRequired: z.boolean().optional(),
    })).optional(),
  })),
}).strict();

const labelValueSchema = z.object({ label: z.string(), value: z.string() });
export const bossMsisdnSchema = z.object({
  value: z.string().regex(/^\d+$/),
  status: bossResourceStatusSchema,
  reservedFor: labelValueSchema.optional(),
  customerPartyRoleId: z.string().optional(),
  availableFrom: z.string().datetime({ offset: true }),
  assignedDate: z.string().datetime({ offset: true }).optional(),
  zone: labelValueSchema,
  lastUpdated: z.string().datetime({ offset: true }),
  npa: z.number().int(),
});

export const bossInventorySearchResponseSchema = z.object({
  msisdns: z.array(bossMsisdnSchema),
  pagerResponse: z.object({
    totalItemCount: z.number().int().nonnegative(),
    lastPage: z.boolean(),
  }),
});

export const bossHoldResourceRequestSchema = z
  .object({
    resourceId: z.string().min(1),
    resourceType: bossResourceTypeSchema,
  })
  .superRefine((value, context) => {
    if (!value.resourceId.startsWith(`${value.resourceType}.`)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["resourceId"],
        message: `resourceId must start with ${value.resourceType}.`,
      });
    }
  });

export const bossHoldResourceResponseSchema = z
  .object({
    msisdn: bossMsisdnSchema.optional(),
    // The gateway returns one `sim` envelope for either ESIM or PSIM. IMSI
    // ladder fields may be present upstream but are intentionally stripped by
    // this safe contract and never persisted by the application.
    sim: z.object({
      id: z.string().min(1).optional(),
      simId: z.string().min(1).optional(),
      iccid: z.string().min(1).optional(),
      status: bossResourceStatusSchema,
    }).refine((sim) => Boolean(sim.id || sim.simId || sim.iccid), {
      message: "SIM hold response requires a concrete SIM identity",
    }).optional(),
  })
  .refine((value) => Boolean(value.msisdn || value.sim), {
    message: "A held resource is required",
  });

export const bossCallbackEventSchema = z.object({
  eventId: z.string().min(1),
  eventTime: z.string().datetime({ offset: true }).optional(),
  eventType: z.literal("ServiceOrderStateChangeEvent"),
  // The gateway guide correlates notifications with serviceOrder.externalId.
  // Some gateway envelopes also carry a correlationId; it is not present in
  // the supplied sample notification envelopes.
  correlationId: z.string().min(1).optional(),
  externalId: z.string().min(1).optional(),
  domain: z.literal("serviceOrdering").optional(),
  title: z.literal("ServiceOrderStateChangeEvent").optional(),
  description: z.string().optional(),
  priority: z.string().optional(),
  timeOccurred: z.string().datetime({ offset: true }).optional(),
  event: z.object({ serviceOrder: bossServiceOrderSchema }),
});

export type BossOrderType = z.infer<typeof bossOrderTypeSchema>;
export type BossOrderState = z.infer<typeof bossOrderStateSchema> | z.infer<typeof bossProviderOrderStateSchema>;
export type BossServiceOrderCreate = z.infer<typeof bossServiceOrderCreateSchema>;
export type BossServiceOrder = z.infer<typeof bossServiceOrderSchema>;
export type BossCatalogOffering = z.infer<typeof bossCatalogOfferingSchema>;
export type BossCallbackEvent = z.infer<typeof bossCallbackEventSchema>;
export type BossResourceStatus = z.infer<typeof bossResourceStatusSchema>;
export type BossCreateLineCatalogIntent = z.infer<typeof bossCreateLineCatalogIntentSchema>;