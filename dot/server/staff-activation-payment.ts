export type PaymentMode = "live" | "test";
export type SettlementStatus = "pending" | "settled" | "failed" | "simulated";

export interface PaymentExecutionInput {
  amount: string;
  currency: string;
  reference: string;
}

export interface PaymentExecutionResult {
  paymentMode: "test";
  settlementStatus: "simulated";
  amount: string;
  currency: string;
  reference: string;
  providerCalled: false;
}

export interface PaymentExecutor {
  readonly mode: PaymentMode;
  execute(input: PaymentExecutionInput): Promise<PaymentExecutionResult>;
}

class SimulatedTestPaymentExecutor implements PaymentExecutor {
  readonly mode = "test" as const;

  async execute(input: PaymentExecutionInput): Promise<PaymentExecutionResult> {
    if (!/^\d+(?:\.\d{1,2})?$/.test(input.amount)) {
      throw new Error("Plan price is invalid");
    }
    if (!/^[A-Z]{3}$/.test(input.currency)) {
      throw new Error("Plan currency is invalid");
    }
    if (!/^staff-activation-[a-f0-9]{64}$/.test(input.reference)) {
      throw new Error("Simulation reference is invalid");
    }
    return {
      paymentMode: "test",
      settlementStatus: "simulated",
      amount: input.amount,
      currency: input.currency,
      reference: input.reference,
      providerCalled: false,
    };
  }
}

const staffActivationExecutor: PaymentExecutor = new SimulatedTestPaymentExecutor();

/** The executor is selected on the server and cannot be changed by client input. */
export async function executeStaffActivationPayment(
  input: PaymentExecutionInput,
): Promise<PaymentExecutionResult> {
  return staffActivationExecutor.execute(input);
}

/** Future live boundary: intentionally unavailable to staff activation. */
export async function executeLivePayment(): Promise<never> {
  throw new Error("Live payment execution is not enabled for staff-assisted activation");
}