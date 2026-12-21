import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ClipboardList, History, Loader2, Pencil, Plus, Save, X } from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const API = "/api/admin/migration";
const sections = ["dependency", "open_decision", "lifecycle_ownership", "staged_runbook", "pre_cutover_cleanup", "post_cutover_compensation", "irreversible_boundary"] as const;
const statuses = ["unresolved", "proposed", "verified", "blocked", "not_started", "in_progress", "complete"] as const;
type Section = typeof sections[number];
type Status = typeof statuses[number];
type CommonData = { summary: string; evidenceReference?: string };
type GovernanceData =
  | (CommonData & { dependencyType: "connectivity_iam" | "extraction" | "identity_joinability" | "account_boundary" | "adapter_certification" | "vendor_recovery" | "other"; affectedPlatform: string })
  | (CommonData & { decisionArea: "population_scope" | "routing_sequence" | "identity_policy" | "recovery_policy" | "source_contract" | "other"; decisionOwner: string })
  | (CommonData & { domain: "identity" | "subscriber_account" | "catalog" | "billing" | "service" | "network_routing" | "porting" | "legacy_service"; currentOwner: string; targetOwner: string; coexistenceMode: "unresolved" | "legacy_only" | "scoped_dual_operation" | "target_only"; routingState: "unresolved" | "no_routing_change" | "scope_validation_required" })
  | (CommonData & { stage: "profiling" | "simulation" | "staging" | "canary" | "wave"; entryCondition: string; exitCondition: string })
  | (CommonData & { cleanupArea: "staging_identity" | "staging_data" | "submission_fence" | "reconciliation" | "other"; validationRequired: string })
  | (CommonData & { trigger: string; affectedScope: "member" | "cohort" | "wave" | "project"; vendorSupportRequired: boolean })
  | (CommonData & { platform: string; irreversibleAction: string; recoveryBlocker: string; vendorRecoveryStatus: "unresolved" | "requested" | "verified" | "unsupported" });
type Entry = { id: string; projectId: string; section: Section; entryKey: string; title: string; status: Status; data: GovernanceData; version: number; createdAt: string; updatedAt: string };
type HistoryEntry = Entry & { action: "created" | "updated"; changedAt: string };
type Draft = { section: Section; entryKey: string; title: string; status: Status; data: GovernanceData };

const sectionLabels: Record<Section, string> = {
  dependency: "Dependencies",
  open_decision: "Open decisions",
  lifecycle_ownership: "Lifecycle ownership & routing",
  staged_runbook: "Staged runbook",
  pre_cutover_cleanup: "Pre-cutover cleanup",
  post_cutover_compensation: "Post-cutover compensation",
  irreversible_boundary: "Irreversible boundaries",
};

function defaultData(section: Section): GovernanceData {
  switch (section) {
    case "dependency": return { summary: "", dependencyType: "other", affectedPlatform: "" };
    case "open_decision": return { summary: "", decisionArea: "other", decisionOwner: "Owner" };
    case "lifecycle_ownership": return { summary: "", domain: "identity", currentOwner: "", targetOwner: "", coexistenceMode: "unresolved", routingState: "unresolved" };
    case "staged_runbook": return { summary: "", stage: "profiling", entryCondition: "", exitCondition: "" };
    case "pre_cutover_cleanup": return { summary: "", cleanupArea: "other", validationRequired: "" };
    case "post_cutover_compensation": return { summary: "", trigger: "", affectedScope: "member", vendorSupportRequired: true };
    case "irreversible_boundary": return { summary: "", platform: "", irreversibleAction: "", recoveryBlocker: "", vendorRecoveryStatus: "unresolved" };
  }
}
function newDraft(section: Section = "dependency"): Draft {
  return { section, entryKey: "", title: "", status: "unresolved", data: defaultData(section) };
}
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Migration governance request failed";
}
function statusVariant(status: Status) {
  return status === "blocked" ? "destructive" : status === "verified" || status === "complete" ? "default" : "secondary";
}
function updateData(draft: Draft, key: string, value: string | boolean): Draft {
  return { ...draft, data: { ...draft.data, [key]: value } as GovernanceData };
}
function details(data: GovernanceData): string {
  const pairs = Object.entries(data).filter(([key, value]) => key !== "summary" && key !== "evidenceReference" && value !== "");
  return pairs.map(([key, value]) => `${key.replace(/([A-Z])/g, " $1")}: ${String(value)}`).join(" · ");
}

