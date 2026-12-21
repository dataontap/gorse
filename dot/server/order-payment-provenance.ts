export interface OrderPaymentProvenance {
  paymentMode: "live" | "test";
  settlementStatus: "pending" | "settled" | "failed" | "simulated";
  metadata?: Record<string, unknown>;
  source?: string;
}

export const STAFF_ACTIVATION_ORDER_PROVENANCE: OrderPaymentProvenance = {
  paymentMode: "test",
  settlementStatus: "simulated",
  metadata: {
    provenance: "staff_activation",
    paymentExecution: "simulated",
  },
};

export const TOPUP_ORDER_PROVENANCE: OrderPaymentProvenance = {
  paymentMode: "test",
  settlementStatus: "simulated",
  metadata: {
    provenance: "mock_topup",
    paymentMode: "test",
    settlementStatus: "simulated",
    paymentExecution: "simulated",
  },
};

export function withOrderPaymentProvenance<
  T extends { metadata?: Record<string, unknown> | null },
>(
  order: T,
  provenance?: OrderPaymentProvenance,
): T & {
  paymentMode?: OrderPaymentProvenance["paymentMode"];
  settlementStatus?: OrderPaymentProvenance["settlementStatus"];
} {
  if (!provenance) return order;
  return {
    ...order,
    ...(provenance.source ? { source: provenance.source } : {}),
    paymentMode: provenance.paymentMode,
    settlementStatus: provenance.settlementStatus,
    metadata: {
      ...(order.metadata ?? {}),
      ...(provenance.metadata ?? {}),
    },
  };
}