import { and, eq, gte, inArray, isNull, lt, notLike, or, sql } from "drizzle-orm";
import { db } from "@shared/db";
import { brands, insertReportingFactSchema, portRequests, reportingFacts, type InsertReportingFact } from "@shared/schema";
import { brandIqReportRegistry, getBrandIqReportDefinition, type BrandIqReportKey, type ReportPeriod } from "@shared/report-registry";
import { buildCalendarReportWindow, calendarBucket } from "./reporting-windows";
import {
  aggregateRows, average, compare, compareCurrencies, currencies, nps,
  type SafeReportFact,
} from "./brandiq-report-aggregation";

export interface ReportScope {
  organizationId?: string;
  brandId?: string;
}

type SafeFact = SafeReportFact;

const SAFE_PROJECTION = {
  occurredAtText: sql<string>`${reportingFacts.occurredAt}::text`.as("occurred_at_text"),
  brandId: reportingFacts.brandId,
  provenance: reportingFacts.provenance,
  action: reportingFacts.action, category: reportingFacts.category, reasonCode: reportingFacts.reasonCode,
  outcome: reportingFacts.outcome, feature: reportingFacts.feature, simType: reportingFacts.simType,
  deviceType: reportingFacts.deviceType, purchaseType: reportingFacts.purchaseType,
  activationType: reportingFacts.activationType, disconnectionType: reportingFacts.disconnectionType,
  feedbackType: reportingFacts.feedbackType, planCode: reportingFacts.planCode,
  planNameSnapshot: reportingFacts.planNameSnapshot, chargeType: reportingFacts.chargeType,
  amountMinor: reportingFacts.amountMinor, currency: reportingFacts.currency, metricValue: reportingFacts.metricValue,
};

type CoverageState = "complete" | "partial" | "unavailable";
const coverageCategory = (report: { key: BrandIqReportKey; eventType: string }) =>
  report.key === "feature-changes" ? "feature_change:subscriber-preference-v1"
    : report.key === "disconnections-port-outs" ? "disconnection:service-cancellation-v3"
      : report.key === "activation-types" ? "activation:pending-attribution-v2"
        : report.key === "imei-changes" ? "imei_change:verified-hardware-v2"
          : report.eventType;

export function coverageState(
  rows: SafeFact[],
  start: Date,
  end: Date,
  liveCoverageStartedAt: Date | null,
  demoOnlyCoverageComplete: boolean,
): CoverageState {
  if (demoOnlyCoverageComplete) return "complete";
  if (liveCoverageStartedAt && liveCoverageStartedAt <= start) return "complete";
  if (rows.length > 0 || (liveCoverageStartedAt && liveCoverageStartedAt < end)) return "partial";
  return "unavailable";
}

export function hasCompleteDemoOnlyCoverage(
  rows: Array<{ brandId: string; provenance: string }>,
  brandIds: string[],
) {
  return rows.length > 0
    && rows.every((row) => row.provenance === "demo")
    && new Set(rows.map((row) => row.brandId)).size === brandIds.length;
}

export function effectiveLiveCoverageStart(
  brandIds: string[],
  rows: Array<{ brandId: string; eventType: string; occurredAt: Date }>,
) {
  const starts = new Map<string, Date>();
  const gaps = new Map<string, Date>();
  for (const row of rows) {
    const target = row.eventType === "coverage_gap" ? gaps : starts;
    const prior = target.get(row.brandId);
    const replace = row.eventType === "coverage_gap"
      ? !prior || row.occurredAt > prior
      : !prior || row.occurredAt < prior;
    if (replace) target.set(row.brandId, row.occurredAt);
  }
  if (brandIds.some((brandId) => !starts.has(brandId))) return null;
  return new Date(Math.max(...brandIds.map((brandId) =>
    Math.max(starts.get(brandId)!.getTime(), gaps.get(brandId)?.getTime() ?? -Infinity))));
}

export async function assertReportScope(scope: ReportScope): Promise<string[]> {
  const conditions = [];
  if (scope.organizationId) conditions.push(eq(brands.organizationId, scope.organizationId));
  if (scope.brandId) conditions.push(eq(brands.id, scope.brandId));
  const rows = await db.select({ id: brands.id }).from(brands).where(conditions.length ? and(...conditions) : undefined);
  if (scope.brandId && rows.length === 0) throw new Error("Brand is outside the authorized organization scope");
  return rows.map((row) => row.id);
}

export async function appendReportingFact(input: InsertReportingFact) {
  const parsed = insertReportingFactSchema.parse(input);
  const [inserted] = await db.insert(reportingFacts).values(parsed).onConflictDoNothing().returning({ id: reportingFacts.id });
  return { inserted: !!inserted, id: inserted?.id ?? null };
}

