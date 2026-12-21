import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CheckCircle2, CircleDashed, GitBranch, RefreshCw, ServerCog } from "lucide-react";
import { Link, useParams } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

type TechnicalRevision = { id: string; templateId: string; name: string; revision: number; lifecycleStatus: string; definitionSealedAt?: string | null; effectiveTo?: string | null; supersedesRevisionId?: string | null; supersededByRevisionId?: string | null; isSuperseded?: boolean; legacyServiceProfileId?: string | null };
type Component = { id: string; componentKey: string; ownerTarget: string; deliveryMode: string; configuration?: unknown; sanitizedConfiguration?: unknown; sanitizedSettings?: unknown };
type Setting = { id: string; settingKey: string; ownerTarget: string; deliveryMode: string; required: boolean };
type Binding = { id: string; target: string; brandId: string; environment: string; externalTemplateId: string; externalVersion?: string | null; status: string; metadata?: { contractVersion?: string | null; requiredContractVersion?: string | null; health?: { status?: string; checkedAt?: string | null; maxAgeSeconds?: number | null } } };
type CommercialMapping = { id?: string; commercialRevisionId?: string; technicalRevisionId?: string; compatibilityVersion?: number; mappingKind?: string; status?: string; isPrimary?: boolean; createdAt?: string | null; name?: string | null };
type DetailPayload = { technical: TechnicalRevision[]; components: Component[]; settings: Setting[]; bindings: Binding[]; commercialMappings?: CommercialMapping[]; mappings?: CommercialMapping[]; history?: { mappings?: CommercialMapping[] } | CommercialMapping[] };
type BossOffering = { id: string; externalOfferingId: string; code: string; name: string; lifecycleStatus: string; sourceState: string; version?: string | null; serviceProfileId?: string | null; syncedAt?: string; freshUntil?: string };
type Brand = { id: string; name?: string | null };
type AuthUser = { role?: string | null };
async function fetchRecord<T>(url: string) { const response = await fetch(url, { credentials: "include" }); if (!response.ok) throw new Error("Unavailable"); return response.json() as Promise<T>; }

function sanitizedValue(value: unknown, key = ""): unknown {
  if (/(secret|token|password|credential|authorization|private.?key|api.?key|access.?key)/i.test(key)) return "[redacted]";
  if (Array.isArray(value)) return value.map((item) => sanitizedValue(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => [childKey, sanitizedValue(childValue, childKey)]));
  }
  return value;
}

function displayValue(value: unknown) {
  const safe = sanitizedValue(value);
  if (safe === undefined) return "not reported";
  if (typeof safe === "string") return safe;
  try { return JSON.stringify(safe); } catch { return "not reported"; }
}

