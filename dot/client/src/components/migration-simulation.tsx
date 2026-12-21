import React, { useMemo, useState } from "react";
import { useInfiniteQuery, useMutation, useQueries, useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ChevronDown,
  CircleAlert,
  Gauge,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Users,
  Waves,
} from "lucide-react";
import { z } from "zod";
import { initialSimulationSeedKeys, simulationScenarioVersion } from "@shared/migration-simulation";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const API = "/api/admin/migration";
const SIMULATION_CONFIRMATION = "CLEAR_SIMULATION_AND_START_REAL" as const;

const countSchema = z.number().int().nonnegative();
const countSetSchema = z.object({
  users: countSchema,
  accounts: countSchema,
  lines: countSchema,
}).passthrough();
const serverCapacitySchema = z.object({
  source: z.enum(["server_quota", "explicit_measured_override", "unavailable"]),
  quotaBytes: z.number().int().nonnegative().nullable(),
  databaseBytes: z.number().int().nonnegative().nullable(),
  reserveBytes: z.number().int().nonnegative().nullable(),
  usableQuotaHeadroomBytes: z.number().int().nonnegative().nullable(),
  isOsFreeSpace: z.literal(false),
  note: z.string(),
}).passthrough();
const simulationCohortSummarySchema = z.object({
  sourceWatermark: z.string().min(1),
  eligible: countSchema,
  blocked: countSchema,
  unknown: countSchema,
  total: countSchema,
  calculatedAt: z.string().nullable(),
  cohortKey: z.string().min(1).optional(),
  key: z.string().min(1).optional(),
}).passthrough();
const simulationCohortSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.string().min(1),
  snapshots: z.array(z.object({
    id: z.string().min(1),
    sourceWatermark: z.string().min(1),
    memberCount: countSchema,
  }).passthrough()),
  simulationSummary: simulationCohortSummarySchema.optional(),
  dimension: z.string().min(1).optional(),
  cohortKey: z.string().min(1).optional(),
  key: z.string().min(1).optional(),
}).passthrough();
const simulationCatalogSelectionSchema = z.object({
  commercialTemplateId: z.string().min(1),
  commercialRevisionId: z.string().min(1),
  stableKey: z.string().min(1),
  revision: z.number().int().positive(),
  lifecycleStatus: z.enum(["active", "quarantined"]),
  marketScope: z.enum(["global", "source_market_only", "unknown"]),
  targetMappingStatus: z.enum(["verified", "missing", "quarantined", "unknown"]),
  sourceIllustrationOnly: z.boolean(),
}).passthrough();
const runSchema = z.object({
  id: z.string().min(1),
  state: z.string().min(1),
  scenarioVersion: z.string().min(1),
  generatedUsers: countSchema,
  generatedLines: countSchema,
  generatedAccounts: countSchema,
  canonicalIngestionJobId: z.string().nullable(),
  canonicalBoundaryState: z.enum(["not_started", "pending", "attached", "cleared"]),
  targetUsers: countSchema.optional(),
  targetLines: countSchema.optional(),
  targetAccounts: countSchema.optional(),
  capacity: z.object({
    requiredBytes: countSchema,
    measuredAvailableBytes: countSchema.nullable(),
    sufficient: z.boolean().nullable(),
    measurementContext: z.string().nullable(),
  }).passthrough(),
  catalog: z.array(simulationCatalogSelectionSchema),
  distributions: z.object({
    segments: z.record(z.string(), countSchema),
    lifecycle: z.record(z.string(), countSchema),
    progress: z.record(z.string(), countSchema),
    lineTypes: z.record(z.string(), countSchema),
  }).passthrough(),
  waves: z.array(z.object({
    id: z.string().min(1),
    waveNumber: countSchema,
    name: z.string(),
    state: z.string(),
    userCount: countSchema,
    startedAt: z.string().nullable(),
    completedAt: z.string().nullable(),
  }).passthrough()),
  exceptions: z.array(z.object({
    code: z.string().min(1),
    disposition: z.string().min(1),
    count: countSchema,
  }).passthrough()),
  checkpoints: z.array(z.object({
    id: z.string().min(1),
    kind: z.string().min(1),
    state: z.string().min(1),
    checkpoint: z.record(z.string(), z.unknown()),
    attempts: countSchema,
    updatedAt: z.string().nullable(),
  }).passthrough()),
  cohorts: z.array(simulationCohortSchema),
}).passthrough();

