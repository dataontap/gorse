import type { FreeEsimCheckoutStatus } from "@shared/schema";
import type { FreeEsimCheckoutAction } from "./free-esim-checkout";

export type AcpPreviewStep = {
  id: "product_discovery" | "payment_handoff" | "checkout_validation" | "connectivity";
  label: string;
  status: "success" | "failure" | "blocked";
  detail: string;
};

export type AcpPreviewKey = {
  keyPrefix: string;
  isActive: boolean;
  permissions: string[];
} | null;

export interface AcpPreviewDependencies {
  discoverProducts(): Promise<unknown>;
  getPaymentQuote(planId: string): Promise<unknown>;
  validateCheckoutTransition(status: FreeEsimCheckoutStatus, action: FreeEsimCheckoutAction): FreeEsimCheckoutStatus;
  progressConnectivity(status: FreeEsimCheckoutStatus): FreeEsimCheckoutStatus;
}

function safeProducts(value: unknown): Array<{ planId: string }> {
  if (!value || typeof value !== "object") return [];
  const products = (value as { plans?: unknown }).plans;
  if (!Array.isArray(products)) return [];
  return products
    .filter((product): product is { planId: string } =>
      Boolean(product && typeof product === "object" && typeof (product as { planId?: unknown }).planId === "string"))
    .map(product => ({ planId: product.planId }))
    .sort((left, right) => left.planId.localeCompare(right.planId));
}

function validDemoQuote(value: unknown, planId: string): boolean {
  if (!value || typeof value !== "object") return false;
  const quote = value as Record<string, unknown>;
  return quote.planId === planId &&
    quote.subtotalCents === 0 &&
    quote.taxCents === 0 &&
    quote.totalCents === 0 &&
    quote.currency === "USD" &&
    quote.paymentRequired === false;
}

export function buildRedactedAcpPreviewSummary(
  overall: "success" | "failure",
  keyPrefix: string | null,
  steps: AcpPreviewStep[],
) {
  return [
    "ACP safe transaction preview",
    `Overall: ${overall}`,
    `API key: ${keyPrefix ? `${keyPrefix}••••` : "not selected"}`,
    "Mode: zero-dollar internal test + simulated connectivity; no charge or provisioning attempted",
    ...steps.map(step => `${step.label}: ${step.status.toUpperCase()} — ${step.detail}`),
  ].join("\n");
}

export async function runAcpTransactionPreview(
  key: AcpPreviewKey,
  dependencies: AcpPreviewDependencies,
) {
  const steps: AcpPreviewStep[] = [];
  const keyError = !key
    ? "The selected key no longer exists. Refresh the key list and choose another key."
    : !key.isActive
      ? "The selected key is inactive. Activate it or choose an active key."
      : !key.permissions.includes("profile:read")
        ? "Grant profile:read to the selected key so an agent can discover products."
        : null;

  let planId: string | null = null;
  if (keyError) {
    steps.push({ id: "product_discovery", label: "Product discovery", status: "failure", detail: keyError });
  } else {
    try {
      const products = safeProducts(await dependencies.discoverProducts());
      planId = products[0]?.planId ?? null;
      steps.push(planId
        ? { id: "product_discovery", label: "Product discovery", status: "success", detail: "Discovered a deterministic zero-dollar internal-test connectivity offer." }
        : { id: "product_discovery", label: "Product discovery", status: "failure", detail: "No internal-test connectivity offer is available. Publish a wireless pilot plan with a verified carrier plan mapping." });
    } catch {
      steps.push({ id: "product_discovery", label: "Product discovery", status: "failure", detail: "Product discovery is unavailable. Verify the catalog service and active pilot-plan configuration." });
    }
  }

  let paymentPassed = false;
  if (!planId) {
    steps.push({ id: "payment_handoff", label: "Payment handoff", status: "blocked", detail: "Blocked until product discovery succeeds." });
  } else {
    try {
      const quote = await dependencies.getPaymentQuote(planId);
      paymentPassed = validDemoQuote(quote, planId);
      steps.push(paymentPassed
        ? { id: "payment_handoff", label: "Payment handoff", status: "success", detail: "Validated the zero-dollar internal-test quote. No provider was contacted and no payment information was collected." }
        : { id: "payment_handoff", label: "Payment handoff", status: "failure", detail: "The internal-test quote was not zero-dollar USD or did not match the discovered offer. Check commerce quote configuration." });
    } catch {
      steps.push({ id: "payment_handoff", label: "Payment handoff", status: "failure", detail: "The internal-test quote could not be validated. Check commerce quote configuration." });
    }
  }

  let checkoutStatus: FreeEsimCheckoutStatus = "draft";
  let checkoutPassed = false;
  if (!paymentPassed) {
    steps.push({ id: "checkout_validation", label: "Checkout validation", status: "blocked", detail: "Blocked until payment handoff validation succeeds." });
  } else {
    try {
      for (const action of ["quote", "submit_identity", "verify_current_identity", "confirm"] as const) {
        checkoutStatus = dependencies.validateCheckoutTransition(checkoutStatus, action);
      }
      checkoutPassed = checkoutStatus === "confirmed";
      steps.push(checkoutPassed
        ? { id: "checkout_validation", label: "Checkout validation", status: "success", detail: "The real checkout state validator accepted every fixed demo transition through confirmation." }
        : { id: "checkout_validation", label: "Checkout validation", status: "failure", detail: "The checkout validator did not reach confirmation. Review the checkout state transition rules." });
    } catch {
      steps.push({ id: "checkout_validation", label: "Checkout validation", status: "failure", detail: "A fixed demo checkout transition was rejected. Review the checkout state transition rules." });
    }
  }

  let connectivityPassed = false;
  if (!checkoutPassed) {
    steps.push({ id: "connectivity", label: "Connectivity outcome", status: "blocked", detail: "Blocked until checkout validation succeeds." });
  } else {
    try {
      for (let count = 0; count < 4; count += 1) {
        checkoutStatus = dependencies.progressConnectivity(checkoutStatus);
      }
      connectivityPassed = checkoutStatus === "completed";
      steps.push(connectivityPassed
        ? { id: "connectivity", label: "Connectivity outcome", status: "success", detail: "The real simulator reached completed without a subscription, line, carrier call, or production provisioning." }
        : { id: "connectivity", label: "Connectivity outcome", status: "failure", detail: "The non-production simulator did not reach completed. Review simulated connectivity progression." });
    } catch {
      steps.push({ id: "connectivity", label: "Connectivity outcome", status: "failure", detail: "The non-production simulator rejected a connectivity step. Review simulated connectivity progression." });
    }
  }

  const overall = steps.every(step => step.status === "success") ? "success" : "failure";
  return {
    mode: "safe_preview" as const,
    overall,
    safeguards: {
      paymentProviderContacted: false as const,
      paymentMethodCharged: false as const,
      credentialsIncluded: false as const,
      productionProvisioningAttempted: false as const,
    },
    steps,
    summary: buildRedactedAcpPreviewSummary(overall, key?.keyPrefix ?? null, steps),
  };
}