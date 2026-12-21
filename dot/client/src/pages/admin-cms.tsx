import { useLanguage } from "@/components/LanguageProvider";
import { LanguageSelector } from "@/components/LanguageSelector";
import { ThemeToggle } from "@/components/ThemeToggle";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useState, useEffect, useRef } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Checkbox } from "@/components/ui/checkbox";
import { BookOpen, Plus, Edit, Trash2, FileText, Search, Filter, ArrowLeft, CheckCircle, Clock, Globe, HelpCircle, ExternalLink, Eye, Languages, Smartphone, Users, TrendingUp, Send, Download, Upload, Image, Video, AlertTriangle, XCircle, Save, Sparkles, Wand2, RotateCcw, Lightbulb, Zap, BookMarked, RefreshCw, ChevronDown, ChevronUp, Loader2, MessageSquare, List, Type, Hash, Database, BarChart2, Bot, SearchX } from "lucide-react";
import { BarChart, Bar, XAxis, YAxis, Tooltip as ReTooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { Link, useParams } from "wouter";
import { queryClient, apiRequest } from "@/lib/queryClient";
import CmsAiAssistant from "@/components/cms-ai-assistant";
import { WebsiteImportButton } from "@/components/website-editor";
import { useWebsiteCapabilities } from "@/hooks/use-website";

interface CmsArticle {
  id: string;
  title: string;
  slug: string;
  summary?: string;
  content: string;
  status: "draft" | "in_review" | "approved" | "published" | "archived";
  audienceRole: "engineer" | "retail" | "support" | "all";
  category: string;
  market: "USA" | "MEX" | "all";
  tags: string[];
  createdBy: string;
  publishedBy?: string;
  publishedAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface HelpArticle {
  id: string;
  slug: string;
  category: string;
  categorySlug: string;
  categoryIcon: string;
  title: { en: string; es: string; fr: string };
  summary: { en: string; es: string; fr: string };
  content: { en: string; es: string; fr: string };
  status: "published" | "draft" | "archived";
  order: number;
  channel: "help_center" | "support_page" | "both";
  market?: string;
  sourceUrl: { en: string; es: string; fr: string };
  updatedAt: string;
  createdAt: string;
}

interface HelpCategory {
  id: string;
  slug: string;
  name: { en: string; es: string; [key: string]: string };
  icon: string;
  articleCount: number;
  order: number;
}

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-muted text-foreground",
  in_review: "bg-blue-100 text-blue-800",
  approved: "bg-green-100 text-green-800",
  published: "bg-purple-100 text-purple-800",
  archived: "bg-orange-100 text-orange-800",
  rejected: "bg-red-100 text-red-800"
};

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  in_review: "In Review",
  approved: "Approved",
  published: "Published",
  archived: "Archived",
  rejected: "Rejected"
};

const STATUS_DESCRIPTIONS: Record<string, string> = {
  draft: "Not yet submitted",
  in_review: "Awaiting admin approval",
  approved: "Ready to publish",
  published: "Live and visible to users",
  archived: "No longer visible",
  rejected: "Returned with feedback"
};

const STATUS_ICONS: Record<string, typeof FileText> = {
  draft: FileText,
  in_review: Clock,
  approved: CheckCircle,
  published: Globe,
  archived: FileText,
  rejected: XCircle
};

const ROLE_COLORS: Record<string, string> = {
  engineer: "bg-indigo-100 text-indigo-800",
  retail: "bg-pink-100 text-pink-800",
  support: "bg-cyan-100 text-cyan-800",
  all: "bg-emerald-100 text-emerald-800"
};

const CATEGORY_ICONS: Record<string, typeof Smartphone> = {
  "sim-card": Smartphone,
  "users": Users,
  "trending-up": TrendingUp,
  "send": Send,
};

