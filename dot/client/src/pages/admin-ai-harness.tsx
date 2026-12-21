import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ArrowLeft,
  Bot,
  Plus,
  Trash2,
  Pencil,
  Check,
  X,
  MessageSquare,
  Brain,
  Shield,
  Activity,
  ExternalLink,
  Network,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { ScopedAgentChat } from "@/components/ScopedAgentChat";

// Org-wide AI Harness (Task #635). QM-style agent workspace for the
// organization: named concurrent chat sessions, per-user scoped memory,
// an org security posture, the agent directory, and recent harness audit
// activity. Server: /api/agents/harness (Owner/Admin gated).

const API = "/api/agents/harness";

interface HarnessSession {
  id: string;
  title: string;
  updatedAt: string | null;
  messageCount: number;
}

interface MemoryNote {
  id: string;
  content: string;
  updatedAt: string | null;
}

interface PostureInfo {
  posture: string;
  postures: Array<{ value: string; label: string; description: string; available: boolean }>;
  hardDeniedTools: string[];
}

interface DirectoryData {
  scopedAgents: Array<{
    key: string;
    name: string;
    surface: string;
    href: string;
    access: string;
    description: string;
  }>;
  catalogAgents: Array<{
    id: string;
    name: string;
    provider: string;
    modelId: string;
    isActive: boolean;
    mcpConnectionStatus: string | null;
  }>;
}

interface ActivityEntry {
  id: string;
  action: string;
  category: string;
  description: string | null;
  createdAt: string | null;
}

function fmtTime(ts: string | null): string {
  if (!ts) return "";
  try {
    return new Date(ts.replace(" ", "T") + (ts.includes("Z") || ts.includes("+") ? "" : "Z")).toLocaleString();
  } catch {
    return ts;
  }
}

