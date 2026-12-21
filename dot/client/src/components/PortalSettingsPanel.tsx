import { useState } from "react";
import type { CSSProperties } from "react";
import { Eye, BookOpen, Radio, CreditCard, ShieldCheck, Building2 } from "lucide-react";
import { usePortalSettings, usePortalPreview, type PortalSettings, type PortalSettingsInput } from "@/hooks/use-portal";
import { safeWorkspaceColor, WORKSPACE_FONTS, useWorkspaceSwitch } from "@/hooks/use-brand-workspace";
import type { WorkspaceBrand } from "@/hooks/use-brand-workspace";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import "@/styles/subscriber-portal.css";

export function PortalSettingsPanel({ brands, selectedId, onSelect, onEdit, loading, error, onRetry }: {
  brands: WorkspaceBrand[]; selectedId: string; onSelect: (id: string) => void;
  onEdit: (id: string) => void; loading: boolean; error: boolean; onRetry: () => void;
}) {
  const selected = brands.find(brand => brand.id === selectedId);
  return <Card className="portal-workbench mb-8" data-testid="portal-brand-management">
    <CardHeader className="pb-5">
      <p className="portal-eyebrow">Subscriber experience</p>
      <CardTitle>One brand. One familiar portal.</CardTitle>
      <CardDescription>Shape the subscriber experience here. Wholesale contracts and restricted brand workspaces remain separate.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-6">
      {loading ? <Skeleton className="h-12 w-full" /> : error ? <div role="alert">Brands could not be loaded. <Button variant="outline" onClick={onRetry}>Retry</Button></div> : brands.length ? <>
        <div className="max-w-md space-y-2">
          <label htmlFor="portal-selected-brand" className="text-sm font-medium">Selected brand</label>
          <select id="portal-selected-brand" className="w-full rounded-md border bg-background p-2 text-sm" value={selected?.id ?? ""} onChange={event => onSelect(event.target.value)}>
            <option value="" disabled>Choose a brand to configure</option>
            {brands.map(brand => <option value={brand.id} key={brand.id}>{brand.name}</option>)}
          </select>
          <p className="text-xs text-muted-foreground">Your selection is remembered for your Owner account.</p>
        </div>
        {selected ? <SelectedPortalSettings key={selected.id} brand={selected} onEdit={() => onEdit(selected.id)} /> : <p className="text-sm text-muted-foreground">Select a brand to open its Brand Book and portal settings.</p>}
      </> : <div className="rounded-lg border border-dashed p-6"><BookOpen className="h-6 w-6 text-muted-foreground mb-2" /><h3 className="font-medium">Your first Brand Book starts below</h3><p className="text-sm text-muted-foreground mt-1">Add a brand, then select it here to set up the subscriber portal.</p></div>}
    </CardContent>
  </Card>;
}