export async function startReportingCoverageForBrand(brandId: string, occurredAt = new Date()) {
  const [scope] = await db.select({
    organizationId: brands.organizationId,
    brandId: brands.id,
  }).from(brands).where(eq(brands.id, brandId)).limit(1);
  if (!scope?.organizationId) return 0;
  const subjects = [...new Map(brandIqReportRegistry.map((report) => [
    coverageCategory(report),
    { eventType: report.eventType, category: coverageCategory(report) },
  ])).values()];
  const results = await Promise.all(subjects.map(({ category }) => appendReportingFact({
    organizationId: scope.organizationId!,
    brandId: scope.brandId,
    eventType: "coverage_started",
    occurredAt,
    sourceSystem: "brandiq-reporting-v1",
    sourceEventId: category,
    provenance: "live",
    category,
  })));
  return results.filter((result) => result.inserted).length;
}

export async function getAggregateBrandIqReport(input: {
  key: BrandIqReportKey;
  period: ReportPeriod;
  selection: string;
  timezone: string;
  scope: ReportScope;
}) {
  const definition = getBrandIqReportDefinition(input.key);
  if (!definition) throw new Error("Unknown report");
  const window = buildCalendarReportWindow(input.period, input.selection, input.timezone);
  const brandIds = await assertReportScope(input.scope);
  const base = [eq(reportingFacts.eventType, definition.eventType)];
  if (brandIds.length === 0) {
    return {
      definition, window: serializeWindow(window), scope: { ...input.scope, brandCount: 0 },
      coverage: { status: "unavailable", message: "No authorized brands are available." },
      summary: { count: compare(null, null), currencyAmountUnit: "minor", amountsByCurrency: {}, previousAmountsByCurrency: {}, currencyComparisons: {}, averageMetric: null, previousAverageMetric: null, nps: null },
      breakdown: [], trend: [], provenance: [],
    };
  }
  base.push(inArray(reportingFacts.brandId, brandIds));
  const portDirection = definition.key === "activation-types"
    ? "inbound"
    : definition.key === "disconnections-port-outs" ? "outbound" : null;
  const [currentRaw, previousRaw, coverageRaw, unresolvedPorts] = await Promise.all([
    db.select(SAFE_PROJECTION).from(reportingFacts).where(and(...base, gte(reportingFacts.occurredAt, window.start), lt(reportingFacts.occurredAt, window.end))),
    db.select(SAFE_PROJECTION).from(reportingFacts).where(and(...base, gte(reportingFacts.occurredAt, window.previousStart), lt(reportingFacts.occurredAt, window.previousEnd))),
    db.select({
      brandId: reportingFacts.brandId,
      eventType: reportingFacts.eventType,
      occurredAtText: sql<string>`${reportingFacts.occurredAt}::text`.as("occurred_at_text"),
    })
      .from(reportingFacts)
      .where(and(
        inArray(reportingFacts.brandId, brandIds),
        inArray(reportingFacts.eventType, ["coverage_started", "coverage_gap"]),
        eq(reportingFacts.category, coverageCategory(definition)),
        eq(reportingFacts.provenance, "live"),
      )),
    portDirection
      ? db.select({
          updatedAtText: sql<string>`${portRequests.updatedAt}::text`.as("updated_at_text"),
        }).from(portRequests).where(and(
          eq(portRequests.status, "completed"),
          eq(portRequests.direction, portDirection),
          or(isNull(portRequests.targetSubscriptionId), isNull(portRequests.targetBrandId)),
          notLike(portRequests.requestorName, "[DEMO]%"),
          gte(portRequests.updatedAt, window.previousStart),
          lt(portRequests.updatedAt, window.end),
        ))
      : Promise.resolve([]),
  ]);
  const toSafeFacts = (rows: typeof currentRaw): SafeFact[] => rows.flatMap((row) => {
    const occurredAt = new Date(row.occurredAtText);
    return Number.isFinite(occurredAt.getTime()) ? [{ ...row, occurredAt }] : [];
  });
  const current = toSafeFacts(currentRaw);
  const previous = toSafeFacts(previousRaw);
  const coverageEvents = coverageRaw.flatMap((row) => {
    const date = new Date(row.occurredAtText);
    return Number.isFinite(date.getTime()) ? [{ brandId: row.brandId, eventType: row.eventType, occurredAt: date }] : [];
  });
  // Aggregate coverage starts only once every authorized brand in the query
  // has a marker. Use the latest per-brand start so "all brands" never borrows
  // an older tenant's coverage.
  const liveCoverageStartedAt = effectiveLiveCoverageStart(brandIds, coverageEvents);
  const hasGapAfter = (start: Date) =>
    coverageEvents.some((row) => row.eventType === "coverage_gap" && row.occurredAt > start);
  const currentDemoOnly = hasCompleteDemoOnlyCoverage(currentRaw, brandIds) && !hasGapAfter(window.start);
  const previousDemoOnly = hasCompleteDemoOnlyCoverage(previousRaw, brandIds) && !hasGapAfter(window.previousStart);
  let currentCoverage = coverageState(current, window.start, window.end, liveCoverageStartedAt, currentDemoOnly);
  let previousCoverage = coverageState(previous, window.previousStart, window.previousEnd, liveCoverageStartedAt, previousDemoOnly);
  if (portDirection) {
    const unresolvedTimes = unresolvedPorts.map((row) => new Date(row.updatedAtText)).filter((date) => Number.isFinite(date.getTime()));
    if (unresolvedTimes.some((date) => date >= window.start && date < window.end)) currentCoverage = "unavailable";
    if (unresolvedTimes.some((date) => date >= window.previousStart && date < window.previousEnd)) previousCoverage = "unavailable";
  }
  // A partial ledger is useful for provenance and category discovery, but it
  // is not a trustworthy period total. Only complete coverage may produce a
  // numeric zero or total.
  const currentHasValue = currentCoverage === "complete";
  const previousHasValue = previousCoverage === "complete";
  const currentCsat = current.filter((row) => row.feedbackType === "csat");
  const previousCsat = previous.filter((row) => row.feedbackType === "csat");
  const trendMap = new Map<string, SafeFact[]>();
  for (const row of current) {
    const bucket = calendarBucket(row.occurredAt, input.period, input.timezone);
    trendMap.set(bucket, [...(trendMap.get(bucket) ?? []), row]);
  }
  return {
    definition, window: serializeWindow(window), scope: { ...input.scope, brandCount: brandIds.length },
    coverage: currentCoverage === "complete" && previousCoverage === "complete"
      ? { status: "available", current: currentCoverage, previous: previousCoverage, liveCoverageStartedAt: liveCoverageStartedAt?.toISOString() ?? null, message: currentDemoOnly || previousDemoOnly ? "Each window is covered by live history or complete demo-only fixtures; demo fixtures do not certify missing live history." : "Both calendar windows are fully covered by recorded live facts." }
      : currentCoverage !== "unavailable" || previousCoverage !== "unavailable"
        ? { status: "partial", current: currentCoverage, previous: previousCoverage, liveCoverageStartedAt: liveCoverageStartedAt?.toISOString() ?? null, message: "At least one calendar window has incomplete history; uncovered totals remain unavailable rather than zero." }
        : { status: "unavailable", current: currentCoverage, previous: previousCoverage, liveCoverageStartedAt: null, message: "No trustworthy reporting coverage exists for either calendar window; totals are unavailable rather than zero." },
    summary: {
      count: compare(currentHasValue ? current.length : null, previousHasValue ? previous.length : null),
      currencyAmountUnit: "minor",
      amountsByCurrency: currentHasValue ? currencies(current) : {},
      previousAmountsByCurrency: previousHasValue ? currencies(previous) : {},
      currencyComparisons: compareCurrencies(current, previous, {
        current: currentHasValue,
        previous: previousHasValue,
      }),
      averageMetric: definition.key === "customer-experience" && currentHasValue ? average(currentCsat) : null,
      previousAverageMetric: definition.key === "customer-experience" && previousHasValue ? average(previousCsat) : null,
      nps: definition.key === "customer-experience" && currentHasValue ? nps(current) : null,
      previousNps: definition.key === "customer-experience" && previousHasValue ? nps(previous) : null,
    },
    breakdown: aggregateRows(current, previous, definition.categoryDimension, {
      current: currentHasValue,
      previous: previousHasValue,
    }),
    trend: currentHasValue
      ? [...trendMap].sort(([a], [b]) => a.localeCompare(b)).map(([bucket, rows]) => ({
          bucket, count: rows.length, amountsByCurrency: currencies(rows), averageMetric: average(rows),
        }))
      : [],
    provenance: [...new Set([...current, ...previous].map((row) => row.provenance))].sort(),
  };
}

function serializeWindow(window: ReturnType<typeof buildCalendarReportWindow>) {
  return {
    period: window.period, selection: window.selection, timezone: window.timezone,
    start: window.start.toISOString(), end: window.end.toISOString(),
    previousStart: window.previousStart.toISOString(), previousEnd: window.previousEnd.toISOString(),
    boundary: "half-open",
  };
}
