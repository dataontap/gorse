import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  CircleAlert,
  ClipboardCheck,
  Loader2,
  RefreshCw,
  RotateCw,
  ShieldCheck,
} from "lucide-react";
import { Link } from "wouter";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";

type StatusCount = Partial<Record<"acknowledged" | "confirmed" | "partial" | "failed", number>>;
type TargetCounts = StatusCount & { inProgress?: number; latencyMs?: number | null; ageSeconds?: number | null; failures?: number | null };

export interface CatalogFulfillmentTemplate {
  id?: string;
  templateId?: string;
  name?: string;
  templateName?: string;
  commercialTemplateName?: string;
  commercialRevisionId?: string;
  technicalRevisionId?: string | null;
  readiness?: string;
  blockers?: string[];
  fulfillment?: TargetCounts & { operations?: Record<string, TargetCounts> };
  parent?: TargetCounts;
  boss?: TargetCounts;
  ocs?: TargetCounts;
  hss?: TargetCounts;
  targets?: { boss?: TargetCounts; ocs?: TargetCounts; hss?: TargetCounts };
  failures?: number | null;
  drift?: number | string | boolean | null;
  rolloutEligible?: boolean | null;
  rollout?: { eligible?: boolean | null; reason?: string | null };
  links?: { mapping?: string; lineage?: string; rollout?: string };
}

export interface CatalogFulfillmentObservation {
  id: string;
  severity?: string;
  code?: string;
  message?: string;
  status?: string;
  acknowledged?: boolean;
  entityType?: string;
  internalEntityId?: string | null;
  details?: unknown;
  fulfillmentOrderId?: string | null;
  operationId?: string | null;
  retryEligible?: boolean;
  repollEligible?: boolean;
  manualResolutionEligible?: boolean;
}

export interface CatalogFulfillmentDiagnostics {
  generatedAt: string;
  readiness?: string | {
    status?: string; ready?: number; blocked?: number; total?: number; blockers?: number;
  };
  rollout?: Array<{
    eligible?: boolean | null; enabled?: boolean | null; stage?: string | null; reason?: string | null;
    blockers?: string[]; measurements?: { catalogFreshnessSeconds?: number | null; callbackLagP95Ms?: number | null; orderSuccessPercent?: number | null };
  }> | {
    eligible?: boolean | null;
    enabled?: boolean | null;
    stage?: string | null;
    reason?: string | null;
    blockers?: string[];
    measurements?: { catalogFreshnessSeconds?: number | null; callbackLagP95Ms?: number | null; orderSuccessPercent?: number | null };
  };
  templates?: CatalogFulfillmentTemplate[];
  observations?: CatalogFulfillmentObservation[];
  lineageCoverage?: {
    assignments?: number;
    evidenced?: number;
    coverageGaps?: number;
    total?: number;
    covered?: number;
    missing?: number;
    percent?: number | null;
  };
}

type Brand = { id: string; name?: string | null };
type ActionTarget =
  | { kind: "acknowledge"; observation: CatalogFulfillmentObservation }
  | { kind: "manual"; fulfillmentOrderId: string };

const diagnosticKey = "/api/admin/boss/catalog-fulfillment/diagnostics";

function number(value?: number | null) {
  return value == null ? "—" : value.toLocaleString();
}

