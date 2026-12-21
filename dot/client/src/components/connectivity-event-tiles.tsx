import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Activity,
  CalendarClock,
  Clock,
  Globe2,
  MapPin,
  Pencil,
  PhoneCall,
  PhoneOff,
  Plus,
  SignalHigh,
  Target,
  XCircle,
  Zap,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

export type ConnectivityEvent = {
  id: number;
  kind: "scheduled_call" | "data_priority" | "network_preference" | "call_handling";
  triggerType: "time" | "location" | "both";
  scheduleMode: "one_time" | "recurring" | "until_target";
  title: string;
  scheduleStart: string | null;
  scheduleEnd: string | null;
  recurrence: string | null;
  locationLabel: string | null;
  targetDefinition: { target?: number; label?: string } | null;
  targetProgress: number;
  status: "draft" | "scheduled" | "upcoming" | "in_progress" | "active" | "completed" | "failed" | "cancelled";
  origin: "agent" | "manual";
  details: Record<string, any> | null;
};

const KIND_LABELS: Record<ConnectivityEvent["kind"], string> = {
  scheduled_call: "Call simulation",
  data_priority: "Data priority window",
  network_preference: "Network preference",
  call_handling: "Call handling rule",
};

const KIND_ICONS = {
  scheduled_call: PhoneCall,
  data_priority: SignalHigh,
  network_preference: Globe2,
  call_handling: PhoneOff,
} as const;

const TRIGGER_LABELS = { time: "Time-based", location: "Location-based", both: "Time + location" };
const SCHEDULE_LABELS = { one_time: "One-time", recurring: "Recurring", until_target: "Until target met" };

