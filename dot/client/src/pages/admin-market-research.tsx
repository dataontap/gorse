import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  insertMarketResearchArticleSchema,
  MARKET_RESEARCH_CATEGORIES,
  type MarketResearchArticle,
  type MarketResearchCategory,
} from "@shared/schema";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ArrowLeft,
  Newspaper,
  Plus,
  Sparkles,
  Share2,
  Globe,
  ExternalLink,
  Loader2,
  Search,
  Trash2,
  Eye,
  EyeOff,
  Link2,
  Mail,
  CalendarClock,
  RefreshCw,
} from "lucide-react";
import { SiX, SiLinkedin, SiFacebook, SiWhatsapp } from "react-icons/si";

const CATEGORY_LABELS: Record<MarketResearchCategory, string> = {
  wireless_plans: "Wireless Plans",
  devices: "Devices",
  accessories: "Accessories",
  terrestrial: "Terrestrial",
  satellite: "Satellite",
  telecom_overview: "Telecom Industry",
  ai: "AI",
};

const CATEGORY_ACCENTS: Record<MarketResearchCategory, string> = {
  wireless_plans: "from-sky-500 to-indigo-600",
  devices: "from-fuchsia-500 to-purple-600",
  accessories: "from-amber-500 to-orange-600",
  terrestrial: "from-emerald-500 to-teal-600",
  satellite: "from-violet-500 to-blue-600",
  telecom_overview: "from-rose-500 to-pink-600",
  ai: "from-cyan-500 to-blue-600",
};

const formSchema = insertMarketResearchArticleSchema.extend({
  tagsCsv: z.string().optional(),
}).omit({ tags: true });

type FormValues = z.infer<typeof formSchema>;

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80);
}

function RelevanceBar({ label, value }: { label: string; value: number }) {
  const pct = (value / 5) * 100;
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="font-medium w-7 text-muted-foreground">{label}</span>
      <div className="flex-1 h-1.5 bg-muted rounded-full overflow-hidden">
        <div
          className="h-full bg-gradient-to-r from-blue-500 to-emerald-500"
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="font-mono w-4 text-right">{value}</span>
    </div>
  );
}

