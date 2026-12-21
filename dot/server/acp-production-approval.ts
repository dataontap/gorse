import crypto from "crypto";
import { z } from "zod";

export const activationPolicySchema = z.object({
  enabled: z.boolean(),
  organizationId: z.string().min(1).nullable().optional(),
  brandId: z.string().min(1).nullable().optional(),
  allowedProfileIds: z.array(z.string().min(1)).max(100),
  perKeyHourlyCap: z.number().int().min(0).max(10_000),
  perKeyDailyCap: z.number().int().min(0).max(100_000),
}).strict();

export type ActivationPolicyInput = z.infer<typeof activationPolicySchema>;
export const PRODUCTION_CONFIRMATION_PHRASE = "ENABLE PRODUCTION";

export function parseActivationPolicy(input: unknown) {
  return activationPolicySchema.safeParse(input);
}

export function canonicalProductionPolicy(value: ActivationPolicyInput) {
  return JSON.stringify({
    enabled: value.enabled,
    environment: "production",
    organizationId: value.organizationId || null,
    brandId: value.brandId || null,
    allowedProfileIds: [...new Set(value.allowedProfileIds)].sort(),
    perKeyHourlyCap: value.perKeyHourlyCap,
    perKeyDailyCap: value.perKeyDailyCap,
  });
}

export function productionPolicyHash(value: ActivationPolicyInput) {
  return crypto.createHash("sha256").update(canonicalProductionPolicy(value)).digest("hex");
}

export function isExactApprovedProductionPolicy(
  proposed: ActivationPolicyInput,
  current: (ActivationPolicyInput & { productionApprovedAt?: string | Date | null }) | null | undefined,
) {
  return Boolean(current?.productionApprovedAt) &&
    productionPolicyHash(proposed) === productionPolicyHash(current!);
}

export const productionApprovalRequestSchema = z.object({
  challengeId: z.string().min(20),
  confirmation: z.literal(PRODUCTION_CONFIRMATION_PHRASE),
  policy: activationPolicySchema,
}).strict();

export type ApprovalChallenge = {
  actorUserId: string;
  policyHash: string;
  expiresAt: Date | string;
  consumedAt: Date | string | null;
  policyRevision: number;
};

export function verifyProductionChallenge(
  challenge: ApprovalChallenge | null | undefined,
  actorUserId: string,
  proposed: ActivationPolicyInput,
  now = new Date(),
) {
  if (!challenge) return false;
  return challenge.actorUserId === actorUserId &&
    !challenge.consumedAt &&
    new Date(challenge.expiresAt).getTime() > now.getTime() &&
    challenge.policyHash === productionPolicyHash(proposed);
}

export type LockedApprovalState = {
  challenge: ApprovalChallenge | null;
  policyRevision: number;
  consumeAndWrite(nextRevision: number): Promise<void>;
};
export type ApprovalRevisionRepository = {
  withLockedState<T>(challengeId: string, work: (state: LockedApprovalState) => Promise<T>): Promise<T>;
};

/** Shared production commit state machine; the repository supplies serialized locks. */
export function commitProductionApproval(
  repository: ApprovalRevisionRepository,
  input: { challengeId: string; actorUserId: string; policy: ActivationPolicyInput; now?: Date },
) {
  return repository.withLockedState(input.challengeId, async state => {
    if (!verifyProductionChallenge(state.challenge, input.actorUserId, input.policy, input.now) ||
        state.challenge!.policyRevision !== state.policyRevision) return false;
    await state.consumeAndWrite(state.policyRevision + 1);
    return true;
  });
}

export type PolicyRevisionRepository = {
  withLockedPolicy<T>(work: (revision: number) => Promise<T>): Promise<T>;
};

/** Shared serialized revision transition used by production policy writes. */
export function commitProductionPolicyMutation(
  repository: PolicyRevisionRepository,
  write: (nextRevision: number) => Promise<void>,
) {
  return repository.withLockedPolicy(async revision => {
    const nextRevision = revision + 1;
    await write(nextRevision);
    return nextRevision;
  });
}