import { createHmac, timingSafeEqual } from "node:crypto";
import type {
  BossCallbackEvent,
  BossOrderState,
  BossServiceOrder,
  BossServiceOrderCreate,
  BossResourceStatus,
} from "./boss-contract";
import {
  TMF641_CONTACT_SCHEMA_LOCATION,
  TMF641_SCHEMA_LOCATION,
  TMF641_SERVICE_ORDER_TYPE,
  bossCreateLineCatalogIntentSchema,
  bossCallbackEventSchema,
} from "./boss-contract";
import { bossOutcomeStatus, parseBossOutcome, type ParsedBossOutcome } from "./boss-order-contract";

/** Immutable, app-owned snapshot. BOSS identifiers are references, never templates authored here. */
export interface SavedServiceProfileSnapshot {
  snapshotId: string;
  subscriberId: string;
  brandId: string;
  bossOfferingId: string;
  country: string;
  createdAt: string;
  intent: {
    voice: boolean;
    data: boolean;
    messaging: boolean;
    roaming: boolean;
    conferenceCalling?: boolean;
    callDisplay?: boolean;
  };
}

export interface ProfileOrderContext {
  transactionId: string;
  contact: {
    city?: string;
    stateOrProvince?: string;
    postCode?: string;
    street1?: string;
    street2?: string;
  };
  supportingResources?: Array<{
    name: "MSISDN" | "ESIM" | "PSIM";
    id: string;
    status: "HOLD" | "ASSIGNED";
  }>;
}

/** Maps saved intent to TMF641 characteristics; it cannot create or edit a BOSS template. */
export function mapSavedProfileToCreateLineOrder(
  snapshot: Readonly<SavedServiceProfileSnapshot>,
  context: Readonly<ProfileOrderContext>,
): BossServiceOrderCreate {
  const characteristics = [
    ["voiceService", snapshot.intent.voice],
    ["dataService", snapshot.intent.data],
    ["messagingService", snapshot.intent.messaging],
    ["roamingService", snapshot.intent.roaming],
    ["conferenceCalling", snapshot.intent.conferenceCalling],
    ["callDisplay", snapshot.intent.callDisplay],
    ["planOfferingId", snapshot.bossOfferingId],
    ["profileSnapshotId", snapshot.snapshotId],
  ] as const;
  return {
    "@type": TMF641_SERVICE_ORDER_TYPE,
    "@schemaLocation": TMF641_SCHEMA_LOCATION,
    orderType: "CREATE_LINE",
    externalId: snapshot.subscriberId,
    serviceOrderItem: [
      {
        action: "ADD",
        service: {
          id: "SRV000035",
          serviceCharacteristic: characteristics
            .filter((entry) => entry[1] !== undefined)
            .map(([name, value]) => ({ name, value: value! })),
          supportingResource: context.supportingResources,
        },
      },
    ],
    externalReference: [
      { externalReferenceType: "transactionId", id: context.transactionId },
    ],
    relatedParty: [{ id: snapshot.brandId }],
    contactMedium: [
      {
        "@type": "ContactMedium",
        "@schemaLocation": "http://www.kloudville.com/extension/tmf/partyRole/kvs",
        mediumType: "ADDRESS",
        characteristic: {
          country: snapshot.country.toUpperCase(),
          ...context.contact,
          contactType: "SHIPPING",
        },
      },
    ],
  };
}

/**
 * Maps only the documented CREATE_LINE shape from an already-pinned catalog
 * snapshot. Values are not inferred from mutable plan/profile records. The
 * offering is a BOSS reference, never a copied BOSS template.
 */
