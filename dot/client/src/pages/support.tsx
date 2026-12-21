import { useQuery, useMutation } from "@tanstack/react-query";
import { useState, useRef, useEffect } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ArrowLeft, Search, HelpCircle, BookOpen, ChevronRight, Smartphone, Users, TrendingUp, Send, Globe, Bot, BookMarked, Brain, MessageSquare, Sparkles, Loader2, Copy, Check, Lightbulb, Rocket, Wrench, Info, Wifi } from "lucide-react";
import { Link } from "wouter";

interface HelpArticle {
  id: string;
  slug: string;
  category: string;
  categorySlug: string;
  categoryIcon: string;
  title: { en: string; es: string; fr?: string };
  summary: { en: string; es: string; fr?: string };
  content: { en: string; es: string; fr?: string };
  status: "published" | "draft" | "archived";
  order: number;
  sourceUrl: { en: string; es: string; fr?: string };
  updatedAt: string;
  createdAt: string;
  channel: "help_center" | "support_page" | "both";
}

interface HelpCategory {
  id: string;
  slug: string;
  name: { en: string; es: string };
  icon: string;
  articleCount: number;
  order: number;
}

const CATEGORY_ICONS: Record<string, typeof Smartphone> = {
  "sim-card": Smartphone,
  "users": Users,
  "trending-up": TrendingUp,
  "send": Send,
  "rocket": Rocket,
  "wrench": Wrench,
  "info": Info,
  "wifi": Wifi,
};

const CATEGORY_COLORS: Record<string, { bg: string; icon: string; border: string }> = {
  "sims": { bg: "bg-blue-50 dark:bg-blue-950/30", icon: "text-blue-600", border: "border-blue-200 dark:border-blue-800" },
  "end-users": { bg: "bg-green-50 dark:bg-green-950/30", icon: "text-green-600", border: "border-green-200 dark:border-green-800" },
  "analytics": { bg: "bg-purple-50 dark:bg-purple-950/30", icon: "text-purple-600", border: "border-purple-200 dark:border-purple-800" },
  "notifications": { bg: "bg-orange-50 dark:bg-orange-950/30", icon: "text-orange-600", border: "border-orange-200 dark:border-orange-800" },
  "getting-started": { bg: "bg-teal-50 dark:bg-teal-950/30", icon: "text-teal-600", border: "border-teal-200 dark:border-teal-800" },
  "troubleshooting": { bg: "bg-red-50 dark:bg-red-950/30", icon: "text-red-600", border: "border-red-200 dark:border-red-800" },
  "additional-info": { bg: "bg-indigo-50 dark:bg-indigo-950/30", icon: "text-indigo-600", border: "border-indigo-200 dark:border-indigo-800" },
  "esim": { bg: "bg-cyan-50 dark:bg-cyan-950/30", icon: "text-cyan-600", border: "border-cyan-200 dark:border-cyan-800" },
};

