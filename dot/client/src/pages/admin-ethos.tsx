import { useState, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Loader2, ArrowLeft, Heart, Target, Lightbulb, Users, Globe, ShieldCheck, Compass, Plus, Pencil, Trash2, ExternalLink, BookOpen, Palette, Type, Square, MessageSquare, Languages, CheckCircle2, AlertTriangle, Sparkles, FileDown, Bot } from "lucide-react";
import { Link } from "wouter";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useLanguage } from "@/components/LanguageProvider";
import { useTheme } from "@/components/ThemeProvider";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { RoeAgentChat } from "@/components/scoped-agents";

interface RoamCoverageRow {
  key: "oxion-tokens" | "image" | "presentation" | "flashcards" | "audio" | "video";
  wired: boolean;
  registered: boolean;
  applied: boolean;
}

interface RoamBrandFinish {
  source: "fallback" | "instruction";
  skill: {
    name: string;
    url: string;
    previewUrl: string;
    description: string;
    registered: boolean;
    instructionId: string | null;
  };
  palette: Array<{ name: string; hex: string }>;
  typography: { fontFamily: string; note: string };
  radius: { px: number; note: string };
  voice: { summary: string; note: string };
  localeCapitalization: { enUS: string; esMX: string };
  coverage: RoamCoverageRow[];
}

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

interface GitInstruction {
  id: string;
  name: string;
  url: string;
  description: string | null;
  sortOrder: number | null;
  body: string | null;
  kind: string | null;
  version: number | null;
  sourceFilename: string | null;
  sourceMimeType: string | null;
  createdAt: string;
  updatedAt: string;
}

const ETHOS_SECTIONS = [
  {
    icon: Target,
    title: "Mission",
    color: "text-blue-600",
    bgColor: "bg-blue-50 dark:bg-blue-900/20",
    borderColor: "border-l-blue-500",
    content: "To democratize connectivity by enabling brands worldwide to launch and operate their own wireless services. We believe everyone deserves access to affordable, reliable connectivity.",
  },
  {
    icon: Compass,
    title: "Vision",
    color: "text-purple-600",
    bgColor: "bg-purple-50 dark:bg-purple-900/20",
    borderColor: "border-l-purple-500",
    content: "A world where any brand can become a connectivity provider — breaking the telecom monopoly and putting the power of wireless services into the hands of innovators.",
  },
  {
    icon: Heart,
    title: "Core Values",
    color: "text-red-500",
    bgColor: "bg-red-50 dark:bg-red-900/20",
    borderColor: "border-l-red-500",
    content: "",
    values: [
      { label: "Customer Obsession", desc: "Every decision starts with how it impacts our brand partners and their subscribers." },
      { label: "Radical Transparency", desc: "We share openly — with our team, our partners, and our community. No hidden agendas." },
      { label: "Relentless Improvement", desc: "Good enough is never enough. We iterate, measure, and push ourselves to be better every day." },
      { label: "Ownership Mentality", desc: "We act like owners. Every team member takes responsibility for outcomes, not just tasks." },
      { label: "Speed with Purpose", desc: "We move fast but with intention. Quick iteration over endless planning." },
    ],
  },
  {
    icon: Users,
    title: "How We Work",
    color: "text-emerald-600",
    bgColor: "bg-emerald-50 dark:bg-emerald-900/20",
    borderColor: "border-l-emerald-500",
    content: "",
    values: [
      { label: "Small Teams, Big Impact", desc: "Lean, empowered teams that can move autonomously while staying aligned on outcomes." },
      { label: "Data-Driven Decisions", desc: "We measure what matters and let data guide our strategy — not assumptions." },
      { label: "Collaborative by Default", desc: "Cross-functional collaboration is how we solve hard problems. Silos slow us down." },
      { label: "Bias for Action", desc: "When in doubt, ship. Learn from real users, not hypothetical scenarios." },
    ],
  },
  {
    icon: Globe,
    title: "Our Commitment",
    color: "text-teal-600",
    bgColor: "bg-teal-50 dark:bg-teal-900/20",
    borderColor: "border-l-teal-500",
    content: "We are committed to building a platform that is secure, scalable, and fair. Our technology choices, our business practices, and our relationships are all guided by the belief that connectivity is a utility — not a luxury.",
  },
  {
    icon: Lightbulb,
    title: "Innovation Principles",
    color: "text-amber-600",
    bgColor: "bg-amber-50 dark:bg-amber-900/20",
    borderColor: "border-l-amber-500",
    content: "",
    values: [
      { label: "Platform First", desc: "Build reusable, composable platforms — not one-off solutions." },
      { label: "API-Native", desc: "Everything we build should be accessible through clean, well-documented APIs." },
      { label: "Automate Everything", desc: "If a process happens more than twice, automate it." },
      { label: "Security by Design", desc: "Security is not an afterthought. It's embedded in how we build from day one." },
    ],
  },
];

