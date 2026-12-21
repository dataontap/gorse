import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  Clock3,
  ExternalLink,
  FileSearch,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Unplug,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const API = "/api/admin/boss/diagnostics";
const NONE = "__none__";

type ScopeMode = "global" | "project" | "cohort";
export type ScopeState = {
  mode: ScopeMode;
  /** A malformed or incomplete URL is retained, never broadened to Global. */
  invalidScopeReason?: string;
  /** Original invalid URL query, retained until the operator deliberately changes scope. */
  rawSearch?: string;
  environment?: string;
  brandId?: string;
  projectId?: string;
  cohortId?: string;
  snapshotId?: string;
  category?: string;
  stage?: string;
  component?: string;
  correlation?: string;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
};

type Evidence = {
  status?: string;
  state?: "measured" | "simulated" | "unavailable" | "unknown" | "stale" | string;
  source?: string;
  provenance?: string | { source?: string; observedAt?: string | null; freshnessSeconds?: number | null; coverage?: { numerator?: number | null; denominator?: number | null } | null; reason?: string | null };
  observedAt?: string | null;
  freshnessSeconds?: number | null;
  denominator?: number | null;
  coverage?: number | null;
  reason?: string | null;
  summary?: string | null;
};

type ScopeOption = { id: string; name?: string; environment?: string; brandId?: string | null };
type Cohort = Evidence & {
  id: string;
  name: string;
  snapshots?: Array<Snapshot>;
  snapshotCount?: number | null;
  issueCount?: number | null;
  memberCount?: number | null;
};
type Snapshot = Evidence & {
  id: string;
  version?: number | string;
  cohortId?: string;
  memberCount?: number | null;
  issueCount?: number | null;
};
type Issue = Evidence & {
  id: string;
  category?: string;
  stage?: string;
  component?: string;
  correlationReference?: string | null;
  safeCorrelationReference?: string | null;
  title?: string;
  detail?: string | null;
  count?: number | null;
  severity?: string;
};
type ObservabilityMetric = Evidence & {
  metricId?: string;
  value?: string | number | null;
  unit?: string | null;
};
type Binding = { supported?: boolean; href?: string; url?: string; reason?: string | null; explanation?: string | null; label?: string };
type ScopedDiagnostics = {
  generatedAt?: string;
  scope?: {
    mode?: ScopeMode;
    environment?: string;
    brandId?: string;
    brandName?: string;
    role?: string;
    isOwner?: boolean;
    environments?: string[];
    brands?: ScopeOption[];
    projects?: ScopeOption[];
    globalContexts?: Array<{ brandId: string; brandName: string; environment: string }>;
    projectSelection?: "available_to_owner" | "unavailable_to_effective_role";
    selectedProject?: ScopeOption;
  };
  shared?: Evidence & { integration?: Evidence; observabilityBinding?: Binding };
  sharedIntegration?: Array<Evidence & { scope?: { brandId?: string; environment?: string }; observabilityBinding?: Binding }>;
  migration?: Evidence & {
    memberTelemetry?: string;
    observability?: Evidence & { evidence?: ObservabilityMetric[] };
    project?: ScopeOption;
    cohorts?: Cohort[];
    cohortSummaries?: Cohort[];
    snapshots?: Snapshot[];
    issues?: Issue[];
    issuePage?: { page?: number; pageSize?: number; total?: number; hasNext?: boolean; hasPrevious?: boolean };
    pagination?: { page?: number; pageSize?: number; total?: number; hasNext?: boolean; hasPrevious?: boolean };
    categories?: string[];
    stages?: string[];
    components?: string[];
    observabilityBinding?: Binding;
  };
  evidence?: ScopedDiagnostics["migration"];
  options?: {
    globalContexts?: Array<{ brandId: string; brandName: string; environment: string }>;
    projects?: ScopeOption[];
    projectSelection?: "available_to_owner" | "unavailable_to_effective_role";
  };
  project?: ScopeOption;
  cohorts?: Array<{ cohortId: string; cohortName: string; snapshotId?: string | null; snapshotVersion?: number | null; blockedCount?: number | null; unknownCount?: number | null; status?: string; provenance?: Evidence["provenance"] }>;
  cohort?: { cohortId: string; cohortName: string; snapshotId: string; snapshotVersion?: number | null; blockedCount?: number | null; unknownCount?: number | null; status?: string; provenance?: Evidence["provenance"] };
  issues?: Issue[];
  nextIssueCursor?: number | null;
};