function MarkdownRenderer({ content }: { content: string }) {
  const lines = content.split('\n');
  return (
    <div className="space-y-2">
      {lines.map((line, i) => {
        // Walkthrough video embed: @walkthrough-video[Title](mediaAssetId)
        const videoMatch = line.match(/^@walkthrough-video\[(.*?)\]\((.+?)\)\s*$/);
        if (videoMatch) {
          const [, vTitle, assetId] = videoMatch;
          return (
            <figure key={i} className="my-4">
              <video
                controls
                preload="none"
                src={`/api/media/${assetId}/file`}
                poster={`/api/media/${assetId}/thumbnail`}
                className="w-full rounded-lg border border-border"
              />
              {vTitle && <figcaption className="text-xs text-muted-foreground mt-1 text-center">{vTitle}</figcaption>}
            </figure>
          );
        }
        // Image with caption: ![caption](url)
        const imgMatch = line.match(/^!\[(.*?)\]\((.+?)\)\s*$/);
        if (imgMatch) {
          const [, caption, src] = imgMatch;
          return (
            <figure key={i} className="my-4">
              <img src={src} alt={caption} loading="lazy" className="w-full rounded-lg border border-border" />
              {caption && <figcaption className="text-xs text-muted-foreground mt-1 text-center">{caption}</figcaption>}
            </figure>
          );
        }
        if (line.startsWith('## ')) return <h2 key={i} className="text-xl font-semibold mt-6 mb-3 text-foreground">{line.replace('## ', '')}</h2>;
        if (line.startsWith('### ')) return <h3 key={i} className="text-lg font-semibold mt-4 mb-2 text-foreground">{line.replace('### ', '')}</h3>;
        if (line.startsWith('- **')) {
          const match = line.match(/^- \*\*(.+?)\*\*\s*[-–]?\s*(.*)/);
          if (match) return (
            <li key={i} className="ml-4 text-sm mb-1.5 list-disc">
              <strong className="text-foreground">{match[1]}</strong>
              {match[2] && <span className="text-muted-foreground"> - {match[2]}</span>}
            </li>
          );
        }
        if (line.startsWith('- ')) return <li key={i} className="ml-4 text-sm text-foreground mb-1 list-disc">{line.replace('- ', '')}</li>;
        if (line.startsWith('> ')) return (
          <blockquote key={i} className="border-l-4 border-orange-400 pl-4 py-2 my-3 text-sm text-muted-foreground bg-orange-50 dark:bg-orange-950/30 rounded-r-lg">
            {line.replace('> ', '')}
          </blockquote>
        );
        if (line.startsWith('---')) return <hr key={i} className="my-6 border-border" />;
        if (line.startsWith('|')) return null;
        if (line.trim() === '') return <div key={i} className="h-2" />;
        const formatted = line
          .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
          .replace(/\*(.+?)\*/g, '<em>$1</em>')
          .replace(/`(.+?)`/g, '<code class="bg-muted dark:bg-muted px-1 py-0.5 rounded text-xs font-mono">$1</code>');
        return <p key={i} className="text-sm text-foreground leading-relaxed" dangerouslySetInnerHTML={{ __html: formatted }} />;
      })}
    </div>
  );
}

function SimpleMarkdown({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div className="space-y-1.5">
      {lines.map((line, i) => {
        if (line.startsWith('### ')) return <h3 key={i} className="text-sm font-semibold mt-3 mb-1 text-foreground">{line.replace('### ', '')}</h3>;
        if (line.startsWith('## ')) return <h3 key={i} className="text-sm font-semibold mt-3 mb-1 text-foreground">{line.replace('## ', '')}</h3>;
        if (line.startsWith('- ')) return <li key={i} className="ml-4 text-sm text-foreground list-disc">{line.replace('- ', '')}</li>;
        if (line.match(/^\d+\. /)) return <li key={i} className="ml-4 text-sm text-foreground list-decimal">{line.replace(/^\d+\. /, '')}</li>;
        if (line.startsWith('> ')) return (
          <blockquote key={i} className="border-l-3 border-orange-400 pl-3 py-1 text-sm text-muted-foreground bg-orange-50/50 dark:bg-orange-950/20 rounded-r">
            {line.replace('> ', '')}
          </blockquote>
        );
        if (line.trim() === '') return <div key={i} className="h-1" />;
        const formatted = line
          .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
          .replace(/\*(.+?)\*/g, '<em>$1</em>')
          .replace(/`(.+?)`/g, '<code class="bg-muted dark:bg-muted px-1 py-0.5 rounded text-xs font-mono">$1</code>');
        return <p key={i} className="text-sm text-foreground leading-relaxed" dangerouslySetInnerHTML={{ __html: formatted }} />;
      })}
    </div>
  );
}

interface AiMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
}