const statusSchema = z.object({
  projectId: z.string().min(1),
  allowed: z.boolean(),
  executionMode: z.enum(["simulation", "real"]),
  fence: z.number().int().nonnegative(),
  capacity: serverCapacitySchema,
  activeRun: runSchema.nullable(),
  synthetic: z.literal(true),
  liveWritesEnabled: z.literal(false),
  target: countSetSchema.optional(),
  generated: countSetSchema.optional(),
  counts: countSetSchema.optional(),
  progress: z.union([
    z.record(z.string(), countSchema),
    z.array(z.object({ key: z.string(), label: z.string().optional(), count: countSchema, percent: z.number().min(0).max(100).optional() }).passthrough()),
  ]).optional(),
  distributions: z.object({
    segments: z.array(z.object({ key: z.string(), label: z.string().optional(), count: countSchema, percent: z.number().min(0).max(100).optional() }).passthrough()).optional(),
    lifecycles: z.array(z.object({ key: z.string(), label: z.string().optional(), count: countSchema, percent: z.number().min(0).max(100).optional() }).passthrough()).optional(),
    lineTypes: z.array(z.object({ key: z.string(), label: z.string().optional(), count: countSchema, percent: z.number().min(0).max(100).optional() }).passthrough()).optional(),
    plans: z.array(z.object({ key: z.string().optional(), id: z.string().optional(), label: z.string().optional(), revision: z.union([z.string(), z.number()]).optional(), count: countSchema, percent: z.number().min(0).max(100).optional() }).passthrough()).optional(),
    catalogGaps: z.array(z.object({ key: z.string(), label: z.string().optional(), count: countSchema }).passthrough()).optional(),
  }).passthrough().optional(),
  waves: z.array(z.object({
    id: z.string().min(1), label: z.string().optional(), name: z.string().optional(), status: z.string().optional(),
    percent: z.number().min(0).max(100).optional(), users: countSchema.optional(), userCount: countSchema.optional(),
    startedAt: z.string().nullable().optional(), completedAt: z.string().nullable().optional(),
    exceptions: countSchema.optional(),
  }).passthrough()).optional(),
  exceptions: z.array(z.object({
    id: z.string().min(1), code: z.string().optional(), severity: z.string().optional(), status: z.string().optional(),
    count: countSchema.optional(), message: z.string().optional(), exampleRecovery: z.string().optional(),
  }).passthrough()).optional(),
  checkpoints: z.array(z.object({
    id: z.string().min(1), label: z.string().optional(), status: z.string().optional(),
    watermark: z.string().optional(), acceptedCount: countSchema.optional(), reconciledAt: z.string().nullable().optional(),
  }).passthrough()).optional(),
  cohorts: z.array(simulationCohortSchema).optional(),
}).passthrough();

const catalogOptionSchema = z.object({
  commercialTemplateId: z.string().min(1),
  commercialRevisionId: z.string().min(1),
  stableKey: z.string().min(1),
  revision: z.number().int().positive(),
  lifecycleStatus: z.enum(["active", "quarantined"]),
  marketScope: z.enum(["global", "source_market_only", "unknown"]),
  targetMappingStatus: z.enum(["verified", "missing", "quarantined", "unknown"]),
  sourceIllustrationOnly: z.boolean(),
}).passthrough();
const catalogResponseSchema = z.object({
  options: z.array(catalogOptionSchema),
  readOnly: z.boolean(),
  note: z.string().optional(),
}).passthrough();
type SimulationStatus = z.infer<typeof statusSchema>;
type ProjectSummaryProject = { id: string; name: string; seedKey?: string | null };
type Distribution = { key?: string; id?: string; label?: string; count: number; percent?: number };
type ExplorerScope = "user" | "account" | "line";

export function isInitialSimulationProject(project: { seedKey?: string | null }) {
  return typeof project.seedKey === "string" && (initialSimulationSeedKeys as readonly string[]).includes(project.seedKey);
}

export function simulationStatusQueryKey(projectId: string) {
  return [API, "projects", projectId, "simulation"] as const;
}

export function simulationMembersQueryKey(projectId: string, scope: ExplorerScope) {
  return [API, "projects", projectId, "simulation", "members", scope] as const;
}

export function simulationStartRealRequest(projectId: string, runId: string, expectedFence: number, typedProjectId: string) {
  return {
    endpoint: `${API}/projects/${encodeURIComponent(projectId)}/simulation/start-real`,
    body: {
      confirmation: SIMULATION_CONFIRMATION,
      confirmProjectId: typedProjectId,
      expectedFence,
      runId,
    },
  } as const;
}

function parseStatus(value: unknown): SimulationStatus {
  const parsed = statusSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Simulation API returned an invalid status payload: ${parsed.error.issues[0]?.message || "unknown schema error"}`);
  }
  return parsed.data;
}

function parseCatalog(value: unknown) {
  const parsed = catalogResponseSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Simulation catalog API returned an invalid payload: ${parsed.error.issues[0]?.message || "unknown schema error"}`);
  }
  return parsed.data;
}