class DiagnosticsRequestError extends Error {
  constructor(public status: number) {
    super("Diagnostics request failed");
  }
}

export function readBossDiagnosticsScope(): ScopeState {
  if (typeof window === "undefined") return { mode: "global", page: 1, pageSize: 25 };
  const params = new URLSearchParams(window.location.search);
  const positive = (value: string | null, fallback: number) => Math.max(1, Number.parseInt(value || "", 10) || fallback);
  const environment = params.get("environment") || undefined;
  const brandId = params.get("brandId") || undefined;
  const projectId = params.get("projectId") || undefined;
  const cohortId = params.get("cohortId") || undefined;
  const snapshotId = params.get("snapshotId") || undefined;
  const requestedMode = params.get("mode");
  const validModes = new Set(["global", "project", "cohort"]);
  const allowedParameters = new Set(["mode", "environment", "brandId", "projectId", "cohortId", "snapshotId", "category", "stage", "component", "correlation", "issueCursor", "issueLimit", "from", "to"]);
  const invalidParameter = [...params.keys()].find((key, index, keys) => !allowedParameters.has(key) || keys.indexOf(key) !== index);
  const mode: ScopeMode = requestedMode === "project" || requestedMode === "cohort" ? requestedMode : "global";
  const from = params.get("from") || undefined;
  const to = params.get("to") || undefined;
  const fromDate = from ? new Date(from) : null;
  const toDate = to ? new Date(to) : null;
  const invalidWindow = Boolean(from) !== Boolean(to)
    || !!fromDate && Number.isNaN(fromDate.valueOf())
    || !!toDate && Number.isNaN(toDate.valueOf())
    || !!fromDate && !!toDate && (toDate <= fromDate || toDate.getTime() - fromDate.getTime() > 90 * 86_400_000);
  const invalidScopeReason = requestedMode && !validModes.has(requestedMode)
    ? `Unsupported diagnostics mode "${requestedMode}".`
    : invalidParameter
      ? `Unsupported or repeated diagnostics parameter "${invalidParameter}".`
    : invalidWindow
      ? "Observation window requires valid from and to values, with a positive range no longer than 90 days."
    : mode === "project" && !projectId
    ? "Select an authorized migration project before diagnostic evidence can be requested."
    : mode === "cohort" && (!projectId || !cohortId || !snapshotId)
      ? "A migration project, cohort, and immutable snapshot are required for cohort diagnostic evidence."
      : mode === "global" && Boolean(environment) !== Boolean(brandId)
        ? "Global diagnostic evidence requires an environment and brand together."
        : undefined;
  // A partial global context is invalid at the contract boundary. Do not send
  // it, and do not replace it with a broader authorized landing request.
  const context = environment && brandId ? { environment, brandId } : {};
  return {
    mode,
    ...context,
    ...(invalidScopeReason ? { invalidScopeReason } : {}),
    ...(invalidScopeReason ? { rawSearch: window.location.search.slice(1) } : {}),
    ...(mode !== "global" && projectId ? { projectId } : {}),
    ...(mode === "cohort" && cohortId ? { cohortId } : {}),
    ...(mode === "cohort" && snapshotId ? { snapshotId } : {}),
    ...(params.get("category") ? { category: params.get("category")! } : {}),
    ...(params.get("stage") ? { stage: params.get("stage")! } : {}),
    ...(params.get("component") ? { component: params.get("component")! } : {}),
    ...(params.get("correlation") ? { correlation: params.get("correlation")! } : {}),
    ...(from && to && !invalidWindow ? { from, to } : {}),
    page: Math.floor(Math.max(0, Number.parseInt(params.get("issueCursor") || "0", 10) || 0) / Math.min(100, positive(params.get("issueLimit"), 25))) + 1,
    pageSize: Math.min(100, positive(params.get("issueLimit"), 25)),
  };
}