export default function AdminAiHarness() {
  const { toast } = useToast();
  const { data: authUser } = useQuery<{ role?: string | null }>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });
  const isOwner = authUser?.role === "owner";

  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [newNote, setNewNote] = useState("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editNoteValue, setEditNoteValue] = useState("");

  const { data: sessionsData, isLoading: sessionsLoading } = useQuery<{ sessions: HarnessSession[] }>({
    queryKey: [`${API}/sessions`],
  });
  const { data: memoryData } = useQuery<{ notes: MemoryNote[] }>({ queryKey: [`${API}/memory`] });
  const { data: postureData } = useQuery<PostureInfo>({ queryKey: [`${API}/posture`] });
  const { data: directory } = useQuery<DirectoryData>({ queryKey: [`${API}/directory`] });
  const { data: activityData } = useQuery<{ activity: ActivityEntry[] }>({
    queryKey: [`${API}/activity`],
    refetchInterval: 30000,
  });

  const sessions = sessionsData?.sessions || [];
  const selectedId = activeSessionId && sessions.some((s) => s.id === activeSessionId)
    ? activeSessionId
    : sessions[0]?.id || null;

  const createSession = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `${API}/sessions`, { title: `Session ${sessions.length + 1}` });
      return res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: [`${API}/sessions`] });
      if (data?.session?.id) setActiveSessionId(data.session.id);
    },
    onError: (e: any) => toast({ title: "Could not create session", description: String(e?.message || e), variant: "destructive" }),
  });

  const renameSession = useMutation({
    mutationFn: async ({ id, title }: { id: string; title: string }) =>
      apiRequest("PATCH", `${API}/sessions/${id}`, { title }),
    onSuccess: () => {
      setRenamingId(null);
      queryClient.invalidateQueries({ queryKey: [`${API}/sessions`] });
    },
    onError: () => toast({ title: "Rename failed", variant: "destructive" }),
  });

  const deleteSession = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `${API}/sessions/${id}`),
    onSuccess: (_d, id) => {
      if (activeSessionId === id) setActiveSessionId(null);
      queryClient.invalidateQueries({ queryKey: [`${API}/sessions`] });
    },
    onError: () => toast({ title: "Delete failed", variant: "destructive" }),
  });

  const addNote = useMutation({
    mutationFn: async (content: string) => apiRequest("POST", `${API}/memory`, { content }),
    onSuccess: () => {
      setNewNote("");
      queryClient.invalidateQueries({ queryKey: [`${API}/memory`] });
    },
    onError: (e: any) => toast({ title: "Could not save note", description: String(e?.message || e), variant: "destructive" }),
  });

  const updateNote = useMutation({
    mutationFn: async ({ id, content }: { id: string; content: string }) =>
      apiRequest("PATCH", `${API}/memory/${id}`, { content }),
    onSuccess: () => {
      setEditingNoteId(null);
      queryClient.invalidateQueries({ queryKey: [`${API}/memory`] });
    },
    onError: () => toast({ title: "Update failed", variant: "destructive" }),
  });

  const deleteNote = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `${API}/memory/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [`${API}/memory`] }),
    onError: () => toast({ title: "Delete failed", variant: "destructive" }),
  });

  const setPosture = useMutation({
    mutationFn: async (posture: string) => apiRequest("PUT", `${API}/posture`, { posture }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [`${API}/posture`] });
      toast({ title: "Security posture updated" });
    },
    onError: (e: any) => toast({ title: "Could not change posture", description: String(e?.message || e), variant: "destructive" }),
  });

  return (
    <div className="container mx-auto px-4 py-6 max-w-7xl" data-testid="page-ai-harness">
      <div className="flex items-center gap-3 mb-6">
        <Link href="/admin">
          <Button variant="ghost" size="icon" data-testid="button-back-admin">
            <ArrowLeft className="h-5 w-5" />
          </Button>
        </Link>
        <div className="p-2 bg-violet-100 dark:bg-violet-900/40 rounded-lg text-violet-600 dark:text-violet-400">
          <Bot className="h-6 w-6" />
        </div>
        <div className="flex-1">
          <h1 className="text-2xl font-bold">AI Harness</h1>
          <p className="text-sm text-muted-foreground">
            Org-wide agent workspace — concurrent sessions, scoped memory, security posture & agent directory
          </p>
        </div>
        <Badge variant="secondary" data-testid="badge-posture">
          <Shield className="h-3 w-3 mr-1" />
          Posture: {postureData?.posture || "…"}
        </Badge>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: sessions + chat */}
        <div className="lg:col-span-2 space-y-4">
          <Card data-testid="card-harness-sessions">
            <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <MessageSquare className="h-4 w-4" /> Sessions
                </CardTitle>
                <CardDescription>Named, persistent chat sessions — start, resume, rename, delete</CardDescription>
              </div>
              <Button
                size="sm"
                onClick={() => createSession.mutate()}
                disabled={createSession.isPending}
                data-testid="button-new-session"
              >
                <Plus className="h-4 w-4 mr-1" /> New session
              </Button>
            </CardHeader>
            <CardContent>
              {sessionsLoading ? (
                <Skeleton className="h-10 w-full" />
              ) : sessions.length === 0 ? (
                <p className="text-sm text-muted-foreground py-2">
                  No sessions yet — create one to start chatting with the org-wide harness agent.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {sessions.map((s) => (
                    <div
                      key={s.id}
                      className={`flex items-center gap-1 rounded-lg border px-2 py-1 ${
                        s.id === selectedId ? "border-violet-500 bg-violet-50 dark:bg-violet-950/30" : "border-border"
                      }`}
                      data-testid={`session-${s.id}`}
                    >
                      {renamingId === s.id ? (
                        <>
                          <Input
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            className="h-7 w-40 text-xs"
                            autoFocus
                            data-testid="input-rename-session"
                          />
                          <Button size="icon" variant="ghost" className="h-6 w-6"
                            onClick={() => renameSession.mutate({ id: s.id, title: renameValue })}>
                            <Check className="h-3 w-3" />
                          </Button>
                          <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setRenamingId(null)}>
                            <X className="h-3 w-3" />
                          </Button>
                        </>
                      ) : (
                        <>
                          <button
                            className="text-xs font-medium px-1 py-0.5"
                            onClick={() => setActiveSessionId(s.id)}
                            data-testid={`button-select-session-${s.id}`}
                          >
                            {s.title}
                            <span className="ml-1 text-muted-foreground">({s.messageCount})</span>
                          </button>
                          <Button size="icon" variant="ghost" className="h-6 w-6"
                            onClick={() => { setRenamingId(s.id); setRenameValue(s.title); }}
                            data-testid={`button-rename-session-${s.id}`}>
                            <Pencil className="h-3 w-3" />
                          </Button>
                          <Button size="icon" variant="ghost" className="h-6 w-6 text-red-500"
                            onClick={() => { if (confirm(`Delete session "${s.title}"?`)) deleteSession.mutate(s.id); }}
                            data-testid={`button-delete-session-${s.id}`}>
                            <Trash2 className="h-3 w-3" />
                          </Button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {selectedId ? (
            <ScopedAgentChat
              key={selectedId}
              apiBase={`${API}/sessions/${selectedId}`}
              title="AI Harness — Org-wide Agent"
              subtitle="Reads across the whole org · writes always confirmed · destructive ops hard-denied"
              badge="Harness"
              icon={<Network className="h-4 w-4" />}
              placeholder="Ask anything about the org — network, billing, brands, support…"
              testIdPrefix="harness-agent"
              invalidateKeys={[`${API}/memory`, `${API}/activity`]}
            />
          ) : (
            <Card>
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                Create a session above to start chatting.
              </CardContent>
            </Card>
          )}

          {/* Agent directory */}
          <Card data-testid="card-agent-directory">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Bot className="h-4 w-4" /> Agent Directory
              </CardTitle>
              <CardDescription>All page-scoped agents and the AI agent catalog</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {(directory?.scopedAgents || []).map((a) => (
                  <div key={a.key} className="border rounded-lg p-3 flex flex-col gap-1" data-testid={`agent-card-${a.key}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">{a.name}</span>
                      <Badge variant="outline" className="text-[10px]">{a.surface}</Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">{a.description}</p>
                    <div className="flex items-center justify-between mt-1">
                      <span className="text-[10px] text-muted-foreground">{a.access}</span>
                      <Link href={a.href}>
                        <Button variant="ghost" size="sm" className="h-6 text-xs px-2">
                          Open <ExternalLink className="h-3 w-3 ml-1" />
                        </Button>
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
              {!!directory?.catalogAgents?.length && (
                <div>
                  <p className="text-xs font-medium text-muted-foreground mb-1">AI agent catalog</p>
                  <div className="flex flex-wrap gap-1.5">
                    {directory.catalogAgents.map((a) => (
                      <Badge
                        key={a.id}
                        variant={a.isActive ? "secondary" : "outline"}
                        className="text-[10px]"
                        data-testid={`catalog-agent-${a.modelId}`}
                      >
                        {a.name} · {a.provider}{a.isActive ? "" : " · inactive"}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right column: posture, memory, activity */}
        <div className="space-y-4">
          <Card data-testid="card-security-posture">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Shield className="h-4 w-4" /> Security Posture
              </CardTitle>
              <CardDescription>
                Org-level control{isOwner ? " (you can change it)" : " (Owner-only to change)"}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {(postureData?.postures || []).map((p) => (
                <div
                  key={p.value}
                  className={`border rounded-lg p-2.5 ${
                    postureData?.posture === p.value ? "border-violet-500 bg-violet-50 dark:bg-violet-950/30" : ""
                  } ${!p.available ? "opacity-50" : ""}`}
                  data-testid={`posture-option-${p.value}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">{p.label}</span>
                    <div className="flex items-center gap-2">
                      {postureData?.posture === p.value && <Badge className="text-[10px]">Active</Badge>}
                      {!p.available && <Badge variant="outline" className="text-[10px]">Disabled</Badge>}
                      {isOwner && p.available && postureData?.posture !== p.value && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 text-xs"
                          onClick={() => setPosture.mutate(p.value)}
                          disabled={setPosture.isPending}
                          data-testid={`button-set-posture-${p.value}`}
                        >
                          Use
                        </Button>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">{p.description}</p>
                </div>
              ))}
              <p className="text-[11px] text-muted-foreground">
                Destructive operations ({postureData?.hardDeniedTools?.length ?? 0} tools) are hard-denied on the
                harness in every posture.
              </p>
            </CardContent>
          </Card>

          <Card data-testid="card-harness-memory">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Brain className="h-4 w-4" /> Scoped Memory
              </CardTitle>
              <CardDescription>
                Durable notes the harness reads each session. The agent edits them only with your confirmation.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {(memoryData?.notes || []).length === 0 && (
                <p className="text-xs text-muted-foreground">No memory notes yet.</p>
              )}
              {(memoryData?.notes || []).map((n) => (
                <div key={n.id} className="border rounded-lg p-2" data-testid={`memory-note-${n.id}`}>
                  {editingNoteId === n.id ? (
                    <div className="space-y-1">
                      <Textarea
                        value={editNoteValue}
                        onChange={(e) => setEditNoteValue(e.target.value)}
                        className="text-xs min-h-[60px]"
                        data-testid="input-edit-note"
                      />
                      <div className="flex gap-1 justify-end">
                        <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => setEditingNoteId(null)}>
                          Cancel
                        </Button>
                        <Button size="sm" className="h-6 text-xs"
                          onClick={() => updateNote.mutate({ id: n.id, content: editNoteValue })}>
                          Save
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs flex-1">{n.content}</p>
                      <div className="flex gap-0.5 shrink-0">
                        <Button size="icon" variant="ghost" className="h-6 w-6"
                          onClick={() => { setEditingNoteId(n.id); setEditNoteValue(n.content); }}
                          data-testid={`button-edit-note-${n.id}`}>
                          <Pencil className="h-3 w-3" />
                        </Button>
                        <Button size="icon" variant="ghost" className="h-6 w-6 text-red-500"
                          onClick={() => deleteNote.mutate(n.id)}
                          data-testid={`button-delete-note-${n.id}`}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              <div className="flex gap-2 pt-1">
                <Input
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                  placeholder="Add a memory note…"
                  className="h-8 text-xs"
                  data-testid="input-new-note"
                />
                <Button
                  size="sm"
                  className="h-8"
                  onClick={() => newNote.trim() && addNote.mutate(newNote.trim())}
                  disabled={addNote.isPending || !newNote.trim()}
                  data-testid="button-add-note"
                >
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card data-testid="card-harness-activity">
            <CardHeader className="pb-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Activity className="h-4 w-4" /> Recent Harness Activity
              </CardTitle>
              <CardDescription>Your harness tool runs, confirmations & session changes</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1.5 max-h-72 overflow-y-auto">
              {(activityData?.activity || []).length === 0 && (
                <p className="text-xs text-muted-foreground">No harness activity yet.</p>
              )}
              {(activityData?.activity || []).map((a) => (
                <div key={a.id} className="text-xs border-b border-dashed pb-1.5 last:border-0" data-testid={`activity-${a.id}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium truncate">{a.action}</span>
                    <span className="text-[10px] text-muted-foreground shrink-0">{fmtTime(a.createdAt)}</span>
                  </div>
                  {a.description && <p className="text-muted-foreground truncate">{a.description}</p>}
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
