import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, CheckCircle2, RefreshCw, ShieldCheck } from "lucide-react";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export type ReadinessItem = {
  id?: string | number;
  name?: string;
  offeringName?: string;
  templateId?: string | number | null;
  legacyTemplateId?: string | number | null;
  commercialRevisionId?: string | null;
  runtimeEnvironment?: string | null;
  status?: string;
  readiness?: string | {
    orderable?: boolean;
    blockers?: Array<{ code?: string; message?: string; title?: string } | string>;
    checks?: Record<string, boolean>;
    technicalRevisionId?: string | null;
    [key: string]: unknown;
  };
  publicationReadiness?: {
    orderable?: boolean;
    blockers?: Array<{ code?: string; message?: string; title?: string } | string>;
    checks?: Record<string, boolean>;
    [key: string]: unknown;
  };
  blockers?: Array<{ message?: string; title?: string } | string>;
  updatedAt?: string | null;
};

type ReadinessPayload = {
  items?: ReadinessItem[];
  brandId?: string | null;
  environment?: string;
};
type Brand = { id: string; name?: string | null };
type AuthUser = { role?: string | null };

const fetchReadiness = async (brandId: string, environment: string): Promise<ReadinessPayload> => {
  const params = new URLSearchParams({ environment });
  if (brandId) params.set("brandId", brandId);
  const response = await fetch(`/api/admin/catalog/readiness?${params.toString()}`, { credentials: "include" });
  if (!response.ok) throw new Error("Readiness data is unavailable");
  return response.json();
};

export function getReadinessItems(data?: ReadinessPayload) {
  return data?.items ?? [];
}

export function readinessState(item: ReadinessItem) {
  const readiness = typeof item.readiness === "object" && item.readiness ? item.readiness : undefined;
  const blockers = readiness?.blockers ?? item.blockers;
  const value = String(typeof item.readiness === "string" ? item.readiness : item.status ?? "").toLowerCase();
  if (blockers?.length || readiness?.orderable === false || ["blocked", "unready", "failed", "missing"].some((state) => value.includes(state))) return "blocked";
  if (readiness?.orderable === true || ["ready", "active", "aligned", "provisionable"].some((state) => value.includes(state))) return "ready";
  return "review";
}

const readinessColumns = [
  ["commercialComplete", "Commercial"],
  ["technicalValidated", "Technical"],
  ["compatible", "Compatibility"],
  ["bossReady", "BOSS"],
  ["directTargetsReady", "Direct targets"],
] as const;