function normalizeScope(scope: ScopeState): ScopeState {
  const pageSize = Math.min(100, Math.max(1, Math.floor(scope.pageSize) || 25));
  const page = Math.max(1, Math.floor(scope.page) || 1);
  const { invalidScopeReason: _discardedReason, rawSearch: _rawSearch, ...unvalidated } = { ...scope, page, pageSize };
  const normalized = unvalidated as ScopeState;
  if (normalized.mode === "global") {
    return {
      ...normalized,
      projectId: undefined, cohortId: undefined, snapshotId: undefined,
      category: undefined, stage: undefined, component: undefined, correlation: undefined,
      ...(Boolean(normalized.environment) !== Boolean(normalized.brandId)
        ? { invalidScopeReason: "Global diagnostic evidence requires an environment and brand together." }
        : {}),
    };
  }
  if (normalized.mode === "project") {
    return {
      ...normalized,
      cohortId: undefined, snapshotId: undefined,
      category: undefined, stage: undefined, component: undefined, correlation: undefined,
      ...(!normalized.projectId ? { invalidScopeReason: "Select an authorized migration project before diagnostic evidence can be requested." } : {}),
    };
  }
  return {
    ...normalized,
    ...(!normalized.projectId || !normalized.cohortId || !normalized.snapshotId
      ? { invalidScopeReason: "A migration project, cohort, and immutable snapshot are required for cohort diagnostic evidence." }
      : {}),
  };
}

export function bossDiagnosticsScopeUrl(scope: ScopeState) {
  if (scope.invalidScopeReason && scope.rawSearch) return new URLSearchParams(scope.rawSearch);
  scope = normalizeScope(scope);
  const params = new URLSearchParams();
  params.set("mode", scope.mode);
  const values: Array<[string, string | undefined]> = [
    ["environment", scope.environment], ["brandId", scope.brandId], ["projectId", scope.projectId],
    ["cohortId", scope.cohortId], ["snapshotId", scope.snapshotId], ["category", scope.category],
    ["stage", scope.stage], ["component", scope.component], ["correlation", scope.correlation],
    ["from", scope.from], ["to", scope.to],
  ];
  values.forEach(([key, value]) => { if (value) params.set(key, value); });
  params.set("issueCursor", String((scope.page - 1) * scope.pageSize));
  params.set("issueLimit", String(scope.pageSize));
  return params;
}

export function bossDiagnosticsQueryKey(scope: ScopeState) {
  const rawSearch = scope.invalidScopeReason ? scope.rawSearch ?? scope.invalidScopeReason : null;
  scope = normalizeScope(scope);
  return [API, scope.mode, scope.environment ?? null, scope.brandId ?? null, scope.projectId ?? null, scope.cohortId ?? null, scope.snapshotId ?? null, scope.category ?? null, scope.stage ?? null, scope.component ?? null, scope.correlation ?? null, scope.from ?? null, scope.to ?? null, scope.page, scope.pageSize, rawSearch] as const;
}

export function bossDiagnosticsRequestParams(scope: ScopeState) {
  scope = normalizeScope(scope);
  const params = bossDiagnosticsScopeUrl(scope);
  // Project and cohort contracts derive brand/environment from the immutable
  // project relationship. Keep those values in the browser URL for a clear
  // breadcrumb and return link, but never submit redundant scope evidence.
  if (scope.mode !== "global") {
    params.delete("brandId");
    params.delete("environment");
  }
  return params;
}

function formatDate(value?: string | null) {
  if (!value) return "Not reported";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "Not reported" : date.toLocaleString();
}

function formatFreshness(value?: number | null) {
  if (value == null) return "Not reported";
  if (value < 60) return `${value}s`;
  if (value < 3600) return `${Math.round(value / 60)}m`;
  return `${Math.round(value / 3600)}h`;
}

function statusClass(value?: string | string[]) {
  const tokens = (Array.isArray(value) ? value : [value])
    .flatMap((item) => (item || "").toLowerCase().split(/[^a-z]+/))
    .filter(Boolean);
  // Test exact semantic tokens; substring matching would classify "unhealthy"
  // as healthy and "unavailable" as available.
  if (tokens.some((token) => ["unhealthy", "unavailable", "failed", "failure", "error"].includes(token))) return "border-red-300 bg-red-50 text-red-800";
  if (tokens.some((token) => ["stale", "warning", "degraded", "partial"].includes(token))) return "border-amber-300 bg-amber-50 text-amber-800";
  if (tokens.includes("simulated")) return "border-blue-300 bg-blue-50 text-blue-800";
  if (tokens.some((token) => ["healthy", "measured", "available", "live", "aligned"].includes(token))) return "border-emerald-300 bg-emerald-50 text-emerald-800";
  return "border-border bg-muted text-muted-foreground";
}

function EvidenceBadge({ evidence }: { evidence?: Evidence }) {
  const values = [evidence?.status, evidence?.state, (evidence as Issue | undefined)?.severity]
    .filter((value): value is string => Boolean(value))
    .filter((value, index, all) => all.indexOf(value) === index);
  const label = values.length ? values.join(" · ") : "unknown";
  return <Badge variant="outline" className={statusClass(values)}>{label}</Badge>;
}

