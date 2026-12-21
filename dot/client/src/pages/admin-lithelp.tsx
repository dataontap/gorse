// LitHelp (Litigation Help) — admin call-assistant demo (Task #952).
//
// Nothing on this page places, answers, forwards or records a real call.
// Task statuses are simulated and every generated report is demo data.

import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft, Scale, CalendarClock, PhoneIncoming, Mic, ListChecks, FileText, Volume2,
  Loader2, Play, Ban, ChevronDown, ChevronUp, FlaskConical, Sparkles, ExternalLink, Plus,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { LitHelpAgentChat } from "@/components/scoped-agents";

type VoiceMode = "dry" | "wetwhisper" | "kiedis";
interface Settings {
  voiceMode: VoiceMode;
  voice: string;
  incomingTrigger: string;
  incomingAction: string;
  greeting: string;
  instructions: string;
  forwardTo: string;
  updatedAt: string | null;
}
interface Report {
  id: number;
  taskId: number;
  source: "ai" | "sample";
  isDemo: boolean;
  createdAt: string;
  content: {
    kind: string;
    title: string;
    summary: string;
    transcript: { speaker: string; text: string }[];
    actionItems: { item: string; due?: string }[];
    voice: string;
    voiceMode: string;
  };
}
interface Task {
  id: number;
  kind: "scheduled_call" | "acr_task";
  title: string;
  recipient: string | null;
  scheduledAt: string | null;
  purpose: string | null;
  recurrence: string;
  description: string | null;
  summary: { trigger?: string; action?: string; voice?: string; voiceMode?: string };
  status: string;
  isDemo: boolean;
  report: Report | null;
}
interface Voice { id: string; label: string; description: string; kind: "clone" | "preset" }

const SETTINGS_KEY = "/api/admin/lithelp/settings";
const TASKS_KEY = "/api/admin/lithelp/tasks";
const REPORTS_KEY = "/api/admin/lithelp/reports";

const MODE_LABELS: Record<VoiceMode, string> = { dry: "Dry", wetwhisper: "Wet", kiedis: "Kiedis" };
const STATUS_LABELS: Record<string, string> = {
  scheduled: "Scheduled",
  in_progress: "In progress",
  completed: "Completed",
  waiting: "Waiting for call",
  received: "Call received",
  handled: "Handled",
  cancelled: "Cancelled",
};
const FLOWS: Record<Task["kind"], string[]> = {
  scheduled_call: ["scheduled", "in_progress", "completed"],
  acr_task: ["waiting", "received", "handled"],
};
const TRIGGERS = [
  { id: "unanswered", label: "Unanswered calls" },
  { id: "all_calls", label: "All calls" },
  { id: "manual", label: "Manual (only when I hand off)" },
];
const ACTIONS = [
  { id: "answer_greeting", label: "Answer with a greeting" },
  { id: "take_message", label: "Take a message" },
  { id: "forward", label: "Forward the call" },
  { id: "summarize_notify", label: "Summarize and notify me" },
];

function refreshAll() {
  queryClient.invalidateQueries({ queryKey: [TASKS_KEY] });
  queryClient.invalidateQueries({ queryKey: [REPORTS_KEY] });
  queryClient.invalidateQueries({ queryKey: ["/api/admin/demo-data/status"] });
}

function DemoBadge() {
  return (
    <Badge variant="outline" className="text-[10px] gap-1 border-amber-500 text-amber-700 dark:text-amber-400" data-testid="badge-demo-data">
      <FlaskConical className="h-3 w-3" /> Demo data
    </Badge>
  );
}

function SimulatedStatus({ task }: { task: Task }) {
  const flow = FLOWS[task.kind];
  const cancelled = task.status === "cancelled";
  const idx = flow.indexOf(task.status);
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid={`status-task-${task.id}`}>
      <Badge variant="outline" className="text-[10px] border-violet-500 text-violet-700 dark:text-violet-300">Simulated</Badge>
      {cancelled ? (
        <Badge variant="secondary" className="text-[11px]" data-testid={`text-status-${task.id}`}>Cancelled</Badge>
      ) : (
        flow.map((s, i) => (
          <span key={s} className="flex items-center gap-1.5">
            <span
              className={`text-[11px] px-1.5 py-0.5 rounded ${i === idx ? "bg-primary text-primary-foreground font-semibold" : i < idx ? "text-muted-foreground line-through" : "text-muted-foreground"}`}
              data-testid={i === idx ? `text-status-${task.id}` : undefined}
            >
              {STATUS_LABELS[s]}
            </span>
            {i < flow.length - 1 && <span className="text-muted-foreground text-[10px]">→</span>}
          </span>
        ))
      )}
    </div>
  );
}

