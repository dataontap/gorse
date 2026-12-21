import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, BarChart3, RefreshCw, ShieldCheck, Users } from "lucide-react";
import type { SupportKpiResponse, SupportKpiScopesResponse } from "@shared/support-kpis";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricInfo } from "@/components/metric-info";
import { Skeleton } from "@/components/ui/skeleton";

export type SupportKpiScope = {
  organizationId?: string;
  brandId?: string;
  projectId?: string;
  cohortId?: string;
  snapshotId?: string;
  environment?: "staging" | "production";
};

type Props = {
  timeRange: string;
  isLive: boolean;
  actorId: string;
  /**
   * The role is part of the client cache identity. An actor can change roles
   * during a session, and an owner/admin response must never be reused for a
   * newly unauthorized role with the same actor id.
   */
  actorRole?: string;
  now?: Date;
  initialView?: "trend" | "breakdown";
};

type SupportKpiError = Error & { status?: number };

const BREAKDOWN_DIMS = ["organization", "brand", "project", "cohort", "category", "status"] as const;

const api = async <T,>(url: string): Promise<T> => {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error(body.message || "Support reporting is currently unavailable") as SupportKpiError;
    error.status = response.status;
    throw error;
  }
  return response.json() as Promise<T>;
};

const format = (value: number | null | undefined, suffix = "") =>
  value == null ? "Unavailable" : `${new Intl.NumberFormat().format(value)}${suffix}`;
const pct = (value: number | null | undefined) =>
  value == null ? "Unavailable" : `${value.toFixed(1)}%`;
const ticketsPer100 = (value: number | null | undefined) =>
  value == null ? "Unavailable" : value.toFixed(1);
const label = (value: string) => value.replace(/_/g, " ").replace(/\b\w/g, char => char.toUpperCase());

/**
 * The API contract uses UTC windows. Keeping this calculation in one exported
 * helper also makes the exact window part of the query identity.
 */
export function supportKpiWindow(timeRange: string, now = new Date()) {
  const hours = Math.max(1, Number(timeRange) || 24);
  const end = new Date(now);
  const start = new Date(end.getTime() - hours * 3_600_000);
  return { start: start.toISOString(), end: end.toISOString(), granularity: hours <= 48 ? "hour" : "day" } as const;
}

export function supportKpiRequestParams(scope: SupportKpiScope, window: ReturnType<typeof supportKpiWindow>) {
  const search = new URLSearchParams({ start: window.start, end: window.end, granularity: window.granularity });
  Object.entries(scope).forEach(([key, value]) => {
    if (value) search.set(key, value);
  });
  return search.toString();
}

/**
 * The overload retains the old helper call shape for other client consumers
 * while making the role explicit for the scoped KPI component and new callers.
 */
export function supportKpiQueryKey(
  actorId: string,
  actorRole: string,
  timeRange: string,
  isLive: boolean,
  scope: SupportKpiScope,
  window: ReturnType<typeof supportKpiWindow>,
): readonly unknown[];
export function supportKpiQueryKey(
  actorId: string,
  timeRange: string,
  isLive: boolean,
  scope: SupportKpiScope,
  window: ReturnType<typeof supportKpiWindow>,
): readonly unknown[];
export function supportKpiQueryKey(
  actorId: string,
  timeRange: string,
  isLive: boolean,
  scope: SupportKpiScope,
  window: ReturnType<typeof supportKpiWindow>,
  actorRole: string,
): readonly unknown[];
export function supportKpiQueryKey(
  actorId: string,
  actorRoleOrTimeRange: string,
  timeRangeOrIsLive: string | boolean,
  isLiveOrScope: boolean | SupportKpiScope,
  scopeOrWindow: SupportKpiScope | ReturnType<typeof supportKpiWindow>,
  maybeWindow?: ReturnType<typeof supportKpiWindow> | string,
) {
  const newShape = typeof timeRangeOrIsLive === "string";
  const actorRole = newShape
    ? actorRoleOrTimeRange
    : (typeof maybeWindow === "string" ? maybeWindow : "unknown");
  const timeRange = newShape ? timeRangeOrIsLive : actorRoleOrTimeRange;
  const isLive = (newShape ? isLiveOrScope : timeRangeOrIsLive) as boolean;
  const scope = (newShape ? scopeOrWindow : isLiveOrScope) as SupportKpiScope;
  const window = (newShape ? maybeWindow : scopeOrWindow) as ReturnType<typeof supportKpiWindow>;
  return ["/api/crm/support-kpis", actorId, actorRole, timeRange, isLive, supportKpiRequestParams(scope, window)] as const;
}