function HelpArticlesManagement() {
  const { toast } = useToast();
  const [helpLang, setHelpLang] = useState<"en" | "es" | "fr">("en");
  const [helpSearch, setHelpSearch] = useState("");
  const [helpCategoryFilter, setHelpCategoryFilter] = useState("all");
  const [helpStatusFilter, setHelpStatusFilter] = useState("all");
  const [editingArticle, setEditingArticle] = useState<HelpArticle | null>(null);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showPreviewDialog, setShowPreviewDialog] = useState(false);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [previewArticle, setPreviewArticle] = useState<HelpArticle | null>(null);

  const { data: helpCategories = [] } = useQuery<HelpCategory[]>({
    queryKey: ["/api/help/categories"],
  });

  const { data: kbArticlesResponse } = useQuery<{ data: CmsArticle[] }>({
    queryKey: ["/api/cms/articles"],
  });
  const kbArticlesList = kbArticlesResponse?.data || [];

  const createMutation = useMutation({
    mutationFn: async (data: Partial<HelpArticle>) => {
      return apiRequest("POST", "/api/help/articles", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/help/articles"] });
      setShowCreateDialog(false);
      toast({ title: "Article added to Help Center" });
    }
  });

  const { data: helpArticles = [], isLoading: helpLoading } = useQuery<HelpArticle[]>({
    queryKey: ["/api/help/articles", helpCategoryFilter, helpStatusFilter],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (helpCategoryFilter !== "all") params.set("category", helpCategoryFilter);
      if (helpStatusFilter !== "all") params.set("status", helpStatusFilter);
      const res = await fetch(`/api/help/articles?${params}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    }
  });

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }: { id: string; data: Partial<HelpArticle> }) => {
      return apiRequest("PATCH", `/api/help/articles/${id}`, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/help/articles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/help/categories"] });
      setShowEditDialog(false);
      setEditingArticle(null);
      toast({ title: "Article updated", description: "Help article has been updated successfully." });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update help article.", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      return apiRequest("DELETE", `/api/help/articles/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/help/articles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/help/categories"] });
      toast({ title: "Article deleted", description: "Help article has been removed." });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to delete help article.", variant: "destructive" });
    },
  });

  const filteredHelpArticles = helpArticles.filter(a => {
    if (!helpSearch.trim()) return true;
    const q = helpSearch.toLowerCase();
    return (
      a.title[helpLang]?.toLowerCase().includes(q) ||
      a.summary[helpLang]?.toLowerCase().includes(q) ||
      a.slug.toLowerCase().includes(q)
    );
  });

  const handleEditSave = () => {
    if (!editingArticle) return;
    updateMutation.mutate({
      id: editingArticle.id,
      data: {
        title: { en: editingArticle.title.en, es: editingArticle.title.es, fr: (editingArticle.title as any).fr || "" },
        summary: { en: editingArticle.summary.en, es: editingArticle.summary.es, fr: (editingArticle.summary as any).fr || "" },
        content: { en: editingArticle.content.en, es: editingArticle.content.es, fr: (editingArticle.content as any).fr || "" },
        status: editingArticle.status,
        category: editingArticle.categorySlug,
        channel: (editingArticle as any).channel || "help_center",
        market: (editingArticle as any).market || "all",
      }
    });
  };

  const handleExportKnowledgeBase = async () => {
    try {
      window.location.href = "/api/help/export";
      toast({ title: "Export Started", description: "Your knowledge base file is being prepared." });
    } catch (error) {
      toast({ title: "Export Failed", description: "Failed to export knowledge base.", variant: "destructive" });
    }
  };

  return (
    <>
      <div className="flex flex-col flex-wrap gap-3 mb-4 px-1">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2 rounded-lg border p-1 bg-muted/50">
            <Button
              variant={helpLang === "en" ? "default" : "ghost"}
              size="sm"
              onClick={() => setHelpLang("en")}
              className="gap-1.5"
            >
                              <span className="text-xs">EN</span>
            </Button>
            <Button
              variant={helpLang === "es" ? "default" : "ghost"}
              size="sm"
              onClick={() => setHelpLang("es")}
              className="gap-1.5"
            >
                              <span className="text-xs">ES</span>
            </Button>
            <Button
              variant={helpLang === "fr" ? "default" : "ghost"}
              size="sm"
              onClick={() => setHelpLang("fr")}
              className="gap-1.5"
            >
                              <span className="text-xs">FR</span>
            </Button>
          </div>
          <Badge variant="outline" className="gap-1">
            <Globe className="h-3 w-3" />
            {helpArticles.length} articles
          </Badge>
          <Badge variant="outline" className="gap-1">
            <Languages className="h-3 w-3" />
            3 langues
          </Badge>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Link href="/admin/cms/new">
            <Button variant="default" size="sm" className="gap-1.5 bg-purple-600 hover:bg-purple-700">
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">New Article</span>
              <span className="sm:hidden">New</span>
            </Button>
          </Link>
          <Link href="/admin/walkthroughs">
            <Button variant="outline" size="sm" className="gap-1.5" data-testid="button-generate-from-walkthrough">
              <Video className="h-4 w-4" />
              <span className="hidden sm:inline text-xs">Generate from Walkthrough</span>
              <span className="sm:hidden text-xs">Walkthrough</span>
            </Button>
          </Link>
          <Link href="/help-center">
            <Button variant="outline" size="sm" className="gap-1.5">
              <BookOpen className="h-4 w-4" />
              <span className="hidden sm:inline text-xs">Help Center</span>
              <span className="sm:hidden text-xs">Help</span>
            </Button>
          </Link>
          <Link href="/support">
            <Button variant="outline" size="sm" className="gap-1.5">
              <Globe className="h-4 w-4" />
              <span className="hidden sm:inline text-xs">Support Page</span>
              <span className="sm:hidden text-xs">Support</span>
            </Button>
          </Link>
        </div>
      </div>

      <Card className="mb-4">
        <CardContent className="pt-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={helpLang === "en" ? "Search help articles..." : "Buscar artículos..."}
                value={helpSearch}
                onChange={(e) => setHelpSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <Select value={helpCategoryFilter} onValueChange={setHelpCategoryFilter}>
              <SelectTrigger>
                <SelectValue placeholder="Category" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {helpCategories.map(c => (
                  <SelectItem key={c.slug} value={c.slug}>{c.name[helpLang]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={helpStatusFilter} onValueChange={setHelpStatusFilter}>
              <SelectTrigger>
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="published">Published</SelectItem>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="archived">Archived</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        {helpCategories.map(cat => {
          const IconComp = CATEGORY_ICONS[cat.icon] || HelpCircle;
          return (
            <Card key={cat.id} className={`cursor-pointer transition-all hover:shadow-md ${helpCategoryFilter === cat.slug ? 'ring-2 ring-primary' : ''}`}
              onClick={() => setHelpCategoryFilter(helpCategoryFilter === cat.slug ? "all" : cat.slug)}>
              <CardContent className="pt-4 pb-3 px-4">
                <div className="flex items-center gap-2 mb-1">
                  <IconComp className="h-4 w-4 text-blue-600" />
                  <span className="text-sm font-medium">{cat.name[helpLang]}</span>
                </div>
                <p className="text-xs text-muted-foreground">{cat.articleCount} {helpLang === "en" ? "articles" : "artículos"}</p>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">
            {helpLang === "en" ? "Help Articles" : "Artículos de Ayuda"} ({filteredHelpArticles.length})
          </CardTitle>
          <CardDescription>
            Source: carrier documentation &middot; {helpLang === "en" ? "English" : "Español"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {helpLoading ? (
            <div className="text-center py-8 text-muted-foreground">Loading help articles...</div>
          ) : filteredHelpArticles.length === 0 ? (
            <div className="text-center py-8">
              <HelpCircle className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
              <p className="text-muted-foreground">No help articles found</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Title</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Publish To</TableHead>
                  <TableHead>Updated</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredHelpArticles.map((article) => {
                  const IconComp = CATEGORY_ICONS[article.categoryIcon] || HelpCircle;
                  return (
                    <TableRow key={article.id}>
                      <TableCell>
                        <div>
                          <div className="font-medium">{article.title[helpLang]}</div>
                          <div className="text-xs text-muted-foreground mt-0.5 line-clamp-1">{article.summary[helpLang]}</div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="gap-1 text-xs">
                          <IconComp className="h-3 w-3" />
                          {helpCategories.find(c => c.slug === article.categorySlug)?.name[helpLang] || article.category}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge className={STATUS_COLORS[article.status]} variant="secondary">
                          {article.status === "published" && <CheckCircle className="h-3 w-3 mr-1" />}
                          {article.status === "draft" && <Clock className="h-3 w-3 mr-1" />}
                          {article.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className={`text-xs ${
                          (article as any).channel === "both" ? "bg-purple-50 text-purple-700 border-purple-200" :
                          (article as any).channel === "support_page" ? "bg-orange-50 text-orange-700 border-orange-200" :
                          "bg-blue-50 text-blue-700 border-blue-200"
                        }`}>
                          {(article as any).channel === "both" ? "Both" :
                           (article as any).channel === "support_page" ? "Support Page" : "Help Center"}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {new Date(article.updatedAt).toLocaleDateString()}
                      </TableCell>
                      <TableCell>
                        {article.sourceUrl[helpLang] && (
                          <a href={article.sourceUrl[helpLang]} target="_blank" rel="noopener noreferrer"
                            className="text-blue-600 hover:text-blue-800">
                            <ExternalLink className="h-4 w-4" />
                          </a>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                           <WebsiteImportButton sourceKind="help" sourceId={article.id} />
                          <Button variant="ghost" size="sm" onClick={() => { setPreviewArticle(article); setShowPreviewDialog(true); }}>
                            <Eye className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => { setEditingArticle({ ...article }); setShowEditDialog(true); }}>
                            <Edit className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="sm"
                            onClick={() => {
                              if (confirm(`Delete "${article.title[helpLang]}"?`)) {
                                deleteMutation.mutate(article.id);
                              }
                            }}>
                            <Trash2 className="h-4 w-4 text-red-500" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Article to Help Center</DialogTitle>
            <DialogDescription>Select an article from the Knowledge Base to add.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <Select onValueChange={(val) => {
              const art = kbArticlesList.find(a => a.id === val);
              if (art) {
                createMutation.mutate({
                  title: { en: art.title, es: art.title, fr: art.title },
                  summary: { en: "", es: "", fr: "" },
                  content: { en: art.content, es: art.content, fr: art.content },
                  categorySlug: art.category.toLowerCase().replace(/\s+/g, "-"),
                  status: "published",
                  slug: art.slug
                });
              }
            }}>
              <SelectTrigger>
                <SelectValue placeholder="Select Article" />
              </SelectTrigger>
              <SelectContent>
                {kbArticlesList.map(art => (
                  <SelectItem key={art.id} value={art.id}>{art.title}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showEditDialog} onOpenChange={setShowEditDialog}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Edit className="h-5 w-5" />
              Edit Help Article
            </DialogTitle>
            <DialogDescription>
              Editing in {helpLang === "en" ? "English" : "Español"}
            </DialogDescription>
          </DialogHeader>
          {editingArticle && (
            <div className="space-y-4">
              <div className="flex items-center gap-2 mb-2">
                <Button variant={helpLang === "en" ? "default" : "outline"} size="sm" onClick={() => setHelpLang("en")}>
                  English
                </Button>
                <Button variant={helpLang === "es" ? "default" : "outline"} size="sm" onClick={() => setHelpLang("es")}>
                  Español
                </Button>
                <Button variant={helpLang === "fr" ? "default" : "outline"} size="sm" onClick={() => setHelpLang("fr")}>
                  Français
                </Button>
              </div>
              <div>
                <label className="text-sm font-medium block mb-1">Title ({helpLang.toUpperCase()})</label>
                <Input value={editingArticle.title[helpLang] || ""}
                  onChange={(e) => setEditingArticle({
                    ...editingArticle,
                    title: { ...editingArticle.title, [helpLang]: e.target.value }
                  })} />
              </div>
              <div>
                <label className="text-sm font-medium block mb-1">Summary ({helpLang.toUpperCase()})</label>
                <Textarea value={editingArticle.summary[helpLang] || ""} rows={2}
                  onChange={(e) => setEditingArticle({
                    ...editingArticle,
                    summary: { ...editingArticle.summary, [helpLang]: e.target.value }
                  })} />
              </div>
              <div>
                <label className="text-sm font-medium block mb-1">Content ({helpLang.toUpperCase()}) - Markdown</label>
                <Textarea value={editingArticle.content[helpLang] || ""} rows={12} className="font-mono text-sm"
                  onChange={(e) => setEditingArticle({
                    ...editingArticle,
                    content: { ...editingArticle.content, [helpLang]: e.target.value }
                  })} />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-sm font-medium block mb-1">Market</label>
                  <Select value={editingArticle.market || "all"}
                    onValueChange={(v) => setEditingArticle({ ...editingArticle, market: v as any })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All Markets</SelectItem>
                      <SelectItem value="USA">USA</SelectItem>
                      <SelectItem value="MEX">MEX</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="text-sm font-medium block mb-1">Status</label>
                  <Select value={editingArticle.status}
                    onValueChange={(v) => setEditingArticle({ ...editingArticle, status: v as HelpArticle["status"] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="published">Published</SelectItem>
                      <SelectItem value="draft">Draft</SelectItem>
                      <SelectItem value="archived">Archived</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="text-sm font-medium block mb-1">Category</label>
                  <Select value={editingArticle.categorySlug}
                    onValueChange={(v) => setEditingArticle({ ...editingArticle, categorySlug: v, category: v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {helpCategories.map(c => (
                        <SelectItem key={c.slug} value={c.slug}>{c.name[helpLang]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <label className="text-sm font-medium block mb-1">Publish To</label>
                  <Select value={(editingArticle as any).channel || "help_center"}
                    onValueChange={(v) => setEditingArticle({ ...editingArticle, channel: v as any })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="help_center">Help Center Only</SelectItem>
                      <SelectItem value="support_page">Support Page Only</SelectItem>
                      <SelectItem value="both">Both</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowEditDialog(false)}>Cancel</Button>
            <Button onClick={handleEditSave} disabled={updateMutation.isPending}>
              {updateMutation.isPending ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showPreviewDialog} onOpenChange={setShowPreviewDialog}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{previewArticle?.title[helpLang]}</DialogTitle>
            <DialogDescription>{previewArticle?.summary[helpLang]}</DialogDescription>
          </DialogHeader>
          {previewArticle && (
            <div className="prose prose-sm dark:prose-invert max-w-none">
              {previewArticle.content[helpLang].split('\n').map((line, i) => {
                if (line.startsWith('## ')) return <h2 key={i} className="text-lg font-semibold mt-4 mb-2">{line.replace('## ', '')}</h2>;
                if (line.startsWith('### ')) return <h3 key={i} className="text-base font-semibold mt-3 mb-1">{line.replace('### ', '')}</h3>;
                if (line.startsWith('- ')) return <li key={i} className="ml-4 text-sm">{line.replace('- ', '')}</li>;
                if (line.startsWith('> ')) return <blockquote key={i} className="border-l-4 border-blue-300 pl-3 py-1 my-2 text-sm text-muted-foreground bg-blue-50 dark:bg-blue-950/30 rounded-r">{line.replace('> ', '')}</blockquote>;
                if (line.startsWith('---')) return <hr key={i} className="my-4" />;
                if (line.startsWith('|')) return null;
                if (line.trim() === '') return <br key={i} />;
                return <p key={i} className="text-sm mb-2">{line}</p>;
              })}
              {previewArticle.sourceUrl[helpLang] && (
                <div className="mt-6 pt-4 border-t">
                  <a href={previewArticle.sourceUrl[helpLang]} target="_blank" rel="noopener noreferrer"
                    className="text-sm text-blue-600 hover:text-blue-800 flex items-center gap-1">
                    <ExternalLink className="h-3 w-3" />
                    View original carrier documentation
                  </a>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

interface KnowledgeDoc {
  filename: string;
  size: number;
  type: string;
  lastModified: string;
  active: boolean;
  channel: "internal" | "external" | "both";
}

const TYPE_BADGE_COLORS: Record<string, string> = {
  yaml: "bg-purple-100 text-purple-800",
  json: "bg-blue-100 text-blue-800",
  pdf: "bg-red-100 text-red-800",
  xlsx: "bg-green-100 text-green-800",
  png: "bg-amber-100 text-amber-800",
  jpg: "bg-amber-100 text-amber-800",
  txt: "bg-muted text-foreground",
  csv: "bg-muted text-foreground",
  md: "bg-muted text-foreground",
  other: "bg-muted text-muted-foreground",
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function KnowledgeDocumentsTab() {
  const { toast } = useToast();
  const { data: user } = useQuery<User>({ queryKey: ["/api/auth/user"] });
  const isOwner = user?.role === "owner";

  const { data, isLoading } = useQuery<{ documents: KnowledgeDoc[]; activeCount: number; totalCount: number }>({
    queryKey: ["/api/help/knowledge-docs"],
  });

  const allDocuments = data?.documents || [];
  const activeCount = data?.activeCount || 0;
  const totalCount = data?.totalCount || 0;

  // Filter: Owners see everything, Admins only see active (AI feeding) documents
  const displayDocuments = isOwner 
    ? allDocuments 
    : allDocuments.filter(d => d.active);

  const toggleMutation = useMutation({
    mutationFn: async ({ filename, active, channel }: { filename: string; active: boolean; channel?: string }) => {
      return apiRequest("POST", "/api/help/knowledge-docs/toggle", { filename, active, channel });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/help/knowledge-docs"] });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to toggle document.", variant: "destructive" });
    },
  });

  const typeCounts: Record<string, number> = {};
  // For owners, show all type counts. For admins, only show active type counts.
  displayDocuments.forEach(d => {
    typeCounts[d.type] = (typeCounts[d.type] || 0) + 1;
  });

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className={!isOwner ? "opacity-50 grayscale pointer-events-none" : ""}>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <Database className="h-4 w-4 text-blue-600" />
              <span className="text-sm font-medium">Total Documents</span>
            </div>
            <p className="text-2xl font-bold">{totalCount}</p>
          </CardContent>
        </Card>
        <Card className="border-green-200 bg-green-50/30 ring-2 ring-green-500/20 shadow-sm">
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <CheckCircle className="h-4 w-4 text-green-600" />
              <span className="text-sm font-medium">Active (Feeding AI)</span>
            </div>
            <p className="text-2xl font-bold">{activeCount}</p>
            <p className="text-[10px] text-muted-foreground mt-1">Text files only (YAML, JSON, TXT, CSV, MD)</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <div className="flex items-center gap-2 mb-1">
              <FileText className="h-4 w-4 text-purple-600" />
              <span className="text-sm font-medium">{isOwner ? "All Document Types" : "AI Content Types"}</span>
            </div>
            <div className="flex flex-wrap gap-1 mt-1">
              {Object.entries(typeCounts).map(([type, count]) => (
                <Badge key={type} className={TYPE_BADGE_COLORS[type] || TYPE_BADGE_COLORS.other} variant="secondary">
                  {type}: {count}
                </Badge>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">Docs</CardTitle>
          <CardDescription>
            {isOwner 
              ? "Full repository access: Manage all files from attached_assets/" 
              : `Admin access restricted to ${activeCount} documents currently feeding the AI assistant`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="text-center py-8 text-muted-foreground">Loading documents...</div>
          ) : displayDocuments.length === 0 ? (
            <div className="text-center py-8">
              <FileText className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
              <p className="text-muted-foreground">No accessible documents found.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Size</TableHead>
                  <TableHead>Last Modified</TableHead>
                  <TableHead>Active</TableHead>
                  <TableHead>AI Channel</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayDocuments.map((doc) => (
                  <TableRow key={doc.filename} className={doc.active ? "bg-green-50/20" : ""}>
                    <TableCell>
                      <span className="text-sm font-medium truncate block max-w-xs" title={doc.filename}>
                        <div className="flex items-center gap-2">
                          {doc.active && <Sparkles className="h-3 w-3 text-green-600" />}
                          {doc.filename}
                        </div>
                      </span>
                    </TableCell>
                    <TableCell>
                      <Badge className={TYPE_BADGE_COLORS[doc.type] || TYPE_BADGE_COLORS.other} variant="secondary">
                        {doc.type}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {formatFileSize(doc.size)}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {new Date(doc.lastModified).toLocaleDateString()}
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={doc.active}
                        disabled={!isOwner}
                        onCheckedChange={(checked) => {
                          toggleMutation.mutate({ filename: doc.filename, active: checked });
                        }}
                      />
                    </TableCell>
                    <TableCell>
                      <Select
                        value={doc.channel || "both"}
                        disabled={!isOwner}
                        onValueChange={(val) => {
                          toggleMutation.mutate({ filename: doc.filename, active: doc.active, channel: val });
                        }}
                      >
                        <SelectTrigger className="h-8 w-28 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="internal">Internal</SelectItem>
                          <SelectItem value="external">External</SelectItem>
                          <SelectItem value="both">Both</SelectItem>
                        </SelectContent>
                      </Select>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

interface SearchAnalytics {
  totalSearches: number;
  aiAnsweredCount: number;
  aiUsageRate: number;
  topQueries: { query: string; count: number }[];
  zeroResultQueries: { query: string; count: number }[];
  dailyVolume: { date: string; count: number }[];
  langBreakdown: Record<string, number>;
  recentSearches: { id: number; query: string; lang: string; resultsCount: number; aiAnswered: boolean; rating: number | null; createdAt: string }[];
  ratings: {
    totalRated: number;
    avgRating: number | null;
    ratingResponseRate: number;
    distribution: Record<number, number>;
  };
  recentRated: { id: number; query: string; lang: string; rating: number | null; aiAnswer: string | null; aiAnswered: boolean; resultsCount: number; createdAt: string }[];
}

function SearchAnalyticsTab() {
  const [days, setDays] = useState("30");

  const { data: analytics, isLoading, refetch } = useQuery<SearchAnalytics>({
    queryKey: ["/api/help/search-analytics", days],
    queryFn: async () => {
      const res = await fetch(`/api/help/search-analytics?days=${days}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch analytics");
      return res.json();
    },
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!analytics) return null;

  const FACE_EMOJIS: Record<number, string> = { 1: "😢", 2: "😕", 3: "😐", 4: "🙂", 5: "😁" };
  const FACE_LABELS: Record<number, string> = { 1: "Not at all", 2: "Not really", 3: "Somewhat", 4: "Mostly yes", 5: "Exactly!" };

  const statCards = [
    { label: "Total Searches", value: analytics.totalSearches, icon: Search, color: "text-blue-600" },
    { label: "AI Answered", value: analytics.aiAnsweredCount, icon: Bot, color: "text-purple-600" },
    { label: "Avg Satisfaction", value: analytics.ratings.avgRating !== null ? `${analytics.ratings.avgRating}/5` : "—", icon: TrendingUp, color: "text-green-600" },
    { label: "No-Result Searches", value: analytics.zeroResultQueries.reduce((s, q) => s + q.count, 0), icon: SearchX, color: "text-red-600" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold">Help Center Search Analytics</h2>
          <p className="text-sm text-muted-foreground">What users are looking for in your Help Center</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={days} onValueChange={setDays}>
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">Last 7 days</SelectItem>
              <SelectItem value="30">Last 30 days</SelectItem>
              <SelectItem value="90">Last 90 days</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => refetch()} className="gap-1">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Stat Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {statCards.map(stat => (
          <Card key={stat.label}>
            <CardContent className="pt-5">
              <div className="flex items-start justify-between">
                <div>
                  <p className="text-xs text-muted-foreground uppercase tracking-wider">{stat.label}</p>
                  <p className="text-3xl font-bold mt-1">{stat.value}</p>
                </div>
                <stat.icon className={`h-5 w-5 mt-1 ${stat.color}`} />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Daily Volume Chart */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <BarChart2 className="h-4 w-4 text-blue-600" />
              Daily Search Volume
            </CardTitle>
          </CardHeader>
          <CardContent>
            {analytics.dailyVolume.length === 0 ? (
              <div className="flex items-center justify-center h-40 text-sm text-muted-foreground">No data yet</div>
            ) : (
              <ResponsiveContainer width="100%" height={180}>
                <BarChart data={analytics.dailyVolume}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                  <XAxis dataKey="date" tick={{ fontSize: 10 }} tickFormatter={v => v.slice(5)} />
                  <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
                  <ReTooltip labelFormatter={v => `Date: ${v}`} />
                  <Bar dataKey="count" name="Searches" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        {/* Language & AI breakdown */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Globe className="h-4 w-4 text-green-600" />
              Language Breakdown
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 pt-2">
            {Object.entries(analytics.langBreakdown).map(([lang, count]) => {
              const pct = analytics.totalSearches > 0 ? Math.round((count / analytics.totalSearches) * 100) : 0;
              return (
                <div key={lang}>
                  <div className="flex items-center justify-between text-sm mb-1">
                    <span className="font-medium uppercase">{lang}</span>
                    <span className="text-muted-foreground">{count} ({pct}%)</span>
                  </div>
                  <div className="h-2 bg-muted rounded-full overflow-hidden">
                    <div className="h-full bg-primary rounded-full" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
            {Object.keys(analytics.langBreakdown).length === 0 && (
              <div className="text-sm text-muted-foreground text-center py-6">No data yet</div>
            )}
            <div className="border-t pt-3 mt-3">
              <p className="text-xs text-muted-foreground font-medium mb-2 uppercase tracking-wider">AI Usage</p>
              <div className="flex items-center justify-between text-sm mb-1">
                <span>AI Answered</span>
                <span className="text-muted-foreground">{analytics.aiAnsweredCount} ({analytics.aiUsageRate}%)</span>
              </div>
              <div className="h-2 bg-muted rounded-full overflow-hidden">
                <div className="h-full bg-purple-500 rounded-full" style={{ width: `${analytics.aiUsageRate}%` }} />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Top Queries */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-blue-600" />
              Top Search Queries
            </CardTitle>
            <CardDescription>Most frequent searches in the selected period</CardDescription>
          </CardHeader>
          <CardContent>
            {analytics.topQueries.length === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-6">No searches recorded yet</div>
            ) : (
              <div className="space-y-2">
                {analytics.topQueries.slice(0, 10).map((q, i) => {
                  const maxCount = analytics.topQueries[0]?.count || 1;
                  const pct = Math.round((q.count / maxCount) * 100);
                  return (
                    <div key={q.query} className="flex items-center gap-3">
                      <span className="text-xs text-muted-foreground w-4 shrink-0">{i + 1}</span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between text-sm mb-0.5">
                          <span className="truncate font-medium">{q.query}</span>
                          <span className="text-muted-foreground ml-2 shrink-0">{q.count}</span>
                        </div>
                        <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                          <div className="h-full bg-blue-500 rounded-full" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Zero Result Queries */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <SearchX className="h-4 w-4 text-red-600" />
              Searches With No Results
            </CardTitle>
            <CardDescription>Queries that found no articles — consider adding content for these</CardDescription>
          </CardHeader>
          <CardContent>
            {analytics.zeroResultQueries.length === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-6">No zero-result searches — great coverage!</div>
            ) : (
              <div className="space-y-2">
                {analytics.zeroResultQueries.map((q, i) => (
                  <div key={q.query} className="flex items-center justify-between py-1.5 border-b last:border-0 text-sm">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground w-4">{i + 1}</span>
                      <span className="font-medium">{q.query}</span>
                    </div>
                    <Badge variant="destructive" className="text-[10px]">{q.count}x</Badge>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Satisfaction Ratings */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              😁 User Satisfaction Ratings
            </CardTitle>
            <CardDescription>
              {analytics.ratings.totalRated} rated of {analytics.totalSearches} searches ({analytics.ratings.ratingResponseRate}% response rate)
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 pt-2">
            {analytics.ratings.totalRated === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-6">No ratings submitted yet</div>
            ) : (
              <>
                <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/30 mb-4">
                  <span className="text-3xl">{analytics.ratings.avgRating && analytics.ratings.avgRating >= 4 ? "😁" : analytics.ratings.avgRating && analytics.ratings.avgRating >= 3 ? "🙂" : "😐"}</span>
                  <div>
                    <p className="text-2xl font-bold">{analytics.ratings.avgRating ?? "—"}<span className="text-sm font-normal text-muted-foreground">/5</span></p>
                    <p className="text-xs text-muted-foreground">Average satisfaction score</p>
                  </div>
                </div>
                {([5, 4, 3, 2, 1] as const).map(v => {
                  const cnt = analytics.ratings.distribution[v] ?? 0;
                  const pct = analytics.ratings.totalRated > 0 ? Math.round((cnt / analytics.ratings.totalRated) * 100) : 0;
                  return (
                    <div key={v} className="flex items-center gap-3">
                      <span className="text-lg w-6 text-center">{FACE_EMOJIS[v]}</span>
                      <div className="flex-1">
                        <div className="flex justify-between text-xs mb-0.5">
                          <span className="text-muted-foreground">{FACE_LABELS[v]}</span>
                          <span className="font-medium">{cnt} ({pct}%)</span>
                        </div>
                        <div className="h-2 bg-muted rounded-full overflow-hidden">
                          <div className="h-full rounded-full" style={{
                            width: `${pct}%`,
                            backgroundColor: v >= 4 ? "#22c55e" : v === 3 ? "#f59e0b" : "#ef4444"
                          }} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </CardContent>
        </Card>

        {/* Recent Rated Searches with AI answers */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-purple-600" />
              Recent Rated Searches
            </CardTitle>
            <CardDescription>What users searched and how they rated the results</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {analytics.recentRated.length === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-8">No ratings yet</div>
            ) : (
              <div className="divide-y max-h-80 overflow-y-auto">
                {analytics.recentRated.map((r, i) => (
                  <div key={r.id} className="p-3 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium text-sm truncate flex-1">{r.query}</span>
                      <span className="text-xl shrink-0" title={FACE_LABELS[r.rating!]}>{FACE_EMOJIS[r.rating!]}</span>
                    </div>
                    {r.aiAnswer && (
                      <p className="text-xs text-muted-foreground line-clamp-2">{r.aiAnswer}</p>
                    )}
                    <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                      <Badge variant="outline" className="text-[9px] py-0 uppercase">{r.lang}</Badge>
                      {r.aiAnswered && <Badge variant="outline" className="text-[9px] py-0 bg-purple-50 text-purple-700 dark:bg-purple-900/20 dark:text-purple-300">AI</Badge>}
                      <span>{r.createdAt ? new Date(r.createdAt).toLocaleString() : "—"}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent Searches */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Clock className="h-4 w-4 text-muted-foreground" />
            Recent Searches
          </CardTitle>
          <CardDescription>Last 50 individual search events</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {analytics.recentSearches.length === 0 ? (
            <div className="text-sm text-muted-foreground text-center py-8">No searches yet</div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Query</TableHead>
                    <TableHead>Lang</TableHead>
                    <TableHead>Results</TableHead>
                    <TableHead>AI</TableHead>
                    <TableHead>Rating</TableHead>
                    <TableHead>Time</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {analytics.recentSearches.map((s, i) => (
                    <TableRow key={i}>
                      <TableCell className="font-medium max-w-[180px] truncate">{s.query}</TableCell>
                      <TableCell><Badge variant="outline" className="text-[10px] uppercase">{s.lang}</Badge></TableCell>
                      <TableCell>
                        {s.resultsCount === 0
                          ? <span className="text-red-500 text-sm">0</span>
                          : <span className="text-sm">{s.resultsCount}</span>}
                      </TableCell>
                      <TableCell>
                        {s.aiAnswered
                          ? <Badge className="text-[10px] bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300">AI</Badge>
                          : <span className="text-muted-foreground text-xs">—</span>}
                      </TableCell>
                      <TableCell>
                        {s.rating
                          ? <span className="text-lg" title={FACE_LABELS[s.rating]}>{FACE_EMOJIS[s.rating]}</span>
                          : <span className="text-muted-foreground text-xs">—</span>}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {s.createdAt ? new Date(s.createdAt).toLocaleString() : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function AdminCMS() {
  const { data: websiteCapabilities } = useWebsiteCapabilities();
  const { toast } = useToast();
  const { t } = useLanguage();
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [roleFilter, setRoleFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [marketFilter, setMarketFilter] = useState<string>("all");
  const [activeTab, setActiveTab] = useState("help-articles");
  const params = useParams<{ id?: string }>();
  const [isNewArticle, setIsNewArticle] = useState(window.location.pathname.endsWith("/new"));
  const [isEditingArticle, setIsEditingArticle] = useState(!!params?.id);
  const [contentValue, setContentValue] = useState("");
  const [uploadedMedia, setUploadedMedia] = useState<{ url: string; type: string; name: string }[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [showRejectDialog, setShowRejectDialog] = useState(false);
  const [rejectNotes, setRejectNotes] = useState("");
  const [sendNotification, setSendNotification] = useState(false);
  const [savedArticleId, setSavedArticleId] = useState<string | null>(null);
  const [liveTitle, setLiveTitle] = useState("");
  const [liveCategory, setLiveCategory] = useState("");
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const loc = window.location.pathname;
    setIsNewArticle(loc.endsWith("/new"));
    setIsEditingArticle(loc.includes("/edit/"));
  }, [params?.id]);

  const { data: user, isLoading: userLoading } = useQuery<User>({
    queryKey: ["/api/auth/user"],
  });

  const isAdmin = user?.role === "admin" || user?.role === "owner";

  const articlesUrl = (() => {
    const params = new URLSearchParams();
    if (statusFilter && statusFilter !== "all") params.set("status", statusFilter);
    if (roleFilter && roleFilter !== "all") params.set("audienceRole", roleFilter);
    if (categoryFilter && categoryFilter !== "all") params.set("category", categoryFilter);
    if (marketFilter && marketFilter !== "all") params.set("market", marketFilter);
    const qs = params.toString();
    return `/api/cms/articles${qs ? `?${qs}` : ""}`;
  })();

  const { data: articlesResponse, isLoading: articlesLoading } = useQuery<{ data: CmsArticle[] }>({
    queryKey: [articlesUrl],
    enabled: !!user,
  });
  const articles = articlesResponse?.data || [];

  const deleteMutation = useMutation({
    mutationFn: async (articleId: string) => {
      return apiRequest("DELETE", `/api/cms/articles/${articleId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith("/api/cms/articles") });
      toast({ title: "Article deleted", description: "The article has been successfully deleted." });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to delete article.", variant: "destructive" });
    },
  });

  const { data: existingArticleData, isLoading: existingLoading } = useQuery<{ data: CmsArticle }>({
    queryKey: [`/api/cms/articles/${params?.id}`],
    enabled: !!params?.id && isEditingArticle,
  });

  const articleToEdit = existingArticleData?.data;
  const currentArticleId = params?.id || savedArticleId;

  const { data: workflowData } = useQuery<{ data: { state: string; reviewNotes?: string } }>({
    queryKey: [`/api/cms/articles/${currentArticleId}/workflow`],
    enabled: !!currentArticleId && isEditingArticle,
  });

  const workflowState = workflowData?.data;

  useEffect(() => {
    if (articleToEdit?.content && !contentValue) {
      setContentValue(articleToEdit.content);
    }
    if (articleToEdit?.title && !liveTitle) {
      setLiveTitle(articleToEdit.title);
    }
    if (articleToEdit?.category && !liveCategory) {
      setLiveCategory(articleToEdit.category);
    }
  }, [articleToEdit?.content, articleToEdit?.title, articleToEdit?.category]);

  const publishFromListMutation = useMutation({
    mutationFn: async (articleId: string) => {
      return apiRequest("POST", `/api/cms/articles/${articleId}/publish`, { sendNotification: true });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith("/api/cms/articles") });
      toast({ title: "Article published", description: "The article is now live and users have been notified." });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to publish article.", variant: "destructive" });
    },
  });

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setIsUploading(true);
    try {
      for (const file of Array.from(files)) {
        const formData = new FormData();
        formData.append("file", file);
        const res = await fetch("/api/cms/upload", {
          method: "POST",
          body: formData,
          credentials: "include",
        });
        if (!res.ok) throw new Error("Upload failed");
        const result = await res.json();
        const url = result.data?.url || result.url;
        setUploadedMedia(prev => [...prev, {
          url,
          type: file.type.startsWith("image/") ? "image" : "video",
          name: file.name
        }]);
      }
      toast({ title: "Upload complete" });
    } catch {
      toast({ title: "Upload failed", description: "Failed to upload file.", variant: "destructive" });
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const insertMediaIntoContent = (media: { url: string; type: string; name: string }) => {
    const insertion = media.type === "image"
      ? `![${media.name}](${media.url})`
      : `[${media.name}](${media.url})`;
    setContentValue(prev => prev + "\n" + insertion);
  };

  const handleSaveDraft = async (formEl: HTMLFormElement) => {
    const formData = new FormData(formEl);
    const data = {
      title: formData.get("title") as string,
      slug: formData.get("slug") as string,
      content: contentValue,
      category: formData.get("category") as string,
      audienceRole: formData.get("audienceRole") as string,
      market: (formData.get("market") as string) || 'all',
      channel: (formData.get("channel") as string) || 'help_center',
      status: "draft"
    };

    try {
      if (isNewArticle) {
        const res = await apiRequest("POST", "/api/cms/articles", data);
        const result = await res.json();
        const newId = result.data?.id || result.id;
        setSavedArticleId(newId);
        setIsNewArticle(false);
        setIsEditingArticle(true);
        // After creating, redirect to the edit page
        window.history.pushState({}, "", `/admin/cms/edit/${newId}`);
      } else {
        await apiRequest("PATCH", `/api/cms/articles/${currentArticleId}`, data);
      }
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith("/api/cms/articles") });
      toast({ title: "Draft saved" });
    } catch {
      toast({ title: "Error", description: "Failed to save draft.", variant: "destructive" });
    }
  };

  const handleCreateNew = () => {
    setIsNewArticle(true);
    setIsEditingArticle(true);
    setSavedArticleId(null);
    setContentValue("");
    setLiveTitle("");
    setLiveCategory("");
    setUploadedMedia([]);
    window.history.pushState({}, "", "/admin/cms/new");
  };

  useEffect(() => {
    if (window.location.pathname === "/admin/cms/new" && !isNewArticle) {
      handleCreateNew();
    }
  }, [window.location.pathname]);

  const handleSubmitForReview = async (formEl: HTMLFormElement) => {
    let articleId = currentArticleId;
    if (isNewArticle || !articleId) {
      const formData = new FormData(formEl);
      const data = {
        title: { en: formData.get("title") as string, es: "" },
        slug: formData.get("slug") as string,
        content: { en: contentValue, es: "" },
        category: formData.get("category") as string,
        audienceRole: formData.get("audienceRole") as string,
        market: (formData.get("market") as string) || 'all',
        channel: (formData.get("channel") as string) || 'help_center',
        status: "draft"
      };
      try {
        const res = await apiRequest("POST", "/api/cms/articles", data);
        const result = await res.json();
        articleId = result.data?.id || result.id;
        setSavedArticleId(articleId!);
      } catch {
        toast({ title: "Error", description: "Failed to save article before submitting.", variant: "destructive" });
        return;
      }
    }
    try {
      await apiRequest("POST", `/api/cms/articles/${articleId}/submit`);
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith("/api/cms/articles") });
      toast({ title: "Submitted for review", description: "An admin will review this article." });
      setIsNewArticle(false);
      setIsEditingArticle(false);
      window.history.pushState({}, "", "/admin/cms");
    } catch {
      toast({ title: "Error", description: "Failed to submit for review.", variant: "destructive" });
    }
  };

  const handleApprove = async () => {
    if (!currentArticleId) return;
    try {
      await apiRequest("POST", `/api/cms/articles/${currentArticleId}/approve`);
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith("/api/cms/articles") });
      toast({ title: "Article approved", description: "The article is ready to publish." });
    } catch {
      toast({ title: "Error", description: "Failed to approve article.", variant: "destructive" });
    }
  };

  const handleReject = async () => {
    if (!currentArticleId) return;
    try {
      await apiRequest("POST", `/api/cms/articles/${currentArticleId}/reject`, { reviewNotes: rejectNotes });
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith("/api/cms/articles") });
      setShowRejectDialog(false);
      setRejectNotes("");
      toast({ title: "Article rejected", description: "Feedback has been sent to the author." });
    } catch {
      toast({ title: "Error", description: "Failed to reject article.", variant: "destructive" });
    }
  };

  const [deliveryPreference, setDeliveryPreference] = useState<"immediate" | "user_preferences" | "specific_time">("immediate");
  const [specificDateTime, setSpecificDateTime] = useState("");

  const handlePublish = async () => {
    if (!currentArticleId) return;
    try {
      const publishData: any = { 
        sendNotification,
        deliveryPreference,
        scheduledAt: deliveryPreference === "specific_time" ? specificDateTime : null
      };
      
      await apiRequest("POST", `/api/cms/articles/${currentArticleId}/publish`, publishData);
      const msg = sendNotification
        ? "Article published and notifications scheduled."
        : "The article is now live.";
      toast({ title: "Article published", description: msg });
      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith("/api/cms/articles") });
      setIsEditingArticle(false);
      window.history.pushState({}, "", "/admin/cms");
    } catch {
      toast({ title: "Error", description: "Failed to publish article.", variant: "destructive" });
    }
  };

  const handleQuickPublish = async (formEl: HTMLFormElement) => {
    const formData = new FormData(formEl);
    const data = {
      title: formData.get("title"),
      slug: formData.get("slug"),
      content: contentValue,
      category: formData.get("category"),
      audienceRole: formData.get("audienceRole"),
      market: formData.get("market") || 'all',
      channel: formData.get("channel") || 'help_center',
      status: "published"
    };

    try {
      let articleId = currentArticleId;
      if (isNewArticle) {
        const res = await apiRequest("POST", "/api/cms/articles", data);
        const result = await res.json();
        articleId = result.data?.id || result.id;
      } else {
        await apiRequest("PATCH", `/api/cms/articles/${currentArticleId}`, data);
      }
      
      // Also trigger notifications if requested
      if (sendNotification) {
        await apiRequest("POST", `/api/cms/articles/${articleId}/publish`, { 
          sendNotification: true,
          deliveryPreference,
          scheduledAt: deliveryPreference === "specific_time" ? specificDateTime : null
        });
      }

      queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith("/api/cms/articles") });
      toast({ title: "Article published", description: "The article is now live." });
      setIsNewArticle(false);
      setIsEditingArticle(false);
      window.history.pushState({}, "", "/admin/cms");
    } catch {
      toast({ title: "Error", description: "Failed to publish article.", variant: "destructive" });
    }
  };

  if (userLoading || (isEditingArticle && existingLoading)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-muted-foreground">Loading...</p>
      </div>
    );
  }

  if (isNewArticle || isEditingArticle) {
    const currentStatus = articleToEdit?.status || "draft";
    return (
      <TooltipProvider>
        <div className="min-h-screen bg-gradient-to-br from-green-50 to-teal-50 p-8">
          <Card className="max-w-4xl mx-auto">
            <CardHeader>
              <div className="flex items-center justify-between mb-2">
                <Button variant="ghost" size="sm" onClick={() => { setIsNewArticle(false); setIsEditingArticle(false); setSavedArticleId(null); setContentValue(""); setUploadedMedia([]); window.history.pushState({}, "", "/admin/cms"); }}>
                  <ArrowLeft className="h-4 w-4 mr-2" />
                  Back to CMS
                </Button>
                {currentArticleId && <WebsiteImportButton sourceKind="cms" sourceId={currentArticleId} />}
                {!isNewArticle && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Badge className={STATUS_COLORS[currentStatus]} variant="secondary">
                        {(() => { const Icon = STATUS_ICONS[currentStatus] || FileText; return <Icon className="h-3 w-3 mr-1" />; })()}
                        {STATUS_LABELS[currentStatus] || currentStatus}
                      </Badge>
                    </TooltipTrigger>
                    <TooltipContent>{STATUS_DESCRIPTIONS[currentStatus]}</TooltipContent>
                  </Tooltip>
                )}
              </div>
              <CardTitle>{isNewArticle ? "Create New Article" : "Edit Article"}</CardTitle>
              <CardDescription>
                Enter the article details below. These articles can be used in the Knowledge Base and Help Center.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {workflowState?.state === "rejected" && workflowState.reviewNotes && (
                <Card className="mb-4 border-orange-300 bg-orange-50 dark:bg-orange-950/30">
                  <CardContent className="pt-4">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="h-5 w-5 text-orange-600 mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="font-medium text-orange-800 dark:text-orange-300">Article Rejected</p>
                        <p className="text-sm text-orange-700 dark:text-orange-400 mt-1">{workflowState.reviewNotes}</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
              <CmsAiAssistant
                existingTitles={articles.map(a => a.title)}
                onSelectSuggestion={(suggestion) => {
                  const titleInput = document.querySelector<HTMLInputElement>('input[name="title"]');
                  const slugInput = document.querySelector<HTMLInputElement>('input[name="slug"]');
                  const categoryInput = document.querySelector<HTMLInputElement>('input[name="category"]');
                  if (titleInput) {
                    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                    nativeInputValueSetter?.call(titleInput, suggestion.title);
                    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
                    setLiveTitle(suggestion.title);
                  }
                  if (slugInput) {
                    const slug = suggestion.title.toLowerCase().replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").trim();
                    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                    nativeInputValueSetter?.call(slugInput, slug);
                    slugInput.dispatchEvent(new Event('input', { bubbles: true }));
                  }
                  if (categoryInput) {
                    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                    nativeInputValueSetter?.call(categoryInput, suggestion.category);
                    categoryInput.dispatchEvent(new Event('input', { bubbles: true }));
                    setLiveCategory(suggestion.category);
                  }
                }}
                contentValue={contentValue}
                onContentChange={setContentValue}
                currentTitle={liveTitle}
                currentCategory={liveCategory}
              />

              <form id="article-form" className="space-y-5" onSubmit={(e) => e.preventDefault()}>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <label className="text-sm font-medium cursor-help flex items-center gap-1.5">
                          <Type className="h-3.5 w-3.5 text-muted-foreground" />
                          Title
                        </label>
                      </TooltipTrigger>
                      <TooltipContent>The article headline displayed to readers</TooltipContent>
                    </Tooltip>
                    <Input
                      name="title"
                      required
                      placeholder="Article Title"
                      defaultValue={articleToEdit?.title}
                      onChange={(e) => setLiveTitle(e.target.value)}
                      className="font-medium"
                    />
                  </div>
                  <div className="space-y-2">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <label className="text-sm font-medium cursor-help flex items-center gap-1.5">
                          <Hash className="h-3.5 w-3.5 text-muted-foreground" />
                          Slug
                        </label>
                      </TooltipTrigger>
                      <TooltipContent>URL-friendly identifier, auto-generated from title</TooltipContent>
                    </Tooltip>
                    <Input name="slug" required placeholder="article-slug" defaultValue={articleToEdit?.slug} className="font-mono text-sm" />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <label className="text-sm font-medium cursor-help flex items-center gap-1.5">
                          <BookMarked className="h-3.5 w-3.5 text-muted-foreground" />
                          Category
                        </label>
                      </TooltipTrigger>
                      <TooltipContent>Group articles for easier navigation</TooltipContent>
                    </Tooltip>
                    <Input
                      name="category"
                      required
                      placeholder="e.g. SIM Cards"
                      defaultValue={articleToEdit?.category}
                      onChange={(e) => setLiveCategory(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <label className="text-sm font-medium cursor-help flex items-center gap-1.5">
                          <Users className="h-3.5 w-3.5 text-muted-foreground" />
                          Audience
                        </label>
                      </TooltipTrigger>
                      <TooltipContent>Which user roles can see this article</TooltipContent>
                    </Tooltip>
                    <Select name="audienceRole" defaultValue={articleToEdit?.audienceRole || "all"}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        <SelectItem value="engineer">Engineers</SelectItem>
                        <SelectItem value="retail">Retail</SelectItem>
                        <SelectItem value="support">Support</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <label className="text-sm font-medium cursor-help flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                          Content (Markdown)
                        </label>
                      </TooltipTrigger>
                      <TooltipContent>Write article content in Markdown format. Supports headings, lists, links, images, and blockquotes</TooltipContent>
                    </Tooltip>
                    {contentValue.trim() && (
                      <span className="text-xs text-muted-foreground">
                        {contentValue.split(/\s+/).filter(Boolean).length} words
                      </span>
                    )}
                  </div>
                  <Textarea
                    ref={contentRef}
                    name="content"
                    required
                    rows={18}
                    placeholder="Write your article content here, or use the AI assistant above to generate a draft..."
                    value={contentValue}
                    onChange={(e) => setContentValue(e.target.value)}
                    className="font-mono text-sm leading-relaxed"
                  />
                </div>

                <Card className="border-dashed">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center gap-2">
                      <Image className="h-4 w-4" />
                      Media Attachments
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="flex items-center gap-2 mb-3">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*,video/*"
                        multiple
                        onChange={handleFileUpload}
                        className="hidden"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={isUploading}
                        onClick={() => fileInputRef.current?.click()}
                        className="gap-1.5"
                      >
                        <Upload className="h-4 w-4" />
                        {isUploading ? "Uploading..." : "Upload Image/Video"}
                      </Button>
                    </div>
                    {uploadedMedia.length > 0 && (
                      <div className="space-y-2">
                        {uploadedMedia.map((media, idx) => (
                          <div key={idx} className="flex items-center gap-3 p-2 rounded-lg border bg-muted/30">
                            {media.type === "image" ? (
                              <img src={media.url} alt={media.name} className="h-12 w-12 rounded object-cover" />
                            ) : (
                              <div className="h-12 w-12 rounded bg-muted flex items-center justify-center">
                                <Video className="h-5 w-5 text-muted-foreground" />
                              </div>
                            )}
                            <span className="text-sm flex-1 truncate">{media.name}</span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => insertMediaIntoContent(media)}
                            >
                              Insert into Content
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>

                <div className="flex flex-col gap-4">
                  <div className="flex items-center space-x-2">
                    <Checkbox id="notify" checked={sendNotification} onCheckedChange={(checked) => setSendNotification(!!checked)} />
                    <label htmlFor="notify" className="text-sm font-medium leading-none cursor-pointer">
                      Send notifications to all users upon publishing
                    </label>
                  </div>

                  {sendNotification && (
                    <div className="flex flex-col md:flex-row gap-4 bg-muted/30 p-4 rounded-lg border border-dashed">
                      <div className="space-y-2">
                        <label className="text-xs font-semibold uppercase text-muted-foreground">Notification Schedule</label>
                        <Select value={deliveryPreference} onValueChange={(val: any) => setDeliveryPreference(val)}>
                          <SelectTrigger className="w-[220px]">
                            <SelectValue placeholder="Delivery preference" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="immediate">Update right away</SelectItem>
                            <SelectItem value="user_preferences">By user preferences</SelectItem>
                            <SelectItem value="specific_time">Specific date & time</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      
                      {deliveryPreference === "specific_time" && (
                        <div className="space-y-2 flex-1">
                          <label className="text-xs font-semibold uppercase text-muted-foreground">Publication Date & Time</label>
                          <Input 
                            type="datetime-local" 
                            value={specificDateTime}
                            onChange={(e) => setSpecificDateTime(e.target.value)}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-4 border-t mt-6">
                  <Button variant="outline" type="button" onClick={() => { setIsNewArticle(false); setIsEditingArticle(false); setSavedArticleId(null); setContentValue(""); setUploadedMedia([]); window.history.pushState({}, "", "/admin/cms"); }}>
                    Cancel
                  </Button>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          const form = document.getElementById("article-form") as HTMLFormElement;
                          if (form?.checkValidity()) handleSaveDraft(form);
                          else form?.reportValidity();
                        }}
                      >
                        <Save className="h-4 w-4 mr-2" />
                        Save Draft
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Save without submitting for review</TooltipContent>
                  </Tooltip>
                  
                  {isAdmin ? (
                    <>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                              const form = document.getElementById("article-form") as HTMLFormElement;
                              if (form?.checkValidity()) handleSubmitForReview(form);
                              else form?.reportValidity();
                            }}
                          >
                            <Send className="h-4 w-4 mr-2" />
                            Submit for Review
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Submit for peer review by other admins</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            className="bg-green-600 hover:bg-green-700 text-white"
                            onClick={() => {
                              const form = document.getElementById("article-form") as HTMLFormElement;
                              if (form?.checkValidity()) handleQuickPublish(form);
                              else form?.reportValidity();
                            }}
                          >
                            <Globe className="h-4 w-4 mr-2" />
                            Publish Now
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Publish immediately (Bypass review)</TooltipContent>
                      </Tooltip>
                    </>
                  ) : (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          className="bg-blue-600 hover:bg-blue-700 text-white"
                          onClick={() => {
                            const form = document.getElementById("article-form") as HTMLFormElement;
                            if (form?.checkValidity()) handleSubmitForReview(form);
                            else form?.reportValidity();
                          }}
                        >
                          <Send className="h-4 w-4 mr-2" />
                          Submit for Review
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>Send to admins for review</TooltipContent>
                    </Tooltip>
                  )}

                  {isAdmin && !isNewArticle && (currentStatus === "in_review" || currentStatus === "approved") && (
                    <div className="flex items-center gap-2 ml-4 pl-4 border-l">
                      {currentStatus === "in_review" && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              className="bg-green-600 hover:bg-green-700"
                              onClick={handleApprove}
                            >
                              <CheckCircle className="h-4 w-4 mr-2" />
                              Approve
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Mark this article as ready for publishing</TooltipContent>
                        </Tooltip>
                      )}
                      
                      {currentStatus === "approved" && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              className="bg-gradient-to-r from-green-600 to-teal-600"
                              onClick={handlePublish}
                            >
                              <Globe className="h-4 w-4 mr-2" />
                              Publish
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Make this article visible to all users</TooltipContent>
                        </Tooltip>
                      )}

                      {currentStatus === "in_review" && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              variant="destructive"
                              onClick={() => setShowRejectDialog(true)}
                            >
                              <XCircle className="h-4 w-4 mr-2" />
                              Reject
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Return to author with feedback</TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                  )}
                </div>
              </form>
            </CardContent>
          </Card>

          <Dialog open={showRejectDialog} onOpenChange={setShowRejectDialog}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Reject Article</DialogTitle>
                <DialogDescription>Provide feedback for the author explaining why this article needs revision.</DialogDescription>
              </DialogHeader>
              <div className="space-y-4 pt-2">
                <Textarea
                  placeholder="Enter rejection reason and feedback..."
                  value={rejectNotes}
                  onChange={(e) => setRejectNotes(e.target.value)}
                  rows={4}
                />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => { setShowRejectDialog(false); setRejectNotes(""); }}>Cancel</Button>
                <Button variant="destructive" onClick={handleReject} disabled={!rejectNotes.trim()}>
                  Reject Article
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </TooltipProvider>
    );
  }

  if (!user || (user.role !== "admin" && user.role !== "owner")) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle>Access Denied</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground mb-4">
              You don't have permission to access the CMS.
            </p>
            <Link href="/home">
              <Button variant="outline" className="w-full">Back to Home</Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  const filteredArticles = articles.filter(article => {
    const matchesSearch = article.title.toLowerCase().includes(searchTerm.toLowerCase()) ||
                         article.slug.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = statusFilter === "all" || article.status === statusFilter;
    const matchesRole = roleFilter === "all" || article.audienceRole === roleFilter;
    const matchesCategory = categoryFilter === "all" || article.category === categoryFilter;
    const matchesMarket = marketFilter === "all" || (article as any).market === marketFilter;
    return matchesSearch && matchesStatus && matchesRole && matchesCategory && matchesMarket;
  });

  const categories = Array.from(new Set(articles.map(a => a.category))).sort();

  const handleDelete = async (articleId: string, title: string) => {
    if (!confirm(`Are you sure you want to delete "${title}"? This action cannot be undone.`)) return;
    deleteMutation.mutate(articleId);
  };

  return (
    <TooltipProvider>
      <div className="min-h-screen bg-gradient-to-br from-green-50 to-teal-50">
        <div className="container mx-auto px-4 py-8">
          <div className="flex justify-between items-center mb-6">
            <div className="flex items-center gap-3">
              <Link href="/admin">
                <Button variant="ghost" size="sm">
                  <ArrowLeft className="h-4 w-4 mr-2" />
                  {t("common.back")}
                </Button>
              </Link>
              <div className="p-3 bg-gradient-to-br from-green-500 to-teal-500 rounded-lg">
                <BookOpen className="h-6 w-6 text-white" />
              </div>
              <div>
                <h1 className="text-3xl font-bold text-foreground">{t("cms.title")}</h1>
                {websiteCapabilities?.canManage && <Link href="/website/manage" className="text-sm underline">Public Website</Link>}
                <Link href="/website" className="ml-4 text-sm underline">Preview Website</Link>
                <p className="text-sm text-muted-foreground">
                  {t("cms.subtitle")}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <LanguageSelector />
              <ThemeToggle />
            </div>
          </div>

          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList className="mb-6">
              <TabsTrigger value="help-articles" className="gap-2">
                <HelpCircle className="h-4 w-4" />
                {t("cms.helpArticles")}
              </TabsTrigger>
              <TabsTrigger value="knowledge-base" className="gap-2">
                <BookOpen className="h-4 w-4" />
                {t("cms.knowledgeBaseCMS")}
              </TabsTrigger>
              <TabsTrigger value="knowledge-docs" className="gap-2">
                <FileText className="h-4 w-4" />
                {t("common.docs")}
              </TabsTrigger>
              <TabsTrigger value="search-analytics" className="gap-2">
                <TrendingUp className="h-4 w-4" />
                Search Analytics
              </TabsTrigger>
            </TabsList>

            <TabsContent value="help-articles">
              <HelpArticlesManagement />
            </TabsContent>

            <TabsContent value="knowledge-base">
              <div className="flex justify-end mb-4 gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    window.open("/api/cms/angular-export/download", "_blank");
                  }}
                >
                  <Download className="h-4 w-4 mr-2" />
                  Export Angular App
                </Button>
                <Button 
                  onClick={() => { setIsNewArticle(true); setContentValue(""); setUploadedMedia([]); setSavedArticleId(null); window.history.pushState({}, "", "/admin/cms/new"); }}
                  className="bg-gradient-to-r from-green-600 to-teal-600 hover:from-green-700 hover:to-teal-700"
                >
                  <Plus className="h-4 w-4 mr-2" />
                  New Article
                </Button>
              </div>

              <Card className="mb-6">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Filter className="h-5 w-5" />
                    Filters
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                    <div>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <label className="text-sm font-medium mb-2 block cursor-help">Search</label>
                        </TooltipTrigger>
                        <TooltipContent>Filter articles by title or URL slug</TooltipContent>
                      </Tooltip>
                      <div className="relative">
                        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                          placeholder="Search articles..."
                          value={searchTerm}
                          onChange={(e) => setSearchTerm(e.target.value)}
                          className="pl-9"
                        />
                      </div>
                    </div>
                    <div>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <label className="text-sm font-medium mb-2 block cursor-help">Status</label>
                        </TooltipTrigger>
                        <TooltipContent>Filter by workflow state</TooltipContent>
                      </Tooltip>
                      <Select value={statusFilter} onValueChange={setStatusFilter}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All Statuses</SelectItem>
                          <SelectItem value="draft">Draft</SelectItem>
                          <SelectItem value="in_review">In Review</SelectItem>
                          <SelectItem value="approved">Approved</SelectItem>
                          <SelectItem value="published">Published</SelectItem>
                          <SelectItem value="archived">Archived</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <label className="text-sm font-medium mb-2 block cursor-help">Audience</label>
                        </TooltipTrigger>
                        <TooltipContent>Filter by target user role</TooltipContent>
                      </Tooltip>
                      <Select value={roleFilter} onValueChange={setRoleFilter}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All Audiences</SelectItem>
                          <SelectItem value="engineer">Engineers</SelectItem>
                          <SelectItem value="retail">Retail Employees</SelectItem>
                          <SelectItem value="support">Support Agents</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <label className="text-sm font-medium mb-2 block cursor-help">Market</label>
                        </TooltipTrigger>
                        <TooltipContent>Filter by geographic market</TooltipContent>
                      </Tooltip>
                      <Select value={marketFilter} onValueChange={setMarketFilter}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All Markets</SelectItem>
                          <SelectItem value="USA">USA</SelectItem>
                          <SelectItem value="MEX">Mexico</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <label className="text-sm font-medium mb-2 block cursor-help">Category</label>
                        </TooltipTrigger>
                        <TooltipContent>Filter by article category</TooltipContent>
                      </Tooltip>
                      <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All Categories</SelectItem>
                          {categories.map(cat => (
                            <SelectItem key={cat} value={cat}>{cat}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Articles ({filteredArticles.length})</CardTitle>
                  <CardDescription>Manage your knowledge base content</CardDescription>
                </CardHeader>
                <CardContent>
                  {articlesLoading ? (
                    <div className="text-center py-8 text-muted-foreground">Loading articles...</div>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Title</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>Audience</TableHead>
                          <TableHead>Category</TableHead>
                          <TableHead>Updated</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredArticles.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                              No articles found matching filters
                            </TableCell>
                          </TableRow>
                        ) : (
                          filteredArticles.map((article) => {
                            const StatusIcon = STATUS_ICONS[article.status] || FileText;
                            return (
                              <TableRow key={article.id}>
                                <TableCell className="font-medium">
                                  <div>
                                    <div className="font-semibold">{article.title}</div>
                                    <div className="text-sm text-muted-foreground">/{article.slug}</div>
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Badge className={STATUS_COLORS[article.status]} variant="secondary">
                                        <StatusIcon className="h-3 w-3 mr-1" />
                                        {STATUS_LABELS[article.status] || article.status}
                                      </Badge>
                                    </TooltipTrigger>
                                    <TooltipContent>{STATUS_DESCRIPTIONS[article.status]}</TooltipContent>
                                  </Tooltip>
                                </TableCell>
                                <TableCell>
                                  <Badge className={ROLE_COLORS[article.audienceRole]} variant="secondary">
                                    {article.audienceRole}
                                  </Badge>
                                </TableCell>
                                <TableCell>{article.category}</TableCell>
                                <TableCell className="text-sm text-muted-foreground">
                                  {new Date(article.updatedAt).toLocaleDateString()}
                                </TableCell>
                                <TableCell className="text-right">
                                  <div className="flex justify-end gap-2">
                                    <WebsiteImportButton sourceKind="cms" sourceId={article.id} />
                                    {isAdmin && article.status === "approved" && (
                                      <Tooltip>
                                        <TooltipTrigger asChild>
                                          <Button
                                            variant="ghost"
                                            size="sm"
                                            className="text-green-600 hover:text-green-700"
                                            onClick={() => publishFromListMutation.mutate(article.id)}
                                          >
                                            <Globe className="h-4 w-4" />
                                          </Button>
                                        </TooltipTrigger>
                                        <TooltipContent>Publish this article</TooltipContent>
                                      </Tooltip>
                                    )}
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          className="text-orange-600 hover:text-orange-700"
                                          onClick={() => {
                                            window.location.href = `/api/cms/articles/${article.id}/export-angular`;
                                          }}
                                        >
                                          <Download className="h-4 w-4" />
                                        </Button>
                                      </TooltipTrigger>
                                      <TooltipContent>Export as Angular component</TooltipContent>
                                    </Tooltip>
                                    <Button variant="ghost" size="sm" onClick={() => { setIsEditingArticle(true); setContentValue(""); setUploadedMedia([]); window.history.pushState({}, "", `/admin/cms/edit/${article.id}`); }}>
                                      <Edit className="h-4 w-4" />
                                    </Button>
                                    <Button variant="ghost" size="sm"
                                      onClick={() => handleDelete(article.id, article.title)}>
                                      <Trash2 className="h-4 w-4 text-red-500" />
                                    </Button>
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })
                        )}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="knowledge-docs">
              <KnowledgeDocumentsTab />
            </TabsContent>

            <TabsContent value="search-analytics">
              <SearchAnalyticsTab />
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </TooltipProvider>
  );
}
