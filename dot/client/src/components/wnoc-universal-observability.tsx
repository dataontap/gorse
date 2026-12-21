import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  BarChart3,
  ClipboardList,
  Database,
  Download,
  FileText,
  Filter,
  LockKeyhole,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { sourceStatusClass } from "@/lib/observability-status";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { OBSERVABILITY_METRICS } from "@shared/observability";

const ALL = "__all__";
const GLOBAL_SEGMENT = "__authorized_global__";
const API = "/api/wnoc/observability";
const CANONICAL_METRIC_PRIORITY = [
  "availability", "session_success_rate", "attach_success_rate",
  "voice_call_success_rate", "voice.call_success_rate", "voice_drop_rate", "voice.drop_rate",
  "sms_delivery_success_rate", "sms.delivery_success_rate",
  "policy_error_rate", "p95_latency_ms", "latency.p95_ms",
  "usage_bytes", "usage.bytes", "traffic_bytes", "traffic.bytes",
  "capacity_utilization_pct", "capacity.utilization", "routing_consistency_rate", "incident_count",
];
// Shared with the API schema: unsupported IDs are never requested merely to
// make a missing service signal look measured. Newly registered voice/SMS/
// usage metrics join this request automatically when their canonical ID is in
// the priority set.
const DEFAULT_METRIC_IDS = [
  ...CANONICAL_METRIC_PRIORITY.filter((id) => OBSERVABILITY_METRICS.some((metric) => metric.id === id)),
  ...OBSERVABILITY_METRICS.map((metric) => metric.id).filter((id) =>
    !CANONICAL_METRIC_PRIORITY.includes(id) &&
    (!id.includes(".") || /voice|sms|usage/i.test(id)),
  ),
].slice(0, 20);

type Availability = "measured" | "derived" | "demo" | "unavailable";
type DimensionValueType = "string" | "number" | "boolean" | "date" | "enum";

interface DimensionDefinition {
  key: string;
  label: string;
  valueType: DimensionValueType;
  operators: string[];
  provenance?: string;
  description?: string;
}

interface ObservabilityCatalog {
  dimensions: DimensionDefinition[];
}

interface ScopeOption {
  id: string;
  name: string;
  organizationId?: string | null;
}

interface ScopeOptions {
  organizations: ScopeOption[];
  brands: ScopeOption[];
  environments?: string[];
}

type FilterValue = string | number | boolean | Date;

interface ScopeFilter {
  dimension: string;
  operator: string;
  values: FilterValue[];
}

interface AnalyticalScope {
  scope: { organizationId?: string; brandId?: string; environment?: string };
  canonicalScope?: { accountId: string; userId?: string; lineAssignmentId?: string };
  filters: ScopeFilter[];
}

interface EvidenceMetric {
  metricId: string;
  value: number | null;
  unit: string | null;
  denominator: number | null;
  measurementCount: number;
  measuredAt: string | null;
  provenance: string[];
  completeness: number;
  freshnessSeconds: number | null;
  availability: "available" | "partial" | "stale" | "unavailable" | "unknown";
  classification: Availability;
}

interface EvidenceSnapshot {
  evidenceId: string;
  createdAt: string;
  sourceWatermark: string | null;
  scope: { organizationId?: string; brandId?: string; environment?: string };
  window: { from: string; to: string };
  metrics: EvidenceMetric[];
}

interface SavedSegment {
  id: string;
  name: string;
  description?: string;
  filters: ScopeFilter[];
  organizationId?: string | null;
  brandId?: string | null;
  environment?: string | null;
  createdAt?: string;
  updatedAt?: string;
  ownerName?: string;
}

interface ComparisonResult {
  left: EvidenceSnapshot;
  right: EvidenceSnapshot;
  deltas: Array<{ metricId: string; delta: number | null; availability: string }>;
}

interface ReportDefinition {
  id: string;
  name: string;
  reportType: string;
  definition: { scope: EvidenceSnapshot["scope"]; filters: ScopeFilter[]; metricIds: string[]; window: { from: string; to: string } };
  createdAt?: string;
  updatedAt?: string;
  evidenceId?: string;
}

interface ObservabilitySource {
  id: string;
  name: string;
  provider: string;
  sourcePurpose: string;
  environmentScope?: string | null;
  organizationId?: string | null;
  brandId?: string | null;
  ownerUserId?: string | null;
  collectionMethod?: string;
  signalFamilies?: string[];
  connectionStatus: string;
  contractStatus?: string;
  freshnessSeconds?: number | null;
  freshnessSlaSeconds?: number | null;
  completeness?: number | null;
  lagSeconds?: number | null;
  lastSuccessfulCollectionAt?: string | null;
  sanitizedError?: string | null;
  restrictedSource?: boolean;
}

interface SourceConfigForm {
  sourcePurpose: string;
  environmentScope: string;
  collectionMethod: string;
  contractStatus: string;
  restrictedSource: boolean;
  freshnessSlaSeconds: string;
}

interface SourceCreateForm {
  name: string;
  provider: string;
  sourcePurpose: string;
  sourceType: string;
  collectionMethod: string;
  organizationId: string;
  environmentScope: string;
  brandId: string;
  restrictedSource: boolean;
}

interface ProtectedMembershipContext {
  snapshotId: string;
  sourceId: string;
  capturedAt: string;
  validUntil: string | null;
  memberCount: number;
  provenance: string;
  attribution: "verified" | "stale";
  executionOwnership: "external-only";
}

interface SecureConnectionForm {
  collectorBaseUrl: string;
  bearerCredential: string;
  approvedContractId: string;
  operationPath: string;
  metricId: string;
  sourceVersion: string;
  unit: string;
  windowSeconds: string;
  query: string;
  denominatorQuery: string;
  stepSeconds: string;
}

interface SecureConnectionSummary {
  sourceId: string;
  connectionRef: string;
  connectionStatus: string;
  contractStatus: string;
  preflightResult: "not_run" | "passed" | "failed";
  verifiedAt: string | null;
  verifiedByUserId: string | null;
  reachabilityMode: string;
  hasCredential: boolean;
  approvedOperations: string[];
}

function availabilityBadge(value: Availability) {
  const styles: Record<Availability, string> = {
    measured: "border-emerald-300 bg-emerald-50 text-emerald-700",
    derived: "border-sky-300 bg-sky-50 text-sky-700",
    demo: "border-amber-300 bg-amber-50 text-amber-700",
    unavailable: "border-slate-300 bg-slate-100 text-slate-600",
  };
  return <Badge variant="outline" className={styles[value] ?? styles.unavailable}>{value}</Badge>;
}

function scopeSummary(scope: AnalyticalScope, catalog?: ObservabilityCatalog) {
  const boundaries = [
    ...(scope.scope.organizationId ? ["Organization-scoped"] : []),
    ...(scope.scope.brandId ? ["Brand-scoped"] : []),
    ...(scope.scope.environment ? [`Environment: ${scope.scope.environment}`] : []),
  ];
  const filters = scope.filters.map((filter) => {
    const dimension = catalog?.dimensions.find((item) => item.key === filter.dimension);
    return `${dimension?.label ?? filter.dimension} ${filter.operator} ${filter.values.join(", ")}`;
  });
  return [...boundaries, ...filters].join(" · ") || "Global — your permitted scope";
}

function evidenceRequest(scope: AnalyticalScope, timeRange: string) {
  const hours = timeRange === "168" ? 168 : timeRange === "720" ? 720 : Number(timeRange);
  const to = new Date();
  const from = new Date(to.getTime() - hours * 60 * 60 * 1000);
  return {
    scope: scope.scope,
    ...(scope.canonicalScope ? { canonicalScope: scope.canonicalScope } : {}),
    filters: scope.filters,
    metricIds: DEFAULT_METRIC_IDS,
    window: { from: from.toISOString(), to: to.toISOString() },
  };
}