export function mapCatalogCreateLineOrder(input: Readonly<{
  intent: unknown;
  externalId: string;
  transactionId: string;
  externalBrandId: string;
  bossOfferingId: string;
  country: string;
  characteristics: Readonly<Record<string, string | number | boolean | null | Array<string | number | boolean | null>>>;
  contact?: ProfileOrderContext["contact"];
  supportingResources?: ProfileOrderContext["supportingResources"];
}>): BossServiceOrderCreate {
  const intent = bossCreateLineCatalogIntentSchema.parse(input.intent);
  const supplied = Object.entries(input.characteristics)
    .map(([name, value]) => ({ name, value }));
  if (supplied.some(({ name }) => name === "planOfferingId")) {
    throw new Error("Catalog CREATE_LINE characteristics must not override planOfferingId");
  }
  return {
    "@type": TMF641_SERVICE_ORDER_TYPE,
    "@schemaLocation": TMF641_SCHEMA_LOCATION,
    orderType: intent.orderType,
    externalId: input.externalId,
    serviceOrderItem: [{
      action: "ADD",
      service: {
        id: intent.serviceId,
        serviceCharacteristic: [
          ...supplied,
          { name: "planOfferingId", value: input.bossOfferingId },
        ],
        supportingResource: input.supportingResources,
      },
    }],
    externalReference: [{ externalReferenceType: "transactionId", id: input.transactionId }],
    relatedParty: [{ id: input.externalBrandId }],
    contactMedium: [{
      "@type": "ContactMedium",
      "@schemaLocation": TMF641_CONTACT_SCHEMA_LOCATION,
      mediumType: "ADDRESS",
      characteristic: {
        country: input.country.toUpperCase(),
        ...(input.contact ?? {}),
        contactType: "SHIPPING",
      },
    }],
  };
}

export type LocalBossOrderState =
  | "simulated"
  | "pending"
  | "in_progress"
  | "confirmed"
  | "failed"
  | "partial";

export function mapBossOrderState(state: BossOrderState): LocalBossOrderState {
  switch (state) {
    case "acknowledged": return "pending";
    case "inProgress": return "in_progress";
    case "completed": return "confirmed";
    case "failed": return "failed";
    case "partial": return "partial";
    case "COMPLETED": return "confirmed";
    case "CANCELLED": return "failed";
    case "FAILED": return "failed";
    case "PORTIN_FAILED":
    case "PORTOUT_FAILED":
    case "HSS_FULFILLMENT_FAILURE":
    case "MATRIXX_FULFILLMENT_FAILURE":
    case "SIMARTIS_FULFILLMENT_FAILURE":
    case "NGOTA_FULFILLMENT_FAILURE":
    case "PORTIN_CANCELED":
    case "PORTOUT_CANCELED":
      return "failed";
    case "SUBMITTED": return "pending";
    case "22":
    case "26":
    case "29":
      return "in_progress";
    default: return "in_progress";
  }
}

export { bossOutcomeStatus, parseBossOutcome };
export type { ParsedBossOutcome };

/** Partial is terminal for review but is never provisioning confirmation. */
export function isBossOrderConfirmed(order: Pick<BossServiceOrder, "state">): boolean {
  return order.state === "completed";
}

export type InventoryWorkflowState =
  | "searched"
  | "held"
  | "referenced"
  | "assigned"
  | "released";

export interface InventoryWorkflow {
  resourceId: string;
  state: InventoryWorkflowState;
  bossStatus: BossResourceStatus;
  holdExpiresAt?: string;
  orderExternalId?: string;
}

export type InventoryEvent =
  | { type: "HOLD"; holdExpiresAt: string }
  | { type: "REFERENCE"; orderExternalId: string }
  | { type: "ASSIGN" }
  | { type: "RELEASE" };

export function transitionInventory(
  current: Readonly<InventoryWorkflow>,
  event: InventoryEvent,
): InventoryWorkflow {
  if (event.type === "HOLD" && current.state === "searched" && current.bossStatus === "AVAILABLE") {
    return { ...current, state: "held", bossStatus: "HOLD", holdExpiresAt: event.holdExpiresAt };
  }
  if (event.type === "REFERENCE" && current.state === "held") {
    return { ...current, state: "referenced", orderExternalId: event.orderExternalId };
  }
  if (event.type === "ASSIGN" && current.state === "referenced") {
    return { ...current, state: "assigned", bossStatus: "ASSIGNED" };
  }
  if (
    event.type === "RELEASE" &&
    (current.state === "held" || current.state === "referenced")
  ) {
    return {
      resourceId: current.resourceId,
      state: "released",
      bossStatus: "AVAILABLE",
    };
  }
  throw new Error(`Invalid inventory transition: ${current.state} -> ${event.type}`);
}

