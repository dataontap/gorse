// Backend boundary for the Task #780 INTERNAL TEST MCP gateway.
//
// Keep carrier/order implementation details out of the MCP transport. A
// InternalTestCommerceService into setupInternalTestMcpGateway) without
// changing the remote MCP contract.

import {
  cancelFreeEsimCheckout,
  createFreeEsimCheckout,
  getFreeEsimCheckout,
  getFreeEsimPilotPlan,
  listFreeEsimPilotPlans,
  retryFreeEsimCheckout,
  serializeFreeEsimCheckout,
} from "./free-esim-checkout";

export interface InternalTestPrincipal {
  authType: "internal_bearer";
  subject: "internal-test-mcp";
  userId: string;
}

export interface InternalTestCommerceService {
  searchEsimPlans(input: Record<string, unknown>, principal: InternalTestPrincipal): Promise<unknown>;
  checkDeviceCompatibility(input: Record<string, unknown>, principal: InternalTestPrincipal): Promise<unknown>;
  getCheckoutQuote(input: Record<string, unknown>, principal: InternalTestPrincipal): Promise<unknown>;
  createCheckoutSession(input: Record<string, unknown>, principal: InternalTestPrincipal): Promise<unknown>;
  getOrderStatus(input: Record<string, unknown>, principal: InternalTestPrincipal): Promise<unknown>;
  getEsimStatus(input: Record<string, unknown>, principal: InternalTestPrincipal): Promise<unknown>;
  cancelOrder(input: Record<string, unknown>, principal: InternalTestPrincipal): Promise<unknown>;
  retryProvisioning(input: Record<string, unknown>, principal: InternalTestPrincipal): Promise<unknown>;
}

function text(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} is required`);
  return value.trim();
}

function publicBaseUrl(): string {
  const configured =
    process.env.APP_URL ||
    process.env.PUBLIC_APP_URL ||
    (process.env.REPLIT_DOMAINS ? `https://${process.env.REPLIT_DOMAINS.split(",")[0]}` : "");
  return configured.replace(/\/+$/, "");
}

function safeCatalogLabel(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const compact = value.replace(/\s+/g, " ").trim().slice(0, 120);
  if (
    !compact ||
    /(?:\b\d{10,22}\b|LPA\s*[:$]|data:image\/|(?:ICCID|MSISDN|IMEI|EID|CVV|CVC)\s*[:=])/i.test(compact)
  ) {
    return fallback;
  }
  return compact;
}

function safeCheckout(row: Awaited<ReturnType<typeof getFreeEsimCheckout>>) {
  const serialized = serializeFreeEsimCheckout(row);
  return {
    orderId: serialized.id,
    status: serialized.status,
    quote: serialized.quote,
    failure: serialized.failure,
    createdAt: serialized.createdAt,
    updatedAt: serialized.updatedAt,
    expiresAt: serialized.expiresAt,
  };
}

export const internalTestCommerceService: InternalTestCommerceService = {
  async searchEsimPlans(input) {
    const countryCode = typeof input.countryCode === "string" ? input.countryCode : undefined;
    const plans = await listFreeEsimPilotPlans(countryCode);
    return {
      pricingMode: "free_internal_test",
      paymentRequired: false,
      plans: plans.map((plan) => ({
        planId: plan.id,
        name: safeCatalogLabel(plan.name, "Dot wireless plan"),
        countries: (plan.country ?? [])
          .map((country) => country.toUpperCase())
          .filter((country) => /^[A-Z]{2,3}$/.test(country)),
        data: plan.generalDataAmount == null
          ? { unlimited: true, unit: "GB" }
          : { amount: Math.max(0, plan.generalDataAmount), unit: "GB" },
        duration: ["CalendarMonth", "30Days", "7Days"].includes(plan.duration)
          ? plan.duration
          : "Custom",
        recurrence: plan.recurrence === "Subscription" ? "Subscription" : "OneTime",
        totalCents: 0,
        currency: "USD",
      })),
    };
  },
  async checkDeviceCompatibility(input) {
    text(input, "manufacturer");
    text(input, "model");
    return {
      compatible: null,
      result: "manual_confirmation_required",
      guidance:
        "Confirm that the device shows an Add eSIM option in network settings. Never send IMEI or EID through chat.",
    };
  },
  async getCheckoutQuote(input) {
    const plan = await getFreeEsimPilotPlan(text(input, "planId"));
    return {
      planId: plan.id,
      planName: safeCatalogLabel(plan.name, "Dot wireless plan"),
      quantity: Number(input.quantity || 1),
      subtotalCents: 0,
      taxCents: 0,
      totalCents: 0,
      currency: "USD",
      paymentRequired: false,
      terms: "Internal testing only. Service and eSIM are free; no payment information is collected.",
    };
  },
  async createCheckoutSession(input, principal) {
    const planId = text(input, "planId");
    await getFreeEsimPilotPlan(planId);
    const created = await createFreeEsimCheckout({
      userId: principal.userId,
      idempotencyKey: text(input, "idempotencyKey"),
      planId,
      countryCode: text(input, "countryCode"),
    });
    const base = publicBaseUrl();
    const checkoutPath = created.resumeToken
      ? `/free-esim/checkout?resume=${encodeURIComponent(created.resumeToken)}`
      : `/me/esim-checkout/${encodeURIComponent(created.checkout.id)}`;
    return {
      ...safeCheckout(created.checkout),
      checkoutUrl: base ? `${base}${checkoutPath}` : checkoutPath,
      paymentRequired: false,
      confirmationRequired: true,
      message: "Open the OXIOnetwork.com page to confirm this free internal-test checkout.",
    };
  },
  async getOrderStatus(input, principal) {
    return safeCheckout(await getFreeEsimCheckout(principal.userId, text(input, "orderId")));
  },
  async getEsimStatus(input, principal) {
    const order = await getFreeEsimCheckout(principal.userId, text(input, "orderId"));
    const realEsimIssued = Boolean(order.subscriptionId && order.lineId);
    const simulationCompleted = order.status === "completed" && !realEsimIssued;
    return {
      orderId: order.id,
      status: order.status,
      esimStatus:
        simulationCompleted ? "simulation_completed" :
        order.status === "completed" ? "installation_available" :
        order.status === "esim_ready" ? "ready" :
        order.status === "failed" ? "failed" : "pending",
      simulated: simulationCompleted,
      realEsimIssued,
      installationUrlAvailable: order.status === "completed" && realEsimIssued,
      sensitiveIdentifiersIncluded: false,
    };
  },
  async cancelOrder(input, principal) {
    const row = await cancelFreeEsimCheckout(
      principal.userId,
      text(input, "orderId"),
      text(input, "idempotencyKey"),
    );
    return safeCheckout(row);
  },
  async retryProvisioning(input, principal) {
    const row = await retryFreeEsimCheckout(
      principal.userId,
      text(input, "orderId"),
      text(input, "idempotencyKey"),
    );
    return safeCheckout(row);
  },
};