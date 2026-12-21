export const CONTROLLED_MANAGE_URL = "https://OXIOnetwork.com/me";
export const CONTROLLED_SUCCESS_MESSAGE =
  "Your line is active. Sign in to Dot at https://gorse.dotmobile.app/me/plans to retrieve your eSIM profile.";
export const GENERIC_INVITATION = {
  success: false,
  error: "invitation_required",
  message: "This activation cannot be completed. The account holder can sign in or request an invitation.",
} as const;

export type OrchestrationInput = {
  permissions: string[];
  requestKey: string;
  payloadHash: string;
  email: string;
  profileId: string;
};
export type Claim =
  | { kind: "new"; id: string }
  | { kind: "completed" }
  | { kind: "processing" }
  | { kind: "conflict" }
  | { kind: "throttled" }
  | { kind: "prior_failure"; status: number };
export type OrchestrationDeps = {
  claim(input: OrchestrationInput): Promise<Claim>;
  policy(): Promise<{ allowed: boolean }>;
  capAllowed(requestId: string): Promise<boolean>;
  subscriber(email: string): Promise<{ eligible: false } | { eligible: true; userId: string }>;
  eligibleProfile(profileId: string): Promise<{ eligible: false } | { eligible: true; plan: unknown }>;
  checkout(userId: string, plan: unknown, requestId: string): Promise<unknown>;
  subscription(userId: string, plan: unknown, checkout: unknown): Promise<unknown>;
  provision(userId: string, checkout: unknown, subscription: unknown): Promise<{ ok: boolean; pending?: boolean }>;
  finalize(requestId: string, outcome: "completed" | "denied" | "throttled" | "upstream_failure", status: number, context?: unknown): Promise<void>;
  audit(outcome: "completed" | "denied" | "throttled" | "duplicate" | "upstream_failure", status: number, requestId?: string): Promise<void>;
};

const response = (status: number, body: Record<string, unknown>) => ({ status, body });
const profileDenied = { success: false, error: "profile_not_allowed", message: "The selected profile is not available for activation." };
const upstreamFailed = { success: false, error: "activation_failed", message: "Activation could not be completed. Please retry later." };

/** The single decision/sequencing state machine used by production and tests. */
export async function orchestrateControlledActivation(input: OrchestrationInput, d: OrchestrationDeps) {
  if (!input.permissions.includes("line:activate")) {
    await d.audit("denied", 403);
    return response(403, { success: false, error: "insufficient_permissions", message: "This key is not permitted to activate lines." });
  }
  const claim = await d.claim(input);
  if (claim.kind !== "new") {
    if (claim.kind === "throttled") {
      await d.audit("throttled", 429);
      return response(429, { success: false, error: "rate_limit_exceeded", message: "Activation limit reached. Try again later." });
    }
    await d.audit("duplicate", claim.kind === "completed" ? 200 : claim.kind === "processing" ? 202 : claim.kind === "conflict" ? 409 : claim.status);
    if (claim.kind === "completed") return response(200, { success: true, status: "completed", message: CONTROLLED_SUCCESS_MESSAGE, manageUrl: CONTROLLED_MANAGE_URL });
    if (claim.kind === "processing") return response(202, { success: false, status: "processing", message: "This activation request is already processing." });
    return response(claim.kind === "conflict" ? 409 : claim.status, { success: false, error: "idempotency_key_reused", message: "Idempotency-Key was already used or has already completed." });
  }
  const id = claim.id;
  const deny = async (status: number, body: Record<string, unknown>) => {
    await d.finalize(id, "denied", status); await d.audit("denied", status, id); return response(status, body);
  };
  if (!(await d.policy()).allowed) return deny(403, { success: false, error: "activation_unavailable", message: "Activation is not available." });
  if (!(await d.capAllowed(id))) {
    await d.finalize(id, "throttled", 429); await d.audit("throttled", 429, id);
    return response(429, { success: false, error: "rate_limit_exceeded", message: "Activation limit reached. Try again later." });
  }
  const subscriber = await d.subscriber(input.email);
  if (!subscriber.eligible) return deny(422, GENERIC_INVITATION);
  const profile = await d.eligibleProfile(input.profileId);
  if (!profile.eligible) return deny(403, profileDenied);
  let checkout: unknown;
  let subscription: unknown;
  try {
    checkout = await d.checkout(subscriber.userId, profile.plan, id);
    subscription = await d.subscription(subscriber.userId, profile.plan, checkout);
    const provision = await d.provision(subscriber.userId, checkout, subscription);
    if (!provision.ok) throw new Error("provision_failed");
    // Carrier line submission and a local fulfillment acknowledgement are not
    // the same thing. Keep the idempotency claim processing until the durable
    // fulfillment worker confirms the purchased subscription.
    if (provision.pending) {
      return response(202, {
        success: false,
        status: "pending",
        message: "Activation was received and is pending carrier fulfillment confirmation.",
      });
    }
  } catch {
    await d.finalize(id, "upstream_failure", 502, { checkout, subscription });
    await d.audit("upstream_failure", 502, id);
    return response(502, upstreamFailed);
  }
  await d.finalize(id, "completed", 200, { checkout, subscription });
  await d.audit("completed", 200, id);
  return response(200, { success: true, status: "completed", message: CONTROLLED_SUCCESS_MESSAGE, manageUrl: CONTROLLED_MANAGE_URL });
}