function ScopeBuilder({
  scope,
  onChange,
  catalog,
  scopeOptions,
  isOwner,
}: {
  scope: AnalyticalScope;
  onChange: (scope: AnalyticalScope) => void;
  catalog?: ObservabilityCatalog;
  scopeOptions?: ScopeOptions;
  isOwner: boolean;
}) {
  const definitions = catalog?.dimensions ?? [];
  const [dimensionKey, setDimensionKey] = useState("");
  const definition = definitions.find((item) => item.key === dimensionKey);
  const [operator, setOperator] = useState("");
  const [value, setValue] = useState("");

  const addFilter = () => {
    if (!definition || !operator || value === "") return;
    if (definition.valueType === "number" && !Number.isFinite(Number(value))) return;
    const parseValue = (raw: string): FilterValue => {
      if (operator === "is") return raw;
      if (definition.valueType === "number") return Number(raw);
      if (definition.valueType === "boolean") return raw === "true";
      if (definition.valueType === "date") return new Date(`${raw}T00:00:00.000Z`);
      return raw;
    };
    const values = operator === "in" && definition.valueType === "string"
      ? value.split(",").map((item) => item.trim()).filter(Boolean)
      : [value];
    onChange({
      ...scope,
      filters: [...scope.filters.filter((item) => item.dimension !== definition.key), {
        dimension: definition.key,
        operator,
        values: values.map(parseValue),
      }],
    });
    setDimensionKey("");
    setOperator("");
    setValue("");
  };

  return (
    <div className="rounded-lg border bg-muted/25 p-4 space-y-3" data-testid="observability-scope-builder">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Filter className="h-4 w-4 text-cyan-700" /> Authorized analytical scope
        </div>
        <Badge variant="outline" className="font-normal">Global is limited to your permitted scope</Badge>
      </div>
      <div className="flex flex-wrap gap-2">
        {scope.filters.length ? scope.filters.map((filter) => (
          <Badge key={`${filter.dimension}-${filter.operator}`} variant="secondary" className="gap-1.5 py-1">
            {scopeSummary({ ...scope, filters: [filter] }, catalog)}
            <button
              type="button"
              aria-label={`Remove ${filter.dimension} filter`}
              onClick={() => onChange({ ...scope, filters: scope.filters.filter((item) => item !== filter) })}
              className="rounded-sm hover:text-destructive"
            >
              ×
            </button>
          </Badge>
        )) : <span className="text-sm text-muted-foreground">Global — your permitted scope</span>}
      </div>
      <div className="grid gap-2 md:grid-cols-3">
        <Select
          value={scope.scope.organizationId ?? ALL}
          onValueChange={(organizationId) => onChange({
            ...scope,
            scope: organizationId === ALL ? {} : { organizationId },
          })}
        >
          <SelectTrigger data-testid="select-observability-organization"><SelectValue placeholder="Organization" /></SelectTrigger>
          <SelectContent><SelectItem value={ALL}>Global — permitted scope</SelectItem>{(scopeOptions?.organizations ?? []).map((organization) => <SelectItem key={organization.id} value={organization.id}>{organization.name}</SelectItem>)}</SelectContent>
        </Select>
        <Select
          value={scope.scope.brandId ?? ALL}
          disabled={!scope.scope.organizationId}
          onValueChange={(brandId) => onChange({ ...scope, scope: { ...scope.scope, brandId: brandId === ALL ? undefined : brandId } })}
        >
          <SelectTrigger data-testid="select-observability-brand"><SelectValue placeholder={scope.scope.organizationId ? "All brands" : "Select organization first"} /></SelectTrigger>
          <SelectContent><SelectItem value={ALL}>All brands in organization</SelectItem>{(scopeOptions?.brands ?? []).filter((brand) => brand.organizationId === scope.scope.organizationId).map((brand) => <SelectItem key={brand.id} value={brand.id}>{brand.name}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={scope.scope.environment ?? ALL} onValueChange={(environment) => onChange({ ...scope, scope: { ...scope.scope, environment: environment === ALL ? undefined : environment } })}>
          <SelectTrigger data-testid="select-observability-environment"><SelectValue placeholder="Environment" /></SelectTrigger>
          <SelectContent><SelectItem value={ALL}>All environments</SelectItem>{(scopeOptions?.environments ?? []).map((environment) => <SelectItem key={environment} value={environment}>{environment}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {isOwner && <div className="rounded-md border border-violet-200 bg-violet-50/40 p-3 dark:border-violet-900 dark:bg-violet-950/20">
        <div className="mb-2 flex items-center gap-2 text-sm font-medium"><LockKeyhole className="h-4 w-4 text-violet-700" /> Canonical protected identity scope</div>
        <p className="mb-2 text-xs text-muted-foreground">Compose verified account, user, and line-assignment scope for owner-authorized evidence. These are never source IDs and are not available to operational staff.</p>
        <div className="grid gap-2 md:grid-cols-3">
          <Input value={scope.canonicalScope?.accountId ?? ""} onChange={(event) => onChange({ ...scope, canonicalScope: event.target.value ? { accountId: event.target.value, ...(scope.canonicalScope?.userId ? { userId: scope.canonicalScope.userId } : {}), ...(scope.canonicalScope?.lineAssignmentId ? { lineAssignmentId: scope.canonicalScope.lineAssignmentId } : {}) } : undefined })} placeholder="Canonical account UUID" />
          <Input value={scope.canonicalScope?.userId ?? ""} disabled={!scope.canonicalScope?.accountId} onChange={(event) => scope.canonicalScope && onChange({ ...scope, canonicalScope: { ...scope.canonicalScope, ...(event.target.value ? { userId: event.target.value } : { userId: undefined }) } })} placeholder="Canonical user UUID (optional)" />
          <Input value={scope.canonicalScope?.lineAssignmentId ?? ""} disabled={!scope.canonicalScope?.accountId} onChange={(event) => scope.canonicalScope && onChange({ ...scope, canonicalScope: { ...scope.canonicalScope, ...(event.target.value ? { lineAssignmentId: event.target.value } : { lineAssignmentId: undefined }) } })} placeholder="Canonical line assignment UUID (optional)" />
        </div>
      </div>}
      <div className="grid gap-2 sm:grid-cols-[1.2fr_1fr_1.2fr_auto]">
        <Select value={dimensionKey} onValueChange={(next) => { setDimensionKey(next); setOperator(""); setValue(""); }}>
          <SelectTrigger data-testid="select-observability-dimension"><SelectValue placeholder="Dimension" /></SelectTrigger>
          <SelectContent>
            {definitions.map((item) => <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={operator} onValueChange={setOperator} disabled={!definition}>
          <SelectTrigger><SelectValue placeholder="Operator" /></SelectTrigger>
          <SelectContent>
            {(definition?.operators ?? []).map((item) => <SelectItem key={item} value={item}>{item.replace(/_/g, " ")}</SelectItem>)}
          </SelectContent>
        </Select>
        {definition?.valueType === "boolean" && operator !== "is" ? (
          <Select value={value} onValueChange={setValue} disabled={!definition}>
            <SelectTrigger><SelectValue placeholder="Boolean value" /></SelectTrigger>
            <SelectContent><SelectItem value="true">True</SelectItem><SelectItem value="false">False</SelectItem></SelectContent>
          </Select>
        ) : (
          <Input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            disabled={!definition}
            type={definition?.valueType === "number" ? "number" : definition?.valueType === "date" ? "date" : "text"}
            step={definition?.valueType === "number" ? "any" : undefined}
            placeholder={definition ? operator === "is" ? "unknown or stale" : operator === "in" ? "Comma-separated values" : "Value" : "Choose a dimension"}
          />
        )}
        <Button type="button" variant="outline" onClick={addFilter} disabled={!definition || !operator || value === ""}>
          <Plus className="mr-1 h-4 w-4" /> Add
        </Button>
      </div>
      {definition?.provenance && <p className="text-xs text-muted-foreground">Accepted provenance: {definition.provenance}</p>}
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><LockKeyhole className="h-3.5 w-3.5" /> Browser OS context remains separate from verified service-device telemetry and never upgrades subscriber-device evidence. Canonical user, account, and line identity require protected, verified server-side attribution.</p>
    </div>
  );
}

function MetricGrid({ snapshot, isLoading, error }: { snapshot?: EvidenceSnapshot; isLoading: boolean; error?: unknown }) {
  if (isLoading) return <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }).map((_, index) => <Skeleton key={index} className="h-36" />)}</div>;
  if (error) return <Card><CardContent className="flex items-center gap-2 py-8 text-sm text-destructive"><TriangleAlert className="h-4 w-4" /> Unable to load current measurements. The service returned no usable evidence.</CardContent></Card>;
  if (!snapshot?.metrics.length) return <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">No measurements are available for this authorized scope and window.</CardContent></Card>;
  const hasSignal = (pattern: RegExp) => snapshot.metrics.some((metric) => pattern.test(metric.metricId));
  const signalGaps = [
    ["Voice", /voice|call/i],
    ["SMS", /sms|messag/i],
    ["Usage", /usage|traffic/i],
  ].filter(([, pattern]) => !hasSignal(pattern as RegExp)) as Array<[string, RegExp]>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{snapshot.scope.environment ? `Environment: ${snapshot.scope.environment}` : "Global — authorized scope"}</span>
        <span>Evidence {snapshot.evidenceId} · created {new Date(snapshot.createdAt).toLocaleString()}</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {snapshot.metrics.map((metric) => (
          <Card key={metric.metricId} data-testid={`observability-metric-${metric.metricId}`}>
            <CardHeader className="space-y-1 pb-2">
              <div className="flex items-start justify-between gap-2"><CardTitle className="text-sm">{metric.metricId.replace(/[._-]/g, " ")}</CardTitle>{availabilityBadge(metric.classification)}</div>
              <CardDescription className="text-xs">Availability: {metric.availability}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="font-mono text-2xl font-semibold">{metric.value ?? "—"}{metric.unit && <span className="ml-1 text-sm font-normal text-muted-foreground">{metric.unit}</span>}</div>
              <div className="grid gap-1 text-xs text-muted-foreground">
                <span>Measurements: {metric.measurementCount}</span>
                <span>Completeness: {(metric.completeness * 100).toFixed(0)}%</span>
                <span>Freshness: {metric.freshnessSeconds == null ? "Unavailable" : `${metric.freshnessSeconds}s`}</span>
                {metric.denominator != null && <span>Denominator: {metric.denominator}</span>}
                {metric.measuredAt && <span>Observed: {new Date(metric.measuredAt).toLocaleString()}</span>}
                {metric.provenance.length > 0 && <span className="line-clamp-2">Source: {metric.provenance.join("; ")}</span>}
              </div>
            </CardContent>
          </Card>
        ))}
        {signalGaps.map(([signal]) => (
          <Card key={`${signal}-gap`} className="border-dashed" data-testid={`observability-gap-${signal.toLowerCase()}`}>
            <CardHeader className="space-y-1 pb-2"><div className="flex items-start justify-between gap-2"><CardTitle className="text-sm">{signal} service signal</CardTitle>{availabilityBadge("unavailable")}</div><CardDescription className="text-xs">No canonical {signal.toLowerCase()} metric is registered for this evidence request.</CardDescription></CardHeader>
            <CardContent className="text-xs text-muted-foreground">This is an explicit coverage gap, not a zero-value measurement or a service-health determination.</CardContent>
          </Card>
        ))}
      </div>
      <Card className="border-amber-300 bg-amber-50/50"><CardContent className="flex items-start gap-2 py-4 text-sm text-amber-900"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" /><div><span className="font-medium">Coverage gaps are explicit</span><p className="mt-1">Metrics with no authoritative measurement are marked unavailable. They are not interpreted as zero, healthy, or confirmed service.</p></div></CardContent></Card>
    </div>
  );
}

export default function WnocUniversalObservability({ timeRange, isLive, isAdmin, isOwner }: { timeRange: string; isLive: boolean; isAdmin: boolean; isOwner: boolean }) {
  const { toast } = useToast();
  const [scope, setScope] = useState<AnalyticalScope>({ scope: {}, filters: [] });
  const [segmentName, setSegmentName] = useState("");
  const [segmentDescription, setSegmentDescription] = useState("");
  const [baselineId, setBaselineId] = useState(GLOBAL_SEGMENT);
  const [comparisonId, setComparisonId] = useState("");
  const [reportName, setReportName] = useState("");
  const [reportType, setReportType] = useState("network_health_baseline");
  const [editingSource, setEditingSource] = useState<ObservabilitySource | null>(null);
  const [sourceForm, setSourceForm] = useState<SourceConfigForm | null>(null);
  const [sourceCreateForm, setSourceCreateForm] = useState<SourceCreateForm>({
    name: "", provider: "", sourcePurpose: "", sourceType: "api_poll",
    collectionMethod: "poll", organizationId: "", environmentScope: "", brandId: "", restrictedSource: false,
  });
  const [connectionSource, setConnectionSource] = useState<ObservabilitySource | null>(null);
  const [connectionForm, setConnectionForm] = useState<SecureConnectionForm>({
    collectorBaseUrl: "", bearerCredential: "", approvedContractId: "", operationPath: "/api/v1/query_range",
    metricId: "availability", sourceVersion: "v1", unit: "percent", windowSeconds: "3600", query: "", denominatorQuery: "", stepSeconds: "60",
  });
  const [jobSource, setJobSource] = useState<ObservabilitySource | null>(null);
  const [jobKind, setJobKind] = useState<"athena_query" | "s3_manifest">("athena_query");
  const [activeJob, setActiveJob] = useState<{ sourceId: string; jobId: string } | null>(null);
  const [protectedSourceId, setProtectedSourceId] = useState("");
  const [membershipSnapshotReference, setMembershipSnapshotReference] = useState("");
  const [crosswalkReference, setCrosswalkReference] = useState("");
  useEffect(() => {
    if (!connectionSource) return;
    setConnectionForm({
      collectorBaseUrl: "", bearerCredential: "", approvedContractId: "", operationPath: "/api/v1/query_range",
      metricId: "availability", sourceVersion: "v1", unit: "percent", windowSeconds: "3600", query: "", denominatorQuery: "", stepSeconds: "60",
    });
  }, [connectionSource?.id]);

  const effectiveScope = useMemo(() => scope, [scope]);
  const { data: dimensionsResponse } = useQuery<{ dimensions: string[]; operators: string[]; deviceOs: string; definitions?: Array<{ key: string; valueType: DimensionValueType; operators: string[]; acceptedProvenance?: string[] }> }>({
    queryKey: [API, "dimensions"],
    queryFn: async () => {
      const response = await fetch(`${API}/dimensions`, { credentials: "include" });
      if (!response.ok) throw new Error("Unable to load supported dimensions");
      return response.json();
    },
  });
  const catalog = useMemo<ObservabilityCatalog | undefined>(() => dimensionsResponse ? {
    dimensions: (dimensionsResponse.definitions?.map((definition) => definition.key) ?? dimensionsResponse.dimensions).map((key) => {
      const registered = dimensionsResponse.definitions?.find((definition) => definition.key === key);
      return {
      key,
      label: key.replace(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase()),
      valueType: registered?.valueType ?? "string",
      operators: registered?.operators ?? dimensionsResponse.operators,
      provenance: key === "deviceOs" ? dimensionsResponse.deviceOs : registered?.acceptedProvenance?.join(", ") ?? "Registered source-declared dimension",
    };
    }),
  } : undefined, [dimensionsResponse]);
  const { data: scopeOptions } = useQuery<ScopeOptions>({
    queryKey: [API, "scope-options"],
    queryFn: async () => {
      const response = await fetch(`${API}/scope-options`, { credentials: "include" });
      if (!response.ok) throw new Error("Unable to load authorized scope options");
      return response.json();
    },
  });
  const snapshotQuery = useQuery<EvidenceSnapshot>({
    queryKey: [API, "evidence", effectiveScope, timeRange],
    queryFn: async () => {
      const response = await apiRequest("POST", `${API}/evidence`, evidenceRequest(effectiveScope, timeRange));
      if (!response.ok) throw new Error("Unable to load observability evidence");
      return response.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });
  const segmentsQuery = useQuery<{ segments: SavedSegment[] }>({
    queryKey: [API, "segments"],
    queryFn: async () => {
      const response = await fetch(`${API}/segments`, { credentials: "include" });
      if (!response.ok) throw new Error("Unable to load saved segments");
      return response.json();
    },
  });
  const reportsQuery = useQuery<{ reports: ReportDefinition[] }>({
    queryKey: [API, "reports"],
    enabled: isAdmin,
    queryFn: async () => {
      const response = await fetch(`${API}/reports`, { credentials: "include" });
      if (!response.ok) throw new Error("Unable to load saved reports");
      return response.json();
    },
  });
  const sourcesQuery = useQuery<{ sources: ObservabilitySource[] }>({
    queryKey: [API, "sources"],
    enabled: isAdmin,
    queryFn: async () => {
      const response = await fetch(`${API}/sources`, { credentials: "include" });
      if (!response.ok) throw new Error("Unable to load source registry");
      return response.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });
  const connectionQuery = useQuery<SecureConnectionSummary | null>({
    queryKey: [API, "connections", connectionSource?.id],
    enabled: !!connectionSource && isOwner,
    queryFn: async () => {
      const response = await fetch(`${API}/connections/${encodeURIComponent(connectionSource!.id)}`, { credentials: "include" });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Unable to load secure connection summary");
      return (await response.json()).connection;
    },
  });
  const jobStatusQuery = useQuery<{ jobId: string; sourceId: string; kind: string; status: string; createdAt: string; updatedAt: string; rawResultsWithheld: boolean }>({
    queryKey: [API, "jobs", activeJob?.sourceId, activeJob?.jobId],
    enabled: !!activeJob,
    queryFn: async () => {
      const response = await fetch(`${API}/sources/${encodeURIComponent(activeJob!.sourceId)}/jobs/${encodeURIComponent(activeJob!.jobId)}`, { credentials: "include" });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? "Unable to load analytical job status");
      }
      return response.json();
    },
  });

  const saveSegment = useMutation({
    mutationFn: () => apiRequest("POST", `${API}/segments`, { name: segmentName, description: segmentDescription || null, scope: effectiveScope.scope, filters: effectiveScope.filters }),
    onSuccess: () => {
      setSegmentName(""); setSegmentDescription("");
      queryClient.invalidateQueries({ queryKey: [API, "segments"] });
      toast({ title: "Segment saved", description: "The observational segment is now available for authorized analysis." });
    },
    onError: (error: Error) => toast({ title: "Unable to save segment", description: error.message, variant: "destructive" }),
  });
  const compare = useMutation({
    mutationFn: async () => {
      const baseline = segmentsQuery.data?.segments.find((segment) => segment.id === baselineId);
      const comparison = segmentsQuery.data?.segments.find((segment) => segment.id === comparisonId);
      const toScope = (id: string, segment?: SavedSegment): AnalyticalScope => {
        if (id === GLOBAL_SEGMENT) return { scope: {}, filters: [] };
        if (!segment) throw new Error("Choose a saved segment or Global — permitted scope");
        return {
          scope: {
            ...(segment.organizationId ? { organizationId: segment.organizationId } : {}),
            ...(segment.brandId ? { brandId: segment.brandId } : {}),
            ...(segment.environment ? { environment: segment.environment } : {}),
          },
          ...(effectiveScope.canonicalScope ? { canonicalScope: effectiveScope.canonicalScope } : {}),
          filters: segment.filters,
        };
      };
      const leftScope = toScope(baselineId, baseline);
      const rightScope = toScope(comparisonId, comparison);
      const response = await apiRequest("POST", `${API}/comparisons`, { left: evidenceRequest(leftScope, timeRange), right: evidenceRequest(rightScope, timeRange) });
      return response.json() as Promise<ComparisonResult>;
    },
    onError: (error: Error) => toast({ title: "Comparison unavailable", description: error.message, variant: "destructive" }),
  });
  const saveReport = useMutation({
    mutationFn: () => apiRequest("POST", `${API}/reports`, {
      name: reportName, reportType, evidence: evidenceRequest(effectiveScope, timeRange),
      ...(["cohort_eligibility_quality", "migration_stage_funnel", "pre_post_outcomes"].includes(reportType)
        ? { consumerContext: { sourceId: protectedSourceId.trim(), membershipSnapshotReference: membershipSnapshotReference.trim() } }
        : {}),
    }),
    onSuccess: () => { setReportName(""); queryClient.invalidateQueries({ queryKey: [API, "reports"] }); toast({ title: "Report definition saved" }); },
    onError: (error: Error) => toast({ title: "Unable to save report", description: error.message, variant: "destructive" }),
  });
  const runReport = useMutation({
    mutationFn: async (id: string) => {
      const response = await apiRequest("POST", `${API}/reports/${encodeURIComponent(id)}/run`, {
        window: evidenceRequest(effectiveScope, timeRange).window,
      });
      return response.json() as Promise<{ reportId: string; snapshot: EvidenceSnapshot }>;
    },
    onSuccess: (result) => {
      toast({ title: "Report refreshed", description: `Evidence ${result.snapshot.evidenceId} was generated.` });
    },
    onError: (error: Error) => toast({ title: "Report execution unavailable", description: error.message, variant: "destructive" }),
  });
  const updateSource = useMutation({
    mutationFn: () => {
      if (!editingSource || !sourceForm) throw new Error("Choose a source to configure");
      const { sourcePurpose, environmentScope, collectionMethod, contractStatus, restrictedSource, freshnessSlaSeconds } = sourceForm;
      return apiRequest("PATCH", `${API}/sources/${encodeURIComponent(editingSource.id)}`, {
        sourcePurpose: sourcePurpose || null,
        environmentScope: environmentScope || null,
        ...(collectionMethod ? { collectionMethod } : {}),
        ...(contractStatus ? { contractStatus } : {}),
        restrictedSource,
        freshnessSlaSeconds: freshnessSlaSeconds.trim() ? Number(freshnessSlaSeconds) : null,
      });
    },
    onSuccess: () => {
      setEditingSource(null); setSourceForm(null);
      queryClient.invalidateQueries({ queryKey: [API, "sources"] });
      toast({ title: "Source configuration saved", description: "Credential material remains in secure connection management." });
    },
    onError: (error: Error) => toast({ title: "Unable to update source", description: error.message, variant: "destructive" }),
  });
  const collectSource = useMutation({
    mutationFn: (id: string) => apiRequest("POST", `${API}/sources/${encodeURIComponent(id)}/collect`),
    onSuccess: (_response, id) => {
      queryClient.invalidateQueries({ queryKey: [API, "sources"] });
      queryClient.invalidateQueries({ queryKey: [API, "evidence"] });
      toast({ title: "Collection completed", description: `Approved source ${id} has been collected.` });
    },
    onError: (error: Error) => toast({ title: "Collection unavailable", description: error.message, variant: "destructive" }),
  });
  const createSource = useMutation({
    mutationFn: () => {
      const organizationId = effectiveScope.scope.organizationId || sourceCreateForm.organizationId.trim();
      if (!organizationId) throw new Error("Select an organization in the analytical scope before registering a source");
      return apiRequest("POST", `${API}/sources`, {
        name: sourceCreateForm.name,
        provider: sourceCreateForm.provider,
        sourcePurpose: sourceCreateForm.sourcePurpose,
        sourceType: sourceCreateForm.sourceType,
        collectionMethod: sourceCreateForm.collectionMethod,
        organizationId,
        ...(sourceCreateForm.brandId ? { brandId: sourceCreateForm.brandId } : {}),
        ...(sourceCreateForm.environmentScope ? { environmentScope: sourceCreateForm.environmentScope } : {}),
        restrictedSource: sourceCreateForm.restrictedSource,
        contractStatus: "blocked",
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [API, "sources"] });
      setSourceCreateForm({ name: "", provider: "", sourcePurpose: "", sourceType: "api_poll", collectionMethod: "poll", organizationId: "", environmentScope: "", brandId: "", restrictedSource: false });
      toast({ title: "Source registered", description: "It remains blocked until the secure connection preflight approves it." });
    },
    onError: (error: Error) => toast({ title: "Unable to register source", description: error.message, variant: "destructive" }),
  });
  const saveConnection = useMutation({
    mutationFn: async () => {
      if (!connectionSource) throw new Error("Choose a source to connect");
      const response = await apiRequest("POST", `${API}/connections`, {
        sourceId: connectionSource.id,
        collectorBaseUrl: connectionForm.collectorBaseUrl,
        bearerCredential: connectionForm.bearerCredential,
        approvedContractId: connectionForm.approvedContractId,
        operationPaths: { prometheusRange: connectionForm.operationPath },
        readPlan: {
          kind: "prometheus_range",
          metricId: connectionForm.metricId,
          sourceVersion: connectionForm.sourceVersion,
          unit: connectionForm.unit,
          windowSeconds: Number(connectionForm.windowSeconds),
          query: connectionForm.query,
          ...(connectionForm.denominatorQuery.trim() ? { denominatorQuery: connectionForm.denominatorQuery.trim() } : {}),
          stepSeconds: Number(connectionForm.stepSeconds),
        },
        reachability: { mode: "public" },
      });
      return response.json() as Promise<{ connection: SecureConnectionSummary }>;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [API, "connections", connectionSource?.id] });
      toast({ title: "Secure connection saved", description: "The credential is encrypted server-side. Run preflight before collection." });
    },
    onError: (error: Error) => toast({ title: "Secure connection was not saved", description: error.message, variant: "destructive" }),
    onSettled: () => setConnectionForm((form) => ({ ...form, bearerCredential: "" })),
  });
  const preflightConnection = useMutation({
    mutationFn: async () => {
      if (!connectionSource) throw new Error("Choose a source to preflight");
      const response = await apiRequest("POST", `${API}/connections/${encodeURIComponent(connectionSource.id)}/preflight`);
      return response.json() as Promise<{ connection: SecureConnectionSummary }>;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [API, "connections", connectionSource?.id] });
      queryClient.invalidateQueries({ queryKey: [API, "sources"] });
      toast({ title: "Preflight completed", description: "Connection status reflects the server-side preflight outcome." });
    },
    onError: (error: Error) => toast({ title: "Preflight failed", description: error.message, variant: "destructive" }),
  });
  const startAnalyticalJob = useMutation({
    mutationFn: async () => {
      if (!jobSource) throw new Error("Choose an approved analytical source");
      const response = await apiRequest("POST", `${API}/sources/${encodeURIComponent(jobSource.id)}/jobs`, { kind: jobKind });
      return response.json() as Promise<{ jobId: string; sourceId: string; kind: string; status: string; rawResultsWithheld: boolean }>;
    },
    onSuccess: (job) => {
      setActiveJob({ sourceId: job.sourceId, jobId: job.jobId });
      toast({ title: "Analytical job submitted", description: "Only the source's approved plan is run; raw results remain withheld." });
    },
    onError: (error: Error) => toast({ title: "Analytical job unavailable", description: error.message, variant: "destructive" }),
  });
  const protectedEvidence = useMutation({
    mutationFn: async () => {
      if (!protectedSourceId.trim() || !membershipSnapshotReference.trim()) {
        throw new Error("An approved source ID and immutable membership snapshot reference are required");
      }
      const request = evidenceRequest(effectiveScope, timeRange);
      const response = await apiRequest("POST", `${API}/consumer/evidence`, {
        sourceId: protectedSourceId.trim(),
        membershipSnapshotReference: membershipSnapshotReference.trim(),
        evidence: { filters: request.filters, metricIds: request.metricIds, window: request.window },
      });
      return response.json() as Promise<{ snapshot: EvidenceSnapshot; membership: ProtectedMembershipContext }>;
    },
    onError: (error: Error) => toast({ title: "Protected consumer evidence unavailable", description: error.message, variant: "destructive" }),
  });
  const identityDrilldown = useMutation({
    mutationFn: async () => {
      if (!protectedSourceId.trim() || !crosswalkReference.trim()) {
        throw new Error("An approved identity source ID and opaque crosswalk reference are required");
      }
      const response = await fetch(`${API}/identity/crosswalks/${encodeURIComponent(protectedSourceId.trim())}/${encodeURIComponent(crosswalkReference.trim())}`, { credentials: "include" });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? "Protected identity attribution request failed");
      }
      return response.json() as Promise<{ attribution: { state: string; provenance: string | null; verifiedAt: string | null; validUntil: string | null; canonical?: { accountId: string; userId: string; lineAssignmentId: string; brandId: string; environment: string } } }>;
    },
    onError: (error: Error) => toast({ title: "Identity attribution unavailable", description: error.message, variant: "destructive" }),
  });

  const openSource = (source: ObservabilitySource) => {
    setEditingSource(source);
    setSourceForm({
      sourcePurpose: source.sourcePurpose ?? "",
      environmentScope: source.environmentScope ?? "",
      collectionMethod: source.collectionMethod ?? "",
      contractStatus: source.contractStatus === "approved" ? "" : source.contractStatus ?? "",
      restrictedSource: source.restrictedSource ?? false,
      freshnessSlaSeconds: source.freshnessSlaSeconds == null ? "" : String(source.freshnessSlaSeconds),
    });
  };
  return (
    <section className="space-y-4" data-testid="universal-observability">
      <Card className="border-cyan-200 bg-gradient-to-r from-cyan-50/80 to-background dark:from-cyan-950/20">
        <CardHeader className="pb-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2"><BarChart3 className="h-5 w-5 text-cyan-700" /> Universal Observability</CardTitle>
              <CardDescription className="mt-1">Authorized evidence for current network operations, quality investigations, capacity, and population analysis. This surface does not control network changes or migration execution.</CardDescription>
            </div>
            <Badge variant="outline" className="border-cyan-300 bg-background">Evidence contract v1</Badge>
          </div>
        </CardHeader>
      </Card>

      <ScopeBuilder scope={effectiveScope} onChange={setScope} catalog={catalog} scopeOptions={scopeOptions} isOwner={isOwner} />

      <Tabs defaultValue="measurements" className="space-y-4">
        <div className="overflow-x-auto"><TabsList className="w-max">
          <TabsTrigger value="measurements"><BarChart3 className="mr-1.5 h-4 w-4" /> Measurements</TabsTrigger>
          <TabsTrigger value="segments"><Filter className="mr-1.5 h-4 w-4" /> Segments</TabsTrigger>
          <TabsTrigger value="compare"><ClipboardList className="mr-1.5 h-4 w-4" /> Compare</TabsTrigger>
           {isAdmin && <TabsTrigger value="reports"><FileText className="mr-1.5 h-4 w-4" /> Reports &amp; exports</TabsTrigger>}
          {isAdmin && <TabsTrigger value="sources"><Database className="mr-1.5 h-4 w-4" /> Source registry</TabsTrigger>}
           {isOwner && <TabsTrigger value="protected-context"><LockKeyhole className="mr-1.5 h-4 w-4" /> Protected context</TabsTrigger>}
        </TabsList></div>

        <TabsContent value="measurements" className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">Each measurement carries its source, window, coverage, freshness, denominator, and availability classification.</p>
            <Button variant="outline" size="sm" onClick={() => snapshotQuery.refetch()} disabled={snapshotQuery.isFetching}><RefreshCw className={`mr-1.5 h-4 w-4 ${snapshotQuery.isFetching ? "animate-spin" : ""}`} /> Refresh</Button>
          </div>
          <MetricGrid snapshot={snapshotQuery.data} isLoading={snapshotQuery.isLoading} error={snapshotQuery.error} />
        </TabsContent>

        <TabsContent value="segments" className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="text-base">Save observational segment</CardTitle><CardDescription>Segments store typed analytical filters only. They cannot create or alter execution membership.</CardDescription></CardHeader>
            <CardContent className="grid gap-3 md:grid-cols-[1fr_1.5fr_auto]">
              <Input value={segmentName} onChange={(event) => setSegmentName(event.target.value)} placeholder="Segment name" data-testid="input-segment-name" />
              <Input value={segmentDescription} onChange={(event) => setSegmentDescription(event.target.value)} placeholder="Purpose or investigation note (optional)" />
              <Button onClick={() => saveSegment.mutate()} disabled={!segmentName.trim() || saveSegment.isPending}><Save className="mr-1.5 h-4 w-4" /> Save segment</Button>
            </CardContent>
          </Card>
          {segmentsQuery.isLoading ? <Skeleton className="h-32" /> : segmentsQuery.error ? <Card><CardContent className="py-6 text-sm text-destructive">Saved segments could not be loaded.</CardContent></Card> : !segmentsQuery.data?.segments.length ? <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">No saved observational segments yet.</CardContent></Card> : (
            <div className="grid gap-3 md:grid-cols-2">{segmentsQuery.data.segments.map((segment) => <Card key={segment.id}><CardHeader className="pb-2"><CardTitle className="text-base">{segment.name}</CardTitle><CardDescription>{segment.description || "No description"}</CardDescription></CardHeader><CardContent className="space-y-1 text-xs text-muted-foreground"><p>{scopeSummary({ scope: { ...(segment.organizationId ? { organizationId: segment.organizationId } : {}), ...(segment.brandId ? { brandId: segment.brandId } : {}), ...(segment.environment ? { environment: segment.environment } : {}) }, filters: segment.filters }, catalog)}</p>{segment.updatedAt && <p>Updated {new Date(segment.updatedAt).toLocaleString()}</p>}</CardContent></Card>)}</div>
          )}
        </TabsContent>

        <TabsContent value="compare" className="space-y-4">
          <Card><CardHeader><CardTitle className="text-base">Compare observational segments</CardTitle><CardDescription>Compare the same measurement model over one window. Restricted candidate or completed cohort context is enforced by the server and is available only to Owners.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
            <Select value={baselineId} onValueChange={setBaselineId}><SelectTrigger><SelectValue placeholder="Baseline segment" /></SelectTrigger><SelectContent><SelectItem value={GLOBAL_SEGMENT}>Global — permitted scope</SelectItem>{(segmentsQuery.data?.segments ?? []).map((item) => <SelectItem value={item.id} key={item.id}>{item.name}</SelectItem>)}</SelectContent></Select>
            <Select value={comparisonId} onValueChange={setComparisonId}><SelectTrigger><SelectValue placeholder="Comparison segment" /></SelectTrigger><SelectContent><SelectItem value={GLOBAL_SEGMENT}>Global — permitted scope</SelectItem>{(segmentsQuery.data?.segments ?? []).filter((item) => item.id !== baselineId).map((item) => <SelectItem value={item.id} key={item.id}>{item.name}</SelectItem>)}</SelectContent></Select>
            <Button onClick={() => compare.mutate()} disabled={!baselineId || !comparisonId || compare.isPending}><BarChart3 className="mr-1.5 h-4 w-4" /> Compare</Button>
          </CardContent></Card>
          {compare.isPending && <Skeleton className="h-48" />}
          {compare.data && <Card><CardHeader><CardTitle className="text-base">Comparison evidence</CardTitle><CardDescription>Baseline evidence {compare.data.left.evidenceId} · comparison evidence {compare.data.right.evidenceId}</CardDescription></CardHeader><CardContent><div className="overflow-x-auto"><table className="w-full text-sm"><thead className="border-b text-left text-muted-foreground"><tr><th className="px-2 py-2 font-medium">Metric</th><th className="px-2 py-2 font-medium">Baseline</th><th className="px-2 py-2 font-medium">Comparison</th><th className="px-2 py-2 font-medium">Delta</th><th className="px-2 py-2 font-medium">Quality</th></tr></thead><tbody>{compare.data.left.metrics.map((metric, index) => { const other = compare.data.right.metrics[index]; const delta = compare.data.deltas[index]; return <tr key={metric.metricId} className="border-b last:border-0"><td className="px-2 py-3 font-medium">{metric.metricId.replace(/[._-]/g, " ")}</td><td className="px-2 py-3 font-mono">{metric.value ?? "—"}</td><td className="px-2 py-3 font-mono">{other?.value ?? "—"}</td><td className="px-2 py-3 font-mono">{delta?.delta ?? "—"}</td><td className="px-2 py-3">{availabilityBadge(metric.classification)}</td></tr>; })}</tbody></table></div></CardContent></Card>}
        </TabsContent>

        {isAdmin && <TabsContent value="reports" className="space-y-4">
          <Card><CardHeader><CardTitle className="flex items-center gap-2 text-base"><LockKeyhole className="h-4 w-4" /> Protected report definition</CardTitle><CardDescription>Reports and exports include scope, window, watermark, quality, provenance, and immutable evidence references. Cohort, migration, exceptions, and pre/post reports require an Owner; operational reports are available to authorized administrators.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-[1.2fr_1fr_auto]"><Input value={reportName} onChange={(event) => setReportName(event.target.value)} placeholder="Report name" /><Select value={reportType} onValueChange={setReportType}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="network_health_baseline">Network health baseline</SelectItem>{isOwner && <><SelectItem value="cohort_eligibility_quality">Cohort eligibility / quality</SelectItem></>}<SelectItem value="source_capacity">Source capacity</SelectItem>{isOwner && <><SelectItem value="migration_stage_funnel">Migration stage funnel</SelectItem><SelectItem value="exceptions">Exceptions</SelectItem><SelectItem value="pre_post_outcomes">Pre/post outcomes</SelectItem></>}</SelectContent></Select><Button onClick={() => saveReport.mutate()} disabled={!reportName.trim() || saveReport.isPending}><Save className="mr-1.5 h-4 w-4" /> Save report</Button></CardContent></Card>
          {reportsQuery.isLoading ? <Skeleton className="h-32" /> : reportsQuery.error ? <Card><CardContent className="py-6 text-sm text-destructive">Protected reports could not be loaded.</CardContent></Card> : !reportsQuery.data?.reports.length ? <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">No report definitions saved for this workspace.</CardContent></Card> : <div className="space-y-2">{reportsQuery.data.reports.map((report) => <Card key={report.id}><CardContent className="flex flex-wrap items-center justify-between gap-3 py-4"><div><p className="font-medium">{report.name}</p><p className="text-xs text-muted-foreground">{report.reportType.replace(/_/g, " ")} · {scopeSummary({ scope: report.definition.scope, filters: report.definition.filters }, catalog)}</p></div><div className="flex gap-2"><Button variant="outline" size="sm" onClick={() => runReport.mutate(report.id)} disabled={runReport.isPending}><RefreshCw className={`mr-1.5 h-4 w-4 ${runReport.isPending ? "animate-spin" : ""}`} /> Run report</Button><a href={`${API}/reports/${encodeURIComponent(report.id)}/export`}><Button variant="outline" size="sm"><Download className="mr-1.5 h-4 w-4" /> Export CSV</Button></a></div></CardContent></Card>)}</div>}
          {runReport.data && <MetricGrid snapshot={runReport.data.snapshot} isLoading={false} />}
        </TabsContent>}

        {isAdmin && <TabsContent value="sources" className="space-y-4">
          <Card><CardHeader><CardTitle className="flex items-center gap-2 text-base"><ShieldCheck className="h-4 w-4 text-cyan-700" /> Approved source registry</CardTitle><CardDescription>Connection and contract health are reported as supplied. Credentials, endpoints, and raw errors are never displayed or edited in this registry.</CardDescription></CardHeader></Card>
          {isOwner && <Card>
            <CardHeader><CardTitle className="text-base">Register source metadata</CardTitle><CardDescription>New sources start blocked. Register the secure connection and complete its server-side preflight before an approved collection can run.</CardDescription></CardHeader>
            <CardContent className="grid gap-3 md:grid-cols-2">
              <Input value={sourceCreateForm.name} onChange={(event) => setSourceCreateForm({ ...sourceCreateForm, name: event.target.value })} placeholder="Source name" data-testid="input-observability-source-name" />
              <Input value={sourceCreateForm.provider} onChange={(event) => setSourceCreateForm({ ...sourceCreateForm, provider: event.target.value })} placeholder="Provider" />
              <Input value={sourceCreateForm.sourcePurpose} onChange={(event) => setSourceCreateForm({ ...sourceCreateForm, sourcePurpose: event.target.value })} placeholder="Source purpose" />
              <Select value={sourceCreateForm.sourceType} onValueChange={(sourceType) => setSourceCreateForm({ ...sourceCreateForm, sourceType })}>
                <SelectTrigger><SelectValue placeholder="Source type" /></SelectTrigger>
                <SelectContent><SelectItem value="api_poll">Read-only API</SelectItem><SelectItem value="http_post">HTTP post</SelectItem><SelectItem value="http_stream">HTTP stream</SelectItem><SelectItem value="mcp_framework">MCP framework</SelectItem><SelectItem value="webhook">Webhook</SelectItem><SelectItem value="mqtt">MQTT</SelectItem><SelectItem value="kafka">Kafka</SelectItem></SelectContent>
              </Select>
              <Select value={sourceCreateForm.collectionMethod} onValueChange={(collectionMethod) => setSourceCreateForm({ ...sourceCreateForm, collectionMethod })}>
                <SelectTrigger><SelectValue placeholder="Collection method" /></SelectTrigger>
                <SelectContent><SelectItem value="poll">Read-only poll</SelectItem><SelectItem value="push">Push</SelectItem><SelectItem value="collector_bridge">Authenticated collector bridge</SelectItem><SelectItem value="checkpointed_consumer">Checkpointed consumer</SelectItem><SelectItem value="reference">Visualization/query reference</SelectItem></SelectContent>
              </Select>
              <Input value={effectiveScope.scope.organizationId || sourceCreateForm.organizationId} onChange={(event) => setSourceCreateForm({ ...sourceCreateForm, organizationId: event.target.value })} disabled={!!effectiveScope.scope.organizationId} placeholder="Organization UUID" />
              <Input value={sourceCreateForm.environmentScope} onChange={(event) => setSourceCreateForm({ ...sourceCreateForm, environmentScope: event.target.value })} placeholder="Environment scope (optional)" />
              <label className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"><Checkbox checked={sourceCreateForm.restrictedSource} onCheckedChange={(checked) => setSourceCreateForm({ ...sourceCreateForm, restrictedSource: checked === true })} /> Restricted source — Owner-only evidence context</label>
              <Select value={sourceCreateForm.brandId || ALL} disabled={!(effectiveScope.scope.organizationId || sourceCreateForm.organizationId)} onValueChange={(brandId) => setSourceCreateForm({ ...sourceCreateForm, brandId: brandId === ALL ? "" : brandId })}>
                <SelectTrigger><SelectValue placeholder="Brand (optional)" /></SelectTrigger>
                <SelectContent><SelectItem value={ALL}>All brands in selected organization</SelectItem>{(scopeOptions?.brands ?? []).filter((brand) => brand.organizationId === (effectiveScope.scope.organizationId || sourceCreateForm.organizationId)).map((brand) => <SelectItem key={brand.id} value={brand.id}>{brand.name}</SelectItem>)}</SelectContent>
              </Select>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground md:col-span-2"><span>Organization: {effectiveScope.scope.organizationId ? (scopeOptions?.organizations.find((organization) => organization.id === effectiveScope.scope.organizationId)?.name ?? effectiveScope.scope.organizationId) : sourceCreateForm.organizationId || "Select an authorized organization or enter its UUID"}</span><Button size="sm" onClick={() => createSource.mutate()} disabled={!(effectiveScope.scope.organizationId || sourceCreateForm.organizationId.trim()) || !sourceCreateForm.name.trim() || !sourceCreateForm.provider.trim() || !sourceCreateForm.sourcePurpose.trim() || createSource.isPending}><Plus className="mr-1.5 h-4 w-4" /> Register blocked source</Button></div>
            </CardContent>
          </Card>}
          {sourcesQuery.isLoading ? <div className="space-y-3">{Array.from({ length: 3 }).map((_, index) => <Skeleton key={index} className="h-40" />)}</div> : sourcesQuery.error ? <Card><CardContent className="py-7 text-sm text-destructive">The source registry could not be loaded. No connection status is assumed.</CardContent></Card> : !sourcesQuery.data?.sources.length ? <Card><CardContent className="py-9 text-center text-sm text-muted-foreground">No approved or pending sources are registered in your authorized scope.</CardContent></Card> : <div className="space-y-3">{sourcesQuery.data.sources.map((source) => <Card key={source.id} data-testid={`observability-source-${source.id}`}><CardContent className="space-y-3 py-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold">{source.name}</h3><Badge variant="outline" className={sourceStatusClass(source.connectionStatus)}>{source.connectionStatus}</Badge>{source.contractStatus && <Badge variant="secondary">{source.contractStatus}</Badge>}</div><p className="mt-1 text-sm text-muted-foreground">{source.provider} · {source.sourcePurpose}</p></div>{isOwner && <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={() => setConnectionSource(source)}><LockKeyhole className="mr-1.5 h-4 w-4" /> Secure connection</Button><Button variant="outline" size="sm" onClick={() => collectSource.mutate(source.id)} disabled={collectSource.isPending || source.contractStatus !== "approved" || source.connectionStatus !== "connected"}><RefreshCw className={`mr-1.5 h-4 w-4 ${collectSource.isPending ? "animate-spin" : ""}`} /> Run collection</Button><Button variant="outline" size="sm" onClick={() => openSource(source)}><Settings2 className="mr-1.5 h-4 w-4" /> Configure</Button></div>}</div><div className="grid gap-x-6 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2 lg:grid-cols-4"><span>Scope: {[source.organizationId, source.brandId, source.environmentScope].filter(Boolean).join(" · ") || "Authorized global"}</span><span>Owner: {source.ownerUserId || "Unassigned"}</span><span>Collection: {source.collectionMethod || "Not declared"}</span><span>Signals: {source.signalFamilies?.join(", ") || "Not declared"}</span><span>Freshness: {source.freshnessSeconds == null ? "Unavailable" : `${source.freshnessSeconds}s`}</span><span>Completeness: {source.completeness == null ? "Unavailable" : `${(source.completeness * 100).toFixed(0)}%`}</span><span>Lag: {source.lagSeconds == null ? "Unavailable" : `${source.lagSeconds}s`}</span><span>Last success: {source.lastSuccessfulCollectionAt ? new Date(source.lastSuccessfulCollectionAt).toLocaleString() : "Never reported"}</span></div>{source.sanitizedError && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">Sanitized connector status: {source.sanitizedError}</div>}</CardContent></Card>)}</div>}
        </TabsContent>}

        {isOwner && <TabsContent value="protected-context" className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2 text-base"><LockKeyhole className="h-4 w-4" /> Immutable membership evidence</CardTitle><CardDescription>Owner-only context from a trusted membership authorizer. The browser submits an opaque snapshot reference; member IDs and execution authority remain outside WNOC.</CardDescription></CardHeader>
            <CardContent className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
              <Input value={protectedSourceId} onChange={(event) => setProtectedSourceId(event.target.value)} placeholder="Approved source UUID" />
              <Input value={membershipSnapshotReference} onChange={(event) => setMembershipSnapshotReference(event.target.value)} placeholder="Immutable membership snapshot reference" />
              <Button onClick={() => protectedEvidence.mutate()} disabled={!protectedSourceId.trim() || !membershipSnapshotReference.trim() || protectedEvidence.isPending}><LockKeyhole className="mr-1.5 h-4 w-4" /> Load protected evidence</Button>
            </CardContent>
          </Card>
          {protectedEvidence.data && <><Card><CardContent className="grid gap-1 py-4 text-sm sm:grid-cols-2 lg:grid-cols-4"><span>Snapshot: {protectedEvidence.data.membership.snapshotId}</span><span>Members: {protectedEvidence.data.membership.memberCount}</span><span>Attribution: {protectedEvidence.data.membership.attribution}</span><span>Execution: external-only</span><span className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-4">Captured {new Date(protectedEvidence.data.membership.capturedAt).toLocaleString()} · Provenance: {protectedEvidence.data.membership.provenance}</span></CardContent></Card><MetricGrid snapshot={protectedEvidence.data.snapshot} isLoading={false} /></>}
          <Card>
            <CardHeader><CardTitle className="text-base">Canonical identity attribution</CardTitle><CardDescription>Owner-protected drill-down for a verified opaque crosswalk reference. It is read-only and never becomes an aggregate-browser filter.</CardDescription></CardHeader>
            <CardContent className="grid gap-3 md:grid-cols-[1fr_1fr_auto]">
              <Input value={crosswalkReference} onChange={(event) => setCrosswalkReference(event.target.value)} placeholder="Opaque crosswalk reference" />
              <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">Uses the approved source ID above. No source-provided user, account, or line ID is accepted.</p>
              <Button variant="outline" onClick={() => identityDrilldown.mutate()} disabled={!protectedSourceId.trim() || !crosswalkReference.trim() || identityDrilldown.isPending}>Inspect attribution</Button>
            </CardContent>
            {identityDrilldown.data && <CardContent className="pt-0 text-xs"><div className="rounded-md border bg-muted/30 p-3"><p className="font-medium">Attribution: {identityDrilldown.data.attribution.state}</p>{identityDrilldown.data.attribution.canonical ? <div className="mt-2 grid gap-1 sm:grid-cols-2"><span>Account: {identityDrilldown.data.attribution.canonical.accountId}</span><span>User: {identityDrilldown.data.attribution.canonical.userId}</span><span>Line assignment: {identityDrilldown.data.attribution.canonical.lineAssignmentId}</span><span>Brand: {identityDrilldown.data.attribution.canonical.brandId}</span><span>Environment: {identityDrilldown.data.attribution.canonical.environment}</span></div> : <p className="mt-1 text-muted-foreground">No verified canonical attribution is available.</p>}</div></CardContent>}
          </Card>
        </TabsContent>}
      </Tabs>

      <Dialog open={!!connectionSource} onOpenChange={(open) => { if (!open) { setConnectionSource(null); setConnectionForm((form) => ({ ...form, bearerCredential: "" })); } }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Secure collector connection</DialogTitle><DialogDescription>{connectionSource?.name}. The credential is submitted only for encrypted server-side storage, never returned, logged, or included in source metadata.</DialogDescription></DialogHeader>
          <div className="grid gap-3 py-2 md:grid-cols-2">
            <Input value={connectionForm.collectorBaseUrl} onChange={(event) => setConnectionForm({ ...connectionForm, collectorBaseUrl: event.target.value })} placeholder="Public HTTPS collector origin" />
            <Input type="password" value={connectionForm.bearerCredential} onChange={(event) => setConnectionForm({ ...connectionForm, bearerCredential: event.target.value })} placeholder="Bearer credential" autoComplete="new-password" />
            <Input value={connectionForm.approvedContractId} onChange={(event) => setConnectionForm({ ...connectionForm, approvedContractId: event.target.value })} placeholder="Approved contract ID" />
            <Input value={connectionForm.operationPath} onChange={(event) => setConnectionForm({ ...connectionForm, operationPath: event.target.value })} placeholder="Approved Prometheus operation path" />
            <Select value={connectionForm.metricId} onValueChange={(metricId) => setConnectionForm({ ...connectionForm, metricId })}><SelectTrigger><SelectValue placeholder="Metric" /></SelectTrigger><SelectContent>{DEFAULT_METRIC_IDS.map((metricId) => <SelectItem key={metricId} value={metricId}>{metricId}</SelectItem>)}</SelectContent></Select>
            <Input value={connectionForm.unit} onChange={(event) => setConnectionForm({ ...connectionForm, unit: event.target.value })} placeholder="Metric unit" />
            <Input value={connectionForm.sourceVersion} onChange={(event) => setConnectionForm({ ...connectionForm, sourceVersion: event.target.value })} placeholder="Source version" />
            <Input type="number" min="60" value={connectionForm.windowSeconds} onChange={(event) => setConnectionForm({ ...connectionForm, windowSeconds: event.target.value })} placeholder="Window seconds" />
            <Input className="md:col-span-2" value={connectionForm.query} onChange={(event) => setConnectionForm({ ...connectionForm, query: event.target.value })} placeholder="Approved read-only Prometheus query (no subscriber identifiers)" />
            <Input className="md:col-span-2" value={connectionForm.denominatorQuery} onChange={(event) => setConnectionForm({ ...connectionForm, denominatorQuery: event.target.value })} placeholder="Required for rates: approved total-count query" />
            <p className="md:col-span-2 text-xs text-muted-foreground">For availability and other rates, the first query returns successful counts and the second returns total counts for the same timestamps and dimensions. Rates without a matching denominator are unavailable.</p>
            <Input type="number" min="1" value={connectionForm.stepSeconds} onChange={(event) => setConnectionForm({ ...connectionForm, stepSeconds: event.target.value })} placeholder="Step seconds" />
          </div>
          <Card className="border-amber-300 bg-amber-50/50"><CardContent className="py-3 text-xs text-amber-900">Only the selected, read-only collector operation and a typed metric plan are submitted. SQL, raw result retrieval, private addresses, and credentials in URLs are not supported.</CardContent></Card>
          {connectionQuery.isLoading ? <Skeleton className="h-16" /> : connectionQuery.data ? <Card><CardContent className="grid gap-1 py-3 text-xs sm:grid-cols-2"><span>Connection: {connectionQuery.data.connectionStatus}</span><span>Contract: {connectionQuery.data.contractStatus}</span><span>Preflight: {connectionQuery.data.preflightResult}</span><span>Verified: {connectionQuery.data.verifiedAt ? new Date(connectionQuery.data.verifiedAt).toLocaleString() : "Not verified"}</span><span className="sm:col-span-2">Approved operations: {connectionQuery.data.approvedOperations.join(", ") || "None"}</span></CardContent></Card> : <p className="text-xs text-muted-foreground">No secure collector connection has been saved for this source.</p>}
          <DialogFooter><Button variant="outline" onClick={() => { setJobSource(connectionSource); setConnectionSource(null); }} disabled={!connectionQuery.data || connectionQuery.data.connectionStatus !== "connected" || connectionQuery.data.contractStatus !== "approved"}><Database className="mr-1.5 h-4 w-4" /> Run approved job</Button><Button variant="outline" onClick={() => setConnectionSource(null)}>Cancel</Button><Button variant="outline" onClick={() => preflightConnection.mutate()} disabled={!connectionQuery.data || preflightConnection.isPending}><ShieldCheck className="mr-1.5 h-4 w-4" /> Run preflight</Button><Button onClick={() => saveConnection.mutate()} disabled={!connectionForm.collectorBaseUrl || !connectionForm.bearerCredential || !connectionForm.approvedContractId || !connectionForm.query || saveConnection.isPending}><Save className="mr-1.5 h-4 w-4" /> Save secure connection</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!jobSource} onOpenChange={(open) => { if (!open) setJobSource(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Run approved analytical job</DialogTitle><DialogDescription>{jobSource?.name}. This request selects only a job kind; the server resolves the source-bound approved plan. SQL, S3 paths, credentials, and raw results are never accepted or displayed.</DialogDescription></DialogHeader>
          <div className="grid gap-3 py-2">
            <Select value={jobKind} onValueChange={(value: "athena_query" | "s3_manifest") => setJobKind(value)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="athena_query">Approved Athena query</SelectItem><SelectItem value="s3_manifest">Approved S3 snapshot manifest</SelectItem></SelectContent>
            </Select>
            {activeJob?.sourceId === jobSource?.id && (jobStatusQuery.isLoading ? <Skeleton className="h-14" /> : jobStatusQuery.error ? <p className="text-sm text-destructive">Job status could not be loaded.</p> : jobStatusQuery.data ? <Card><CardContent className="grid gap-1 py-3 text-xs"><span>Status: {jobStatusQuery.data.status}</span><span>Submitted: {new Date(jobStatusQuery.data.createdAt).toLocaleString()}</span><span>Updated: {new Date(jobStatusQuery.data.updatedAt).toLocaleString()}</span><span>Raw results withheld: yes</span></CardContent></Card> : null)}
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setJobSource(null)}>Close</Button>{activeJob?.sourceId === jobSource?.id && <Button variant="outline" onClick={() => jobStatusQuery.refetch()} disabled={jobStatusQuery.isFetching}><RefreshCw className={`mr-1.5 h-4 w-4 ${jobStatusQuery.isFetching ? "animate-spin" : ""}`} /> Refresh status</Button>}<Button onClick={() => startAnalyticalJob.mutate()} disabled={startAnalyticalJob.isPending}><Database className="mr-1.5 h-4 w-4" /> Run approved job</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editingSource} onOpenChange={(open) => { if (!open) { setEditingSource(null); setSourceForm(null); } }}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Configure approved source</DialogTitle>
            <DialogDescription>{editingSource?.name}. This metadata-only configuration never exposes or accepts credentials.</DialogDescription>
          </DialogHeader>
          {sourceForm && <div className="grid gap-4 py-2">
            <div className="grid gap-2">
              <Label htmlFor="obs-source-purpose">Source purpose</Label>
              <Input id="obs-source-purpose" value={sourceForm.sourcePurpose} onChange={(event) => setSourceForm({ ...sourceForm, sourcePurpose: event.target.value })} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="obs-source-freshness-sla">Approved maximum measurement age (seconds)</Label>
              <Input id="obs-source-freshness-sla" type="number" min="1" max="2592000" value={sourceForm.freshnessSlaSeconds} onChange={(event) => setSourceForm({ ...sourceForm, freshnessSlaSeconds: event.target.value })} placeholder="No approved freshness limit" />
              <p className="text-xs text-muted-foreground">Use the source contract's freshness limit, not its current collection age. With no limit, evidence freshness remains unknown.</p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="obs-source-environment">Environment scope</Label>
                <Input id="obs-source-environment" value={sourceForm.environmentScope} onChange={(event) => setSourceForm({ ...sourceForm, environmentScope: event.target.value })} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="obs-source-method">Collection method</Label>
                <Select value={sourceForm.collectionMethod || ALL} onValueChange={(value) => setSourceForm({ ...sourceForm, collectionMethod: value === ALL ? "" : value })}>
                  <SelectTrigger id="obs-source-method"><SelectValue placeholder="Choose method" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>Not declared</SelectItem>
                    <SelectItem value="push">Push</SelectItem>
                    <SelectItem value="poll">Read-only poll</SelectItem>
                    <SelectItem value="collector_bridge">Authenticated collector bridge</SelectItem>
                    <SelectItem value="checkpointed_consumer">Checkpointed consumer</SelectItem>
                    <SelectItem value="reference">Visualization/query reference</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <label className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                <Checkbox checked={sourceForm.restrictedSource} onCheckedChange={(checked) => setSourceForm({ ...sourceForm, restrictedSource: checked === true })} />
                Restricted source — Owner-only evidence context
              </label>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="obs-source-contract">Contract transition</Label>
                <Select value={sourceForm.contractStatus || ALL} onValueChange={(value) => setSourceForm({ ...sourceForm, contractStatus: value === ALL ? "" : value })}>
                  <SelectTrigger id="obs-source-contract"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value={ALL}>Leave preflight status unchanged</SelectItem><SelectItem value="pending">Pending vendor evidence</SelectItem><SelectItem value="blocked">Blocked pending prerequisite</SelectItem><SelectItem value="deprecated">Deprecated</SelectItem></SelectContent>
                </Select>
              </div>
            </div>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><LockKeyhole className="h-3.5 w-3.5" /> Configure secure credentials in approved connection management, not in WNOC.</p>
          </div>}
          <DialogFooter><Button variant="outline" onClick={() => { setEditingSource(null); setSourceForm(null); }}>Cancel</Button><Button onClick={() => updateSource.mutate()} disabled={!sourceForm || updateSource.isPending}><Save className="mr-1.5 h-4 w-4" /> Save configuration</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}