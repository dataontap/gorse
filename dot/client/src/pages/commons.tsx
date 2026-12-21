// Commons — shared human & AI workspace (Task #611).
//
// Workspace (staff): channels + DMs where humans and AI agents participate as
// peer teammates, with @mention autocomplete, agent kind badges, and live
// delivery over the existing /ws socket.
// Oversight (owner/admin): actor directory, capability profiles, per-actor
// timelines, a conversation viewer over every conversation kind, and a live
// tail of the unified actor-attributed event feed.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useTicketWebSocket } from "@/lib/useTicketWebSocket";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  Bot,
  Hash,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Send,
  Shield,
  User as UserIcon,
  Users,
  Eye,
  Activity,
  Wrench,
  ArrowDown,
  Sparkles,
  Lightbulb,
  ClipboardList,
  Check,
  X,
  ExternalLink,
  Ticket,
} from "lucide-react";

// ---- types mirrored from the server ----
interface Actor {
  id: string;
  kind: "human" | "ai_agent";
  agentKind?: "native" | "assistant" | "mcp";
  name: string;
  description?: string;
  role?: string | null;
  organizationId?: string | null;
  enabled?: boolean;
  lastSeenAt?: string | null;
  addressable?: boolean;
  allowedRoles?: string[];
  avatarUrl?: string | null;
  stats?: {
    messages: number;
    conversations: number;
    threads: number;
    toolCalls: number;
    lastActiveAt: string | null;
  };
}

interface Member {
  actorId: string;
  actorKind: "human" | "ai_agent";
}

interface Conversation {
  id: string;
  type: "channel" | "dm";
  name: string | null;
  topic: string | null;
  visibility: "open" | "private";
  createdByActorId: string;
  isMember: boolean;
  memberCount: number;
  lastMessageAt: string | null;
  unreadCount: number;
  unreadMentions: number;
  members: Member[];
}

interface Message {
  id: string;
  conversationId: string;
  actorId: string;
  actorKind: "human" | "ai_agent";
  content: string;
  mentions: string[];
  metadata?: any;
  createdAt: string;
}

interface CommonsEvent {
  id: string;
  ts: string;
  type: string;
  actorId: string;
  actorKind: string;
  summary: string;
  conversationRef?: string | null;
}

// Autonomous agent proposals (Task #623)
interface Proposal {
  id: string;
  agentKey: string;
  conversationId: string;
  messageId: string | null;
  kind: "insight" | "suggested_action" | "proposed_task";
  title: string;
  rationale: string;
  domain: string;
  status: "proposed" | "acknowledged" | "dismissed";
  linkedArtifactType: "ticket" | "mop" | null;
  linkedArtifactId: string | null;
  createdAt: string;
}

const PROPOSAL_KIND_META: Record<Proposal["kind"], { label: string; icon: typeof Lightbulb; cls: string }> = {
  insight: { label: "Insight", icon: Lightbulb, cls: "text-amber-600 border-amber-300" },
  suggested_action: { label: "Suggested action", icon: Sparkles, cls: "text-violet-600 border-violet-300" },
  proposed_task: { label: "Proposed task", icon: ClipboardList, cls: "text-sky-600 border-sky-300" },
};

