export type StackableSubscription = {
  id: number;
  planId: string;
  status: string;
  activatedAt?: Date | string | null;
  expiresAt?: Date | string | null;
  cancelledAt?: Date | string | null;
  createdAt?: Date | string | null;
  generalDataAmount?: number | null;
  generalDataUnit?: string | null;
};

export type SubscriptionStack<T extends StackableSubscription> = {
  planId: string;
  current: Array<T & { displayState: "active" | "queued"; queuePosition: number }>;
  history: T[];
  activeCount: number;
  queuedCount: number;
  totalDataMb: number | null;
};

const time = (value: Date | string | null | undefined) => {
  const parsed = value ? new Date(value).getTime() : 0;
  return Number.isFinite(parsed) ? parsed : 0;
};

const allocationTime = (sub: StackableSubscription) =>
  time(sub.activatedAt) || time(sub.createdAt) || sub.id;

export function isHistoricalSubscription(sub: StackableSubscription, now = new Date()) {
  return ["cancelled", "expired", "terminated"].includes(sub.status)
    || (!!sub.expiresAt && time(sub.expiresAt) <= now.getTime());
}

export function dataAmountMb(sub: StackableSubscription): number | null {
  if (sub.generalDataAmount == null) return null;
  return sub.generalDataAmount * (String(sub.generalDataUnit).toUpperCase() === "MB" ? 1 : 1024);
}

export function formatDataTotal(totalMb: number | null): string {
  if (totalMb == null) return "Unlimited";
  if (totalMb >= 1024) {
    const gb = totalMb / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")} GB`;
  }
  return `${totalMb} MB`;
}

export function buildSubscriptionStacks<T extends StackableSubscription>(
  subscriptions: T[],
  now = new Date(),
): SubscriptionStack<T>[] {
  const grouped = new Map<string, T[]>();
  for (const sub of subscriptions) {
    const entries = grouped.get(sub.planId) ?? [];
    entries.push(sub);
    grouped.set(sub.planId, entries);
  }

  return [...grouped.entries()].map(([planId, entries]) => {
    const currentEntries = entries
      .filter((sub) => !isHistoricalSubscription(sub, now))
      .sort((a, b) => allocationTime(a) - allocationTime(b) || a.id - b.id);
    const history = entries
      .filter((sub) => isHistoricalSubscription(sub, now))
      .sort((a, b) => allocationTime(b) - allocationTime(a) || b.id - a.id);
    // The subscription table represents successfully stacked carrier
    // allocations as multiple "active" rows. Only the oldest active row is
    // currently in use; later rows are its carrier queue. If another lifecycle
    // state predates it (created/suspended/grace), keep the real active row
    // first rather than falsely presenting that lifecycle row as in use.
    const activeIndex = currentEntries.findIndex((sub) => sub.status === "active");
    const orderedCurrent = activeIndex > 0
      ? [currentEntries[activeIndex], ...currentEntries.slice(0, activeIndex), ...currentEntries.slice(activeIndex + 1)]
      : currentEntries;
    const activeCount = activeIndex >= 0 ? 1 : 0;
    const current = orderedCurrent.map((sub, index) => ({
      ...sub,
      displayState: activeCount && index === 0 ? "active" as const : "queued" as const,
      queuePosition: activeCount ? index : index + 1,
    }));
    const amounts = current.map(dataAmountMb);
    const totalDataMb = amounts.some((amount) => amount == null)
      ? null
      : amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0);
    return {
      planId,
      current,
      history,
      activeCount,
      queuedCount: Math.max(0, current.length - activeCount),
      totalDataMb,
    };
  }).sort((a, b) => {
    if (!!a.current.length !== !!b.current.length) return a.current.length ? -1 : 1;
    const aTime = allocationTime(a.current[0] ?? a.history[0]);
    const bTime = allocationTime(b.current[0] ?? b.history[0]);
    return bTime - aTime;
  });
}