import { useState, useRef, useEffect, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useRoute, useLocation } from "wouter";
import { mapToCategory, getCategory, RFI_RFQ_CATEGORIES, slugifyCustomCategory, isCanonicalCategory } from "@shared/rfi-rfq-categories";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ArrowLeft, Upload, Sparkles, Trash2, Send, Download, FileText, MessageSquare, History, ShieldCheck, Plus, RefreshCw, BookOpen, Target, Link2, ClipboardCheck, ExternalLink, Paperclip } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  TENDER_QUESTION_STATUSES,
  TENDER_ARTIFACT_KINDS,
  type Tender,
  type TenderDocument,
  type TenderQuestion,
  type TenderArtifact,
  type TenderChatMessage,
  type TenderApproval,
  type TenderAuditLogEntry,
} from "@shared/schema";

interface TenderBundle {
  tender: Tender;
  documents: TenderDocument[];
  questions: TenderQuestion[];
  artifacts: TenderArtifact[];
  chat: TenderChatMessage[];
  approvals: TenderApproval[];
  auditLog: TenderAuditLogEntry[];
}

const STATUS_COLOR: Record<string, string> = {
  draft: "bg-slate-100 text-slate-800",
  in_review: "bg-amber-100 text-amber-900",
  approved: "bg-emerald-100 text-emerald-900",
  rejected: "bg-red-100 text-red-900",
  submitted: "bg-blue-100 text-blue-900",
};
const QSTATUS_COLOR: Record<string, string> = {
  draft: "bg-slate-100 text-slate-800",
  needs_review: "bg-amber-100 text-amber-900",
  approved: "bg-emerald-100 text-emerald-900",
};
const ALLOWED_NEXT: Record<string, string[]> = {
  draft: ["in_review"],
  in_review: ["approved", "rejected", "draft"],
  approved: ["submitted", "in_review"],
  rejected: ["draft"],
  submitted: [],
};

