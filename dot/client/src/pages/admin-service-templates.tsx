import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowUpRight, CircleDashed, Filter, GitBranch, Search } from "lucide-react";
import { Link } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ReadinessPanel, readinessState, type ReadinessItem } from "@/components/ops/ReadinessPanel";
import { queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

type User = { role: string };
type TechnicalRevision = {
  id: string;
  name: string;
  revision: number;
  lifecycleStatus: string;
  definitionSealedAt?: string | null;
  effectiveTo?: string | null;
  legacyServiceProfileId?: string | null;
  isSuperseded?: boolean;
};
type Component = { technicalRevisionId: string; componentKey: string; ownerTarget: string; deliveryMode: string };
type Setting = { technicalRevisionId: string; settingKey: string; ownerTarget: string; deliveryMode: string; required: boolean };
type Binding = { technicalRevisionId: string; target: string; status: string; brandId: string; environment: string };
type RevisionPayload = { technical: TechnicalRevision[]; components: Component[]; settings: Setting[]; bindings: Binding[] };
type MappingReview = {
  id: string;
  sourceTable: string;
  sourceId: string;
  reasonCode: string;
  status: string;
  createdAt?: string;
};

async function request<T>(url: string): Promise<T> { const response = await fetch(url, { credentials: "include" }); if (!response.ok) throw new Error("Technical records unavailable"); return response.json(); }

export default function AdminServiceTemplates() {
  const [search, setSearch] = useState("");
  const [commercialRevisionId, setCommercialRevisionId] = useState("");
  const [technicalRevisionId, setTechnicalRevisionId] = useState("");
  const [reason, setReason] = useState("");
  const [reviewResolutions, setReviewResolutions] = useState<Record<string, string>>({});
  const { toast } = useToast();
  const { data: user } = useQuery<User>({ queryKey: ["/api/auth/user"] });
  const templatesQuery = useQuery<RevisionPayload>({ queryKey: ["/api/admin/catalog/technical-revisions"], queryFn: () => request("/api/admin/catalog/technical-revisions"), retry: false });
  const readinessQuery = useQuery<{ items: ReadinessItem[] }>({ queryKey: ["/api/admin/catalog/readiness"], queryFn: () => request("/api/admin/catalog/readiness"), retry: false });
  const reviewQuery = useQuery<{ items: MappingReview[] }>({ queryKey: ["/api/admin/catalog/reviews"], queryFn: () => request("/api/admin/catalog/reviews"), retry: false });
  const templates = templatesQuery.data?.technical ?? [];
  const readinessItems = readinessQuery.data?.items ?? [];
  const reviewed = reviewQuery.data?.items.length ?? 0;
  const filtered = useMemo(() => templates.filter((template) => `${template.name} ${template.id}`.toLowerCase().includes(search.toLowerCase())), [templates, search]);
  const canMutate = user?.role === "admin" || user?.role === "owner";
  const mappingMutation = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/admin/catalog/compatibility-mappings", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commercialRevisionId, technicalRevisionId, reason }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || "Mapping could not be saved");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/readiness"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/history"] });
      setCommercialRevisionId("");
      setTechnicalRevisionId("");
      setReason("");
      toast({ title: "Primary technical mapping saved" });
    },
    onError: (error: Error) => toast({ title: "Mapping blocked", description: error.message, variant: "destructive" }),
  });
  const reconcileMutation = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/admin/catalog/reconcile-global-templates", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Operator requested verified global-template reconciliation" }),
      });
      if (!response.ok) throw new Error("Reconciliation could not be started");
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/readiness"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/reviews"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/technical-revisions"] });
      toast({ title: "Global templates reconciled" });
    },
    onError: () => toast({ title: "Reconciliation failed", variant: "destructive" }),
  });
  const reviewMutation = useMutation({
    mutationFn: async ({ reviewId, status, resolution }: { reviewId: string; status: "resolved" | "rejected"; resolution: string }) => {
      const response = await fetch(`/api/admin/catalog/reviews/${encodeURIComponent(reviewId)}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, resolution }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Review resolution could not be saved");
      return payload;
    },
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/reviews"] });
      setReviewResolutions((current) => {
        const next = { ...current };
        delete next[variables.reviewId];
        return next;
      });
      toast({
        title: variables.status === "resolved" ? "Review resolved" : "Review rejected",
        description: "This audit decision does not make any offer orderable; readiness and publication gates remain authoritative.",
      });
    },
    onError: (error: Error) => toast({ title: "Review resolution blocked", description: error.message, variant: "destructive" }),
  });
  const componentCount = (id: string) => templatesQuery.data?.components.filter((item) => item.technicalRevisionId === id).length ?? 0;
  const targetNames = (id: string) => [...new Set([
    ...(templatesQuery.data?.components ?? []),
    ...(templatesQuery.data?.settings ?? []),
  ].filter((item) => item.technicalRevisionId === id && item.ownerTarget !== "technical_catalog")
    .map((item) => item.ownerTarget))];
  const bindingHealth = (id: string) => {
    const bindings = templatesQuery.data?.bindings.filter((item) => item.technicalRevisionId === id) ?? [];
    // Direct targets have no authoritative adapter. They are declarations, not
    // verified health, so only a live BOSS mirror can be shown as bound here.
    if (bindings.some((item) => item.target !== "boss")) return "unverified";
    return bindings.length && bindings.every((item) => item.status === "active" && item.target === "boss")
      ? "bound" : bindings.length ? "review" : "unbound";
  };

  return (
    <main className="ops-workspace">
      <div className="ops-shell space-y-6">
        <header className="flex flex-col gap-4 border-b border-border pb-6 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="ops-eyebrow">Technical catalog / delivery intent</p>
            <h1 className="ops-title mt-2">Service templates</h1>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Technical revisions are separate from commercial offers. Trace validated components, setting ownership, and environment bindings here.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/products"><Button variant="outline">Commercial catalog</Button></Link>
            <Link href="/admin/boss-diagnostics"><Button variant="outline">Mirror diagnostics <ArrowUpRight className="ml-2 h-4 w-4" /></Button></Link>
            {canMutate && <Button onClick={() => reconcileMutation.mutate()} disabled={reconcileMutation.isPending}>Reconcile globals</Button>}
          </div>
        </header>

        <div className="grid gap-4 md:grid-cols-4">
          <div className="ops-kpi"><strong>{templates.length}</strong><span>technical revisions</span></div>
          <div className="ops-kpi"><strong>{templatesQuery.data?.components.length ?? 0}</strong><span>components defined</span></div>
          <div className="ops-kpi"><strong>{reviewed}</strong><span>mapping reviews</span></div>
          <div className="ops-kpi"><strong>{canMutate ? "Owner/Admin" : "read only"}</strong><span>mapping access</span></div>
        </div>

        <div className="grid gap-6">
          <section className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="relative flex-1"><Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" /><Input className="pl-9" placeholder="Find a revision or technical ID" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
              <Button variant="outline" disabled><Filter className="mr-2 h-4 w-4" />Current and historical</Button>
            </div>
            {templatesQuery.isLoading ? <div className="ops-skeleton-row"><span /><span /><span /></div> : templatesQuery.isError ? (
              <div className="ops-notice"><AlertTriangle className="h-4 w-4" /> Technical records could not be loaded.</div>
            ) : (
              <div className="ops-table">
                <table>
                  <thead><tr><th>Technical record</th><th>Revision state</th><th>Components</th><th>Required targets</th><th>Bindings</th><th /></tr></thead>
                  <tbody>{filtered.map((template) => {
                    const state = template.lifecycleStatus === "active" && template.definitionSealedAt && !template.effectiveTo && !template.isSuperseded ? "ready" : "blocked";
                    const binding = bindingHealth(template.id);
                    return <tr key={template.id}>
                      <td><strong>{template.name}</strong><small className="mt-1 block font-mono text-muted-foreground">{template.id}</small></td>
                       <td><Badge className={`ops-state ops-state-${state}`}>r{template.revision} · {template.isSuperseded ? "superseded" : state === "ready" ? "validated" : template.lifecycleStatus}</Badge></td>
                      <td>{componentCount(template.id)}</td>
                      <td>{targetNames(template.id).join(", ") || "Internal only"}</td>
                      <td><Badge className={`ops-state ops-state-${binding === "bound" ? "ready" : "review"}`}>{binding}</Badge></td>
                      <td><Link href={`/admin/service-templates/${template.id}`}><Button variant="ghost" size="sm">Trace</Button></Link></td>
                    </tr>;
                  })}</tbody>
                </table>
                {!filtered.length && <div className="ops-notice px-4"><CircleDashed className="h-4 w-4" /> No technical revisions match this view.</div>}
              </div>
            )}
          </section>
          <aside><ReadinessPanel /></aside>
        </div>

        <section className="ops-panel">
          <div className="ops-panel-head">
            <div><p className="ops-eyebrow">Controlled mapping</p><h2>Link a commercial revision to validated technical intent</h2></div>
            <GitBranch className="h-5 w-5 text-primary" />
          </div>
          <p className="mt-2 text-sm text-muted-foreground">Only explicit revision IDs are used. Names and prices are never matching signals.</p>
          <div className="mt-4 grid gap-3 md:grid-cols-[1fr_1fr_1.2fr_auto]">
            <select className="h-10 rounded-md border bg-background px-3 text-sm" value={commercialRevisionId} onChange={(event) => setCommercialRevisionId(event.target.value)} disabled={!canMutate}>
              <option value="">Commercial revision</option>
              {readinessItems.map((item) => <option key={String(item.id)} value={String(item.id)}>{item.name ?? "Commercial template"} · {String(item.id).slice(0, 8)} · {readinessState(item)}</option>)}
            </select>
            <select className="h-10 rounded-md border bg-background px-3 text-sm" value={technicalRevisionId} onChange={(event) => setTechnicalRevisionId(event.target.value)} disabled={!canMutate}>
              <option value="">Validated technical revision</option>
              {templates.filter((item) => item.lifecycleStatus === "active" && item.definitionSealedAt && !item.effectiveTo && !item.isSuperseded).map((item) => <option key={item.id} value={item.id}>{item.name} · r{item.revision}</option>)}
            </select>
            <Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Audit reason" disabled={!canMutate} />
            <Button onClick={() => mappingMutation.mutate()} disabled={!canMutate || !commercialRevisionId || !technicalRevisionId || reason.trim().length < 3 || mappingMutation.isPending}>Save mapping</Button>
          </div>
          {!!reviewQuery.data?.items.length && <div className="mt-5">
            <div className="ops-notice mb-3">Review resolution is audit-only and never makes a commercial offer orderable. Readiness and publication gates remain authoritative.</div>
            <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold">Mapping review queue</h3><span className="text-xs text-muted-foreground">{reviewQuery.data.items.length} pending review{reviewQuery.data.items.length === 1 ? "" : "s"}</span></div>
            <div className="max-h-[32rem] space-y-3 overflow-y-auto pr-1" aria-label="Mapping review queue">
              {reviewQuery.data.items.map((review) => {
                const resolution = reviewResolutions[review.id] ?? "";
                return <article className="rounded-md border p-3" key={review.id}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2"><AlertTriangle className="ops-review-icon mt-0.5" /><div><p className="font-medium">{review.reasonCode}</p><small>{review.sourceTable} / {review.sourceId}{review.createdAt ? ` · ${new Date(review.createdAt).toLocaleString()}` : ""}</small></div></div>
                    <Badge className="ops-state ops-state-review">{review.status}</Badge>
                  </div>
                  <div className="mt-3">
                    <label htmlFor={`review-resolution-${review.id}`} className="text-xs font-medium text-muted-foreground">Resolution reason</label>
                    <textarea id={`review-resolution-${review.id}`} rows={2} value={resolution} onChange={(event) => setReviewResolutions((current) => ({ ...current, [review.id]: event.target.value }))} disabled={!canMutate || reviewMutation.isPending} placeholder={canMutate ? "Explain the audit decision (minimum 3 characters)" : "Owner/Admin resolution required"} className="mt-1 block w-full rounded-md border bg-background px-3 py-2 text-sm" />
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => reviewMutation.mutate({ reviewId: review.id, status: "resolved", resolution: resolution.trim() })} disabled={!canMutate || resolution.trim().length < 3 || reviewMutation.isPending}>Resolve</Button>
                      <Button size="sm" variant="outline" onClick={() => reviewMutation.mutate({ reviewId: review.id, status: "rejected", resolution: resolution.trim() })} disabled={!canMutate || resolution.trim().length < 3 || reviewMutation.isPending}>Reject</Button>
                    </div>
                  </div>
                </article>;
              })}
            </div>
          </div>}
        </section>
      </div>
    </main>
  );
}