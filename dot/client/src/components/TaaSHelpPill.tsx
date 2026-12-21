import { useState, useRef, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Sparkles, X, Send, Loader2, Copy, Check, Lightbulb, ChevronRight, BookOpen,
  AlertTriangle, XCircle
} from "lucide-react";


interface PendingConfirmation {
  action: string;
  summary: string;
  message: string;
  argsHash?: string;
  args?: any;
}

interface AiMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
  relatedArticles?: Array<{ id?: string; title: string; slug: string; category: string }>;
  pendingConfirmation?: PendingConfirmation | null;
  confirmResolved?: boolean;
  // Task #272: identifies rehydrated pending entries so we resolve them via
  // the dedicated confirm/cancel endpoints instead of replaying via the LLM.
  pendingRef?: { tool: string; argsHash: string } | null;
}

interface ServerPendingConfirmation {
  tool: string;
  argsHash: string;
  summary: string;
  args: Record<string, any>;
  createdAt: number;
  expiresAt: number;
}

interface AssistantContext {
  role: string;
  suggestedQuestions: string[];
  capabilities: string[];
  welcomeMessage: string;
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function SimpleMarkdown({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div className="space-y-1 leading-relaxed">
      {lines.map((line, i) => {
        if (line.startsWith('### ')) return <h4 key={i} className="font-semibold text-xs mt-2">{line.replace('### ', '')}</h4>;
        if (line.startsWith('## ')) return <h3 key={i} className="font-semibold text-sm mt-2">{line.replace('## ', '')}</h3>;
        if (line.startsWith('# ')) return <h2 key={i} className="font-bold text-sm mt-2">{line.replace('# ', '')}</h2>;
        if (line.startsWith('- ')) return <li key={i} className="ml-3 text-xs list-disc">{line.replace('- ', '')}</li>;
        if (line.startsWith('* ')) return <li key={i} className="ml-3 text-xs list-disc">{line.replace('* ', '')}</li>;
        if (line.match(/^\d+\. /)) return <li key={i} className="ml-3 text-xs list-decimal">{line.replace(/^\d+\. /, '')}</li>;
        if (line.trim() === '') return <br key={i} />;
        const escaped = escapeHtml(line);
        const formatted = escaped
          .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
          .replace(/\*(.*?)\*/g, '<em>$1</em>')
          .replace(/`(.*?)`/g, '<code class="px-1 py-0.5 border rounded text-[10px]">$1</code>');
        return <p key={i} className="text-xs" dangerouslySetInnerHTML={{ __html: formatted }} />;
      })}
    </div>
  );
}

export function TaaSHelpPill() {
  const [location] = useLocation();
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [copied, setCopied] = useState<number | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();

  const hiddenRoutes = ["/login", "/sign-in", "/sign-up", "/support"];
  const isHidden = hiddenRoutes.some((route) => location === route || location.startsWith(`${route}/`));

  const { data: context } = useQuery<AssistantContext>({
    queryKey: ["/api/ai-assistant/context"],
    enabled: isOpen,
  });

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);


  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) setIsOpen(false);
    };
    document.addEventListener("keydown", handleEsc);
    return () => document.removeEventListener("keydown", handleEsc);
  }, [isOpen]);

  // Task #272: rehydrate pending write-action confirmations from the server
  // whenever the slide-out opens, so refresh or close-reopen doesn't lose them.
  const { data: pendingData } = useQuery<{ pending: ServerPendingConfirmation[] }>({
    queryKey: ["/api/ai-assistant/pending-confirmations"],
    enabled: isOpen,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (!isOpen) return;
    if (!pendingData?.pending || pendingData.pending.length === 0) return;
    setMessages(prev => {
      const knownKeys = new Set(
        prev
          .map(m => (m.pendingRef ? `${m.pendingRef.tool}:${m.pendingRef.argsHash}` : null))
          .filter((k): k is string => !!k),
      );
      const toAdd: AiMessage[] = [];
      for (const p of pendingData.pending) {
        const key = `${p.tool}:${p.argsHash}`;
        if (knownKeys.has(key)) continue;
        toAdd.push({
          role: "assistant",
          content:
            "You have a pending write action from an earlier conversation. Confirm to run it now, or cancel to discard it.",
          timestamp: new Date(p.createdAt),
          pendingRef: { tool: p.tool, argsHash: p.argsHash },
          pendingConfirmation: {
            action: p.tool,
            summary: p.summary,
            message: p.summary,
          },
        });
      }
      if (toAdd.length === 0) return prev;
      return [...prev, ...toAdd];
    });
  }, [isOpen, pendingData]);

  const { data: articles = [] } = useQuery<Array<{ id: string; title: any; slug: string; category: string; summary: any; walkthrough?: boolean; routes?: string[] }>>({
    queryKey: ["/api/help/articles", "published"],
    queryFn: async () => {
      const res = await fetch("/api/help/articles?status=published", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: isOpen,
  });

  const [isStreaming, setIsStreaming] = useState(false);

  const streamAsk = async (q: string) => {
    const history = messages.map(m => ({ role: m.role, content: m.content }));
    setIsStreaming(true);

    let assistantContent = "";
    setMessages(prev => [...prev, { role: "assistant", content: "", timestamp: new Date() }]);

    try {
      const res = await fetch("/api/ai-assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: q, history }),
        credentials: "include",
      });

      if (!res.ok) throw new Error("Request failed");

      const reader = res.body?.getReader();
      if (!reader) throw new Error("No stream");

      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        let streamError = false;
        for (const line of lines) {
          if (line.startsWith("data: ")) {
            let data: { done?: boolean; error?: string; content?: string; actionExecuted?: any };
            try {
              data = JSON.parse(line.slice(6));
            } catch {
              continue;
            }
            if (data.done) break;
            if (data.error) {
              streamError = true;
              break;
            }
            if (data.actionExecuted) {
              const a = data.actionExecuted;
              if (a && a.needsConfirmation) {
                const pending: PendingConfirmation = {
                  action: a.action,
                  summary: (a.data && a.data.summary) || a.message || "",
                  message: a.message || "",
                  argsHash: a.data && a.data.argsHash,
                  args: a.data && a.data.args,
                };
                // Stash the server's argsHash on the live card so a later
                // refresh/reopen can dedupe it against the rehydrated list.
                const liveRef = a.data && typeof a.data === "object" && a.data.argsHash
                  ? { tool: a.action, argsHash: a.data.argsHash as string }
                  : null;
                setMessages(prev => {
                  const updated = [...prev];
                  updated[updated.length - 1] = {
                    ...updated[updated.length - 1],
                    pendingConfirmation: pending,
                    ...(liveRef ? { pendingRef: liveRef } : {}),
                  };
                  return updated;
                });
              }
              continue;
            }
            if (data.content) {
              assistantContent += data.content;
              setMessages(prev => {
                const updated = [...prev];
                updated[updated.length - 1] = { ...updated[updated.length - 1], content: assistantContent };
                return updated;
              });
            }
          }
        }
        if (streamError) throw new Error("Stream error from server");
      }

      const qLower = q.toLowerCase();
      const stopWords = new Set(["the","a","an","is","are","was","were","how","what","why","when","where","which","who","do","does","can","could","will","would","should","about","with","from","into","for","and","or","but","in","on","at","to","of","it","its","my","our","your","this","that","i"]);
      const keywords = qLower.split(/\s+/).filter(w => w.length > 2 && !stopWords.has(w));

      // Task #768: route-aware boost — walkthrough articles documenting the
      // page the user is currently on rank first among related suggestions.
      const currentPath = (location.split("?")[0] || "/").replace(/\/+$/, "") || "/";
      const matchesCurrentRoute = (routes?: string[]) =>
        Array.isArray(routes) && routes.some(r => {
          const cap = (r || "/").replace(/\/+$/, "") || "/";
          if (cap === "/") return currentPath === "/" || currentPath === "/home";
          return currentPath === cap || currentPath.startsWith(cap + "/");
        });

      const scored = articles.map(a => {
        const title = (typeof a.title === "string" ? a.title : a.title?.en || "").toLowerCase();
        const summary = (typeof a.summary === "string" ? a.summary : a.summary?.en || "").toLowerCase();
        const text = `${title} ${summary}`;
        let score = 0;
        keywords.forEach(kw => {
          if (title.includes(kw)) score += 3;
          if (summary.includes(kw)) score += 1;
        });
        if (qLower.length > 5 && text.includes(qLower.slice(0, 20))) score += 5;
        if (a.walkthrough && matchesCurrentRoute(a.routes)) score += 10;
        return { article: a, score };
      })
        .filter(s => s.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .map(s => ({
          id: s.article.id,
          title: typeof s.article.title === "string" ? s.article.title : s.article.title?.en || "",
          slug: s.article.slug,
          category: s.article.category
        }));

      if (scored.length > 0) {
        setMessages(prev => {
          const updated = [...prev];
          updated[updated.length - 1] = { ...updated[updated.length - 1], relatedArticles: scored };
          return updated;
        });
      }
    } catch {
      setMessages(prev => {
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...updated[updated.length - 1],
          content: assistantContent || "I'm sorry, TaaS Help is currently unavailable. Please try again later.",
        };
        return updated;
      });
    } finally {
      setIsStreaming(false);
    }
  };

  const handleAsk = (q?: string) => {
    const query = q || question.trim();
    if (!query || query.length < 3 || isStreaming) return;
    setMessages(prev => [...prev, { role: "user", content: query, timestamp: new Date() }]);
    setQuestion("");
    streamAsk(query);
  };

  const resolveConfirmation = (index: number) => {
    setMessages(prev => {
      const updated = [...prev];
      if (updated[index]) {
        updated[index] = { ...updated[index], confirmResolved: true };
      }
      return updated;
    });
  };

  const handleConfirmAction = async (index: number) => {
    if (isStreaming) return;
    const msg = messages[index];
    // Rehydrated pending entries are confirmed via the dedicated server
    // endpoint — no LLM round-trip needed.
    if (msg?.pendingRef) {
      try {
        const res = await fetch("/api/ai-assistant/confirm-confirmation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(msg.pendingRef),
        });
        const data = await res.json().catch(() => ({}));
        // Only mark resolved once we have a server response — on transient
        // failure we leave the buttons enabled so the user can retry.
        resolveConfirmation(index);
        queryClient.invalidateQueries({ queryKey: ["/api/ai-assistant/pending-confirmations"] });
        setMessages(prev => [
          ...prev,
          {
            role: "assistant",
            content: data.message || (data.success ? "Action completed." : "Action failed."),
            timestamp: new Date(),
          },
        ]);
      } catch {
        setMessages(prev => [
          ...prev,
          {
            role: "assistant",
            content: "Sorry, I couldn't run that action. Please try again.",
            timestamp: new Date(),
          },
        ]);
      }
      return;
    }
    resolveConfirmation(index);
    const followUp = "Yes, confirm — please proceed with that action.";
    setMessages(prev => [...prev, { role: "user", content: followUp, timestamp: new Date() }]);
    streamAsk(followUp);
  };

  const handleCancelAction = async (index: number) => {
    if (isStreaming) return;
    const msg = messages[index];
    if (msg?.pendingRef) {
      try {
        const res = await fetch("/api/ai-assistant/cancel-confirmation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(msg.pendingRef),
        });
        if (!res.ok) throw new Error("cancel failed");
        resolveConfirmation(index);
        queryClient.invalidateQueries({ queryKey: ["/api/ai-assistant/pending-confirmations"] });
        setMessages(prev => [
          ...prev,
          {
            role: "assistant",
            content: "Cancelled. The pending action has been discarded.",
            timestamp: new Date(),
          },
        ]);
      } catch {
        setMessages(prev => [
          ...prev,
          {
            role: "assistant",
            content: "Sorry, I couldn't cancel that action. Please try again.",
            timestamp: new Date(),
          },
        ]);
      }
      return;
    }
    resolveConfirmation(index);
    const pending = messages[index]?.pendingConfirmation;
    if (pending && pending.action && (pending.argsHash || pending.args !== undefined)) {
      try {
        await fetch("/api/ai-assistant/pending-confirmations/clear", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            tool: pending.action,
            argsHash: pending.argsHash,
            args: pending.args,
          }),
        });
      } catch {
        // Best-effort — the chat follow-up still records the cancel.
      }
    }
    const followUp = "Cancel — do not run that action.";
    setMessages(prev => [...prev, { role: "user", content: followUp, timestamp: new Date() }]);
    streamAsk(followUp);
  };

  const handleCopy = (text: string, index: number) => {
    navigator.clipboard.writeText(text);
    setCopied(index);
    setTimeout(() => setCopied(null), 2000);
  };

  if (isHidden) return null;

  return (
    <>
      {!isOpen && (
        <button
          onClick={() => setIsOpen(true)}
          className="fixed bottom-6 right-6 z-[9999] p-2.5 rounded-full text-white shadow-lg hover:shadow-xl hover:scale-105 transition-all duration-300 flex items-center justify-center taas-pill-gradient"
          aria-label="Open TaaS Help"
          title="TaaS Help"
        >
          <Sparkles className="h-4 w-4" />
        </button>
      )}

      {isOpen && (
        <div
          className="fixed inset-0 bg-black/20 backdrop-blur-sm z-40 md:bg-transparent md:backdrop-blur-none"
          onClick={() => setIsOpen(false)}
        />
      )}

      <div className={`fixed top-0 right-0 h-full z-[9999] bg-background dark:bg-background border-l shadow-2xl transition-all duration-300 ease-in-out ${isOpen ? 'w-full md:w-[420px] translate-x-0' : 'w-full md:w-[420px] translate-x-full'}`}>
        <div className="flex flex-col h-full">
          <div className="p-4 border-b flex items-center justify-between bg-purple-50 dark:bg-purple-950/20">
            <div className="flex items-center gap-2">
              <div className="p-1.5 bg-purple-100 dark:bg-purple-900/50 rounded-lg">
                <Sparkles className="h-4 w-4 text-purple-600" />
              </div>
              <div>
                <h3 className="font-semibold text-sm">Dot Enterprise</h3>
                <p className="text-[10px] text-muted-foreground">Call me 'STaaS' when I am sentient...</p>
              </div>
            </div>
            <Button variant="ghost" size="icon" onClick={() => setIsOpen(false)} className="h-8 w-8">
              <X className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.length === 0 ? (
              <div className="space-y-6">
                <div className="p-4 rounded-xl bg-purple-50 dark:bg-purple-900/20 border border-purple-100 dark:border-purple-800">
                  <p className="text-sm font-medium text-purple-900 dark:text-purple-100 mb-2">
                    {context?.welcomeMessage || "Welcome to Dot Expert"}
                  </p>
                  <p className="text-xs text-purple-700 dark:text-purple-300 leading-relaxed">
                    I can help with:
                  </p>
                  <ul className="mt-3 space-y-1.5">
                    {(context?.capabilities || [
                      "Network provisioning & eSIM architecture",
                      "API integration & platform capabilities",
                      "MVNO business operations & scaling"
                    ]).map((item, i) => (
                      <li key={i} className="flex items-center gap-2 text-[11px] text-purple-800 dark:text-purple-400">
                        <Check className="h-3 w-3" /> {item}
                      </li>
                    ))}
                  </ul>
                  {context?.role && (
                    <div className="mt-2 pt-2 border-t border-purple-200 dark:border-purple-700">
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                        context.role === "owner" ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300" :
                        context.role === "admin" ? "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300" :
                        context.role === "partner" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300" :
                        "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300"
                      }`}>
                        {context.role === "owner"
                          ? "Owner Access"
                          : context.role === "admin"
                            ? "Admin Access"
                            : context.role === "partner"
                              ? "Partner Access"
                              : context.role === "tester"
                                ? "Tester Access"
                                : "User Access"}
                      </span>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider ml-1">
                    Suggested Questions
                  </p>
                  <div className="grid gap-2">
                    {(context?.suggestedQuestions || [
                      "How does eSIM provisioning work?",
                      "Explain the Dot network architecture",
                      "What are the core MVNO APIs?"
                    ]).map((q, i) => (
                      <Button
                        key={i}
                        variant="outline"
                        className="justify-start text-left text-xs h-auto py-2.5 px-3 hover:bg-purple-50 hover:border-purple-200 transition-all border-dashed"
                        onClick={() => handleAsk(q)}
                      >
                        <Lightbulb className="h-3 w-3 mr-2 text-amber-500 shrink-0" />
                        <span className="line-clamp-1">{q}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              messages.map((msg, i) => (
                <div key={i}>
                  <div className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                    <div className={`max-w-[90%] rounded-2xl p-3 text-sm ${
                      msg.role === "user"
                        ? "bg-purple-600 text-white rounded-tr-none"
                        : "bg-muted dark:bg-muted text-foreground rounded-tl-none border shadow-sm"
                    }`}>
                      {msg.pendingConfirmation && (
                        <div
                          data-testid={`taas-confirm-card-${i}`}
                          className="mb-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-2.5 text-[11px] text-amber-900 dark:text-amber-100"
                        >
                          <div className="flex items-start gap-2">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold">Confirmation required</div>
                              <div className="opacity-90 break-words">{msg.pendingConfirmation.summary}</div>
                              <div className="mt-1 opacity-75">
                                Action: <span className="font-mono">{msg.pendingConfirmation.action.replace(/_/g, " ")}</span>
                              </div>
                            </div>
                          </div>
                          {!msg.confirmResolved ? (
                            <div className="mt-2 flex gap-2">
                              <button
                                data-testid={`taas-confirm-btn-${i}`}
                                onClick={() => handleConfirmAction(i)}
                                disabled={isStreaming}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-300 dark:border-emerald-700 bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200 font-medium hover:bg-emerald-200 dark:hover:bg-emerald-900/60 disabled:opacity-60"
                              >
                                <Check className="h-3 w-3" /> Confirm
                              </button>
                              <button
                                data-testid={`taas-cancel-btn-${i}`}
                                onClick={() => handleCancelAction(i)}
                                disabled={isStreaming}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-input bg-background text-foreground font-medium hover:bg-muted disabled:opacity-60"
                              >
                                <XCircle className="h-3 w-3" /> Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="mt-2 opacity-70 italic">Awaiting follow-up…</div>
                          )}
                        </div>
                      )}
                      <SimpleMarkdown text={msg.content} />
                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-black/10">
                        <span className="text-[10px] opacity-60">
                          {msg.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                        {msg.role === "assistant" && (
                          <div className="flex gap-2">
                            <button onClick={() => handleCopy(msg.content, i)} className="hover:text-purple-600 transition-colors">
                              {copied === i ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                  {msg.relatedArticles && msg.relatedArticles.length > 0 && (
                    <div className="mt-2 ml-1 space-y-1">
                      <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1">
                        <BookOpen className="h-3 w-3" /> Related Articles
                      </p>
                      {msg.relatedArticles.map((article, j) => (
                        <a
                          key={j}
                          href={article.id ? `/help-center?article=${encodeURIComponent(article.id)}` : "/help-center"}
                          className="flex items-center gap-2 text-xs text-purple-600 hover:text-purple-800 hover:underline py-1"
                        >
                          <ChevronRight className="h-3 w-3 shrink-0" />
                          <span className="line-clamp-1">{article.title}</span>
                          <Badge variant="outline" className="text-[9px] shrink-0">{article.category}</Badge>
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
            {isStreaming && messages.length > 0 && messages[messages.length - 1].content === "" && (
              <div className="flex justify-start">
                <div className="bg-muted dark:bg-muted rounded-2xl rounded-tl-none p-3 border shadow-sm">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Thinking...
                  </div>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <div className="p-4 border-t bg-background dark:bg-background">
            <div className="flex gap-2">
              <Textarea
                placeholder="Ask the expert assistant..."
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                className="min-h-[80px] text-sm resize-none"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleAsk();
                  }
                }}
                disabled={isStreaming}
              />
            </div>
            <div className="flex justify-end mt-2">
              <Button
                onClick={() => handleAsk()}
                disabled={isStreaming || question.trim().length < 3}
                className="bg-purple-600 hover:bg-purple-700 h-9 px-4 text-xs gap-2"
              >
                {isStreaming ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                Send Query
              </Button>
            </div>
          </div>

          <div className="px-5 py-3 border-t border-border bg-muted dark:bg-muted/50">
            <p className="text-[10px] text-center text-muted-foreground">
              Powered by Dot and AI
            </p>
          </div>
        </div>
      </div>
    </>
  );
}