export interface BossReplayStore {
  /** Atomically claims a key until expiry; false means it was already seen. */
  claim(key: string, expiresAtEpochMs: number): Promise<boolean>;
}

export interface BossCallbackHeaders {
  signature: string | undefined;
  timestamp: string | undefined;
}

export interface VerifiedBossCallback {
  callback: BossCallbackEvent;
  timestampEpochMs: number;
}

export interface BossSignedTenant {
  externalBrandId: string;
  environment: "staging" | "production";
}

/** HMAC v2 canonical input: timestamp.externalBrandId.environment.rawBytes. */
export function bossCallbackSignature(
  secret: string,
  timestamp: string,
  tenant: BossSignedTenant,
  rawBody: string | Buffer,
): string {
  return createHmac("sha256", secret)
    .update(timestamp)
    .update(".")
    .update(tenant.externalBrandId)
    .update(".")
    .update(tenant.environment)
    .update(".")
    .update(rawBody)
    .digest("hex");
}

function parseSignature(raw: string): Buffer | null {
  const value = raw.startsWith("sha256=") ? raw.slice(7) : raw;
  return /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, "hex") : null;
}

export async function verifyBossCallback(
  rawBody: string | Buffer,
  headers: BossCallbackHeaders,
  replayStore: BossReplayStore,
  options: {
    /** Must be sourced only from BOSS_CALLBACK_SECRET. */
    callbackSecret: string;
    signedTenant: BossSignedTenant;
    nowEpochMs?: number;
    toleranceMs?: number;
  },
): Promise<VerifiedBossCallback> {
  if (!options.callbackSecret) throw new Error("BOSS_CALLBACK_SECRET is not configured");
  if (!headers.timestamp || !headers.signature) throw new Error("Missing BOSS callback signature headers");
  const numericTimestamp = Number(headers.timestamp);
  // Gateways commonly send Unix seconds; accept either seconds or milliseconds
  // while signing the exact header text received.
  const timestampEpochMs = numericTimestamp < 10_000_000_000
    ? numericTimestamp * 1000
    : numericTimestamp;
  const now = options.nowEpochMs ?? Date.now();
  const tolerance = options.toleranceMs ?? 5 * 60_000;
  if (!Number.isSafeInteger(timestampEpochMs) || Math.abs(now - timestampEpochMs) > tolerance) {
    throw new Error("BOSS callback timestamp is outside the replay window");
  }
  verifyBossCallbackSignature(rawBody, headers, {
    callbackSecret: options.callbackSecret,
    signedTenant: options.signedTenant,
    nowEpochMs: now,
    toleranceMs: tolerance,
  });
  const decoded = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : rawBody);
  // The guide envelope is { event: { serviceOrder } }; the supplied gateway
  // samples wrap that object in notification and put eventId/eventTime there.
  // Normalize only that documented wrapper before applying the strict schema.
  const notification = decoded && typeof decoded === "object" ? decoded.notification : undefined;
  const callbackPayload = decoded && typeof decoded === "object" &&
    notification && typeof notification === "object" && notification.event &&
    typeof notification.event === "object"
    ? {
      ...notification.event,
      correlationId: decoded.correlationId,
      externalId: decoded.externalId,
      eventTime: notification.event.eventTime ?? notification.event.timeOccurred,
    }
    : decoded;
  const parsed = bossCallbackEventSchema.parse(callbackPayload);
  const replayKey = `${options.signedTenant.environment}:${options.signedTenant.externalBrandId}:${parsed.eventId}:${headers.timestamp}:${headers.signature}`;
  if (!(await replayStore.claim(replayKey, timestampEpochMs + tolerance))) {
    throw new Error("Replayed BOSS callback");
  }
  return { callback: parsed, timestampEpochMs };
}