export default function AdminRfiRfqWorkspace() {
  const [, params] = useRoute<{ id: string }>("/admin/rfi-rfq/:id");
  const id = params?.id || "";
  const [location] = useLocation();
  const { initialCategory, backHref } = useMemo(() => {
    if (typeof window === "undefined") return { initialCategory: null as string | null, backHref: "/admin/rfi-rfq" };
    const sp = new URLSearchParams(window.location.search);
    const from = sp.get("from");
    return {
      initialCategory: sp.get("category"),
      backHref: from ? `/admin/rfi-rfq?${from}` : "/admin/rfi-rfq",
    };
  }, [location]);
  const [categoryFilter, setCategoryFilter] = useState<string | null>(initialCategory);
  useEffect(() => { setCategoryFilter(initialCategory); }, [initialCategory]);
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const surveyFileRef = useRef<HTMLInputElement>(null);
  const [chatInput, setChatInput] = useState("");
  const [artifactOpen, setArtifactOpen] = useState(false);
  const [artForm, setArtForm] = useState({ kind: "answer_doc", title: "", prompt: "" });
  const [historySearch, setHistorySearch] = useState("");
  const [historyOutcomeFilter, setHistoryOutcomeFilter] = useState("all");
  const [reuseForQid, setReuseForQid] = useState<string | null>(null);

  // Task #325: generate→review→save flow. Answers are edited in a local draft
  // buffer and only persisted on an explicit Save (no more per-keystroke
  // autosave). `answerDrafts` holds the working text; `draftMeta` tracks where
  // the current draft came from so we tag the saved version's source.
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({});
  const [draftMeta, setDraftMeta] = useState<Record<string, { citations: any[]; source: "ai" | "edit" | "reused" }>>({});
  const [versionsForQid, setVersionsForQid] = useState<string | null>(null);
  const [genPreviewQid, setGenPreviewQid] = useState<string | null>(null);
  const [ksForm, setKsForm] = useState<{ kind: "asset_doc" | "url"; ref: string; label: string }>({ kind: "asset_doc", ref: "", label: "" });

  // Task #304: per-tender strategic context state. We initialise from the
  // server bundle once it lands (effect below) so the user can edit and PATCH.
  const [ctx, setCtx] = useState<{
    strategicGoal: string;
    dealSize: string;
    buyerPersona: string;
    tone: string;
    optimizationObjective: string;
    successCriteria: string;
    competitors: string;
    differentiators: string;
    constraints: string;
  }>({
    strategicGoal: "", dealSize: "", buyerPersona: "", tone: "", optimizationObjective: "",
    successCriteria: "", competitors: "", differentiators: "", constraints: "",
  });
  const [linkForm, setLinkForm] = useState({ kind: "business_case", refId: "", label: "", summary: "" });
  const [survey, setSurvey] = useState<{
    outcome: string; winLossReason: string; whatWorked: string; whatDidnt: string;
    evaluatorFeedback: string; lessonsLearned: string; scoreReceived: string;
    dealSizeReported: string; lostToCompetitor: string;
  }>({
    outcome: "", winLossReason: "", whatWorked: "", whatDidnt: "",
    evaluatorFeedback: "", lessonsLearned: "", scoreReceived: "",
    dealSizeReported: "", lostToCompetitor: "",
  });

  const { data: me } = useQuery<{ role: string }>({ queryKey: ["/api/auth/user"] });
  const isOwner = me?.role === "owner";

  const { data, isLoading } = useQuery<TenderBundle>({
    queryKey: ["/api/tenders", id],
    queryFn: async () => {
      const res = await fetch(`/api/tenders/${id}`, { credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    enabled: !!id,
    refetchInterval: (q) => {
      const d = q.state.data as TenderBundle | undefined;
      return d?.tender?.extractionStatus === "running" ? 3000 : false;
    },
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["/api/tenders", id] });

  const uploadMutation = useMutation({
    // Takes a snapshotted File[] (NOT FileList) because the live FileList
    // from <input> is cleared as soon as we reset `e.target.value = ""`
    // in the onChange handler. If the async mutationFn read from the
    // FileList directly, it could see an empty list and POST an empty
    // multipart — exactly the production failure mode confirmed by
    // `body-keys=(none)` in deployment logs.
    mutationFn: async (files: File[]) => {
      // Some mobile pickers (Android Chrome cloud picker, certain Drive
      // / iCloud flows) hand back File handles that report size === 0 and
      // stream as empty parts. Filter them out client-side and surface a
      // clear toast so the user knows to re-pick from device storage.
      const valid = files.filter((f) => f && f.size > 0);
      const empty = files.filter((f) => !f || f.size === 0);
      if (import.meta.env.DEV) {
        console.info(
          "[tender-upload] selected files:",
          files.map((f) => ({ name: f?.name, size: f?.size, type: f?.type })),
        );
      }
      if (!valid.length) {
        throw new Error(
          empty.length
            ? `Could not read ${empty.length === 1 ? "the file" : "these files"} — try picking from device storage instead of a cloud picker.`
            : "No files selected.",
        );
      }
      const fd = new FormData();
      valid.forEach((f) => fd.append("files", f, f.name));
      const res = await fetch(`/api/tenders/${id}/documents`, { method: "POST", body: fd, credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return { json, skipped: empty.length };
    },
    onSuccess: ({ skipped }) => {
      toast({
        title: skipped > 0
          ? `Uploaded — extracting questions (skipped ${skipped} unreadable file${skipped === 1 ? "" : "s"})`
          : "Uploaded — extracting questions",
      });
      invalidate();
    },
    onError: (e: any) => toast({ title: "Upload failed", description: e?.message, variant: "destructive" }),
  });

  const deleteDocMutation = useMutation({
    mutationFn: async (docId: string) => { await apiRequest("DELETE", `/api/tenders/${id}/documents/${docId}`); },
    onSuccess: invalidate,
  });

  const reExtractMutation = useMutation({
    mutationFn: async () => { await apiRequest("POST", `/api/tenders/${id}/extract`); },
    onSuccess: () => { toast({ title: "Re-extraction started" }); invalidate(); },
  });

  const addQuestionMutation = useMutation({
    mutationFn: async (q: { question: string; section?: string }) => {
      await apiRequest("POST", `/api/tenders/${id}/questions`, q);
    },
    onSuccess: invalidate,
  });

  const updateQuestionMutation = useMutation({
    mutationFn: async ({ qid, patch }: { qid: string; patch: any }) => {
      await apiRequest("PATCH", `/api/tenders/${id}/questions/${qid}`, patch);
    },
    onSuccess: invalidate,
  });

  // Task #325: Generate produces a NON-persisted preview that lands in the
  // local draft buffer for review. The user edits as needed and then clicks
  // Save to persist (which also records a version).
  const generateAnswerMutation = useMutation({
    mutationFn: async (qid: string) => {
      setGenPreviewQid(qid);
      const r = await apiRequest("POST", `/api/tenders/${id}/questions/${qid}/generate`, {});
      return { qid, draft: await r.json() };
    },
    onSuccess: ({ qid, draft }) => {
      setAnswerDrafts((prev) => ({ ...prev, [qid]: draft.answer || "" }));
      setDraftMeta((prev) => ({ ...prev, [qid]: { citations: Array.isArray(draft.citations) ? draft.citations : [], source: "ai" } }));
      setGenPreviewQid(null);
      const usedSources = Array.isArray(draft.contributingSources) && draft.contributingSources.length
        ? ` · sources: ${draft.contributingSources.slice(0, 4).join(", ")}`
        : "";
      toast({ title: "Draft ready — review and Save", description: `Generated a draft answer.${usedSources}` });
    },
    onError: (e: any) => { setGenPreviewQid(null); toast({ title: "Generation failed", description: e?.message, variant: "destructive" }); },
  });

  const saveAnswerMutation = useMutation({
    mutationFn: async ({ qid, answer, citations, answerSource }: { qid: string; answer: string; citations: any[]; answerSource: string }) => {
      await apiRequest("PATCH", `/api/tenders/${id}/questions/${qid}`, { answer, citations, answerSource });
    },
    onSuccess: (_d, vars) => {
      toast({ title: "Answer saved" });
      // Clear the local draft so the textarea reflects the persisted value.
      setAnswerDrafts((prev) => { const n = { ...prev }; delete n[vars.qid]; return n; });
      setDraftMeta((prev) => { const n = { ...prev }; delete n[vars.qid]; return n; });
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "versions", vars.qid] });
    },
    onError: (e: any) => toast({ title: "Save failed", description: e?.message, variant: "destructive" }),
  });

  const restoreVersionMutation = useMutation({
    mutationFn: async ({ qid, versionId }: { qid: string; versionId: string }) => {
      await apiRequest("POST", `/api/tenders/${id}/questions/${qid}/restore/${versionId}`);
    },
    onSuccess: (_d, vars) => {
      toast({ title: "Version restored" });
      setAnswerDrafts((prev) => { const n = { ...prev }; delete n[vars.qid]; return n; });
      setDraftMeta((prev) => { const n = { ...prev }; delete n[vars.qid]; return n; });
      setVersionsForQid(null);
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "versions", vars.qid] });
    },
    onError: (e: any) => toast({ title: "Restore failed", description: e?.message, variant: "destructive" }),
  });

  // Task #342: revert a question back to its original source document answer.
  const revertSourceMutation = useMutation({
    mutationFn: async (qid: string) => {
      await apiRequest("POST", `/api/tenders/${id}/questions/${qid}/revert-source`);
    },
    onSuccess: (_d, qid) => {
      toast({ title: "Back to source", description: "Showing the original document answer." });
      setAnswerDrafts((prev) => { const n = { ...prev }; delete n[qid]; return n; });
      setDraftMeta((prev) => { const n = { ...prev }; delete n[qid]; return n; });
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "versions", qid] });
    },
    onError: (e: any) => toast({ title: "Revert failed", description: e?.message, variant: "destructive" }),
  });

  const { data: versionsData, isLoading: versionsLoading } = useQuery<{ versions: any[] }>({
    queryKey: ["/api/tenders", id, "versions", versionsForQid],
    queryFn: async () => {
      const r = await fetch(`/api/tenders/${id}/questions/${versionsForQid}/versions`, { credentials: "include" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    enabled: !!id && !!versionsForQid,
  });

  // ---- Task #325: per-tender knowledge sources ----
  const { data: ksData } = useQuery<{ sources: any[]; availableAssets: { filename: string }[] }>({
    queryKey: ["/api/tenders", id, "knowledge-sources"],
    queryFn: async () => {
      const r = await fetch(`/api/tenders/${id}/knowledge-sources`, { credentials: "include" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    enabled: !!id,
  });

  const invalidateKs = () => queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "knowledge-sources"] });

  const toggleKsMutation = useMutation({
    mutationFn: async ({ kind, ref, included }: { kind: string; ref: string; included: boolean }) => {
      await apiRequest("POST", `/api/tenders/${id}/knowledge-sources/toggle`, { kind, ref, included });
    },
    onSuccess: invalidateKs,
    onError: (e: any) => toast({ title: "Update failed", description: e?.message, variant: "destructive" }),
  });

  const addKsMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", `/api/tenders/${id}/knowledge-sources`, {
        kind: ksForm.kind,
        ref: ksForm.ref.trim(),
        label: ksForm.label.trim() || undefined,
      });
    },
    onSuccess: () => { toast({ title: "Knowledge source added" }); setKsForm({ kind: "asset_doc", ref: "", label: "" }); invalidateKs(); },
    onError: (e: any) => toast({ title: "Failed", description: e?.message, variant: "destructive" }),
  });

  const deleteKsMutation = useMutation({
    mutationFn: async (srcId: string) => { await apiRequest("DELETE", `/api/tenders/${id}/knowledge-sources/${srcId}`); },
    onSuccess: invalidateKs,
    onError: (e: any) => toast({ title: "Failed", description: e?.message, variant: "destructive" }),
  });

  const deleteQuestionMutation = useMutation({
    mutationFn: async (qid: string) => { await apiRequest("DELETE", `/api/tenders/${id}/questions/${qid}`); },
    onSuccess: invalidate,
  });

  const artifactMutation = useMutation({
    mutationFn: async () => { const r = await apiRequest("POST", `/api/tenders/${id}/artifacts`, artForm); return r.json(); },
    onSuccess: () => { toast({ title: "Artifact generated" }); setArtifactOpen(false); setArtForm({ kind: "answer_doc", title: "", prompt: "" }); invalidate(); },
    onError: (e: any) => toast({ title: "Failed", description: e?.message, variant: "destructive" }),
  });

  const deleteArtifactMutation = useMutation({
    mutationFn: async (aid: string) => { await apiRequest("DELETE", `/api/tenders/${id}/artifacts/${aid}`); },
    onSuccess: invalidate,
  });

  const chatMutation = useMutation({
    mutationFn: async () => { await apiRequest("POST", `/api/tenders/${id}/chat`, { message: chatInput }); },
    onSuccess: () => { setChatInput(""); invalidate(); },
    onError: (e: any) => toast({ title: "Chat failed", description: e?.message, variant: "destructive" }),
  });

  const transitionMutation = useMutation({
    mutationFn: async (toStatus: string) => { await apiRequest("POST", `/api/tenders/${id}/transition`, { toStatus }); },
    onSuccess: () => { toast({ title: "Status updated" }); invalidate(); },
    onError: (e: any) => toast({ title: "Transition failed", description: e?.message, variant: "destructive" }),
  });

  const { data: historyData } = useQuery<{ results: any[] }>({
    queryKey: ["/api/tenders/history/search", historySearch, id],
    queryFn: async () => {
      const p = new URLSearchParams({ q: historySearch, excludeTenderId: id, limit: "20" });
      const r = await fetch(`/api/tenders/history/search?${p.toString()}`, { credentials: "include" });
      return r.json();
    },
    enabled: historySearch.length >= 2,
  });

  const reuseMutation = useMutation({
    mutationFn: async ({ qid, sourceQuestionId }: { qid: string; sourceQuestionId: string }) => {
      await apiRequest("POST", `/api/tenders/${id}/questions/${qid}/reuse`, { sourceQuestionId });
    },
    onSuccess: () => { toast({ title: "Reused answer" }); setReuseForQid(null); invalidate(); },
  });

  // ---- Task #304: guidance, context, links, survey ----
  const { data: guidanceData } = useQuery<{
    skill: { id: string; name: string; version: number; kind: string; updatedAt: string } | null;
    preview: string;
  }>({
    queryKey: ["/api/tenders", id, "guidance"],
    queryFn: async () => {
      const r = await fetch(`/api/tenders/${id}/guidance`, { credentials: "include" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    enabled: !!id,
  });

  const { data: linksData } = useQuery<{ links: any[] }>({
    queryKey: ["/api/tenders", id, "links"],
    queryFn: async () => {
      const r = await fetch(`/api/tenders/${id}/links`, { credentials: "include" });
      return r.json();
    },
    enabled: !!id,
  });

  const { data: surveyData } = useQuery<{ survey: any }>({
    queryKey: ["/api/tenders", id, "survey"],
    queryFn: async () => {
      const r = await fetch(`/api/tenders/${id}/survey`, { credentials: "include" });
      return r.json();
    },
    enabled: !!id,
  });

  // Sync incoming tender → editable context state once (or when tender ID changes).
  useEffect(() => {
    if (!data?.tender) return;
    const tt: any = data.tender;
    setCtx({
      strategicGoal: tt.strategicGoal || "",
      dealSize: tt.dealSize || "",
      buyerPersona: tt.buyerPersona || "",
      tone: tt.tone || "",
      optimizationObjective: tt.optimizationObjective || "",
      successCriteria: tt.successCriteria || "",
      competitors: Array.isArray(tt.competitors) ? tt.competitors.join(", ") : "",
      differentiators: Array.isArray(tt.differentiators) ? tt.differentiators.join(", ") : "",
      constraints: Array.isArray(tt.constraints) ? tt.constraints.join("\n") : "",
    });
  }, [data?.tender?.id]);

  useEffect(() => {
    if (!surveyData?.survey) return;
    const s = surveyData.survey;
    setSurvey({
      outcome: s.outcome || "",
      winLossReason: s.winLossReason || "",
      whatWorked: s.whatWorked || "",
      whatDidnt: s.whatDidnt || "",
      evaluatorFeedback: s.evaluatorFeedback || "",
      lessonsLearned: s.lessonsLearned || "",
      scoreReceived: s.scoreReceived || "",
      dealSizeReported: s.dealSizeReported || "",
      lostToCompetitor: s.lostToCompetitor || "",
    });
  }, [surveyData?.survey?.id]);

  const splitCSV = (s: string) =>
    s.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 20);
  const splitLines = (s: string) =>
    s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(0, 30);

  const saveContextMutation = useMutation({
    mutationFn: async () => {
      const payload: any = {
        strategicGoal: ctx.strategicGoal || null,
        dealSize: ctx.dealSize || null,
        buyerPersona: ctx.buyerPersona || null,
        successCriteria: ctx.successCriteria || null,
        tone: ctx.tone || null,
        optimizationObjective: ctx.optimizationObjective || null,
        competitors: ctx.competitors ? splitCSV(ctx.competitors) : null,
        differentiators: ctx.differentiators ? splitCSV(ctx.differentiators) : null,
        constraints: ctx.constraints ? splitLines(ctx.constraints) : null,
      };
      await apiRequest("PATCH", `/api/tenders/${id}`, payload);
    },
    onSuccess: () => {
      toast({ title: "Strategic context saved" });
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "guidance"] });
    },
    onError: (e: any) => toast({ title: "Save failed", description: e?.message, variant: "destructive" }),
  });

  const addLinkMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("POST", `/api/tenders/${id}/links`, {
        kind: linkForm.kind,
        refId: linkForm.refId.trim(),
        label: linkForm.label.trim() || undefined,
        summary: linkForm.summary.trim() || undefined,
      });
    },
    onSuccess: () => {
      toast({ title: "Link added" });
      setLinkForm({ kind: "business_case", refId: "", label: "", summary: "" });
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "links"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "guidance"] });
    },
    onError: (e: any) => toast({ title: "Failed", description: e?.message, variant: "destructive" }),
  });

  const deleteLinkMutation = useMutation({
    mutationFn: async (linkId: string) => {
      await apiRequest("DELETE", `/api/tenders/${id}/links/${linkId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "links"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "guidance"] });
    },
  });

  const saveSurveyMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        outcome: survey.outcome || null,
        winLossReason: survey.winLossReason || null,
        whatWorked: survey.whatWorked || null,
        whatDidnt: survey.whatDidnt || null,
        evaluatorFeedback: survey.evaluatorFeedback || null,
        lessonsLearned: survey.lessonsLearned || null,
        scoreReceived: survey.scoreReceived || null,
        dealSizeReported: survey.dealSizeReported || null,
        lostToCompetitor: survey.lostToCompetitor || null,
      };
      await apiRequest("PUT", `/api/tenders/${id}/survey`, payload);
    },
    onSuccess: () => {
      toast({ title: "Survey saved" });
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "survey"] });
      invalidate();
    },
    onError: (e: any) => toast({ title: "Save failed", description: e?.message, variant: "destructive" }),
  });

  const uploadSurveyAttachmentMutation = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch(`/api/tenders/${id}/survey/attachments`, { method: "POST", body: fd, credentials: "include" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    onSuccess: () => {
      toast({ title: "Attachment uploaded" });
      queryClient.invalidateQueries({ queryKey: ["/api/tenders", id, "survey"] });
    },
    onError: (e: any) => toast({ title: "Upload failed", description: e?.message, variant: "destructive" }),
  });

  if (isLoading || !data) {
    return <div className="container mx-auto py-6 px-4 max-w-7xl"><Skeleton className="h-96 w-full" /></div>;
  }

  const t = data.tender;
  const nextStatuses = ALLOWED_NEXT[t.status] || [];

  return (
    <div className="container mx-auto py-6 px-4 max-w-7xl">
      <div className="mb-4">
        <Link href={backHref}><Button variant="ghost" size="sm"><ArrowLeft className="h-4 w-4 mr-2" />RFI/RFQ list</Button></Link>
      </div>
      <div className="flex items-center justify-between mb-6 gap-4 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold truncate" data-testid="text-tender-title">{t.title}</h1>
          <div className="text-sm text-muted-foreground">{t.customer}{t.dueDate ? ` · due ${new Date(t.dueDate).toLocaleDateString()}` : ""}</div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {guidanceData?.skill && (
            <Badge variant="outline" className="gap-1" data-testid="badge-guided-by">
              <BookOpen className="h-3 w-3" />Guided by {guidanceData.skill.name} v{guidanceData.skill.version}
            </Badge>
          )}
          <Badge className={STATUS_COLOR[t.status]} data-testid="badge-status">{t.status}</Badge>
          {nextStatuses.map((s) => (
            <Button key={s} size="sm" variant="outline" onClick={() => transitionMutation.mutate(s)} data-testid={`button-transition-${s}`}>
              → {s}
            </Button>
          ))}
          <Button size="sm" variant="outline" asChild>
            <a href={`/api/tenders/${id}/export?approvedOnly=1`} target="_blank" rel="noreferrer" data-testid="link-export">
              <Download className="h-4 w-4 mr-2" />Export
            </a>
          </Button>
        </div>
      </div>

      {guidanceData?.skill && (
        <Card className="mb-4 border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <CardTitle className="text-base flex items-center gap-2">
                <BookOpen className="h-4 w-4" />Strategy guidance
                <Badge variant="outline" data-testid="badge-guidance-version">{guidanceData.skill.name} v{guidanceData.skill.version}</Badge>
              </CardTitle>
              <Link href={`/admin/ethos?focus=${guidanceData.skill.id}`}><Button size="sm" variant="outline" data-testid="link-ethos-skill"><ExternalLink className="h-3 w-3 mr-1" />Edit on Ethos</Button></Link>
            </div>
            <CardDescription>The AI assistant cites this Skill (kind={guidanceData.skill.kind}) on every generation. Edits bump the version automatically.</CardDescription>
          </CardHeader>
          {guidanceData.preview && (
            <CardContent>
              <pre className="text-xs whitespace-pre-wrap line-clamp-6 text-muted-foreground" data-testid="text-guidance-preview">{guidanceData.preview}</pre>
            </CardContent>
          )}
        </Card>
      )}

      <Tabs defaultValue="questions">
        <TabsList className="flex-wrap h-auto">
          <TabsTrigger value="documents" data-testid="tab-documents"><FileText className="h-4 w-4 mr-1" />Documents</TabsTrigger>
          <TabsTrigger value="questions" data-testid="tab-questions">Questions ({data.questions.length})</TabsTrigger>
          <TabsTrigger value="knowledge" data-testid="tab-knowledge"><BookOpen className="h-4 w-4 mr-1" />Knowledge ({ksData?.sources?.filter((s: any) => s.included).length ?? 0})</TabsTrigger>
          <TabsTrigger value="context" data-testid="tab-context"><Target className="h-4 w-4 mr-1" />Context</TabsTrigger>
          <TabsTrigger value="links" data-testid="tab-links"><Link2 className="h-4 w-4 mr-1" />Links ({linksData?.links?.length ?? 0})</TabsTrigger>
          <TabsTrigger value="artifacts" data-testid="tab-artifacts"><Sparkles className="h-4 w-4 mr-1" />Artifacts ({data.artifacts.length})</TabsTrigger>
          <TabsTrigger value="chat" data-testid="tab-chat"><MessageSquare className="h-4 w-4 mr-1" />Chat</TabsTrigger>
          <TabsTrigger value="history" data-testid="tab-history"><History className="h-4 w-4 mr-1" />History</TabsTrigger>
          <TabsTrigger value="approval" data-testid="tab-approval"><ShieldCheck className="h-4 w-4 mr-1" />Approval</TabsTrigger>
          <TabsTrigger value="survey" data-testid="tab-survey" disabled={data?.tender?.status !== "submitted"} title={data?.tender?.status !== "submitted" ? "Available after the tender is submitted" : undefined}><ClipboardCheck className="h-4 w-4 mr-1" />Survey</TabsTrigger>
          <TabsTrigger value="audit" data-testid="tab-audit">Audit</TabsTrigger>
        </TabsList>

        <TabsContent value="documents">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle>Tender documents</CardTitle>
                <CardDescription>Upload PDF, DOCX, XLSX, TXT, CSV or MD. Extraction runs automatically.</CardDescription>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => reExtractMutation.mutate()} disabled={reExtractMutation.isPending} data-testid="button-reextract">
                  <RefreshCw className="h-4 w-4 mr-1" />Re-extract
                </Button>
                <Button onClick={() => fileRef.current?.click()} disabled={uploadMutation.isPending} data-testid="button-upload">
                  <Upload className="h-4 w-4 mr-1" />{uploadMutation.isPending ? "Uploading…" : "Upload"}
                </Button>
                {/*
                  Some Android browsers (and a few WebViews) treat
                  `hidden` file inputs as inert and won't fire the picker
                  reliably or won't propagate the selected file. Use the
                  sr-only pattern (rendered, off-screen, no layout) so
                  the picker always works on mobile.
                */}
                <input
                  ref={fileRef}
                  type="file"
                  name="files"
                  multiple
                  className="sr-only"
                  aria-hidden="true"
                  tabIndex={-1}
                  onChange={(e) => {
                    // Snapshot the FileList into a real File[] BEFORE
                    // clearing the input. Resetting `e.target.value` empties
                    // the live FileList synchronously; reading it inside the
                    // async mutationFn would see zero files and POST an
                    // empty multipart body (the confirmed prod failure mode).
                    const picked = e.target.files ? Array.from(e.target.files) : [];
                    if (picked.length) uploadMutation.mutate(picked);
                    e.target.value = "";
                  }}
                  accept=".pdf,.docx,.doc,.xlsx,.xls,.txt,.csv,.md"
                />
              </div>
            </CardHeader>
            <CardContent>
              {t.extractionStatus === "running" && <div className="text-sm text-amber-600 mb-3">Extraction running…</div>}
              {t.extractionStatus === "failed" && <div className="text-sm text-red-600 mb-3">Extraction failed: {t.extractionError}</div>}
              {data.documents.length === 0 ? <div className="text-sm text-muted-foreground">No documents.</div> : (
                <div className="space-y-2">
                  {data.documents.map((d) => (
                    <div key={d.id} className="flex items-center justify-between border rounded p-2" data-testid={`doc-${d.id}`}>
                      <div className="min-w-0">
                        <a href={`/api/tenders/${id}/documents/${d.id}/download`} className="font-medium hover:underline truncate block">{d.originalName}</a>
                        <div className="text-xs text-muted-foreground">{d.mimeType} · {Math.round(d.size / 1024)} KB</div>
                      </div>
                      <Button variant="ghost" size="icon" onClick={() => deleteDocMutation.mutate(d.id)}><Trash2 className="h-4 w-4" /></Button>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="questions">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Questions & answers</CardTitle>
              <Button size="sm" variant="outline" onClick={() => {
                const q = prompt("New question:"); if (q) addQuestionMutation.mutate({ question: q });
              }} data-testid="button-add-question"><Plus className="h-4 w-4 mr-1" />Add</Button>
            </CardHeader>
            <CardContent className="space-y-3">
              {(() => {
                // Build a quick map of category slugs present in this tender.
                const presentSlugs = new Set<string>();
                for (const q of data.questions) {
                  const slug = mapToCategory(q.section, q.question, (q as any).categoryOverride);
                  if (slug) presentSlugs.add(slug);
                }
                const presentCanonical = RFI_RFQ_CATEGORIES.filter((c) => presentSlugs.has(c.slug));
                return (
                  <div className="flex flex-wrap items-center gap-2 pb-2 border-b" data-testid="question-category-filter">
                    <span className="text-xs uppercase tracking-wide text-muted-foreground">Category:</span>
                    <Badge variant={categoryFilter === null ? "default" : "outline"} className="cursor-pointer" onClick={() => setCategoryFilter(null)} data-testid="chip-q-all">
                      All ({data.questions.length})
                    </Badge>
                    {presentCanonical.map((c) => (
                      <Badge key={c.slug} variant={categoryFilter === c.slug ? "default" : "outline"} className="cursor-pointer" onClick={() => setCategoryFilter(categoryFilter === c.slug ? null : c.slug)} data-testid={`chip-q-${c.slug}`}>
                        {c.label}
                      </Badge>
                    ))}
                    {categoryFilter && !presentSlugs.has(categoryFilter) && (
                      <Badge variant="default" className="cursor-pointer" onClick={() => setCategoryFilter(null)}>
                        {getCategory(categoryFilter)?.label || categoryFilter} (0)
                      </Badge>
                    )}
                  </div>
                );
              })()}
              {(() => {
                const filtered = categoryFilter
                  ? data.questions.filter((q) => mapToCategory(q.section, q.question, (q as any).categoryOverride) === categoryFilter)
                  : data.questions;
                if (data.questions.length === 0) {
                  return <div className="text-sm text-muted-foreground">No questions yet. Upload a tender document to extract automatically, or add manually.</div>;
                }
                if (filtered.length === 0) {
                  return <div className="text-sm text-muted-foreground">No questions in <strong>{getCategory(categoryFilter || "")?.label || categoryFilter}</strong>. <button className="underline" onClick={() => setCategoryFilter(null)}>Clear filter</button>.</div>;
                }
                return filtered.map((q) => (
                <Card key={q.id} className="border" data-testid={`question-${q.id}`}>
                  <CardContent className="pt-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        {q.section && <div className="text-xs uppercase tracking-wide text-muted-foreground">{q.section}</div>}
                        <div className="font-medium">{q.question}</div>
                      </div>
                      <div className="flex items-center gap-1">
                        {(q as any).model === "imported" && (
                          <Badge variant="outline" className="border-violet-300 text-violet-700 dark:text-violet-300" data-testid={`badge-imported-${q.id}`}>Imported</Badge>
                        )}
                        <Badge className={QSTATUS_COLOR[q.status]}>{q.status.replace("_", " ")}</Badge>
                      </div>
                    </div>
                    {(() => {
                      const hasDraft = Object.prototype.hasOwnProperty.call(answerDrafts, q.id);
                      // Task #342: source-first. The immutable source answer is
                      // shown by default until a working AI/edited answer exists.
                      const sourceAnswer = ((q as any).sourceAnswer as string | null) || "";
                      const hasSource = sourceAnswer.trim().length > 0;
                      const hasWorkingAnswer = (q.answer || "").trim().length > 0;
                      const showingSource = hasSource && !hasWorkingAnswer && !hasDraft;
                      const baseValue = hasWorkingAnswer ? (q.answer || "") : (hasSource ? sourceAnswer : "");
                      const value = hasDraft ? answerDrafts[q.id] : baseValue;
                      const dirty = hasDraft && value !== (q.answer || "");
                      const meta = draftMeta[q.id];
                      const isGenerating = generateAnswerMutation.isPending && genPreviewQid === q.id;
                      return (
                        <>
                          {showingSource && (
                            <Badge variant="outline" className="border-sky-300 text-sky-700 dark:text-sky-300" data-testid={`badge-from-source-${q.id}`}>
                              <FileText className="h-3 w-3 mr-1" />From source document
                            </Badge>
                          )}
                          <Textarea
                            value={value}
                            placeholder="Answer… (generate a draft, edit, then Save)"
                            onChange={(e) => {
                              const v = e.target.value;
                              setAnswerDrafts((prev) => ({ ...prev, [q.id]: v }));
                              setDraftMeta((prev) => ({ ...prev, [q.id]: { citations: prev[q.id]?.citations ?? (Array.isArray(q.citations) ? (q.citations as any[]) : []), source: prev[q.id]?.source === "ai" || prev[q.id]?.source === "reused" ? prev[q.id].source : "edit" } }));
                            }}
                            rows={5}
                            data-testid={`textarea-answer-${q.id}`}
                          />
                          {dirty && (
                            <div className="text-xs text-amber-600 dark:text-amber-400" data-testid={`unsaved-${q.id}`}>
                              Unsaved {meta?.source === "ai" ? "AI draft" : meta?.source === "reused" ? "reused draft" : "edits"} — click Save to keep.
                            </div>
                          )}
                          {(() => {
                            const cites = (hasDraft ? meta?.citations : (showingSource ? ((q as any).sourceCitations as any[]) : (q.citations as any[]))) || [];
                            return Array.isArray(cites) && cites.length > 0 ? (
                              <div className="text-xs text-muted-foreground">Citations: {cites.map((c: any) => c.source).filter(Boolean).join("; ")}</div>
                            ) : null;
                          })()}
                          <div className="flex flex-wrap gap-2 items-center">
                            <Button size="sm" variant="outline" onClick={() => generateAnswerMutation.mutate(q.id)} disabled={isGenerating} data-testid={`button-generate-${q.id}`}>
                              <Sparkles className="h-3 w-3 mr-1" />{isGenerating ? "Generating…" : "Generate"}
                            </Button>
                            <Button size="sm" onClick={() => saveAnswerMutation.mutate({ qid: q.id, answer: value, citations: meta?.citations ?? (Array.isArray(q.citations) ? (q.citations as any[]) : []), answerSource: meta?.source ?? "edit" })} disabled={!dirty || saveAnswerMutation.isPending} data-testid={`button-save-answer-${q.id}`}>
                              Save
                            </Button>
                            {dirty && (
                              <Button size="sm" variant="ghost" onClick={() => { setAnswerDrafts((prev) => { const n = { ...prev }; delete n[q.id]; return n; }); setDraftMeta((prev) => { const n = { ...prev }; delete n[q.id]; return n; }); }} data-testid={`button-discard-${q.id}`}>
                                Discard
                              </Button>
                            )}
                            {hasSource && !showingSource && (
                              <Button size="sm" variant="outline" onClick={() => revertSourceMutation.mutate(q.id)} disabled={revertSourceMutation.isPending} data-testid={`button-back-to-source-${q.id}`}>
                                <FileText className="h-3 w-3 mr-1" />Back to source
                              </Button>
                            )}
                            <Button size="sm" variant="outline" onClick={() => setVersionsForQid(q.id)} data-testid={`button-versions-${q.id}`}>
                              <History className="h-3 w-3 mr-1" />History
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => setReuseForQid(q.id)}>
                              Reuse prior
                            </Button>
                          </div>
                        </>
                      );
                    })()}
                    <div className="flex flex-wrap gap-2 items-center">
                      <Select value={q.status} onValueChange={(v) => updateQuestionMutation.mutate({ qid: q.id, patch: { status: v } })}>
                        <SelectTrigger className="w-40 h-8"><SelectValue /></SelectTrigger>
                        <SelectContent>{TENDER_QUESTION_STATUSES.map((s) => <SelectItem key={s} value={s}>{s.replace("_", " ")}</SelectItem>)}</SelectContent>
                      </Select>
                      {(() => {
                        // Task #309: per-question category override.
                        const override = ((q as any).categoryOverride as string | null) || null;
                        const resolved = mapToCategory(q.section, q.question, override);
                        const isCustom = resolved?.startsWith("custom:");
                        const selectValue = override
                          ? (isCanonicalCategory(override) ? override : "__custom__")
                          : "__auto__";
                        const autoSlug = mapToCategory(q.section, q.question, null);
                        const autoLabel = autoSlug
                          ? (getCategory(autoSlug)?.label
                              || autoSlug.replace(/^custom:/, "").replace(/_/g, " "))
                          : "Uncategorised";
                        return (
                          <Select
                            value={selectValue}
                            onValueChange={(v) => {
                              if (v === "__auto__") {
                                updateQuestionMutation.mutate({ qid: q.id, patch: { categoryOverride: null } });
                                return;
                              }
                              if (v === "__custom__") {
                                const label = prompt("Custom category label:", isCustom ? (override?.replace(/^custom:/, "").replace(/_/g, " ") ?? "") : "");
                                if (label === null) return;
                                const slug = slugifyCustomCategory(label);
                                if (!slug) {
                                  toast({ title: "Category label can't be empty", variant: "destructive" });
                                  return;
                                }
                                updateQuestionMutation.mutate({ qid: q.id, patch: { categoryOverride: slug } });
                                return;
                              }
                              updateQuestionMutation.mutate({ qid: q.id, patch: { categoryOverride: v } });
                            }}
                          >
                            <SelectTrigger className="w-52 h-8" data-testid={`select-category-${q.id}`}>
                              <SelectValue>
                                {override
                                  ? (isCanonicalCategory(override)
                                      ? (getCategory(override)?.label ?? override)
                                      : `Custom: ${override.replace(/^custom:/, "").replace(/_/g, " ")}`)
                                  : `Auto: ${autoLabel}`}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__auto__">Auto · {autoLabel}</SelectItem>
                              {RFI_RFQ_CATEGORIES.map((c) => (
                                <SelectItem key={c.slug} value={c.slug}>{c.label}</SelectItem>
                              ))}
                              <SelectItem value="__custom__">Custom…</SelectItem>
                            </SelectContent>
                          </Select>
                        );
                      })()}
                      <Button size="sm" variant="ghost" onClick={() => { if (confirm("Delete question?")) deleteQuestionMutation.mutate(q.id); }}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
                ));
              })()}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="knowledge">
          <Card>
            <CardHeader>
              <CardTitle>Knowledge sources</CardTitle>
              <CardDescription>
                These sources feed the AI when generating answers and in chat. Every document marked "Active (Feeding AI)" is on by default — turn any off for this tender, or add extra files or web links below.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {!ksData ? (
                <Skeleton className="h-24 w-full" />
              ) : (
                <>
                  <div className="space-y-2" data-testid="knowledge-source-list">
                    {ksData.sources.length === 0 && (
                      <div className="text-sm text-muted-foreground">No knowledge sources yet. Mark documents as "Active (Feeding AI)" in the Docs panel, or add a source below.</div>
                    )}
                    {ksData.sources.map((s: any) => (
                      <div key={`${s.kind}:${s.ref}`} className="flex items-center justify-between gap-3 border rounded p-2" data-testid={`ks-${s.kind}-${s.ref}`}>
                        <div className="min-w-0 flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={!!s.included}
                            onChange={(e) => toggleKsMutation.mutate({ kind: s.kind, ref: s.ref, included: e.target.checked })}
                            disabled={toggleKsMutation.isPending}
                            data-testid={`ks-toggle-${s.kind}-${s.ref}`}
                            className="h-4 w-4"
                          />
                          <div className="min-w-0">
                            <div className="font-medium truncate flex items-center gap-2">
                              {s.kind === "url" ? <ExternalLink className="h-3 w-3 shrink-0" /> : <FileText className="h-3 w-3 shrink-0" />}
                              {s.kind === "url" ? (
                                <a href={s.ref} target="_blank" rel="noreferrer" className="hover:underline truncate">{s.label}</a>
                              ) : (
                                <span className="truncate">{s.label}</span>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {s.kind === "active_doc" ? "Active doc" : s.kind === "asset_doc" ? "Added doc" : "Web link"}
                              {!s.extractable && s.kind !== "url" ? " · text not readable" : ""}
                            </div>
                          </div>
                        </div>
                        {s.rowId && s.kind !== "active_doc" && (
                          <Button variant="ghost" size="icon" onClick={() => deleteKsMutation.mutate(s.rowId)} data-testid={`ks-delete-${s.rowId}`}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="border-t pt-4 space-y-2">
                    <div className="text-sm font-medium">Add a knowledge source</div>
                    <div className="flex flex-wrap gap-2 items-end">
                      <div>
                        <Label className="text-xs">Type</Label>
                        <Select value={ksForm.kind} onValueChange={(v) => setKsForm((f) => ({ ...f, kind: v as any, ref: "" }))}>
                          <SelectTrigger className="w-40 h-9" data-testid="ks-add-kind"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="asset_doc">Attached document</SelectItem>
                            <SelectItem value="url">Web link (URL)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      {ksForm.kind === "asset_doc" ? (
                        <div className="min-w-[16rem]">
                          <Label className="text-xs">Document</Label>
                          <Select value={ksForm.ref} onValueChange={(v) => setKsForm((f) => ({ ...f, ref: v, label: v }))}>
                            <SelectTrigger className="h-9" data-testid="ks-add-asset"><SelectValue placeholder="Choose a file…" /></SelectTrigger>
                            <SelectContent>
                              {(ksData.availableAssets || []).map((a) => (
                                <SelectItem key={a.filename} value={a.filename}>{a.filename}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      ) : (
                        <div className="min-w-[18rem] flex-1">
                          <Label className="text-xs">URL</Label>
                          <Input value={ksForm.ref} onChange={(e) => setKsForm((f) => ({ ...f, ref: e.target.value }))} placeholder="https://…" data-testid="ks-add-url" className="h-9" />
                        </div>
                      )}
                      <div className="min-w-[12rem]">
                        <Label className="text-xs">Label (optional)</Label>
                        <Input value={ksForm.label} onChange={(e) => setKsForm((f) => ({ ...f, label: e.target.value }))} placeholder="Friendly name" data-testid="ks-add-label" className="h-9" />
                      </div>
                      <Button onClick={() => addKsMutation.mutate()} disabled={!ksForm.ref.trim() || addKsMutation.isPending} data-testid="ks-add-submit">
                        <Plus className="h-4 w-4 mr-1" />Add
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="artifacts">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Generated artifacts</CardTitle>
              <Button size="sm" onClick={() => setArtifactOpen(true)} data-testid="button-new-artifact"><Plus className="h-4 w-4 mr-1" />New artifact</Button>
            </CardHeader>
            <CardContent className="space-y-2">
              {data.artifacts.length === 0 ? <div className="text-sm text-muted-foreground">None yet.</div> : data.artifacts.map((a) => (
                <Card key={a.id}>
                  <CardContent className="pt-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-medium">{a.title}</div>
                        <div className="text-xs text-muted-foreground">{a.kind} · {new Date(a.createdAt!).toLocaleString()}</div>
                      </div>
                      <Button variant="ghost" size="icon" onClick={() => deleteArtifactMutation.mutate(a.id)}><Trash2 className="h-4 w-4" /></Button>
                    </div>
                    <pre className="mt-2 text-xs bg-muted p-2 rounded overflow-x-auto max-h-64">{JSON.stringify(a.content, null, 2)}</pre>
                  </CardContent>
                </Card>
              ))}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="chat">
          <Card>
            <CardHeader>
              <CardTitle>Certified tender chat</CardTitle>
              <CardDescription>Admin/Owner only. Answers are grounded in this tender's documents and approved cross-tender answers.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-3 max-h-[60vh] overflow-y-auto mb-3" data-testid="chat-log">
                {data.chat.length === 0 && <div className="text-sm text-muted-foreground">No messages yet.</div>}
                {data.chat.map((m) => (
                  <div key={m.id} className={`p-3 rounded ${m.role === "user" ? "bg-blue-50 dark:bg-blue-950/30" : "bg-muted"}`}>
                    <div className="text-xs uppercase text-muted-foreground mb-1">{m.role}</div>
                    <div className="whitespace-pre-wrap text-sm">{m.content}</div>
                    {Array.isArray(m.citations) && (m.citations as any[]).length > 0 && (
                      <div className="mt-2 text-xs text-muted-foreground">Citations: {(m.citations as any[]).map((c: any) => c.source).filter(Boolean).join("; ")}</div>
                    )}
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <Input value={chatInput} onChange={(e) => setChatInput(e.target.value)} placeholder="Ask the certified assistant…"
                  onKeyDown={(e) => { if (e.key === "Enter" && chatInput.trim() && !chatMutation.isPending) chatMutation.mutate(); }} data-testid="input-chat" />
                <Button onClick={() => chatMutation.mutate()} disabled={!chatInput.trim() || chatMutation.isPending} data-testid="button-send-chat">
                  <Send className="h-4 w-4" />
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="history">
          <Card>
            <CardHeader>
              <CardTitle>Past approved answers</CardTitle>
              <CardDescription>Search the learning index of approved answers from other tenders. §10 ranks won &gt; no-decision &gt; lost so what resonated surfaces first.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-2 mb-3">
                <Input value={historySearch} onChange={(e) => setHistorySearch(e.target.value)} placeholder="Search questions or answers (min 2 chars)…" className="flex-1 min-w-[240px]" data-testid="input-history-search" />
                <Select value={historyOutcomeFilter} onValueChange={setHistoryOutcomeFilter}>
                  <SelectTrigger className="w-[180px]" data-testid="select-history-outcome"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All outcomes</SelectItem>
                    <SelectItem value="won">Won only (resonated)</SelectItem>
                    <SelectItem value="no_decision">No decision</SelectItem>
                    <SelectItem value="lost">Lost</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                {(historyData?.results || [])
                  .filter((r: any) => historyOutcomeFilter === "all" ? true : (r.outcome || "none") === historyOutcomeFilter)
                  .map((r: any) => (
                  <Card key={r.id} className={r.outcome === "won" ? "border-emerald-300 dark:border-emerald-700" : undefined}>
                    <CardContent className="pt-4">
                      <div className="flex items-center justify-between gap-2">
                        {r.section && <div className="text-xs uppercase text-muted-foreground">{r.section}</div>}
                        {r.outcome && (
                          <Badge variant={r.outcome === "won" ? "default" : r.outcome === "lost" ? "destructive" : "secondary"} data-testid={`badge-history-outcome-${r.id}`}>
                            {r.outcome === "won" ? "Resonated · Won" : r.outcome === "no_decision" ? "No decision" : "Lost"}
                          </Badge>
                        )}
                      </div>
                      <div className="font-medium text-sm">{r.question}</div>
                      <div className="text-sm mt-1 whitespace-pre-wrap line-clamp-4">{r.answer}</div>
                    </CardContent>
                  </Card>
                ))}
                {historySearch.length >= 2 && (historyData?.results || []).length === 0 && (
                  <div className="text-sm text-muted-foreground">No matches.</div>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="approval">
          <Card>
            <CardHeader>
              <CardTitle>Approval ledger</CardTitle>
              <CardDescription>Approve and submit require the Owner role.</CardDescription>
            </CardHeader>
            <CardContent>
              {data.approvals.length === 0 ? <div className="text-sm text-muted-foreground">No transitions yet.</div> : (
                <div className="space-y-2">
                  {data.approvals.map((a) => (
                    <div key={a.id} className="border rounded p-3 text-sm">
                      <div className="flex justify-between">
                        <div><strong>{a.fromStatus}</strong> → <strong>{a.toStatus}</strong> ({a.decision})</div>
                        <div className="text-xs text-muted-foreground">{new Date(a.createdAt!).toLocaleString()}</div>
                      </div>
                      {a.notes && <div className="text-muted-foreground mt-1">{a.notes}</div>}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="context">
          <Card>
            <CardHeader>
              <CardTitle>Strategic context</CardTitle>
              <CardDescription>
                The AI assistant injects these as the [TENDER CONTEXT] block. They steer tone, framing, and the optimisation objective on every generated answer and chat reply.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {guidanceData?.skill && (
                <div className="text-xs text-muted-foreground flex items-center gap-1" data-testid="text-active-skill">
                  <BookOpen className="h-3 w-3" /> Active doctrine: <span className="font-semibold">{guidanceData.skill.name}</span> v{guidanceData.skill.version}
                </div>
              )}
              <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label>Strategic goal</Label>
                  <Textarea rows={2} value={ctx.strategicGoal} onChange={(e) => setCtx((s) => ({ ...s, strategicGoal: e.target.value }))} placeholder="What's the real win for Dot if we secure this?" data-testid="input-ctx-goal" />
                </div>
                <div className="space-y-1.5">
                  <Label>Buyer persona</Label>
                  <Input value={ctx.buyerPersona} onChange={(e) => setCtx((s) => ({ ...s, buyerPersona: e.target.value }))} placeholder="e.g. CIO at retail MVNO" data-testid="input-ctx-persona" />
                </div>
                <div className="space-y-1.5">
                  <Label>Deal size</Label>
                  <Input value={ctx.dealSize} onChange={(e) => setCtx((s) => ({ ...s, dealSize: e.target.value }))} placeholder="e.g. $1.2M ARR, 50k lines" data-testid="input-ctx-size" />
                </div>
                <div className="space-y-1.5">
                  <Label>Tone</Label>
                  <Select value={ctx.tone || "_unset"} onValueChange={(v) => setCtx((s) => ({ ...s, tone: v === "_unset" ? "" : v }))}>
                    <SelectTrigger data-testid="select-ctx-tone"><SelectValue placeholder="Inherit default" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_unset">Inherit default</SelectItem>
                      <SelectItem value="executive">Executive</SelectItem>
                      <SelectItem value="technical">Technical</SelectItem>
                      <SelectItem value="consultative">Consultative</SelectItem>
                      <SelectItem value="compliance">Compliance</SelectItem>
                      <SelectItem value="persuasive">Persuasive</SelectItem>
                      <SelectItem value="concise">Concise</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Optimisation objective</Label>
                  <Select value={ctx.optimizationObjective || "_unset"} onValueChange={(v) => setCtx((s) => ({ ...s, optimizationObjective: v === "_unset" ? "" : v }))}>
                    <SelectTrigger data-testid="select-ctx-objective"><SelectValue placeholder="Inherit default" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_unset">Inherit default</SelectItem>
                      <SelectItem value="compliance">Compliance</SelectItem>
                      <SelectItem value="differentiation">Differentiation</SelectItem>
                      <SelectItem value="brevity">Brevity</SelectItem>
                      <SelectItem value="technical_depth">Technical depth</SelectItem>
                      <SelectItem value="persuasion">Persuasion</SelectItem>
                      <SelectItem value="speed">Speed</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <Label>Success criteria</Label>
                  <Textarea rows={2} value={ctx.successCriteria} onChange={(e) => setCtx((s) => ({ ...s, successCriteria: e.target.value }))} placeholder="How will we know this response did its job?" data-testid="input-ctx-success" />
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <Label>Competitors (comma-separated, internal-only — never named in output)</Label>
                  <Input value={ctx.competitors} onChange={(e) => setCtx((s) => ({ ...s, competitors: e.target.value }))} placeholder="e.g. Truphone, 1NCE, Plintron" data-testid="input-ctx-competitors" />
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <Label>Differentiators (comma-separated)</Label>
                  <Input value={ctx.differentiators} onChange={(e) => setCtx((s) => ({ ...s, differentiators: e.target.value }))} placeholder="e.g. Dot orchestration, multi-IMSI, CMP" data-testid="input-ctx-differentiators" />
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <Label>Constraints (one per line — surfaced alongside any constrained capability)</Label>
                  <Textarea rows={3} value={ctx.constraints} onChange={(e) => setCtx((s) => ({ ...s, constraints: e.target.value }))} placeholder="e.g. No on-prem deploy. EU data residency only." data-testid="input-ctx-constraints" />
                </div>
              </div>
              <div className="flex justify-end">
                <Button onClick={() => saveContextMutation.mutate()} disabled={saveContextMutation.isPending} data-testid="button-save-context">
                  {saveContextMutation.isPending ? "Saving…" : "Save context"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="links">
          <Card>
            <CardHeader>
              <CardTitle>Linked references</CardTitle>
              <CardDescription>
                Tie this tender to business cases, opportunities, brands, and research notes. Linked summaries are injected into the AI's context block on every generation.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid md:grid-cols-4 gap-2">
                <Select value={linkForm.kind} onValueChange={(v) => setLinkForm((f) => ({ ...f, kind: v }))}>
                  <SelectTrigger data-testid="select-link-kind"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="business_case">Business case</SelectItem>
                    <SelectItem value="opportunity">Opportunity</SelectItem>
                    <SelectItem value="brand">Brand</SelectItem>
                    <SelectItem value="market_research">Research note</SelectItem>
                  </SelectContent>
                </Select>
                <Input placeholder="Ref ID" value={linkForm.refId} onChange={(e) => setLinkForm((f) => ({ ...f, refId: e.target.value }))} data-testid="input-link-refid" />
                <Input placeholder="Label (optional)" value={linkForm.label} onChange={(e) => setLinkForm((f) => ({ ...f, label: e.target.value }))} data-testid="input-link-label" />
                <Button onClick={() => addLinkMutation.mutate()} disabled={!linkForm.refId.trim() || addLinkMutation.isPending} data-testid="button-add-link">
                  <Plus className="h-4 w-4 mr-1" />Add
                </Button>
              </div>
              <Textarea
                placeholder="Optional summary — short note about how this reference applies to the tender. The summary (not the full record) is what the AI sees."
                rows={2}
                value={linkForm.summary}
                onChange={(e) => setLinkForm((f) => ({ ...f, summary: e.target.value }))}
                data-testid="input-link-summary"
              />
              <div className="space-y-2">
                {(linksData?.links || []).length === 0 ? (
                  <div className="text-sm text-muted-foreground">No links yet.</div>
                ) : (
                  (linksData?.links || []).map((l: any) => (
                    <div key={l.id} className="border rounded p-3 flex items-start justify-between gap-3" data-testid={`link-${l.id}`}>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Badge variant="outline" className="text-[10px]">{l.kind}</Badge>
                          <span className="font-medium text-sm">{l.label || l.refId}</span>
                          {l.label && <span className="text-xs text-muted-foreground">({l.refId})</span>}
                        </div>
                        {l.summary && <div className="text-xs text-muted-foreground mt-1 whitespace-pre-wrap">{l.summary}</div>}
                      </div>
                      <Button variant="ghost" size="icon" onClick={() => deleteLinkMutation.mutate(l.id)}><Trash2 className="h-4 w-4" /></Button>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="survey">
          <Card>
            <CardHeader>
              <CardTitle>Post-tender win/loss survey</CardTitle>
              <CardDescription>
                Owner-only. Closes the doctrine §10 learning loop — what worked, what didn't, evaluator feedback. Feeds future strategic context.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {data?.tender?.status !== "submitted" && (
                <div className="text-sm rounded border border-amber-200 bg-amber-50 dark:bg-amber-950/30 p-3 text-amber-900 dark:text-amber-200">
                  Survey unlocks once the tender is submitted to the prospect.
                </div>
              )}
              {!isOwner && (
                <div className="text-sm rounded border border-amber-200 bg-amber-50 dark:bg-amber-950/30 p-3 text-amber-900 dark:text-amber-200">
                  Read-only — Owner role required to record or change the survey.
                </div>
              )}
              <div className="grid md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label>Outcome</Label>
                  <Select value={survey.outcome || "_unset"} onValueChange={(v) => setSurvey((s) => ({ ...s, outcome: v === "_unset" ? "" : v }))}>
                    <SelectTrigger data-testid="select-survey-outcome"><SelectValue placeholder="Not set" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_unset">Not set</SelectItem>
                      <SelectItem value="won">Won</SelectItem>
                      <SelectItem value="lost">Lost</SelectItem>
                      <SelectItem value="no_decision">No decision</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Score / ranking received</Label>
                  <Input value={survey.scoreReceived} onChange={(e) => setSurvey((s) => ({ ...s, scoreReceived: e.target.value }))} placeholder="e.g. 87 / 100 or #2 of 5" disabled={!isOwner} data-testid="input-survey-score" />
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <Label>Win/loss reason</Label>
                  <Textarea rows={2} value={survey.winLossReason} onChange={(e) => setSurvey((s) => ({ ...s, winLossReason: e.target.value }))} disabled={!isOwner} data-testid="input-survey-reason" />
                </div>
                <div className="space-y-1.5">
                  <Label>What worked</Label>
                  <Textarea rows={3} value={survey.whatWorked} onChange={(e) => setSurvey((s) => ({ ...s, whatWorked: e.target.value }))} disabled={!isOwner} data-testid="input-survey-worked" />
                </div>
                <div className="space-y-1.5">
                  <Label>What didn't</Label>
                  <Textarea rows={3} value={survey.whatDidnt} onChange={(e) => setSurvey((s) => ({ ...s, whatDidnt: e.target.value }))} disabled={!isOwner} data-testid="input-survey-didnt" />
                </div>
                <div className="space-y-1.5">
                  <Label>Evaluator feedback</Label>
                  <Textarea rows={3} value={survey.evaluatorFeedback} onChange={(e) => setSurvey((s) => ({ ...s, evaluatorFeedback: e.target.value }))} disabled={!isOwner} data-testid="input-survey-feedback" />
                </div>
                <div className="space-y-1.5">
                  <Label>Lessons learned</Label>
                  <Textarea rows={3} value={survey.lessonsLearned} onChange={(e) => setSurvey((s) => ({ ...s, lessonsLearned: e.target.value }))} disabled={!isOwner} data-testid="input-survey-lessons" />
                </div>
                <div className="space-y-1.5">
                  <Label>Reported deal size</Label>
                  <Input value={survey.dealSizeReported || ""} onChange={(e) => setSurvey((s: any) => ({ ...s, dealSizeReported: e.target.value }))} placeholder="e.g. $1.4M ARR signed" disabled={!isOwner} data-testid="input-survey-deal-size" />
                </div>
                <div className="space-y-1.5">
                  <Label>Lost to (competitor)</Label>
                  <Input value={survey.lostToCompetitor || ""} onChange={(e) => setSurvey((s: any) => ({ ...s, lostToCompetitor: e.target.value }))} placeholder="Competitor name (internal only)" disabled={!isOwner} data-testid="input-survey-lost-to" />
                </div>
              </div>
              <div className="space-y-2">
                <Label className="flex items-center gap-2"><Paperclip className="h-4 w-4" />Attachments (debrief decks, evaluator PDFs)</Label>
                <div className="flex flex-wrap gap-2">
                  {(surveyData?.survey?.attachments || []).map((a: any, i: number) => (
                    <a key={i} href={a.url} target="_blank" rel="noreferrer" className="text-xs px-2 py-1 border rounded hover:bg-muted" data-testid={`link-survey-attachment-${i}`}>
                      {a.name}
                    </a>
                  ))}
                </div>
                {isOwner && data?.tender?.status === "submitted" && (
                  <>
                    <input
                      ref={surveyFileRef}
                      type="file"
                      hidden
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) uploadSurveyAttachmentMutation.mutate(f);
                        if (e.target) e.target.value = "";
                      }}
                    />
                    <Button size="sm" variant="outline" onClick={() => surveyFileRef.current?.click()} disabled={uploadSurveyAttachmentMutation.isPending} data-testid="button-upload-survey-attachment">
                      <Upload className="h-3 w-3 mr-1" />{uploadSurveyAttachmentMutation.isPending ? "Uploading…" : "Add attachment"}
                    </Button>
                  </>
                )}
              </div>
              <div className="flex justify-end">
                <Button onClick={() => saveSurveyMutation.mutate()} disabled={!isOwner || saveSurveyMutation.isPending} data-testid="button-save-survey">
                  {saveSurveyMutation.isPending ? "Saving…" : "Save survey"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="audit">
          <Card>
            <CardHeader><CardTitle>Audit log</CardTitle></CardHeader>
            <CardContent>
              <div className="space-y-1 max-h-[60vh] overflow-y-auto text-sm font-mono">
                {data.auditLog.map((e) => (
                  <div key={e.id} className="border-b py-1">
                    <span className="text-muted-foreground">{new Date(e.createdAt!).toLocaleString()}</span>
                    {" · "}<strong>{e.event}</strong>{e.message ? ` — ${e.message}` : ""}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={artifactOpen} onOpenChange={setArtifactOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Generate artifact</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Kind</Label>
              <Select value={artForm.kind} onValueChange={(v) => setArtForm((f) => ({ ...f, kind: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{TENDER_ARTIFACT_KINDS.map((k) => <SelectItem key={k} value={k}>{k.replace("_", " ")}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label>Title</Label><Input value={artForm.title} onChange={(e) => setArtForm((f) => ({ ...f, title: e.target.value }))} data-testid="input-art-title" /></div>
            <div><Label>Prompt / instructions</Label><Textarea rows={4} value={artForm.prompt} onChange={(e) => setArtForm((f) => ({ ...f, prompt: e.target.value }))} data-testid="textarea-art-prompt" /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setArtifactOpen(false)}>Cancel</Button>
            <Button onClick={() => artifactMutation.mutate()} disabled={!artForm.title || !artForm.prompt || artifactMutation.isPending} data-testid="button-generate-artifact">
              {artifactMutation.isPending ? "Generating…" : "Generate"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!reuseForQid} onOpenChange={(v) => !v && setReuseForQid(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Reuse a prior approved answer</DialogTitle></DialogHeader>
          <Input value={historySearch} onChange={(e) => setHistorySearch(e.target.value)} placeholder="Search…" />
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {(historyData?.results || []).map((r: any) => (
              <Card key={r.id} className="cursor-pointer hover:bg-accent" onClick={() => reuseForQid && reuseMutation.mutate({ qid: reuseForQid, sourceQuestionId: r.id })}>
                <CardContent className="pt-3">
                  <div className="font-medium text-sm">{r.question}</div>
                  <div className="text-xs text-muted-foreground line-clamp-3 mt-1">{r.answer}</div>
                </CardContent>
              </Card>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!versionsForQid} onOpenChange={(v) => !v && setVersionsForQid(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader><DialogTitle>Answer version history</DialogTitle></DialogHeader>
          <div className="space-y-2 max-h-[60vh] overflow-y-auto" data-testid="version-history-list">
            {versionsLoading && <Skeleton className="h-24 w-full" />}
            {!versionsLoading && (versionsData?.versions || []).length === 0 && (
              <div className="text-sm text-muted-foreground">No saved versions yet. Each time you save an answer a version is recorded here.</div>
            )}
            {(versionsData?.versions || []).map((v: any) => (
              <Card key={v.id} data-testid={`version-${v.id}`}>
                <CardContent className="pt-3">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{v.source || "edit"}</Badge>
                      <span className="text-xs text-muted-foreground">{v.createdAt ? new Date(v.createdAt).toLocaleString() : ""}</span>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => versionsForQid && restoreVersionMutation.mutate({ qid: versionsForQid, versionId: v.id })} disabled={restoreVersionMutation.isPending} data-testid={`button-restore-${v.id}`}>
                      <RefreshCw className="h-3 w-3 mr-1" />Restore
                    </Button>
                  </div>
                  <div className="text-sm whitespace-pre-wrap line-clamp-6">{v.answer}</div>
                  {Array.isArray(v.citations) && v.citations.length > 0 && (
                    <div className="text-xs text-muted-foreground mt-1">Citations: {v.citations.map((c: any) => c.source).filter(Boolean).join("; ")}</div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
