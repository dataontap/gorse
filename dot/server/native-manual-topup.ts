/** Only server-persisted reservation evidence, never caller transition metadata.
 * Native Dot top-ups have a purchase ledger, not a fabricated catalogue approval. */
export function canActivateNativeManualTopUp(input: {
  status: string; eventType: string; verifiedPlan: boolean; metadata: Record<string, unknown> | null;
  automaticFenceVerified?: boolean;
}): boolean {
  const m = input.metadata;
  return input.status === "created" && input.eventType === "topup_activated" &&
    input.verifiedPlan && m?.fulfillmentPath === "oxio_native_manual" &&
    m.topUp === true && (m.source === "self_service" || m.source === "admin" ||
      (m.source === "auto_reload" && input.automaticFenceVerified === true)) &&
    m.attachOutcome === "attached" &&
    typeof m.lineId === "string" && m.lineId.length > 0 &&
    typeof m.reservationToken === "string" && m.reservationToken.length > 0;
}
