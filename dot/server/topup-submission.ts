/**
 * Shared irreversible boundary for real and isolated fixture top-ups.
 * Persistence and adapters are supplied by the caller; this module knows
 * nothing about genuine lines, balances, or environment switches.
 */
export interface TopUpSubmissionSteps {
  beforeSubmit: () => Promise<void>;
  approveMockPayment: () => Promise<void>;
  persistSubmissionFence: () => Promise<void>;
  submit: () => Promise<unknown>;
  confirm: () => Promise<boolean>;
  markConfirmed: () => Promise<void>;
  definitiveRejection?: (error: unknown) => boolean;
}

export type TopUpSubmissionOutcome = {
  outcome: "confirmed" | "rejected" | "unknown";
  detail: string;
  submitted: boolean;
};

export async function executeTopUpSubmission(
  steps: TopUpSubmissionSteps,
): Promise<TopUpSubmissionOutcome> {
  try {
    await steps.beforeSubmit();
    await steps.approveMockPayment();
    // Persist before POST. If this write is uncertain the caller retains its
    // durable reservation; no subsequent call may infer absence from time.
    await steps.persistSubmissionFence();
  } catch (error) {
    return {
      outcome: "rejected", submitted: false,
      detail: error instanceof Error ? error.message : "Top-up pre-submit check failed",
    };
  }
  let rejection = false;
  try {
    await steps.submit();
  } catch (error) {
    rejection = steps.definitiveRejection?.(error) === true;
  }
  try {
    // A 2xx (including an empty/malformed body) is NEVER confirmation.
    if (await steps.confirm()) {
      await steps.markConfirmed();
      return { outcome: "confirmed", submitted: true, detail: "Top-up positively confirmed" };
    }
  } catch {
    // A marker failure after positive confirmation must remain uncertain.
    return { outcome: "unknown", submitted: true, detail: "Top-up confirmation could not be durably recorded" };
  }
  return rejection
    ? { outcome: "rejected", submitted: true, detail: "Carrier definitively rejected the top-up" }
    : { outcome: "unknown", submitted: true, detail: "Top-up submitted but not positively confirmed" };
}

export function topUpPriceSnapshot(price: unknown, currency: unknown): { amount: string; currency: string } {
  const amount = typeof price === "number" ? String(price) : price;
  if (typeof amount !== "string" || !/^\d{1,8}(?:\.\d{1,2})?$/.test(amount) ||
      !Number.isFinite(Number(amount)) || Number(amount) <= 0 ||
      typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error("Top-up price and currency must be configured before mock approval");
  }
  return { amount: Number(amount).toFixed(2), currency };
}