function SelectedPortalSettings({ brand, onEdit }: { brand: WorkspaceBrand; onEdit: () => void }) {
  const { query, save } = usePortalSettings(brand.id);
  const preview = usePortalPreview();
  const workspace = useWorkspaceSwitch(location.pathname + location.search);
  return <div className="space-y-5">
    <div className="portal-brand-sample p-5 flex flex-wrap gap-4 items-center justify-between" style={{ "--sample-primary": safeWorkspaceColor(brand.primaryColor, "#285b76") } as CSSProperties}>
      <div className="flex items-center gap-4 min-w-0">
        {brand.logoUrl ? <img className="h-12 w-12 object-contain rounded-md" alt="" src={brand.logoUrl} onError={event => { event.currentTarget.style.visibility = "hidden"; }} /> : <div className="h-12 w-12 rounded-md border flex items-center justify-center font-semibold">{brand.name.slice(0, 2).toUpperCase()}</div>}
        <div><p className="portal-eyebrow">Brand Book</p><h3 className="font-semibold text-lg">{brand.name}</h3>
          <div className="flex gap-2 items-center mt-1 text-xs text-muted-foreground"><span className="h-3 w-3 rounded-full border" style={{ backgroundColor: safeWorkspaceColor(brand.primaryColor, "#285b76") }} /><span className="h-3 w-3 rounded-full border" style={{ backgroundColor: safeWorkspaceColor(brand.secondaryColor, "#77929a") }} />{(WORKSPACE_FONTS as readonly string[]).includes(brand.fontFamily ?? "") ? brand.fontFamily : "Figtree"}</div>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={onEdit}><BookOpen className="h-4 w-4 mr-2" />Edit Brand Book</Button>
        <Button variant="outline" disabled={preview.isPending} onClick={() => preview.mutate(brand.id)}><Eye className="h-4 w-4 mr-2" />{preview.isPending ? "Opening…" : "Preview portal"}</Button>
        <Button variant="outline" disabled={workspace.isPending} onClick={() => workspace.mutate(brand.id)}><Building2 className="h-4 w-4 mr-2" />{workspace.isPending ? "Entering…" : "Open brand workspace"}</Button>
      </div>
    </div>
    {preview.isError && <p className="text-sm text-destructive" role="alert">{preview.error.message}</p>}
    {workspace.isError && <p className="text-sm text-destructive" role="alert">{workspace.error.message}</p>}
    <p className="text-xs text-muted-foreground">Brand workspace opens restricted wholesale tools, not the subscriber preview. Return to Owner brings you back to Brand Management.</p>
    {query.isLoading ? <div className="space-y-3" aria-label="Loading portal settings"><Skeleton className="h-14" /><Skeleton className="h-24" /></div> : query.isError ? <div role="alert" className="rounded-lg border p-4">Portal settings could not be loaded. <Button variant="outline" size="sm" onClick={() => query.refetch()}>Retry</Button></div> : query.data ? <SettingsForm key={`${brand.id}:${query.data.launched}:${query.data.checkoutMode}:${JSON.stringify(query.data.features)}:${JSON.stringify(query.data.templateIds)}`} initial={query.data} pending={save.isPending} error={save.error?.message} saved={save.isSuccess} onSave={data => save.mutate(data)} /> : null}
  </div>;
}