function ArticleCard({
  article,
  onOpen,
  large = false,
}: {
  article: MarketResearchArticle;
  onOpen: (a: MarketResearchArticle) => void;
  large?: boolean;
}) {
  const cat = article.category as MarketResearchCategory;
  const accent = CATEGORY_ACCENTS[cat] ?? "from-slate-500 to-slate-700";
  return (
    <Card
      className="cursor-pointer overflow-hidden hover:shadow-lg transition group"
      onClick={() => onOpen(article)}
      data-testid={`card-article-${article.id}`}
    >
      <div
        className={`relative ${large ? "h-64 md:h-80" : "h-40"} bg-gradient-to-br ${accent} overflow-hidden`}
      >
        {article.coverImageUrl ? (
          <img
            src={article.coverImageUrl}
            alt={article.title}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-white/80">
            <Newspaper className={large ? "h-16 w-16" : "h-10 w-10"} />
          </div>
        )}
        <div className="absolute top-3 left-3 flex gap-2">
          <Badge className="bg-white/95 text-slate-900 hover:bg-white">
            {CATEGORY_LABELS[cat] ?? cat}
          </Badge>
          {article.status === "draft" && (
            <Badge variant="secondary" className="bg-amber-500/95 text-white">
              Draft
            </Badge>
          )}
          {article.generatedByAi && (
            <Badge className="bg-purple-600/95 text-white hover:bg-purple-700">
              <Sparkles className="h-3 w-3 mr-1" />
              AI
            </Badge>
          )}
        </div>
      </div>
      <CardContent className="p-4 space-y-3">
        <h3
          className={`font-semibold leading-tight ${large ? "text-2xl" : "text-base"} line-clamp-3`}
        >
          {article.title}
        </h3>
        <p className={`text-muted-foreground ${large ? "text-base" : "text-sm"} line-clamp-3`}>
          {article.snippet}
        </p>
        <div className="space-y-1">
          <RelevanceBar label="US" value={article.usRelevance} />
          <RelevanceBar label="MX" value={article.mxRelevance} />
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground pt-1">
          <span>{article.sourceName || "Internal Research"}</span>
          {article.publishedAt && (
            <span className="flex items-center gap-1">
              <CalendarClock className="h-3 w-3" />
              {new Date(article.publishedAt).toLocaleDateString()}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function ShareRow({ article }: { article: MarketResearchArticle }) {
  const { toast } = useToast();
  const url = typeof window !== "undefined"
    ? `${window.location.origin}/admin/market-research?article=${article.slug}`
    : article.slug;
  const text = `${article.title} — ${article.snippet}`;
  const enc = encodeURIComponent;

  const links = [
    {
      label: "X",
      icon: SiX,
      href: `https://twitter.com/intent/tweet?text=${enc(text)}&url=${enc(url)}`,
    },
    {
      label: "LinkedIn",
      icon: SiLinkedin,
      href: `https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}`,
    },
    {
      label: "Facebook",
      icon: SiFacebook,
      href: `https://www.facebook.com/sharer/sharer.php?u=${enc(url)}`,
    },
    {
      label: "WhatsApp",
      icon: SiWhatsapp,
      href: `https://wa.me/?text=${enc(`${text} ${url}`)}`,
    },
    {
      label: "Email",
      icon: Mail,
      href: `mailto:?subject=${enc(article.title)}&body=${enc(`${text}\n\n${url}`)}`,
    },
  ];

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-xs text-muted-foreground flex items-center gap-1">
        <Share2 className="h-3.5 w-3.5" /> Share:
      </span>
      {links.map(({ label, icon: Icon, href }) => (
        <a
          key={label}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="h-8 w-8 inline-flex items-center justify-center rounded-full border hover:bg-muted transition"
          title={label}
          data-testid={`share-${label.toLowerCase()}`}
        >
          <Icon className="h-4 w-4" />
        </a>
      ))}
      <Button
        size="sm"
        variant="outline"
        className="h-8"
        onClick={() => {
          navigator.clipboard.writeText(url);
          toast({ title: "Link copied", description: "Article URL copied to clipboard." });
        }}
        data-testid="share-copy"
      >
        <Link2 className="h-3.5 w-3.5 mr-1" />
        Copy
      </Button>
    </div>
  );
}

export default function AdminMarketResearch() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [activeCategory, setActiveCategory] = useState<"all" | MarketResearchCategory>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "draft" | "published">("all");
  const [marketFilter, setMarketFilter] = useState<"all" | "us" | "mx" | "both">("all");
  const [search, setSearch] = useState("");
  const [openArticle, setOpenArticle] = useState<MarketResearchArticle | null>(null);
  const [authorOpen, setAuthorOpen] = useState(false);

  const params = new URLSearchParams();
  if (activeCategory !== "all") params.set("category", activeCategory);
  if (statusFilter !== "all") params.set("status", statusFilter);
  if (marketFilter !== "all") params.set("market", marketFilter);
  if (search) params.set("search", search);

  const queryKey = [
    "/api/admin/market-research",
    { category: activeCategory, status: statusFilter, market: marketFilter, search },
  ] as const;

  const { data: articles = [], isLoading } = useQuery<MarketResearchArticle[]>({
    queryKey,
    queryFn: async () => {
      const res = await fetch(
        `/api/admin/market-research${params.toString() ? `?${params}` : ""}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Failed to load");
      return res.json();
    },
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["/api/admin/market-research"] });

  const publishMutation = useMutation({
    mutationFn: async ({ id, publish }: { id: string; publish: boolean }) => {
      await apiRequest("POST", `/api/admin/market-research/${id}/${publish ? "publish" : "unpublish"}`);
    },
    onSuccess: () => {
      invalidate();
      toast({ title: "Updated", description: "Article status updated." });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/admin/market-research/${id}`);
    },
    onSuccess: () => {
      invalidate();
      setOpenArticle(null);
      toast({ title: "Deleted", description: "Article removed." });
    },
  });

  const curateMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/market-research/curate-today");
      return res.json();
    },
    onSuccess: (data: any) => {
      invalidate();
      toast({
        title: "Curation complete",
        description: `${data.created} drafts created${data.errors ? `, ${data.errors} errors` : ""}.`,
      });
    },
    onError: (err: any) =>
      toast({
        title: "Curation failed",
        description: err?.message || "Could not run AI curation.",
        variant: "destructive",
      }),
  });

  const heroArticle = useMemo(
    () => articles.find((a) => a.status === "published") || articles[0],
    [articles],
  );
  const restArticles = useMemo(
    () => (heroArticle ? articles.filter((a) => a.id !== heroArticle.id) : articles),
    [articles, heroArticle],
  );

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b sticky top-0 z-30 bg-background/80 backdrop-blur">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link href="/admin">
              <Button variant="ghost" size="sm" data-testid="button-back">
                <ArrowLeft className="h-4 w-4 mr-1" /> Admin
              </Button>
            </Link>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
                <Newspaper className="h-6 w-6 text-sky-600" /> Market Research
              </h1>
              <p className="text-xs text-muted-foreground hidden sm:block">
                Curated telecom news with US & Mexico market relevance
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => curateMutation.mutate()}
              disabled={curateMutation.isPending}
              data-testid="button-curate"
            >
              {curateMutation.isPending ? (
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4 mr-1" />
              )}
              Auto-curate
            </Button>
            <Dialog open={authorOpen} onOpenChange={setAuthorOpen}>
              <DialogTrigger asChild>
                <Button size="sm" data-testid="button-new-article">
                  <Plus className="h-4 w-4 mr-1" /> New Research
                </Button>
              </DialogTrigger>
              <AuthorDialog
                onClose={() => setAuthorOpen(false)}
                onSaved={() => {
                  invalidate();
                  setAuthorOpen(false);
                }}
              />
            </Dialog>
          </div>
        </div>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 pb-4 space-y-3">
          <Tabs
            value={activeCategory}
            onValueChange={(v) => setActiveCategory(v as any)}
          >
            <TabsList className="overflow-x-auto flex-nowrap w-full justify-start">
              <TabsTrigger value="all" data-testid="tab-all">All</TabsTrigger>
              {MARKET_RESEARCH_CATEGORIES.map((c) => (
                <TabsTrigger key={c} value={c} data-testid={`tab-${c}`}>
                  {CATEGORY_LABELS[c]}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search articles…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
                data-testid="input-search"
              />
            </div>
            <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
              <SelectTrigger className="w-[140px]" data-testid="select-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All status</SelectItem>
                <SelectItem value="published">Published</SelectItem>
                <SelectItem value="draft">Drafts</SelectItem>
              </SelectContent>
            </Select>
            <Select value={marketFilter} onValueChange={(v) => setMarketFilter(v as any)}>
              <SelectTrigger className="w-[160px]" data-testid="select-market">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All markets</SelectItem>
                <SelectItem value="us">US relevant</SelectItem>
                <SelectItem value="mx">MX relevant</SelectItem>
                <SelectItem value="both">US + MX relevant</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-8">
        {isLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[...Array(6)].map((_, i) => (
              <Skeleton key={i} className="h-72" />
            ))}
          </div>
        ) : articles.length === 0 ? (
          <Card>
            <CardContent className="p-12 text-center space-y-4">
              <Newspaper className="h-12 w-12 mx-auto text-muted-foreground" />
              <div>
                <h3 className="text-lg font-semibold">No research yet</h3>
                <p className="text-sm text-muted-foreground">
                  Create one manually or run auto-curation to draft from across the industry.
                </p>
              </div>
              <div className="flex justify-center gap-2">
                <Button onClick={() => setAuthorOpen(true)} data-testid="button-empty-new">
                  <Plus className="h-4 w-4 mr-1" /> New Research
                </Button>
                <Button
                  variant="outline"
                  onClick={() => curateMutation.mutate()}
                  disabled={curateMutation.isPending}
                  data-testid="button-empty-curate"
                >
                  <Sparkles className="h-4 w-4 mr-1" /> Auto-curate
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <>
            {heroArticle && (
              <section>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                  Top Story
                </h2>
                <ArticleCard
                  article={heroArticle}
                  onOpen={setOpenArticle}
                  large
                />
              </section>
            )}
            {restArticles.length > 0 && (
              <section>
                <h2 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground mb-3">
                  Latest
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                  {restArticles.map((a) => (
                    <ArticleCard key={a.id} article={a} onOpen={setOpenArticle} />
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </main>

      <Dialog open={!!openArticle} onOpenChange={(o) => !o && setOpenArticle(null)}>
        {openArticle && (
          <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <Badge>
                  {CATEGORY_LABELS[openArticle.category as MarketResearchCategory] ?? openArticle.category}
                </Badge>
                <Badge variant={openArticle.status === "published" ? "default" : "secondary"}>
                  {openArticle.status}
                </Badge>
                {openArticle.generatedByAi && (
                  <Badge className="bg-purple-600 text-white hover:bg-purple-700">
                    <Sparkles className="h-3 w-3 mr-1" /> AI Drafted
                  </Badge>
                )}
                {openArticle.tags?.map((t) => (
                  <Badge key={t} variant="outline">
                    {t}
                  </Badge>
                ))}
              </div>
              <DialogTitle className="text-2xl">{openArticle.title}</DialogTitle>
              <DialogDescription>{openArticle.snippet}</DialogDescription>
            </DialogHeader>
            {openArticle.coverImageUrl && (
              <img
                src={openArticle.coverImageUrl}
                alt={openArticle.title}
                className="w-full max-h-72 object-cover rounded-md"
              />
            )}
            <div className="grid grid-cols-2 gap-4 py-2">
              <div>
                <Label className="text-xs">US Relevance</Label>
                <RelevanceBar label="US" value={openArticle.usRelevance} />
              </div>
              <div>
                <Label className="text-xs">MX Relevance</Label>
                <RelevanceBar label="MX" value={openArticle.mxRelevance} />
              </div>
            </div>
            <article className="prose prose-sm dark:prose-invert max-w-none whitespace-pre-wrap">
              {openArticle.body}
            </article>
            {openArticle.sourceUrl && (
              <a
                href={openArticle.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm text-blue-600 hover:underline inline-flex items-center gap-1"
                data-testid="link-source"
              >
                <ExternalLink className="h-3 w-3" />
                {openArticle.sourceName || openArticle.sourceUrl}
              </a>
            )}
            <div className="border-t pt-3">
              <ShareRow article={openArticle} />
            </div>
            <DialogFooter className="gap-2 flex-wrap sm:justify-between">
              <Button
                variant="destructive"
                size="sm"
                onClick={() => {
                  if (confirm("Delete this article?")) deleteMutation.mutate(openArticle.id);
                }}
                disabled={deleteMutation.isPending}
                data-testid="button-delete"
              >
                <Trash2 className="h-4 w-4 mr-1" /> Delete
              </Button>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    publishMutation.mutate({
                      id: openArticle.id,
                      publish: openArticle.status !== "published",
                    })
                  }
                  disabled={publishMutation.isPending}
                  data-testid="button-toggle-publish"
                >
                  {openArticle.status === "published" ? (
                    <><EyeOff className="h-4 w-4 mr-1" /> Unpublish</>
                  ) : (
                    <><Eye className="h-4 w-4 mr-1" /> Publish</>
                  )}
                </Button>
                <Button size="sm" onClick={() => setOpenArticle(null)} data-testid="button-close">
                  Close
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function AuthorDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiUrl, setAiUrl] = useState("");
  const [aiBusy, setAiBusy] = useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      title: "",
      slug: "",
      snippet: "",
      body: "",
      category: "telecom_overview",
      status: "draft",
      usRelevance: 3,
      mxRelevance: 3,
      coverImageUrl: "",
      sourceUrl: "",
      sourceName: "",
      tagsCsv: "",
    },
  });

  const submit = useMutation({
    mutationFn: async (values: FormValues) => {
      const { tagsCsv, ...rest } = values;
      const tags = (tagsCsv || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const payload: any = { ...rest, tags };
      if (!payload.slug) payload.slug = slugify(payload.title);
      // Strip empty optional URL fields so zod's url() doesn't complain
      if (!payload.coverImageUrl) delete payload.coverImageUrl;
      if (!payload.sourceUrl) delete payload.sourceUrl;
      if (!payload.sourceName) delete payload.sourceName;
      const res = await apiRequest("POST", "/api/admin/market-research", payload);
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Created", description: "Research article saved." });
      onSaved();
    },
    onError: (err: any) =>
      toast({
        title: "Save failed",
        description: err?.message || "Could not save article.",
        variant: "destructive",
      }),
  });

  async function runAiAssist() {
    if (!aiPrompt && !aiUrl) {
      toast({
        title: "Need a prompt",
        description: "Add a topic or URL first.",
        variant: "destructive",
      });
      return;
    }
    setAiBusy(true);
    try {
      const res = await apiRequest("POST", "/api/admin/market-research/ai-draft", {
        topic: aiPrompt || undefined,
        url: aiUrl || undefined,
      });
      const draft = await res.json();
      form.reset({
        title: draft.title || "",
        slug: draft.slug || slugify(draft.title || ""),
        snippet: draft.snippet || "",
        body: draft.body || "",
        category: draft.category || "telecom_overview",
        status: "draft",
        usRelevance: draft.usRelevance ?? 3,
        mxRelevance: draft.mxRelevance ?? 3,
        coverImageUrl: "",
        sourceUrl: draft.sourceUrl || aiUrl || "",
        sourceName: draft.sourceName || "",
        tagsCsv: (draft.tags || []).join(", "),
      });
      toast({ title: "Draft ready", description: "AI populated the form. Review and save." });
    } catch (err: any) {
      toast({
        title: "AI assist failed",
        description: err?.message || "Could not generate draft.",
        variant: "destructive",
      });
    } finally {
      setAiBusy(false);
    }
  }

  return (
    <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>New Market Research Article</DialogTitle>
        <DialogDescription>
          Author manually or use AI to draft from a URL or topic.
        </DialogDescription>
      </DialogHeader>

      <Card className="border-dashed border-purple-300 dark:border-purple-700">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-purple-600" /> AI Assist
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Input
            placeholder="Source URL (optional)"
            value={aiUrl}
            onChange={(e) => setAiUrl(e.target.value)}
            data-testid="input-ai-url"
          />
          <Textarea
            placeholder="Or describe the topic — e.g. 'T-Mobile's new 5G home internet plan'"
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            rows={2}
            data-testid="input-ai-prompt"
          />
          <Button
            type="button"
            size="sm"
            onClick={runAiAssist}
            disabled={aiBusy}
            data-testid="button-ai-draft"
          >
            {aiBusy ? (
              <Loader2 className="h-4 w-4 mr-1 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4 mr-1" />
            )}
            Draft with AI
          </Button>
        </CardContent>
      </Card>

      <Form {...form}>
        <form
          onSubmit={form.handleSubmit((v) => submit.mutate(v))}
          className="space-y-4"
        >
          <FormField
            control={form.control}
            name="title"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Title</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    onChange={(e) => {
                      field.onChange(e);
                      if (!form.getValues("slug")) {
                        form.setValue("slug", slugify(e.target.value));
                      }
                    }}
                    data-testid="input-title"
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField
              control={form.control}
              name="slug"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Slug</FormLabel>
                  <FormControl>
                    <Input {...field} data-testid="input-slug" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="category"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Category</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger data-testid="select-category">
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {MARKET_RESEARCH_CATEGORIES.map((c) => (
                        <SelectItem key={c} value={c}>
                          {CATEGORY_LABELS[c]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <FormField
            control={form.control}
            name="snippet"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Snippet</FormLabel>
                <FormControl>
                  <Textarea {...field} rows={2} data-testid="input-snippet" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="body"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Body</FormLabel>
                <FormControl>
                  <Textarea {...field} rows={8} data-testid="input-body" />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <FormField
              control={form.control}
              name="usRelevance"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>US Relevance (0-5)</FormLabel>
                  <FormControl>
                    <Input
                      type="number"
                      min={0}
                      max={5}
                      {...field}
                      value={field.value ?? 0}
                      onChange={(e) => field.onChange(Number(e.target.value))}
                      data-testid="input-us-relevance"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="mxRelevance"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>MX Relevance (0-5)</FormLabel>
                  <FormControl>
                    <Input
                      type="number"
                      min={0}
                      max={5}
                      {...field}
                      value={field.value ?? 0}
                      onChange={(e) => field.onChange(Number(e.target.value))}
                      data-testid="input-mx-relevance"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <FormField
            control={form.control}
            name="tagsCsv"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Tags (comma separated)</FormLabel>
                <FormControl>
                  <Input
                    {...field}
                    value={field.value ?? ""}
                    placeholder="5g, t-mobile, unlimited"
                    data-testid="input-tags"
                  />
                </FormControl>
              </FormItem>
            )}
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <FormField
              control={form.control}
              name="coverImageUrl"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Cover Image URL</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      value={field.value ?? ""}
                      placeholder="https://…"
                      data-testid="input-cover-url"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="sourceUrl"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Source URL</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      value={field.value ?? ""}
                      placeholder="https://…"
                      data-testid="input-source-url"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="sourceName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Source Name</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      value={field.value ?? ""}
                      placeholder="Reuters"
                      data-testid="input-source-name"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
          <FormField
            control={form.control}
            name="status"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Status</FormLabel>
                <Select onValueChange={field.onChange} value={field.value ?? "draft"}>
                  <FormControl>
                    <SelectTrigger data-testid="select-form-status">
                      <SelectValue />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    <SelectItem value="draft">Draft</SelectItem>
                    <SelectItem value="published">Published</SelectItem>
                  </SelectContent>
                </Select>
              </FormItem>
            )}
          />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} data-testid="button-cancel">
              Cancel
            </Button>
            <Button type="submit" disabled={submit.isPending} data-testid="button-save">
              {submit.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Save Article
            </Button>
          </DialogFooter>
        </form>
      </Form>
    </DialogContent>
  );
}
