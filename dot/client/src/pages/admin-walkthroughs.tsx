import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  ArrowLeft, Clapperboard, Play, RefreshCw, CheckCircle2, XCircle, Clock,
  Pencil, Plus, Trash2, ShieldAlert, ChevronDown, ChevronUp, Sparkles,
  FileText, Loader2, Wand2,
} from "lucide-react";

interface WalkthroughStep {
  label: string;
  path: string;
  caption: string;
  dwellMs?: number;
  scroll?: number;
  hoverSelectors?: string[];
}

interface WalkthroughRun {
  id: string;
  scenarioId: string;
  version: number;
  status: string;
  errorMessage: string | null;
  superseded: boolean;
  isStarter?: boolean;
  videoAssetId: string | null;
  screenshotAssetIds: string[] | null;
  routes: string[] | null;
  appVersion: string | null;
  demoEmail: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

interface Scenario {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  role: string;
  featureArea: string;
  steps: WalkthroughStep[];
  sortOrder: number;
  isActive: boolean;
  latestRun: WalkthroughRun | null;
  lastSuccessfulRun: WalkthroughRun | null;
}

const ACTIVE_STATUSES = new Set(["queued", "recording", "transcoding"]);

function RunStatusBadge({ run }: { run: WalkthroughRun | null }) {
  if (!run) {
    return <Badge variant="outline" data-testid="run-status-none">No request yet</Badge>;
  }
  const map: Record<string, { color: string; icon: any }> = {
    queued: { color: "bg-slate-100 text-slate-800", icon: Clock },
    recording: { color: "bg-blue-100 text-blue-800", icon: Clapperboard },
    transcoding: { color: "bg-amber-100 text-amber-800", icon: RefreshCw },
    ready: { color: "bg-green-100 text-green-800", icon: CheckCircle2 },
    failed: { color: "bg-red-100 text-red-800", icon: XCircle },
  };
  const { color, icon: Icon } = map[run.status] || map.queued;
  return (
    <Badge className={color} data-testid={`run-status-${run.status}`}>
      <Icon className="w-3 h-3 mr-1" /> {run.status === "transcoding" ? "processing" : run.status}
      {run.status === "ready" ? ` (v${run.version})` : ""}
    </Badge>
  );
}

function StepEditor({
  steps,
  onChange,
}: {
  steps: WalkthroughStep[];
  onChange: (steps: WalkthroughStep[]) => void;
}) {
  const update = (i: number, patch: Partial<WalkthroughStep>) => {
    const next = steps.map((s, j) => (j === i ? { ...s, ...patch } : s));
    onChange(next);
  };
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    const next = [...steps];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  return (
    <div className="space-y-3">
      {steps.map((s, i) => (
        <div key={i} className="border rounded-md p-3 space-y-2 bg-muted/30" data-testid={`step-editor-${i}`}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">Step {i + 1}</span>
            <div className="flex gap-1">
              <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => move(i, -1)} disabled={i === 0} data-testid={`step-up-${i}`}>
                <ChevronUp className="w-3 h-3" />
              </Button>
              <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => move(i, 1)} disabled={i === steps.length - 1} data-testid={`step-down-${i}`}>
                <ChevronDown className="w-3 h-3" />
              </Button>
              <Button size="icon" variant="ghost" className="h-6 w-6 text-red-600" onClick={() => onChange(steps.filter((_, j) => j !== i))} disabled={steps.length <= 1} data-testid={`step-delete-${i}`}>
                <Trash2 className="w-3 h-3" />
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Label</Label>
              <Input value={s.label} onChange={(e) => update(i, { label: e.target.value })} data-testid={`step-label-${i}`} />
            </div>
            <div>
              <Label className="text-xs">Route</Label>
              <Input value={s.path} onChange={(e) => update(i, { path: e.target.value })} placeholder="/admin/..." data-testid={`step-path-${i}`} />
            </div>
          </div>
          <div>
            <Label className="text-xs">Caption</Label>
            <Textarea rows={2} value={s.caption} onChange={(e) => update(i, { caption: e.target.value })} data-testid={`step-caption-${i}`} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Dwell (ms)</Label>
              <Input type="number" value={s.dwellMs ?? 6000} onChange={(e) => update(i, { dwellMs: Number(e.target.value) || 6000 })} data-testid={`step-dwell-${i}`} />
            </div>
            <div>
              <Label className="text-xs">Scroll (px)</Label>
              <Input type="number" value={s.scroll ?? 0} onChange={(e) => update(i, { scroll: Number(e.target.value) || 0 })} data-testid={`step-scroll-${i}`} />
            </div>
          </div>
        </div>
      ))}
      <Button
        variant="outline"
        size="sm"
        onClick={() => onChange([...steps, { label: "New step", path: "/", caption: "Describe what this step shows.", dwellMs: 6000 }])}
        data-testid="button-add-step"
      >
        <Plus className="w-3 h-3 mr-1" /> Add step
      </Button>
    </div>
  );
}

