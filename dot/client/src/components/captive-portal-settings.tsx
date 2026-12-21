import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, ExternalLink, Globe2, LockKeyhole, Radio, Save, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { DOCUMENTED_OXIO_WEBHOOK_EVENTS, type CaptivePortalConfigurationResponse, type CaptivePortalPreview, type CaptivePortalSubscriberPolicyResponse } from "@shared/captive-portal";

type Environment = "staging" | "production";
type PortalSettings = {
  enabled: boolean;
  intent: "redirect" | "stop_data";
  portalUrl: string | null;
  allowedHosts: string[];
  subscriberSections: { consumption: boolean; plan: boolean; actions: boolean; history: boolean };
  actions: { top_up: boolean; change_subscription: boolean };
  refresh: { intervalSeconds: number; staleAfterSeconds: number };
  webhook: { enabled: boolean; eventTypes: string[] };
};

const disabledPolicy: PortalSettings = {
  enabled: false,
  intent: "stop_data",
  portalUrl: null,
  allowedHosts: [],
  subscriberSections: { consumption: false, plan: false, actions: false, history: false },
  actions: { top_up: false, change_subscription: false },
  refresh: { intervalSeconds: 300, staleAfterSeconds: 900 },
  webhook: { enabled: false, eventTypes: [] },
};

// Read responses include persistence metadata. Keep the editor and PUT body
// constrained to the strict policy contract, never the settings DTO.
export function projectPortalPolicy(settings: CaptivePortalConfigurationResponse["configuration"]): PortalSettings {
  return {
    enabled: settings.enabled,
    intent: settings.intent,
    portalUrl: settings.portalUrl,
    allowedHosts: settings.allowedHosts || [],
    subscriberSections: { ...settings.subscriberSections },
    actions: { ...settings.actions },
    refresh: { ...settings.refresh },
    webhook: { ...settings.webhook },
  };
}

function readinessBadge(value: string | undefined, label: string) {
  const verified = value === "ready";
  return <Badge variant="outline" className={verified ? "border-emerald-500/40 text-emerald-700" : "border-amber-500/40 text-amber-700"}>{verified ? <CheckCircle2 className="mr-1 h-3 w-3" /> : <ShieldAlert className="mr-1 h-3 w-3" />}{label}: {value || "unavailable"}</Badge>;
}