export function MigrationGovernance({ projectId }: { projectId: string }) {
  const queryKey = [API, "projects", projectId, "governance"];
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [historyEntryId, setHistoryEntryId] = useState<string | null>(null);
  const { data, isLoading, error } = useQuery<{ data: Entry[] }>({
    queryKey,
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${projectId}/governance`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    enabled: Boolean(projectId),
  });
  const { data: history, isLoading: historyLoading } = useQuery<{ data: HistoryEntry[] }>({
    queryKey: [...queryKey, historyEntryId, "history"],
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${projectId}/governance/${historyEntryId}/history`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    enabled: Boolean(projectId && historyEntryId),
  });
  const create = useMutation({
    mutationFn: async (entry: Draft) => {
      const response = await apiRequest("POST", `${API}/projects/${projectId}/governance`, entry);
      return response.json() as Promise<{ data: Entry }>;
    },
    onSuccess: () => {
      setDraft(null);
      queryClient.invalidateQueries({ queryKey });
    },
  });
  const update = useMutation({
    mutationFn: async ({ current, entry }: { current: Entry; entry: Draft }) => {
      const response = await apiRequest("PUT", `${API}/projects/${projectId}/governance/${current.id}`, { expectedVersion: current.version, entry });
      return response.json() as Promise<{ data: Entry }>;
    },
    onMutate: async ({ current, entry }) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<{ data: Entry[] }>(queryKey);
      queryClient.setQueryData<{ data: Entry[] }>(queryKey, (old) => old ? {
        ...old,
        data: old.data.map((item) => item.id === current.id ? { ...item, ...entry, version: current.version + 1, updatedAt: new Date().toISOString() } : item),
      } : old);
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
    },
    onSuccess: () => setEditing(null),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey });
      if (historyEntryId) queryClient.invalidateQueries({ queryKey: [...queryKey, historyEntryId, "history"] });
    },
  });
  const entries = data?.data ?? [];
  const active = draft;

  return (
    <section className="space-y-4" data-testid={`migration-governance-${projectId}`}>
      <Alert className="border-amber-300 bg-amber-50/50 dark:bg-amber-950/15">
        <AlertTriangle className="h-4 w-4" />
        <AlertTitle>Owner governance register — planning only</AlertTitle>
        <AlertDescription>Governance approvals do not certify adapters and cannot write routing, network, or provider state. Pre-cutover cleanup and post-cutover compensation are intentionally separate.</AlertDescription>
      </Alert>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-lg font-semibold">Dependencies, decisions, and recovery boundaries</h2><p className="text-sm text-muted-foreground">Every edit creates immutable history. A conflicting version must be refreshed before saving.</p></div>
        <Button size="sm" onClick={() => { setEditing(null); setDraft(newDraft()); }} disabled={!projectId}><Plus className="mr-1.5 h-4 w-4" />Add entry</Button>
      </div>
      {error && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Governance register could not load</AlertTitle><AlertDescription>{errorMessage(error)}</AlertDescription></Alert>}

      {active && <Card data-testid="migration-governance-editor">
        <CardHeader><CardTitle>{editing ? "Edit governance entry" : "Add governance entry"}</CardTitle><CardDescription>Use sanitized planning metadata only; do not include subscriber or private-source content.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <div><Label>Section</Label><Select value={active.section} disabled={Boolean(editing)} onValueChange={(value) => setDraft(newDraft(value as Section))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{sections.map((section) => <SelectItem key={section} value={section}>{sectionLabels[section]}</SelectItem>)}</SelectContent></Select></div>
            <div><Label>Entry key</Label><Input value={active.entryKey} disabled={Boolean(editing)} onChange={(event) => setDraft({ ...active, entryKey: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "-") })} placeholder="stable-topic-key" /></div>
          </div>
          <div className="grid gap-3 md:grid-cols-2"><div><Label>Title</Label><Input value={active.title} onChange={(event) => setDraft({ ...active, title: event.target.value })} /></div><div><Label>Status</Label><Select value={active.status} onValueChange={(value) => setDraft({ ...active, status: value as Status })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{statuses.map((status) => <SelectItem key={status} value={status}>{status.replace(/_/g, " ")}</SelectItem>)}</SelectContent></Select></div></div>
          <div><Label>Sanitized summary</Label><Textarea rows={2} value={active.data.summary} onChange={(event) => setDraft(updateData(active, "summary", event.target.value))} /></div>
          <TypedFields draft={active} onChange={(key, value) => setDraft(updateData(active, key, value))} />
          <div><Label>Evidence reference (optional)</Label><Input value={active.data.evidenceReference ?? ""} onChange={(event) => setDraft(updateData(active, "evidenceReference", event.target.value))} placeholder="Owner-approved reference only" /></div>
          <div className="flex gap-2"><Button onClick={() => editing ? update.mutate({ current: editing, entry: active }) : create.mutate(active)} disabled={create.isPending || update.isPending || !active.entryKey || !active.title || !active.data.summary}><Save className="mr-1.5 h-4 w-4" />{create.isPending || update.isPending ? "Saving…" : "Save version"}</Button><Button variant="outline" onClick={() => { setDraft(null); setEditing(null); }}><X className="mr-1.5 h-4 w-4" />Cancel</Button></div>
          {(create.error || update.error) && <p className="text-sm text-destructive">{errorMessage(create.error || update.error)}</p>}
        </CardContent>
      </Card>}

      {isLoading ? <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div> : entries.length === 0 ? <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">No governance entries are recorded for this project.</CardContent></Card> : sections.map((section) => {
        const sectionEntries = entries.filter((entry) => entry.section === section);
        if (!sectionEntries.length) return null;
        return <Card key={section}><CardHeader className="pb-3"><CardTitle className="text-base">{sectionLabels[section]}</CardTitle></CardHeader><CardContent className="space-y-3">{sectionEntries.map((entry) => <div key={entry.id} className="rounded-md border p-3" data-testid={`migration-governance-entry-${entry.id}`}><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-medium">{entry.title}</p><p className="mt-1 text-sm text-muted-foreground">{entry.data.summary}</p></div><Badge variant={statusVariant(entry.status)}>{entry.status.replace(/_/g, " ")}</Badge></div><p className="mt-2 text-xs text-muted-foreground">{details(entry.data) || "No typed details recorded."}</p><div className="mt-3 flex flex-wrap items-center gap-2"><span className="text-xs text-muted-foreground">Version {entry.version}</span><Button size="sm" variant="outline" onClick={() => { setEditing(entry); setDraft({ section: entry.section, entryKey: entry.entryKey, title: entry.title, status: entry.status, data: entry.data }); }}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button><Button size="sm" variant="ghost" onClick={() => setHistoryEntryId(historyEntryId === entry.id ? null : entry.id)}><History className="mr-1 h-3.5 w-3.5" />History</Button></div>{historyEntryId === entry.id && <div className="mt-3 rounded bg-muted/50 p-3 text-xs">{historyLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : (history?.data ?? []).map((item) => <p key={`${item.id}-${item.version}`}>v{item.version} · {item.action} · {new Date(item.changedAt).toLocaleString()}</p>)}</div>}</div>)}</CardContent></Card>;
      })}
    </section>
  );
}