function ScopeSelect({
  value,
  onChange,
  options,
  placeholder,
  disabled = false,
}: {
  value?: string;
  onChange: (value: string) => void;
  options: { id: string; label: string }[];
  placeholder: string;
  disabled?: boolean;
}) {
  return (
    <select
      aria-label={placeholder}
      value={value || ""}
      disabled={disabled}
      onChange={event => onChange(event.target.value)}
      className="h-9 min-w-0 w-full rounded-md border border-border bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-55"
    >
      <option value="">{placeholder}</option>
      {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    </select>
  );
}

function KpiCard({
  title,
  metricId,
  value,
  detail,
}: {
  title: string;
  metricId: string;
  value: string;
  detail: string;
}) {
  return (
    <Card className="min-w-0">
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="flex min-w-0 items-center gap-1 text-sm font-medium">
          {title}
          <MetricInfo metricId={metricId} />
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-2xl font-bold tracking-tight">{value}</p>
        <p className="mt-1 text-xs leading-snug text-muted-foreground">{detail}</p>
      </CardContent>
    </Card>
  );
}

function LoadingCards() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" data-testid="support-kpis-loading">
      {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-32" />)}
    </div>
  );
}

function formatUtcBucket(value: string, hourly: boolean) {
  const options: Intl.DateTimeFormatOptions = hourly
    ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }
    : { month: "short", day: "numeric", timeZone: "UTC" };
  return `${new Intl.DateTimeFormat("en-US", options).format(new Date(value))} UTC`;
}

function formatUtcDateTime(value: string) {
  return `${new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(new Date(value))} UTC`;
}

function scopeMatchesOptions(scope: SupportKpiScope, options: SupportKpiScopesResponse) {
  const organization = scope.organizationId
    ? options.organizations.some(item => item.id === scope.organizationId)
    : true;
  const brand = scope.brandId
    ? options.brands.some(item => item.id === scope.brandId && (!scope.organizationId || item.organizationId === scope.organizationId))
    : true;
  const project = scope.projectId
    ? options.projects.some(item =>
      item.id === scope.projectId &&
      (!scope.brandId || item.brandId === scope.brandId) &&
      (!scope.environment || item.environment === scope.environment),
    )
    : true;
  const cohort = scope.cohortId
    ? options.cohorts.some(item => item.id === scope.cohortId && (!scope.projectId || item.projectId === scope.projectId))
    : true;
  const snapshot = scope.snapshotId
    ? options.snapshots.some(item =>
      item.id === scope.snapshotId &&
      (!scope.projectId || item.projectId === scope.projectId) &&
      (!scope.cohortId || item.cohortId === scope.cohortId) &&
      (!scope.environment || item.environment === scope.environment),
    )
    : true;
  return organization && brand && project && cohort && snapshot;
}