export default function SupportPage() {
  const [lang, setLang] = useState<"en" | "es" | "fr">("en");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [selectedArticle, setSelectedArticle] = useState<HelpArticle | null>(null);
  const [activeTab, setActiveTab] = useState("articles");
  const [aiQuestion, setAiQuestion] = useState("");
  const [aiMessages, setAiMessages] = useState<AiMessage[]>([]);
  const [copied, setCopied] = useState<number | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [aiMessages]);

  const { data: categories = [] } = useQuery<HelpCategory[]>({
    queryKey: ["/api/help/public/categories"],
    queryFn: async () => {
      const res = await fetch("/api/help/public/categories");
      if (!res.ok) return [];
      return res.json();
    }
  });

  const { data: articles = [], isLoading } = useQuery<HelpArticle[]>({
    queryKey: ["/api/help/public/articles", selectedCategory],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (selectedCategory) params.set("category", selectedCategory);
      const res = await fetch(`/api/help/public/articles?${params}`);
      if (!res.ok) return [];
      return res.json();
    }
  });

  const askAiMutation = useMutation({
    mutationFn: async (question: string) => {
      const res = await fetch("/api/help/public/ask-ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, lang })
      });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    onSuccess: (data) => {
      setAiMessages(prev => [...prev, {
        role: "assistant",
        content: data.answer,
        timestamp: new Date()
      }]);
    },
    onError: () => {
      setAiMessages(prev => [...prev, {
        role: "assistant",
        content: lang === "es" ? "Lo siento, no pude procesar tu pregunta. Por favor intenta de nuevo." :
                 lang === "fr" ? "Désolé, je n'ai pas pu traiter votre question. Veuillez réessayer." :
                 "I'm sorry, I couldn't process your question right now. Please try again.",
        timestamp: new Date()
      }]);
    }
  });

  const handleAskAi = () => {
    const q = aiQuestion.trim();
    if (!q || q.length < 3) return;
    setAiMessages(prev => [...prev, { role: "user", content: q, timestamp: new Date() }]);
    setAiQuestion("");
    askAiMutation.mutate(q);
  };

  const handleCopy = (text: string, index: number) => {
    navigator.clipboard.writeText(text);
    setCopied(index);
    setTimeout(() => setCopied(null), 2000);
  };

  const filteredArticles = articles.filter(a => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const l = lang as "en" | "es";
    return (
      a.title[l]?.toLowerCase().includes(q) ||
      a.summary[l]?.toLowerCase().includes(q)
    );
  });

  const t = {
    en: {
      title: "Dot Support",
      subtitle: "Find answers and get help with Dot services",
      searchPlaceholder: "Search support articles...",
      allCategories: "All Categories",
      articles: "articles",
      readMore: "Read article",
      backToArticles: "Back to articles",
      noResults: "No articles found matching your search",
      source: "View original article",
      updated: "Last updated",
      aiPlaceholder: "Ask a question about Dot services...",
      aiTitle: "Dot Support AI",
      articlesTab: "Browse Articles",
      aiTab: "Ask AI Assistant",
    },
    es: {
      title: "Soporte Dot",
      subtitle: "Encuentra respuestas y obtén ayuda con los servicios de Dot",
      searchPlaceholder: "Buscar artículos de soporte...",
      allCategories: "Todas las Categorías",
      articles: "artículos",
      readMore: "Leer artículo",
      backToArticles: "Volver a artículos",
      noResults: "No se encontraron artículos que coincidan con tu búsqueda",
      source: "Ver artículo original",
      updated: "Última actualización",
      aiPlaceholder: "Haz una pregunta sobre los servicios de Dot...",
      aiTitle: "IA de Soporte Dot",
      articlesTab: "Explorar Artículos",
      aiTab: "Preguntar al Asistente IA",
    },
    fr: {
      title: "Support Dot",
      subtitle: "Trouvez des réponses et obtenez de l'aide pour les services Dot",
      searchPlaceholder: "Rechercher des articles de support...",
      allCategories: "Toutes les Catégories",
      articles: "articles",
      readMore: "Lire l'article",
      backToArticles: "Retour aux articles",
      noResults: "Aucun article trouvé correspondant à votre recherche",
      source: "Voir l'article original",
      updated: "Dernière mise à jour",
      aiPlaceholder: "Posez une question sur les services Dot...",
      aiTitle: "IA Support Dot",
      articlesTab: "Parcourir les Articles",
      aiTab: "Demander à l'Assistant IA",
    }
  }[lang];

  if (selectedArticle) {
    const l = lang as "en" | "es";
    return (
      <div className="min-h-screen bg-gradient-to-br from-orange-50 to-amber-50">
        <div className="container mx-auto px-4 py-8 max-w-4xl">
          <div className="flex items-center gap-3 mb-6">
            <Button variant="ghost" size="sm" onClick={() => setSelectedArticle(null)} className="gap-1.5">
              <ArrowLeft className="h-4 w-4" />
              {t.backToArticles}
            </Button>
            <div className="flex-1" />
            <div className="flex items-center gap-2 rounded-lg border p-1 bg-background dark:bg-muted">
              <Button variant={lang === "en" ? "default" : "ghost"} size="sm" onClick={() => setLang("en")} className="gap-1 text-xs px-2 h-7">EN</Button>
              <Button variant={lang === "es" ? "default" : "ghost"} size="sm" onClick={() => setLang("es")} className="gap-1 text-xs px-2 h-7">ES</Button>
              <Button variant={lang === "fr" ? "default" : "ghost"} size="sm" onClick={() => setLang("fr")} className="gap-1 text-xs px-2 h-7">FR</Button>
            </div>
          </div>

          <Card className="shadow-lg">
            <CardHeader className="pb-4">
              <div className="flex items-start gap-3">
                {(() => {
                  const IconComp = CATEGORY_ICONS[selectedArticle.categoryIcon] || HelpCircle;
                  const colors = CATEGORY_COLORS[selectedArticle.categorySlug] || CATEGORY_COLORS.sims;
                  return (
                    <div className={`p-2.5 rounded-lg ${colors.bg} border ${colors.border}`}>
                      <IconComp className={`h-5 w-5 ${colors.icon}`} />
                    </div>
                  );
                })()}
                <div className="flex-1">
                  <Badge variant="outline" className="mb-2 text-xs">
                    {categories.find(c => c.slug === selectedArticle.categorySlug)?.name[l] || selectedArticle.category}
                  </Badge>
                  <CardTitle className="text-2xl">{selectedArticle.title[l]}</CardTitle>
                  <CardDescription className="mt-2 text-base">{selectedArticle.summary[l]}</CardDescription>
                  <p className="text-xs text-muted-foreground mt-2">
                    {t.updated}: {new Date(selectedArticle.updatedAt).toLocaleDateString()}
                  </p>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <MarkdownRenderer content={selectedArticle.content[l] || selectedArticle.content.en} />
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-orange-50 to-amber-50">
      <div className="container mx-auto px-4 py-8 max-w-5xl">
        <div className="flex items-center gap-3 mb-2">
          <div className="flex-1" />
          <div className="flex items-center gap-2 rounded-lg border p-1 bg-background dark:bg-muted">
            <Button variant={lang === "en" ? "default" : "ghost"} size="sm" onClick={() => setLang("en")} className="gap-1 text-xs px-2 h-7">EN</Button>
            <Button variant={lang === "es" ? "default" : "ghost"} size="sm" onClick={() => setLang("es")} className="gap-1 text-xs px-2 h-7">ES</Button>
            <Button variant={lang === "fr" ? "default" : "ghost"} size="sm" onClick={() => setLang("fr")} className="gap-1 text-xs px-2 h-7">FR</Button>
          </div>
        </div>

        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center p-3 bg-gradient-to-br from-orange-500 to-amber-500 rounded-xl mb-4">
            <HelpCircle className="h-8 w-8 text-white" />
          </div>
          <h1 className="text-3xl font-bold text-foreground mb-2">{t.title}</h1>
          <p className="text-muted-foreground max-w-xl mx-auto">{t.subtitle}</p>
          <Badge variant="outline" className="mt-3 text-xs gap-1">
            <Globe className="h-3 w-3" />
            {lang === "en" ? "Public Support Portal" : lang === "es" ? "Portal de Soporte Público" : "Portail de Support Public"}
          </Badge>
        </div>

        {/* Hidden section as requested by user */}
        {/* <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8">
          <Card className="border-2 border-orange-200 dark:border-orange-800 bg-gradient-to-br from-orange-50 to-white dark:from-orange-950/30 dark:to-background hover:shadow-lg transition-all cursor-pointer"
            onClick={() => setActiveTab("articles")}>
            <CardContent className="pt-5 pb-4 px-5">
              <div className="flex items-start gap-4">
                <div className="p-2.5 rounded-xl bg-orange-100 dark:bg-orange-900/50">
                  <BookMarked className="h-6 w-6 text-orange-600" />
                </div>
                <div className="flex-1">
                  <h3 className="font-semibold text-foreground flex items-center gap-2">
                    {t.articlesTab}
                  </h3>
                  <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">
                    {lang === "en" ? "Browse support articles and guides for Dot services."
                      : lang === "es" ? "Navega artículos de soporte y guías para los servicios de Dot Network."
                      : "Parcourez les articles de support et les guides pour les services Dot Network."}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-2 border-amber-200 dark:border-amber-800 bg-gradient-to-br from-amber-50 to-white dark:from-amber-950/30 dark:to-background hover:shadow-lg transition-all cursor-pointer"
            onClick={() => setActiveTab("ai")}>
            <CardContent className="pt-5 pb-4 px-5">
              <div className="flex items-start gap-4">
                <div className="p-2.5 rounded-xl bg-amber-100 dark:bg-amber-900/50">
                  <Brain className="h-6 w-6 text-amber-600" />
                </div>
                <div className="flex-1">
                  <h3 className="font-semibold text-foreground flex items-center gap-2">
                    {t.aiTab}
                    <Badge variant="outline" className="text-[10px] font-normal">
                      {lang === "en" ? "AI-Powered" : lang === "es" ? "Con IA" : "Propulsé par IA"}
                    </Badge>
                  </h3>
                  <p className="text-xs text-muted-foreground mt-1.5 leading-relaxed">
                    {lang === "en" ? "Ask questions in natural language. Get instant answers."
                      : lang === "es" ? "Haz preguntas en lenguaje natural. Obtén respuestas instantáneas."
                      : "Posez des questions en langage naturel. Obtenez des réponses instantanées."}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div> */}

        <div className="w-full space-y-6">
          <div className="max-w-2xl mx-auto mb-8">
            <div className="relative">
              <Search className="absolute left-4 top-1/2 transform -translate-y-1/2 h-5 w-5 text-muted-foreground" />
              <Input
                placeholder={t.searchPlaceholder}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-12 h-12 text-base rounded-xl shadow-sm"
              />
            </div>
          </div>

          {categories.length > 0 && (
            <div className="flex flex-wrap gap-2 justify-center mb-6">
              <Button
                variant={selectedCategory === null ? "default" : "outline"}
                size="sm"
                onClick={() => setSelectedCategory(null)}
                className="rounded-full"
              >
                {t.allCategories}
              </Button>
              {categories.map(cat => {
                const IconComp = CATEGORY_ICONS[cat.icon] || HelpCircle;
                return (
                  <Button
                    key={cat.id}
                    variant={selectedCategory === cat.slug ? "default" : "outline"}
                    size="sm"
                    onClick={() => setSelectedCategory(selectedCategory === cat.slug ? null : cat.slug)}
                    className="rounded-full gap-1.5"
                  >
                    <IconComp className="h-3.5 w-3.5" />
                    {cat.name[lang as "en" | "es"] || cat.name.en} ({cat.articleCount})
                  </Button>
                );
              })}
            </div>
          )}

          {isLoading ? (
            <div className="text-center py-12">
              <Loader2 className="h-8 w-8 animate-spin mx-auto text-orange-500" />
              <p className="text-muted-foreground mt-3 text-sm">
                {lang === "en" ? "Loading articles..." : lang === "es" ? "Cargando artículos..." : "Chargement des articles..."}
              </p>
            </div>
          ) : searchQuery && filteredArticles.length === 0 ? (
            <div className="text-center py-12">
              <div className="bg-muted dark:bg-muted p-3 rounded-full inline-flex mb-3">
                <Search className="h-6 w-6 text-muted-foreground" />
              </div>
              <p className="text-muted-foreground">{t.noResults}</p>
            </div>
          ) : filteredArticles.length === 0 ? (
            <div className="text-center py-12">
              <HelpCircle className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
              <p className="text-muted-foreground">
                {lang === "en" ? "No support articles available yet." : lang === "es" ? "No hay artículos de soporte disponibles aún." : "Aucun article de support disponible pour le moment."}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredArticles.map(article => {
                const l = lang as "en" | "es";
                return (
                  <Card key={article.id} className="hover:shadow-md transition-shadow cursor-pointer group"
                    onClick={() => setSelectedArticle(article)}>
                    <CardHeader className="pb-2">
                      <div className="flex items-center gap-2 mb-2">
                        <Badge variant="outline" className="text-[10px]">
                          {categories.find(c => c.slug === article.categorySlug)?.name[l] || article.category}
                        </Badge>
                      </div>
                      <CardTitle className="text-base group-hover:text-orange-600 transition-colors line-clamp-2">
                        {article.title[l] || article.title.en}
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <p className="text-xs text-muted-foreground line-clamp-3 mb-4">
                        {article.summary[l] || article.summary.en}
                      </p>
                      <div className="flex items-center text-xs font-medium text-orange-600">
                        {t.readMore}
                        <ChevronRight className="h-3 w-3 ml-1" />
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </div>

        <div className="mt-8 pt-6 border-t border-border">
          <div className="text-center space-y-1">
            <p className="text-xs text-muted-foreground">
              {lang === "en" ? "Powered by Dot" : lang === "es" ? "Desarrollado por Dot" : "Propulsé par Dot"}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