function TypedFields({ draft, onChange }: { draft: Draft; onChange: (key: string, value: string | boolean) => void }) {
  const data = draft.data;
  const select = (label: string, key: string, value: string, options: string[]) => <div><Label>{label}</Label><Select value={value} onValueChange={(next) => onChange(key, next)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{options.map((option) => <SelectItem key={option} value={option}>{option.replace(/_/g, " ")}</SelectItem>)}</SelectContent></Select></div>;
  const input = (label: string, key: string, value: string) => <div><Label>{label}</Label><Input value={value} onChange={(event) => onChange(key, event.target.value)} /></div>;
  switch (draft.section) {
    case "dependency": return <div className="grid gap-3 md:grid-cols-2">{select("Dependency type", "dependencyType", (data as Extract<GovernanceData, { dependencyType: string }>).dependencyType, ["connectivity_iam", "extraction", "identity_joinability", "account_boundary", "adapter_certification", "vendor_recovery", "other"])}{input("Affected platform", "affectedPlatform", (data as Extract<GovernanceData, { affectedPlatform: string }>).affectedPlatform)}</div>;
    case "open_decision": return <div className="grid gap-3 md:grid-cols-2">{select("Decision area", "decisionArea", (data as Extract<GovernanceData, { decisionArea: string }>).decisionArea, ["population_scope", "routing_sequence", "identity_policy", "recovery_policy", "source_contract", "other"])}{input("Decision owner", "decisionOwner", (data as Extract<GovernanceData, { decisionOwner: string }>).decisionOwner)}</div>;
    case "lifecycle_ownership": { const lifecycle = data as Extract<GovernanceData, { domain: string }>; return <div className="grid gap-3 md:grid-cols-2">{select("Lifecycle domain", "domain", lifecycle.domain, ["identity", "subscriber_account", "catalog", "billing", "service", "network_routing", "porting", "legacy_service"])}{input("Current owner", "currentOwner", lifecycle.currentOwner)}{input("Target owner", "targetOwner", lifecycle.targetOwner)}{select("Coexistence mode", "coexistenceMode", lifecycle.coexistenceMode, ["unresolved", "legacy_only", "scoped_dual_operation", "target_only"])}{select("Routing state", "routingState", lifecycle.routingState, ["unresolved", "no_routing_change", "scope_validation_required"])}</div>; }
    case "staged_runbook": { const runbook = data as Extract<GovernanceData, { stage: string }>; return <div className="grid gap-3 md:grid-cols-3">{select("Stage", "stage", runbook.stage, ["profiling", "simulation", "staging", "canary", "wave"])}{input("Entry condition", "entryCondition", runbook.entryCondition)}{input("Exit condition", "exitCondition", runbook.exitCondition)}</div>; }
    case "pre_cutover_cleanup": { const cleanup = data as Extract<GovernanceData, { cleanupArea: string }>; return <div className="grid gap-3 md:grid-cols-2">{select("Cleanup area", "cleanupArea", cleanup.cleanupArea, ["staging_identity", "staging_data", "submission_fence", "reconciliation", "other"])}{input("Required validation", "validationRequired", cleanup.validationRequired)}</div>; }
    case "post_cutover_compensation": { const compensation = data as Extract<GovernanceData, { trigger: string }>; return <div className="grid gap-3 md:grid-cols-3">{input("Trigger", "trigger", compensation.trigger)}{select("Affected scope", "affectedScope", compensation.affectedScope, ["member", "cohort", "wave", "project"])}<label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={compensation.vendorSupportRequired} onChange={(event) => onChange("vendorSupportRequired", event.target.checked)} />Vendor support required</label></div>; }
    case "irreversible_boundary": { const boundary = data as Extract<GovernanceData, { platform: string }>; return <div className="grid gap-3 md:grid-cols-2">{input("Platform", "platform", boundary.platform)}{select("Vendor recovery status", "vendorRecoveryStatus", boundary.vendorRecoveryStatus, ["unresolved", "requested", "verified", "unsupported"])}{input("Irreversible action", "irreversibleAction", boundary.irreversibleAction)}{input("Recovery blocker", "recoveryBlocker", boundary.recoveryBlocker)}</div>; }
  }
}