function parseServerCapacity(value: unknown) {
  const parsed = serverCapacitySchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Simulation capacity API returned an invalid payload: ${parsed.error.issues[0]?.message || "unknown schema error"}`);
  }
  return parsed.data;
}

function messageFrom(error: unknown) {
  return error instanceof Error ? error.message : "Simulation request failed.";
}

function numberLabel(value: number | null | undefined) {
  return value === null || value === undefined ? "Not reported" : value.toLocaleString();
}

function dateLabel(value: string | null | undefined) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString();
}

function statusVariant(status: string | undefined) {
  if (status === "complete" || status === "completed" || status === "reconciled" || status === "pass") return "default" as const;
  if (status === "failed" || status === "blocked" || status === "held" || status === "clearing") return "destructive" as const;
  return "secondary" as const;
}

function targetCounts(status: SimulationStatus) {
  if (status.target) return status.target;
  const run = status.activeRun;
  if (run && run.targetUsers !== undefined && run.targetAccounts !== undefined && run.targetLines !== undefined) {
    return { users: run.targetUsers, accounts: run.targetAccounts, lines: run.targetLines };
  }
  return null;
}

function generatedCounts(status: SimulationStatus) {
  if (status.generated) return status.generated;
  if (status.counts) return status.counts;
  if (status.activeRun) {
    return {
      users: status.activeRun.generatedUsers,
      accounts: status.activeRun.generatedAccounts,
      lines: status.activeRun.generatedLines,
    };
  }
  return null;
}

function DistributionBars({ title, values, total }: { title: string; values?: Distribution[]; total?: number | null }) {
  if (!values) {
    return <Card><CardHeader><CardTitle className="text-base">{title}</CardTitle><CardDescription>Not reported by the simulation status API.</CardDescription></CardHeader></Card>;
  }
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle className="text-base">{title}</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {values.length === 0 ? <p className="text-sm text-muted-foreground">No distribution rows were returned.</p> : values.map((item, index) => {
          const itemKey = item.key || item.id || item.label || `distribution-row-${index}`;
          const percent = item.percent ?? (total ? (item.count / total) * 100 : null);
          return (
            <div key={`${itemKey}-${index}`}>
              <div className="mb-1 flex justify-between gap-2 text-sm"><span>{item.label || item.key || item.id || "Unidentified distribution row"}</span><span className="font-medium">{numberLabel(item.count)}{percent === null ? "" : ` · ${percent.toFixed(1)}%`}</span></div>
              {percent !== null && <Progress value={Math.min(100, Math.max(0, percent))} aria-label={`${item.label || item.key || item.id || "Unidentified"} distribution`} />}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function CountCards({ status }: { status: SimulationStatus }) {
  const target = targetCounts(status);
  const generated = generatedCounts(status);
  const cards = [
    ["Users", target?.users, generated?.users],
    ["Accounts", target?.accounts, generated?.accounts],
    ["Lines", target?.lines, generated?.lines],
  ] as const;
  return (
    <div className="grid gap-3 md:grid-cols-3" data-testid="migration-simulation-counts">
      {cards.map(([label, expected, actual]) => (
        <Card key={label}>
          <CardHeader className="pb-2"><CardDescription>{label}</CardDescription><CardTitle className="text-2xl">{numberLabel(expected)}</CardTitle></CardHeader>
          <CardContent><p className="text-xs text-muted-foreground">Generated: <span className="font-medium text-foreground">{numberLabel(actual)}</span></p></CardContent>
        </Card>
      ))}
    </div>
  );
}

function ProgressBreakdown({ status }: { status: SimulationStatus }) {
  const values = status.progress;
  if (!values) {
    return <Card><CardHeader><CardTitle className="text-base">Scenario progress</CardTitle><CardDescription>Not reported by the simulation status API.</CardDescription></CardHeader></Card>;
  }
  const rows: Distribution[] = Array.isArray(values)
    ? values
    : Object.entries(values).map(([key, count]) => ({ key, count }));
  const total = targetCounts(status)?.users ?? generatedCounts(status)?.users ?? null;
  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Gauge className="h-4 w-4" />Scenario progress</CardTitle><CardDescription>Scenario states are synthetic planning outcomes, not carrier or provider results.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        {rows.map((row) => {
          const percent = row.percent ?? (total ? row.count / total * 100 : null);
          const rowKey = row.key || row.label || "unidentified-progress-row";
          return <div key={`${rowKey}-${row.count}`}><div className="mb-1 flex justify-between text-sm"><span>{row.label || row.key?.replaceAll("_", " ") || "Unidentified progress row"}</span><span>{numberLabel(row.count)}{percent === null ? "" : ` · ${percent.toFixed(1)}%`}</span></div>{percent !== null && <Progress value={Math.min(100, Math.max(0, percent))} />}</div>;
        })}
      </CardContent>
    </Card>
  );
}

function SimulationOverview({ status }: { status: SimulationStatus }) {
  const target = targetCounts(status);
  const generated = generatedCounts(status);
  const distributions = status.distributions;
  return (
    <div className="space-y-4">
      <CountCards status={status} />
      <Alert className="border-amber-300 bg-amber-50/50 dark:bg-amber-950/15">
        <ShieldAlert className="h-4 w-4" />
        <AlertTitle>Isolated synthetic source population</AlertTitle>
        <AlertDescription>
          This status is project-scoped and synthetic-only. It does not create a subscriber, login, service, order, provider outcome, approval, or migration authorization.
          {status.liveWritesEnabled ? " The API reported an unexpected live-write flag; generation controls remain blocked." : " Live writes are disabled."}
        </AlertDescription>
      </Alert>
      <div className="grid gap-4 lg:grid-cols-2">
        <ProgressBreakdown status={status} />
        <Card>
          <CardHeader><CardTitle className="text-base">Run identity and reconciliation</CardTitle><CardDescription>Target and generated counts remain separate until the server reports reconciliation.</CardDescription></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>Project: <span className="font-mono text-xs">{status.projectId}</span></p>
            <p>Generation fence: <span className="font-mono text-xs">{status.fence}</span></p>
            <p>Execution mode: <Badge variant={status.executionMode === "simulation" ? "secondary" : "outline"}>{status.executionMode}</Badge></p>
            {status.activeRun ? <><p>Run: <span className="font-mono text-xs">{status.activeRun.id}</span></p><p>State: <Badge variant={statusVariant(status.activeRun.state)}>{status.activeRun.state.replaceAll("_", " ")}</Badge></p><p>Scenario: {status.activeRun.scenarioVersion}</p><p>Canonical boundary: {status.activeRun.canonicalBoundaryState.replaceAll("_", " ")}</p><p>Canonical ingestion: {status.activeRun.canonicalIngestionJobId || "Not attached"}</p></> : <p className="rounded-md border border-dashed p-3 text-muted-foreground">No active synthetic run exists. The page intentionally does not display fabricated population counts.</p>}
            {target && generated && <p className="border-t pt-2 text-xs text-muted-foreground">Reconciliation view: {numberLabel(generated.users)} of {numberLabel(target.users)} users generated; the active run must report its own completed/reconciled boundary.</p>}
          </CardContent>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <DistributionBars title="Segments" values={distributions?.segments} total={target?.users} />
        <DistributionBars title="Lifecycle" values={distributions?.lifecycles} total={target?.users} />
        <DistributionBars title="Line types" values={distributions?.lineTypes} total={target?.lines} />
        <DistributionBars title="Catalog plan mix" values={distributions?.plans} total={target?.users} />
      </div>
      {distributions?.catalogGaps ? <Card><CardHeader><CardTitle className="text-base">Catalog gaps</CardTitle><CardDescription>Missing mappings remain explicit; this view never turns source plans into BOSS/Kloudville approvals.</CardDescription></CardHeader><CardContent><div className="space-y-2 text-sm">{distributions.catalogGaps.length === 0 ? <p className="text-muted-foreground">No catalog gaps were reported.</p> : distributions.catalogGaps.map((gap) => <div key={gap.key} className="flex justify-between gap-3 rounded border p-2"><span>{gap.label || gap.key}</span><Badge variant="destructive">{numberLabel(gap.count)}</Badge></div>)}</div></CardContent></Card> : null}
    </div>
  );
}

function RunTimeline({ status }: { status: SimulationStatus }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Waves className="h-4 w-4" />Synthetic waves</CardTitle><CardDescription>Wave history is illustrative scenario state, never provider confirmation.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {!status.waves ? <p className="text-sm text-muted-foreground">Not reported by the simulation status API.</p> : status.waves.length === 0 ? <p className="text-sm text-muted-foreground">No synthetic waves have been reported for this run.</p> : status.waves.map((wave) => <div key={wave.id} className="rounded-md border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">{wave.label || wave.name || wave.id}</p><Badge variant={statusVariant(wave.status)}>{wave.status || "not reported"}</Badge></div><p className="mt-1 text-xs text-muted-foreground">Users: {numberLabel(wave.users ?? wave.userCount)}{wave.percent === undefined ? "" : ` · ${wave.percent}%`} · exceptions: {numberLabel(wave.exceptions)}</p><p className="mt-1 text-xs text-muted-foreground">Started: {dateLabel(wave.startedAt)} · completed: {dateLabel(wave.completedAt)}</p></div>)}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><CircleAlert className="h-4 w-4" />Exceptions and recovery examples</CardTitle><CardDescription>Exceptions remain visible and are not blindly retried by this page.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {!status.exceptions ? <p className="text-sm text-muted-foreground">Not reported by the simulation status API.</p> : status.exceptions.length === 0 ? <p className="text-sm text-muted-foreground">No simulation exceptions have been reported.</p> : status.exceptions.map((exception) => <div key={exception.id} className="rounded-md border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">{exception.code || exception.id}</p><Badge variant={statusVariant(exception.status || exception.severity)}>{exception.status || exception.severity || "not reported"}</Badge></div><p className="mt-1 text-xs text-muted-foreground">{exception.message || "No message was reported."} · count {numberLabel(exception.count)}</p>{exception.exampleRecovery && <p className="mt-1 text-xs text-muted-foreground">Recovery example: {exception.exampleRecovery}</p>}</div>)}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Completed checkpoints</CardTitle><CardDescription>Only server-reported, reconciled watermarks are shown.</CardDescription></CardHeader>
        <CardContent className="space-y-2">
          {!status.checkpoints ? <p className="text-sm text-muted-foreground">Not reported by the simulation status API.</p> : status.checkpoints.length === 0 ? <p className="text-sm text-muted-foreground">No checkpoints have been reported.</p> : status.checkpoints.map((checkpoint) => <div key={checkpoint.id} className="rounded-md border p-3 text-sm"><div className="flex justify-between gap-2"><span>{checkpoint.label || checkpoint.id}</span><Badge variant={statusVariant(checkpoint.status)}>{checkpoint.status || "not reported"}</Badge></div><p className="mt-1 text-xs text-muted-foreground">Watermark: {checkpoint.watermark || "Not reported"} · accepted: {numberLabel(checkpoint.acceptedCount)} · reconciled: {dateLabel(checkpoint.reconciledAt)}</p></div>)}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-base">Migration cohorts</CardTitle><CardDescription>Only cohorts with an explicit server-reported simulation summary are presented as simulation evidence. Owner-authored cohorts without that marker remain unclassified.</CardDescription></CardHeader>
        <CardContent className="space-y-2">
          {!status.cohorts ? <p className="text-sm text-muted-foreground">Not reported by the simulation status API.</p> : status.cohorts.length === 0 ? <p className="text-sm text-muted-foreground">No migration cohorts have been reported.</p> : status.cohorts.map((cohort) => {
            const summary = cohort.simulationSummary;
            const controlledKey = summary?.cohortKey || summary?.key || cohort.cohortKey || cohort.dimension || cohort.key;
            return <div key={cohort.id} className="rounded-md border p-3 text-sm"><div className="flex justify-between gap-2"><span className="font-medium">{cohort.name}</span><Badge variant={statusVariant(cohort.status)}>{cohort.status}</Badge></div>{summary ? <><p className="mt-1 text-xs text-muted-foreground">{controlledKey ? `Controlled cohort ${controlledKey} · ` : ""}Simulation summary · source watermark {summary.sourceWatermark}</p><p className="mt-1 text-xs text-muted-foreground">Eligible {numberLabel(summary.eligible)} · blocked {numberLabel(summary.blocked)} · unknown {numberLabel(summary.unknown)} · total {numberLabel(summary.total)} · calculated {dateLabel(summary.calculatedAt)}</p></> : <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Simulation summary pending. This Owner-authored cohort has no marked simulation summary, so no simulation cohort counts are claimed.</p>}</div>;
          })}
        </CardContent>
      </Card>
    </div>
  );
}

function Explorer({ projectId, status }: { projectId: string; status: SimulationStatus }) {
  const [scope, setScope] = useState<ExplorerScope>("user");
  const query = useInfiniteQuery({
    queryKey: simulationMembersQueryKey(projectId, scope),
    initialPageParam: null as string | null,
    enabled: Boolean(status.activeRun),
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ scope, limit: "50" });
      if (pageParam) params.set("after", pageParam);
      const response = await fetch(`${API}/projects/${encodeURIComponent(projectId)}/simulation/members?${params.toString()}`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      const body: unknown = await response.json();
      const parsed = z.object({
        data: z.array(z.record(z.string(), z.unknown())),
        nextCursor: z.union([z.string(), z.number()]).nullable().optional(),
      }).passthrough().safeParse(body);
      if (!parsed.success) throw new Error(`Simulation explorer returned an invalid payload: ${parsed.error.issues[0]?.message || "unknown schema error"}`);
      return parsed.data;
    },
    getNextPageParam: (page) => page.nextCursor === null || page.nextCursor === undefined ? undefined : String(page.nextCursor),
  });
  const records = query.data?.pages.flatMap((page) => page.data) ?? [];
  const keys = useMemo(() => {
    const known = new Set<string>();
    for (const record of records) for (const key of Object.keys(record)) known.add(key);
    return Array.from(known).slice(0, 8);
  }, [records]);
  return (
    <Card data-testid="migration-simulation-explorer">
      <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Users className="h-4 w-4" />Keyset source explorer</CardTitle><CardDescription>Read-only synthetic source records. Scope changes reset the cursor; no search query or subscriber credential is accepted.</CardDescription></CardHeader>
      <CardContent className="space-y-3">
        {!status.activeRun ? <p className="text-sm text-muted-foreground">No active synthetic run is available for inspection.</p> : <><div className="flex flex-wrap items-end justify-between gap-3"><div><Label htmlFor={`simulation-scope-${projectId}`}>Addressable scope</Label><Select value={scope} onValueChange={(value) => setScope(value as ExplorerScope)}><SelectTrigger id={`simulation-scope-${projectId}`} className="mt-1 w-40"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="user">User</SelectItem><SelectItem value="account">Account</SelectItem><SelectItem value="line">Line</SelectItem></SelectContent></Select></div><p className="text-xs text-muted-foreground">Run {status.activeRun.id}</p></div>{query.error && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Explorer unavailable</AlertTitle><AlertDescription>{messageFrom(query.error)}</AlertDescription></Alert>}{query.isLoading ? <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div> : records.length === 0 ? <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">The API returned no records for this scope.</p> : <div className="overflow-x-auto"><Table><TableHeader><TableRow>{keys.map((key) => <TableHead key={key}>{key}</TableHead>)}</TableRow></TableHeader><TableBody>{records.map((record, index) => <TableRow key={`${String(record.cursor || record.id || index)}-${index}`}>{keys.map((key) => <TableCell key={key} className="max-w-64 truncate text-xs">{typeof record[key] === "object" ? JSON.stringify(record[key]) : String(record[key] ?? "Not recorded")}</TableCell>)}</TableRow>)}</TableBody></Table></div>}{query.hasNextPage && <Button variant="outline" className="w-full" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>{query.isFetchingNextPage ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ChevronDown className="mr-1.5 h-4 w-4" />}Load next bounded page</Button>}</>}
      </CardContent>
    </Card>
  );
}

function GenerationControls({ projectId, status }: { projectId: string; status: SimulationStatus }) {
  const { toast } = useToast();
  const [capacityConfirmed, setCapacityConfirmed] = useState(false);
  const [selectedRevisionIds, setSelectedRevisionIds] = useState<string[]>([]);
  const catalog = useQuery({
    queryKey: [API, "projects", projectId, "simulation", "catalog-options"],
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${encodeURIComponent(projectId)}/simulation/catalog-options`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return parseCatalog(await response.json());
    },
  });
  const capacity = useQuery({
    queryKey: [API, "projects", projectId, "simulation", "capacity"],
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${encodeURIComponent(projectId)}/simulation/capacity`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return parseServerCapacity(await response.json());
    },
  });
  const generate = useMutation({
    mutationFn: async () => {
      if (!capacityConfirmed) throw new Error("Confirm the server-reported database quota before generation.");
      if (!capacity.data || capacity.data.source !== "server_quota" || capacity.data.usableQuotaHeadroomBytes === null) throw new Error("Server-measured database quota is unavailable; generation remains blocked.");
      if (!selectedRevisionIds.length) throw new Error("Select at least one current catalog revision before generation.");
      const response = await apiRequest("POST", `${API}/projects/${projectId}/simulation/generate`, {
        scenarioVersion: simulationScenarioVersion,
        capacityConfirmed: true,
        catalogRevisionIds: selectedRevisionIds,
      });
      return response.json();
    },
    onSuccess: (result: unknown) => {
      toast({ title: "Synthetic generation queued", description: "The server owns target counts and will resume bounded generation from its durable checkpoint." });
      queryClient.invalidateQueries({ queryKey: simulationStatusQueryKey(projectId) });
      queryClient.invalidateQueries({ queryKey: [API, "projects", projectId] });
      if (result && typeof result === "object" && "runId" in result) {
        // The run identifier is intentionally only displayed by the status API.
      }
    },
    onError: (error) => toast({ title: "Generation was not queued", description: messageFrom(error), variant: "destructive" }),
  });
  const resume = useMutation({
    mutationFn: async () => {
      if (!status.activeRun) throw new Error("No active simulation run is available to resume.");
      const response = await apiRequest("POST", `${API}/projects/${projectId}/simulation/resume`, { expectedFence: status.fence });
      return response.json();
    },
    onSuccess: () => {
      toast({ title: "Synthetic generation resumed", description: "The server requeued the durable checkpoint without reseeding prior records." });
      queryClient.invalidateQueries({ queryKey: simulationStatusQueryKey(projectId) });
    },
    onError: (error) => toast({ title: "Generation could not resume", description: messageFrom(error), variant: "destructive" }),
  });
  const canGenerate = status.executionMode === "simulation" && !status.activeRun;
  const canResume = status.executionMode === "simulation" && !!status.activeRun &&
    ["queued", "running", "partial", "failed"].includes(status.activeRun.state);
  return (
    <Card>
      <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Play className="h-4 w-4" />Generate or resume synthetic population</CardTitle><CardDescription>Counts are fixed by the server’s allowlisted seed. Capacity is measured by the server quota endpoint; this form only confirms that result and read-only catalog provenance.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        {catalog.error && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Catalog choices unavailable</AlertTitle><AlertDescription>{messageFrom(catalog.error)}</AlertDescription></Alert>}
        {capacity.isLoading ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Measuring server database quota…</div> : capacity.error ? <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Server capacity unavailable</AlertTitle><AlertDescription>{messageFrom(capacity.error)} Generation remains blocked; an Owner cannot invent a capacity measurement.</AlertDescription></Alert> : capacity.data && <div className="rounded-md border bg-muted/30 p-3 text-sm"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">Server quota measurement</p><Badge variant={capacity.data.source === "server_quota" ? "secondary" : "destructive"}>{capacity.data.source.replaceAll("_", " ")}</Badge></div><p className="mt-1 text-xs text-muted-foreground">Quota: {numberLabel(capacity.data.quotaBytes)} bytes · database: {numberLabel(capacity.data.databaseBytes)} bytes · reserved: {numberLabel(capacity.data.reserveBytes)} bytes · usable headroom: {numberLabel(capacity.data.usableQuotaHeadroomBytes)} bytes</p><p className="mt-1 text-xs text-muted-foreground">{capacity.data.note}</p>{capacity.data.isOsFreeSpace === false && <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">This is database quota headroom, not OS/free-disk space.</p>}</div>}
        <div><Label>Read-only catalog revisions</Label>{catalog.isLoading ? <Loader2 className="mt-2 h-4 w-4 animate-spin" /> : catalog.data?.options.length === 0 ? <p className="mt-2 rounded border border-dashed p-3 text-sm text-muted-foreground">No eligible catalog revisions were returned. Generation stays blocked; no plan is fabricated.</p> : <div className="mt-2 grid gap-2 md:grid-cols-2">{catalog.data?.options.map((option) => <label key={option.commercialRevisionId} className="flex cursor-pointer items-start gap-2 rounded-md border p-3 text-sm has-[:checked]:border-primary"><input type="checkbox" checked={selectedRevisionIds.includes(option.commercialRevisionId)} onChange={(event) => setSelectedRevisionIds((ids) => event.target.checked ? [...ids, option.commercialRevisionId] : ids.filter((id) => id !== option.commercialRevisionId))} /><span><span className="block font-medium">{option.stableKey} · rev {option.revision}</span><span className="block text-xs text-muted-foreground">Lifecycle {option.lifecycleStatus} · target mapping {option.targetMappingStatus} · {option.sourceIllustrationOnly ? "source illustration only" : "source provenance only"}</span></span></label>)}</div>}</div>
        <label className="flex items-start gap-2 rounded-md border p-3 text-sm"><input type="checkbox" checked={capacityConfirmed} onChange={(event) => setCapacityConfirmed(event.target.checked)} disabled={!capacity.data || capacity.data.source !== "server_quota" || capacity.data.usableQuotaHeadroomBytes === null} /><span><span className="block font-medium">I confirm the server-reported quota measurement for this exact database context.</span><span className="block text-xs text-muted-foreground">No client-entered capacity value is accepted.</span></span></label>
        <div className="flex flex-wrap items-center gap-2"><Button onClick={() => generate.mutate()} disabled={!canGenerate || !capacityConfirmed || !selectedRevisionIds.length || generate.isPending || catalog.isLoading || capacity.isLoading}><Play className="mr-1.5 h-4 w-4" />{generate.isPending ? "Queueing…" : "Start generation"}</Button><Button variant="outline" onClick={() => resume.mutate()} disabled={!canResume || resume.isPending}><RefreshCw className={`mr-1.5 h-4 w-4 ${resume.isPending ? "animate-spin" : ""}`} />{resume.isPending ? "Resuming…" : "Resume checkpoint"}</Button>{status.activeRun && <p className="text-xs text-muted-foreground">Run {status.activeRun.id} is {status.activeRun.state}; resume uses fence {status.fence}.</p>}</div>
        {!canGenerate && !canResume && status.activeRun && <p className="text-xs text-amber-700 dark:text-amber-300">This run is {status.activeRun.state}; generation controls are blocked until the status API reports a resumable state.</p>}
      </CardContent>
    </Card>
  );
}

function ClearSimulationControl({ projectId, status }: { projectId: string; status: SimulationStatus }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [typedProjectId, setTypedProjectId] = useState("");
  const clear = useMutation({
    mutationFn: async () => {
      if (typedProjectId.trim() !== projectId) throw new Error("Type the selected project ID exactly to confirm this boundary.");
      if (!status.activeRun) throw new Error("No active simulation run is available for this boundary.");
      const request = simulationStartRealRequest(projectId, status.activeRun.id, status.fence, typedProjectId.trim());
      const response = await apiRequest("POST", request.endpoint, request.body);
      return response.json();
    },
    onSuccess: () => {
      toast({ title: "Clean real boundary requested", description: "Synthetic source data is being cleared by the fenced worker; the retained archive is summary-only." });
      setOpen(false);
      setTypedProjectId("");
      queryClient.invalidateQueries({ queryKey: simulationStatusQueryKey(projectId) });
      queryClient.invalidateQueries({ queryKey: [API, "projects", projectId] });
    },
    onError: (error) => toast({ title: "Real boundary was not started", description: messageFrom(error), variant: "destructive" }),
  });
  const disabled = status.executionMode !== "simulation" || !status.activeRun || clear.isPending;
  return (
    <>
      <Card className="border-amber-300">
        <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Trash2 className="h-4 w-4" />Clear simulation and start real boundary</CardTitle><CardDescription>This is not a live migration start. It fences synthetic writes, clears project-scoped source data, retains only an immutable summary archive, and asks the server to establish a clean real boundary.</CardDescription></CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3"><Button variant="destructive" onClick={() => setOpen(true)} disabled={disabled}><Trash2 className="mr-1.5 h-4 w-4" />Clear simulation / start real boundary</Button>{status.executionMode === "real" ? <Badge variant="outline">Real boundary already selected</Badge> : !status.activeRun ? <span className="text-xs text-muted-foreground">No active synthetic run is available to clear.</span> : <span className="text-xs text-muted-foreground">Bound to run {status.activeRun.id}; fence {status.fence}.</span>}</CardContent>
      </Card>
      <AlertDialog open={open} onOpenChange={(next) => { if (!next && !clear.isPending) { setOpen(false); setTypedProjectId(""); } }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Confirm project-specific simulation clear</AlertDialogTitle><AlertDialogDescription>This irreversible control removes the synthetic users, accounts, lines, waves, exceptions, and mutable progress for this project only. It does not carry a watermark or approval into real migration. Type the selected project ID to bind the request.</AlertDialogDescription></AlertDialogHeader>
          <div className="space-y-2"><Label htmlFor={`confirm-project-${projectId}`}>Project ID</Label><Input id={`confirm-project-${projectId}`} value={typedProjectId} onChange={(event) => setTypedProjectId(event.target.value)} placeholder={projectId} autoComplete="off" /><p className="text-xs text-muted-foreground">Run binding: {status.activeRun?.id || "none"} · expected fence: {status.fence}</p></div>
          <AlertDialogFooter><AlertDialogCancel disabled={clear.isPending}>Cancel</AlertDialogCancel><AlertDialogAction onClick={(event) => { event.preventDefault(); clear.mutate(); }} disabled={typedProjectId.trim() !== projectId || clear.isPending}>{clear.isPending ? "Requesting…" : "Confirm clear and start real boundary"}</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function MigrationSimulation({ projectId, projectName }: { projectId: string; projectName?: string }) {
  const status = useQuery({
    queryKey: simulationStatusQueryKey(projectId),
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${encodeURIComponent(projectId)}/simulation`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return parseStatus(await response.json());
    },
    enabled: Boolean(projectId),
  });
  return (
    <section className="space-y-5" data-testid={`migration-simulation-${projectId}`}>
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold">Synthetic population simulation{projectName ? ` · ${projectName}` : ""}</h2><p className="text-sm text-muted-foreground">Two initial projects only; generation is durable, resumable, and isolated from subscriber identities and live migration execution.</p></div><Button variant="outline" size="sm" onClick={() => status.refetch()} disabled={status.isFetching}><RefreshCw className={`mr-1.5 h-4 w-4 ${status.isFetching ? "animate-spin" : ""}`} />Refresh simulation</Button></div>
      {status.isLoading && <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>}
      {status.error && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Simulation status unavailable</AlertTitle><AlertDescription>{messageFrom(status.error)} The page will not infer counts or create a local fallback.</AlertDescription></Alert>}
      {status.data && <><SimulationOverview status={status.data} /><div className="grid gap-4 lg:grid-cols-2"><GenerationControls projectId={projectId} status={status.data} /><ClearSimulationControl projectId={projectId} status={status.data} /></div><RunTimeline status={status.data} /><Explorer projectId={projectId} status={status.data} /></>}
    </section>
  );
}