export default function AdminTemplateDetails() {
  const { id } = useParams();
  const { toast } = useToast();
  const [brandId, setBrandId] = useState("");
  const [environment, setEnvironment] = useState<"staging" | "production">("staging");
  const [target, setTarget] = useState<"direct_ocs" | "direct_hss" | "direct_other">("direct_ocs");
  const [externalTemplateId, setExternalTemplateId] = useState("");
  const [contractVersion, setContractVersion] = useState("");
  const [reason, setReason] = useState("");
  const [bossReason, setBossReason] = useState("");
  const [retireReason, setRetireReason] = useState("");
  const { data: currentUser } = useQuery<AuthUser>({ queryKey: ["/api/auth/user"], retry: false });
  const canMutate = currentUser?.role === "admin" || currentUser?.role === "owner";
  const { data: brands = [] } = useQuery<Brand[]>({
    queryKey: ["/api/admin/brands"],
    queryFn: () => fetchRecord("/api/admin/brands"),
    retry: false,
  });
  const templateQuery = useQuery<DetailPayload>({ queryKey: ["/api/admin/catalog/technical-revisions", id], queryFn: () => fetchRecord(`/api/admin/catalog/technical-revisions/${id}`), enabled: !!id, retry: false });
  const t = templateQuery.data?.technical[0];
  const offeringsQuery = useQuery<{ items: BossOffering[] }>({
    queryKey: ["/api/admin/boss/catalog/offerings", brandId, environment],
    queryFn: () => fetchRecord(`/api/admin/boss/catalog/offerings?brandId=${encodeURIComponent(brandId)}&environment=${environment}`),
    enabled: /^[0-9a-f-]{36}$/i.test(brandId),
    retry: false,
  });
  const bindDirect = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/admin/catalog/external-bindings", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          technicalRevisionId: id,
          brandId,
          environment,
          target,
          externalTemplateId,
          ...(contractVersion.trim() ? { contractVersion: contractVersion.trim() } : {}),
          reason,
        }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || "Binding could not be saved");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/technical-revisions", id] });
      toast({ title: "Unverified direct declaration saved", description: "No authoritative adapter is configured, so health and required contract version remain unavailable." });
    },
    onError: (error: Error) => toast({ title: "Binding blocked", description: error.message, variant: "destructive" }),
  });
  const retireBinding = useMutation({
    mutationFn: async (bindingId: string) => {
      const response = await fetch(`/api/admin/catalog/external-bindings/${encodeURIComponent(bindingId)}`, {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: retireReason }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Binding could not be retired");
      return payload;
    },
    onSuccess: () => {
      setRetireReason("");
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/technical-revisions", id] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/technical-revisions"] });
      toast({ title: "Binding retired", description: "The binding was retained for history and marked retired." });
    },
    onError: (error: Error) => toast({ title: "Binding retirement blocked", description: error.message, variant: "destructive" }),
  });
  const mapBoss = useMutation({
    mutationFn: async (offering: BossOffering) => {
      if (!t?.legacyServiceProfileId) throw new Error("This revision has no verified local service profile");
      const response = await fetch("/api/admin/boss/catalog/profile-mappings", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
       body: JSON.stringify({
         brandId,
         environment,
         offeringId: offering.id,
         serviceProfileId: t.legacyServiceProfileId,
         technicalRevisionId: t.id,
         reason: bossReason,
       }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || "BOSS offering could not be mapped");
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/technical-revisions", id] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/catalog/technical-revisions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/boss/catalog/offerings", brandId, environment] });
      toast({ title: "BOSS offering mapped", description: "A new validated technical revision may have been created. Review its commercial mapping." });
    },
    onError: (error: Error) => toast({ title: "BOSS mapping blocked", description: error.message, variant: "destructive" }),
  });
  if (templateQuery.isLoading) return <main className="ops-workspace"><div className="ops-shell"><div className="ops-skeleton-row"><span /><span /><span /></div></div></main>;
  if (!t) return <main className="ops-workspace"><div className="ops-shell"><Link href="/admin/service-templates"><Button variant="ghost"><ArrowLeft className="mr-2 h-4 w-4" /> Technical catalog</Button></Link><div className="ops-panel mt-6"><AlertTriangle className="mb-3 h-5 w-5 text-destructive" /><h1 className="font-semibold">Technical record unavailable</h1><p className="mt-1 text-sm text-muted-foreground">This record may have been removed or you may not have access.</p></div></div></main>;
  const components = templateQuery.data?.components ?? [];
  const settings = templateQuery.data?.settings ?? [];
  const bindings = templateQuery.data?.bindings ?? [];
  const superseded = t.isSuperseded === true;
  const validated = t.lifecycleStatus === "active" && !!t.definitionSealedAt && !t.effectiveTo && !superseded;
  const linkedMappings = templateQuery.data?.commercialMappings
    ?? templateQuery.data?.mappings
    ?? (Array.isArray(templateQuery.data?.history) ? templateQuery.data.history : templateQuery.data?.history?.mappings)
    ?? [];
  return (
    <main className="ops-workspace">
      <div className="ops-shell space-y-6">
        <Link href="/admin/service-templates"><Button variant="ghost" size="sm"><ArrowLeft className="mr-2 h-4 w-4" /> Technical catalog</Button></Link>
        <header className="border-b border-border pb-6">
          <p className="ops-eyebrow">Technical revision / provisionable intent</p>
          <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div><h1 className="ops-title">{t.name}</h1><p className="mt-2 font-mono text-xs text-muted-foreground">{t.id} · revision {t.revision}</p>{superseded && <p className="mt-2 text-sm text-destructive">Superseded{t.supersededByRevisionId ? ` by ${t.supersededByRevisionId}` : ""}; this revision cannot receive new mappings.</p>}</div>
            <Badge className={`ops-state ops-state-${superseded ? "blocked" : validated ? "ready" : "blocked"}`}>{superseded ? "superseded" : validated ? "validated and current" : "not publishable"}</Badge>
          </div>
        </header>

        <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
          <section className="space-y-6">
            <div className="ops-panel">
              <div className="ops-panel-head"><div><p className="ops-eyebrow">Technical components</p><h2>Provisioning definition</h2></div><GitBranch className="h-5 w-5 text-primary" /></div>
              <div className="mt-4 space-y-2">{components.map((component) => <div className="ops-readiness-row items-start" key={component.id}><CheckCircle2 className="ops-ready-icon mt-0.5" /><div className="min-w-0"><p>{component.componentKey}</p><small>{component.ownerTarget} · {component.deliveryMode}</small><p className="mt-1 break-words font-mono text-xs text-muted-foreground">Settings: {displayValue(component.sanitizedSettings ?? component.sanitizedConfiguration ?? component.configuration)}</p></div></div>)}{!components.length && <div className="ops-notice"><CircleDashed className="h-4 w-4" /> No components are defined.</div>}</div>
            </div>
            <div className="ops-panel">
              <div className="ops-panel-head"><div><p className="ops-eyebrow">User-level settings</p><h2>Writer ownership</h2></div><ServerCog className="h-5 w-5 text-primary" /></div>
              <div className="mt-4 ops-table"><table><thead><tr><th>Setting</th><th>Owner</th><th>Delivery</th><th>Required</th></tr></thead><tbody>{settings.map((setting) => <tr key={setting.id}><td className="font-mono text-xs">{setting.settingKey}</td><td>{setting.ownerTarget}</td><td>{setting.deliveryMode}</td><td>{setting.required ? "Yes" : "No"}</td></tr>)}</tbody></table>{!settings.length && <div className="ops-notice">No setting routes are defined.</div>}</div>
            </div>
          </section>

          <aside className="ops-panel">
            <div className="ops-panel-head"><div><p className="ops-eyebrow">Environment bindings</p><h2>Target contracts</h2></div></div>
             <div className="mt-4 space-y-3">{bindings.map((binding) => {
              const authoritative = binding.target === "boss";
               const bindingLabel = binding.status === "retired" ? "retired" : authoritative ? binding.status : "unverified";
              return <div className="rounded-md border p-3 text-sm" key={binding.id}>
                 <div className="flex items-center justify-between"><strong>{binding.target}</strong><Badge className={`ops-state ops-state-${authoritative && binding.status === "active" ? "ready" : "review"}`}>{bindingLabel}</Badge></div>
                <p className="mt-2 font-mono text-xs">{binding.externalTemplateId}</p>
                <p className="mt-1 text-xs text-muted-foreground">{binding.brandId} / {binding.environment}<br />Version {binding.externalVersion ?? "not supplied"} · {authoritative ? "contract" : "requested contract"} {binding.metadata?.contractVersion ?? "not supplied"}<br />{authoritative ? <>Required contract version {binding.metadata?.requiredContractVersion ?? "not supplied"}<br />Health {binding.metadata?.health?.status ?? "unknown"} · checked {binding.metadata?.health?.checkedAt ? new Date(binding.metadata.health.checkedAt).toLocaleString() : "never"}</> : "Required contract version unavailable · health unavailable (no authoritative adapter)"}</p>
                 {canMutate && binding.status !== "retired" && <div className="mt-3 flex flex-wrap gap-2">
                   <Input className="min-w-56 flex-1" value={retireReason} onChange={(event) => setRetireReason(event.target.value)} placeholder="Retirement reason" />
                   <Button variant="outline" size="sm" onClick={() => retireBinding.mutate(binding.id)} disabled={retireReason.trim().length < 3 || retireBinding.isPending}>Retire binding</Button>
                 </div>}
              </div>;
            })}{!bindings.length && <div className="ops-notice"><AlertTriangle className="h-4 w-4" /> No external target bindings.</div>}</div>
          </aside>
        </div>

        <section className="ops-panel">
          <div className="ops-panel-head"><div><p className="ops-eyebrow">BOSS mirror</p><h2>Browse and bind a fresh offering</h2></div><Button variant="ghost" size="sm" onClick={() => offeringsQuery.refetch()} disabled={!brandId || offeringsQuery.isFetching}><RefreshCw className={`mr-2 h-4 w-4 ${offeringsQuery.isFetching ? "animate-spin" : ""}`} />Refresh</Button></div>
          <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]"><select className="h-10 rounded-md border bg-background px-3 text-sm" value={brandId} onChange={(event) => setBrandId(event.target.value)} disabled={!canMutate}><option value="">Select brand</option>{brands.map((brand) => <option key={brand.id} value={brand.id}>{brand.name || brand.id}</option>)}</select><select className="h-10 rounded-md border bg-background px-3 text-sm" value={environment} onChange={(event) => setEnvironment(event.target.value as "staging" | "production")} disabled={!canMutate}><option value="staging">Staging</option><option value="production">Production</option></select></div>
          {offeringsQuery.isError && <div className="ops-notice mt-4"><AlertTriangle className="h-4 w-4" /> No BOSS catalog configuration or mirror is available for this brand/environment.</div>}
          <div className="mt-4 max-w-xl"><Input value={bossReason} onChange={(event) => setBossReason(event.target.value)} placeholder="BOSS mapping audit reason" disabled={!canMutate} /></div>
          {!!offeringsQuery.data?.items.length && <div className="ops-table mt-4"><table><thead><tr><th>Offering</th><th>Version</th><th>Freshness</th><th>Profile mapping</th><th /></tr></thead><tbody>{offeringsQuery.data.items.map((offering) => <tr key={offering.id}><td><strong>{offering.name}</strong><small className="block font-mono">{offering.code}</small></td><td>{offering.version ?? "—"}</td><td>{offering.sourceState} / {offering.lifecycleStatus}<small className="block text-muted-foreground">until {offering.freshUntil ? new Date(offering.freshUntil).toLocaleString() : "not reported"}</small></td><td>{offering.serviceProfileId ? <span className="font-mono text-xs">{offering.serviceProfileId}</span> : "Unmapped"}</td><td><Button variant="outline" size="sm" onClick={() => mapBoss.mutate(offering)} disabled={!canMutate || !validated || !t.legacyServiceProfileId || bossReason.trim().length < 3 || mapBoss.isPending}>Map</Button></td></tr>)}</tbody></table></div>}
        </section>

        <section className="ops-panel">
          <div className="ops-panel-head"><div><p className="ops-eyebrow">Direct integration</p><h2>Declare an OCS or HSS target</h2></div></div>
          <p className="mt-2 text-sm text-muted-foreground">No authoritative direct OCS/HSS adapter is configured. Save only records an <strong>UNVERIFIED</strong> declaration; health and required contract version are unavailable.</p>
          <div className="mt-4 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            <select className="h-10 rounded-md border bg-background px-3 text-sm" value={target} onChange={(event) => setTarget(event.target.value as typeof target)} disabled={!canMutate}><option value="direct_ocs">Direct OCS</option><option value="direct_hss">Direct HSS</option><option value="direct_other">Direct other</option></select>
            <Input value={externalTemplateId} onChange={(event) => setExternalTemplateId(event.target.value)} placeholder="Target contract ID" disabled={!canMutate} />
            <Input value={contractVersion} onChange={(event) => setContractVersion(event.target.value)} placeholder="Requested contract version (not verified)" disabled={!canMutate} />
            <Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Audit reason" className="md:col-span-2" disabled={!canMutate} />
            <Button onClick={() => bindDirect.mutate()} disabled={!canMutate || !validated || !brandId || !externalTemplateId || reason.trim().length < 3 || bindDirect.isPending}>Save UNVERIFIED declaration</Button>
          </div>
        </section>
        <section className="ops-panel">
          <div className="ops-panel-head"><div><p className="ops-eyebrow">Commercial linkage</p><h2>Linked commercial mappings and history</h2></div></div>
          <div className="mt-4 ops-table"><table><thead><tr><th>Commercial revision</th><th>Technical revision</th><th>Version</th><th>Status</th><th>Created</th></tr></thead><tbody>{linkedMappings.map((mapping) => <tr key={mapping.id ?? `${mapping.commercialRevisionId}-${mapping.compatibilityVersion}`}><td className="font-mono text-xs">{mapping.commercialRevisionId ?? mapping.name ?? "not reported"}</td><td className="font-mono text-xs">{mapping.technicalRevisionId ?? t.id}</td><td>{mapping.compatibilityVersion ?? "—"}{mapping.mappingKind ? ` · ${mapping.mappingKind}` : ""}</td><td>{mapping.isPrimary ? "Primary" : mapping.status ?? "Historical"}</td><td>{mapping.createdAt ? new Date(mapping.createdAt).toLocaleString() : "—"}</td></tr>)}</tbody></table>{!linkedMappings.length && <div className="ops-notice">No linked commercial mappings or history were reported.</div>}</div>
        </section>
      </div>
    </main>
  );
}