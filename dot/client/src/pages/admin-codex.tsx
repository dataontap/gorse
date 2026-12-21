import { useState, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useToast } from "@/hooks/use-toast";
import type { User } from "@shared/schema";
import {
  ArrowLeft,
  RefreshCw,
  Search,
  ChevronRight,
  ChevronDown,
  Component as ComponentIcon,
  Database,
  Plug,
  Server,
  KeyRound,
  Zap,
  ExternalLink,
  Loader2,
} from "lucide-react";
import type { CodexIndexEntry, CodexKind } from "@shared/schema";

interface CodexListResponse {
  data: CodexIndexEntry[];
  meta: { total: number; limit: number; offset: number };
}

interface CodexStatusResponse {
  lastRunAt: string | null;
  stats: Record<string, number> | null;
  counts: Record<string, number>;
}

interface RefreshResponse {
  success: boolean;
  generatedAt: string;
  stats: Record<string, number>;
  durationMs: number;
}

const TABS: Array<{ kind: CodexKind; label: string; icon: any; description: string }> = [
  { kind: "component", label: "Components", icon: ComponentIcon, description: "React components and pages with their exports, props, and where-used." },
  { kind: "schema", label: "Schema", icon: Database, description: "Drizzle pgTable definitions with columns and foreign keys." },
  { kind: "api", label: "API", icon: Server, description: "Express routes — method, path, file, auth requirement." },
  { kind: "mcp", label: "MCP & Integrations", icon: Plug, description: "MCP tools/resources plus configured external integrations." },
  { kind: "env", label: "Env Vars", icon: KeyRound, description: "Every process.env reference and where it's used." },
];

