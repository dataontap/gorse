import { useState, useRef, useEffect, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Send, Loader2, Copy, Check, Lightbulb, ChevronDown,
  CheckCircle2, XCircle, Zap, AlertTriangle, Sparkles, Eye, ShieldAlert,
} from "lucide-react";

// Generic page-scoped AI agent chat panel (Task #508). Cloned from
// BIAssistantChat and parameterized so the four native agents (MOP, Support,
// Rules of Engagement, Network 360) each get their own thread, tools, and
// endpoints via `apiBase` (e.g. "/api/agents/mop"). Tool + thread isolation is
// enforced server-side; this component only talks to its own apiBase.

interface ActionExecutedData {
  action: string;
  success: boolean;
  message: string;
  data?: any;
  needsConfirmation?: boolean;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
  actionResult?: ActionExecutedData | null;
  confirmResolved?: boolean;
  pendingRef?: { tool: string; argsHash: string } | null;
}

interface PendingConfirmation {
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

export interface ScopedAgentChatProps {
  apiBase: string;
  title: string;
  subtitle: string;
  badge: string;
  icon?: ReactNode;
  placeholder?: string;
  // When true, subscriber lookups surface a "Reveal full details" CPNI CTA.
  supportsCpniAck?: boolean;
  // Query keys to invalidate after a write action (so pages refresh).
  invalidateKeys?: string[];
  testIdPrefix?: string;
  className?: string;
  // Task #671: open the panel already expanded (e.g. referral card reveal).
  initiallyExpanded?: boolean;
  // Task #671: a one-off assistant "starter" message appended after the saved
  // thread loads (e.g. "Invite a friend — email waiting to be entered…").
  seedAssistantMessage?: string;
}

function escapeHtml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function SimpleMarkdown({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-1 leading-relaxed">
      {lines.map((line, i) => {
        if (line.startsWith("### ")) return <h4 key={i} className="font-semibold text-xs mt-2">{line.replace("### ", "")}</h4>;
        if (line.startsWith("## ")) return <h3 key={i} className="font-semibold text-sm mt-2">{line.replace("## ", "")}</h3>;
        if (line.startsWith("# ")) return <h2 key={i} className="font-bold text-sm mt-2">{line.replace("# ", "")}</h2>;
        if (line.startsWith("- ")) return <li key={i} className="ml-3 text-xs list-disc">{line.replace("- ", "")}</li>;
        if (line.startsWith("* ")) return <li key={i} className="ml-3 text-xs list-disc">{line.replace("* ", "")}</li>;
        if (line.match(/^\d+\. /)) return <li key={i} className="ml-3 text-xs list-decimal">{line.replace(/^\d+\. /, "")}</li>;
        if (line.trim() === "") return <br key={i} />;
        const escaped = escapeHtml(line);
        const formatted = escaped
          .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
          .replace(/\*(.*?)\*/g, "<em>$1</em>")
          .replace(/`(.*?)`/g, '<code class="px-1 py-0.5 border rounded text-[10px]">$1</code>');
        return <p key={i} className="text-xs" dangerouslySetInnerHTML={{ __html: formatted }} />;
      })}
    </div>
  );
}

async function streamChat(
  apiBase: string,
  message: string,
  history: Array<{ role: string; content: string }>,
  onChunk: (content: string) => void,
  onDone: () => void,
  onError: () => void,
  onAction?: (action: ActionExecutedData) => void,
) {
  try {
    const res = await fetch(`${apiBase}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, history }),
      credentials: "include",
    });
    if (!res.ok) { onError(); return; }
    const reader = res.body?.getReader();
    if (!reader) { onError(); return; }
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          let data: { done?: boolean; error?: string; content?: string; actionExecuted?: ActionExecutedData };
          try {
            data = JSON.parse(line.slice(6));
          } catch {
            continue;
          }
          if (data.done) { onDone(); return; }
          if (data.error) { onError(); return; }
          if (data.actionExecuted && onAction) { onAction(data.actionExecuted); }
          if (data.content) { onChunk(data.content); }
        }
      }
    }
    onDone();
  } catch {
    onError();
  }
}

export function ScopedAgentChat(props: ScopedAgentChatProps) {
  const {
    apiBase,
    title,
    subtitle,
    badge,
    icon,
    placeholder,
    supportsCpniAck,
    invalidateKeys,
    testIdPrefix = "scoped-agent",
    className,
    initiallyExpanded,
    seedAssistantMessage,
  } = props;

  const [isExpanded, setIsExpanded] = useState(!!initiallyExpanded);
  const seededRef = useRef(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [hasLoadedThread, setHasLoadedThread] = useState(false);
  const [saveToken, setSaveToken] = useState(0);
  const [copied, setCopied] = useState<number | null>(null);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());
  const chatEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const queryClient = useQueryClient();

  const { data: context } = useQuery<AssistantContext>({
    queryKey: [`${apiBase}/context`],
  });

  const { data: savedThread } = useQuery<{ title: string; messages: Array<{ role: "user" | "assistant"; content: string; timestamp: string }> }>({
    queryKey: [`${apiBase}/thread`],
    refetchOnWindowFocus: false,
  });

  const { data: pendingData } = useQuery<{ pending: PendingConfirmation[] }>({
    queryKey: [`${apiBase}/pending-confirmations`],
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (!pendingData?.pending || pendingData.pending.length === 0) return;
    setMessages((prev) => {
      const knownKeys = new Set(
        prev
          .map((m) => (m.pendingRef ? `${m.pendingRef.tool}:${m.pendingRef.argsHash}` : null))
          .filter((k): k is string => !!k),
      );
      const toAdd: ChatMessage[] = [];
      for (const p of pendingData.pending) {
        const key = `${p.tool}:${p.argsHash}`;
        if (knownKeys.has(key)) continue;
        toAdd.push({
          role: "assistant",
          content:
            "You have a pending action from an earlier conversation. Confirm to run it now, or cancel to discard it.",
          timestamp: new Date(p.createdAt),
          pendingRef: { tool: p.tool, argsHash: p.argsHash },
          actionResult: {
            action: p.tool,
            success: false,
            message: p.summary,
            data: { summary: p.summary, args: p.args },
            needsConfirmation: true,
          },
        });
      }
      if (toAdd.length === 0) return prev;
      return [...prev, ...toAdd];
    });
  }, [pendingData]);

  useEffect(() => {
    if (!savedThread?.messages || hasLoadedThread) return;
    setMessages(savedThread.messages.map((m) => ({
      role: m.role,
      content: m.content,
      timestamp: new Date(m.timestamp),
    })));
    setHasLoadedThread(true);
  }, [savedThread, hasLoadedThread]);

  // Task #671: seed a starter assistant message once the saved thread loads,
  // unless the exact same starter is already the last message.
  useEffect(() => {
    if (!seedAssistantMessage || !hasLoadedThread || seededRef.current) return;
    seededRef.current = true;
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === "assistant" && last.content === seedAssistantMessage) return prev;
      return [...prev, { role: "assistant", content: seedAssistantMessage, timestamp: new Date() }];
    });
  }, [seedAssistantMessage, hasLoadedThread]);

  useEffect(() => {
    if (isExpanded) return;
    setHasLoadedThread(false);
  }, [isExpanded]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const invalidateAfterAction = () => {
    queryClient.invalidateQueries({ queryKey: [`${apiBase}/context`] });
    for (const key of invalidateKeys || []) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  const handleSend = (q?: string) => {
    const query = q || input.trim();
    if (!query || query.length < 2 || isStreaming) return;
    const history = messages.map((m) => ({ role: m.role, content: m.content }));
    const nextUserMessage = { role: "user", content: query, timestamp: new Date() } as ChatMessage;
    setMessages((prev) => [...prev, nextUserMessage]);
    setInput("");
    if (!isExpanded) setIsExpanded(true);
    setIsStreaming(true);
    setSaveToken((v) => v + 1);

    let assistantContent = "";
    let actionData: ActionExecutedData | null = null;
    setMessages((prev) => [...prev, { role: "assistant", content: "", timestamp: new Date() }]);

    streamChat(
      apiBase,
      query,
      history,
      (chunk) => {
        assistantContent += chunk;
        setMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = { ...updated[updated.length - 1], content: assistantContent, actionResult: actionData };
          return updated;
        });
      },
      () => setIsStreaming(false),
      () => {
        setMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = {
            ...updated[updated.length - 1],
            content: assistantContent || "Sorry, I couldn't process that request. Please try again.",
          };
          return updated;
        });
        setIsStreaming(false);
      },
      (action) => {
        actionData = action;
        invalidateAfterAction();
        const extractArgsHash = (d: unknown): string | null => {
          if (d && typeof d === "object" && "argsHash" in d) {
            const v = (d as { argsHash: unknown }).argsHash;
            return typeof v === "string" ? v : null;
          }
          return null;
        };
        const hash = action.needsConfirmation ? extractArgsHash(action.data) : null;
        const liveRef = hash ? { tool: action.action, argsHash: hash } : null;
        setMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = {
            ...updated[updated.length - 1],
            actionResult: action,
            ...(liveRef ? { pendingRef: liveRef } : {}),
          };
          return updated;
        });
      },
    );
  };

  useEffect(() => {
    if (!messages.length || isStreaming || !hasLoadedThread) return;
    void fetch(`${apiBase}/thread`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        title: savedThread?.title || title,
        messages: messages.map((m) => ({
          role: m.role,
          content: m.content,
          timestamp: m.timestamp.toISOString(),
        })),
      }),
    });
  }, [messages, savedThread?.title, isStreaming, hasLoadedThread, saveToken]);

  const resolveConfirmation = (index: number) => {
    setMessages((prev) => {
      const updated = [...prev];
      if (updated[index]) updated[index] = { ...updated[index], confirmResolved: true };
      return updated;
    });
  };

  const handleConfirmAction = async (index: number) => {
    const msg = messages[index];
    if (msg?.pendingRef) {
      try {
        const res = await fetch(`${apiBase}/confirm-confirmation`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(msg.pendingRef),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error("confirm failed");
        resolveConfirmation(index);
        invalidateAfterAction();
        queryClient.invalidateQueries({ queryKey: [`${apiBase}/pending-confirmations`] });
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: data.message || (data.success ? "Action completed." : "Action failed."),
            timestamp: new Date(),
            actionResult: {
              action: data.action || msg.pendingRef!.tool,
              success: !!data.success,
              message: data.message || "",
              data: data.data,
            },
          },
        ]);
      } catch {
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: "Sorry, I couldn't run that action. Please try again.", timestamp: new Date() },
        ]);
      }
      return;
    }
    resolveConfirmation(index);
    handleSend("Yes, confirm — please proceed with that action.");
  };

  const handleCancelAction = async (index: number) => {
    const msg = messages[index];
    if (msg?.pendingRef) {
      try {
        const res = await fetch(`${apiBase}/cancel-confirmation`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(msg.pendingRef),
        });
        if (!res.ok) throw new Error("cancel failed");
        resolveConfirmation(index);
        queryClient.invalidateQueries({ queryKey: [`${apiBase}/pending-confirmations`] });
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: "Cancelled. The pending action has been discarded.", timestamp: new Date() },
        ]);
      } catch {
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: "Sorry, I couldn't cancel that action. Please try again.", timestamp: new Date() },
        ]);
      }
      return;
    }
    resolveConfirmation(index);
    const action = messages[index]?.actionResult;
    const tool = action?.action;
    const argsHash = action?.data?.argsHash;
    const args = action?.data?.args;
    if (tool && (argsHash || args !== undefined)) {
      try {
        await fetch(`${apiBase}/pending-confirmations/clear`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ tool, argsHash, args }),
        });
      } catch { /* best-effort */ }
    }
    handleSend("Cancel — do not run that action.");
  };

  // CPNI two-stage reveal (Network 360 only). Acknowledge CPNI for a specific
  // matched subscriber, then re-ask the agent for their full network status.
  const handleReveal = async (targetUserId: string, label: string) => {
    if (!targetUserId || isStreaming) return;
    try {
      const res = await fetch(`${apiBase}/cpni-ack`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ targetUserId }),
      });
      if (!res.ok) throw new Error("ack failed");
      setRevealedIds((prev) => new Set(prev).add(targetUserId));
      handleSend(`I acknowledge CPNI. Show the full network status for ${label}.`);
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Sorry, I couldn't record the acknowledgement. Please try again.", timestamp: new Date() },
      ]);
    }
  };

  const handleCopy = (text: string, index: number) => {
    navigator.clipboard.writeText(text);
    setCopied(index);
    setTimeout(() => setCopied(null), 2000);
  };

  const maskedMatchesOf = (ar?: ActionExecutedData | null): Array<{ id: string; label: string }> => {
    if (!supportsCpniAck || !ar?.data) return [];
    const d = ar.data;
    if (d.revealLevel !== "masked" || !Array.isArray(d.matches)) return [];
    return d.matches
      .filter((m: any) => m && typeof m.id === "string")
      .map((m: any) => ({ id: m.id, label: m.emailMasked || m.nameMasked || m.id }));
  };

  return (
    <Card className={`mb-6 overflow-hidden border-sky-200 dark:border-sky-800/50 ${className || ""}`} data-testid={`card-${testIdPrefix}`}>
      <div className="bg-gradient-to-r from-sky-50 to-cyan-50 dark:from-sky-950/30 dark:to-cyan-950/30 px-4 py-3 flex items-center justify-between border-b border-sky-100 dark:border-sky-800/30">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-sky-100 dark:bg-sky-900/50 rounded-lg text-sky-600 dark:text-sky-400">
            {icon || <Sparkles className="h-4 w-4" />}
          </div>
          <div>
            <h3 className="font-semibold text-sm text-foreground">{title}</h3>
            <p className="text-[10px] text-muted-foreground">{subtitle}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10px] px-2 py-0.5 rounded-full font-medium bg-sky-100 text-sky-800 dark:bg-sky-900/30 dark:text-sky-300">
            {badge}
          </span>
          {isExpanded && (
            <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setIsExpanded(false)} data-testid={`button-${testIdPrefix}-collapse`}>
              <ChevronDown className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <CardContent className="p-0">
        {!isExpanded ? (
          <div className="p-4">
            <div className="flex items-center gap-3 px-4 py-1 bg-muted/50 dark:bg-muted/20 rounded-lg border border-dashed border-sky-200 dark:border-sky-800/50 hover:border-sky-400 dark:hover:border-sky-600 transition-colors">
              <Sparkles className="h-4 w-4 text-sky-500 shrink-0" />
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onFocus={() => {
                  setIsExpanded(true);
                  setTimeout(() => textareaRef.current?.focus(), 100);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder={placeholder || "Ask a question…"}
                className="flex-1 bg-transparent border-none outline-none text-sm text-foreground placeholder:text-muted-foreground py-3"
                data-testid={`input-${testIdPrefix}-collapsed`}
              />
              {input.trim().length >= 2 && (
                <Button onClick={() => handleSend()} className="bg-sky-600 hover:bg-sky-700 h-8 w-8 p-0 shrink-0" size="icon">
                  <Send className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
            {context?.suggestedQuestions && context.suggestedQuestions.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-3">
                {context.suggestedQuestions.slice(0, 3).map((q, i) => (
                  <button
                    key={i}
                    onClick={() => handleSend(q)}
                    className="text-[11px] px-3 py-1.5 rounded-full border border-sky-200 dark:border-sky-800/50 text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-900/30 transition-colors flex items-center gap-1.5"
                  >
                    <Lightbulb className="h-3 w-3 text-amber-500" />
                    {q}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col" style={{ maxHeight: "500px" }}>
            <div className="flex-1 overflow-y-auto p-4 space-y-3" style={{ minHeight: "200px", maxHeight: "380px" }}>
              {messages.length === 0 && context && (
                <div className="space-y-4">
                  <div className="p-3 rounded-xl bg-sky-50 dark:bg-sky-900/20 border border-sky-100 dark:border-sky-800/30">
                    <p className="text-xs text-sky-800 dark:text-sky-200 mb-2 font-medium">
                      {context.welcomeMessage}
                    </p>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {context.capabilities.map((cap, i) => (
                        <span key={i} className="inline-flex items-center gap-1 text-[10px] text-sky-700 dark:text-sky-400 bg-sky-100/50 dark:bg-sky-800/30 px-2 py-0.5 rounded-full">
                          <Check className="h-2.5 w-2.5" /> {cap}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="grid gap-1.5">
                    {context.suggestedQuestions.map((q, i) => (
                      <button
                        key={i}
                        onClick={() => handleSend(q)}
                        className="flex items-center gap-2 text-left text-xs px-3 py-2 rounded-lg border border-dashed hover:bg-sky-50 dark:hover:bg-sky-900/20 hover:border-sky-300 dark:hover:border-sky-700 transition-all text-muted-foreground hover:text-foreground"
                      >
                        <Lightbulb className="h-3 w-3 text-amber-500 shrink-0" />
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((msg, i) => {
                const maskedMatches = maskedMatchesOf(msg.actionResult);
                return (
                <div key={i} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl p-3 text-sm ${
                      msg.role === "user"
                        ? "bg-sky-600 text-white rounded-tr-none"
                        : "bg-muted dark:bg-muted text-foreground rounded-tl-none border shadow-sm"
                    }`}
                  >
                    {msg.actionResult?.needsConfirmation ? (
                      <div
                        data-testid={`${testIdPrefix}-confirm-card-${i}`}
                        className="mb-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-2.5 text-[11px] text-amber-900 dark:text-amber-100"
                      >
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold">Confirmation required</div>
                            <div className="opacity-90 break-words">
                              {msg.actionResult.data?.summary || msg.actionResult.message}
                            </div>
                            <div className="mt-1 opacity-75">
                              Action: <span className="font-mono">{msg.actionResult.action.replace(/_/g, " ")}</span>
                            </div>
                          </div>
                        </div>
                        {!msg.confirmResolved ? (
                          <div className="mt-2 flex gap-2">
                            <button
                              data-testid={`${testIdPrefix}-confirm-btn-${i}`}
                              onClick={() => handleConfirmAction(i)}
                              disabled={isStreaming}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-300 dark:border-emerald-700 bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200 font-medium hover:bg-emerald-200 dark:hover:bg-emerald-900/60 disabled:opacity-60"
                            >
                              <Check className="h-3 w-3" /> Confirm
                            </button>
                            <button
                              data-testid={`${testIdPrefix}-cancel-btn-${i}`}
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
                    ) : msg.actionResult ? (
                      <div className={`flex items-center gap-2 text-[11px] px-2.5 py-1.5 rounded-lg mb-2 ${
                        msg.actionResult.success
                          ? "bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/40"
                          : "bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800/40"
                      }`}>
                        {msg.actionResult.success
                          ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          : <XCircle className="h-3.5 w-3.5 shrink-0" />}
                        <span className="font-medium">
                          {msg.actionResult.success ? "Action completed" : "Action failed"}
                        </span>
                        <Zap className="h-3 w-3 shrink-0 opacity-60" />
                        <span className="opacity-75">{msg.actionResult.action.replace(/_/g, " ")}</span>
                      </div>
                    ) : null}

                    {maskedMatches.length > 0 && (
                      <div
                        data-testid={`${testIdPrefix}-cpni-card-${i}`}
                        className="mb-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 p-2.5 text-[11px] text-amber-900 dark:text-amber-100"
                      >
                        <div className="flex items-start gap-2">
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold">CPNI protected</div>
                            <div className="opacity-90">
                              Details are masked. Reveal only if you have a lawful reason to view this subscriber's network data.
                            </div>
                          </div>
                        </div>
                        <div className="mt-2 flex flex-col gap-1.5">
                          {maskedMatches.map((m) => (
                            <button
                              key={m.id}
                              data-testid={`${testIdPrefix}-reveal-btn-${m.id}`}
                              onClick={() => handleReveal(m.id, m.label)}
                              disabled={isStreaming || revealedIds.has(m.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-amber-400 dark:border-amber-600 bg-amber-100 dark:bg-amber-900/40 text-amber-900 dark:text-amber-100 font-medium hover:bg-amber-200 dark:hover:bg-amber-900/60 disabled:opacity-60 self-start"
                            >
                              <Eye className="h-3 w-3" /> Reveal full details — {m.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <SimpleMarkdown text={msg.content} />
                    <div className="flex items-center justify-between mt-1.5 pt-1.5 border-t border-black/10">
                      <span className="text-[10px] opacity-60">
                        {msg.timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </span>
                      {msg.role === "assistant" && (
                        <button onClick={() => handleCopy(msg.content, i)} className="hover:text-sky-600 transition-colors">
                          {copied === i ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                );
              })}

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

            <div className="p-3 border-t bg-background dark:bg-background">
              <div className="flex gap-2">
                <textarea
                  ref={textareaRef}
                  placeholder="Ask a question..."
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  className="flex-1 min-h-[40px] max-h-[80px] resize-none text-sm px-3 py-2 rounded-lg border border-input bg-background focus:outline-none focus:ring-2 focus:ring-sky-500/50"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  disabled={isStreaming}
                  data-testid={`input-${testIdPrefix}-message`}
                />
                <Button
                  onClick={() => handleSend()}
                  disabled={isStreaming || input.trim().length < 2}
                  className="bg-sky-600 hover:bg-sky-700 h-10 w-10 p-0 shrink-0"
                  size="icon"
                  data-testid={`button-${testIdPrefix}-send`}
                >
                  {isStreaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                </Button>
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