function Provenance({ evidence }: { evidence?: Evidence }) {
  if (!evidence) return null;
  const provenance = typeof evidence.provenance === "object" && evidence.provenance ? evidence.provenance : undefined;
  const coverage = provenance?.coverage;
  return <div className="grid gap-1 text-xs text-muted-foreground sm:grid-cols-2 lg:grid-cols-4">
    <span>Source: {evidence.source || (typeof evidence.provenance === "string" ? evidence.provenance : provenance?.source) || "Not reported"}</span>
    <span>Observed: {formatDate(evidence.observedAt || provenance?.observedAt)}</span>
    <span>Freshness: {formatFreshness(evidence.freshnessSeconds ?? provenance?.freshnessSeconds)}</span>
    <span>Coverage: {coverage ? `${coverage.numerator ?? "unknown"} of ${coverage.denominator ?? "unknown"}` : evidence.coverage == null ? "Not reported" : `${Math.round(evidence.coverage * 100)}%`}{evidence.denominator != null ? ` · denominator ${evidence.denominator.toLocaleString()}` : ""}</span>
  </div>;
}

function EvidenceNotice({ evidence }: { evidence?: Evidence }) {
  const reason = evidence?.reason || (typeof evidence?.provenance === "object" ? evidence.provenance?.reason : undefined);
  if (!reason) return null;
  return <p className="mt-2 text-xs text-muted-foreground">Unknown or incomplete evidence: {reason}</p>;
}

function safeBinding(binding?: Binding) {
  const href = binding?.href || binding?.url;
  // A handoff is only rendered when the server has explicitly declared an exact
  // supported binding. There is deliberately no generic observability fallback.
  return binding?.supported === true && href && href.startsWith("/") ? href : null;
}