export function MigrationSimulationProjectSummaries({ projects, selectedProjectId, onSelectProject }: { projects: ProjectSummaryProject[]; selectedProjectId: string | null; onSelectProject: (projectId: string) => void }) {
  const statuses = useQueries({
    queries: projects.filter(isInitialSimulationProject).map((project) => ({
      queryKey: simulationStatusQueryKey(project.id),
      queryFn: async () => {
        const response = await fetch(`${API}/projects/${encodeURIComponent(project.id)}/simulation`, { credentials: "include" });
        if (!response.ok) throw new Error(await response.text());
        return parseStatus(await response.json());
      },
      enabled: Boolean(project.id),
    })),
  });
  return (
    <Card data-testid="migration-simulation-project-summaries">
      <CardHeader><CardTitle className="text-base">Initial project simulation status</CardTitle><CardDescription>Quick summaries come from each project’s status endpoint. A missing or unseeded run is shown explicitly.</CardDescription></CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2">
        {projects.filter(isInitialSimulationProject).map((project, index) => {
          const result = statuses[index];
          const data = result.data;
          const generated = data && generatedCounts(data);
          const target = data && targetCounts(data);
          return <button key={project.id} type="button" onClick={() => onSelectProject(project.id)} className={`rounded-md border p-3 text-left transition-colors hover:bg-muted/50 ${selectedProjectId === project.id ? "border-primary" : ""}`} data-testid={`migration-simulation-summary-${project.id}`}><div className="flex items-center justify-between gap-2"><span className="font-medium">{project.name}</span>{result.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : result.error ? <Badge variant="destructive">Unavailable</Badge> : <Badge variant={data?.executionMode === "real" ? "outline" : "secondary"}>{data?.activeRun?.state || (data?.executionMode === "real" ? "real boundary" : "unseeded")}</Badge>}</div><p className="mt-2 text-xs text-muted-foreground">{result.error ? messageFrom(result.error) : data?.activeRun ? `Users ${numberLabel(generated?.users)} generated of ${numberLabel(target?.users)} target · accounts ${numberLabel(generated?.accounts)} · lines ${numberLabel(generated?.lines)}` : "No active synthetic run exists; population counts are not inferred."}</p></button>;
        })}
      </CardContent>
    </Card>
  );
}
