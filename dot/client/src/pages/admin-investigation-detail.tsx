import { useState, useMemo, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation, useRoute } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  ArrowLeft,
  Search,
  RotateCcw,
  CheckCircle2,
  Plus,
  Trash2,
  PlayCircle,
  AlertCircle,
  GitCompare,
  Camera,
  ListChecks,
  StickyNote,
  Activity as ActivityIcon,
  Lightbulb,
  Paperclip,
  Upload,
  Download,
  FileText,
  Image as ImageIcon,
  Film,
  X,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  INVESTIGATION_STATUSES,
  INVESTIGATION_RESOLUTIONS,
  type Investigation,
  type InvestigationSnapshot,
  type InvestigationReproStep,
  type InvestigationActivity,
  type InvestigationAttachment,
} from "@shared/schema";

const STATUS_LABEL: Record<string, string> = {
  open: "Open",
  investigating: "Investigating",
  awaiting_verification: "Awaiting verification",
  closed: "Closed",
};
const STATUS_COLOR: Record<string, string> = {
  open: "bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200",
  investigating: "bg-blue-100 text-blue-900 dark:bg-blue-900/30 dark:text-blue-200",
  awaiting_verification: "bg-purple-100 text-purple-900 dark:bg-purple-900/30 dark:text-purple-200",
  closed: "bg-emerald-100 text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-200",
};
const RESOLUTION_LABEL: Record<string, string> = {
  fixed: "Fixed",
  cannot_reproduce: "Cannot reproduce",
  duplicate: "Duplicate",
  wont_fix: "Won't fix",
};

interface DetailResponse {
  investigation: Investigation;
  snapshots: InvestigationSnapshot[];
  reproSteps: InvestigationReproStep[];
  activity: InvestigationActivity[];
  attachments: InvestigationAttachment[];
}