export function ReadinessPanel({ compact = false }: { compact?: boolean }) {
  const { data: currentUser } = useQuery<AuthUser>({ queryKey: ["/api/auth/user"], retry: false });
  const { data: brands = [] } = useQuery<Brand[]>({
    queryKey: ["/api/admin/brands"],
    queryFn: async () => {
      const response = await fetch("/api/admin/brands", { credentials: "include" });
      if (!response.ok) throw new Error("Brands are unavailable");
      return response.json();
    },
    retry: false,
  });
  const isGlobalAdmin = currentUser?.role === "admin" || currentUser?.role === "owner";
  const [brandId, setBrandId] = useState("");
  const [environment, setEnvironment] = useState<"staging" | "production">("staging");

  useEffect(() => {
    if (!isGlobalAdmin && !brandId && brands[0]?.id) setBrandId(brands[0].id);
  }, [brandId, brands, isGlobalAdmin]);

  const query = useQuery<ReadinessPayload>({
    queryKey: ["/api/admin/catalog/readiness", brandId, environment],
    queryFn: () => fetchReadiness(brandId, environment),
    // Global reads are only valid for Owner/Admin. Staff reads must wait for a
    // brand selected from the server-scoped list.
    enabled: isGlobalAdmin || !!brandId,
    retry: false,
  });
  const items = getReadinessItems(query.data);
  const summary = useMemo(() => ({
    ready: items.filter((item) => readinessState(item) === "ready").length,
    blocked: items.filter((item) => readinessState(item) === "blocked").length,
    review: items.filter((item) => readinessState(item) === "review").length,
  }), [items]);

  return (
    <section className={`ops-panel ${compact ? "ops-panel-compact" : ""}`} aria-label="Provisioning readiness">
      <div className="ops-panel-head">
        <div>
          <p className="ops-eyebrow">Control signal</p>
          <h2>Commercial → technical readiness</h2>
        </div>
        <Button variant="ghost" size="sm" onClick={() => query.refetch()} disabled={query.isFetching || (!isGlobalAdmin && !brandId)}>
          <RefreshCw className={`mr-2 h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]">
        <label className="text-xs text-muted-foreground">
          Brand scope
          <select
            aria-label="Readiness brand"
            className="mt-1 block h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground"
            value={brandId}
            onChange={(event) => setBrandId(event.target.value)}
          >
            {isGlobalAdmin && <option value="">Global canonical definition</option>}
            {brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name || brand.id}</option>)}
          </select>
        </label>
        <label className="text-xs text-muted-foreground">
          Environment
          <select
            aria-label="Readiness environment"
            className="mt-1 block h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground"
            value={environment}
            onChange={(event) => setEnvironment(event.target.value as "staging" | "production")}
          >
            <option value="staging">Staging</option>
            <option value="production">Production</option>
          </select>
        </label>
      </div>
      {query.isLoading ? <div className="ops-skeleton-row"><span /><span /><span /></div> : query.isError ? (
        <div className="ops-notice"><AlertTriangle className="h-4 w-4" /> Readiness has not reported yet. Catalog records remain available.</div>
      ) : (
        <>
          {query.data && <p className="mt-3 text-xs text-muted-foreground">
            Server evaluation: {query.data.environment ?? environment}{query.data.brandId ? ` · brand ${query.data.brandId}` : " · global"}
          </p>}
          <div className="ops-summary">
            <div><strong>{summary.ready}</strong><span>ready</span></div>
            <div><strong>{summary.blocked}</strong><span>blocked</span></div>
            <div><strong>{summary.review}</strong><span>needs review</span></div>
          </div>
           {!compact && <div className="ops-table mt-4 max-h-[32rem] overflow-auto">
             <table>
               <thead><tr><th>Commercial record</th><th>Current state</th>{readinessColumns.map(([, label]) => <th key={label}>{label}</th>)}</tr></thead>
               <tbody>
             {items.map((item, index) => {
              const state = readinessState(item);
              const label = item.name ?? item.offeringName ?? `Commercial record ${index + 1}`;
              const readiness = typeof item.readiness === "object" && item.readiness ? item.readiness : undefined;
              const blocker = readiness?.blockers?.[0] ?? item.blockers?.[0];
              const blockerText = typeof blocker === "string" ? blocker : blocker?.message ?? blocker?.title;
               const checks = readiness?.checks ?? {};
               return <tr key={String(item.id ?? label)}>
                 <td><strong>{label}</strong><small className="block">{blockerText ?? (state === "ready" ? "Technical intent is provisionable" : "Awaiting mapping confirmation")}</small></td>
                 <td><Badge className={`ops-state ops-state-${state}`}>{state}</Badge></td>
                 {readinessColumns.map(([key]) => <td key={key} className="text-center" aria-label={`${key} ${checks[key] === undefined ? "not reported" : checks[key] ? "passed" : "blocked"}`}>
                   {checks[key] === undefined ? "—" : checks[key] ? <CheckCircle2 className="mx-auto h-4 w-4 text-emerald-600" /> : <AlertTriangle className="mx-auto h-4 w-4 text-destructive" />}
                 </td>)}
               </tr>;
            })}
               </tbody>
             </table>
            {!items.length && <div className="ops-notice"><ShieldCheck className="h-4 w-4" /> No readiness exceptions have been reported.</div>}
          </div>}
          {!compact && <Link href="/admin/service-templates" className="ops-link">Review technical records <ArrowRight className="h-3.5 w-3.5" /></Link>}
        </>
      )}
    </section>
  );
}