interface ComposedDraft {
  title: string;
  summary: string;
  content: string;
  audienceRole: string;
  category: string;
  tags: string[];
  market: string;
  aiGenerated: boolean;
  scenarioId: string;
  runId: string;
  runVersion: number;
}

interface LinkedArticle {
  id: string;
  title: string;
  status: string;
  currentVersion: number;
}

function GenerateArticleDialog({
  runId,
  open,
  onClose,
}: {
  runId: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const [draft, setDraft] = useState<ComposedDraft | null>(null);
  const [linked, setLinked] = useState<LinkedArticle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedArticleId, setSavedArticleId] = useState<string | null>(null);

  const loadPreview = async () => {
    if (!runId) return;
    setLoading(true);
    setError(null);
    setDraft(null);
    setSavedArticleId(null);
    try {
      const res = await apiRequest("POST", `/api/admin/walkthroughs/runs/${runId}/article/preview`, {});
      const data = await res.json();
      setDraft(data.draft);
      setLinked(data.linkedArticle ?? null);
    } catch (e: any) {
      setError(e?.message || "Failed to compose draft");
    } finally {
      setLoading(false);
    }
  };

  // Compose once per open.
  useEffect(() => {
    if (open && runId) {
      void loadPreview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, runId]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!draft || !runId) throw new Error("No draft to save");
      const res = await apiRequest("POST", `/api/admin/walkthroughs/runs/${runId}/article`, {
        title: draft.title,
        summary: draft.summary,
        content: draft.content,
        audienceRole: draft.audienceRole,
        category: draft.category,
        tags: draft.tags,
        market: draft.market,
        aiGenerated: draft.aiGenerated,
      });
      return res.json();
    },
    onSuccess: (data: any) => {
      setSavedArticleId(data?.data?.id ?? null);
      toast({
        title: data.action === "update" ? "Article regenerated" : "Draft article created",
        description:
          data.action === "update"
            ? "A new version was saved on the linked article. It is back in draft for review."
            : "The draft is ready for review in the CMS. It will not publish automatically.",
      });
    },
    onError: (e: Error) => toast({ title: "Save failed", description: e.message, variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-purple-600" />
            {linked ? "Regenerate KB article" : "Generate KB article"}
          </DialogTitle>
          <DialogDescription>
            AI drafts the prose around the captured video and screenshots. Review and edit before saving —
            the article lands as a draft and goes through the normal review workflow.
          </DialogDescription>
        </DialogHeader>

        {linked && (
          <div className="text-xs rounded-md border border-blue-200 bg-blue-50 dark:bg-blue-950/20 dark:border-blue-800 p-2" data-testid="linked-article-note">
            This scenario is already linked to article “{linked.title}” (v{linked.currentVersion}, {linked.status}).
            Saving will update it and record a new version.
          </div>
        )}

        {loading && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center" data-testid="compose-loading">
            <Loader2 className="w-4 h-4 animate-spin" /> Composing draft with AI…
          </div>
        )}
        {error && (
          <div className="text-sm text-red-600 py-2" data-testid="compose-error">
            {error}
            <Button size="sm" variant="outline" className="ml-2" onClick={loadPreview}>Retry</Button>
          </div>
        )}

        {draft && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Title</Label>
                <Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} data-testid="article-title" />
              </div>
              <div>
                <Label>Category</Label>
                <Input value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} data-testid="article-category" />
              </div>
              <div>
                <Label>Audience</Label>
                <Select value={draft.audienceRole} onValueChange={(v) => setDraft({ ...draft, audienceRole: v })}>
                  <SelectTrigger data-testid="article-audience"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Everyone</SelectItem>
                    <SelectItem value="support">Support</SelectItem>
                    <SelectItem value="retail">Retail</SelectItem>
                    <SelectItem value="engineer">Engineers</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Market</Label>
                <Select value={draft.market} onValueChange={(v) => setDraft({ ...draft, market: v })}>
                  <SelectTrigger data-testid="article-market"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All markets</SelectItem>
                    <SelectItem value="USA">USA</SelectItem>
                    <SelectItem value="MEX">MEX</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>Summary</Label>
              <Input value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} data-testid="article-summary" />
            </div>
            <div>
              <Label>Content (Markdown — video/screenshot embeds included)</Label>
              <Textarea
                rows={14}
                className="font-mono text-xs"
                value={draft.content}
                onChange={(e) => setDraft({ ...draft, content: e.target.value })}
                data-testid="article-content"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {draft.tags.map((t) => <Badge key={t} variant="outline" className="text-xs">{t}</Badge>)}
            </div>
          </div>
        )}

        <DialogFooter className="gap-2">
          {savedArticleId ? (
            <Link href={`/admin/cms/edit/${savedArticleId}`}>
              <Button data-testid="button-open-article"><FileText className="w-4 h-4 mr-1" /> Open in CMS editor</Button>
            </Link>
          ) : (
            <Button
              onClick={() => saveMutation.mutate()}
              disabled={!draft || saveMutation.isPending || loading}
              data-testid="button-save-article"
            >
              {saveMutation.isPending ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <FileText className="w-4 h-4 mr-1" />}
              {linked ? "Save as new version (draft)" : "Save draft article"}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} data-testid="button-close-article-dialog">Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface BackfillProposal {
  slug: string;
  title: string;
  description: string;
  role: string;
  featureArea: string;
  steps: WalkthroughStep[];
}

function BackfillBox({ onCompose }: { onCompose: (runId: string) => void }) {
  const { toast } = useToast();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [proposal, setProposal] = useState<BackfillProposal | null>(null);
  const [watchRunId, setWatchRunId] = useState<string | null>(null);

  // Poll the run we're waiting on until it's ready, then offer composing.
  const { data: watchedRun } = useQuery<WalkthroughRun>({
    queryKey: [`/api/admin/walkthroughs/runs/${watchRunId}`],
    enabled: !!watchRunId,
    refetchInterval: q => !q.state.data || ACTIVE_STATUSES.has(q.state.data.status) ? 4000 : false,
  });

  const submit = async () => {
    const p = prompt.trim();
    if (p.length < 5) return;
    setBusy(true);
    setProposal(null);
    setStatusMsg(null);
    setWatchRunId(null);
    try {
      const res = await apiRequest("POST", "/api/admin/walkthroughs/backfill", { prompt: p });
      const data = await res.json();
      if (data.mode === "compose") {
        setStatusMsg(`Matched scenario "${data.scenarioTitle}" — a capture is available. Choose Generate article to draft it.`);
        setWatchRunId(data.runId);
      } else if (data.mode === "capturing") {
        setStatusMsg(`Matched scenario "${data.scenarioTitle}". Capture is running. Article drafting is a separate action.`);
        setWatchRunId(data.runId);
        queryClient.invalidateQueries({ queryKey: ["/api/admin/walkthroughs"] });
      } else if (data.mode === "proposal" && data.proposal) {
        setProposal(data.proposal);
      } else {
        setStatusMsg(data.mode === "matched" ? `Matched “${data.scenarioTitle}”. Select Generate walkthrough on its card.` : data.message || "No match found. Try rephrasing.");
      }
    } catch (e: any) {
      toast({ title: "Backfill failed", description: e?.message || String(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const approve = async () => {
    if (!proposal) return;
    setBusy(true);
    try {
      const res = await apiRequest("POST", "/api/admin/walkthroughs/backfill/approve", { proposal });
      const data = await res.json();
      setProposal(null);
      setStatusMsg(`Scenario "${data.scenarioTitle ?? proposal.title}" created. Select Generate walkthrough on its card to record it.`);
      if (data.runId) setWatchRunId(data.runId);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/walkthroughs"] });
    } catch (e: any) {
      toast({ title: "Approval failed", description: e?.message || String(e), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const runReady = watchedRun?.status === "ready";
  const runFailed = watchedRun?.status === "failed";

  return (
    <Card className="mb-6 border-purple-200 dark:border-purple-800" data-testid="backfill-box">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex flex-wrap items-center gap-2">
          <Wand2 className="w-4 h-4 text-purple-600" /> Backfill the Knowledge Base from a prompt
        </CardTitle>
        <CardDescription>
          Describe what you want documented. The system matches it to a known scenario (or proposes new steps
          for your approval). Recording and article drafting each require a separate action.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex gap-2">
          <Input
            placeholder='e.g. "Write a walkthrough for activating a subscriber line"'
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
            data-testid="backfill-prompt"
          />
          <Button onClick={() => void submit()} disabled={busy || prompt.trim().length < 5} data-testid="backfill-submit">
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            <span className="ml-1">Go</span>
          </Button>
        </div>

        {statusMsg && <p className="text-sm text-muted-foreground" data-testid="backfill-status">{statusMsg}</p>}

        {watchRunId && watchedRun && !runReady && !runFailed && (
          <div className="flex items-center gap-2 text-sm" data-testid="backfill-progress">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
            Capture in progress: <Badge variant="secondary">{watchedRun.status}</Badge>
          </div>
        )}
        {watchRunId && runFailed && (
          <p className="text-sm text-red-600" data-testid="backfill-run-failed">
            Capture failed: {watchedRun?.errorMessage || "unknown error"}
          </p>
        )}
        {watchRunId && runReady && (
          <Button size="sm" onClick={() => { onCompose(watchRunId); setWatchRunId(null); }} data-testid="backfill-compose">
            <FileText className="w-4 h-4 mr-1" /> Capture ready — generate the article
          </Button>
        )}

        {proposal && (
          <div className="border rounded-md p-3 space-y-2 bg-muted/30" data-testid="backfill-proposal">
            <p className="text-sm font-medium">No existing scenario matched. Proposed new scenario:</p>
            <p className="text-sm">
              <strong>{proposal.title}</strong> <Badge variant="secondary" className="text-xs">{proposal.role}</Badge>{" "}
              <Badge variant="outline" className="text-xs">{proposal.featureArea}</Badge>
            </p>
            <p className="text-xs text-muted-foreground">{proposal.description}</p>
            <ol className="text-xs list-decimal ml-4 space-y-1">
              {proposal.steps.map((s, i) => (
                <li key={i}><strong>{s.label}</strong> ({s.path}) — {s.caption}</li>
              ))}
            </ol>
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void approve()} disabled={busy} data-testid="backfill-approve">
                <CheckCircle2 className="w-4 h-4 mr-1" /> Create scenario
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setProposal(null)} data-testid="backfill-discard">Discard</Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function RunHistory({ scenarioId, onGenerateArticle }: { scenarioId: string; onGenerateArticle: (runId: string) => void }) {
  const { data: runs = [] } = useQuery<WalkthroughRun[]>({
    queryKey: [`/api/admin/walkthroughs/${scenarioId}/runs`],
    refetchInterval: q => q.state.data?.some(run => ACTIVE_STATUSES.has(run.status)) ? 5000 : false,
  });
  if (runs.length === 0) return <p className="text-xs text-muted-foreground">No capture runs yet.</p>;
  return (
    <div className="space-y-3">
      {runs.map((run) => (
        <div key={run.id} className="border rounded-md p-3 space-y-2" data-testid={`run-${run.id}`}>
          <div className="flex items-center gap-2 flex-wrap">
            <RunStatusBadge run={run} />
            {run.superseded && <Badge variant="outline" className="text-xs">superseded</Badge>}
            <span className="text-xs text-muted-foreground">
              v{run.version} · {new Date(run.createdAt).toLocaleString()}
              {run.appVersion ? ` · app ${run.appVersion}` : ""}
            </span>
          </div>
          {run.errorMessage && (
            <p className="text-xs text-red-600" data-testid={`run-error-${run.id}`}>{run.errorMessage}</p>
          )}
          {run.status === "ready" && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onGenerateArticle(run.id)}
              data-testid={`button-generate-article-${run.id}`}
            >
              <Sparkles className="w-3 h-3 mr-1" /> Generate article
            </Button>
          )}
          {run.status === "ready" && run.videoAssetId && (
            <video
              controls
              preload="none"
              src={`/api/media/${run.videoAssetId}/file`}
              poster={`/api/media/${run.videoAssetId}/thumbnail`}
              className="w-full rounded"
              data-testid={`run-video-${run.id}`}
            />
          )}
          {run.status === "ready" && Array.isArray(run.screenshotAssetIds) && run.screenshotAssetIds.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {run.screenshotAssetIds.map((sid, i) => (
                <a key={sid} href={`/api/media/${sid}/file`} target="_blank" rel="noreferrer">
                  <img
                    src={`/api/media/${sid}/file`}
                    alt={`Step ${i + 1}`}
                    className="rounded border w-full"
                    loading="lazy"
                    data-testid={`run-shot-${run.id}-${i}`}
                  />
                </a>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export default function AdminWalkthroughs() {
  const { toast } = useToast();
  const targetId = new URLSearchParams(window.location.search).get("scenario");
  const [expandedId, setExpandedId] = useState<string | null>(targetId);
  const [editing, setEditing] = useState<Scenario | null>(null);
  const [draft, setDraft] = useState<{
    slug: string; title: string; description: string; role: string; featureArea: string; steps: WalkthroughStep[];
  } | null>(null);
  const [articleRunId, setArticleRunId] = useState<string | null>(null);

  const { data: availability } = useQuery<{ available: boolean; reason?: string }>({
    queryKey: ["/api/admin/walkthroughs/availability"], refetchInterval: 15000,
  });

  const { data: scenarios = [], isLoading, isError } = useQuery<Scenario[]>({
    queryKey: ["/api/admin/walkthroughs"],
    refetchInterval: (q) => {
      const data = q.state.data as Scenario[] | undefined;
      return data?.some((s) => s.latestRun && ACTIVE_STATUSES.has(s.latestRun.status)) ? 3000 : 15000;
    },
  });

  const loaded = scenarios.length > 0;
  useEffect(() => { if (loaded && targetId) document.getElementById(`scenario-${targetId}`)?.scrollIntoView(); }, [loaded,targetId]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/admin/walkthroughs"] });
  };

  const captureMutation = useMutation({
    mutationFn: async ({ id, key }: { id: string; key: string }) => {
      const res = await apiRequest("POST", `/api/admin/walkthroughs/${id}/capture`, {}, { headers: { "Idempotency-Key": key } });
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Capture queued", description: "Recording will start shortly. Status updates live below." });
      invalidate();
    },
    onError: (e: Error) => toast({ title: "Capture refused", description: e.message, variant: "destructive" }),
  });

  const retryMutation = useMutation({
    mutationFn: async (runId: string) => {
      const res = await apiRequest("POST", `/api/admin/walkthroughs/runs/${runId}/retry`);
      return res.json();
    },
    onSuccess: () => { toast({ title: "Retry queued" }); invalidate(); },
    onError: (e: Error) => toast({ title: "Retry failed", description: e.message, variant: "destructive" }),
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error("Nothing to save");
      const payload = {
        slug: draft.slug,
        title: draft.title,
        description: draft.description || null,
        role: draft.role,
        featureArea: draft.featureArea,
        steps: draft.steps,
      };
      const res = editing
        ? await apiRequest("PATCH", `/api/admin/walkthroughs/${editing.id}`, payload)
        : await apiRequest("POST", "/api/admin/walkthroughs", payload);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Scenario saved" });
      setEditing(null);
      setDraft(null);
      invalidate();
    },
    onError: (e: Error) => toast({ title: "Save failed", description: e.message, variant: "destructive" }),
  });

  const startEdit = (s: Scenario | null) => {
    setEditing(s);
    setDraft(
      s
        ? { slug: s.slug, title: s.title, description: s.description ?? "", role: s.role, featureArea: s.featureArea, steps: s.steps }
        : { slug: "", title: "", description: "", role: "owner", featureArea: "general", steps: [{ label: "Step 1", path: "/", caption: "Describe what this step shows.", dwellMs: 6000 }] },
    );
  };

  return (
    <div className="container mx-auto px-3 py-6 sm:px-6 max-w-6xl">
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <Link href="/admin">
          <Button variant="ghost" size="sm" data-testid="button-back">
            <ArrowLeft className="w-4 h-4 mr-1" /> Back
          </Button>
        </Link>
        <Clapperboard className="w-6 h-6" />
        <h1 className="text-2xl font-bold">Walkthrough Capture</h1>
        <div className="flex-1" />
        <Button size="sm" onClick={() => startEdit(null)} data-testid="button-new-scenario">
          <Plus className="w-4 h-4 mr-1" /> New scenario
        </Button>
      </div>
      <p className="text-sm text-muted-foreground mb-4">
        Request recordings from an isolated demo recorder. This console never records your session. Each capture produces an
        MP4 video, a poster image, and per-step screenshots, registered as Knowledge Base assets. Re-running a
        scenario versions the media — older captures are kept and marked superseded.
      </p>

      <BackfillBox onCompose={(runId) => setArticleRunId(runId)} />

      <GenerateArticleDialog
        runId={articleRunId}
        open={!!articleRunId}
        onClose={() => setArticleRunId(null)}
      />

      {availability && !availability.available && (
        <div className="border border-amber-300 bg-amber-50 dark:bg-amber-950/20 rounded-md p-3 mb-4 flex items-start gap-2" data-testid="banner-capture-unavailable">
          <ShieldAlert className="w-4 h-4 mt-0.5 text-amber-600 shrink-0" />
          <p className="text-sm text-amber-800 dark:text-amber-200">{availability.reason}</p>
        </div>
      )}

      {draft && (
        <Card className="mb-6">
          <CardHeader>
            <CardTitle className="text-lg">{editing ? `Edit: ${editing.title}` : "New scenario"}</CardTitle>
            <CardDescription>Ordered steps: route to visit, caption for the KB, dwell time and scroll per step.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Slug</Label>
                <Input value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value })} placeholder="activate-a-line" data-testid="input-slug" />
              </div>
              <div>
                <Label>Title</Label>
                <Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} data-testid="input-scenario-title" />
              </div>
              <div>
                <Label>Run as role</Label>
                <Select value={draft.role} onValueChange={(v) => setDraft({ ...draft, role: v })}>
                  <SelectTrigger data-testid="select-role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="owner">Owner</SelectItem>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="user">Subscriber (via role view)</SelectItem>
                    <SelectItem value="tester">Tester (via role view)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Feature area</Label>
                <Input value={draft.featureArea} onChange={(e) => setDraft({ ...draft, featureArea: e.target.value })} data-testid="input-feature-area" />
              </div>
            </div>
            <div>
              <Label>Description</Label>
              <Textarea rows={2} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} data-testid="input-scenario-description" />
            </div>
            <StepEditor steps={draft.steps} onChange={(steps) => setDraft({ ...draft, steps })} />
            <div className="flex gap-2">
              <Button
                onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isPending || !draft.slug.trim() || !draft.title.trim() || draft.steps.length === 0}
                data-testid="button-save-scenario"
              >
                {saveMutation.isPending ? "Saving..." : "Save scenario"}
              </Button>
              <Button variant="ghost" onClick={() => { setEditing(null); setDraft(null); }} data-testid="button-cancel-edit">
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {isError && <p role="alert">Unable to load walkthroughs. Reload to try again.</p>}
      {isLoading && <p className="text-sm text-muted-foreground">Loading scenarios...</p>}
      <div className="space-y-4">
        {scenarios.map((s) => {
          const running = s.latestRun && ACTIVE_STATUSES.has(s.latestRun.status);
          return (
            <Card id={`scenario-${s.id}`} key={s.id} data-testid={`scenario-${s.slug}`}>
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <CardTitle className="text-base flex flex-wrap items-center gap-2">
                      {s.title}
                      <Badge variant="secondary" className="text-xs">{s.role}</Badge>
                      <Badge variant="outline" className="text-xs">{s.featureArea}</Badge>
                    </CardTitle>
                    {s.description && <CardDescription className="mt-1">{s.description}</CardDescription>}
                    <p className="text-xs text-muted-foreground mt-1">
                      {s.steps.length} step{s.steps.length === 1 ? "" : "s"}: {s.steps.map((st) => st.label).join(" → ")}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-muted-foreground">Latest request:</span><RunStatusBadge run={s.latestRun?.isStarter ? null : s.latestRun} />
                    <Button size="sm" variant="outline" onClick={() => startEdit(s)} data-testid={`button-edit-${s.slug}`}>
                      <Pencil className="w-3 h-3 mr-1" /> Edit
                    </Button>
                    {s.latestRun?.status === "failed" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => retryMutation.mutate(s.latestRun!.id)}
                        disabled={retryMutation.isPending || !availability?.available}
                        data-testid={`button-retry-${s.slug}`}
                      >
                        <RefreshCw className="w-3 h-3 mr-1" /> Retry
                      </Button>
                    )}
                    <Button
                      size="sm"
                      onClick={() => captureMutation.mutate({ id: s.id, key: crypto.randomUUID() })}
                      disabled={captureMutation.isPending || !!running || !availability?.available}
                      data-testid={`button-capture-${s.slug}`}
                    >
                      <Play className="w-3 h-3 mr-1" /> {running ? "Request in progress" : s.lastSuccessfulRun ? "Refresh walkthrough" : "Generate walkthrough"}
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="pt-0 space-y-2">
                <p className="text-sm">Last successful generation: {s.lastSuccessfulRun?.finishedAt ? <time dateTime={s.lastSuccessfulRun.finishedAt}>{new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit",second:"2-digit",timeZoneName:"short"}).format(new Date(s.lastSuccessfulRun.finishedAt))}</time> : "Not generated yet"}</p>
                {running && <p className="text-sm" role="status">It’s safe to leave. This request will continue and you’ll be notified when it finishes.</p>}
                {s.latestRun?.status === "failed" && <p className="text-sm text-destructive">{s.latestRun.errorMessage || "Recording failed."} Use Retry to request another recording.</p>}
                {s.lastSuccessfulRun?.videoAssetId && <video aria-label={`Play ${s.title}`} controls playsInline preload="none" className="w-full max-w-lg rounded" src={`/api/media/${s.lastSuccessfulRun.videoAssetId}/file`} poster={`/api/media/${s.lastSuccessfulRun.videoAssetId}/thumbnail`} />}

                <button
                  type="button"
                  className="text-xs underline text-muted-foreground"
                  onClick={() => setExpandedId(expandedId === s.id ? null : s.id)}
                  data-testid={`button-toggle-runs-${s.slug}`}
                >
                  {expandedId === s.id ? "Hide capture history" : "Show capture history"}
                </button>
                {expandedId === s.id && (
                  <div className="mt-3">
                    <RunHistory scenarioId={s.id} onGenerateArticle={(runId) => setArticleRunId(runId)} />
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