export function CaptivePortalSettings({ brands, readOnly }: { brands: Array<{ id: string; name: string }>; readOnly: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [brandId, setBrandId] = useState("");
  const [environment, setEnvironment] = useState<Environment>("staging");
  const [draft, setDraft] = useState<PortalSettings>(disabledPolicy);
  const [urlError, setUrlError] = useState("");
  useEffect(() => { if (!brandId && brands[0]) setBrandId(brands[0].id); }, [brandId, brands]);
  const key = ["/api/admin/brands", brandId, "captive-portal", environment];
  const policy = useQuery<CaptivePortalConfigurationResponse>({
    queryKey: key,
    queryFn: async () => {
      const response = await fetch(`/api/admin/brands/${encodeURIComponent(brandId)}/captive-portal?environment=${environment}`, { credentials: "include" });
      if (!response.ok) throw new Error("Captive portal policy is not available.");
      return response.json();
    },
    enabled: Boolean(brandId),
  });
  const preview = useQuery<CaptivePortalPreview>({
    queryKey: [...key, "preview"],
    queryFn: async () => {
      const response = await fetch(`/api/admin/brands/${encodeURIComponent(brandId)}/captive-portal/preview?environment=${environment}`, { credentials: "include" });
      if (!response.ok) throw new Error("Preview unavailable");
      return response.json();
    },
    enabled: Boolean(brandId) && !policy.isLoading && !policy.isError,
  });
  useEffect(() => { const saved = policy.data?.configuration; if (saved) setDraft(projectPortalPolicy(saved)); }, [policy.data]);
  const save = useMutation({
    mutationFn: async () => {
      const destination = (draft.portalUrl || "").trim();
      if (destination) {
        try {
          const parsed = new URL(destination);
          if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash || !parsed.hostname.includes(".")) throw new Error();
        } catch {
          setUrlError("Use an HTTPS URL with a named host; credentials and fragments are not allowed.");
          throw new Error("Portal destination did not pass safety validation.");
        }
      }
      await apiRequest("PUT", `/api/admin/brands/${encodeURIComponent(brandId)}/captive-portal`, { environment, policy: projectPortalPolicy(draft as CaptivePortalConfigurationResponse["configuration"]) });
    },
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: key }); toast({ title: "Policy saved", description: `${environment === "staging" ? "Staging" : "Production"} policy saved. Carrier enforcement remains separate.` }); },
    onError: (error: Error) => toast({ title: "Policy not saved", description: error.message, variant: "destructive" }),
  });
  const update = (patch: Partial<PortalSettings>) => setDraft(current => ({ ...current, ...patch }));
  if (!brands.length) return <Card><CardContent className="py-10 text-sm text-muted-foreground">Create a brand before configuring a captive portal policy.</CardContent></Card>;
  return <div className="space-y-5">
    <Card className="border-primary/20 bg-primary/[0.025]">
      <CardHeader className="pb-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><CardTitle className="flex items-center gap-2"><Globe2 className="h-5 w-5 text-primary" /> Captive portal policy</CardTitle><CardDescription className="mt-1">Saved policy is not evidence of network interception. Configure each carrier environment independently.</CardDescription></div><div className="flex flex-wrap gap-2">{readinessBadge(policy.data?.readiness?.v3Consumption.status, "Consumption API")}{readinessBadge(policy.data?.readiness?.webhookRefresh.status, "Webhook refresh")}{readinessBadge(policy.data?.readiness?.carrierEnforcement.status, "Carrier enforcement")}</div></div></CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-4 md:grid-cols-2"><div><Label>Brand</Label><Select value={brandId} onValueChange={setBrandId}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent>{brands.map(brand => <SelectItem key={brand.id} value={brand.id}>{brand.name}</SelectItem>)}</SelectContent></Select></div><div><Label>Carrier environment</Label><Select value={environment} onValueChange={value => setEnvironment(value as Environment)}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="staging">Staging</SelectItem><SelectItem value="production">Production</SelectItem></SelectContent></Select></div></div>
        {policy.isLoading ? <div className="h-24 animate-pulse rounded-md bg-muted" /> : policy.isError ? <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm"><AlertTriangle className="mr-2 inline h-4 w-4 text-destructive" />Unable to load this environment's policy. It is not safe to infer a default.</div> : <>
          <div className="flex items-center justify-between rounded-lg border p-4"><div><Label htmlFor="portal-enabled">Portal experience enabled</Label><p className="text-xs text-muted-foreground">Disabled by default. This controls the experience configuration, not carrier traffic.</p></div><Switch id="portal-enabled" checked={draft.enabled} disabled={readOnly} onCheckedChange={enabled => update({ enabled })} /></div>
          <div><Label>Desired data-limit policy</Label><Select value={draft.intent} disabled={readOnly} onValueChange={value => update({ intent: value as PortalSettings["intent"] })}><SelectTrigger className="mt-1"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="redirect">Redirect to portal</SelectItem><SelectItem value="stop_data">Stop data</SelectItem></SelectContent></Select><p className="mt-1 text-xs text-muted-foreground">Desired policy only until a supported carrier enforcement path is verified.</p></div>
          <div className="grid gap-4 md:grid-cols-2"><div><Label>Approved HTTPS portal URL</Label><Input disabled={readOnly} className="mt-1" value={draft.portalUrl || ""} onChange={event => { setUrlError(""); update({ portalUrl: event.target.value || null }); }} placeholder="https://portal.example.com/usage" />{urlError && <p className="mt-1 text-xs text-destructive">{urlError}</p>}</div><div><Label>HTTPS destination allowlist</Label><Input disabled={readOnly} className="mt-1" value={draft.allowedHosts.join(", ")} onChange={event => update({ allowedHosts: event.target.value.split(",").map(host => host.trim()).filter(Boolean) })} placeholder="portal.example.com, help.example.com" /></div></div>
          <Separator />
          <div className="grid gap-5 md:grid-cols-4"><SettingSwitch label="Current consumption" checked={draft.subscriberSections.consumption} disabled={readOnly} onChange={checked => update({ subscriberSections: { ...draft.subscriberSections, consumption: checked } })} /><SettingSwitch label="Plan details" checked={draft.subscriberSections.plan} disabled={readOnly} onChange={checked => update({ subscriberSections: { ...draft.subscriberSections, plan: checked } })} /><SettingSwitch label="Available history links" checked={draft.subscriberSections.history} disabled={readOnly} onChange={checked => update({ subscriberSections: { ...draft.subscriberSections, history: checked } })} /><SettingSwitch label="Subscriber actions" checked={draft.subscriberSections.actions} disabled={readOnly} onChange={checked => update({ subscriberSections: { ...draft.subscriberSections, actions: checked } })} /></div>
          <div className="grid gap-5 rounded-lg border p-4 md:grid-cols-2"><SettingSwitch label="Offer top-up handoff" checked={draft.actions.top_up} disabled={readOnly || !draft.subscriberSections.actions} onChange={checked => update({ actions: { ...draft.actions, top_up: checked } })} /><SettingSwitch label="Offer plan-change handoff" checked={draft.actions.change_subscription} disabled={readOnly || !draft.subscriberSections.actions} onChange={checked => update({ actions: { ...draft.actions, change_subscription: checked } })} /></div>
          <div className="rounded-lg bg-muted/55 p-4"><div className="mb-3 flex items-center gap-2 text-sm font-medium"><Radio className="h-4 w-4" /> Refresh and webhook preference</div><div className="grid gap-4 md:grid-cols-3"><NumberSetting label="Refresh interval (seconds)" value={draft.refresh.intervalSeconds} disabled={readOnly} onChange={value => update({ refresh: { ...draft.refresh, intervalSeconds: value } })} /><NumberSetting label="Stale after (seconds)" value={draft.refresh.staleAfterSeconds} disabled={readOnly} onChange={value => update({ refresh: { ...draft.refresh, staleAfterSeconds: value } })} /><SettingSwitch label="Event delivery enabled" checked={draft.webhook.enabled} disabled={readOnly || policy.data?.readiness?.webhookRefresh.status !== "ready"} onChange={checked => update({ webhook: { ...draft.webhook, enabled: checked } })} /></div><div className="mt-3 grid gap-2 sm:grid-cols-2">{DOCUMENTED_OXIO_WEBHOOK_EVENTS.map(eventType => <label key={eventType} className="flex items-center gap-2 text-xs"><input type="checkbox" disabled={readOnly} checked={draft.webhook.eventTypes.includes(eventType)} onChange={event => update({ webhook: { ...draft.webhook, eventTypes: event.target.checked ? [...draft.webhook.eventTypes, eventType] : draft.webhook.eventTypes.filter(item => item !== eventType) } })} />{eventType}</label>)}</div><p className="mt-3 text-xs text-muted-foreground">Event choices are saved as preferences only. Delivery remains blocked until provider receiver authentication is defined; this page never registers a provider webhook.</p></div>
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-4 text-sm text-muted-foreground"><LockKeyhole className="mr-2 inline h-4 w-4 text-amber-700" />Eligibility is evaluated at the subscriber handoff. Unknown or stale consumption context keeps top-up and plan-change actions unavailable. <a href="#portal-readiness" className="ml-1 inline-flex items-center gap-1 underline">View readiness <ExternalLink className="h-3 w-3" /></a></div>
          <div id="portal-readiness" className="rounded-lg border bg-background p-4">
            <div className="flex items-center justify-between gap-3"><div><p className="text-sm font-medium">Safe preview</p><p className="text-xs text-muted-foreground">Read-only fixture of what a subscriber portal can show in this environment.</p></div><Badge variant="secondary">{preview.isLoading ? "Loading" : preview.data?.currentConsumption?.status || "unavailable"}</Badge></div>
            {preview.isError ? <p className="mt-3 text-sm text-muted-foreground">Preview is unavailable; no subscriber context is assumed.</p> : <div className="mt-3 grid gap-2 text-sm md:grid-cols-3"><div className="rounded border p-3"><p className="text-xs text-muted-foreground">Current consumption</p><p className="mt-1 font-medium">{preview.data?.currentConsumption?.value ? "Available from verified source" : "Unavailable"}</p></div><div className="rounded border p-3"><p className="text-xs text-muted-foreground">Actions</p><p className="mt-1 font-medium">{preview.data?.actions ? Object.values(preview.data.actions).every(action => !action.available) ? "Unavailable: eligibility unknown" : "Available after eligibility check" : "Unavailable"}</p></div><div className="rounded border p-3"><p className="text-xs text-muted-foreground">History</p><p className="mt-1 font-medium">{preview.data?.history?.links[0]?.source ? `Linked from ${preview.data.history.links[0].source}` : "No verified link"}</p></div></div>}
          </div>
          {!readOnly && <div className="flex justify-end"><Button onClick={() => save.mutate()} disabled={save.isPending}><Save className="mr-2 h-4 w-4" />{save.isPending ? "Saving policy…" : "Save environment policy"}</Button></div>}
        </>}
      </CardContent>
    </Card>
  </div>;
}