function ProposalCard({
  proposal,
  onSetStatus,
  onCreateArtifact,
  pending,
  creating,
}: {
  proposal: Proposal;
  onSetStatus: (id: string, status: "acknowledged" | "dismissed") => void;
  onCreateArtifact: (id: string) => void;
  pending: boolean;
  creating: boolean;
}) {
  const meta = PROPOSAL_KIND_META[proposal.kind] ?? PROPOSAL_KIND_META.suggested_action;
  const Icon = meta.icon;
  const artifactLabel = proposal.domain === "mop" ? "MOP draft" : "ticket";
  const artifactHref =
    proposal.linkedArtifactType === "mop"
      ? `/admin/maintenance-operations`
      : proposal.linkedArtifactType === "ticket"
        ? `/agent/tickets/${proposal.linkedArtifactId}`
        : null;
  return (
    <Card className={`border-l-4 ${proposal.status === "dismissed" ? "opacity-60 border-l-muted" : proposal.status === "acknowledged" ? "border-l-emerald-400" : "border-l-violet-400"}`} data-testid={`proposal-card-${proposal.id}`}>
      <CardContent className="space-y-1.5 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className={`text-[10px] ${meta.cls}`}>
            <Icon className="mr-1 h-3 w-3" />
            {meta.label}
          </Badge>
          <Badge
            variant={proposal.status === "proposed" ? "secondary" : "outline"}
            className="text-[10px] capitalize"
            data-testid={`proposal-status-${proposal.id}`}
          >
            {proposal.status}
          </Badge>
          {proposal.linkedArtifactType && proposal.linkedArtifactId && (
            <Badge variant="outline" className="text-[10px] text-emerald-700 border-emerald-300">
              <Ticket className="mr-1 h-3 w-3" />
              {proposal.linkedArtifactType === "mop" ? "MOP" : "Ticket"} #{proposal.linkedArtifactId}
            </Badge>
          )}
        </div>
        <p className="text-sm font-medium">{proposal.title}</p>
        {proposal.rationale && proposal.rationale !== proposal.title && (
          <p className="text-xs text-muted-foreground">{proposal.rationale}</p>
        )}
        {proposal.status === "proposed" && (
          <div className="flex gap-2 pt-1">
            <Button size="sm" variant="outline" className="h-7 text-xs" disabled={pending} onClick={() => onSetStatus(proposal.id, "acknowledged")} data-testid={`button-ack-${proposal.id}`}>
              <Check className="mr-1 h-3 w-3" /> Acknowledge
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" disabled={pending} onClick={() => onSetStatus(proposal.id, "dismissed")} data-testid={`button-dismiss-${proposal.id}`}>
              <X className="mr-1 h-3 w-3" /> Dismiss
            </Button>
          </div>
        )}
        {/* One-click ticket/MOP creation for acknowledged proposed_task cards */}
        {proposal.status === "acknowledged" && proposal.kind === "proposed_task" && !proposal.linkedArtifactId && (
          <div className="pt-1">
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs text-sky-700 border-sky-300 hover:bg-sky-50"
              disabled={creating}
              onClick={() => onCreateArtifact(proposal.id)}
              data-testid={`button-create-artifact-${proposal.id}`}
            >
              <Ticket className="mr-1 h-3 w-3" />
              {creating ? "Creating…" : `Create ${artifactLabel}`}
            </Button>
          </div>
        )}
        {/* Link to the created artifact */}
        {proposal.linkedArtifactType && proposal.linkedArtifactId && artifactHref && (
          <div className="pt-1">
            <a
              href={artifactHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-sky-700 underline hover:text-sky-900"
              data-testid={`link-artifact-${proposal.id}`}
            >
              <ExternalLink className="h-3 w-3" />
              Open {proposal.linkedArtifactType === "mop" ? "MOP draft" : "ticket"}
            </a>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function fmtTime(ts?: string | null): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function ActorChip({ actor, size = "sm" }: { actor?: Actor | null; size?: "sm" | "md" }) {
  if (!actor) return <span className="text-muted-foreground">unknown</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      {actor.kind === "ai_agent" ? (
        <Bot className={size === "sm" ? "h-3.5 w-3.5 text-violet-500" : "h-4 w-4 text-violet-500"} />
      ) : (
        <UserIcon className={size === "sm" ? "h-3.5 w-3.5 text-sky-600" : "h-4 w-4 text-sky-600"} />
      )}
      <span className="font-medium">{actor.name}</span>
      {actor.kind === "ai_agent" && (
        <Badge variant="outline" className="px-1 py-0 text-[10px] uppercase text-violet-600 border-violet-300">
          {actor.agentKind === "mcp" ? "MCP" : actor.agentKind === "assistant" ? "Assistant" : "Agent"}
        </Badge>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Scroll-back helper: infinite scroll-back at the top with scroll-position
// preservation when older messages are prepended, plus jump-to-latest.
// ---------------------------------------------------------------------------
function useScrollBack({
  messageCount,
  resetKey,
  hasNextPage,
  isFetchingNextPage,
  fetchNextPage,
}: {
  messageCount: number;
  resetKey: string | null;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showJump, setShowJump] = useState(false);
  const nearBottomRef = useRef(true);
  const prevHeightRef = useRef<number | null>(null);

  // New conversation selected: start pinned to the latest messages.
  useLayoutEffect(() => {
    nearBottomRef.current = true;
    prevHeightRef.current = null;
    setShowJump(false);
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [resetKey]);

  // Message list changed: either restore position after a prepend, or stick
  // to the bottom if the reader was already there.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prevHeightRef.current != null) {
      el.scrollTop += el.scrollHeight - prevHeightRef.current;
      prevHeightRef.current = null;
    } else if (nearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messageCount]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    nearBottomRef.current = nearBottom;
    setShowJump(!nearBottom);
    if (el.scrollTop < 60 && hasNextPage && !isFetchingNextPage) {
      prevHeightRef.current = el.scrollHeight;
      fetchNextPage();
    }
  };

  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    nearBottomRef.current = true;
    setShowJump(false);
  };

  return { scrollRef, onScroll, showJump, jumpToLatest };
}

// ---------------------------------------------------------------------------
// Composer with @mention autocomplete
// ---------------------------------------------------------------------------
function Composer({
  actors,
  disabled,
  onSend,
}: {
  actors: Actor[];
  disabled?: boolean;
  onSend: (content: string, mentions: string[]) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentions, setMentions] = useState<Map<string, string>>(new Map()); // name -> actorId
  const [sending, setSending] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const suggestions = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return actors.filter((a) => a.name.toLowerCase().includes(q)).slice(0, 6);
  }, [mentionQuery, actors]);

  const handleChange = (v: string) => {
    setText(v);
    const caretWord = v.slice(0, taRef.current?.selectionStart ?? v.length).match(/@([\w .-]*)$/);
    setMentionQuery(caretWord ? caretWord[1] : null);
  };

  const pickMention = (a: Actor) => {
    const pos = taRef.current?.selectionStart ?? text.length;
    const before = text.slice(0, pos).replace(/@([\w .-]*)$/, `@${a.name} `);
    setText(before + text.slice(pos));
    setMentions((m) => new Map(m).set(a.name, a.id));
    setMentionQuery(null);
    taRef.current?.focus();
  };

  const send = async () => {
    const content = text.trim();
    if (!content || sending) return;
    const used: string[] = [];
    mentions.forEach((id, name) => {
      if (content.includes(`@${name}`)) used.push(id);
    });
    setSending(true);
    try {
      await onSend(content, used);
      setText("");
      setMentions(new Map());
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="relative min-w-0 border-t p-3">
      {suggestions.length > 0 && (
        <div className="absolute bottom-full left-3 right-3 z-10 mb-1 rounded-md border bg-popover shadow-md">
          {suggestions.map((a) => (
            <button
              key={a.id}
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent"
              onClick={() => pickMention(a)}
              data-testid={`mention-option-${a.id}`}
            >
              <ActorChip actor={a} />
            </button>
          ))}
        </div>
      )}
      <div className="flex min-w-0 items-end gap-2">
        <Textarea
          ref={taRef}
          value={text}
          onChange={(e) => handleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && suggestions.length === 0) {
              e.preventDefault();
              void send();
            }
          }}
          placeholder={disabled ? "Join this channel to post" : "Message… use @ to mention a teammate or agent"}
          disabled={disabled || sending}
          className="min-h-[44px] max-h-40 min-w-0 flex-1 resize-none"
          data-testid="input-commons-message"
        />
        <Button onClick={() => void send()} disabled={disabled || sending || !text.trim()} size="icon" data-testid="button-send-message">
          <Send className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------
function Workspace({ actors, me }: { actors: Actor[]; me: any }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const isMobile = useIsMobile();
  // Deep-link support (Task #612): notifications navigate to /commons?c=<id>.
  const [selectedId, setSelectedId] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get("c"),
  );
  const [newChannelOpen, setNewChannelOpen] = useState(false);
  const [newDmOpen, setNewDmOpen] = useState(false);
  const [chName, setChName] = useState("");
  const [chVisibility, setChVisibility] = useState<"open" | "private">("open");
  const [pickList, setPickList] = useState<string[]>([]);
  const [pickSearch, setPickSearch] = useState("");
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  useEffect(() => {
    if (!isMobile) setMobileSidebarOpen(false);
  }, [isMobile]);

  const actorById = useMemo(() => new Map(actors.map((a) => [a.id, a])), [actors]);
  const myActorId = me?.id ? `human:${me.id}` : "";

  const { data: convData } = useQuery<{ conversations: Conversation[] }>({
    queryKey: ["/api/commons/conversations"],
  });
  const conversations = convData?.conversations ?? [];
  const channels = conversations.filter((c) => c.type === "channel");
  const dms = conversations.filter((c) => c.type === "dm");
  const selected = conversations.find((c) => c.id === selectedId) ?? null;

  const PAGE_SIZE = 50;
  type MessagesPage = { messages: Message[]; isMember: boolean; hasMore?: boolean };
  const {
    data: msgPages,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery<MessagesPage>({
    queryKey: ["commons-messages", selectedId],
    enabled: !!selectedId,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const qs = pageParam ? `?limit=${PAGE_SIZE}&before=${pageParam}` : `?limit=${PAGE_SIZE}`;
      const res = await apiRequest("GET", `/api/commons/conversations/${selectedId}/messages${qs}`);
      return res.json();
    },
    // Older pages: cursor is the oldest loaded message id.
    getNextPageParam: (last) => (last.hasMore ? last.messages[0]?.id ?? undefined : undefined),
  });
  // pages[0] is the newest page; older pages append. Render oldest → newest.
  const allMessages = useMemo(() => {
    const pages = msgPages?.pages ?? [];
    return [...pages].reverse().flatMap((p) => p.messages);
  }, [msgPages]);
  const isMember = msgPages?.pages?.[0]?.isMember;

  // Autonomous agent proposals (Task #623): loaded per conversation, rendered
  // as cards under the agent's suggestion messages.
  const { data: proposalData } = useQuery<{ proposals: Proposal[] }>({
    queryKey: [`/api/commons/proposals?conversationId=${selectedId}`],
    enabled: !!selectedId,
  });
  const proposalById = useMemo(
    () => new Map((proposalData?.proposals ?? []).map((p) => [p.id, p])),
    [proposalData],
  );
  const setProposalStatus = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: "acknowledged" | "dismissed" }) => {
      const res = await apiRequest("POST", `/api/commons/proposals/${id}/status`, { status });
      return res.json();
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [`/api/commons/proposals?conversationId=${selectedId}`] }),
    onError: (e: Error) => toast({ title: "Could not update proposal", description: e.message, variant: "destructive" }),
  });
  const createArtifact = useMutation({
    mutationFn: async (id: string) => {
      const res = await apiRequest("POST", `/api/commons/proposals/${id}/create-artifact`);
      return res.json();
    },
    onSuccess: (data) => {
      const type = data?.artifactType === "mop" ? "MOP draft" : "support ticket";
      toast({ title: `${type.charAt(0).toUpperCase() + type.slice(1)} created`, description: `The proposal has been turned into a ${type} ready for action.` });
      qc.invalidateQueries({ queryKey: [`/api/commons/proposals?conversationId=${selectedId}`] });
    },
    onError: (e: Error) => toast({ title: "Could not create artifact", description: e.message, variant: "destructive" }),
  });
  const suggestNow = useMutation({
    mutationFn: async (agentKey: string) => {
      const res = await apiRequest("POST", `/api/commons/agents/${agentKey}/suggest-now`);
      return res.json();
    },
    onSuccess: (data) => {
      if (data?.posted) {
        toast({ title: "New suggestions posted", description: "The agent reviewed its domain and posted proposals." });
      } else {
        toast({ title: "No new suggestions", description: data?.reason || "Nothing has changed since the last review." });
      }
      qc.invalidateQueries({ queryKey: [`/api/commons/proposals?conversationId=${selectedId}`] });
    },
    onError: (e: Error) => toast({ title: "Suggestion run failed", description: e.message, variant: "destructive" }),
  });

  const appendMessage = (convId: string, m: Message) => {
    qc.setQueryData<{ pages: MessagesPage[]; pageParams: unknown[] } | undefined>(
      ["commons-messages", convId],
      (old) => {
        if (!old?.pages?.length) return old;
        if (old.pages.some((p) => p.messages.some((x) => x.id === m.id))) return old;
        const pages = old.pages.slice();
        pages[0] = { ...pages[0], messages: [...pages[0].messages, m] };
        return { ...old, pages };
      },
    );
  };

  // Live delivery
  useTicketWebSocket(
    selectedId ? [`commons:conv:${selectedId}`] : [],
    (msg) => {
      if (msg.type === "subscription_revoked" && msg.data?.topic === `commons:conv:${selectedId}`) {
        // We were removed from this conversation — leave it immediately.
        setSelectedId(null);
        qc.invalidateQueries({ queryKey: ["/api/commons/conversations"] });
        return;
      }
      if (msg.type === "commons_message" && msg.data?.conversationId === selectedId) {
        appendMessage(selectedId!, msg.data);
        qc.invalidateQueries({ queryKey: ["/api/commons/conversations"] });
        qc.invalidateQueries({ queryKey: ["/api/commons/unreads"] });
      }
      // Live proposal updates (Task #623): new suggestion batches and
      // acknowledge/dismiss status flips over the same conversation topic.
      if (
        (msg.type === "commons_proposals_changed" && msg.data?.conversationId === selectedId) ||
        (msg.type === "commons_proposal_status" && msg.data?.proposal?.conversationId === selectedId)
      ) {
        qc.invalidateQueries({ queryKey: [`/api/commons/proposals?conversationId=${selectedId}`] });
      }
    },
  );

  const { scrollRef, onScroll, showJump, jumpToLatest } = useScrollBack({
    messageCount: allMessages.length,
    resetKey: selectedId,
    hasNextPage: !!hasNextPage,
    isFetchingNextPage,
    fetchNextPage: () => void fetchNextPage(),
  });

  // Clear unread badges when the conversation is actually on screen — fires
  // on open and again whenever new messages land while it's open.
  useEffect(() => {
    if (!selectedId || !isMember) return;
    apiRequest("POST", `/api/commons/conversations/${selectedId}/read`)
      .then(() => {
        qc.invalidateQueries({ queryKey: ["/api/commons/conversations"] });
        qc.invalidateQueries({ queryKey: ["/api/commons/unreads"] });
      })
      .catch(() => {});
  }, [selectedId, isMember, allMessages.length]);

  const createConv = useMutation({
    mutationFn: async (body: any) => {
      const res = await apiRequest("POST", "/api/commons/conversations", body);
      return res.json();
    },
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ["/api/commons/conversations"] });
      setSelectedId(data.conversation.id);
      setMobileSidebarOpen(false);
      setNewChannelOpen(false);
      setNewDmOpen(false);
      setChName("");
      setPickList([]);
    },
    onError: (e: Error) => toast({ title: "Could not create conversation", description: e.message, variant: "destructive" }),
  });

  const joinChannel = useMutation({
    mutationFn: async (id: string) => apiRequest("POST", `/api/commons/conversations/${id}/join`),
    onSuccess: (_d, id) => {
      qc.invalidateQueries({ queryKey: ["/api/commons/conversations"] });
      qc.invalidateQueries({ queryKey: ["commons-messages", id] });
    },
  });

  const addMembers = useMutation({
    mutationFn: async (ids: string[]) =>
      apiRequest("POST", `/api/commons/conversations/${selectedId}/members`, { actorIds: ids }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["/api/commons/conversations"] });
      qc.invalidateQueries({ queryKey: ["commons-messages", selectedId] });
      setAddMemberOpen(false);
      setPickList([]);
    },
    onError: (e: Error) => toast({ title: "Could not add members", description: e.message, variant: "destructive" }),
  });

  const sendMessage = async (content: string, mentions: string[]) => {
    const res = await apiRequest("POST", `/api/commons/conversations/${selectedId}/messages`, { content, mentions });
    // Append directly (deduped against the WebSocket echo) instead of
    // invalidating — invalidation would refetch every loaded page.
    const data = await res.json().catch(() => null);
    if (data?.message && selectedId) appendMessage(selectedId, data.message);
    qc.invalidateQueries({ queryKey: ["/api/commons/conversations"] });
  };

  const dmTitle = (c: Conversation) =>
    c.members
      .filter((m) => m.actorId !== myActorId)
      .map((m) => actorById.get(m.actorId)?.name ?? m.actorId)
      .join(", ") || "Just you";

  const pickableActors = actors.filter(
    (a) => a.id !== myActorId && a.name.toLowerCase().includes(pickSearch.toLowerCase()),
  );

  const memberIds = new Set(selected?.members.map((m) => m.actorId) ?? []);
  const composerActors = actors.filter((a) => memberIds.has(a.id) && a.id !== myActorId);
  const selectConversation = (id: string) => {
    setSelectedId(id);
    if (isMobile) setMobileSidebarOpen(false);
  };

  const ActorPicker = (
    <div className="space-y-2">
      <div className="relative">
        <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input value={pickSearch} onChange={(e) => setPickSearch(e.target.value)} placeholder="Search people & agents" className="pl-8" data-testid="input-actor-search" />
      </div>
      <ScrollArea className="h-56 rounded border">
        {pickableActors.map((a) => (
          <label key={a.id} className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-accent">
            <input
              type="checkbox"
              checked={pickList.includes(a.id)}
              onChange={(e) =>
                setPickList((l) => (e.target.checked ? [...l, a.id] : l.filter((x) => x !== a.id)))
              }
              data-testid={`checkbox-actor-${a.id}`}
            />
            <ActorChip actor={a} />
          </label>
        ))}
      </ScrollArea>
    </div>
  );

  const renderSidebar = (presentation: "desktop" | "mobile") => {
    const withDialogs = presentation === "mobile" || !isMobile;
    return (
    <div className="flex h-full min-h-0 w-64 max-w-[calc(100vw-2rem)] shrink-0 flex-col border-r bg-muted/30" data-testid="commons-sidebar">
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-xs font-semibold uppercase text-muted-foreground">Channels</span>
          <div className="flex items-center gap-1">
          {withDialogs && <Dialog open={newChannelOpen} onOpenChange={setNewChannelOpen}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="icon" className="h-6 w-6" data-testid="button-new-channel">
                <Plus className="h-4 w-4" />
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Create a channel</DialogTitle>
              </DialogHeader>
              <div className="space-y-3">
                <Input value={chName} onChange={(e) => setChName(e.target.value)} placeholder="channel-name" data-testid="input-channel-name" />
                <Select value={chVisibility} onValueChange={(v) => setChVisibility(v as any)}>
                  <SelectTrigger data-testid="select-channel-visibility">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="open">Open — any staff member can join</SelectItem>
                    <SelectItem value="private">Private — invite only</SelectItem>
                  </SelectContent>
                </Select>
                <div>
                  <p className="mb-1 text-sm text-muted-foreground">Invite teammates & agents (optional)</p>
                  {ActorPicker}
                </div>
                <Button
                  className="w-full"
                  disabled={!chName.trim() || createConv.isPending}
                  onClick={() =>
                    createConv.mutate({ type: "channel", name: chName.trim(), visibility: chVisibility, memberActorIds: pickList })
                  }
                  data-testid="button-create-channel"
                >
                  Create channel
                </Button>
              </div>
            </DialogContent>
          </Dialog>}
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => (presentation === "mobile" ? setMobileSidebarOpen(false) : setSidebarOpen(false))}
              aria-label={presentation === "mobile" ? "Close Commons sidebar" : "Collapse Commons sidebar"}
              data-testid={presentation === "mobile" ? "button-close-commons-sidebar" : "button-collapse-commons-sidebar"}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
        <ScrollArea className="flex-1">
          {channels.map((c) => (
            <button
              key={c.id}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent ${selectedId === c.id ? "bg-accent font-medium" : ""}`}
              onClick={() => selectConversation(c.id)}
              data-testid={`conversation-${c.id}`}
            >
              {c.visibility === "private" ? <Lock className="h-3.5 w-3.5 text-muted-foreground" /> : <Hash className="h-3.5 w-3.5 text-muted-foreground" />}
              <span className={`truncate ${c.unreadCount > 0 && selectedId !== c.id ? "font-semibold" : ""}`}>{c.name}</span>
              {!c.isMember && <Badge variant="outline" className="ml-auto px-1 text-[10px]">preview</Badge>}
              {c.isMember && c.unreadCount > 0 && selectedId !== c.id && (
                <span
                  className={`ml-auto flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none text-white ${c.unreadMentions > 0 ? "bg-red-500" : "bg-muted-foreground/70"}`}
                  data-testid={`unread-${c.id}`}
                >
                  {c.unreadCount > 99 ? "99+" : c.unreadCount}
                </span>
              )}
            </button>
          ))}
          <div className="mt-3 flex items-center justify-between px-3 py-2">
            <span className="text-xs font-semibold uppercase text-muted-foreground">Direct messages</span>
            {withDialogs && <Dialog open={newDmOpen} onOpenChange={setNewDmOpen}>
              <DialogTrigger asChild>
                <Button variant="ghost" size="icon" className="h-6 w-6" data-testid="button-new-dm">
                  <Plus className="h-4 w-4" />
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Start a direct message</DialogTitle>
                </DialogHeader>
                <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">Pick one or more teammates — humans or AI agents.</p>
                  {ActorPicker}
                  <Button
                    className="w-full"
                    disabled={pickList.length === 0 || createConv.isPending}
                    onClick={() => createConv.mutate({ type: "dm", memberActorIds: pickList })}
                    data-testid="button-create-dm"
                  >
                    Start conversation
                  </Button>
                </div>
              </DialogContent>
            </Dialog>}
          </div>
          {dms.map((c) => (
            <button
              key={c.id}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent ${selectedId === c.id ? "bg-accent font-medium" : ""}`}
              onClick={() => selectConversation(c.id)}
              data-testid={`conversation-${c.id}`}
            >
              {c.members.some((m) => m.actorKind === "ai_agent") ? (
                <Bot className="h-3.5 w-3.5 text-violet-500" />
              ) : (
                <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />
              )}
              <span className={`truncate ${c.unreadCount > 0 && selectedId !== c.id ? "font-semibold" : ""}`}>{dmTitle(c)}</span>
              {c.unreadCount > 0 && selectedId !== c.id && (
                <span
                  className="ml-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-semibold leading-none text-white"
                  data-testid={`unread-${c.id}`}
                >
                  {c.unreadCount > 99 ? "99+" : c.unreadCount}
                </span>
              )}
            </button>
          ))}
        </ScrollArea>
      </div>
    );
  };

  return (
    <div
      className="relative flex h-[calc(100dvh-220px)] min-h-[480px] w-full min-w-0 overflow-hidden rounded-lg border md:h-[calc(100vh-180px)]"
      data-testid="commons-workspace"
    >
      {/* Desktop sidebar */}
      <div
        className={`hidden h-full min-h-0 shrink-0 transition-[margin,opacity] duration-200 md:flex ${
          sidebarOpen ? "ml-0" : "-ml-64 pointer-events-none opacity-0"
        }`}
        aria-hidden={!sidebarOpen}
      >
        {renderSidebar("desktop")}
      </div>

      {/* Mobile sidebar drawer */}
      {mobileSidebarOpen && (
        <div className="absolute inset-0 z-20 flex md:hidden" data-testid="commons-mobile-drawer">
          <button
            type="button"
            className="absolute inset-0 cursor-default bg-black/40"
            onClick={() => setMobileSidebarOpen(false)}
            aria-label="Close Commons sidebar"
            data-testid="button-commons-sidebar-backdrop"
          />
          <div className="relative z-10 h-full max-w-[calc(100%-2rem)] shadow-xl">
            {renderSidebar("mobile")}
          </div>
        </div>
      )}

      {/* Conversation pane */}
      <div className="flex min-w-0 flex-1 flex-col" data-testid="commons-conversation-pane">
        {!selected ? (
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex justify-start border-b px-3 py-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => (isMobile ? setMobileSidebarOpen(true) : setSidebarOpen(true))}
                aria-label="Open Commons sidebar"
                data-testid="button-open-commons-sidebar"
              >
                <MessageSquare className="mr-1 h-4 w-4" />
                Browse conversations
              </Button>
            </div>
            <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground">
              <Users className="h-10 w-10" />
              <p>Pick a channel or DM — or create one. AI agents are teammates here too.</p>
            </div>
          </div>
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-2 border-b px-3 py-2 sm:px-4">
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0"
                onClick={() => (isMobile ? setMobileSidebarOpen(true) : setSidebarOpen(true))}
                aria-label="Open Commons sidebar"
                data-testid="button-open-commons-sidebar"
              >
                <MessageSquare className="h-4 w-4" />
              </Button>
              {selected.type === "channel" ? (
                selected.visibility === "private" ? <Lock className="h-4 w-4" /> : <Hash className="h-4 w-4" />
              ) : (
                <MessageSquare className="h-4 w-4" />
              )}
              <span className="min-w-0 max-w-full truncate font-semibold" data-testid="text-conversation-title">
                {selected.type === "channel" ? selected.name : dmTitle(selected)}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{selected.memberCount} members</span>
              <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
                {selected.type === "channel" && selected.createdByActorId?.startsWith("agent:") && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={suggestNow.isPending}
                    onClick={() => suggestNow.mutate(selected.createdByActorId.slice("agent:".length))}
                    data-testid="button-suggest-now"
                  >
                    <Sparkles className="mr-1 h-3.5 w-3.5" />
                    {suggestNow.isPending ? "Reviewing…" : "Suggest now"}
                  </Button>
                )}
                {selected.members.slice(0, 6).map((m) => {
                  const a = actorById.get(m.actorId);
                  return a ? (
                    <span key={m.actorId} title={a.name}>
                      {a.kind === "ai_agent" ? <Bot className="h-4 w-4 text-violet-500" /> : <UserIcon className="h-4 w-4 text-sky-600" />}
                    </span>
                  ) : null;
                })}
                {(isMember ?? selected.isMember) && (
                  <Dialog open={addMemberOpen} onOpenChange={setAddMemberOpen}>
                    <DialogTrigger asChild>
                      <Button variant="outline" size="sm" data-testid="button-add-members">
                        <Plus className="mr-1 h-3.5 w-3.5" /> Add
                      </Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>Add people or agents</DialogTitle>
                      </DialogHeader>
                      {ActorPicker}
                      <Button disabled={pickList.length === 0 || addMembers.isPending} onClick={() => addMembers.mutate(pickList)} data-testid="button-confirm-add-members">
                        Add {pickList.length || ""} member{pickList.length === 1 ? "" : "s"}
                      </Button>
                    </DialogContent>
                  </Dialog>
                )}
              </div>
            </div>
            <div ref={scrollRef} onScroll={onScroll} className="relative min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-4" data-testid="scroll-messages">
              <div className="space-y-3">
                {isFetchingNextPage && (
                  <p className="py-1 text-center text-xs text-muted-foreground" data-testid="text-loading-older">Loading older messages…</p>
                )}
                {!hasNextPage && (msgPages?.pages?.length ?? 0) > 1 && (
                  <p className="py-1 text-center text-xs text-muted-foreground" data-testid="text-history-start">Beginning of conversation</p>
                )}
                {allMessages.map((m) => {
                  const a = actorById.get(m.actorId);
                  return (
                    <div key={m.id} className="flex gap-2" data-testid={`message-${m.id}`}>
                      <div className="mt-0.5">
                        {m.actorKind === "ai_agent" ? (
                          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-violet-100 dark:bg-violet-900/40">
                            <Bot className="h-4 w-4 text-violet-600" />
                          </div>
                        ) : (
                          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-sky-100 dark:bg-sky-900/40">
                            <UserIcon className="h-4 w-4 text-sky-600" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                          <ActorChip actor={a ?? ({ id: m.actorId, kind: m.actorKind, name: m.actorId.split(":").pop() || m.actorId } as Actor)} />
                          <span className="text-[11px] text-muted-foreground">{fmtTime(m.createdAt)}</span>
                        </div>
                        <p className="break-words whitespace-pre-wrap text-sm">{m.content}</p>
                        {m.metadata?.kind === "agent_suggestions" && Array.isArray(m.metadata?.proposalIds) && (
                          <div className="mt-2 max-w-lg space-y-2">
                            {m.metadata.proposalIds
                              .map((pid: string) => proposalById.get(pid))
                              .filter(Boolean)
                              .map((p: Proposal) => (
                                <ProposalCard
                                  key={p.id}
                                  proposal={p}
                                  pending={setProposalStatus.isPending}
                                  creating={createArtifact.isPending}
                                  onSetStatus={(id, status) => setProposalStatus.mutate({ id, status })}
                                  onCreateArtifact={(id) => createArtifact.mutate(id)}
                                />
                              ))}
                          </div>
                        )}
                        {Array.isArray(m.metadata?.toolCalls) && m.metadata.toolCalls.length > 0 && (
                          <div className="mt-1 flex min-w-0 flex-wrap gap-1">
                            {m.metadata.toolCalls.map((t: any, i: number) => (
                              <Badge key={i} variant="outline" className="text-[10px]">
                                <Wrench className="mr-1 h-3 w-3" />
                                <span className="break-all">{t.tool}</span>
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            {showJump && (
              <div className="relative">
                <Button
                  size="sm"
                  variant="secondary"
                  className="absolute bottom-2 right-4 z-10 shadow-md"
                  onClick={jumpToLatest}
                  data-testid="button-jump-latest"
                >
                  <ArrowDown className="mr-1 h-3.5 w-3.5" /> Latest
                </Button>
              </div>
            )}
            {msgPages && isMember === false ? (
              <div className="border-t p-3 text-center">
                <Button onClick={() => joinChannel.mutate(selected.id)} data-testid="button-join-channel">
                  Join #{selected.name}
                </Button>
              </div>
            ) : (
              <Composer actors={composerActors} onSend={sendMessage} />
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Oversight
// ---------------------------------------------------------------------------
const EVENT_TYPE_OPTIONS = [
  { value: "all", label: "All events" },
  { value: "commons_message", label: "Commons messages" },
  { value: "tool_event", label: "AI tool events" },
  { value: "ai_thread", label: "AI conversations" },
  { value: "agent_suggestion", label: "Agent suggestions" },
  { value: "agent_action", label: "Agent actions" },
  { value: "ticket_comment", label: "Ticket comments" },
  { value: "ticket_event", label: "Ticket events" },
  { value: "notification", label: "Notifications" },
  { value: "activity", label: "Other activity" },
];

function EventList({ events, actorById }: { events: CommonsEvent[]; actorById: Map<string, Actor> }) {
  return (
    <div className="space-y-2">
      {events.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No events for this filter.</p>}
      {events.map((e) => (
        <div key={e.id} className="flex items-start gap-2 rounded border px-3 py-2 text-sm" data-testid={`event-${e.id}`}>
          <Badge variant="outline" className="shrink-0 text-[10px]">{e.type.replace(/_/g, " ")}</Badge>
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-2">
              {e.actorId === "system" ? (
                <span className="text-muted-foreground">system</span>
              ) : (
                <ActorChip actor={actorById.get(e.actorId) ?? ({ id: e.actorId, kind: e.actorKind as any, name: e.actorId } as Actor)} />
              )}
              <span className="text-[11px] text-muted-foreground">{fmtTime(e.ts)}</span>
            </div>
            <p className="break-words text-muted-foreground">{e.summary}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function Oversight() {
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("all");
  const [selectedActor, setSelectedActor] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [selectedConvRef, setSelectedConvRef] = useState<string | null>(null);
  const [liveEvents, setLiveEvents] = useState<CommonsEvent[]>([]);
  const qc = useQueryClient();

  const { data: dirData } = useQuery<{ actors: Actor[] }>({
    queryKey: ["/api/commons/oversight/directory"],
  });
  const actors = dirData?.actors ?? [];
  const actorById = useMemo(() => new Map(actors.map((a) => [a.id, a])), [actors]);

  const filteredActors = actors.filter((a) => {
    if (kindFilter === "human" && a.kind !== "human") return false;
    if (kindFilter === "ai_agent" && a.kind !== "ai_agent") return false;
    return a.name.toLowerCase().includes(search.toLowerCase());
  });

  const timelineParams = new URLSearchParams();
  if (typeFilter !== "all") timelineParams.set("types", typeFilter);
  if (fromDate) timelineParams.set("from", new Date(fromDate).toISOString());
  if (toDate) timelineParams.set("to", new Date(toDate + "T23:59:59").toISOString());
  const timelineQs = timelineParams.toString() ? `?${timelineParams}` : "";

  const { data: profileData } = useQuery<{ actor: Actor; capabilities: any }>({
    queryKey: [`/api/commons/oversight/actors/${selectedActor}/profile`],
    enabled: !!selectedActor,
  });
  const { data: timelineData } = useQuery<{ events: CommonsEvent[] }>({
    queryKey: [`/api/commons/oversight/actors/${selectedActor}/timeline${timelineQs}`],
    enabled: !!selectedActor,
  });
  const { data: feedData } = useQuery<{ events: CommonsEvent[] }>({
    queryKey: [`/api/commons/oversight/events${timelineQs}`],
  });
  const { data: convsData } = useQuery<{ conversations: Array<{ ref: string; kind: string; title: string; updatedAt: string | null }> }>({
    queryKey: ["/api/commons/oversight/conversations"],
  });
  type ViewerMsg = { id?: string; actorId: string; actorKind: string; content: string; ts: string | null };
  type ViewerPage = { title: string; kind: string; hasMore?: boolean; messages: ViewerMsg[] };
  const {
    data: viewerPages,
    fetchNextPage: fetchOlderViewer,
    hasNextPage: viewerHasNext,
    isFetchingNextPage: viewerFetchingNext,
  } = useInfiniteQuery<ViewerPage>({
    queryKey: ["oversight-conversation", selectedConvRef],
    enabled: !!selectedConvRef,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const qs = pageParam ? `?limit=100&before=${pageParam}` : `?limit=100`;
      const res = await apiRequest("GET", `/api/commons/oversight/conversations/${selectedConvRef}${qs}`);
      return res.json();
    },
    getNextPageParam: (last) => (last.hasMore ? last.messages[0]?.id ?? undefined : undefined),
  });
  const viewerData = viewerPages?.pages?.[0] ?? null;
  const viewerMessages = useMemo(() => {
    const pages = viewerPages?.pages ?? [];
    return [...pages].reverse().flatMap((p) => p.messages);
  }, [viewerPages]);
  const viewerScroll = useScrollBack({
    messageCount: viewerMessages.length,
    resetKey: selectedConvRef,
    hasNextPage: !!viewerHasNext,
    isFetchingNextPage: viewerFetchingNext,
    fetchNextPage: () => void fetchOlderViewer(),
  });

  // Live tail over the same WebSocket feed.
  useTicketWebSocket(["commons:oversight"], (msg) => {
    if (msg.type === "commons_event" && msg.data) {
      setLiveEvents((prev) => [msg.data, ...prev].slice(0, 50));
      if (selectedConvRef && msg.data.conversationRef === selectedConvRef) {
        qc.invalidateQueries({ queryKey: ["oversight-conversation", selectedConvRef] });
      }
    }
  });

  const allFeed = [...liveEvents.filter((e) => !feedData?.events?.some((x) => x.id === e.id)), ...(feedData?.events ?? [])];

  return (
    <Tabs defaultValue="directory">
      <TabsList>
        <TabsTrigger value="directory" data-testid="tab-directory">Directory</TabsTrigger>
        <TabsTrigger value="conversations" data-testid="tab-conversations">Conversations</TabsTrigger>
        <TabsTrigger value="feed" data-testid="tab-feed">Unified feed</TabsTrigger>
      </TabsList>

      <TabsContent value="directory" className="mt-4">
        <div className="grid gap-4 lg:grid-cols-2">
          <div>
            <div className="mb-3 flex gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search actors" className="pl-8" data-testid="input-directory-search" />
              </div>
              <Select value={kindFilter} onValueChange={setKindFilter}>
                <SelectTrigger className="w-36" data-testid="select-kind-filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All kinds</SelectItem>
                  <SelectItem value="human">Humans</SelectItem>
                  <SelectItem value="ai_agent">AI agents</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <ScrollArea className="h-[520px] rounded border">
              {filteredActors.map((a) => (
                <button
                  key={a.id}
                  onClick={() => setSelectedActor(a.id)}
                  className={`flex w-full items-center gap-3 border-b px-3 py-2 text-left text-sm hover:bg-accent ${selectedActor === a.id ? "bg-accent" : ""}`}
                  data-testid={`directory-actor-${a.id}`}
                >
                  <ActorChip actor={a} size="md" />
                  {a.kind === "human" ? (
                    <span className="text-xs text-muted-foreground">{a.role}{a.enabled === false ? " · disabled" : ""}</span>
                  ) : (
                    <span className="text-xs text-muted-foreground">{a.addressable ? "addressable" : "directory only"}</span>
                  )}
                  <span className="ml-auto shrink-0 text-right text-[11px] text-muted-foreground">
                    {a.stats?.messages ?? 0} msgs · {a.stats?.toolCalls ?? 0} tools · {a.stats?.threads ?? 0} threads
                    <br />
                    {a.stats?.lastActiveAt ? `active ${fmtTime(a.stats.lastActiveAt)}` : "no activity"}
                  </span>
                </button>
              ))}
            </ScrollArea>
          </div>
          <div>
            {!selectedActor ? (
              <Card>
                <CardContent className="flex flex-col items-center gap-2 py-16 text-muted-foreground">
                  <Eye className="h-8 w-8" />
                  <p>Select an actor to see their capability profile and timeline.</p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                <Card>
                  <CardContent className="pt-4">
                    <div className="mb-2 flex items-center justify-between">
                      <ActorChip actor={profileData?.actor} size="md" />
                      <Badge variant="secondary">{profileData?.actor?.kind === "human" ? "Human" : "AI agent"}</Badge>
                    </div>
                    {profileData?.actor?.kind === "human" ? (
                      <div className="grid grid-cols-2 gap-2 text-sm">
                        <div><span className="text-muted-foreground">Role:</span> {profileData.actor.role}</div>
                        <div><span className="text-muted-foreground">Enabled:</span> {profileData.actor.enabled === false ? "No" : "Yes"}</div>
                        <div><span className="text-muted-foreground">Org scope:</span> {profileData.actor.organizationId ?? "—"}</div>
                        <div><span className="text-muted-foreground">Last seen:</span> {fmtTime(profileData.actor.lastSeenAt) || "—"}</div>
                      </div>
                    ) : (
                      <div className="space-y-2 text-sm">
                        <div>
                          <span className="text-muted-foreground">Tool surface:</span>{" "}
                          <Badge variant="outline">{profileData?.capabilities?.surface ?? "—"}</Badge>{" "}
                          <span className="text-muted-foreground">Addressed by:</span>{" "}
                          {(profileData?.capabilities?.allowedRoles ?? []).join(", ") || "—"}
                        </div>
                        <div className="space-y-1">
                          {(profileData?.capabilities?.tools ?? []).map((t: any) => (
                            <div key={t.name} className="flex items-center gap-2 rounded border px-2 py-1">
                              <Wrench className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              <span className="font-mono text-xs">{t.name}</span>
                              <span className="ml-auto flex items-center gap-1">
                                {t.requiresConfirmation && (
                                  <Badge variant="destructive" className="text-[10px]">
                                    <Shield className="mr-0.5 h-3 w-3" /> confirm-gated
                                  </Badge>
                                )}
                                <Badge variant="outline" className="text-[10px]">{t.requiredRoles.join("/")}</Badge>
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
                <div className="flex flex-wrap gap-2">
                  <Select value={typeFilter} onValueChange={setTypeFilter}>
                    <SelectTrigger className="w-48" data-testid="select-type-filter">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EVENT_TYPE_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-40" data-testid="input-from-date" />
                  <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-40" data-testid="input-to-date" />
                </div>
                <ScrollArea className="h-[340px] pr-2">
                  <EventList events={timelineData?.events ?? []} actorById={actorById} />
                </ScrollArea>
              </div>
            )}
          </div>
        </div>
      </TabsContent>

      <TabsContent value="conversations" className="mt-4">
        <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
          <ScrollArea className="h-[560px] rounded border">
            {(convsData?.conversations ?? []).map((c) => (
              <button
                key={c.ref}
                onClick={() => setSelectedConvRef(c.ref)}
                className={`w-full border-b px-3 py-2 text-left text-sm hover:bg-accent ${selectedConvRef === c.ref ? "bg-accent" : ""}`}
                data-testid={`viewer-conv-${c.ref}`}
              >
                <div className="truncate font-medium">{c.title || c.ref}</div>
                <div className="text-xs text-muted-foreground">{c.kind} · {fmtTime(c.updatedAt) || "no activity"}</div>
              </button>
            ))}
          </ScrollArea>
          <div className="rounded border">
            {!viewerData ? (
              <div className="flex h-full min-h-[300px] items-center justify-center text-muted-foreground">
                <p>Select any conversation — channel, DM, agent chat, or ticket.</p>
              </div>
            ) : (
              <>
                <div className="border-b px-4 py-2">
                  <span className="font-semibold">{viewerData.title}</span>{" "}
                  <Badge variant="outline" className="ml-2 text-[10px]">{viewerData.kind}</Badge>
                  <Badge variant="secondary" className="ml-2 text-[10px]">
                    <Activity className="mr-1 h-3 w-3" /> live tail
                  </Badge>
                </div>
                <div
                  ref={viewerScroll.scrollRef}
                  onScroll={viewerScroll.onScroll}
                  className="h-[500px] overflow-y-auto px-4 py-3"
                  data-testid="scroll-viewer-messages"
                >
                  <div className="space-y-3">
                    {viewerFetchingNext && (
                      <p className="py-1 text-center text-xs text-muted-foreground">Loading older messages…</p>
                    )}
                    {!viewerHasNext && (viewerPages?.pages?.length ?? 0) > 1 && (
                      <p className="py-1 text-center text-xs text-muted-foreground">Beginning of conversation</p>
                    )}
                    {viewerMessages.map((m, i) => (
                      <div key={m.id ?? i} className="flex gap-2">
                        {m.actorKind === "ai_agent" ? (
                          <Bot className="mt-0.5 h-4 w-4 shrink-0 text-violet-500" />
                        ) : (
                          <UserIcon className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-baseline gap-2">
                            <span className="text-xs font-medium">
                              {actorById.get(m.actorId)?.name ?? m.actorId}
                            </span>
                            <span className="text-[11px] text-muted-foreground">{fmtTime(m.ts)}</span>
                          </div>
                          <p className="whitespace-pre-wrap text-sm text-muted-foreground">{m.content}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                {viewerScroll.showJump && (
                  <div className="relative">
                    <Button
                      size="sm"
                      variant="secondary"
                      className="absolute bottom-2 right-4 z-10 shadow-md"
                      onClick={viewerScroll.jumpToLatest}
                      data-testid="button-viewer-jump-latest"
                    >
                      <ArrowDown className="mr-1 h-3.5 w-3.5" /> Latest
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </TabsContent>

      <TabsContent value="feed" className="mt-4">
        <div className="mb-3 flex flex-wrap gap-2">
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-48" data-testid="select-feed-type-filter">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EVENT_TYPE_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="w-40" />
          <Input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="w-40" />
          <Badge variant="secondary" className="self-center">
            <Activity className="mr-1 h-3 w-3" /> live
          </Badge>
        </div>
        <ScrollArea className="h-[520px] pr-2">
          <EventList events={allFeed} actorById={actorById} />
        </ScrollArea>
      </TabsContent>
    </Tabs>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------
export default function CommonsPage() {
  const { data: me } = useQuery<any>({ queryKey: ["/api/auth/user"] });
  const { data: actorData } = useQuery<{ actors: Actor[] }>({
    queryKey: ["/api/commons/actors"],
  });
  const actors = actorData?.actors ?? [];
  const isAdmin = me?.role === "admin" || me?.role === "owner";

  return (
    <div className="container mx-auto max-w-7xl p-4">
      <div className="mb-4">
        <h1 className="flex items-center gap-2 text-2xl font-bold" data-testid="text-commons-title">
          <Users className="h-6 w-6" /> Commons
        </h1>
        <p className="text-sm text-muted-foreground">
          The shared workspace where humans and AI agents work as teammates — one identity, one audit trail.
        </p>
      </div>
      {isAdmin ? (
        <Tabs defaultValue="workspace">
          <TabsList>
            <TabsTrigger value="workspace" data-testid="tab-workspace">Workspace</TabsTrigger>
            <TabsTrigger value="oversight" data-testid="tab-oversight">Oversight</TabsTrigger>
          </TabsList>
          <TabsContent value="workspace" className="mt-4">
            <Workspace actors={actors} me={me} />
          </TabsContent>
          <TabsContent value="oversight" className="mt-4">
            <Oversight />
          </TabsContent>
        </Tabs>
      ) : (
        <Workspace actors={actors} me={me} />
      )}
    </div>
  );
}