export default function AdminCodex() {
  const { data: user } = useQuery<User>({ queryKey: ["/api/auth/user"], retry: false });
  const { toast } = useToast();
  const [activeKind, setActiveKind] = useState<CodexKind>("component");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const isOwner = user?.role === "owner";

  const statusQuery = useQuery<CodexStatusResponse>({
    queryKey: ["/api/admin/codex/status"],
    refetchInterval: 30_000,
  });

  // For MCP tab we want both 'mcp' and 'integration' kinds
  const listKinds: CodexKind[] = activeKind === "mcp" ? ["mcp", "integration"] : [activeKind];

  const listQuery = useQuery<CodexListResponse>({
    queryKey: ["/api/admin/codex", { kind: activeKind, q: search }],
    queryFn: async () => {
      const params = new URLSearchParams();
      params.set("limit", "500");
      if (search.trim()) params.set("q", search.trim());
      // For mcp tab fetch both kinds in two requests; otherwise filter by kind.
      if (activeKind === "mcp") {
        const [mcpRes, intRes] = await Promise.all([
          fetch(`/api/admin/codex?kind=mcp&${params.toString()}`, { credentials: "include" }),
          fetch(`/api/admin/codex?kind=integration&${params.toString()}`, { credentials: "include" }),
        ]);
        if (!mcpRes.ok) throw new Error(`MCP fetch failed: ${mcpRes.status}`);
        if (!intRes.ok) throw new Error(`Integration fetch failed: ${intRes.status}`);
        const mcp = await mcpRes.json();
        const integ = await intRes.json();
        return {
          data: [...mcp.data, ...integ.data],
          meta: { total: mcp.meta.total + integ.meta.total, limit: 500, offset: 0 },
        };
      }
      params.set("kind", activeKind);
      const res = await fetch(`/api/admin/codex?${params.toString()}`, { credentials: "include" });
      if (!res.ok) throw new Error(`Fetch failed: ${res.status}`);
      return res.json();
    },
  });

  const refreshMutation = useMutation<RefreshResponse>({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/codex/refresh");
      return res.json();
    },
    onSuccess: (result) => {
      toast({
        title: "Codex regenerated",
        description: `${result.stats.total} entries indexed in ${(result.durationMs / 1000).toFixed(1)}s`,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/codex/status"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/codex"] });
    },
    onError: (err: any) => {
      toast({
        title: "Refresh failed",
        description: err?.message || "Unable to regenerate codex",
        variant: "destructive",
      });
    },
  });

  const filteredEntries = useMemo(() => {
    return listQuery.data?.data || [];
  }, [listQuery.data]);

  const toggleExpand = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const lastRun = statusQuery.data?.lastRunAt
    ? new Date(statusQuery.data.lastRunAt).toLocaleString()
    : "never";

  return (
    <div className="container mx-auto py-8 px-4 max-w-7xl" data-testid="page-admin-codex">
      <div className="flex items-center gap-3 mb-2">
        <Link href="/admin">
          <Button variant="ghost" size="sm" data-testid="button-back-admin">
            <ArrowLeft className="h-4 w-4 mr-1" />
            Back to Admin
          </Button>
        </Link>
      </div>

      <div className="flex items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2">
            <Zap className="h-8 w-8 text-amber-500" />
            Developer Codex
          </h1>
          <p className="text-muted-foreground mt-1 max-w-3xl">
            The platform's internal pattern catalog. Search for existing components,
            tables, routes, MCP tools, integrations, and env vars before building
            something new — and let the AI Assistant query it via the{" "}
            <code className="text-xs bg-muted px-1 py-0.5 rounded">codex_search</code>{" "}
            tool.
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <Button
            onClick={() => refreshMutation.mutate()}
            disabled={!isOwner || refreshMutation.isPending}
            data-testid="button-refresh-codex"
          >
            {refreshMutation.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4 mr-2" />
            )}
            Refresh Now
          </Button>
          <p className="text-xs text-muted-foreground">
            Last run: <span data-testid="text-last-run">{lastRun}</span>
            {!isOwner && <span className="ml-1">(owner only)</span>}
          </p>
        </div>
      </div>

      {statusQuery.data?.counts && (
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mb-6">
          <StatCard label="Components" count={statusQuery.data.counts.component || 0} icon={ComponentIcon} />
          <StatCard label="Schema" count={statusQuery.data.counts.schema || 0} icon={Database} />
          <StatCard label="API Routes" count={statusQuery.data.counts.api || 0} icon={Server} />
          <StatCard label="MCP Tools" count={statusQuery.data.counts.mcp || 0} icon={Plug} />
          <StatCard label="Integrations" count={statusQuery.data.counts.integration || 0} icon={ExternalLink} />
          <StatCard label="Env Vars" count={statusQuery.data.counts.env || 0} icon={KeyRound} />
        </div>
      )}

      <Tabs value={activeKind} onValueChange={(v) => { setActiveKind(v as CodexKind); setExpanded(new Set()); }}>
        <TabsList className="mb-4 flex h-auto w-full flex-wrap gap-2 p-1">
          {TABS.map((t) => (
            <TabsTrigger
              key={t.kind}
              value={t.kind}
              data-testid={`tab-${t.kind}`}
              className="flex-1 min-w-[9rem] justify-center whitespace-normal px-3 py-2 text-center"
            >
              <t.icon className="h-4 w-4 mr-2 shrink-0" />
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>

        {TABS.map((t) => (
          <TabsContent key={t.kind} value={t.kind}>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <t.icon className="h-5 w-5" />
                  {t.label}
                </CardTitle>
                <p className="text-sm text-muted-foreground">{t.description}</p>
                <div className="relative mt-3">
                  <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    placeholder={`Search ${t.label.toLowerCase()}…`}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="pl-9"
                    data-testid={`input-search-${t.kind}`}
                  />
                </div>
              </CardHeader>
              <CardContent>
                {listQuery.isLoading ? (
                  <div className="space-y-2">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Skeleton key={i} className="h-14 w-full" />
                    ))}
                  </div>
                ) : filteredEntries.length === 0 ? (
                  <div className="py-12 text-center text-muted-foreground" data-testid={`empty-${t.kind}`}>
                    {search.trim()
                      ? `No matches for "${search}". Try a broader query.`
                      : statusQuery.data?.lastRunAt
                        ? "No entries yet for this category."
                        : "Codex has not been generated yet — click Refresh Now."}
                  </div>
                ) : (
                  <div className="space-y-2" data-testid={`list-${t.kind}`}>
                    {filteredEntries.map((entry) => (
                      <CodexRow
                        key={`${entry.kind}-${entry.id}`}
                        entry={entry}
                        expanded={expanded.has(entry.id)}
                        onToggle={() => toggleExpand(entry.id)}
                      />
                    ))}
                  </div>
                )}
                <div className="text-xs text-muted-foreground mt-4">
                  Showing {filteredEntries.length} of {listQuery.data?.meta.total ?? filteredEntries.length}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

function StatCard({ label, count, icon: Icon }: { label: string; count: number; icon: any }) {
  return (
    <div className="rounded-lg border bg-card px-4 py-3 flex items-center gap-3" data-testid={`stat-${label}`}>
      <Icon className="h-5 w-5 text-muted-foreground shrink-0" />
      <div>
        <div className="text-2xl font-bold leading-none">{count}</div>
        <div className="text-xs text-muted-foreground mt-1">{label}</div>
      </div>
    </div>
  );
}

function CodexRow({
  entry,
  expanded,
  onToggle,
}: {
  entry: CodexIndexEntry;
  expanded: boolean;
  onToggle: () => void;
}) {
  const payload = (entry.payload || {}) as Record<string, any>;
  return (
    <Collapsible open={expanded} onOpenChange={onToggle}>
      <CollapsibleTrigger asChild>
        <button
          className="w-full flex items-start gap-3 text-left p-3 rounded-md border hover:bg-accent/50 transition-colors"
          data-testid={`row-${entry.kind}-${entry.name}`}
        >
          {expanded ? (
            <ChevronDown className="h-4 w-4 mt-1 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 mt-1 shrink-0 text-muted-foreground" />
          )}
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-sm font-medium truncate">{entry.name}</span>
              {entry.kind === "component" && payload.kind === "page" && (
                <Badge variant="secondary" className="text-xs">page</Badge>
              )}
              {entry.kind === "api" && payload.method && (
                <Badge variant="outline" className="text-xs font-mono">{payload.method}</Badge>
              )}
              {entry.kind === "api" && payload.authLabel && payload.authLabel !== "public" && (
                <Badge variant="default" className="text-xs">{payload.authLabel}</Badge>
              )}
              {entry.kind === "mcp" && payload.type && (
                <Badge variant="secondary" className="text-xs">{payload.type}</Badge>
              )}
              {entry.kind === "integration" && (
                <Badge variant={payload.reachable ? "default" : "destructive"} className="text-xs">
                  {payload.reachable ? "configured" : "missing env"}
                </Badge>
              )}
              {entry.kind === "env" && (
                <Badge variant={payload.present ? "default" : "outline"} className="text-xs">
                  {payload.present ? "set" : "unset"}
                </Badge>
              )}
            </div>
            <div className="text-xs text-muted-foreground font-mono truncate mt-0.5">{entry.path}</div>
          </div>
          <div className="text-xs text-muted-foreground shrink-0">
            {entry.kind === "schema" && payload.columnCount != null && `${payload.columnCount} cols`}
            {entry.kind === "component" && payload.usageCount != null && `${payload.usageCount} usages`}
            {entry.kind === "env" && payload.usageCount != null && `${payload.usageCount} files`}
          </div>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="ml-7 mt-2 mb-3 p-3 rounded-md bg-muted/50 text-sm space-y-2">
          {entry.kind === "component" && (
            <ComponentDetails payload={payload} />
          )}
          {entry.kind === "schema" && <SchemaDetails payload={payload} />}
          {entry.kind === "api" && <ApiDetails payload={payload} />}
          {entry.kind === "mcp" && <McpDetails payload={payload} />}
          {entry.kind === "integration" && <IntegrationDetails payload={payload} />}
          {entry.kind === "env" && <EnvDetails payload={payload} />}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ComponentDetails({ payload }: { payload: any }) {
  return (
    <>
      {payload.exports?.length > 0 && (
        <KeyVal label="Exports" value={payload.exports.join(", ")} mono />
      )}
      {payload.props?.length > 0 && (
        <KeyVal label="Props" value={payload.props.join(", ")} mono />
      )}
      <WhereUsed list={payload.whereUsed || []} />
    </>
  );
}

function SchemaDetails({ payload }: { payload: any }) {
  return (
    <>
      <KeyVal label="Var name" value={payload.varName} mono />
      <KeyVal label="Columns" value={payload.columns?.join(", ") || "—"} mono />
      {payload.foreignKeys?.length > 0 && (
        <KeyVal label="FK targets" value={payload.foreignKeys.join(", ")} mono />
      )}
      <WhereUsed list={payload.whereUsed || []} />
    </>
  );
}

function ApiDetails({ payload }: { payload: any }) {
  return (
    <>
      <KeyVal label="Method" value={payload.method} mono />
      <KeyVal label="Route" value={payload.route} mono />
      <KeyVal label="Auth" value={payload.auth?.length ? payload.auth.join(", ") : "public"} mono />
    </>
  );
}

function McpDetails({ payload }: { payload: any }) {
  return (
    <>
      <KeyVal label="Type" value={payload.type} />
      {payload.description && <KeyVal label="Description" value={payload.description} />}
    </>
  );
}

function IntegrationDetails({ payload }: { payload: any }) {
  return (
    <>
      {payload.baseUrl && <KeyVal label="Base URL" value={payload.baseUrl} mono />}
      <KeyVal label="Env vars" value={payload.envVars?.join(", ") || "—"} mono />
      <KeyVal label="Source" value={payload.source} mono />
      <KeyVal label="Status" value={payload.reachable ? "Configured (env present)" : "Missing required env vars"} />
    </>
  );
}

function EnvDetails({ payload }: { payload: any }) {
  return (
    <>
      <KeyVal label="Status" value={payload.present ? "Set in environment" : "Not set"} />
      <WhereUsed list={payload.whereUsed || []} />
    </>
  );
}

function KeyVal({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex gap-2">
      <span className="text-xs font-medium text-muted-foreground w-24 shrink-0">{label}:</span>
      <span className={`text-xs ${mono ? "font-mono" : ""} break-all`}>{value}</span>
    </div>
  );
}

function WhereUsed({ list }: { list: string[] }) {
  if (!list || list.length === 0) {
    return <KeyVal label="Where used" value="No references found" />;
  }
  return (
    <div>
      <div className="text-xs font-medium text-muted-foreground mb-1">Where used ({list.length}):</div>
      <ul className="text-xs font-mono space-y-0.5 max-h-48 overflow-y-auto">
        {list.map((p) => (
          <li key={p} className="truncate text-muted-foreground">{p}</li>
        ))}
      </ul>
    </div>
  );
}
