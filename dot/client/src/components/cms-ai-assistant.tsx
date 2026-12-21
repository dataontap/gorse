import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Sparkles, Wand2, RotateCcw, Lightbulb, Zap, RefreshCw, ChevronDown, ChevronUp, Loader2, BookMarked, Type, Hash, List, MessageSquare, ArrowRight } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

interface AiSuggestion {
  title: string;
  description: string;
  category: string;
  audience: string;
}

interface CmsAiAssistantProps {
  existingTitles: string[];
  onSelectSuggestion: (suggestion: AiSuggestion) => void;
  contentValue: string;
  onContentChange: (content: string) => void;
  currentTitle: string;
  currentCategory: string;
}

export default function CmsAiAssistant({
  existingTitles,
  onSelectSuggestion,
  contentValue,
  onContentChange,
  currentTitle,
  currentCategory,
}: CmsAiAssistantProps) {
  const { toast } = useToast();
  const [isExpanded, setIsExpanded] = useState(true);
  const [suggestions, setSuggestions] = useState<AiSuggestion[]>([]);
  const [isLoadingSuggestions, setIsLoadingSuggestions] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isRefining, setIsRefining] = useState(false);
  const [refineInstruction, setRefineInstruction] = useState("");
  const [showRefineInput, setShowRefineInput] = useState(false);
  const [contentHistory, setContentHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  const fetchSuggestions = async () => {
    setIsLoadingSuggestions(true);
    try {
      const res = await apiRequest("POST", "/api/cms/ai/suggest-topics", {
        existingTitles,
        category: currentCategory !== "all" ? currentCategory : undefined,
      });
      const data = await res.json();
      setSuggestions(data.suggestions || []);
    } catch {
      toast({ title: "Error", description: "Could not generate suggestions. Please try again.", variant: "destructive" });
    } finally {
      setIsLoadingSuggestions(false);
    }
  };

  const generateContent = async () => {
    if (!currentTitle.trim()) {
      toast({ title: "Title needed", description: "Please enter an article title first.", variant: "destructive" });
      return;
    }
    setIsGenerating(true);
    try {
      if (contentValue.trim()) {
        setContentHistory(prev => [...prev, contentValue]);
        setHistoryIndex(prev => prev + 1);
      }
      const res = await apiRequest("POST", "/api/cms/ai/generate-content", {
        title: currentTitle,
        category: currentCategory,
        description: contentValue.trim() || undefined,
      });
      const data = await res.json();
      if (data.content) {
        onContentChange(data.content);
        toast({ title: "Content generated", description: "AI has drafted the article. Review and edit as needed." });
      }
    } catch {
      toast({ title: "Error", description: "Could not generate content. Please try again.", variant: "destructive" });
    } finally {
      setIsGenerating(false);
    }
  };

  const refineContent = async (instruction?: string) => {
    if (!contentValue.trim()) {
      toast({ title: "No content to refine", description: "Write some content first, then use refine.", variant: "destructive" });
      return;
    }
    setIsRefining(true);
    try {
      setContentHistory(prev => [...prev, contentValue]);
      setHistoryIndex(prev => prev + 1);

      const res = await apiRequest("POST", "/api/cms/ai/refine-content", {
        content: contentValue,
        title: currentTitle,
        instruction: instruction || refineInstruction || "Improve clarity, structure, and completeness",
      });
      const data = await res.json();
      if (data.content) {
        onContentChange(data.content);
        setShowRefineInput(false);
        setRefineInstruction("");
        toast({ title: "Content refined", description: "Article has been improved. Review the changes." });
      }
    } catch {
      toast({ title: "Error", description: "Could not refine content. Please try again.", variant: "destructive" });
    } finally {
      setIsRefining(false);
    }
  };

  const rollback = () => {
    if (contentHistory.length === 0) {
      toast({ title: "Nothing to undo", description: "No previous versions available." });
      return;
    }
    const previousContent = contentHistory[contentHistory.length - 1];
    setContentHistory(prev => prev.slice(0, -1));
    setHistoryIndex(prev => prev - 1);
    onContentChange(previousContent);
    toast({ title: "Rolled back", description: "Reverted to the previous version." });
  };

  const [isTranslating, setIsTranslating] = useState(false);

  const translateContent = async (targetLang: "en" | "es" | "fr") => {
    if (!contentValue.trim()) {
      toast({ title: "No content to translate", description: "Write some content first.", variant: "destructive" });
      return;
    }
    setIsTranslating(true);
    try {
      setContentHistory(prev => [...prev, contentValue]);
      setHistoryIndex(prev => prev + 1);

      const res = await apiRequest("POST", "/api/cms/ai/translate-content", {
        content: contentValue,
        targetLang,
      });
      const data = await res.json();
      if (data.content) {
        onContentChange(data.content);
        toast({ 
          title: "Content translated", 
          description: `Article has been translated to ${targetLang === 'es' ? 'Spanish' : targetLang === 'fr' ? 'French' : 'English'}.` 
        });
      }
    } catch {
      toast({ title: "Error", description: "Could not translate content. Please try again.", variant: "destructive" });
    } finally {
      setIsTranslating(false);
    }
  };

  const AUDIENCE_LABELS: Record<string, string> = {
    engineer: "Engineers",
    retail: "Retail",
    support: "Support",
    all: "Everyone",
  };

  const AUDIENCE_COLORS: Record<string, string> = {
    engineer: "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300",
    retail: "bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300",
    support: "bg-cyan-100 text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300",
    all: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300",
  };

  return (
    <Card className="border-purple-200 dark:border-purple-800 bg-gradient-to-r from-purple-50/50 via-blue-50/30 to-indigo-50/50 dark:from-purple-950/30 dark:via-blue-950/20 dark:to-indigo-950/30 shadow-sm">
      <CardHeader className="pb-3 cursor-pointer" onClick={() => setIsExpanded(!isExpanded)}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-gradient-to-br from-purple-500 to-indigo-500 rounded-lg shadow-md">
              <Sparkles className="h-5 w-5 text-white" />
            </div>
            <div>
              <CardTitle className="text-base font-semibold flex items-center gap-2">
                AI Writing Assistant
                <Badge variant="secondary" className="text-[10px] px-1.5 py-0 bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300 uppercase tracking-wider font-bold">
                  Gemini
                </Badge>
              </CardTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                Get topic ideas, generate drafts, and refine your articles
              </p>
            </div>
          </div>
          <Button variant="ghost" size="sm" className="h-8 w-8 p-0">
            {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </Button>
        </div>
      </CardHeader>

      {isExpanded && (
        <CardContent className="pt-0 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  className="h-auto py-3 px-4 flex flex-col items-start gap-1.5 border-purple-200 hover:border-purple-400 hover:bg-purple-50/50 dark:border-purple-800 dark:hover:border-purple-600 dark:hover:bg-purple-950/30 transition-all overflow-hidden"
                  onClick={fetchSuggestions}
                  disabled={isLoadingSuggestions}
                >
                  <div className="flex items-center gap-2 w-full">
                    {isLoadingSuggestions ? (
                      <Loader2 className="h-4 w-4 animate-spin text-purple-600" />
                    ) : (
                      <Lightbulb className="h-4 w-4 text-amber-500" />
                    )}
                    <span className="font-medium text-sm truncate">Get AI ideas</span>
                  </div>
                  <span className="text-[11px] text-muted-foreground text-left leading-tight line-clamp-2">
                    Based on internal knowledge base
                  </span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>Generates 6 article ideas based on common telecom topics and user search patterns</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  className="h-auto py-3 px-4 flex flex-col items-start gap-1.5 border-blue-200 hover:border-blue-400 hover:bg-blue-50/50 dark:border-blue-800 dark:hover:border-blue-600 dark:hover:bg-blue-950/30 transition-all overflow-hidden"
                  onClick={generateContent}
                  disabled={isGenerating || !currentTitle.trim()}
                >
                  <div className="flex items-center gap-2 w-full">
                    {isGenerating ? (
                      <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                    ) : (
                      <Wand2 className="h-4 w-4 text-blue-500" />
                    )}
                    <span className="font-medium text-sm truncate">Generate Draft</span>
                  </div>
                  <span className="text-[11px] text-muted-foreground text-left leading-tight line-clamp-2">
                    Create a full article from the title {contentValue.trim() ? "& your notes" : ""}
                  </span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {currentTitle.trim() 
                  ? "Generates a complete article draft with sections, tips, and FAQ" 
                  : "Enter a title first to generate content"}
              </TooltipContent>
            </Tooltip>

            <div className="flex gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    className="h-auto py-3 px-4 flex-1 flex flex-col items-start gap-1.5 border-green-200 hover:border-green-400 hover:bg-green-50/50 dark:border-green-800 dark:hover:border-green-600 dark:hover:bg-green-950/30 transition-all overflow-hidden"
                    onClick={() => contentValue.trim() ? setShowRefineInput(!showRefineInput) : null}
                    disabled={isRefining || !contentValue.trim()}
                  >
                    <div className="flex items-center gap-2 w-full">
                      {isRefining ? (
                        <Loader2 className="h-4 w-4 animate-spin text-green-600" />
                      ) : (
                        <RefreshCw className="h-4 w-4 text-green-500" />
                      )}
                      <span className="font-medium text-sm truncate">Refine</span>
                    </div>
                    <span className="text-[11px] text-muted-foreground text-left leading-tight line-clamp-2">
                      Improve existing content
                    </span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {contentValue.trim() 
                    ? "Enhance grammar, structure, and completeness of your article" 
                    : "Write some content first, then refine it"}
                </TooltipContent>
              </Tooltip>

              {contentHistory.length > 0 && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="outline"
                      className="h-auto py-3 px-3 flex flex-col items-center justify-center gap-1 border-orange-200 hover:border-orange-400 hover:bg-orange-50/50 dark:border-orange-800 dark:hover:border-orange-600 dark:hover:bg-orange-950/30 transition-all"
                      onClick={rollback}
                    >
                      <RotateCcw className="h-4 w-4 text-orange-500" />
                      <span className="text-[10px] font-medium text-orange-600 dark:text-orange-400">Undo</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    Revert to previous version ({contentHistory.length} version{contentHistory.length > 1 ? "s" : ""} saved)
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>

          {showRefineInput && (
            <div className="flex gap-2 items-end bg-background dark:bg-background p-3 rounded-lg border border-green-200 dark:border-green-800">
              <div className="flex-1 space-y-1.5">
                <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                  Refinement Instructions (optional)
                </label>
                <Input
                  placeholder='e.g. "Make it more concise" or "Add troubleshooting steps"'
                  value={refineInstruction}
                  onChange={(e) => setRefineInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") refineContent();
                  }}
                />
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  className="bg-green-600 hover:bg-green-700 text-white"
                  onClick={() => refineContent()}
                  disabled={isRefining}
                >
                  {isRefining ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
                  <span className="ml-1.5">Refine</span>
                </Button>
                <Button variant="ghost" size="sm" onClick={() => { setShowRefineInput(false); setRefineInstruction(""); }}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {contentValue.trim() && !showRefineInput && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <span className="text-xs text-muted-foreground mr-1 self-center">Quick refinements:</span>
                {[
                  { label: "Make concise", icon: Type, instruction: "Make the content more concise and scannable" },
                  { label: "Add steps", icon: List, instruction: "Add clear numbered step-by-step instructions" },
                  { label: "Add FAQ", icon: MessageSquare, instruction: "Add a comprehensive FAQ section at the end" },
                  { label: "Fix formatting", icon: Hash, instruction: "Improve Markdown formatting with proper headings, lists, bold, and blockquotes" },
                ].map((action) => (
                  <Tooltip key={action.label}>
                    <TooltipTrigger asChild>
                      <Button
                        variant="secondary"
                        size="sm"
                        className="h-7 text-xs gap-1.5 bg-background dark:bg-background hover:bg-purple-50 dark:hover:bg-purple-950/30"
                        onClick={() => refineContent(action.instruction)}
                        disabled={isRefining || isTranslating}
                      >
                        <action.icon className="h-3 w-3" />
                        {action.label}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{action.instruction}</TooltipContent>
                  </Tooltip>
                ))}
              </div>

              <div className="flex flex-wrap gap-2">
                <span className="text-xs text-muted-foreground mr-1 self-center">Translate to:</span>
                {[
                  { label: "English", code: "en" },
                  { label: "Spanish", code: "es" },
                  { label: "French", code: "fr" },
                ].map((lang) => (
                  <Button
                    key={lang.code}
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs border-indigo-200 dark:border-indigo-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/30"
                    onClick={() => translateContent(lang.code as any)}
                    disabled={isTranslating || isRefining}
                  >
                    {isTranslating ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <RefreshCw className="h-3 w-3 mr-1" />}
                    {lang.label}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {suggestions.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold flex items-center gap-2 text-purple-700 dark:text-purple-300">
                  <BookMarked className="h-4 w-4" />
                  Suggested Topics
                </h4>
                <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={fetchSuggestions} disabled={isLoadingSuggestions}>
                  {isLoadingSuggestions ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <RefreshCw className="h-3 w-3 mr-1" />}
                  Refresh
                </Button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {suggestions.map((suggestion, idx) => (
                  <button
                    key={idx}
                    className="group text-left p-3 rounded-lg border border-border bg-background dark:bg-background hover:border-purple-300 dark:hover:border-purple-600 hover:shadow-sm transition-all cursor-pointer"
                    onClick={() => onSelectSuggestion(suggestion)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm leading-tight truncate group-hover:text-purple-700 dark:group-hover:text-purple-300 transition-colors">
                          {suggestion.title}
                        </p>
                        <p className="text-xs text-muted-foreground mt-1 line-clamp-2 leading-relaxed">
                          {suggestion.description}
                        </p>
                      </div>
                      <ArrowRight className="h-4 w-4 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0 mt-0.5" />
                    </div>
                    <div className="flex items-center gap-2 mt-2">
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                        {suggestion.category}
                      </Badge>
                      <Badge variant="secondary" className={`text-[10px] px-1.5 py-0 ${AUDIENCE_COLORS[suggestion.audience] || AUDIENCE_COLORS.all}`}>
                        {AUDIENCE_LABELS[suggestion.audience] || suggestion.audience}
                      </Badge>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}