function duration(seconds?: number | null) {
  if (seconds == null) return "—";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${Math.round(seconds / 3600)}h`;
}

function statusTone(value?: string | boolean | null) {
  if (value === true || value === "confirmed" || value === "ready" || value === "healthy") return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200";
  if (value === false || value === "failed" || value === "blocked" || value === "drifted") return "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200";
  return "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200";
}

function readinessStatus(readiness: CatalogFulfillmentDiagnostics["readiness"]) {
  return typeof readiness === "string" ? readiness : readiness?.status ?? "not reported";
}

function rolloutGates(rollout: CatalogFulfillmentDiagnostics["rollout"]) {
  return Array.isArray(rollout) ? rollout : rollout ? [rollout] : [];
}

function FunnelCell({ title, counts }: { title: string; counts?: TargetCounts }) {
  return (
    <div className="min-w-[10rem] rounded-md border bg-muted/20 p-3">
      <p className="font-medium">{title}</p>
      <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>Acknowledged <strong className="text-foreground">{number(counts?.acknowledged)}</strong></span>
        <span>Confirmed <strong className="text-foreground">{number(counts?.confirmed)}</strong></span>
        <span>Partial <strong className="text-foreground">{number(counts?.partial)}</strong></span>
        <span>Failed <strong className="text-foreground">{number(counts?.failed)}</strong></span>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Lag {counts?.latencyMs == null ? "—" : `${counts.latencyMs.toLocaleString()}ms`} · age {duration(counts?.ageSeconds)}
      </p>
    </div>
  );
}

async function request(path: string, method: "POST", body?: unknown) {
  const response = await fetch(path, {
    method,
    credentials: "include",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? "The safe remediation request was rejected.");
  return data;
}

export function CatalogFulfillmentPanel() {
  const { toast } = useToast();
  const [brandId, setBrandId] = useState("");
  const [environment, setEnvironment] = useState<"staging" | "production">("staging");
  const [actionTarget, setActionTarget] = useState<ActionTarget | null>(null);
  const [note, setNote] = useState("");
  const brands = useQuery<Brand[]>({
    queryKey: ["/api/admin/brands"],
    queryFn: async () => {
      const response = await fetch("/api/admin/brands", { credentials: "include" });
      if (!response.ok) throw new Error("Brands are unavailable.");
      return response.json();
    },
    retry: false,
  });
  useEffect(() => {
    if (!brandId && brands.data?.[0]?.id) setBrandId(brands.data[0].id);
  }, [brandId, brands.data]);
  const diagnostics = useQuery<CatalogFulfillmentDiagnostics>({
    queryKey: [diagnosticKey, brandId, environment],
    queryFn: async () => {
      const params = new URLSearchParams({ brandId, environment });
      const response = await fetch(`${diagnosticKey}?${params.toString()}`, { credentials: "include" });
      if (!response.ok) throw new Error("Catalog fulfillment diagnostics are unavailable.");
      return response.json();
    },
    enabled: Boolean(brandId),
    refetchInterval: 60_000,
    retry: false,
  });
  const refreshDiagnostics = useMutation({
    mutationFn: () => request("/api/admin/boss/catalog-fulfillment/diagnostics/refresh", "POST", { brandId, environment }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [diagnosticKey] });
      toast({ title: "Fulfillment diagnostics refreshed" });
    },
    onError: (error: Error) => toast({ title: "Unable to refresh diagnostics", description: error.message, variant: "destructive" }),
  });
  const refreshCatalog = useMutation({
    mutationFn: () => request("/api/admin/boss/catalog-fulfillment/catalog/refresh", "POST", { brandId, environment }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [diagnosticKey] });
      toast({ title: "Catalog source refreshed", description: "No mappings were changed." });
    },
    onError: (error: Error) => toast({ title: "Catalog refresh unavailable", description: error.message, variant: "destructive" }),
  });
  const repoll = useMutation({
    mutationFn: (fulfillmentOrderId: string) => request(`/api/admin/boss/catalog-fulfillment/orders/${fulfillmentOrderId}/poll`, "POST", { brandId, environment }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [diagnosticKey] });
      toast({ title: "Order re-polled", description: "The existing external operation was read; nothing was resent." });
    },
    onError: (error: Error) => toast({ title: "Re-poll rejected", description: error.message, variant: "destructive" }),
  });
  const retry = useMutation({
    mutationFn: ({ fulfillmentOrderId, operationId }: { fulfillmentOrderId: string; operationId: string }) =>
      request(`/api/admin/boss/catalog-fulfillment/orders/${fulfillmentOrderId}/retry`, "POST", { brandId, environment, operationId }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [diagnosticKey] });
      toast({ title: "Safe retry requested", description: "Only the original durable idempotency key can be used." });
    },
    onError: (error: Error) => toast({ title: "Safe retry rejected", description: error.message, variant: "destructive" }),
  });
  const resolution = useMutation({
    mutationFn: async () => {
      if (!actionTarget || note.trim().length < 3) throw new Error("Enter an operator note of at least 3 characters.");
      return actionTarget.kind === "acknowledge"
        ? request(`/api/admin/boss/catalog-fulfillment/observations/${actionTarget.observation.id}/acknowledge`, "POST", { brandId, environment, note: note.trim() })
        : request(`/api/admin/boss/catalog-fulfillment/orders/${actionTarget.fulfillmentOrderId}/manual-resolution`, "POST", { brandId, environment, note: note.trim() });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [diagnosticKey] });
      toast({ title: actionTarget?.kind === "acknowledge" ? "Drift acknowledged" : "Manual resolution marked" });
      setActionTarget(null);
      setNote("");
    },
    onError: (error: Error) => toast({ title: "Resolution was not saved", description: error.message, variant: "destructive" }),
  });

  const data = diagnostics.data;
  const templates = data?.templates ?? [];
  const observations = data?.observations ?? [];
  const canScopedRefresh = Boolean(brandId);
  const gates = rolloutGates(data?.rollout);
  const eligibleGates = gates.filter((gate) => gate.eligible).length;
  const readiness = readinessStatus(data?.readiness);
  const lineagePercent = data?.lineageCoverage?.percent ??
    (data?.lineageCoverage?.assignments
      ? Math.round((Number(data.lineageCoverage.evidenced ?? 0) / data.lineageCoverage.assignments) * 100)
      : null);

  return (
    <Card data-testid="card-catalog-fulfillment">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <ClipboardCheck className="h-5 w-5 text-blue-600" />
          Catalog fulfillment integrity
        </CardTitle>
        <CardDescription>
          Parent and BOSS/OCS/HSS child outcomes are diagnostic only. These controls never enable production traffic or create a new carrier operation.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-3 md:grid-cols-[1fr_10rem_auto]">
          <label className="text-xs text-muted-foreground">Brand scope
            <select className="mt-1 block h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground" value={brandId} onChange={(event) => setBrandId(event.target.value)}>
              {(brands.data ?? []).map((brand) => <option key={brand.id} value={brand.id}>{brand.name ?? brand.id}</option>)}
            </select>
          </label>
          <label className="text-xs text-muted-foreground">Environment
            <select className="mt-1 block h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground" value={environment} onChange={(event) => setEnvironment(event.target.value as "staging" | "production")}>
              <option value="staging">Staging</option>
              <option value="production">Production</option>
            </select>
          </label>
          <div className="flex items-end gap-2">
            <Button variant="outline" size="sm" onClick={() => diagnostics.refetch()} disabled={diagnostics.isFetching}>
              <RefreshCw className={`mr-2 h-4 w-4 ${diagnostics.isFetching ? "animate-spin" : ""}`} /> Refresh view
            </Button>
          </div>
        </div>

        {!brandId ? <div className="flex items-center gap-2 py-5 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Select a brand to load its environment-scoped lineage…</div>
          : diagnostics.isLoading ? <div className="flex items-center gap-2 py-5 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading fulfillment lineage…</div>
          : diagnostics.isError || !data ? <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Fulfillment diagnostics unavailable</AlertTitle><AlertDescription>No fallback data is displayed. Retry when the integrity service is available.</AlertDescription></Alert>
          : <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge className={statusTone(readiness)}>{readiness}</Badge>
              <span className="text-muted-foreground">Generated {new Date(data.generatedAt).toLocaleString()}</span>
              <Badge variant="outline" className={statusTone(gates.length > 0 && eligibleGates === gates.length)}>
                Rollout {gates.length > 0 && eligibleGates === gates.length ? "eligible" : "not eligible"}
              </Badge>
              {gates.length > 0 && <span className="text-xs text-muted-foreground">Eligible gates: {eligibleGates}/{gates.length}</span>}
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-md border p-3"><p className="text-xs text-muted-foreground">Templates</p><p className="text-xl font-semibold">{templates.length}</p></div>
              <div className="rounded-md border p-3"><p className="text-xs text-muted-foreground">Readiness</p><p className="text-xl font-semibold capitalize">{readiness}</p></div>
              <div className="rounded-md border p-3"><p className="text-xs text-muted-foreground">Lineage coverage</p><p className="text-xl font-semibold">{lineagePercent == null ? `${number(data.lineageCoverage?.evidenced ?? data.lineageCoverage?.covered)} / ${number(data.lineageCoverage?.assignments ?? data.lineageCoverage?.total)}` : `${lineagePercent}%`}</p></div>
              <div className="rounded-md border p-3"><p className="text-xs text-muted-foreground">Open observations</p><p className="text-xl font-semibold">{observations.filter((item) => item.status !== "acknowledged" && !item.acknowledged).length}</p></div>
            </div>
            {gates.length > 0 && <div className="grid gap-3 lg:grid-cols-2">
              {gates.map((gate, index) => <div key={`${gate.stage ?? "gate"}-${index}`} className="rounded-md border p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium capitalize">{gate.stage ?? "Rollout gate"}</p>
                  <Badge variant="outline" className={statusTone(gate.eligible)}>{gate.eligible ? "Eligible" : "Blocked"}</Badge>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Catalog age {duration(gate.measurements?.catalogFreshnessSeconds)} · callback P95 {gate.measurements?.callbackLagP95Ms == null ? "—" : `${gate.measurements.callbackLagP95Ms.toLocaleString()}ms`} · terminal success {gate.measurements?.orderSuccessPercent == null ? "—" : `${gate.measurements.orderSuccessPercent}%`}
                </p>
                {gate.blockers?.length ? <p className="mt-2 text-xs text-destructive">Blockers: {gate.blockers.join(", ")}</p> : <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">No rollout blockers reported.</p>}
              </div>)}
            </div>}
            <div className="flex flex-wrap gap-2 rounded-md border bg-muted/20 p-3">
              <Button size="sm" variant="outline" disabled={!canScopedRefresh || refreshDiagnostics.isPending} onClick={() => refreshDiagnostics.mutate()}>
                {refreshDiagnostics.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Run integrity check
              </Button>
              <Button size="sm" variant="outline" disabled={!canScopedRefresh || refreshCatalog.isPending} onClick={() => refreshCatalog.mutate()}>
                {refreshCatalog.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Refresh catalog mapping
              </Button>
              {!canScopedRefresh && <span className="self-center text-xs text-muted-foreground">Choose one brand before a server-side refresh.</span>}
              <span className="basis-full text-xs text-muted-foreground">Refresh updates mirrored source records only; it does not auto-remap templates.</span>
            </div>
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">Per-template fulfillment funnel</h3>
                <Link href="/admin/service-templates" className="text-sm text-primary underline underline-offset-4">Open mapping and lineage review</Link>
              </div>
              {templates.length ? templates.map((template, index) => {
                const boss = template.targets?.boss ?? template.boss ?? template.fulfillment?.operations?.boss;
                const ocs = template.targets?.ocs ?? template.ocs ?? template.fulfillment?.operations?.direct_ocs;
                const hss = template.targets?.hss ?? template.hss ?? template.fulfillment?.operations?.direct_hss;
                const label = template.name ?? template.templateName ?? template.commercialTemplateName ?? `Template ${index + 1}`;
                const templateEligible = template.rollout?.eligible ?? template.rolloutEligible ?? template.readiness === "ready";
                return <div key={template.id ?? template.templateId ?? label} className="rounded-md border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{label}</p>
                    <div className="flex gap-2">
                      <Badge variant="outline" className={statusTone(templateEligible)}>Rollout {templateEligible ? "eligible" : "blocked"}</Badge>
                      <Badge variant="outline" className={statusTone(template.drift === true || template.drift === "drifted" || Boolean(template.blockers?.length) ? "drifted" : "healthy")}>Drift {template.drift == null ? template.blockers?.length ? "observed" : "none" : String(template.drift)}</Badge>
                    </div>
                  </div>
                  <div className="mt-3 flex gap-3 overflow-x-auto pb-1">
                    <FunnelCell title="Parent" counts={template.parent ?? template.fulfillment} />
                    <FunnelCell title="BOSS" counts={boss} />
                    <FunnelCell title="OCS" counts={ocs} />
                    <FunnelCell title="HSS" counts={hss} />
                  </div>
                  <p className="mt-3 text-xs text-muted-foreground">Failures {number(template.failures ?? template.fulfillment?.failed)}{template.blockers?.length ? ` · ${template.blockers.join(", ")}` : template.rollout?.reason ? ` · ${template.rollout.reason}` : ""}</p>
                </div>;
              }) : <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">No template funnel observations have been reported.</p>}
            </div>
            <div className="space-y-3">
              <h3 className="font-medium">Drift and remediation observations</h3>
              {observations.length ? observations.map((observation) => <div key={observation.id} className="flex flex-col gap-3 rounded-md border p-3 lg:flex-row lg:items-center lg:justify-between">
                <div>
                  <p className="flex items-center gap-2 font-medium"><CircleAlert className="h-4 w-4 text-amber-600" />{observation.code ?? "FULFILLMENT_OBSERVATION"}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{observation.message ?? observation.status ?? "Operator review required."}{observation.entityType ? ` · ${observation.entityType}` : ""}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {observation.fulfillmentOrderId && observation.repollEligible && <Button size="sm" variant="outline" disabled={repoll.isPending} onClick={() => repoll.mutate(observation.fulfillmentOrderId!)}><RefreshCw className="mr-1 h-3.5 w-3.5" /> Re-poll</Button>}
                  {observation.fulfillmentOrderId && observation.operationId && observation.retryEligible && <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate({ fulfillmentOrderId: observation.fulfillmentOrderId!, operationId: observation.operationId! })}><RotateCw className="mr-1 h-3.5 w-3.5" /> Safe retry</Button>}
                  {observation.status !== "acknowledged" && !observation.acknowledged && <Button size="sm" variant="outline" onClick={() => setActionTarget({ kind: "acknowledge", observation })}>Acknowledge drift</Button>}
                  {observation.fulfillmentOrderId && observation.manualResolutionEligible && <Button size="sm" variant="secondary" onClick={() => setActionTarget({ kind: "manual", fulfillmentOrderId: observation.fulfillmentOrderId! })}>Mark manual resolution</Button>}
                </div>
              </div>) : <div className="flex items-center gap-2 rounded-md border border-dashed p-4 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> No fulfillment drift observations are currently reported.</div>}
            </div>
          </>}
      </CardContent>
      <Dialog open={Boolean(actionTarget)} onOpenChange={(open) => { if (!open) { setActionTarget(null); setNote(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{actionTarget?.kind === "acknowledge" ? "Acknowledge drift observation" : "Mark manual resolution"}</DialogTitle>
            <DialogDescription>{actionTarget?.kind === "acknowledge" ? "This records operator acknowledgement only. It does not resend an operation." : "This preserves the partial or ambiguous outcome for manual follow-up. No operation will be resent."}</DialogDescription>
          </DialogHeader>
          <Label htmlFor="catalog-fulfillment-note">Operator note</Label>
          <Textarea id="catalog-fulfillment-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} placeholder="Reason and next manual step" />
          <DialogFooter>
            <Button variant="outline" onClick={() => { setActionTarget(null); setNote(""); }}>Cancel</Button>
            <Button disabled={resolution.isPending || note.trim().length < 3} onClick={() => resolution.mutate()}>
              {resolution.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}<ShieldCheck className="mr-1 h-4 w-4" /> Save safe resolution
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}