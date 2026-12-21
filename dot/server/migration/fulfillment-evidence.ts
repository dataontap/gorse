/**
 * Migration consumes existing certification reads; it does not recreate a
 * second fulfillment or verification store.  These helpers intentionally have
 * no write path and normalize absent certification as `unknown`.
 */
import { getConfirmedSubscriptionFulfillment } from "../subscription-create";

export async function readExistingFulfillmentCertification(userId: string, subscriptionId: number) {
  const confirmed = await getConfirmedSubscriptionFulfillment(userId, subscriptionId);
  return confirmed
    ? { state: "confirmed" as const, source: "service_fulfillment_orders", evidence: confirmed }
    : { state: "unknown" as const, source: "service_fulfillment_orders", evidence: null };
}

export const testerVerificationEvidenceBoundary = {
  source: "service_verification_case_results",
  certification: "not_certified" as const,
  reason: "Tester evidence is free-text self-report and cannot satisfy a live migration approval gate.",
};