function localDateValue(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatWindow(start: string | null, end?: string | null) {
  if (!start) return "Not scheduled";
  const options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
  const first = new Date(start).toLocaleString(undefined, options);
  return end ? `${first} – ${new Date(end).toLocaleString(undefined, options)}` : first;
}

function EventPill({ children, icon: Icon }: { children: React.ReactNode; icon: typeof Clock }) {
  return (
    <Badge variant="outline" className="gap-1 text-[10px] font-medium">
      <Icon className="h-3 w-3" />
      {children}
    </Badge>
  );
}

function eventDescription(event: ConnectivityEvent) {
  const d = event.details || {};
  if (d.simulation !== true) return "Legacy task · read-only";
  if (event.kind === "scheduled_call") {
    return `${d.recipient ? `Recipient preference: ${d.recipient}` : "No recipient preference"}${d.useClonedVoice ? " · cloned voice preference" : ""}`;
  }
  if (event.kind === "data_priority") return `QCI-${d.qciPriority || 8} priority (planned/simulated)`;
  if (event.kind === "network_preference") return `${d.carrier || "Preferred network"} in ${d.country || "selected country"} (planned/simulated)`;
  return d.mode === "quiet_window" ? "Quiet window preference" : "Personal circle only preference";
}

const STATUS_LABELS: Record<ConnectivityEvent["status"], string> = {
  draft: "Draft", scheduled: "Scheduled", upcoming: "Upcoming",
  in_progress: "In Progress", active: "In Progress", completed: "Completed",
  failed: "Failed", cancelled: "Cancelled",
};

function canEdit(event: ConnectivityEvent) {
  return event.details?.simulation === true && ["draft", "scheduled", "upcoming"].includes(event.status);
}

function statusVariant(status: ConnectivityEvent["status"]) {
  if (status === "completed") return "default" as const;
  if (status === "cancelled" || status === "failed") return "destructive" as const;
  if (status === "active" || status === "in_progress") return "secondary" as const;
  return "outline" as const;
}

type Draft = {
  status: "draft" | "scheduled";
  kind: ConnectivityEvent["kind"];
  triggerType: ConnectivityEvent["triggerType"];
  scheduleMode: ConnectivityEvent["scheduleMode"];
  title: string;
  scheduleStart: string;
  scheduleEnd: string;
  recurrence: string;
  locationLabel: string;
  recipient: string;
  purpose: string;
  useClonedVoice: boolean;
  qciPriority: string;
  country: string;
  carrier: string;
  handlingMode: "personal_circle_only" | "quiet_window";
  target: string;
  targetLabel: string;
  targetProgress: string;
};

const emptyDraft = (): Draft => ({
  status: "draft",
  kind: "scheduled_call",
  triggerType: "time",
  scheduleMode: "one_time",
  title: "",
  scheduleStart: localDateValue(),
  scheduleEnd: "",
  recurrence: "weekly",
  locationLabel: "",
  recipient: "",
  purpose: "",
  useClonedVoice: false,
  qciPriority: "8",
  country: "",
  carrier: "",
  handlingMode: "personal_circle_only",
  target: "4",
  targetLabel: "completed simulations",
  targetProgress: "0",
});

function draftFromEvent(event: ConnectivityEvent): Draft {
  const d = event.details || {};
  return {
    ...emptyDraft(),
    status: event.status === "draft" ? "draft" : "scheduled",
    kind: event.kind,
    triggerType: event.triggerType,
    scheduleMode: event.scheduleMode,
    title: event.title,
    scheduleStart: localDateValue(event.scheduleStart),
    scheduleEnd: localDateValue(event.scheduleEnd),
    recurrence: event.recurrence || "weekly",
    locationLabel: event.locationLabel || "",
    recipient: d.recipient || "",
    purpose: d.purpose || "",
    useClonedVoice: d.useClonedVoice === true,
    qciPriority: String(d.qciPriority || 8),
    country: d.country || "",
    carrier: d.carrier || "",
    handlingMode: d.mode === "quiet_window" ? "quiet_window" : "personal_circle_only",
    target: String(event.targetDefinition?.target || 4),
    targetLabel: event.targetDefinition?.label || "completed simulations",
    targetProgress: String(event.targetProgress || 0),
  };
}

function draftPayload(draft: Draft, existing?: ConnectivityEvent | null) {
  const details: Record<string, any> =
    draft.kind === "scheduled_call"
      ? { recipient: draft.recipient, purpose: draft.purpose || null, useClonedVoice: draft.useClonedVoice }
      : draft.kind === "data_priority"
        ? { qciPriority: Number(draft.qciPriority) || 8 }
        : draft.kind === "network_preference"
          ? { country: draft.country, carrier: draft.carrier }
          : { mode: draft.handlingMode };
  return {
    ...(!existing ? { kind: draft.kind } : {}),
    status: draft.status,
    triggerType: draft.triggerType,
    scheduleMode: draft.scheduleMode,
    title: draft.title.trim(),
    scheduleStart: draft.scheduleStart ? new Date(draft.scheduleStart).toISOString() : null,
    scheduleEnd: draft.scheduleEnd ? new Date(draft.scheduleEnd).toISOString() : null,
    recurrence: draft.scheduleMode === "one_time" ? null : draft.recurrence,
    locationLabel: draft.locationLabel || null,
    targetDefinition:
      draft.scheduleMode === "until_target"
        ? { target: Math.max(1, Number(draft.target) || 1), label: draft.targetLabel || "target" }
        : null,
    targetProgress: draft.scheduleMode === "until_target" ? Math.max(0, Number(draft.targetProgress) || 0) : 0,
    details: { ...existing?.details, ...details, simulation: true },
  };
}

export function ConnectivityEventTiles({ alwaysShowEmpty = false }: { alwaysShowEmpty?: boolean }) {
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ConnectivityEvent | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [showPrevious, setShowPrevious] = useState(false);
  const [cancelling, setCancelling] = useState<ConnectivityEvent | null>(null);
  const eventsQuery = useQuery<ConnectivityEvent[]>({ queryKey: ["/api/v1/me/connectivity-events"] });

  const saveMutation = useMutation({
    mutationFn: async () =>
      editing
        ? apiRequest("PATCH", `/api/v1/me/connectivity-events/${editing.id}`, draftPayload(draft, editing))
        : apiRequest("POST", "/api/v1/me/connectivity-events", draftPayload(draft)),
    onSuccess: async () => {
      toast({ title: editing ? "AI agent task updated" : draft.status === "draft" ? "Draft saved" : "Simulation scheduled" });
      setDialogOpen(false);
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ["/api/v1/me/connectivity-events"] });
    },
    onError: (error: any) => toast({ title: "Could not save task", description: error.message, variant: "destructive" }),
  });

  const cancelMutation = useMutation({
    mutationFn: (id: number) => apiRequest("POST", `/api/v1/me/connectivity-events/${id}/cancel`),
    onSuccess: () => {
      setCancelling(null);
      return queryClient.invalidateQueries({ queryKey: ["/api/v1/me/connectivity-events"] });
    },
    onError: (error: any) => toast({ title: "Could not cancel task", description: error.message, variant: "destructive" }),
  });

  const progressMutation = useMutation({
    mutationFn: ({ id, progress }: { id: number; progress: number }) =>
      apiRequest("POST", `/api/v1/me/connectivity-events/${id}/progress`, { progress }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/v1/me/connectivity-events"] }),
    onError: (error: any) => toast({ title: "Could not update simulation progress", description: error.message, variant: "destructive" }),
  });

  const events = eventsQuery.data || [];
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const isPrevious = (event: ConnectivityEvent) => !!event.scheduleStart && new Date(event.scheduleStart).getTime() < dayStart.getTime();
  const previousEvents = events.filter(isPrevious);
  const visibleEvents = events.filter((event) => !isPrevious(event));
  const scheduledDateInvalid = draft.status === "scheduled" && (!draft.scheduleStart || !Number.isFinite(new Date(draft.scheduleStart).getTime()) || new Date(draft.scheduleStart).getTime() <= Date.now());
  const endDateInvalid = !!draft.scheduleEnd && (!draft.scheduleStart || !Number.isFinite(new Date(draft.scheduleEnd).getTime()) || new Date(draft.scheduleEnd).getTime() <= new Date(draft.scheduleStart).getTime());
  // Keep the task entry point visible even before a subscriber has created a task.
  void alwaysShowEmpty;

  const openCreate = () => {
    saveMutation.reset();
    setEditing(null);
    setDraft(emptyDraft());
    setDialogOpen(true);
  };
  const openEdit = (event: ConnectivityEvent) => {
    if (!canEdit(event)) return;
    saveMutation.reset();
    setEditing(event);
    setDraft(draftFromEvent(event));
    setDialogOpen(true);
  };
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));

  return (
    <>
      <Card data-testid="card-connectivity-events">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Zap className="h-5 w-5 text-primary" />
              <div>
                <CardTitle className="text-lg">AI agent tasks</CardTitle>
                <CardDescription>Create a task here or with My Network Agent. New tasks are simulations only.</CardDescription>
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={openCreate} data-testid="button-add-connectivity-event">
              <Plus className="mr-1.5 h-4 w-4" /> Add task
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {eventsQuery.isLoading ? (
            <div className="h-16 animate-pulse rounded-lg bg-muted" role="status" aria-label="Loading AI agent tasks" />
          ) : eventsQuery.isError ? (
            <div role="alert" className="space-y-3 rounded-lg border p-4">
              <p className="text-sm">Could not load AI agent tasks. Your tasks have not been changed.</p>
              <Button size="sm" variant="outline" onClick={() => eventsQuery.refetch()} disabled={eventsQuery.isFetching}>{eventsQuery.isFetching ? "Retrying…" : "Retry"}</Button>
            </div>
          ) : events.length === 0 ? (
            <div className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No tasks yet. Save a draft without a date or recipient, then schedule a simulation when you are ready.</div>
          ) : (
            <div className="space-y-3">
              {visibleEvents.length === 0 && <p className="text-sm text-muted-foreground">No current tasks. Previous dated tasks are below.</p>}
              {previousEvents.length > 0 && <Button variant="ghost" size="sm" onClick={() => setShowPrevious((value) => !value)} aria-expanded={showPrevious}>{showPrevious ? "Hide previous" : "See previous"} ({previousEvents.length})</Button>}
              <div className="grid gap-3 lg:grid-cols-2">
              {[...visibleEvents, ...(showPrevious ? previousEvents : [])].map((event) => {
                const Icon = KIND_ICONS[event.kind] || Activity;
                const target = Number(event.targetDefinition?.target || 0);
                const progress = target ? Math.min(100, (event.targetProgress / target) * 100) : 0;
                return (
                  <div key={event.id} className="rounded-lg border p-4" data-testid={`connectivity-event-${event.id}`}>
                    <div className="flex items-start gap-3">
                      <div className="rounded-lg bg-primary/10 p-2 text-primary"><Icon className="h-5 w-5" /></div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{event.title}</span>
                           <Badge variant={statusVariant(event.status)}>{STATUS_LABELS[event.status]}</Badge>
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">{eventDescription(event)}</div>
                         <div className="mt-2 text-xs font-medium text-muted-foreground">{event.details?.simulation === true ? "Simulation — no real action performed" : "Legacy task — not a simulation"}</div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <EventPill icon={event.triggerType === "time" ? Clock : event.triggerType === "location" ? MapPin : CalendarClock}>
                            {TRIGGER_LABELS[event.triggerType]}
                          </EventPill>
                          <EventPill icon={event.scheduleMode === "until_target" ? Target : event.scheduleMode === "recurring" ? CalendarClock : Clock}>
                            {SCHEDULE_LABELS[event.scheduleMode]}
                          </EventPill>
                          <EventPill icon={event.origin === "agent" ? Activity : Pencil}>
                            {event.origin === "agent" ? "Created by agent" : "Created manually"}
                          </EventPill>
                        </div>
                        <div className="mt-2 text-xs text-muted-foreground">
                          <div><Clock className="mr-1 inline h-3 w-3" />{formatWindow(event.scheduleStart, event.scheduleEnd)}{event.recurrence ? ` · ${event.recurrence}` : ""}</div>
                          {event.locationLabel && <div><MapPin className="mr-1 inline h-3 w-3" />{event.locationLabel}</div>}
                        </div>
                        {event.scheduleMode === "until_target" && target > 0 && (
                          <div className="mt-3 space-y-1">
                            <div className="flex justify-between text-xs"><span>{event.targetDefinition?.label || "Progress"}</span><span>{event.targetProgress} / {target}</span></div>
                            <Progress value={progress} className="h-1.5" />
                            <div className="text-xs text-muted-foreground">Next run: {formatWindow(event.scheduleStart, event.scheduleEnd)}</div>
                            {event.details?.simulation === true && ["scheduled", "upcoming", "in_progress"].includes(event.status) && event.targetProgress < target && <Button variant="link" size="sm" className="h-6 px-0 text-xs" disabled={progressMutation.isPending} onClick={() => progressMutation.mutate({ id: event.id, progress: Math.min(target, event.targetProgress + 1) })}>Mark one simulation complete</Button>}
                          </div>
                        )}
                      </div>
                    </div>
                    {canEdit(event) && (
                      <div className="mt-3 flex justify-end gap-2 border-t pt-3">
                        <Button size="sm" variant="ghost" onClick={() => openEdit(event)} data-testid={`button-edit-connectivity-event-${event.id}`}><Pencil className="mr-1 h-3.5 w-3.5" /> Edit</Button>
                        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => { cancelMutation.reset(); setCancelling(event); }} disabled={cancelMutation.isPending} data-testid={`button-cancel-connectivity-event-${event.id}`}><XCircle className="mr-1 h-3.5 w-3.5" /> Cancel</Button>
                      </div>
                    )}
                  </div>
                );
              })}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit AI agent task" : "Create AI agent task"}</DialogTitle>
            <DialogDescription>Simulation — no real action performed. No calls are placed, voices activated, or network settings changed.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2"><Label>Task status</Label><Select value={draft.status} onValueChange={(v: Draft["status"]) => set("status", v)}><SelectTrigger data-testid="select-connectivity-event-status"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="draft">Draft</SelectItem><SelectItem value="scheduled">Schedule simulation</SelectItem></SelectContent></Select><p className="text-xs text-muted-foreground">Drafts do not need a date or recipient. Scheduling requires a future start date.</p></div>
            <div className="space-y-2 sm:col-span-2"><Label>Title</Label><Input value={draft.title} onChange={(e) => set("title", e.target.value)} placeholder="Concert downtown" data-testid="input-connectivity-event-title" /></div>
            <div className="space-y-2"><Label>Task kind</Label><Select value={draft.kind} onValueChange={(v: Draft["kind"]) => set("kind", v)} disabled={!!editing}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{Object.entries(KIND_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select>{editing && <p className="text-xs text-muted-foreground">Task kind stays fixed. Create a new task to use a different kind.</p>}</div>
            <div className="space-y-2"><Label>Trigger</Label><Select value={draft.triggerType} onValueChange={(v: Draft["triggerType"]) => set("triggerType", v)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="time">Time-based</SelectItem><SelectItem value="location">Location-based</SelectItem><SelectItem value="both">Time + location</SelectItem></SelectContent></Select></div>
            <div className="space-y-2"><Label>Schedule mode</Label><Select value={draft.scheduleMode} onValueChange={(v: Draft["scheduleMode"]) => set("scheduleMode", v)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="one_time">One-time</SelectItem><SelectItem value="recurring">Recurring</SelectItem><SelectItem value="until_target">Until target met</SelectItem></SelectContent></Select></div>
            <div className="space-y-2"><Label>Repeat</Label><Select value={draft.recurrence} onValueChange={(v) => set("recurrence", v)} disabled={draft.scheduleMode === "one_time"}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="daily">Daily</SelectItem><SelectItem value="weekly">Weekly</SelectItem><SelectItem value="monthly">Monthly</SelectItem></SelectContent></Select></div>
            <div className="space-y-2"><Label htmlFor="agent-task-start">Starts {draft.status === "scheduled" ? "(required)" : "(optional)"}</Label><Input id="agent-task-start" type="datetime-local" required={draft.status === "scheduled"} value={draft.scheduleStart} onChange={(e) => set("scheduleStart", e.target.value)} aria-invalid={scheduledDateInvalid} />{scheduledDateInvalid && <p className="text-xs text-destructive">Choose a future date to schedule this simulation.</p>}</div>
            <div className="space-y-2"><Label>Ends (optional)</Label><Input type="datetime-local" value={draft.scheduleEnd} onChange={(e) => set("scheduleEnd", e.target.value)} /></div>
            {(draft.triggerType === "location" || draft.triggerType === "both") && <div className="space-y-2 sm:col-span-2"><Label>Location label</Label><Input value={draft.locationLabel} onChange={(e) => set("locationLabel", e.target.value)} placeholder="Downtown arena or cottage" /></div>}
            {draft.kind === "scheduled_call" && <><div className="space-y-2"><Label>Recipient preference (optional)</Label><Input value={draft.recipient} onChange={(e) => set("recipient", e.target.value)} placeholder="Name or phone number" /></div><div className="space-y-2"><Label>Cloned voice preference (optional)</Label><Select value={draft.useClonedVoice ? "yes" : "no"} onValueChange={(v) => set("useClonedVoice", v === "yes")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="no">No preference</SelectItem><SelectItem value="yes">Prefer cloned voice</SelectItem></SelectContent></Select></div><p className="text-xs text-muted-foreground sm:col-span-2">Preferences are saved only. No call is placed and no voice readiness is checked.</p><div className="space-y-2 sm:col-span-2"><Label>Purpose or script</Label><Textarea value={draft.purpose} onChange={(e) => set("purpose", e.target.value)} placeholder="Describe what you want the agent to simulate" /></div></>}
            {draft.kind === "data_priority" && <div className="space-y-2"><Label>Priority QCI</Label><Select value={draft.qciPriority} onValueChange={(v) => set("qciPriority", v)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="8">QCI-8 premium</SelectItem><SelectItem value="9">QCI-9 default</SelectItem></SelectContent></Select></div>}
            {draft.kind === "network_preference" && <><div className="space-y-2"><Label>Country</Label><Input value={draft.country} onChange={(e) => set("country", e.target.value)} placeholder="US" /></div><div className="space-y-2"><Label>Preferred network</Label><Input value={draft.carrier} onChange={(e) => set("carrier", e.target.value)} placeholder="Network X" /></div></>}
            {draft.kind === "call_handling" && <div className="space-y-2 sm:col-span-2"><Label>Call handling preference</Label><Select value={draft.handlingMode} onValueChange={(v: Draft["handlingMode"]) => set("handlingMode", v)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="personal_circle_only">Allow personal circle only</SelectItem><SelectItem value="quiet_window">Quiet window</SelectItem></SelectContent></Select></div>}
            {draft.scheduleMode === "until_target" && <><div className="space-y-2"><Label>Target count</Label><Input type="number" min="1" value={draft.target} onChange={(e) => set("target", e.target.value)} /></div><div className="space-y-2"><Label>Target label</Label><Input value={draft.targetLabel} onChange={(e) => set("targetLabel", e.target.value)} placeholder="completed simulations" /></div></>}
          </div>
          {endDateInvalid && <p role="alert" className="text-sm text-destructive">An end date requires a start date and must be after it.</p>}
          {saveMutation.isError && <p role="alert" className="text-sm text-destructive">Could not save this task. Your entries are still here. Try saving again.</p>}
          <DialogFooter><Button variant="outline" onClick={() => setDialogOpen(false)} disabled={saveMutation.isPending}>Close</Button><Button onClick={() => {
            if (draft.status === "scheduled" && (!draft.scheduleStart || new Date(draft.scheduleStart).getTime() <= Date.now())) {
              toast({ title: "Choose a future start date", variant: "destructive" });
              return;
            }
            saveMutation.mutate();
          }} disabled={saveMutation.isPending || !draft.title.trim() || scheduledDateInvalid || endDateInvalid} data-testid="button-save-connectivity-event">{saveMutation.isPending ? "Saving…" : draft.status === "draft" ? "Save draft" : "Schedule simulation"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={!!cancelling} onOpenChange={(open) => { if (!open && !cancelMutation.isPending) setCancelling(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Cancel this task?</DialogTitle><DialogDescription>“{cancelling?.title}” will be marked Cancelled. This only affects the simulation.</DialogDescription></DialogHeader>
          {cancelMutation.isError && <p role="alert" className="text-sm text-destructive">Could not cancel the task. Please try again.</p>}
          <DialogFooter><Button variant="outline" disabled={cancelMutation.isPending} onClick={() => setCancelling(null)}>Keep task</Button><Button variant="destructive" disabled={cancelMutation.isPending} onClick={() => { if (cancelling && canEdit(cancelling)) cancelMutation.mutate(cancelling.id); }}>{cancelMutation.isPending ? "Cancelling…" : "Cancel task"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}