function ScopeSelect({ label, value, values, onValueChange, testId, disabled }: {
  label: string; value?: string; values: ScopeOption[]; onValueChange: (value?: string) => void; testId: string; disabled?: boolean;
}) {
  return <div className="min-w-0">
    <label className="mb-1 block text-xs font-medium text-muted-foreground">{label}</label>
    <Select value={value || NONE} onValueChange={(next) => onValueChange(next === NONE ? undefined : next)} disabled={disabled}>
      <SelectTrigger data-testid={testId}><SelectValue placeholder={`Authorized ${label.toLowerCase()}`} /></SelectTrigger>
      <SelectContent><SelectItem value={NONE}>Not selected</SelectItem>{values.map((item) => <SelectItem key={item.id} value={item.id}>{item.name || item.id}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}

export default function AdminBossDiagnostics() {
  const [scope, setScope] = useState<ScopeState>(() => readBossDiagnosticsScope());
  const params = useMemo(() => bossDiagnosticsRequestParams(scope), [scope]);
  const optionsQuery = useQuery<NonNullable<ScopedDiagnostics["options"]>>({
    queryKey: [API, "options"],
    queryFn: async ({ signal }) => {
      const response = await fetch(`${API}/options`, { credentials: "include", headers: { Accept: "application/json" }, signal });
      if (!response.ok) throw new DiagnosticsRequestError(response.status);
      return response.json();
    },
  });
  const query = useQuery<ScopedDiagnostics, DiagnosticsRequestError>({
    queryKey: bossDiagnosticsQueryKey(scope),
    queryFn: async ({ signal }) => {
      const response = await fetch(`${API}?${params.toString()}`, { credentials: "include", headers: { Accept: "application/json" }, signal });
      if (!response.ok) throw new DiagnosticsRequestError(response.status);
      return response.json();
    },
    refetchInterval: 60_000,
    enabled: !scope.invalidScopeReason && (scope.mode === "global" || !!scope.projectId),
  });

  const updateScope = (next: Partial<ScopeState>, resetPage = true) => {
    setScope((current) => {
      const resolved = normalizeScope({ ...current, ...next, invalidScopeReason: undefined, rawSearch: undefined, page: resetPage ? 1 : next.page ?? current.page });
      if (typeof window !== "undefined") {
        const url = `${window.location.pathname}?${bossDiagnosticsScopeUrl(resolved).toString()}${window.location.hash}`;
        window.history.pushState(window.history.state, "", url);
      }
      return resolved;
    });
  };

  useEffect(() => {
    const restore = () => setScope(readBossDiagnosticsScope());
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  // The authorized landing contexts are separate. Pick exactly one default
  // context and mirror it into the URL; never claim combined health.
  useEffect(() => {
    const context = optionsQuery.data?.globalContexts?.[0];
    if (!context || scope.invalidScopeReason || scope.environment || scope.brandId) return;
    const next = { ...scope, environment: context.environment, brandId: context.brandId };
    setScope(next);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${bossDiagnosticsScopeUrl(next).toString()}${window.location.hash}`);
  }, [optionsQuery.data?.globalContexts, scope.environment, scope.brandId]);

  const data = query.data;
  const serverScope = data?.scope;
  const migration = data?.migration || data?.evidence;
  type ServerCohort = NonNullable<ScopedDiagnostics["cohorts"]>[number] & { snapshots?: Snapshot[] };
  const membershipCount = (provenance: Evidence["provenance"]) => typeof provenance === "object" && provenance
    ? provenance.coverage?.denominator ?? undefined : undefined;
  const issueCount = (blocked: number | null | undefined, unknown: number | null | undefined) =>
    blocked == null || unknown == null ? undefined : blocked + unknown;
  const cohorts: Cohort[] = (data?.cohorts ?? migration?.cohorts ?? migration?.cohortSummaries ?? []).map((cohort: Cohort | ServerCohort): Cohort => {
    if ("cohortId" in cohort) return {
      id: cohort.cohortId, name: cohort.cohortName, status: cohort.status, provenance: cohort.provenance,
      memberCount: membershipCount(cohort.provenance),
      issueCount: issueCount(cohort.blockedCount, cohort.unknownCount),
      snapshots: cohort.snapshots?.map((snapshot) => ({ ...snapshot, cohortId: cohort.cohortId })) ?? (cohort.snapshotId ? [{ id: cohort.snapshotId, version: cohort.snapshotVersion ?? undefined, memberCount: membershipCount(cohort.provenance), provenance: cohort.provenance }] : []),
    };
    // Never let a missing membership denominator look like a verified zero
    // issue count. Some older summaries contain `issueCount: 0` alongside a
    // null membership count; that is incomplete evidence, not a clean cohort.
    const memberCount = cohort.memberCount ?? membershipCount(cohort.provenance);
    return {
      ...cohort,
      memberCount,
      issueCount: memberCount == null ? undefined : cohort.issueCount ?? undefined,
    };
  });
  const selectedCohort: Cohort | undefined = cohorts.find((cohort) => cohort.id === scope.cohortId) || (data?.cohort ? {
    id: data.cohort.cohortId, name: data.cohort.cohortName, status: data.cohort.status, provenance: data.cohort.provenance,
    memberCount: membershipCount(data.cohort.provenance),
    issueCount: issueCount(data.cohort.blockedCount, data.cohort.unknownCount),
    snapshots: [{ id: data.cohort.snapshotId, version: data.cohort.snapshotVersion ?? undefined, memberCount: membershipCount(data.cohort.provenance), provenance: data.cohort.provenance }],
  } : undefined);
  const snapshots: Snapshot[] = selectedCohort?.snapshots ?? migration?.snapshots?.filter((item) => !scope.cohortId || item.cohortId === scope.cohortId) ?? [];
  const page = migration?.issuePage || migration?.pagination;
  const diagnosticOptions = optionsQuery.data || data?.options || serverScope;
  const globalContexts = diagnosticOptions?.globalContexts ?? [];
  const contextBrands = [...new Map(globalContexts
    .filter((context) => !scope.environment || context.environment === scope.environment)
    .map((context) => [context.brandId, { id: context.brandId, name: context.brandName }])).values()];
  const isOwner = serverScope?.isOwner === true || serverScope?.role === "owner" || diagnosticOptions?.projectSelection === "available_to_owner";
  const sharedContexts: Array<Evidence & { scope?: { brandId?: string; environment?: string } }> = data?.sharedIntegration ?? (data?.shared ? [data.shared] : []);
  const binding = migration?.observabilityBinding || data?.shared?.observabilityBinding;
  const observabilityHref = safeBinding(binding);
  const visibleIssues = data?.issues?.filter((issue) =>
    (!scope.category || issue.category === scope.category) &&
    (!scope.stage || issue.stage === scope.stage) &&
    (!scope.component || issue.component === scope.component) &&
    (!scope.correlation || issue.safeCorrelationReference === scope.correlation)
  ) ?? [];

  return <div className="min-h-screen bg-background p-4 pb-24 sm:p-6" data-testid="page-boss-diagnostics">
    <div className="mx-auto max-w-7xl space-y-5">
      <Link href="/admin"><Button variant="ghost" size="sm" data-testid="button-back-admin"><ArrowLeft className="mr-1 h-4 w-4" />Back to Admin</Button></Link>
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
        <div><h1 className="flex items-center gap-2 text-2xl font-semibold sm:text-3xl"><Activity className="h-7 w-7 text-blue-600" />BOSS diagnostics</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">Read-only, authorized evidence. BOSS acknowledgements and migration records do not verify subscriber network service.</p></div>
        <Button variant="outline" onClick={() => query.refetch()} disabled={query.isFetching} data-testid="button-refresh-diagnostics"><RefreshCw className={`mr-2 h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} />Refresh</Button>
      </div>

      <Card data-testid="diagnostics-scope">
        <CardHeader className="pb-3"><CardTitle className="flex flex-wrap items-center gap-2 text-base"><ShieldCheck className="h-4 w-4 text-blue-700" />{scope.mode === "global" ? "Global authorized scope" : "Migration evidence scope"}</CardTitle>
          <CardDescription>Environment and brand are a single authorized context. Production and staging are never combined into one health statement.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Diagnostics view">
            <Button variant={scope.mode === "global" ? "default" : "outline"} size="sm" onClick={() => updateScope({ mode: "global" })} data-testid="button-diagnostics-global">Global</Button>
            {isOwner && <Button variant={scope.mode !== "global" ? "default" : "outline"} size="sm" onClick={() => updateScope({ mode: "project", projectId: diagnosticOptions?.projects?.[0]?.id })} disabled={!diagnosticOptions?.projects?.length} data-testid="button-diagnostics-migration">Migration project</Button>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <ScopeSelect label="Environment" value={scope.mode === "global" ? scope.environment || serverScope?.environment : serverScope?.environment || scope.environment} values={[...new Set(globalContexts.map((context) => context.environment))].map((id) => ({ id, name: id }))} onValueChange={(environment) => updateScope({ environment, brandId: undefined })} testId="select-diagnostics-environment" disabled={scope.mode !== "global"} />
            <ScopeSelect label="Brand" value={scope.mode === "global" ? scope.brandId || serverScope?.brandId : serverScope?.brandId || scope.brandId} values={contextBrands} onValueChange={(brandId) => updateScope({ brandId })} testId="select-diagnostics-brand" disabled={scope.mode !== "global"} />
            {scope.mode !== "global" && <ScopeSelect label="Migration project" value={scope.projectId} values={diagnosticOptions?.projects ?? []} onValueChange={(projectId) => updateScope(projectId ? { mode: "project", projectId, cohortId: undefined, snapshotId: undefined } : { mode: "project", projectId: undefined })} testId="select-diagnostics-project" disabled={!isOwner} />}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="text-diagnostics-breadcrumb">
            <span>Global</span><ChevronRight className="h-3 w-3" /><span>{serverScope?.environment || scope.environment || "Authorized environment"}</span><ChevronRight className="h-3 w-3" /><span>{serverScope?.brandName || serverScope?.brandId || scope.brandId || "Authorized brand"}</span>
            {scope.mode !== "global" && <><ChevronRight className="h-3 w-3" /><span>{data?.project?.name || migration?.project?.name || serverScope?.selectedProject?.name || "Migration project"}</span>{selectedCohort && <><ChevronRight className="h-3 w-3" /><span>{selectedCohort.name}</span></>}</>}
          </div>
        </CardContent>
      </Card>

       {scope.invalidScopeReason ? <Alert data-testid="alert-diagnostics-incomplete-scope"><AlertTriangle className="h-4 w-4" /><AlertTitle>Incomplete diagnostic scope</AlertTitle><AlertDescription>{scope.invalidScopeReason} No Global evidence has been substituted for this URL.</AlertDescription></Alert>
        : query.isLoading ? <Card><CardContent className="flex items-center justify-center gap-3 py-16 text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" />Loading authorized diagnostic evidence…</CardContent></Card>
        : query.error || !data ? <Alert variant="destructive" data-testid="alert-diagnostics-error"><AlertTriangle className="h-4 w-4" /><AlertTitle>Diagnostics unavailable</AlertTitle><AlertDescription>No prior scope result is retained. {query.error?.status === 403 ? "This scope is not authorized." : "Retry the exact scope or return to Global."}</AlertDescription></Alert>
        : <><Card data-testid="card-shared-integration">
          <CardHeader><div className="flex flex-wrap items-start justify-between gap-2"><div><CardTitle className="flex items-center gap-2"><Unplug className="h-5 w-5" />Shared BOSS/Kloudville integration context</CardTitle><CardDescription>Shared integration evidence is separate from migration membership and is not attributed to individual members.</CardDescription></div><Badge variant="outline">Separately labelled</Badge></div></CardHeader>
          <CardContent className="space-y-3">{sharedContexts.length ? sharedContexts.map((shared, index) => <div key={`${shared.scope?.brandId || "context"}-${shared.scope?.environment || index}`} className="rounded-md border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">{shared.scope?.environment || "Environment"} · {shared.scope?.brandId || "Authorized brand"}</p><EvidenceBadge evidence={shared} /></div><p className="mt-2 text-sm">{shared.summary || "No shared integration conclusion was reported."}</p><Provenance evidence={shared} /><EvidenceNotice evidence={shared} /></div>) : <p className="text-sm text-muted-foreground">No shared integration context was reported for this exact scope.</p>}
            {observabilityHref ? <Link href={observabilityHref}><Button variant="outline" size="sm" className="mt-3" data-testid="link-supported-observability">Open exact observability binding <ExternalLink className="ml-1.5 h-3.5 w-3.5" /></Button></Link>
              : <p className="mt-3 text-xs text-muted-foreground" data-testid="text-observability-binding-unavailable">Observability handoff unavailable: {binding?.explanation || binding?.reason || "no exact supported binding exists for this authorized scope."}</p>}
          </CardContent>
        </Card>

        {scope.mode === "global" ? <Card data-testid="card-global-evidence"><CardHeader><CardTitle>Global operational evidence</CardTitle><CardDescription>Only evidence within the environment and brand shown above is included.</CardDescription></CardHeader><CardContent><Provenance evidence={migration} /><EvidenceNotice evidence={migration} /><p className="mt-3 text-sm text-muted-foreground">Select a migration project only when Owner-authorized project evidence is needed. Catalog diagnostics, rehearsals, and rollout controls are intentionally not shown here.</p></CardContent></Card>
          : <section className="space-y-5" data-testid="section-migration-diagnostics">
            {!isOwner ? <Alert><AlertTriangle className="h-4 w-4" /><AlertTitle>Migration evidence is Owner-only</AlertTitle><AlertDescription>Your authorized Global view remains available. Restricted projects are not listed or inferred.</AlertDescription></Alert>
              : <><Card data-testid="card-migration-evidence"><CardHeader><div className="flex flex-wrap items-start justify-between gap-2"><div><CardTitle>Migration evidence state</CardTitle><CardDescription>Membership evidence and verified observability are shown independently from shared integration context.</CardDescription></div><EvidenceBadge evidence={migration} /></div></CardHeader><CardContent className="space-y-3"><p className="text-sm">State: {migration?.state || migration?.status || "unknown"}</p><EvidenceNotice evidence={migration} /><Provenance evidence={migration} /><div className="rounded-md border p-3" data-testid="migration-observability-evidence"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">Verified observability evidence</p><EvidenceBadge evidence={migration?.observability} /></div><p className="mt-2 text-xs text-muted-foreground">Member telemetry: {migration?.memberTelemetry || "unavailable_without_verified_member_correlation"}</p><Provenance evidence={migration?.observability} /><EvidenceNotice evidence={migration?.observability} />{migration?.observability?.evidence?.length ? <div className="mt-3 grid gap-2 sm:grid-cols-2" data-testid="migration-observability-metrics">{migration.observability.evidence.map((metric, index) => <div className="rounded border bg-muted/30 p-2 text-xs" key={`${metric.metricId || "metric"}-${index}`}><div className="flex items-center justify-between gap-2"><span className="font-medium">{metric.metricId || "Supported metric"}</span><EvidenceBadge evidence={metric} /></div><p className="mt-1">Value: {metric.value == null ? "unknown" : `${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`}</p><Provenance evidence={metric} /><EvidenceNotice evidence={metric} /></div>)}</div> : <p className="mt-3 text-xs text-muted-foreground">No verified observability metrics are available for this immutable snapshot and observation window.</p>}</div></CardContent></Card><Card><CardHeader><CardTitle>Immutable cohort snapshots</CardTitle><CardDescription>Snapshot membership is the attribution boundary. Incomplete or missing correlation remains unknown, never zero failures.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {cohorts.length ? cohorts.map((cohort) => <button type="button" key={cohort.id} onClick={() => { const snapshotId = cohort.snapshots?.[0]?.id; updateScope(snapshotId ? { mode: "cohort", cohortId: cohort.id, snapshotId } : { mode: "project" }); }} className={`rounded-md border p-3 text-left ${scope.cohortId === cohort.id ? "border-primary ring-1 ring-primary" : "hover:border-primary/60"}`} data-testid={`cohort-diagnostics-${cohort.id}`}><div className="flex items-start justify-between gap-2"><span className="font-medium">{cohort.name}</span><EvidenceBadge evidence={cohort} /></div><p className="mt-2 text-xs text-muted-foreground">Members: {cohort.memberCount ?? "unknown"} · Issues: {cohort.issueCount ?? "unknown"} · Snapshots: {cohort.snapshotCount ?? cohort.snapshots?.length ?? "unknown"}</p><EvidenceNotice evidence={cohort} /></button>) : <p className="text-sm text-muted-foreground">No authorized cohorts were returned for this project.</p>}
              </CardContent></Card>
              {scope.cohortId && <Card><CardHeader><CardTitle className="text-base">Snapshot for {selectedCohort?.name || "selected cohort"}</CardTitle><CardDescription>Select an immutable snapshot before investigating its issue page.</CardDescription></CardHeader><CardContent className="flex flex-wrap gap-2">{snapshots.length ? snapshots.map((snapshot) => <Button key={snapshot.id} variant={scope.snapshotId === snapshot.id ? "default" : "outline"} size="sm" onClick={() => updateScope({ snapshotId: snapshot.id })} data-testid={`snapshot-diagnostics-${snapshot.id}`}>v{snapshot.version ?? "?"} · {snapshot.memberCount ?? "unknown"} members</Button>) : <p className="text-sm text-muted-foreground">No immutable snapshots are available for this cohort.</p>}</CardContent></Card>}
              {scope.snapshotId && <Card data-testid="card-cohort-issues"><CardHeader><CardTitle className="flex items-center gap-2"><FileSearch className="h-5 w-5" />Sanitized cohort issues</CardTitle><CardDescription>Supported category, stage/component, and safe correlation reference only. Subscriber identifiers, payloads, credentials, and controlled documents are withheld.</CardDescription></CardHeader><CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <ScopeSelect label="Category" value={scope.category} values={(migration?.categories ?? ["membership_eligibility"]).map((id) => ({ id, name: id }))} onValueChange={(category) => updateScope({ category })} testId="select-issue-category" />
                  <ScopeSelect label="Stage" value={scope.stage} values={(migration?.stages ?? ["membership"]).map((id) => ({ id, name: id }))} onValueChange={(stage) => updateScope({ stage })} testId="select-issue-stage" />
                  <ScopeSelect label="Component" value={scope.component} values={(migration?.components ?? ["immutable_cohort"]).map((id) => ({ id, name: id }))} onValueChange={(component) => updateScope({ component })} testId="select-issue-component" />
                </div>
                {visibleIssues.length ? <div className="space-y-2">{visibleIssues.map((issue) => <div className="rounded-md border p-3" key={issue.id}><div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-medium">{issue.title || issue.category || "Supported issue"}</p><p className="text-xs text-muted-foreground">{[issue.category, issue.stage, issue.component].filter(Boolean).join(" · ") || "Classification unavailable"}</p></div><EvidenceBadge evidence={issue} /></div>{issue.detail && <p className="mt-2 text-sm text-muted-foreground">{issue.detail}</p>}<p className="mt-2 text-xs text-muted-foreground">Safe correlation: {issue.safeCorrelationReference || issue.correlationReference || "Unavailable"}{issue.count != null ? ` · count ${issue.count}` : ""}</p><Provenance evidence={issue} /><EvidenceNotice evidence={issue} /></div>)}</div> : <p className="text-sm text-muted-foreground">No supported issue details are available for this exact snapshot and filter set.</p>}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3"><p className="text-xs text-muted-foreground">Page {page?.page ?? scope.page}</p><div className="flex gap-2"><Button variant="outline" size="sm" disabled={scope.page <= 1} onClick={() => updateScope({ page: scope.page - 1 }, false)} data-testid="button-issues-previous">Previous</Button><Button variant="outline" size="sm" disabled={data?.nextIssueCursor == null && page?.hasNext !== true} onClick={() => updateScope({ page: scope.page + 1 }, false)} data-testid="button-issues-next">Next</Button></div></div>
              </CardContent></Card>}</>}
          </section>}
        <p className="text-xs text-muted-foreground">Generated {formatDate(data.generatedAt)}. This diagnostics surface is read-only and cannot approve, change a rollout, or submit a network operation.</p>
        </>}
    </div>
  </div>;
}