function SettingsForm({ initial, pending, error, saved, onSave }: { initial: PortalSettings; pending: boolean; error?: string; saved: boolean; onSave: (data: PortalSettingsInput) => void }) {
  const [draft, setDraft] = useState<PortalSettingsInput>(() => ({
    launched: initial.builtin === "oxio" ? true : initial.builtin === "dot" ? false : initial.launched,
    features: { ...initial.features }, templateIds: initial.templateIds,
    checkoutMode: initial.builtin === "dot" && initial.checkoutMode === "live" ? "off" : initial.checkoutMode,
  }));
  const [dirty, setDirty] = useState(false);
  function update(patch: Partial<PortalSettingsInput>) { setDraft(old => ({ ...old, ...patch })); setDirty(true); }
  return <form className="space-y-5" onSubmit={event => { event.preventDefault(); onSave(draft); }}>
    <fieldset disabled={pending} className="space-y-5">
      <div className="flex justify-between gap-4 border-b pb-5"><div><h3 className="font-medium flex items-center gap-2"><Radio className="h-4 w-4" />Portal availability</h3><p id="portal-launch-help" className="text-sm text-muted-foreground mt-1">{initial.builtin === "oxio" ? "Dot is always launched. This availability setting is locked." : initial.builtin === "dot" ? "DOT is pre-launch. Launch and live payments remain locked." : "Launch the branded experience for eligible subscribers."}</p></div><Switch id="portal-launch" aria-label="Launch subscriber portal" aria-describedby="portal-launch-help" disabled={initial.builtin === "oxio" || initial.builtin === "dot"} checked={initial.builtin === "oxio" ? true : initial.builtin === "dot" ? false : draft.launched} onCheckedChange={launched => update({ launched })} /></div>
      <div className="grid grid-cols-1 md:grid-cols-[1fr_1.2fr] gap-6">
        <section className="space-y-4"><h3 className="font-medium">Subscriber navigation</h3>
          {(["network", "user360"] as const).map(feature => <div className="flex justify-between items-center gap-4" key={feature}><label className="text-sm" htmlFor={`portal-feature-${feature}`}>{feature === "network" ? "Network coverage" : "User 360"}</label><Switch id={`portal-feature-${feature}`} checked={draft.features[feature]} onCheckedChange={checked => update({ features: { ...draft.features, [feature]: checked } })} /></div>)}
          <p className="text-xs text-muted-foreground">Account, plans, usage, billing and support remain familiar. Subscriber data is always the signed-in user’s.</p>
        </section>
        <section className="space-y-3"><h3 className="font-medium flex items-center gap-2"><CreditCard className="h-4 w-4" />Hosted checkout</h3>
          <label htmlFor="portal-checkout-mode" className="sr-only">Checkout mode</label>
          <select id="portal-checkout-mode" value={draft.checkoutMode} className="w-full border rounded-md p-2 text-sm bg-background" onChange={event => update({ checkoutMode: event.target.value as PortalSettingsInput["checkoutMode"] })}>
            <option value="off">Off · no hosted purchases</option><option value="test">Test · payment sandbox</option><option value="live" disabled={initial.builtin === "dot"}>Live · real payments{initial.builtin === "dot" ? " (locked for DOT)" : ""}</option>
          </select>
          <div className="text-sm text-muted-foreground">Payment readiness: <Badge variant="outline">{initial.checkoutStatus || "Not configured"}</Badge></div>
          <p className="text-xs text-muted-foreground flex gap-2"><ShieldCheck className="h-4 w-4 shrink-0" />{initial.checkoutStatus === "unconfigured" ? "No hosted checkout is available. Saving a preferred mode does not enable payments." : "Owner previews are read-only, even when checkout is live."}</p>
        </section>
      </div>
      <section className="border-t pt-5 space-y-3">
        <h3 className="font-medium">Eligible plan templates</h3>
        <div className="flex items-center gap-2"><Checkbox id="portal-all-templates" checked={draft.templateIds === null} onCheckedChange={checked => update({ templateIds: checked === true ? null : [] })} /><label htmlFor="portal-all-templates" className="text-sm">All available templates (including future additions)</label></div>
        {initial.templates?.length ? <div className="space-y-2 max-h-64 overflow-y-auto rounded-md border p-3">
          {initial.templates.map(template => <div key={template.id} className="flex items-start gap-3 py-1">
            <Checkbox id={`portal-template-${template.id}`} disabled={(!template.available && !["Not selected", "Pre-launch"].includes(template.reason)) || draft.templateIds === null} checked={draft.templateIds === null ? template.available : draft.templateIds.includes(String(template.id))} onCheckedChange={checked => update({ templateIds: checked === true ? [...(draft.templateIds ?? []), String(template.id)] : (draft.templateIds ?? []).filter(id => id !== String(template.id)) })} />
            <div><label htmlFor={`portal-template-${template.id}`} className={`text-sm ${template.available ? "" : "text-muted-foreground"}`}>{template.name}</label>{!template.available && <p className="text-xs text-muted-foreground">{template.reason || "Not available for this brand."}</p>}</div>
          </div>)}
        </div> : <p className="text-sm text-muted-foreground rounded-md border border-dashed p-4">No templates are available yet. Configure brand offerings in the wholesale workspace.</p>}
        {draft.templateIds?.length === 0 && <p className="text-xs text-muted-foreground">No templates selected. Hosted plan purchases will not be available.</p>}
      </section>
    </fieldset>
    <div className="flex flex-wrap items-center gap-3 border-t pt-4">
      <Button type="submit" disabled={pending || (!dirty && !error)}>{pending ? "Saving settings…" : "Save portal settings"}</Button>
      {saved && !dirty && <p className="text-sm text-muted-foreground" role="status">Portal settings saved.</p>}
      {saved && dirty && <p className="text-xs text-muted-foreground" role="status">Review your changes before leaving.</p>}
      {error && <p className="text-sm text-destructive" role="alert">{error} Your draft has been kept. Try saving again.</p>}
    </div>
  </form>;
}