export function BrandPortalPolicySummary({ brandId, initialEnvironment = "staging" }: { brandId?: string | null; initialEnvironment?: Environment }) {
  const [environment, setEnvironment] = useState<Environment>(initialEnvironment);
  const policy = useQuery<CaptivePortalSubscriberPolicyResponse>({
    queryKey: ["/api/v1/me/captive-portal/policy", brandId, environment],
    queryFn: async () => {
      const response = await fetch(`/api/v1/me/captive-portal/policy?brandId=${encodeURIComponent(brandId || "")}&environment=${environment}`, { credentials: "include" });
      if (!response.ok) throw new Error("Brand portal policy is unavailable.");
      return response.json();
    },
    enabled: Boolean(brandId),
  });
  if (!brandId) return <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground" data-testid="brand-portal-policy-empty">Select a brand in Step 1 to see its captive portal policy.</div>;
  if (policy.isLoading) return <div className="h-24 animate-pulse rounded-lg bg-muted" data-testid="brand-portal-policy-loading" />;
  if (policy.isError || !policy.data) return <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] p-4 text-sm text-muted-foreground" data-testid="brand-portal-policy-error"><AlertTriangle className="mr-2 inline h-4 w-4 text-amber-700" />Policy could not be loaded. No redirect or stop-data behavior is assumed.</div>;
  const config = policy.data.configuration;
  return <div className="rounded-lg border bg-muted/25 p-4" data-testid="brand-portal-policy-summary">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-sm font-medium">Selected brand portal policy</p><p className="text-xs text-muted-foreground">Read-only in the plan wizard; policy belongs to the brand environment.</p></div><Select value={environment} onValueChange={value => setEnvironment(value as Environment)}><SelectTrigger className="w-32"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="staging">Staging</SelectItem><SelectItem value="production">Production</SelectItem></SelectContent></Select></div>
    <div className="mt-3 grid gap-3 text-sm md:grid-cols-4"><div><p className="text-xs text-muted-foreground">Experience</p><p className="mt-1 font-medium">{config.enabled ? "Enabled" : "Disabled"}</p></div><div><p className="text-xs text-muted-foreground">Desired intent</p><p className="mt-1 font-medium">{config.intent === "redirect" ? "Redirect to portal" : "Stop data"}</p></div><div><p className="text-xs text-muted-foreground">Portal URL</p><p className="mt-1 break-all font-medium">{config.portalUrl || "Not configured"}</p></div><div><p className="text-xs text-muted-foreground">Freshness</p><p className="mt-1 font-medium">Every {config.refresh.intervalSeconds}s · stale after {config.refresh.staleAfterSeconds}s</p></div></div>
    <p className="mt-3 text-xs text-muted-foreground">Consumption API: {policy.data.readiness.v3Consumption.status}. Carrier enforcement: {policy.data.readiness.carrierEnforcement.status}. Saved intent does not establish network enforcement.</p>
  </div>;
}

function SettingSwitch({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return <div className="flex items-center justify-between gap-3"><Label className="text-sm">{label}</Label><Switch checked={checked} disabled={disabled} onCheckedChange={onChange} /></div>;
}
function NumberSetting({ label, value, disabled, onChange }: { label: string; value: number; disabled: boolean; onChange: (value: number) => void }) {
  const minimum = label.includes("Stale") ? 60 : 30;
  const maximum = label.includes("Stale") ? 86400 : 3600;
  return <div><Label className="text-xs">{label}</Label><Input className="mt-1" disabled={disabled} type="number" min={minimum} max={maximum} value={value} onChange={event => onChange(Math.min(maximum, Math.max(minimum, Number(event.target.value) || minimum)))} /></div>;
}