function ReportView({ report }: { report: Report }) {
  const c = report.content;
  return (
    <div className="space-y-3 text-sm" data-testid={`report-${report.taskId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{c.title}</span>
        <DemoBadge />
        <Badge variant="secondary" className="text-[10px]">{report.source === "ai" ? "AI-generated" : "Sample text"}</Badge>
      </div>
      <p className="text-muted-foreground">{c.summary}</p>
      <div>
        <div className="text-xs font-semibold uppercase text-muted-foreground mb-1">Transcript excerpt (invented)</div>
        <div className="space-y-1 border-l-2 pl-3">
          {c.transcript.map((l, i) => (
            <p key={i} className="text-xs"><span className="font-semibold">{l.speaker}:</span> {l.text}</p>
          ))}
        </div>
      </div>
      <div>
        <div className="text-xs font-semibold uppercase text-muted-foreground mb-1">Action items & deadlines</div>
        <ul className="list-disc ml-5 space-y-0.5">
          {c.actionItems.map((a, i) => (
            <li key={i} className="text-xs">{a.item}{a.due ? <span className="text-muted-foreground"> — {a.due}</span> : null}</li>
          ))}
        </ul>
      </div>
      <p className="text-xs text-muted-foreground">
        Would have used voice <span className="font-medium text-foreground">{c.voice}</span> in mode{" "}
        <span className="font-medium text-foreground">{c.voiceMode}</span>. Generated {new Date(report.createdAt).toLocaleString()}.
      </p>
    </div>
  );
}

function TaskCard({ task }: { task: Task }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const onErr = (e: Error) => toast({ title: "Action failed", description: e.message, variant: "destructive" });
  const simulate = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/admin/lithelp/tasks/${task.id}/simulate`)).json(),
    onSuccess: refreshAll,
    onError: onErr,
  });
  const cancel = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/admin/lithelp/tasks/${task.id}/cancel`)).json(),
    onSuccess: refreshAll,
    onError: onErr,
  });
  const generate = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/admin/lithelp/tasks/${task.id}/demo-output`)).json(),
    onSuccess: () => { refreshAll(); setOpen(true); },
    onError: onErr,
  });
  const flow = FLOWS[task.kind];
  const final = task.status === flow[flow.length - 1] || task.status === "cancelled";
  return (
    <div className="border rounded-md p-3 space-y-2" data-testid={`card-task-${task.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <div className="font-medium text-sm truncate" data-testid={`text-task-title-${task.id}`}>{task.title}</div>
          {task.kind === "scheduled_call" ? (
            <div className="text-xs text-muted-foreground">
              {task.recipient} · {task.scheduledAt ? new Date(task.scheduledAt).toLocaleString() : "—"} ·{" "}
              {task.recurrence === "none" ? "One time" : `Repeats ${task.recurrence}`}
              {task.purpose ? <div className="mt-0.5">Purpose: {task.purpose}</div> : null}
            </div>
          ) : null}
        </div>
        {task.isDemo && <DemoBadge />}
      </div>
      {task.kind === "acr_task" && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground italic">“{task.description}”</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2" data-testid={`summary-task-${task.id}`}>
            {([["Trigger", task.summary.trigger], ["Action", task.summary.action], ["Voice", task.summary.voice], ["Voice mode", task.summary.voiceMode]] as const).map(([k, v]) => (
              <div key={k} className="rounded bg-muted/50 p-2">
                <div className="text-[10px] uppercase text-muted-foreground">{k}</div>
                <div className="text-xs font-medium" data-testid={`summary-${k.toLowerCase().replace(" ", "-")}-${task.id}`}>{v || "—"}</div>
              </div>
            ))}
          </div>
        </div>
      )}
      <SimulatedStatus task={task} />
      <div className="flex flex-wrap gap-2 pt-1">
        <Button size="sm" variant="outline" disabled={final || simulate.isPending} onClick={() => simulate.mutate()} data-testid={`button-simulate-${task.id}`}>
          {simulate.isPending ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Play className="h-3 w-3 mr-1" />} Simulate next step
        </Button>
        <Button size="sm" variant="outline" disabled={generate.isPending} onClick={() => generate.mutate()} data-testid={`button-generate-${task.id}`}>
          {generate.isPending ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : <Sparkles className="h-3 w-3 mr-1" />}
          {task.report ? "Regenerate demo output" : "Generate demo output"}
        </Button>
        {task.report && (
          <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} data-testid={`button-toggle-report-${task.id}`}>
            {open ? <ChevronUp className="h-3 w-3 mr-1" /> : <ChevronDown className="h-3 w-3 mr-1" />} {open ? "Hide report" : "View report"}
          </Button>
        )}
        {task.status !== "cancelled" && (
          <Button size="sm" variant="ghost" className="text-destructive" disabled={cancel.isPending} onClick={() => cancel.mutate()} data-testid={`button-cancel-${task.id}`}>
            <Ban className="h-3 w-3 mr-1" /> Cancel
          </Button>
        )}
      </div>
      {open && task.report && <div className="border-t pt-3"><ReportView report={task.report} /></div>}
    </div>
  );
}

function useSaveSettings() {
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (patch: Partial<Settings>) => (await apiRequest("PUT", SETTINGS_KEY, patch)).json(),
    onSuccess: (data: { settings: Settings }) => {
      queryClient.setQueryData([SETTINGS_KEY], (old: any) => ({ ...(old || {}), settings: data.settings }));
    },
    onError: (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });
}

function ScheduledCalls({ tasks }: { tasks: Task[] }) {
  const { toast } = useToast();
  const [recipient, setRecipient] = useState("");
  const [when, setWhen] = useState("");
  const [purpose, setPurpose] = useState("");
  const [recurrence, setRecurrence] = useState("none");
  const create = useMutation({
    mutationFn: async () =>
      (await apiRequest("POST", "/api/admin/lithelp/tasks/scheduled-call", {
        recipient, scheduledAt: new Date(when).toISOString(), purpose: purpose || null, recurrence,
      })).json(),
    onSuccess: () => {
      refreshAll();
      setRecipient(""); setWhen(""); setPurpose(""); setRecurrence("none");
      toast({ title: "Call scheduled (simulated)" });
    },
    onError: (e: Error) => toast({ title: "Could not schedule", description: e.message, variant: "destructive" }),
  });
  const calls = tasks.filter((t) => t.kind === "scheduled_call");
  return (
    <Card data-testid="section-scheduled-calls">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><CalendarClock className="h-4 w-4" /> Scheduled calls</CardTitle>
        <CardDescription>Plan outgoing calls to clients, witnesses, opposing counsel, or courts. No call is actually dialed.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="grid gap-3 md:grid-cols-2"
          onSubmit={(e) => { e.preventDefault(); if (!recipient.trim() || !when) { toast({ title: "Add a recipient and a date/time", variant: "destructive" }); return; } create.mutate(); }}
        >
          <div className="space-y-1">
            <Label htmlFor="lh-recipient">Recipient</Label>
            <Input id="lh-recipient" value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="e.g. Opposing counsel, Dept. 12 clerk" data-testid="input-call-recipient" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="lh-when">Date & time</Label>
            <Input id="lh-when" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} data-testid="input-call-datetime" />
          </div>
          <div className="space-y-1 md:col-span-2">
            <Label htmlFor="lh-purpose">Purpose or script</Label>
            <Textarea id="lh-purpose" rows={2} value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="e.g. Confirm the deposition date and discovery schedule" data-testid="input-call-purpose" />
          </div>
          <div className="space-y-1">
            <Label>Recurrence</Label>
            <Select value={recurrence} onValueChange={setRecurrence}>
              <SelectTrigger data-testid="select-call-recurrence"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">None</SelectItem>
                <SelectItem value="daily">Daily</SelectItem>
                <SelectItem value="weekly">Weekly</SelectItem>
                <SelectItem value="monthly">Monthly</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={create.isPending} data-testid="button-schedule-call">
              {create.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Plus className="h-4 w-4 mr-1" />} Schedule call
            </Button>
          </div>
        </form>
        <div className="space-y-2" data-testid="list-scheduled-calls">
          {calls.length === 0 ? (
            <p className="text-sm text-muted-foreground">No scheduled calls yet.</p>
          ) : calls.map((t) => <TaskCard key={t.id} task={t} />)}
        </div>
      </CardContent>
    </Card>
  );
}

function IncomingCalls({ settings }: { settings: Settings }) {
  const save = useSaveSettings();
  const { toast } = useToast();
  const [greeting, setGreeting] = useState(settings.greeting);
  const [instructions, setInstructions] = useState(settings.instructions);
  const [forwardTo, setForwardTo] = useState(settings.forwardTo);
  useEffect(() => { setGreeting(settings.greeting); setInstructions(settings.instructions); setForwardTo(settings.forwardTo); },
    [settings.greeting, settings.instructions, settings.forwardTo]);
  return (
    <Card data-testid="section-incoming-calls">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><PhoneIncoming className="h-4 w-4" /> Incoming calls & actions</CardTitle>
        <CardDescription>Choose when LitHelp steps in and what it does. Settings only — no call is answered.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <Label>When LitHelp handles a call</Label>
          <Select value={settings.incomingTrigger} onValueChange={(v) => save.mutate({ incomingTrigger: v })}>
            <SelectTrigger data-testid="select-incoming-trigger"><SelectValue /></SelectTrigger>
            <SelectContent>{TRIGGERS.map((t) => <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Action</Label>
          <Select value={settings.incomingAction} onValueChange={(v) => save.mutate({ incomingAction: v })}>
            <SelectTrigger data-testid="select-incoming-action"><SelectValue /></SelectTrigger>
            <SelectContent>{ACTIONS.map((a) => <SelectItem key={a.id} value={a.id}>{a.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {settings.incomingAction === "forward" && (
          <div className="space-y-1 md:col-span-2">
            <Label htmlFor="lh-forward">Forward to</Label>
            <Input id="lh-forward" value={forwardTo} onChange={(e) => setForwardTo(e.target.value)} placeholder="e.g. Paralegal desk" data-testid="input-forward-to" />
          </div>
        )}
        <div className="space-y-1 md:col-span-2">
          <Label htmlFor="lh-greeting">Greeting</Label>
          <Textarea id="lh-greeting" rows={2} value={greeting} onChange={(e) => setGreeting(e.target.value)} placeholder="You've reached counsel's office. LitHelp is assisting with this call…" data-testid="input-greeting" />
        </div>
        <div className="space-y-1 md:col-span-2">
          <Label htmlFor="lh-instructions">Instructions</Label>
          <Textarea id="lh-instructions" rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="e.g. Always ask for the case name and any deadline mentioned" data-testid="input-instructions" />
        </div>
        <div className="md:col-span-2">
          <Button
            size="sm"
            disabled={save.isPending}
            onClick={() => save.mutate({ greeting, instructions, forwardTo }, { onSuccess: () => toast({ title: "Incoming-call settings saved" }) })}
            data-testid="button-save-incoming"
          >
            {save.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : null} Save greeting & instructions
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function VoiceSection({ settings, voices }: { settings: Settings; voices: Voice[] }) {
  const save = useSaveSettings();
  return (
    <Card data-testid="section-voice">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><Mic className="h-4 w-4" /> Voice</CardTitle>
        <CardDescription>Pick the voice LitHelp would speak with, and a voice mode. Modes are saved as a preference only — no audio processing is applied.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <Label>Voice mode</Label>
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={settings.voiceMode}
            onValueChange={(v) => v && save.mutate({ voiceMode: v as VoiceMode })}
            className="justify-start"
            data-testid="toggle-voice-mode"
          >
            {(Object.keys(MODE_LABELS) as VoiceMode[]).map((m) => (
              <ToggleGroupItem key={m} value={m} data-testid={`toggle-mode-${m}`} aria-label={MODE_LABELS[m]}>{MODE_LABELS[m]}</ToggleGroupItem>
            ))}
          </ToggleGroup>
          <p className="text-xs text-muted-foreground" data-testid="text-current-mode">Current: {MODE_LABELS[settings.voiceMode]}</p>
        </div>
        <div className="space-y-1">
          <Label>Voice</Label>
          <Select value={settings.voice} onValueChange={(v) => save.mutate({ voice: v })}>
            <SelectTrigger data-testid="select-voice"><SelectValue /></SelectTrigger>
            <SelectContent>
              {voices.map((v) => (
                <SelectItem key={v.id} value={v.id} data-testid={`option-voice-${v.id}`}>
                  {v.label}{v.kind === "preset" ? " (preset)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardContent>
    </Card>
  );
}

function AcrTasks({ tasks }: { tasks: Task[] }) {
  const { toast } = useToast();
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/admin/lithelp/tasks/acr", { description })).json(),
    onSuccess: () => { refreshAll(); setDescription(""); toast({ title: "LitHelp task saved" }); },
    onError: (e: Error) => toast({ title: "Could not save task", description: e.message, variant: "destructive" }),
  });
  const acr = tasks.filter((t) => t.kind === "acr_task");
  return (
    <Card data-testid="section-acr-tasks">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><ListChecks className="h-4 w-4" /> Describe a task (personal call routing)</CardTitle>
        <CardDescription>In plain language, describe what your personal Advanced Call Routing (ACR) setup should do. LitHelp turns it into a summary card.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. When the court clerk calls and I'm in a hearing, take a message and text me a summary."
            data-testid="input-acr-description"
          />
          <Button size="sm" disabled={create.isPending || description.trim().length < 5} onClick={() => create.mutate()} data-testid="button-save-acr">
            {create.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Plus className="h-4 w-4 mr-1" />} Save task
          </Button>
        </div>
        <div className="space-y-2" data-testid="list-acr-tasks">
          {acr.length === 0 ? <p className="text-sm text-muted-foreground">No tasks yet.</p> : acr.map((t) => <TaskCard key={t.id} task={t} />)}
        </div>
      </CardContent>
    </Card>
  );
}

function DemoReports() {
  const reports = useQuery<(Report & { taskTitle: string; taskKind: string })[]>({ queryKey: [REPORTS_KEY] });
  const [openId, setOpenId] = useState<number | null>(null);
  return (
    <Card data-testid="section-demo-reports">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><FileText className="h-4 w-4" /> Demo reports</CardTitle>
        <CardDescription>Example outputs generated from your tasks. All content is invented demo data and is removed by “Clear demo data”.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2" data-testid="list-demo-reports">
        {reports.isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : !reports.data?.length ? (
          <p className="text-sm text-muted-foreground">No demo reports yet. Press “Generate demo output” on a task.</p>
        ) : reports.data.map((r) => (
          <div key={r.id} className="border rounded-md p-3 space-y-2" data-testid={`row-report-${r.id}`}>
            <button type="button" className="w-full flex items-center justify-between gap-2 text-left" onClick={() => setOpenId(openId === r.id ? null : r.id)}>
              <span className="text-sm font-medium">{r.taskTitle}</span>
              <span className="flex items-center gap-2">
                <DemoBadge />
                <span className="text-xs text-muted-foreground">{new Date(r.createdAt).toLocaleString()}</span>
                {openId === r.id ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </span>
            </button>
            {openId === r.id && <ReportView report={r} />}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function DemoReading({ settings, voices }: { settings: Settings; voices: Voice[] }) {
  const passage = useQuery<{ title: string; text: string; sourceUrl?: string; attribution: string }>({ queryKey: ["/api/admin/lithelp/demo-reading"] });
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioVoice, setAudioVoice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const play = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/admin/lithelp/demo-reading/audio", { voice: settings.voice })).json(),
    onSuccess: (d: { url: string; voice: string }) => { setError(null); setAudioUrl(d.url); setAudioVoice(d.voice); },
    onError: (e: Error) => { setAudioUrl(null); setError(e.message); },
  });
  const voiceName = voices.find((v) => v.id === settings.voice)?.label ?? settings.voice;
  const stale = audioUrl && audioVoice !== settings.voice;
  return (
    <Card data-testid="section-demo-reading">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base"><Volume2 className="h-4 w-4" /> Demo: legal passage read aloud</CardTitle>
        <CardDescription>Hear how LitHelp would sound reading a short overview of its BallsDeep legal skill set.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {passage.data ? (
          <>
            <div className="text-sm font-medium">{passage.data.title}</div>
            <blockquote className="border-l-2 pl-3 text-sm italic text-muted-foreground" data-testid="text-demo-passage">{passage.data.text}</blockquote>
            <p className="text-xs text-muted-foreground">
              {passage.data.attribution}
              {passage.data.sourceUrl ? (
                <>
                  {" "}
                  <a href={passage.data.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline inline-flex items-center gap-0.5" data-testid="link-demo-source">
                    Source <ExternalLink className="h-3 w-3" />
                  </a>
                </>
              ) : null}
            </p>
          </>
        ) : <Loader2 className="h-4 w-4 animate-spin" />}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => play.mutate()} disabled={play.isPending} data-testid="button-play-demo">
            {play.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Play className="h-4 w-4 mr-1" />}
            {play.isPending ? "Generating audio…" : "Play"}
          </Button>
          <Badge variant="secondary" className="text-[11px]" data-testid="text-demo-voice">Voice: {voiceName}</Badge>
          <Badge variant="outline" className="text-[11px]" data-testid="text-demo-mode">Mode: {MODE_LABELS[settings.voiceMode]} (label only)</Badge>
        </div>
        {error && <p className="text-sm text-destructive" data-testid="text-demo-audio-error">{error}</p>}
        {audioUrl && !stale && (
          <audio key={audioUrl} src={audioUrl} controls autoPlay className="w-full" data-testid="audio-demo-reading" />
        )}
      </CardContent>
    </Card>
  );
}

export default function AdminLitHelp() {
  const settingsQ = useQuery<{ settings: Settings }>({ queryKey: [SETTINGS_KEY] });
  const voicesQ = useQuery<{ voices: Voice[] }>({ queryKey: ["/api/admin/lithelp/voices"] });
  // Poll so time-based simulated status advances show up without a reload.
  const tasksQ = useQuery<Task[]>({ queryKey: [TASKS_KEY], refetchInterval: 30_000 });
  const settings = settingsQ.data?.settings;
  const voices = useMemo(() => voicesQ.data?.voices ?? [], [voicesQ.data]);
  const tasks = tasksQ.data ?? [];

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-6">
        <div className="space-y-2">
          <Link href="/admin">
            <Button variant="ghost" size="sm" className="-ml-2" data-testid="link-back-admin"><ArrowLeft className="h-4 w-4 mr-1" /> Admin</Button>
          </Link>
          <h1 className="text-2xl font-bold flex items-center gap-2" data-testid="text-page-title">
            <Scale className="h-6 w-6 text-amber-700" /> LitHelp — Litigation Help
          </h1>
          <p className="text-sm text-muted-foreground max-w-3xl" data-testid="text-page-description">
            LitHelp is short for <strong>Litigation Help</strong>: a call assistant for litigation work, such as calls with clients,
            witnesses, opposing counsel, or courts. Schedule calls, decide how incoming calls are handled, pick a voice, and
            describe your personal call routing in plain language. This is a demonstration — no real calls are made or received,
            statuses are simulated, and generated reports are demo data.
          </p>
        </div>

        <LitHelpAgentChat initiallyExpanded />

        {settingsQ.isError ? (
          <p className="text-sm text-destructive">Could not load LitHelp settings: {(settingsQ.error as Error).message}</p>
        ) : !settings ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
        ) : (
          <>
            <ScheduledCalls tasks={tasks} />
            <IncomingCalls settings={settings} />
            <VoiceSection settings={settings} voices={voices} />
            <AcrTasks tasks={tasks} />
            <DemoReports />
            <DemoReading settings={settings} voices={voices} />
          </>
        )}
      </div>
    </div>
  );
}