/** Verify the tenant-bound signature before any tenant lookup or durable claim. */
export function verifyBossCallbackSignature(
  rawBody: string | Buffer,
  headers: BossCallbackHeaders,
  options: { callbackSecret: string; signedTenant: BossSignedTenant; nowEpochMs?: number; toleranceMs?: number },
): void {
  if (!options.callbackSecret || !headers.timestamp || !headers.signature) throw new Error("Invalid BOSS callback authentication");
  const numeric = Number(headers.timestamp);
  const timestamp = numeric < 10_000_000_000 ? numeric * 1000 : numeric;
  const now = options.nowEpochMs ?? Date.now();
  if (!Number.isSafeInteger(timestamp) || Math.abs(now - timestamp) > (options.toleranceMs ?? 5 * 60_000)) {
    throw new Error("Invalid BOSS callback authentication");
  }
  const actual = parseSignature(headers.signature);
  const expected = Buffer.from(bossCallbackSignature(
    options.callbackSecret, headers.timestamp, options.signedTenant, rawBody,
  ), "hex");
  if (!actual || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new Error("Invalid BOSS callback authentication");
  }
}

export function getBossCallbackSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.BOSS_CALLBACK_SECRET?.trim();
  if (!secret) throw new Error("BOSS_CALLBACK_SECRET is not configured");
  return secret;
}

const sensitiveKey = /authorization|secret|password|token|cookie|pin|iccid|imsi|activation/i;
export function redactBossValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[TRUNCATED]";
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactBossValue(item, depth + 1));
  if (!value || typeof value !== "object") {
    return typeof value === "string" && value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .slice(0, 100)
      .map(([key, item]) => [
        key,
        sensitiveKey.test(key) ? "[REDACTED]" : redactBossValue(item, depth + 1),
      ]),
  );
}

export interface LegacyServiceSnapshot {
  subscriberId: string;
  lifecycleState: string;
  offeringId: string | null;
  msisdn: string | null;
  simId: string | null;
}

export interface BossServiceSnapshot {
  subscriberId: string;
  lifecycleState: string;
  offeringId: string | null;
  msisdn: string | null;
  simId: string | null;
  observedAt: string;
}

export type DriftField = Exclude<keyof LegacyServiceSnapshot, "subscriberId">;
export interface BossDriftObservation {
  subscriberId: string;
  field: DriftField | "missing_in_boss";
  legacyValue: string | null;
  bossValue: string | null;
  severity: "info" | "warning" | "critical";
}

export function compareLegacyToBoss(
  legacy: Readonly<LegacyServiceSnapshot>,
  boss: Readonly<BossServiceSnapshot> | null,
): BossDriftObservation[] {
  if (!boss) {
    return [{
      subscriberId: legacy.subscriberId,
      field: "missing_in_boss",
      legacyValue: legacy.subscriberId,
      bossValue: null,
      severity: "critical",
    }];
  }
  const fields: DriftField[] = ["lifecycleState", "offeringId", "msisdn", "simId"];
  return fields.flatMap((field) =>
    legacy[field] === boss[field]
      ? []
      : [{
          subscriberId: legacy.subscriberId,
          field,
          legacyValue: legacy[field],
          bossValue: boss[field],
          severity: field === "lifecycleState" ? "critical" as const : "warning" as const,
        }],
  );
}

export interface PollCandidate {
  orderId: string;
  state: LocalBossOrderState;
  lastPolledAt: Date | null;
  attemptCount: number;
}

export function nextPollDelayMs(attemptCount: number, baseMs = 5_000, maxMs = 300_000): number {
  return Math.min(maxMs, baseMs * 2 ** Math.min(Math.max(attemptCount, 0), 10));
}

export function isPollingDue(candidate: PollCandidate, now: Date): boolean {
  if (["confirmed", "failed", "partial", "simulated"].includes(candidate.state)) return false;
  if (!candidate.lastPolledAt) return true;
  return now.getTime() - candidate.lastPolledAt.getTime() >= nextPollDelayMs(candidate.attemptCount);
}

/**
 * Persistence boundary for the task-792 tables. Implementations may use the
 * agreed boss_* tables without importing parallel schema declarations.
 */
export interface BossPersistence {
  saveCatalogOffering(offering: unknown): Promise<void>;
  saveServiceOrder(order: BossServiceOrder, correlationId: string): Promise<void>;
  saveCallback(event: BossCallbackEvent, receivedAt: Date): Promise<void>;
  saveResource(resource: InventoryWorkflow): Promise<void>;
  saveDriftObservations(observations: BossDriftObservation[]): Promise<void>;
}