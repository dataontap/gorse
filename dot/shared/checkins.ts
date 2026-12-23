/** The short check-ins a new customer gets, in order. */
export const CHECKIN_STEPS = ["purchase", "install", "plan", "data"] as const;
export type CheckinStep = (typeof CHECKIN_STEPS)[number];

export interface CheckinFacts {
  bought: boolean;
  delivered: boolean;
  hasPlan: boolean;
  /** The carrier has reported mobile data use since the purchase. */
  dataSeen: boolean;
  /** Steps already answered: true means it went well, false means help was needed. */
  answers: Partial<Record<CheckinStep, boolean>>;
}

/** What to ask now. "addPlan" is a reminder, not a question. */
export function nextCheckin({ bought, delivered, hasPlan, dataSeen, answers }: CheckinFacts): CheckinStep | "addPlan" | null {
  if (!bought) return null;
  if (answers.purchase === undefined) return "purchase";
  if (!delivered) return null;
  // Data use proves the eSIM is installed, so there is no need to ask.
  if (!answers.install && !dataSeen) return "install";
  if (!hasPlan) return "addPlan";
  if (answers.plan === undefined) return "plan";
  return answers.data ? null : "data";
}
