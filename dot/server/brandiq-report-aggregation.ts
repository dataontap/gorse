export interface SafeReportFact {
  occurredAt: Date;
  provenance: string;
  action: string | null;
  category: string | null;
  reasonCode: string | null;
  outcome: string | null;
  feature: string | null;
  simType: string | null;
  deviceType: string | null;
  purchaseType: string | null;
  activationType: string | null;
  disconnectionType: string | null;
  feedbackType: string | null;
  planCode: string | null;
  planNameSnapshot: string | null;
  chargeType: string | null;
  amountMinor: string | null;
  currency: string | null;
  metricValue: string | null;
}

export function categoryFor(row: SafeReportFact, dimension: string): string {
  const value =
    dimension === "feature" ? row.feature :
    dimension === "sim_type" ? row.simType :
    dimension === "device_type" ? row.deviceType :
    dimension === "purchase_type" ? row.purchaseType :
    dimension === "outcome" ? row.outcome :
    dimension === "disconnection_type" ? row.disconnectionType :
    dimension === "feedback_type" ? row.feedbackType :
    dimension === "activation_type" ? row.activationType :
    dimension === "plan" ? (row.planNameSnapshot || row.planCode) : row.category;
  const suffix = dimension === "feature" && row.action ? ` · ${row.action}` :
    dimension === "device_type" && row.action ? ` · ${row.action}` :
    dimension === "outcome" && row.reasonCode ? ` · ${row.reasonCode}` :
    dimension === "disconnection_type" && row.reasonCode ? ` · ${row.reasonCode}` :
    dimension === "plan" && row.chargeType ? ` · ${row.chargeType}` : "";
  return `${value || "unclassified"}${suffix}`;
}

export function currencies(rows: SafeReportFact[]): Record<string, string> {
  const totals = new Map<string, bigint>();
  for (const row of rows) {
    if (!row.currency || row.amountMinor == null) continue;
    totals.set(row.currency, (totals.get(row.currency) ?? 0n) + BigInt(row.amountMinor));
  }
  return Object.fromEntries([...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => [currency, amount.toString()]));
}

export function compareCurrencies(
  current: SafeReportFact[],
  previous: SafeReportFact[],
  coverage: { current: boolean; previous: boolean } = { current: true, previous: true },
) {
  const c = currencies(current);
  const p = currencies(previous);
  const codes = new Set([...Object.keys(c), ...Object.keys(p)]);
  return Object.fromEntries([...codes].sort().map((currency) => {
    const currentMinor = BigInt(c[currency] ?? "0");
    const previousMinor = BigInt(p[currency] ?? "0");
    return [currency, {
      currentMinor: coverage.current ? currentMinor.toString() : null,
      previousMinor: coverage.previous ? previousMinor.toString() : null,
      absoluteChangeMinor: coverage.current && coverage.previous ? (currentMinor - previousMinor).toString() : null,
      percentChange: !coverage.current || !coverage.previous || previousMinor === 0n
        ? null
        : Number(currentMinor - previousMinor) / Number(previousMinor) * 100,
    }];
  }));
}

export function average(rows: SafeReportFact[]): number | null {
  const values = rows
    .filter((row) => row.metricValue != null && row.metricValue.trim() !== "")
    .map((row) => Number(row.metricValue))
    .filter(Number.isFinite);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function nps(rows: SafeReportFact[]): number | null {
  const values = rows
    .filter((row) => row.feedbackType === "nps" && row.metricValue != null && row.metricValue.trim() !== "")
    .map((row) => Number(row.metricValue))
    .filter(Number.isFinite);
  if (!values.length) return null;
  return ((values.filter((v) => v >= 9).length - values.filter((v) => v <= 6).length) / values.length) * 100;
}

export function compare(current: number | null, previous: number | null) {
  return {
    current, previous,
    absoluteChange: current == null || previous == null ? null : current - previous,
    percentChange: current == null || previous == null || previous === 0 ? null : ((current - previous) / previous) * 100,
  };
}

export function aggregateRows(
  current: SafeReportFact[],
  previous: SafeReportFact[],
  dimension: string,
  coverage: { current: boolean; previous: boolean } = { current: true, previous: true },
) {
  const keys = new Set([...current.map((r) => categoryFor(r, dimension)), ...previous.map((r) => categoryFor(r, dimension))]);
  return [...keys].sort().map((category) => {
    const c = current.filter((r) => categoryFor(r, dimension) === category);
    const p = previous.filter((r) => categoryFor(r, dimension) === category);
    return {
      category, ...compare(coverage.current ? c.length : null, coverage.previous ? p.length : null),
      amountsByCurrency: coverage.current ? currencies(c) : {},
      previousAmountsByCurrency: coverage.previous ? currencies(p) : {},
      currencyComparisons: compareCurrencies(c, p, coverage),
      averageMetric: coverage.current ? average(c) : null,
      previousAverageMetric: coverage.previous ? average(p) : null,
    };
  });
}