export function ScopedSupportKpis({
  timeRange,
  isLive,
  actorId,
  actorRole = "unknown",
  now,
  initialView = "trend",
}: Props) {
  const [scope, setScope] = useState<SupportKpiScope>({});
  const [view, setView] = useState<"trend" | "breakdown">(initialView);
  const [liveNow, setLiveNow] = useState(() => now ?? new Date());
  const canViewSupportKpis = actorRole === "owner" || actorRole === "admin";

  // WNOC owns the live toggle but does not otherwise pass a clock. Advancing
  // the clock changes the window and therefore the query key, rather than
  // silently refetching the same historical window forever.
  useEffect(() => {
    if (now) {
      setLiveNow(current => current.getTime() === now.getTime() ? current : now);
      return;
    }
    if (!isLive) return;
    const timer = window.setInterval(() => setLiveNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, [isLive, now]);

  const windowNow = now ?? liveNow;
  const reportWindow = useMemo(() => supportKpiWindow(timeRange, windowNow), [timeRange, windowNow]);
  const scopesQuery = useQuery({
    queryKey: ["/api/crm/support-kpis/scopes", actorId, actorRole],
    queryFn: () => api<SupportKpiScopesResponse>("/api/crm/support-kpis/scopes"),
    enabled: canViewSupportKpis,
    retry: false,
  });
  const params = useMemo(() => supportKpiRequestParams(scope, reportWindow), [scope, reportWindow]);
  const scopeOptions = scopesQuery.data;
  const scopeReady = !!scopeOptions && scopeMatchesOptions(scope, scopeOptions);
  const reportQuery = useQuery({
    queryKey: supportKpiQueryKey(actorId, actorRole, timeRange, isLive, scope, reportWindow),
    queryFn: () => api<SupportKpiResponse>(`/api/crm/support-kpis?${params}`),
    enabled: canViewSupportKpis && scopesQuery.isSuccess && scopeReady,
    retry: false,
    refetchInterval: isLive ? 30_000 : false,
    refetchOnWindowFocus: isLive,
  });

  // If access changes, preserve the rejected selection and withhold cached
  // data. Only an explicit operator selection may broaden a restricted scope.

  const options = scopeOptions;
  const selectOrganization = (organizationId: string) => {
    setScope(organizationId ? { organizationId } : {});
  };
  const selectBrand = (brandId: string) => {
    const brand = options?.brands.find(item =>
      item.id === brandId &&
      (!scope.organizationId || item.organizationId === scope.organizationId),
    );
    setScope(current => brand && brandId
      ? { organizationId: brand.organizationId, brandId }
      : (current.organizationId ? { organizationId: current.organizationId } : {}));
  };
  const selectProject = (projectId: string) => {
    const project = options?.projects.find(item => item.id === projectId && (!scope.brandId || item.brandId === scope.brandId));
    const organizationId = project
      ? options?.brands.find(brand => brand.id === project.brandId)?.organizationId
      : undefined;
    setScope(current => project
      ? { organizationId, brandId: project.brandId, projectId: project.id, environment: project.environment }
      : {
        organizationId: current.organizationId,
        brandId: current.brandId,
      });
  };
  const selectCohort = (cohortId: string) => {
    const cohort = options?.cohorts.find(item => item.id === cohortId && item.projectId === scope.projectId);
    setScope(current => cohort ? { ...current, cohortId: cohort.id, snapshotId: undefined } : {
      ...current,
      cohortId: undefined,
      snapshotId: undefined,
    });
  };
  const selectSnapshot = (snapshotId: string) => {
    const snapshot = options?.snapshots.find(item =>
      item.id === snapshotId &&
      item.projectId === scope.projectId &&
      (!scope.cohortId || item.cohortId === scope.cohortId) &&
      (!scope.environment || item.environment === scope.environment),
    );
    setScope(current => snapshot ? { ...current, snapshotId: snapshot.id, environment: snapshot.environment } : {
      ...current,
      snapshotId: undefined,
    });
  };

  const report = scopeReady ? reportQuery.data : undefined;
  const scopesError = scopesQuery.error as SupportKpiError | null;
  const reportError = reportQuery.error as SupportKpiError | null;
  const error = scopesError || reportError;
  const denied = error?.status === 401 || error?.status === 403;
  const brands = options?.brands.filter(item => !scope.organizationId || item.organizationId === scope.organizationId) || [];
  const projects = options?.projects.filter(item => !scope.brandId || item.brandId === scope.brandId) || [];
  const cohorts = options?.cohorts.filter(item => item.projectId === scope.projectId) || [];
  const snapshots = options?.snapshots.filter(item =>
    item.projectId === scope.projectId &&
    (!scope.cohortId || item.cohortId === scope.cohortId) &&
    (!scope.environment || item.environment === scope.environment),
  ) || [];

  if (!canViewSupportKpis || scopesError?.status === 403 || scopesError?.status === 401) {
    return (
      <Card data-testid="support-kpis-denied">
        <CardContent className="flex gap-3 py-8 text-sm">
          <ShieldCheck className="h-5 w-5 shrink-0 text-muted-foreground" />
          <div>
            <strong>Support reporting is restricted</strong>
            <p className="mt-1 text-muted-foreground">This aggregate view is available to Owners and Admins only.</p>
          </div>
        </CardContent>
      </Card>
    );
  }
  if (scopesQuery.isLoading) return <LoadingCards />;
  if (denied) {
    return (
      <Card data-testid="support-kpis-denied">
        <CardContent className="flex gap-3 py-8 text-sm">
          <ShieldCheck className="h-5 w-5 shrink-0 text-muted-foreground" />
          <div>
            <strong>Support reporting is restricted</strong>
            <p className="mt-1 text-muted-foreground">This aggregate view is available to Owners and Admins only.</p>
          </div>
        </CardContent>
      </Card>
    );
  }
  if (error) {
    return (
      <Card data-testid="support-kpis-error">
        <CardContent className="flex items-center justify-between gap-4 py-8">
          <div className="flex gap-3 text-sm">
            <AlertCircle className="h-5 w-5 shrink-0 text-destructive" />
            <div>
              <strong>Could not load support reporting</strong>
              <p className="mt-1 text-muted-foreground">{error.message}</p>
            </div>
          </div>
          <button
            onClick={() => {
              void scopesQuery.refetch();
              void reportQuery.refetch();
            }}
            className="rounded-md border px-3 py-2 text-xs font-medium"
          >
            Retry
          </button>
        </CardContent>
      </Card>
    );
  }

  return (
    <section className="space-y-4" data-testid="scoped-support-kpis">
      <Card>
        <CardContent className="space-y-3 pt-5">
          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
            <div>
              <p className="text-sm font-semibold">Customer support incidence</p>
              <p className="text-xs text-muted-foreground">
                Aggregate-only reporting. No ticket subjects, identifiers, or subscriber drilldowns.
              </p>
            </div>
            {isLive && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <RefreshCw className="h-3.5 w-3.5" />Refreshing every 30 seconds
              </span>
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <ScopeSelect value={scope.organizationId} onChange={selectOrganization} options={options?.organizations || []} placeholder="All authorized organizations" />
            <ScopeSelect value={scope.brandId} onChange={selectBrand} options={brands} placeholder="All authorized Brands" />
            <ScopeSelect value={scope.projectId} onChange={selectProject} options={projects} placeholder="No migration project" disabled={!scope.brandId} />
            <ScopeSelect value={scope.cohortId} onChange={selectCohort} options={cohorts} placeholder="All frozen cohorts" disabled={!scope.projectId} />
            <ScopeSelect
              value={scope.snapshotId}
              onChange={selectSnapshot}
              options={snapshots.map(item => ({ id: item.id, label: `${item.label} · v${item.version} · ${item.environment}` }))}
              placeholder="All snapshots"
              disabled={!scope.projectId}
            />
          </div>
          <div className="flex flex-wrap gap-1 text-xs text-muted-foreground" aria-label="Selected scope breadcrumbs">
            {report?.scope.breadcrumbs.map(item => <span key={item} className="rounded-full bg-muted px-2 py-1">{item}</span>)}
          </div>
        </CardContent>
      </Card>

      {scopeOptions && !scopeReady && (
        <Card data-testid="support-kpis-scope-unavailable">
          <CardContent className="py-4 text-sm">
            This reporting scope is no longer available. Choose an authorized scope above.
            No broader customer data has been substituted.
          </CardContent>
        </Card>
      )}
      {reportQuery.isLoading || !report ? (
        reportQuery.isLoading ? <LoadingCards /> : (
          <Card data-testid="support-kpis-empty">
            <CardContent className="py-8 text-center text-sm text-muted-foreground">
              No support reporting data is available for this scope and window.
            </CardContent>
          </Card>
        )
      ) : (
        <>
          {report.coverage.status !== "complete" && (
            <Card className="border-amber-500/40 bg-amber-50/50" data-testid="support-kpis-coverage">
              <CardContent className="py-3 text-sm">
                <strong>{report.coverage.status === "unavailable" ? "Population unavailable" : "Partial population coverage"}</strong>
                <p className="mt-1 text-muted-foreground">
                  {report.coverage.reason || "Percentages are withheld where a reliable denominator is not available."}
                </p>
              </CardContent>
            </Card>
          )}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <KpiCard
              title="Eligible customers"
              metricId="support-eligible-customers"
              value={format(report.cards.eligibleCustomers)}
              detail="Deduplicated reporting population"
            />
            <KpiCard
              title="Customers with tickets"
              metricId="support-customers-affected"
              value={format(report.cards.customersWithTickets)}
              detail={`${pct(report.cards.affectedCustomerPct)} affected customer incidence`}
            />
            <KpiCard
              title="Tickets per 100 customers"
              metricId="support-tickets-per-100"
              value={ticketsPer100(report.cards.ticketsPer100Customers)}
              detail={`${format(report.cards.tickets)} ticket events; absolute frequency may exceed 100`}
            />
            <KpiCard
              title="Repeat-contact customers"
              metricId="support-repeat-customers"
              value={format(report.cards.repeatContactCustomers)}
              detail="Customers with more than one ticket"
            />
            <KpiCard
              title="Active tickets"
              metricId="support-active-tickets"
              value={format(report.cards.activeTickets)}
              detail="Current-state open, in progress, or waiting tickets created in the selected window"
            />
            <KpiCard
              title="Resolution / SLA"
              metricId="support-resolution-sla"
              value={`${format(report.cards.avgResolutionHours, " h")} / ${pct(report.cards.slaMetRatePct)}`}
              detail={`${pct(report.cards.resolutionRatePct)} resolved · ${format(report.cards.resolutionEligibleTickets)} resolution-eligible · ${format(report.cards.resolutionDurationEligibleTickets ?? report.cards.resolutionEligibleTickets)} resolution-duration eligible · ${format(report.cards.slaEligibleTickets)} SLA-eligible`}
            />
          </div>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-sm">Window comparison</CardTitle>
              <span className="text-xs text-muted-foreground">Previous equal-duration window</span>
            </CardHeader>
            <CardContent className="grid gap-3 text-sm sm:grid-cols-3">
              <div>
                <p className="text-muted-foreground">Affected customers</p>
                <p className="font-semibold">
                  {report.comparison.affectedCustomerPercentagePointChange == null
                    ? "Unavailable"
                    : `${report.comparison.affectedCustomerPercentagePointChange > 0 ? "+" : ""}${report.comparison.affectedCustomerPercentagePointChange.toFixed(1)} pp`}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Tickets per 100 customers</p>
                <p className="font-semibold">
                  {report.comparison.ticketsPer100CustomersChange == null
                    ? "Unavailable"
                    : `${report.comparison.ticketsPer100CustomersChange > 0 ? "+" : ""}${report.comparison.ticketsPer100CustomersChange.toFixed(1)} tickets per 100`}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Ticket volume</p>
                <p className="font-semibold">
                  {report.comparison.ticketsChangePct == null
                    ? "Unavailable"
                    : `${report.comparison.ticketsChangePct > 0 ? "+" : ""}${report.comparison.ticketsChangePct.toFixed(1)}%`}
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-sm">
                <BarChart3 className="h-4 w-4" />
                {view === "trend" ? "Incidence trend" : "Aggregate concentrations"}
              </CardTitle>
              <div className="flex rounded-md border p-0.5 text-xs">
                <button onClick={() => setView("trend")} className={`rounded px-2 py-1 ${view === "trend" ? "bg-muted font-medium" : ""}`}>Trend</button>
                <button onClick={() => setView("breakdown")} className={`rounded px-2 py-1 ${view === "breakdown" ? "bg-muted font-medium" : ""}`}>Breakdown</button>
              </div>
            </CardHeader>
            <CardContent>
              {view === "trend" ? (
                report.trend.length ? (
                  <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                    {report.trend.map(point => {
                      // Bars are customer incidence, never ticket frequency.
                      const incidenceWidth = point.affectedCustomerPct == null
                        ? 0
                        : Math.max(0, Math.min(100, point.affectedCustomerPct));
                      return (
                        <div key={point.start} className="grid grid-cols-[108px_1fr_auto] items-center gap-2 text-xs">
                          <span className="text-muted-foreground">
                            {formatUtcBucket(point.start, report.window.granularity === "hour")}
                          </span>
                          <div className="h-2 overflow-hidden rounded-full bg-muted">
                            <div
                              className={`h-full bg-primary ${point.affectedCustomerPct == null ? "opacity-0" : ""}`}
                              style={{ width: `${incidenceWidth}%` }}
                              aria-label={`${pct(point.affectedCustomerPct)} affected customer incidence`}
                            />
                          </div>
                          <span>{pct(point.affectedCustomerPct)} · {format(point.tickets)} tickets</span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="py-4 text-center text-sm text-muted-foreground">No trend buckets in this window.</p>
                )
              ) : (
                <div className="grid gap-5 md:grid-cols-2">
                  {BREAKDOWN_DIMS.map(kind => {
                    const items = report.breakdowns[kind] || [];
                    return (
                      <div key={kind}>
                        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{`By ${label(kind)}`}</p>
                        {items.length ? items.map(item => (
                          <div className="flex justify-between border-b py-2 text-sm" key={item.key}>
                            <span>{label(item.key)}</span>
                            <span className="text-muted-foreground">{`${item.tickets} tickets · ${item.customers} customers`}</span>
                          </div>
                        )) : <p className="text-sm text-muted-foreground">No classified tickets.</p>}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex gap-3 py-4 text-xs text-muted-foreground">
              <Users className="h-4 w-4 shrink-0" />
              <p>
                <strong className="text-foreground">Coverage &amp; provenance.</strong>{" "}
                {report.population.definition} {report.population.provenance}{" "}
                Window {formatUtcDateTime(report.window.start)} to {formatUtcDateTime(report.window.end)}.{" "}
                Historical comparison uses a fixed current population.{" "}
                Snapshot {report.scope.snapshot ? `v${report.scope.snapshot.version}` : "not selected"};{" "}
                {report.scope.snapshotVersions.length
                  ? `available versions ${report.scope.snapshotVersions.map(snapshot => `v${snapshot.version}`).join(", ")}`
                  : "no snapshot versions available"};{" "}
                {report.coverage.eligibleSnapshotMembers ?? "not applicable"} eligible,{" "}
                {report.coverage.canonicalLinkedMembers ?? "not applicable"} canonically linked,{" "}
                {report.coverage.unlinkedMembers ?? "not applicable"} unlinked, and{" "}
                {report.coverage.syntheticMembersExcluded} synthetic excluded.
              </p>
            </CardContent>
          </Card>
        </>
      )}
    </section>
  );
}