function attachmentIcon(mime: string) {
  if (mime.startsWith("image/")) return ImageIcon;
  if (mime.startsWith("video/")) return Film;
  return FileText;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function flattenForDiff(obj: any, prefix = ""): Record<string, any> {
  const out: Record<string, any> = {};
  if (obj === null || obj === undefined) {
    out[prefix || "$"] = obj;
    return out;
  }
  if (Array.isArray(obj)) {
    out[`${prefix}.length`] = obj.length;
    for (let i = 0; i < obj.length; i++) {
      const child = obj[i];
      if (child && typeof child === "object" && "id" in child) {
        Object.assign(out, flattenForDiff(child, `${prefix}[${child.id}]`));
      } else {
        Object.assign(out, flattenForDiff(child, `${prefix}[${i}]`));
      }
    }
    return out;
  }
  if (typeof obj === "object") {
    for (const k of Object.keys(obj)) {
      Object.assign(out, flattenForDiff(obj[k], prefix ? `${prefix}.${k}` : k));
    }
    return out;
  }
  out[prefix || "$"] = obj;
  return out;
}

function clientDiff(before: any, after: any) {
  const a = flattenForDiff(before || {});
  const b = flattenForDiff(after || {});
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: { path: string; before: any; after: any; kind: "added" | "removed" | "changed" }[] = [];
  keys.forEach((k) => {
    const inA = k in a;
    const inB = k in b;
    if (inA && !inB) out.push({ path: k, before: a[k], after: undefined, kind: "removed" });
    else if (!inA && inB) out.push({ path: k, before: undefined, after: b[k], kind: "added" });
    else if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push({ path: k, before: a[k], after: b[k], kind: "changed" });
  });
  out.sort((x, y) => x.path.localeCompare(y.path));
  return out;
}

export default function AdminInvestigationDetail() {
  const [, navigate] = useLocation();
  const [, params] = useRoute("/admin/investigations/:id");
  const id = params?.id;
  const { toast } = useToast();

  const { data, isLoading } = useQuery<DetailResponse>({
    queryKey: ["/api/investigations", id],
    queryFn: async () => {
      const res = await fetch(`/api/investigations/${id}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load investigation");
      return res.json();
    },
    enabled: !!id,
  });

  const inv = data?.investigation;
  const snapshots = data?.snapshots ?? [];
  const reproSteps = data?.reproSteps ?? [];
  const activity = data?.activity ?? [];
  const attachments = data?.attachments ?? [];

  const recheckMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/investigations/${id}/recheck`, {});
      return res.json();
    },
    onSuccess: (r: any) => {
      toast({ title: "Re-check complete", description: `${r.diffVsLatest?.length ?? 0} fields changed since last snapshot.` });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations", id] });
    },
    onError: (err: any) => toast({ title: "Re-check failed", description: err?.message, variant: "destructive" }),
  });

  const updateStatusMutation = useMutation({
    mutationFn: async (status: string) => {
      const res = await apiRequest("PATCH", `/api/investigations/${id}`, { status });
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/investigations", id] }),
  });

  const reopenMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/investigations/${id}/reopen`, {});
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Investigation reopened" });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations", id] });
    },
  });

  const [showClose, setShowClose] = useState(false);

  if (isLoading || !inv) {
    return (
      <div className="container mx-auto p-6 max-w-6xl">
        <Skeleton className="h-10 w-1/3 mb-4" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  return (
    <div className="container mx-auto p-4 sm:p-6 max-w-6xl">
      <div className="mb-4">
        <Link href="/admin/investigations">
          <Button variant="ghost" size="sm" className="-ml-2 gap-1">
            <ArrowLeft className="h-4 w-4" /> Back to Investigations
          </Button>
        </Link>
      </div>

      <Card className="mb-4">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <Badge className={STATUS_COLOR[inv.status]}>{STATUS_LABEL[inv.status] ?? inv.status}</Badge>
                <Badge variant="outline">{inv.severity}</Badge>
                {inv.resolution && <Badge variant="secondary">{RESOLUTION_LABEL[inv.resolution] ?? inv.resolution}</Badge>}
                {inv.tags?.map((t) => (
                  <Badge key={t} variant="outline" className="text-[10px]">{t}</Badge>
                ))}
              </div>
              <CardTitle className="mt-2 text-xl flex items-center gap-2">
                <Search className="h-5 w-5 text-blue-600" />
                {inv.title}
              </CardTitle>
              <CardDescription className="mt-1 flex flex-wrap gap-3 text-xs">
                {inv.subscriberLabel && <span>Subscriber: <span className="font-mono">{inv.subscriberLabel}</span></span>}
                {inv.ticketLabel && <span>Ticket: <span className="font-mono">{inv.ticketLabel}</span></span>}
                {inv.createdAt && <span>Created {new Date(inv.createdAt).toLocaleString()}</span>}
              </CardDescription>
            </div>
            <div className="flex gap-2 flex-wrap">
              {inv.status !== "closed" && (
                <>
                  <Select value={inv.status} onValueChange={(v) => updateStatusMutation.mutate(v)}>
                    <SelectTrigger className="w-44 h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {INVESTIGATION_STATUSES.filter((s) => s !== "closed").map((s) => (
                        <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    onClick={() => recheckMutation.mutate()}
                    disabled={recheckMutation.isPending || !inv.subscriberId}
                    variant="outline"
                    size="sm"
                    data-testid="button-recheck"
                  >
                    <RotateCcw className={`h-4 w-4 mr-1 ${recheckMutation.isPending ? "animate-spin" : ""}`} />
                    Re-check now
                  </Button>
                  <Button onClick={() => setShowClose(true)} size="sm" data-testid="button-close-investigation">
                    <CheckCircle2 className="h-4 w-4 mr-1" />
                    Close
                  </Button>
                </>
              )}
              {inv.status === "closed" && (
                <Button onClick={() => reopenMutation.mutate()} variant="outline" size="sm" data-testid="button-reopen">
                  Reopen
                </Button>
              )}
            </div>
          </div>
        </CardHeader>
      </Card>

      <Tabs defaultValue="overview">
        <TabsList className="w-full justify-start flex-wrap h-auto">
          <TabsTrigger value="overview" className="gap-1"><AlertCircle className="h-3.5 w-3.5" />Overview</TabsTrigger>
          <TabsTrigger value="snapshot" className="gap-1"><Camera className="h-3.5 w-3.5" />Snapshot</TabsTrigger>
          <TabsTrigger value="reproduction" className="gap-1"><PlayCircle className="h-3.5 w-3.5" />Reproduction</TabsTrigger>
          <TabsTrigger value="verification" className="gap-1"><GitCompare className="h-3.5 w-3.5" />Verification</TabsTrigger>
          <TabsTrigger value="attachments" className="gap-1" data-testid="tab-attachments">
            <Paperclip className="h-3.5 w-3.5" />
            Attachments{attachments.length > 0 ? ` (${attachments.length})` : ""}
          </TabsTrigger>
          <TabsTrigger value="activity" className="gap-1"><ActivityIcon className="h-3.5 w-3.5" />Activity</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="mt-4">
          <OverviewTab inv={inv} />
        </TabsContent>
        <TabsContent value="snapshot" className="mt-4">
          <SnapshotTab snapshots={snapshots} />
        </TabsContent>
        <TabsContent value="reproduction" className="mt-4">
          <ReproductionTab investigationId={inv.id} inv={inv} steps={reproSteps} disabled={inv.status === "closed"} />
        </TabsContent>
        <TabsContent value="verification" className="mt-4">
          <VerificationTab snapshots={snapshots} />
        </TabsContent>
        <TabsContent value="attachments" className="mt-4">
          <AttachmentsTab
            investigationId={inv.id}
            attachments={attachments}
            disabled={inv.status === "closed"}
          />
        </TabsContent>
        <TabsContent value="activity" className="mt-4">
          <ActivityTab
            investigationId={inv.id}
            activity={activity}
            attachments={attachments}
            disabled={inv.status === "closed"}
          />
        </TabsContent>
      </Tabs>

      <CloseDialog open={showClose} onOpenChange={setShowClose} inv={inv} />
    </div>
  );
}

function OverviewTab({ inv }: { inv: Investigation }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Summary</CardTitle></CardHeader>
        <CardContent>
          <p className="text-sm whitespace-pre-wrap">{inv.summary || <span className="text-muted-foreground">No summary provided.</span>}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Environment</CardTitle></CardHeader>
        <CardContent>
          <p className="text-sm whitespace-pre-wrap">{inv.environment || <span className="text-muted-foreground">Not specified.</span>}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Expected behavior</CardTitle></CardHeader>
        <CardContent>
          <p className="text-sm whitespace-pre-wrap">{inv.expectedBehavior || <span className="text-muted-foreground">Not specified.</span>}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-sm">Actual behavior</CardTitle></CardHeader>
        <CardContent>
          <p className="text-sm whitespace-pre-wrap">{inv.actualBehavior || <span className="text-muted-foreground">Not specified.</span>}</p>
        </CardContent>
      </Card>
      {inv.resolution && (
        <Card className="md:col-span-2 border-emerald-200 dark:border-emerald-900/40">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Resolution: {RESOLUTION_LABEL[inv.resolution] ?? inv.resolution}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {inv.resolutionNotes && <p className="text-sm whitespace-pre-wrap">{inv.resolutionNotes}</p>}
            {inv.retrospectiveId && (
              <Link href="/admin/retrospectives">
                <Button variant="outline" size="sm" className="gap-1">
                  <Lightbulb className="h-3.5 w-3.5" />
                  View linked retrospective
                </Button>
              </Link>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function SnapshotTab({ snapshots }: { snapshots: InvestigationSnapshot[] }) {
  const [selectedId, setSelectedId] = useState<string | undefined>(snapshots[0]?.id);
  const selected = snapshots.find((s) => s.id === selectedId) ?? snapshots[0];

  if (snapshots.length === 0) {
    return (
      <Card><CardContent className="py-12 text-center text-sm text-muted-foreground">No snapshot captured yet. Use "Re-check now" to capture one.</CardContent></Card>
    );
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
      <Card className="md:col-span-1">
        <CardHeader className="pb-2"><CardTitle className="text-sm">Snapshots ({snapshots.length})</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {snapshots.map((s) => (
            <div
              key={s.id}
              onClick={() => setSelectedId(s.id)}
              className={`border rounded p-2 cursor-pointer text-xs ${selected?.id === s.id ? "bg-muted" : "hover:bg-muted/40"}`}
              data-testid={`snapshot-row-${s.id}`}
            >
              <div className="flex items-center justify-between">
                <Badge variant="outline" className="text-[10px]">{s.kind}</Badge>
                <span className="text-muted-foreground">{s.capturedAt && new Date(s.capturedAt).toLocaleString()}</span>
              </div>
              {s.summary && <p className="mt-1 text-muted-foreground line-clamp-2">{s.summary}</p>}
            </div>
          ))}
        </CardContent>
      </Card>
      <Card className="md:col-span-2">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Frozen state</CardTitle>
          <CardDescription className="text-xs">{selected?.summary}</CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="text-[11px] bg-muted/40 rounded p-3 overflow-x-auto max-h-[60vh]">
            {selected ? JSON.stringify(selected.payload, null, 2) : ""}
          </pre>
        </CardContent>
      </Card>
    </div>
  );
}

interface ReproDraft {
  description: string;
  expectedResult: string;
  actualResult: string;
}

function ReproductionTab({
  investigationId,
  inv,
  steps,
  disabled,
}: {
  investigationId: string;
  inv: Investigation;
  steps: InvestigationReproStep[];
  disabled: boolean;
}) {
  const [drafts, setDrafts] = useState<ReproDraft[]>(() =>
    steps.map((s) => ({
      description: s.description,
      expectedResult: s.expectedResult ?? "",
      actualResult: s.actualResult ?? "",
    })),
  );
  const [expected, setExpected] = useState(inv.expectedBehavior ?? "");
  const [actual, setActual] = useState(inv.actualBehavior ?? "");
  const [environment, setEnvironment] = useState(inv.environment ?? "");
  const { toast } = useToast();

  const saveStepsMutation = useMutation({
    mutationFn: async () => {
      const body = {
        steps: drafts
          .map((d) => ({
            description: d.description.trim(),
            expectedResult: d.expectedResult.trim() || null,
            actualResult: d.actualResult.trim() || null,
          }))
          .filter((d) => d.description.length > 0),
      };
      const res = await apiRequest("PUT", `/api/investigations/${investigationId}/repro-steps`, body);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Reproduction steps saved" });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations", investigationId] });
    },
  });

  const saveContextMutation = useMutation({
    mutationFn: async () => {
      const body = {
        expectedBehavior: expected,
        actualBehavior: actual,
        environment,
      };
      const res = await apiRequest("PATCH", `/api/investigations/${investigationId}`, body);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Reproduction context saved" });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations", investigationId] });
    },
  });

  const updateDraft = (idx: number, patch: Partial<ReproDraft>) => {
    setDrafts(drafts.map((d, i) => (i === idx ? { ...d, ...patch } : d)));
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            <PlayCircle className="h-4 w-4" />
            Reproduction context
          </CardTitle>
          <CardDescription className="text-xs">
            Top-level expected vs actual behavior and the environment the incident occurred in.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Expected behavior</Label>
              <Textarea
                value={expected}
                onChange={(e) => setExpected(e.target.value)}
                rows={3}
                disabled={disabled}
                data-testid="textarea-expected-behavior"
              />
            </div>
            <div>
              <Label className="text-xs">Actual behavior</Label>
              <Textarea
                value={actual}
                onChange={(e) => setActual(e.target.value)}
                rows={3}
                disabled={disabled}
                data-testid="textarea-actual-behavior"
              />
            </div>
          </div>
          <div>
            <Label className="text-xs">Environment</Label>
            <Textarea
              value={environment}
              onChange={(e) => setEnvironment(e.target.value)}
              rows={3}
              placeholder="Device, OS, region, network, plan, time-of-day..."
              disabled={disabled}
              data-testid="textarea-environment"
            />
          </div>
          <div className="flex justify-end">
            <Button
              onClick={() => saveContextMutation.mutate()}
              disabled={saveContextMutation.isPending || disabled}
              size="sm"
              data-testid="button-save-context"
            >
              {saveContextMutation.isPending ? "Saving..." : "Save context"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            <ListChecks className="h-4 w-4" />
            Reproduction steps
          </CardTitle>
          <CardDescription className="text-xs">
            Ordered steps. Each step can record what was expected vs what actually happened at that step.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {drafts.map((d, i) => (
            <div key={i} className="border rounded p-3 space-y-2">
              <div className="flex items-start gap-2">
                <span className="text-xs text-muted-foreground font-mono mt-2 w-6">{i + 1}.</span>
                <Textarea
                  value={d.description}
                  onChange={(e) => updateDraft(i, { description: e.target.value })}
                  rows={2}
                  className="flex-1"
                  placeholder="Step description"
                  disabled={disabled}
                  data-testid={`textarea-repro-${i}`}
                />
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setDrafts(drafts.filter((_, idx) => idx !== i))}
                  disabled={disabled}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 ml-8">
                <div>
                  <Label className="text-[10px] text-muted-foreground">Expected at this step</Label>
                  <Textarea
                    value={d.expectedResult}
                    onChange={(e) => updateDraft(i, { expectedResult: e.target.value })}
                    rows={2}
                    disabled={disabled}
                    data-testid={`textarea-repro-expected-${i}`}
                  />
                </div>
                <div>
                  <Label className="text-[10px] text-muted-foreground">Actual at this step</Label>
                  <Textarea
                    value={d.actualResult}
                    onChange={(e) => updateDraft(i, { actualResult: e.target.value })}
                    rows={2}
                    disabled={disabled}
                    data-testid={`textarea-repro-actual-${i}`}
                  />
                </div>
              </div>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDrafts([...drafts, { description: "", expectedResult: "", actualResult: "" }])}
            disabled={disabled}
          >
            <Plus className="h-4 w-4 mr-1" /> Add step
          </Button>
          <div className="flex justify-end">
            <Button
              onClick={() => saveStepsMutation.mutate()}
              disabled={saveStepsMutation.isPending || disabled}
              data-testid="button-save-repro"
            >
              {saveStepsMutation.isPending ? "Saving..." : "Save reproduction steps"}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function VerificationTab({ snapshots }: { snapshots: InvestigationSnapshot[] }) {
  // snapshots ordered desc by capturedAt
  const initial = snapshots[snapshots.length - 1];
  const latest = snapshots[0];
  const [beforeId, setBeforeId] = useState<string | undefined>(initial?.id);
  const [afterId, setAfterId] = useState<string | undefined>(latest?.id);

  const before = snapshots.find((s) => s.id === beforeId);
  const after = snapshots.find((s) => s.id === afterId);
  const diff = useMemo(() => (before && after ? clientDiff(before.payload, after.payload) : []), [before, after]);

  if (snapshots.length < 2) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          {snapshots.length === 0
            ? "No snapshots yet. Capture one with Re-check now."
            : "Capture another snapshot with Re-check now to compare against the initial state."}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          <GitCompare className="h-4 w-4" /> Snapshot diff
        </CardTitle>
        <CardDescription className="text-xs">Compare any two captures to verify whether the incident persists.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label className="text-xs">Before</Label>
            <Select value={beforeId} onValueChange={setBeforeId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {snapshots.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.kind} · {s.capturedAt && new Date(s.capturedAt).toLocaleString()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="text-xs">After</Label>
            <Select value={afterId} onValueChange={setAfterId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {snapshots.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.kind} · {s.capturedAt && new Date(s.capturedAt).toLocaleString()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="text-xs text-muted-foreground">
          {diff.length} field{diff.length === 1 ? "" : "s"} changed
        </div>
        <div className="border rounded max-h-[60vh] overflow-y-auto">
          {diff.length === 0 ? (
            <div className="p-6 text-center text-sm text-muted-foreground">
              <CheckCircle2 className="h-6 w-6 mx-auto mb-2 text-emerald-500" />
              No differences — these snapshots are identical.
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-muted/50 sticky top-0">
                <tr className="text-left">
                  <th className="px-3 py-2 w-16">Kind</th>
                  <th className="px-3 py-2">Path</th>
                  <th className="px-3 py-2">Before</th>
                  <th className="px-3 py-2">After</th>
                </tr>
              </thead>
              <tbody>
                {diff.map((d, i) => (
                  <tr key={i} className="border-t" data-testid={`diff-row-${i}`}>
                    <td className="px-3 py-1.5">
                      <Badge
                        variant="outline"
                        className={
                          d.kind === "added"
                            ? "text-emerald-700 border-emerald-300"
                            : d.kind === "removed"
                            ? "text-red-700 border-red-300"
                            : "text-amber-700 border-amber-300"
                        }
                      >
                        {d.kind}
                      </Badge>
                    </td>
                    <td className="px-3 py-1.5 font-mono">{d.path}</td>
                    <td className="px-3 py-1.5 font-mono text-muted-foreground">{d.before === undefined ? "—" : JSON.stringify(d.before)}</td>
                    <td className="px-3 py-1.5 font-mono">{d.after === undefined ? "—" : JSON.stringify(d.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function AttachmentRow({
  attachment,
  onRemove,
  disabled,
}: {
  attachment: InvestigationAttachment;
  onRemove?: () => void;
  disabled?: boolean;
}) {
  const Icon = attachmentIcon(attachment.mimeType);
  const isImage = attachment.mimeType.startsWith("image/");
  return (
    <div
      className="border rounded p-2 flex items-start gap-2"
      data-testid={`attachment-${attachment.id}`}
    >
      {isImage ? (
        <a href={`${attachment.url}?inline=1`} target="_blank" rel="noreferrer" className="shrink-0">
          <img
            src={`${attachment.url}?inline=1`}
            alt={attachment.originalName}
            className="h-14 w-14 object-cover rounded border"
          />
        </a>
      ) : (
        <div className="h-14 w-14 rounded border bg-muted/40 flex items-center justify-center shrink-0">
          <Icon className="h-6 w-6 text-muted-foreground" />
        </div>
      )}
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate" title={attachment.originalName}>
          {attachment.originalName}
        </p>
        <p className="text-xs text-muted-foreground">
          {attachment.mimeType} · {formatBytes(attachment.size)}
          {attachment.createdAt ? ` · ${new Date(attachment.createdAt).toLocaleString()}` : ""}
        </p>
        {attachment.description && (
          <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{attachment.description}</p>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <a href={attachment.url} download={attachment.originalName}>
          <Button variant="ghost" size="icon" data-testid={`button-download-${attachment.id}`}>
            <Download className="h-4 w-4" />
          </Button>
        </a>
        {onRemove && (
          <Button
            variant="ghost"
            size="icon"
            disabled={disabled}
            onClick={onRemove}
            data-testid={`button-remove-attachment-${attachment.id}`}
          >
            <X className="h-4 w-4 text-destructive" />
          </Button>
        )}
      </div>
    </div>
  );
}

function AttachmentsTab({
  investigationId,
  attachments,
  disabled,
}: {
  investigationId: string;
  attachments: InvestigationAttachment[];
  disabled: boolean;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [description, setDescription] = useState("");
  const { toast } = useToast();

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      if (description.trim()) fd.append("description", description.trim());
      const res = await fetch(`/api/investigations/${investigationId}/attachments`, {
        method: "POST",
        body: fd,
        credentials: "include",
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error || `Upload failed (${res.status})`);
      }
      return res.json();
    },
    onSuccess: () => {
      setDescription("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      toast({ title: "Attachment uploaded" });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations", investigationId] });
    },
    onError: (err: any) =>
      toast({ title: "Upload failed", description: err?.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (attachmentId: string) => {
      const res = await apiRequest(
        "DELETE",
        `/api/investigations/${investigationId}/attachments/${attachmentId}`,
      );
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Attachment removed" });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations", investigationId] });
    },
    onError: (err: any) =>
      toast({ title: "Remove failed", description: err?.message, variant: "destructive" }),
  });

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) uploadMutation.mutate(f);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          <Paperclip className="h-4 w-4" /> Attachments
        </CardTitle>
        <CardDescription className="text-xs">
          Upload pcaps, screenshots, logs, or any other evidence (max 50&nbsp;MB per file).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!disabled && (
          <div className="border rounded p-3 space-y-2 bg-muted/20">
            <div>
              <Label className="text-xs">Description (optional)</Label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is this file?"
                disabled={uploadMutation.isPending}
                data-testid="input-attachment-description"
              />
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                onChange={handleFileChange}
                disabled={uploadMutation.isPending}
                className="hidden"
                data-testid="input-attachment-file"
              />
              <Button
                size="sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadMutation.isPending}
                data-testid="button-upload-attachment"
              >
                <Upload className="h-4 w-4 mr-1" />
                {uploadMutation.isPending ? "Uploading..." : "Upload file"}
              </Button>
              <span className="text-xs text-muted-foreground">
                Images, video, audio, PDFs, logs, pcaps, JSON, zip.
              </span>
            </div>
          </div>
        )}
        {attachments.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">No attachments yet.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {attachments.map((a) => (
              <AttachmentRow
                key={a.id}
                attachment={a}
                disabled={disabled || deleteMutation.isPending}
                onRemove={
                  disabled
                    ? undefined
                    : () => {
                        if (confirm(`Remove ${a.originalName}?`)) deleteMutation.mutate(a.id);
                      }
                }
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ActivityTab({
  investigationId,
  activity,
  attachments,
  disabled,
}: {
  investigationId: string;
  activity: InvestigationActivity[];
  attachments: InvestigationAttachment[];
  disabled: boolean;
}) {
  const [note, setNote] = useState("");
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const attachmentsByActivity = useMemo(() => {
    const m: Record<string, InvestigationAttachment[]> = {};
    for (const a of attachments) {
      if (a.activityId) {
        (m[a.activityId] ||= []).push(a);
      }
    }
    return m;
  }, [attachments]);
  const attachmentsById = useMemo(() => {
    const m: Record<string, InvestigationAttachment> = {};
    for (const a of attachments) m[a.id] = a;
    return m;
  }, [attachments]);

  const noteMutation = useMutation({
    mutationFn: async () => {
      const uploaded: string[] = [];
      for (const f of pendingFiles) {
        const fd = new FormData();
        fd.append("file", f);
        const res = await fetch(`/api/investigations/${investigationId}/attachments`, {
          method: "POST",
          body: fd,
          credentials: "include",
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err?.error || `Upload failed for ${f.name}`);
        }
        const json = await res.json();
        uploaded.push(json.id);
      }
      const res = await apiRequest("POST", `/api/investigations/${investigationId}/notes`, {
        message: note,
        attachmentIds: uploaded,
      });
      return res.json();
    },
    onSuccess: () => {
      setNote("");
      setPendingFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
      toast({ title: "Note added" });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations", investigationId] });
    },
    onError: (err: any) =>
      toast({ title: "Failed to add note", description: err?.message, variant: "destructive" }),
  });

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) setPendingFiles((prev) => [...prev, ...files]);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          <ActivityIcon className="h-4 w-4" /> Activity log
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {!disabled && (
          <div className="border rounded p-3 space-y-2 bg-muted/20">
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add a note..."
              rows={2}
              data-testid="textarea-add-note"
            />
            {pendingFiles.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {pendingFiles.map((f, i) => (
                  <Badge key={i} variant="secondary" className="gap-1">
                    <Paperclip className="h-3 w-3" />
                    {f.name}
                    <button
                      type="button"
                      onClick={() => setPendingFiles(pendingFiles.filter((_, j) => j !== i))}
                      className="ml-1"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  onChange={handleFileChange}
                  className="hidden"
                  data-testid="input-note-attachments"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={noteMutation.isPending}
                  data-testid="button-attach-to-note"
                >
                  <Paperclip className="h-4 w-4 mr-1" /> Attach
                </Button>
              </div>
              <Button
                onClick={() => noteMutation.mutate()}
                disabled={(!note.trim() && pendingFiles.length === 0) || noteMutation.isPending}
                size="sm"
                data-testid="button-submit-note"
              >
                <StickyNote className="h-4 w-4 mr-1" />
                {noteMutation.isPending ? "Saving..." : "Add note"}
              </Button>
            </div>
          </div>
        )}
        <div className="space-y-2">
          {activity.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">No activity yet.</p>
          ) : (
            activity.map((a) => {
              const linked = attachmentsByActivity[a.id] ?? [];
              const payload = (a.payload ?? {}) as Record<string, unknown>;
              const payloadAttachmentId =
                a.kind === "attachment_added" || a.kind === "attachment_removed"
                  ? (payload.attachmentId as string | undefined)
                  : undefined;
              const inlineAttachment = payloadAttachmentId
                ? attachmentsById[payloadAttachmentId]
                : undefined;
              const showRawPayload =
                Object.keys(payload).length > 0 &&
                !payloadAttachmentId &&
                !(a.kind === "note" && Array.isArray((payload as any).attachmentIds));
              return (
                <div key={a.id} className="border-l-2 border-muted pl-3 py-1">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant="outline" className="text-[10px]">{a.kind}</Badge>
                    <span>{a.createdAt && new Date(a.createdAt).toLocaleString()}</span>
                  </div>
                  {a.message && <p className="text-sm mt-1 whitespace-pre-wrap">{a.message}</p>}
                  {linked.length > 0 && (
                    <div className="mt-2 grid grid-cols-1 md:grid-cols-2 gap-2">
                      {linked.map((att) => (
                        <AttachmentRow key={att.id} attachment={att} />
                      ))}
                    </div>
                  )}
                  {inlineAttachment && (
                    <div className="mt-2">
                      <AttachmentRow attachment={inlineAttachment} />
                    </div>
                  )}
                  {showRawPayload ? (
                    <pre className="text-[10px] bg-muted/30 rounded p-1.5 mt-1 overflow-x-auto">
                      {JSON.stringify(a.payload, null, 2)}
                    </pre>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function CloseDialog({
  open,
  onOpenChange,
  inv,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  inv: Investigation;
}) {
  const { toast } = useToast();
  const [resolution, setResolution] = useState<string>("fixed");
  const [notes, setNotes] = useState("");
  const [createRetro, setCreateRetro] = useState(true);
  const [retroEureka, setRetroEureka] = useState("");
  const [retroRoot, setRetroRoot] = useState("");

  const closeMutation = useMutation({
    mutationFn: async () => {
      const body: any = {
        resolution,
        resolutionNotes: notes || undefined,
        createRetrospective: createRetro,
        retrospective: createRetro
          ? {
              title: inv.title,
              whatHappened: inv.actualBehavior || inv.summary || inv.title,
              rootCause: retroRoot || undefined,
              eureka: retroEureka || undefined,
              tags: inv.tags || [],
            }
          : undefined,
      };
      const res = await apiRequest("POST", `/api/investigations/${inv.id}/close`, body);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Investigation closed" });
      onOpenChange(false);
      queryClient.invalidateQueries({ queryKey: ["/api/investigations", inv.id] });
      queryClient.invalidateQueries({ queryKey: ["/api/investigations"] });
    },
    onError: (err: any) => toast({ title: "Failed to close", description: err?.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Close Investigation</DialogTitle>
          <DialogDescription>Provide a resolution. Optionally create a retrospective for the lessons learned.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Resolution *</Label>
            <Select value={resolution} onValueChange={setResolution}>
              <SelectTrigger data-testid="select-resolution"><SelectValue /></SelectTrigger>
              <SelectContent>
                {INVESTIGATION_RESOLUTIONS.map((r) => (
                  <SelectItem key={r} value={r}>{RESOLUTION_LABEL[r] ?? r}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Resolution notes</Label>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} />
          </div>
          <div className="flex items-center justify-between border rounded p-3">
            <div>
              <Label className="text-sm">Create retrospective</Label>
              <p className="text-xs text-muted-foreground">
                Capture lessons learned in the Operations Retrospectives log. Any attachments on this
                investigation will be referenced in the retrospective.
              </p>
            </div>
            <Switch checked={createRetro} onCheckedChange={setCreateRetro} data-testid="switch-create-retrospective" />
          </div>
          {createRetro && (
            <div className="space-y-2 border rounded p-3 bg-muted/30">
              <div>
                <Label>Root cause</Label>
                <Textarea value={retroRoot} onChange={(e) => setRetroRoot(e.target.value)} rows={2} />
              </div>
              <div>
                <Label>Eureka (one-line takeaway)</Label>
                <Input value={retroEureka} onChange={(e) => setRetroEureka(e.target.value)} placeholder="What surprised us?" />
              </div>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => closeMutation.mutate()}
            disabled={closeMutation.isPending}
            data-testid="button-confirm-close"
          >
            {closeMutation.isPending ? "Closing..." : "Close investigation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
