import type { CommunicationsScope } from "@shared/communications-policy";
import { canonicalPolicy } from "./communications-policy-service";

// This is a pure synthetic contract harness, not a carrier adapter. Runtime
// ingestion and provisioning stay blocked until reviewed external contracts
// exist. It specifies the evidence needed before any future adapter may claim
// verified activation/disable or retry a command.
export type RoutingOperation = {
  id: string; revision: number; scope: CommunicationsScope;
  requestedHash: string; intent: "apply" | "disable" | "rollback";
  state: "approved" | "provisioning" | "verified_active" | "disabled" | "failed" | "unknown";
  processedEvents: string[]; readbackHash?: string;
};
export type RoutingReceipt = {
  eventId: string; operationId: string; revision: number; scope: CommunicationsScope;
  authenticated: boolean; replayProtected: boolean; contractVerified: boolean;
  outcome: "accepted" | "failed" | "unknown" | "readback";
  policyHash?: string; enforcementStopped?: boolean;
};
export function reconcileSyntheticRoutingOperation(operation: RoutingOperation, receipt: RoutingReceipt): RoutingOperation {
  if (!receipt.authenticated || !receipt.replayProtected || !receipt.contractVerified) throw new Error("Unverified callback contract");
  if (operation.id !== receipt.operationId || operation.revision !== receipt.revision ||
      canonicalPolicy(operation.scope) !== canonicalPolicy(receipt.scope)) throw new Error("Operation/revision/scope mismatch");
  if (operation.processedEvents.includes(receipt.eventId)) return operation;
  if (operation.state === "verified_active" || operation.state === "disabled") return operation;
  const next = { ...operation, processedEvents: [...operation.processedEvents, receipt.eventId] };
  if (receipt.outcome === "accepted") {
    // A late "accepted" response cannot regress an ambiguous submitted outcome
    // into a retryable command or claim activation.
    if (next.state !== "unknown" && next.state !== "failed") next.state = "provisioning";
  } else if (receipt.outcome === "failed") {
    // Failed/unknown submission after an ambiguous carrier outcome is still
    // unknown until a canonical readback settles whether anything took effect.
    next.state = operation.state === "unknown" ? "unknown" : "failed";
  } else if (receipt.outcome === "unknown") next.state = "unknown";
  else {
    if (receipt.policyHash !== operation.requestedHash) { next.state = "unknown"; return next; }
    if (operation.intent === "disable" && receipt.enforcementStopped !== true) { next.state = "unknown"; return next; }
    next.readbackHash = receipt.policyHash;
    next.state = operation.intent === "disable" ? "disabled" : "verified_active";
  }
  return next;
}
export function canSubmitSyntheticOperation(operation: RoutingOperation) {
  // Never retry submitted/ambiguous/failed irreversible operations without
  // independent provider reconciliation. A new approved exact revision is a
  // new operation, not replay of an old one.
  return operation.state === "approved" && operation.processedEvents.length === 0;
}
