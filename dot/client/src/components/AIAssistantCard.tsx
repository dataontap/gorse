import { useState, useRef, useEffect } from "react";
import { apiRequest } from "@/lib/queryClient";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Sparkles, Send, Loader2, Copy, Check, Lightbulb, Bot, ChevronDown, CheckCircle2, XCircle, Zap,
  Eye, ShieldAlert, ExternalLink, AlertTriangle,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { User } from "@shared/schema";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
  actionResult?: ActionExecutedData | null;
  confirmResolved?: boolean;
  // Task #272: when the card was rehydrated from a server-side pending entry
  // (rather than created live in this chat), we need tool+argsHash to call
  // the dedicated confirm/cancel endpoints instead of replaying via the LLM.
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

interface ActionExecutedData {
  action: string;
  success: boolean;
  message: string;
  data?: any;
  needsConfirmation?: boolean;
}

async function streamChat(
  message: string,
  history: Array<{ role: string; content: string }>,
  onChunk: (content: string) => void,
  onDone: () => void,
  onError: () => void,
  onAction?: (action: ActionExecutedData) => void,
) {
  try {
    const res = await fetch("/api/ai-assistant/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, history }),
      credentials: "include",
    });

    if (!res.ok) {
      onError();
      return;
    }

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

interface FindUserMaskedMatch {
  id: string;
  emailMasked: string;
  nameMasked: string;
  role: string | null;
  lineStatusMasked: string | null;
}
interface FindUserFullMatch {
  id: string;
  email: string;
  name: string | null;
  role: string | null;
  lineStatus: string | null;
  lastSeenAt: string | null;
  organizationId: string | null;
  groupName?: string | null;
  subscriptionCount?: number;
  recentActivityCount?: number;
  phone?: string | null;
  cityRegion?: string | null;
  oxioSyncStatus?: string | null;
  iccid?: string | null;
  lineId?: string | null;
  endUserId?: string | null;
  paymentMethodCount?: number;
  enabled?: boolean;
  oxioLastError?: string | null;
  lastIp?: string | null;
  ownsOrganizationCount?: number;
  deepLinkPath: string;
}
interface FindUserData {
  revealLevel: "masked" | "full" | "refused";
  query: string;
  matches: FindUserMaskedMatch[] | FindUserFullMatch[];
  closestMatches?: FindUserMaskedMatch[];
  totalMatches: number;
  needsCpniAck: boolean;
  refusalReason?: string;
}

function MaskedRow({
  m,
  onReveal,
  acking,
}: {
  m: FindUserMaskedMatch;
  onReveal: (id: string) => void;
  acking: string | null;
}) {
  return (
    <div className="rounded-lg border border-blue-200 dark:border-blue-800/50 bg-white dark:bg-blue-950/20 p-2.5 text-[11px]">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-medium text-foreground truncate">{m.nameMasked}</div>
          <div className="text-muted-foreground truncate font-mono">{m.emailMasked}</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {m.role && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">{m.role}</span>}
            {m.lineStatusMasked && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">line: {m.lineStatusMasked}</span>}
          </div>
        </div>
        <button
          onClick={() => onReveal(m.id)}
          disabled={acking === m.id}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200 text-[10px] font-medium hover:bg-amber-100 dark:hover:bg-amber-900/50 disabled:opacity-60 shrink-0"
        >
          {acking === m.id ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <Eye className="h-2.5 w-2.5" />}
          Reveal Full Details
        </button>
      </div>
    </div>
  );
}

function FullRow({ m }: { m: FindUserFullMatch }) {
  return (
    <div className="rounded-lg border border-blue-200 dark:border-blue-800/50 bg-white dark:bg-blue-950/20 p-2.5 text-[11px]">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-medium text-foreground truncate">{m.name || m.email}</div>
          <div className="text-muted-foreground truncate">
            {m.email}
            {m.phone ? ` · ${m.phone}` : ""}
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {m.role && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">{m.role}</span>}
            {m.lineStatus && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">line: {m.lineStatus}</span>}
            {m.organizationId && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">org</span>}
          </div>
          <div className="mt-1 space-y-0.5 text-[10px] text-muted-foreground">
            {m.lastSeenAt && <div>Last seen: {new Date(m.lastSeenAt).toLocaleString()}{m.cityRegion ? ` — ${m.cityRegion}` : ""}{m.lastIp ? ` (${m.lastIp})` : ""}</div>}
            {m.groupName && <div>Group: {m.groupName}</div>}
            {(typeof m.subscriptionCount === "number") && <div>Subscriptions: {m.subscriptionCount}</div>}
            {(typeof m.recentActivityCount === "number") && <div>Activity (7d): {m.recentActivityCount}</div>}
            {(typeof m.paymentMethodCount === "number") && <div>Payment methods: {m.paymentMethodCount}</div>}
            {(typeof m.enabled === "boolean") && <div>Account: {m.enabled ? "enabled" : "disabled"}</div>}
            {m.iccid && <div>ICCID: <span className="font-mono">{m.iccid}</span></div>}
            {m.lineId && <div>Line ID: <span className="font-mono">{m.lineId}</span></div>}
            {m.endUserId && <div>Dot end-user: <span className="font-mono">{m.endUserId}</span></div>}
            {m.oxioSyncStatus && <div>Dot sync: {m.oxioSyncStatus}</div>}
            {(typeof m.ownsOrganizationCount === "number" && m.ownsOrganizationCount > 0) && <div>Owns organizations: {m.ownsOrganizationCount}</div>}
            {m.oxioLastError && <div className="text-red-600 dark:text-red-400">Dot error: {m.oxioLastError}</div>}
          </div>
        </div>
        <a
          href={m.deepLinkPath}
          className="inline-flex items-center gap-1 text-blue-600 hover:underline text-[11px] shrink-0"
          target="_blank"
          rel="noopener noreferrer"
        >
          Open <ExternalLink className="h-2.5 w-2.5" />
        </a>
      </div>
    </div>
  );
}

interface TopUserRow {
  userId: string;
  emailMasked: string;
  nameMasked: string;
  role: string | null;
  activityCount?: number;
  totalCalls?: number;
  errorCalls?: number;
  avgDurationMs?: number | null;
  errorCount?: number;
}
interface TopUsersData {
  kind?: "top_platform_users" | "top_api_consumers" | "top_api_error_users";
  windowHours?: number;
  rows: TopUserRow[];
  maskingNote?: string;
}

function TopUsersResultBlock({
  data,
  toolName,
  onRevealAndAsk,
}: {
  data: TopUsersData;
  toolName: string;
  onRevealAndAsk: (userId: string) => void;
}) {
  const [acking, setAcking] = useState<string | null>(null);
  if (!data || !Array.isArray(data.rows) || data.rows.length === 0) return null;
  const handleReveal = async (userId: string) => {
    setAcking(userId);
    try {
      const res = await fetch("/api/ai-assistant/cpni-ack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ targetUserId: userId }),
      });
      if (res.ok) onRevealAndAsk(userId);
    } finally {
      setAcking(null);
    }
  };
  const label =
    toolName === "top_api_consumers"
      ? "API calls"
      : toolName === "top_api_error_users"
        ? "errors"
        : "events";
  return (
    <div className="mb-2 space-y-1.5">
      {data.rows.map((r, i) => {
        const metric =
          toolName === "top_api_consumers"
            ? r.totalCalls
            : toolName === "top_api_error_users"
              ? r.errorCount
              : r.activityCount;
        return (
          <div
            key={r.userId || i}
            className="rounded-lg border border-blue-200 dark:border-blue-800/50 bg-white dark:bg-blue-950/20 p-2.5 text-[11px]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-foreground truncate">
                  #{i + 1} · {r.nameMasked}
                </div>
                <div className="text-muted-foreground truncate font-mono">{r.emailMasked}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {r.role && <span className="inline-block px-1.5 py-0.5 rounded bg-muted">{r.role}</span>}
                  {typeof metric === "number" && (
                    <span className="inline-block px-1.5 py-0.5 rounded bg-muted">
                      {metric.toLocaleString()} {label}
                    </span>
                  )}
                  {toolName === "top_api_consumers" && typeof r.errorCalls === "number" && r.errorCalls > 0 && (
                    <span className="inline-block px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300">
                      {r.errorCalls} err
                    </span>
                  )}
                  {toolName === "top_api_consumers" && typeof r.avgDurationMs === "number" && (
                    <span className="inline-block px-1.5 py-0.5 rounded bg-muted">{r.avgDurationMs}ms avg</span>
                  )}
                </div>
              </div>
              <button
                onClick={() => handleReveal(r.userId)}
                disabled={acking === r.userId || !r.userId}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/30 text-amber-800 dark:text-amber-200 text-[10px] font-medium hover:bg-amber-100 dark:hover:bg-amber-900/50 disabled:opacity-60 shrink-0"
                title="Acknowledge CPNI and open the full activity summary for this user"
              >
                {acking === r.userId ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <Eye className="h-2.5 w-2.5" />}
                Reveal
              </button>
            </div>
          </div>
        );
      })}
      <div className="flex items-start gap-1.5 text-[10px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 rounded-md px-2 py-1.5">
        <ShieldAlert className="h-3 w-3 shrink-0 mt-0.5" />
        <span>Identities masked for CPNI compliance. Reveal logs your access and is session-scoped (30 min).</span>
      </div>
    </div>
  );
}

function FindUserResultBlock({
  data,
  ackEndpoint = "/api/ai-assistant/cpni-ack",
  onRevealed,
}: {
  data: FindUserData;
  ackEndpoint?: string;
  onRevealed?: (targetUserId: string) => void;
}) {
  const [acking, setAcking] = useState<string | null>(null);
  if (!data) return null;
  const handleReveal = async (targetUserId: string) => {
    setAcking(targetUserId);
    try {
      const res = await fetch(ackEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ targetUserId }),
      });
      if (res.ok) onRevealed?.(targetUserId);
    } finally {
      setAcking(null);
    }
  };
  const hasMatches = Array.isArray(data.matches) && data.matches.length > 0;
  const hasClosest = Array.isArray(data.closestMatches) && data.closestMatches.length > 0;
  if (!hasMatches && !hasClosest) return null;
  const isFull = data.revealLevel === "full";
  return (
    <div className="mb-2 space-y-2">
      {hasMatches && isFull && (data.matches as FindUserFullMatch[]).map((m) => (
        <FullRow key={m.id} m={m} />
      ))}
      {hasMatches && !isFull && (data.matches as FindUserMaskedMatch[]).map((m) => (
        <MaskedRow key={m.id} m={m} onReveal={handleReveal} acking={acking} />
      ))}
      {!hasMatches && hasClosest && (
        <>
          <div className="text-[10px] text-muted-foreground italic">
            No exact match. Closest candidates:
          </div>
          {(data.closestMatches as FindUserMaskedMatch[]).map((m) => (
            <MaskedRow key={m.id} m={m} onReveal={handleReveal} acking={acking} />
          ))}
        </>
      )}
      {!isFull && (
        <div className="flex items-start gap-1.5 text-[10px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 rounded-md px-2 py-1.5">
          <ShieldAlert className="h-3 w-3 shrink-0 mt-0.5" />
          <span>Details masked for CPNI compliance. Reveal logs your access and is session-scoped (30 min).</span>
        </div>
      )}
    </div>
  );
}

export function AIAssistantCard({ user }: { user: User }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [hasLoadedThread, setHasLoadedThread] = useState(false);
  const [saveToken, setSaveToken] = useState(0);
  const [copied, setCopied] = useState<number | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const queryClient = useQueryClient();

  const { data: context } = useQuery<AssistantContext>({
    queryKey: ["/api/ai-assistant/context"],
  });

  const { data: savedThread } = useQuery<{ title: string; messages: Array<{ role: "user" | "assistant"; content: string; timestamp: string }> }>({
    // user.id keeps the cache per account; the endpoint itself is /thread.
    queryKey: ["/api/ai-assistant/thread", user.id],
    queryFn: async () => (await apiRequest("GET", "/api/ai-assistant/thread")).json(),
    refetchOnWindowFocus: false,
  });

  // Task #272: rehydrate pending write-action confirmations from the server
  // so a page refresh or a slide-out close/reopen does not lose them. We only
  // inject entries that aren't already represented in the current message
  // list (by tool+argsHash), so resolved ones don't reappear.
  const { data: pendingData } = useQuery<{ pending: PendingConfirmation[] }>({
    queryKey: ["/api/ai-assistant/pending-confirmations"],
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (!pendingData?.pending) return;
    if (pendingData.pending.length === 0) return;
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
            "You have a pending write action from an earlier conversation. Confirm to run it now, or cancel to discard it.",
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
    if (!savedThread?.messages) return;
    if (hasLoadedThread) return;
    setMessages(savedThread.messages.map((m) => ({
      role: m.role,
      content: m.content,
      timestamp: new Date(m.timestamp),
    })));
    setHasLoadedThread(true);
  }, [savedThread, hasLoadedThread]);

  useEffect(() => {
    if (isExpanded) return;
    setHasLoadedThread(false);
  }, [isExpanded]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const invalidateAfterAction = (action: string) => {
    if (action.includes("brand")) {
      queryClient.invalidateQueries({ queryKey: ["/api/wnoc/brands"] });
    }
    if (action.includes("plan")) {
      queryClient.invalidateQueries({ queryKey: ["/api/plans"] });
    }
    if (action.includes("organization")) {
      queryClient.invalidateQueries({ queryKey: ["/api/wnoc/organizations"] });
    }
    queryClient.invalidateQueries({ queryKey: ["/api/ai-assistant/context"] });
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
        invalidateAfterAction(action.action);
        // Stash the server's argsHash on the live card so reopen/refresh can
        // dedupe it against the rehydrated pending list.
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
    void fetch("/api/ai-assistant/thread", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        title: savedThread?.title || "AI Assistant",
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
      if (updated[index]) {
        updated[index] = { ...updated[index], confirmResolved: true };
      }
      return updated;
    });
  };

  const handleConfirmAction = async (index: number) => {
    const msg = messages[index];
    // Rehydrated pending entries are confirmed via the dedicated server
    // endpoint so we don't depend on the LLM to reconstruct the call.
    if (msg?.pendingRef) {
      try {
        const res = await fetch("/api/ai-assistant/confirm-confirmation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify(msg.pendingRef),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error("confirm failed");
        // Only mark resolved once we have a successful server response — on
        // transient failure we leave the buttons enabled so the user can retry.
        resolveConfirmation(index);
        const action = data.action || msg.pendingRef.tool;
        invalidateAfterAction(action);
        queryClient.invalidateQueries({ queryKey: ["/api/ai-assistant/pending-confirmations"] });
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: data.message || (data.success ? "Action completed." : "Action failed."),
            timestamp: new Date(),
            actionResult: {
              action,
              success: !!data.success,
              message: data.message || "",
              data: data.data,
            },
          },
        ]);
      } catch {
        setMessages((prev) => [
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
    handleSend("Yes, confirm — please proceed with that action.");
  };

  const handleCancelAction = async (index: number) => {
    const msg = messages[index];
    // Rehydrated pending entries (Task #272): cancel via the dedicated
    // endpoint without an LLM round-trip.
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
        setMessages((prev) => [
          ...prev,
          {
            role: "assistant",
            content: "Cancelled. The pending action has been discarded.",
            timestamp: new Date(),
          },
        ]);
      } catch {
        setMessages((prev) => [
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
    // Live confirmation card (Task #273): clear the server-side pending entry
    // deterministically so the LLM can't re-trigger it, then send the
    // follow-up chat message.
    const action = messages[index]?.actionResult;
    const tool = action?.action;
    const argsHash = action?.data?.argsHash;
    const args = action?.data?.args;
    if (tool && (argsHash || args !== undefined)) {
      try {
        await fetch("/api/ai-assistant/pending-confirmations/clear", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ tool, argsHash, args }),
        });
      } catch {
        // Best-effort — the chat follow-up below still records the cancel.
      }
    }
    handleSend("Cancel — do not run that action.");
  };

  const handleCopy = (text: string, index: number) => {
    navigator.clipboard.writeText(text);
    setCopied(index);
    setTimeout(() => setCopied(null), 2000);
  };

  const handleInputFocus = () => {
    if (!isExpanded) setIsExpanded(true);
  };

  const roleBadge =
    context?.role === "owner"
      ? "Owner"
      : context?.role === "admin"
        ? "Admin"
        : context?.role === "partner"
          ? "Partner"
          : "User";
  const roleBadgeColor =
    context?.role === "owner"
      ? "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300"
      : context?.role === "admin"
        ? "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-300"
        : context?.role === "partner"
          ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300"
          : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300";

  return (
    <Card className="mb-6 overflow-hidden border-purple-200 dark:border-purple-800/50">
      <div className="bg-gradient-to-r from-purple-50 to-indigo-50 dark:from-purple-950/30 dark:to-indigo-950/30 px-4 py-3 flex items-center justify-between border-b border-purple-100 dark:border-purple-800/30">
        <div className="flex items-center gap-2">
          <div className="p-1.5 bg-purple-100 dark:bg-purple-900/50 rounded-lg">
            <Bot className="h-4 w-4 text-purple-600 dark:text-purple-400" />
          </div>
          <div>
            <h3 className="font-semibold text-sm text-foreground">AI Assistant</h3>
            <p className="text-[10px] text-muted-foreground">Powered by Dot Intelligence</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${roleBadgeColor}`}>
            {roleBadge}
          </span>
          {isExpanded && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => setIsExpanded(false)}
            >
              <ChevronDown className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <CardContent className="p-0">
        {!isExpanded ? (
          <div className="p-4">
            <div className="flex items-center gap-3 px-4 py-1 bg-muted/50 dark:bg-muted/20 rounded-lg border border-dashed border-purple-200 dark:border-purple-800/50 hover:border-purple-400 dark:hover:border-purple-600 transition-colors">
              <Sparkles className="h-4 w-4 text-purple-500 shrink-0" />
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
                placeholder={
                  context?.role === "owner"
                    ? "What would you like to do? (full platform access)"
                    : context?.role === "admin"
                      ? "What would you like to do? (admin access)"
                      : "What would you like to do?"
                }
                className="flex-1 bg-transparent border-none outline-none text-sm text-foreground placeholder:text-muted-foreground py-3"
              />
              {input.trim().length >= 2 && (
                <Button
                  onClick={() => handleSend()}
                  className="bg-purple-600 hover:bg-purple-700 h-8 w-8 p-0 shrink-0"
                  size="icon"
                >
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
                    className="text-[11px] px-3 py-1.5 rounded-full border border-purple-200 dark:border-purple-800/50 text-purple-700 dark:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-900/30 transition-colors flex items-center gap-1.5"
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
                  <div className="p-3 rounded-xl bg-purple-50 dark:bg-purple-900/20 border border-purple-100 dark:border-purple-800/30">
                    <p className="text-xs text-purple-800 dark:text-purple-200 mb-2 font-medium">
                      {context.welcomeMessage}
                    </p>
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {context.capabilities.map((cap, i) => (
                        <span key={i} className="inline-flex items-center gap-1 text-[10px] text-purple-700 dark:text-purple-400 bg-purple-100/50 dark:bg-purple-800/30 px-2 py-0.5 rounded-full">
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
                        className="flex items-center gap-2 text-left text-xs px-3 py-2 rounded-lg border border-dashed hover:bg-purple-50 dark:hover:bg-purple-900/20 hover:border-purple-300 dark:hover:border-purple-700 transition-all text-muted-foreground hover:text-foreground"
                      >
                        <Lightbulb className="h-3 w-3 text-amber-500 shrink-0" />
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((msg, i) => (
                <div key={i} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[85%] rounded-2xl p-3 text-sm ${
                      msg.role === "user"
                        ? "bg-purple-600 text-white rounded-tr-none"
                        : "bg-muted dark:bg-muted text-foreground rounded-tl-none border shadow-sm"
                    }`}
                  >
                    {msg.actionResult?.needsConfirmation ? (
                      <div
                        data-testid={`ai-confirm-card-${i}`}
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
                              data-testid={`ai-confirm-btn-${i}`}
                              onClick={() => handleConfirmAction(i)}
                              disabled={isStreaming}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-300 dark:border-emerald-700 bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200 font-medium hover:bg-emerald-200 dark:hover:bg-emerald-900/60 disabled:opacity-60"
                            >
                              <Check className="h-3 w-3" /> Confirm
                            </button>
                            <button
                              data-testid={`ai-cancel-btn-${i}`}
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
                          : <XCircle className="h-3.5 w-3.5 shrink-0" />
                        }
                        <span className="font-medium">
                          {msg.actionResult.success ? "Action completed" : "Action failed"}
                        </span>
                        <Zap className="h-3 w-3 shrink-0 opacity-60" />
                        <span className="opacity-75">{msg.actionResult.action.replace(/_/g, " ")}</span>
                      </div>
                    ) : null}
                    {msg.actionResult?.action === "find_user" && msg.actionResult.data && (
                      <FindUserResultBlock
                        data={msg.actionResult.data}
                        onRevealed={(targetUserId) => {
                          // After ack, re-run the original lookup query so stage 2 returns full details.
                          const q = msg.actionResult?.data?.query;
                          if (typeof q === "string" && q.trim().length >= 2) handleSend(`Find user ${q}`);
                        }}
                      />
                    )}
                    {(msg.actionResult?.action === "top_platform_users" ||
                      msg.actionResult?.action === "top_api_consumers" ||
                      msg.actionResult?.action === "top_api_error_users") &&
                      msg.actionResult.data && (
                        <TopUsersResultBlock
                          data={msg.actionResult.data}
                          toolName={msg.actionResult.action}
                          onRevealAndAsk={(userId) => {
                            handleSend(`Show the full activity summary for user ${userId}`);
                          }}
                        />
                      )}
                    <SimpleMarkdown text={msg.content} />
                    <div className="flex items-center justify-between mt-1.5 pt-1.5 border-t border-black/10">
                      <span className="text-[10px] opacity-60">
                        {msg.timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </span>
                      {msg.role === "assistant" && (
                        <button onClick={() => handleCopy(msg.content, i)} className="hover:text-purple-600 transition-colors">
                          {copied === i ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}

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
                  className="flex-1 min-h-[40px] max-h-[80px] resize-none text-sm px-3 py-2 rounded-lg border border-input bg-background focus:outline-none focus:ring-2 focus:ring-purple-500/50"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  disabled={isStreaming}
                />
                <Button
                  onClick={() => handleSend()}
                  disabled={isStreaming || input.trim().length < 2}
                  className="bg-purple-600 hover:bg-purple-700 h-10 w-10 p-0 shrink-0"
                  size="icon"
                >
                  {isStreaming ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