export default function AdminEthos() {
  const { toast } = useToast();
  const { t } = useLanguage();
  const { brandTheme } = useTheme();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingInstruction, setEditingInstruction] = useState<GitInstruction | null>(null);
  const [formName, setFormName] = useState("");
  const [formUrl, setFormUrl] = useState("");
  const [formDescription, setFormDescription] = useState("");
  const [formBody, setFormBody] = useState("");
  const [formKind, setFormKind] = useState("");
  const [generatingInstructions, setGeneratingInstructions] = useState(false);
  const skillFileRef = useRef<HTMLInputElement>(null);

  // Task #578 — generate & download the Claude instructions markdown file.
  // Uses fetch (not apiRequest) because the response is a file attachment.
  async function handleGenerateClaudeInstructions() {
    setGeneratingInstructions(true);
    try {
      const res = await fetch("/api/admin/ethos/claude-instructions", {
        credentials: "include",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Generation failed (${res.status})`);
      }
      const disposition = res.headers.get("Content-Disposition") || "";
      const match = disposition.match(/filename="([^"]+)"/);
      const filename = match?.[1] || `oxio-platform-claude-instructions-${new Date().toISOString().slice(0, 10)}.md`;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast({ title: "Instructions file generated", description: `Downloaded ${filename}` });
    } catch (error: any) {
      toast({ title: "Failed to generate instructions file", description: error.message, variant: "destructive" });
    } finally {
      setGeneratingInstructions(false);
    }
  }

  const { data: user, isLoading } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });

  const { data: instructions = [], isLoading: instructionsLoading } = useQuery<GitInstruction[]>({
    queryKey: ["/api/git-instructions"],
    enabled: !!user && user.role === "owner",
  });

  const { data: brandFinish } = useQuery<RoamBrandFinish>({
    queryKey: ["/api/git-instructions/roam/brand-finish"],
    enabled: !!user && user.role === "owner",
  });

  // Coverage rows come from the server's per-consumer runtime probe.
  const COVERAGE_LABELS: Record<RoamCoverageRow["key"], { label: string; description: string }> = {
    "oxion-tokens": { label: t("ethos.coverageOxionTokens"), description: t("ethos.coverageOxionTokensDesc") },
    image: { label: t("ethos.coverageImage"), description: t("ethos.coverageImageDesc") },
    presentation: { label: t("ethos.coveragePresentation"), description: t("ethos.coveragePresentationDesc") },
    flashcards: { label: t("ethos.coverageFlashcards"), description: t("ethos.coverageFlashcardsDesc") },
    audio: { label: t("ethos.coverageAudio"), description: t("ethos.coverageAudioDesc") },
    video: { label: t("ethos.coverageVideo"), description: t("ethos.coverageVideoDesc") },
  };
  const coverageRows = brandFinish?.coverage ?? [];
  const activeBrandLabel =
    brandTheme === "oxion"
      ? t("theme.brandOxion")
      : brandTheme === "oxio"
        ? t("theme.brandOxio")
        : t("theme.brandDefault");

  // Invalidates both the list and the brand-finish payload (coverage pills).
  function invalidateInstructionCaches() {
    queryClient.invalidateQueries({ queryKey: ["/api/git-instructions"] });
    queryClient.invalidateQueries({ queryKey: ["/api/git-instructions/roam/brand-finish"] });
  }

  type SkillPayload = {
    name: string;
    url?: string;
    description?: string;
    body?: string;
    kind?: string;
  };

  const createMutation = useMutation({
    mutationFn: async (data: SkillPayload) => {
      const res = await apiRequest("POST", "/api/git-instructions", data);
      return res.json();
    },
    onSuccess: () => {
      invalidateInstructionCaches();
      toast({ title: "Instruction added" });
      closeDialog();
    },
    onError: (error: Error) => {
      toast({ title: "Failed to add instruction", description: error.message, variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: SkillPayload }) => {
      const res = await apiRequest("PATCH", `/api/git-instructions/${id}`, data);
      return res.json();
    },
    onSuccess: () => {
      invalidateInstructionCaches();
      toast({ title: "Instruction updated" });
      closeDialog();
    },
    onError: (error: Error) => {
      toast({ title: "Failed to update instruction", description: error.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/git-instructions/${id}`);
    },
    onSuccess: () => {
      invalidateInstructionCaches();
      toast({ title: "Instruction removed" });
    },
    onError: (error: Error) => {
      toast({ title: "Failed to remove instruction", description: error.message, variant: "destructive" });
    },
  });

  function openAddDialog() {
    setEditingInstruction(null);
    setFormName("");
    setFormUrl("");
    setFormDescription("");
    setFormBody("");
    setFormKind("");
    setDialogOpen(true);
  }

  function openEditDialog(instruction: GitInstruction) {
    setEditingInstruction(instruction);
    setFormName(instruction.name);
    setFormUrl(instruction.url || "");
    setFormDescription(instruction.description || "");
    setFormBody(instruction.body || "");
    setFormKind(instruction.kind || "");
    setDialogOpen(true);
  }

  function closeDialog() {
    setDialogOpen(false);
    setEditingInstruction(null);
    setFormName("");
    setFormUrl("");
    setFormDescription("");
    setFormBody("");
    setFormKind("");
  }

  // Task #304: a Skill is valid if it has either a URL or an inline body.
  // (Legacy registered git skills still rely on URL; new doctrine Skills
  // like the RFI/RFQ Response Strategy live entirely in body.)
  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!formName.trim()) return;
    if (!formUrl.trim() && !formBody.trim()) {
      toast({ title: "Add a Git URL or paste a body", variant: "destructive" });
      return;
    }
    const payload: SkillPayload = {
      name: formName.trim(),
      url: formUrl.trim() || undefined,
      description: formDescription.trim() || undefined,
      body: formBody.trim() || undefined,
      kind: formKind.trim() || undefined,
    };
    if (editingInstruction) {
      updateMutation.mutate({ id: editingInstruction.id, data: payload });
    } else {
      createMutation.mutate(payload);
    }
  }

  // Skill body upload — text/markdown only, owner-gated server-side.
  const uploadBodyMutation = useMutation({
    mutationFn: async ({ id, file }: { id: string; file: File }) => {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch(`/api/git-instructions/${id}/upload`, {
        method: "POST",
        body: fd,
        credentials: "include",
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Upload failed");
      return res.json();
    },
    onSuccess: (instruction: GitInstruction) => {
      setFormBody(instruction.body || "");
      invalidateInstructionCaches();
      toast({ title: "Skill body uploaded", description: `v${instruction.version ?? "?"}` });
    },
    onError: (error: Error) => {
      toast({ title: "Upload failed", description: error.message, variant: "destructive" });
    },
  });

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!user || user.role !== "owner") {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4">
        <ShieldCheck className="h-16 w-16 text-amber-500" />
        <h1 className="text-2xl font-bold">Owner Access Required</h1>
        <p className="text-muted-foreground text-center max-w-md">
          The Ethos & Instructions page is only accessible to workspace Owners. Contact your administrator for access.
        </p>
        <Link href="/admin">
          <Button variant="outline" className="gap-2 mt-4">
            <ArrowLeft className="h-4 w-4" />
            Back to Admin
          </Button>
        </Link>
      </div>
    );
  }

  const isMutating = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="min-h-screen bg-gradient-to-br from-background to-muted/30">
      <header className="sticky top-0 z-40 w-full border-b bg-background/80 dark:bg-background/80 backdrop-blur-md">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img src="/favicon.png" alt="Dot" className="h-6 w-6 dark:hidden" />
            <div>
              <h1 className="text-lg font-bold tracking-tight">{t("ethos.title")}</h1>
              <p className="text-xs text-muted-foreground hidden sm:block">{t("ethos.subtitle")}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <LanguageSelector />
            <ThemeToggle />
            <Link href="/admin">
              <Button variant="outline" size="sm" className="gap-2">
                <ArrowLeft className="h-4 w-4" />
                <span className="hidden sm:inline">{t("nav.backToAdmin")}</span>
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <div className="container mx-auto px-4 py-8 max-w-4xl">
        <div className="text-center mb-12">
          <h2 className="text-3xl font-bold tracking-tight mb-3">Our Ethos</h2>
          <p className="text-muted-foreground max-w-2xl mx-auto">
            The principles and values that guide how we build, operate, and grow as a team. This is who we are and what we stand for.
          </p>
        </div>

        <RoeAgentChat />

        <div className="space-y-6">
          {ETHOS_SECTIONS.map((section) => {
            const Icon = section.icon;
            return (
              <Card key={section.title} className={`border-l-4 ${section.borderColor}`}>
                <CardHeader className="pb-3">
                  <div className="flex items-center gap-3">
                    <div className={`p-2.5 rounded-lg ${section.bgColor}`}>
                      <Icon className={`h-5 w-5 ${section.color}`} />
                    </div>
                    <CardTitle className="text-xl">{section.title}</CardTitle>
                  </div>
                </CardHeader>
                <CardContent>
                  {section.content && (
                    <p className="text-muted-foreground leading-relaxed">{section.content}</p>
                  )}
                  {section.values && (
                    <div className="grid gap-4 sm:grid-cols-2">
                      {section.values.map((val) => (
                        <div key={val.label} className="p-4 rounded-lg bg-muted/50 border">
                          <h4 className="font-semibold text-sm mb-1">{val.label}</h4>
                          <p className="text-xs text-muted-foreground leading-relaxed">{val.desc}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>

        <div className="mt-16 mb-8">
          <div className="text-center mb-8">
            <h2 className="text-3xl font-bold tracking-tight mb-3">Instructions</h2>
            <p className="text-muted-foreground max-w-2xl mx-auto">
              Git-hosted instruction repositories (skills) that serve as business-level guidance for agents — covering problem solving, design approach, security, documentation, and more.
            </p>
          </div>

          <Card className="mb-6 border-l-4 border-l-blue-500">
            <CardHeader className="pb-3">
              <CardTitle className="text-lg flex items-center gap-2">
                <Palette className="h-5 w-5 text-blue-600" />
                Brand finish applied to generated content
              </CardTitle>
              <p className="text-xs text-muted-foreground mt-1" data-testid="text-brand-finish-caption">
                {t("ethos.appliesWhenOxion")}
              </p>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground leading-relaxed">
                Every image, slide deck, flashcard set, video, and narration produced by the Media &amp; Content Studio is post-processed with the Roam guidelines below before it is saved. The {brandFinish?.skill.name ?? "Roam Web Design System"} entry in the Instructions list is the source of truth.
              </p>

              {brandFinish && (
                <div className="flex flex-wrap gap-3 text-xs">
                  <a
                    href={brandFinish.skill.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
                    data-testid="link-roam-skill-url"
                  >
                    {brandFinish.skill.url} <ExternalLink className="h-3 w-3" />
                  </a>
                  <a
                    href={brandFinish.skill.previewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
                    data-testid="link-roam-preview-url"
                  >
                    {brandFinish.skill.previewUrl} <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}

              <div>
                <div className="flex items-center gap-2 mb-2">
                  <Palette className="h-4 w-4 text-muted-foreground" />
                  <h4 className="text-sm font-semibold">Palette</h4>
                </div>
                <div className="flex flex-wrap gap-3">
                  {(brandFinish?.palette ?? [
                    { name: "Primary", hex: "#2e92f8" },
                    { name: "Text", hex: "#02002e" },
                    { name: "Background", hex: "#f7f7f9" },
                    { name: "Success", hex: "#03c574" },
                    { name: "Warning", hex: "#f1b538" },
                    { name: "Error", hex: "#e5295d" },
                    { name: "Info", hex: "#a36ef7" },
                  ]).map((swatch) => (
                    <div key={swatch.hex} className="flex items-center gap-2">
                      <span
                        className="inline-block h-6 w-6 rounded border"
                        style={{ backgroundColor: swatch.hex }}
                        aria-hidden
                      />
                      <div className="text-xs">
                        <div className="font-medium leading-tight">{swatch.name}</div>
                        <div className="text-muted-foreground font-mono leading-tight">{swatch.hex}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex items-start gap-2">
                  <Type className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="text-sm">
                    <div className="font-semibold">Typography</div>
                    <div className="text-muted-foreground text-xs leading-relaxed">{brandFinish?.typography.note ?? "Figtree for any rendered text in images, slide decks, and video frames."}</div>
                  </div>
                </div>
                <div className="flex items-start gap-2">
                  <Square className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="text-sm">
                    <div className="font-semibold">Corner radius</div>
                    <div className="text-muted-foreground text-xs leading-relaxed">{brandFinish?.radius.note ?? "8 px on buttons, cards, badges, and other UI-style elements."}</div>
                  </div>
                </div>
                <div className="flex items-start gap-2">
                  <MessageSquare className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="text-sm">
                    <div className="font-semibold">Voice</div>
                    <div className="text-muted-foreground text-xs leading-relaxed">{brandFinish?.voice.summary ? `${brandFinish.voice.summary}. ${brandFinish.voice.note}` : "Clear, Helpful, Professional. Plain language; no telecom jargon without a gloss. CTAs are 1–3 words."}</div>
                  </div>
                </div>
                <div className="flex items-start gap-2">
                  <Languages className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="text-sm">
                    <div className="font-semibold">Locale capitalization</div>
                    <div className="text-muted-foreground text-xs leading-relaxed">
                      en-US: {brandFinish?.localeCapitalization.enUS ?? "Title Case titles, sentence case body."}
                      {" "}
                      es-MX: {brandFinish?.localeCapitalization.esMX ?? "sentence case throughout, formal 'usted'."}
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="mb-6 border-l-4 border-l-emerald-500" data-testid="card-roam-coverage">
            <CardHeader className="pb-3">
              <CardTitle className="text-lg flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-emerald-600" />
                {t("ethos.coverageTitle")}
              </CardTitle>
              <p className="text-xs text-muted-foreground mt-1">
                {t("ethos.activeBrandTheme")}: <span className="font-semibold" data-testid="text-active-brand-theme">{activeBrandLabel}</span>
              </p>
            </CardHeader>
            <CardContent className="space-y-2">
              {coverageRows.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">
                  {t("ethos.coverageLoading") || "Loading coverage…"}
                </p>
              ) : (
                coverageRows.map((row) => {
                  const labels = COVERAGE_LABELS[row.key];
                  const tone = row.applied ? "ok" : row.wired ? "warn" : "error";
                  const statusLabel = row.applied
                    ? t("ethos.applied")
                    : row.wired
                    ? t("ethos.notApplied")
                    : t("ethos.notWired") || "Not wired";
                  return (
                    <div
                      key={row.key}
                      className="flex items-start gap-3 p-3 rounded-md bg-muted/40 border"
                      data-testid={`coverage-row-${row.key}`}
                    >
                      {tone === "ok" ? (
                        <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle className={`h-5 w-5 shrink-0 mt-0.5 ${tone === "warn" ? "text-amber-500" : "text-red-600"}`} />
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold">{labels?.label ?? row.key}</span>
                          <span
                            className={`text-xs px-1.5 py-0.5 rounded ${
                              tone === "ok"
                                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300"
                                : tone === "warn"
                                ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
                                : "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-300"
                            }`}
                            data-testid={`coverage-status-${row.key}`}
                          >
                            {statusLabel}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5">{labels?.description}</p>
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          <Card className="mb-6 border-l-4 border-l-violet-500" data-testid="card-claude-instructions">
            <CardHeader className="pb-3">
              <CardTitle className="text-lg flex items-center gap-2">
                <Bot className="h-5 w-5 text-violet-600" />
                Claude Instructions
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground leading-relaxed">
                Generate a fresh markdown file that describes the entire platform — product overview,
                features, architecture, company ethos, registered Skills, and a complete live API
                inventory pulled from the running server. The file starts with the YAML frontmatter
                Claude Skills require, so you can import it directly via Claude's "Upload skill"
                dialog — or feed it to any AI assistant so it fully understands what the system can
                do and how to call it. Every click builds a brand-new, up-to-date snapshot; secrets
                and credentials are never included.
              </p>
              <Button
                onClick={handleGenerateClaudeInstructions}
                disabled={generatingInstructions}
                className="gap-2"
                data-testid="button-generate-claude-instructions"
              >
                {generatingInstructions ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <FileDown className="h-4 w-4" />
                )}
                {generatingInstructions ? "Generating…" : "Generate Claude Instructions"}
              </Button>
            </CardContent>
          </Card>

          <div className="flex justify-end mb-4">
            <Button onClick={openAddDialog} className="gap-2">
              <Plus className="h-4 w-4" />
              Add Instruction
            </Button>
          </div>

          {instructionsLoading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : instructions.length === 0 ? (
            <Card className="border-dashed">
              <CardContent className="flex flex-col items-center justify-center py-12">
                <BookOpen className="h-12 w-12 text-muted-foreground/50 mb-4" />
                <p className="text-muted-foreground text-sm">No instruction skills configured yet.</p>
                <Button variant="outline" className="mt-4 gap-2" onClick={openAddDialog}>
                  <Plus className="h-4 w-4" />
                  Add your first instruction
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {instructions.map((instruction) => {
                const extraLinks = Array.from(
                  new Set(
                    (instruction.description?.match(/https?:\/\/[^\s)]+/g) ?? [])
                      .map((u) => u.replace(/[.,;)]+$/, ""))
                      .filter((u) => u !== instruction.url),
                  ),
                );
                return (
                <Card key={instruction.id} className="border-l-4 border-l-indigo-500">
                  <CardContent className="flex items-start justify-between gap-4 py-5">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="p-2.5 rounded-lg bg-indigo-50 dark:bg-indigo-900/20 shrink-0">
                        <BookOpen className="h-5 w-5 text-indigo-600" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="font-semibold text-base">{instruction.name}</h3>
                          {instruction.kind && (
                            <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300">
                              {instruction.kind}
                            </span>
                          )}
                          {typeof instruction.version === "number" && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground" data-testid={`instruction-version-${instruction.id}`}>
                              v{instruction.version}
                            </span>
                          )}
                        </div>
                        {instruction.url && (
                          <a
                            href={instruction.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 mt-0.5 break-all"
                            data-testid={`instruction-url-${instruction.id}`}
                          >
                            {instruction.url}
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        )}
                        {extraLinks.map((url) => (
                          <a
                            key={url}
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1 mt-0.5 break-all"
                            data-testid={`instruction-preview-url-${instruction.id}`}
                          >
                            {url}
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        ))}
                        {instruction.description && (
                          <p className="text-sm text-muted-foreground mt-2 leading-relaxed">{instruction.description}</p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button variant="ghost" size="icon" onClick={() => openEditDialog(instruction)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:text-destructive"
                        onClick={() => deleteMutation.mutate(instruction.id)}
                        disabled={deleteMutation.isPending}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingInstruction ? "Edit Instruction" : "Add Instruction"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. Gstack"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="kind">Kind (optional)</Label>
              <Input
                id="kind"
                value={formKind}
                onChange={(e) => setFormKind(e.target.value)}
                placeholder="e.g. rfi_rfq, brand_finish, roam"
                data-testid="input-instruction-kind"
              />
              <p className="text-xs text-muted-foreground">A stable identifier used by consumers to find the active Skill (e.g. <code>rfi_rfq</code>).</p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="url">Git URL (optional)</Label>
              <Input
                id="url"
                value={formUrl}
                onChange={(e) => setFormUrl(e.target.value)}
                placeholder="https://github.com/org/repo"
                type="url"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="description">Description (optional)</Label>
              <Textarea
                id="description"
                value={formDescription}
                onChange={(e) => setFormDescription(e.target.value)}
                placeholder="Brief description of this instruction skill..."
                rows={2}
              />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <Label htmlFor="body">Body (doctrine / instructions)</Label>
                <div className="flex items-center gap-2">
                  {editingInstruction && typeof editingInstruction.version === "number" && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">v{editingInstruction.version}</span>
                  )}
                  {editingInstruction && (
                    <>
                      <input
                        ref={skillFileRef}
                        type="file"
                        accept=".md,.markdown,.txt,.pdf,.doc,.docx,.xls,.xlsx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/msword,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                        hidden
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) uploadBodyMutation.mutate({ id: editingInstruction.id, file: f });
                          e.target.value = "";
                        }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => skillFileRef.current?.click()}
                        disabled={uploadBodyMutation.isPending}
                        data-testid="button-upload-skill-body"
                      >
                        {uploadBodyMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                        Upload doc
                      </Button>
                    </>
                  )}
                </div>
              </div>
              <Textarea
                id="body"
                value={formBody}
                onChange={(e) => setFormBody(e.target.value)}
                placeholder="Paste the Skill doctrine here. Markdown is fine. Saving with changes here bumps the version."
                rows={10}
                className="font-mono text-xs"
                data-testid="textarea-instruction-body"
              />
              {editingInstruction?.sourceFilename && (
                <p className="text-[11px] text-muted-foreground">Last uploaded from: {editingInstruction.sourceFilename}</p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={closeDialog}>Cancel</Button>
              <Button type="submit" disabled={isMutating || !formName.trim() || (!formUrl.trim() && !formBody.trim())}>
                {isMutating && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                {editingInstruction ? "Save Changes" : "Add Instruction"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
