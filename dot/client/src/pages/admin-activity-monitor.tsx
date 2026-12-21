import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { formatDistanceToNow } from "date-fns";
import {
  Activity,
  ArrowLeft,
  ChevronRight,
  Download,
  FileText,
  Layers,
  Loader2,
  ScrollText,
  Search,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  Users,
} from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/avatar";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

type ActivityType = "both" | "plan" | "template";
type ActivityWindow = "today" | "7d" | "30d" | "all";

interface ActivityFeedItem {
  id: string;
  userId: string;
  userName: string | null;
  userEmail: string | null;
  profileImage: string | null;
  action: string;
  type: "plan" | "template";
  title: string | null;
  description: string | null;
  entityId: string | null;
  createdAt: string | null;
}

interface LeaderboardEntry {
  userId: string;
  userName: string | null;
  userEmail: string | null;
  profileImage: string | null;
  planCount: number;
  templateCount: number;
  totalCount: number;
}

interface ActivityStats {
  window: string;
  planCount: number;
  templateCount: number;
  totalCount: number;
  uniqueCreators: number;
  planTrendPct: number;
  templateTrendPct: number;
  totalTrendPct: number;
}

interface FailedLoginEntry {
  id: string;
  reason: string;
  attemptedEmail: string | null;
  ipAddress: string | null;
  location: string | null;
  userAgent: string | null;
  isp: string | null;
  connectionType: string | null;
  createdAt: string;
}

interface CreatorOption {
  userId: string;
  userName: string | null;
  userEmail: string | null;
}

interface DecisionLogEntry {
  id: string;
  actionKind: string;
  targetKind: string;
  targetId: string | null;
  targetLabel: string | null;
  actorUserId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  rationale: string;
  completenessScore: number | null;
  diff: any;
  createdAt: string;
}

const POLL_INTERVAL = 10_000;

function initials(name: string | null, email: string | null) {
  const source = name || email || "?";
  return source
    .split(/[\s@.]/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join("");
}

function TrendBadge({ pct }: { pct: number }) {
  if (pct === 0) {
    return <span className="text-xs text-muted-foreground">No change</span>;
  }
  const positive = pct > 0;
  const Icon = positive ? TrendingUp : TrendingDown;
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs font-medium ${
        positive ? "text-emerald-600" : "text-rose-600"
      }`}
    >
      <Icon className="h-3 w-3" />
      {Math.abs(pct)}% vs prior
    </span>
  );
}

function CompletenessBadge({ score }: { score: number | null }) {
  if (score == null) return <span className="text-xs text-muted-foreground">—</span>;
  const map: Record<number, { label: string; className: string }> = {
    3: {
      label: "Puddle (3)",
      className:
        "bg-blue-100 text-blue-800 border border-blue-300 dark:bg-blue-950 dark:text-blue-200 dark:border-blue-800",
    },
    7: {
      label: "Lake (7)",
      className:
        "bg-teal-100 text-teal-800 border border-teal-300 dark:bg-teal-950 dark:text-teal-200 dark:border-teal-800",
    },
    10: {
      label: "Ocean (10)",
      className:
        "bg-indigo-100 text-indigo-800 border border-indigo-300 dark:bg-indigo-950 dark:text-indigo-200 dark:border-indigo-800",
    },
  };
  const cfg = map[score] || { label: String(score), className: "" };
  return (
    <span className={`inline-flex items-center text-[11px] font-medium px-2 py-0.5 rounded ${cfg.className}`}>
      {cfg.label}
    </span>
  );
}

const ACTION_KIND_LABELS: Record<string, string> = {
  "brand.update": "Brand updated",
  "brand.delete": "Brand deleted",
  "wholesale_contract.update": "Contract updated",
  "wholesale_contract.delete": "Contract deleted",
  "user.role_change": "Role changed",
  "invite.retract": "Invite retracted",
  "mop.approve": "MOP approved",
  "mop.reject": "MOP rejected",
  "ota_push.cancel": "OTA push deleted",
  "ota_flow.delete": "OTA flow deleted",
  "cell_broadcast.delete": "Cell broadcast deleted",
  "promotion.delete": "Promotion deleted",
  "campaign.delete": "Campaign deleted",
  "campaign.transition": "Campaign state changed",
  "plan.delete": "Plan deleted",
  "subscription.snapshot_restore": "Subscription snapshot restored",
};

function actionLabel(kind: string) {
  return ACTION_KIND_LABELS[kind] || kind;
}

export default function AdminActivityMonitor() {
  const [windowSel, setWindowSel] = useState<ActivityWindow>("7d");
  const [type, setType] = useState<ActivityType>("both");
  const [userId, setUserId] = useState<string>("all");
  const [tab, setTab] = useState<string>("activity");

  const feedParams = useMemo(() => {
    const p = new URLSearchParams();
    p.set("type", type);
    if (userId !== "all") p.set("userId", userId);
    p.set("limit", "50");
    return p.toString();
  }, [type, userId]);

  const feedQuery = useQuery<{
    items: ActivityFeedItem[];
    nextCursor: string | null;
    limit: number;
  }>({
    queryKey: ["/api/admin/activity-dashboard/feed", type, userId],
    queryFn: async () => {
      const res = await fetch(`/api/admin/activity-dashboard/feed?${feedParams}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to load feed");
      return res.json();
    },
    refetchInterval: POLL_INTERVAL,
  });

  const [extraItems, setExtraItems] = useState<ActivityFeedItem[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [endReached, setEndReached] = useState(false);

  useEffect(() => {
    setExtraItems([]);
    setEndReached(false);
  }, [type, userId]);

  const baseItems = feedQuery.data?.items || [];
  const allItems = useMemo(() => [...baseItems, ...extraItems], [baseItems, extraItems]);

  const loadMore = async () => {
    const cursor =
      extraItems.length > 0
        ? extraItems[extraItems.length - 1].createdAt
        : feedQuery.data?.nextCursor;
    if (!cursor) {
      setEndReached(true);
      return;
    }
    setLoadingMore(true);
    try {
      const params = new URLSearchParams(feedParams);
      params.set("cursor", String(cursor));
      const res = await fetch(`/api/admin/activity-dashboard/feed?${params.toString()}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to load more");
      const data: {
        items: ActivityFeedItem[];
        nextCursor: string | null;
      } = await res.json();
      setExtraItems((prev) => [...prev, ...data.items]);
      if (!data.nextCursor) setEndReached(true);
    } finally {
      setLoadingMore(false);
    }
  };

  const canLoadMore =
    !endReached &&
    (extraItems.length > 0
      ? Boolean(extraItems[extraItems.length - 1].createdAt)
      : Boolean(feedQuery.data?.nextCursor));

  const statsQuery = useQuery<ActivityStats>({
    queryKey: ["/api/admin/activity-dashboard/stats", windowSel],
    queryFn: async () => {
      const res = await fetch(
        `/api/admin/activity-dashboard/stats?window=${windowSel}`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Failed to load stats");
      return res.json();
    },
    refetchInterval: POLL_INTERVAL,
  });

  const leaderboardQuery = useQuery<LeaderboardEntry[]>({
    queryKey: ["/api/admin/activity-dashboard/leaderboard", windowSel],
    queryFn: async () => {
      const res = await fetch(
        `/api/admin/activity-dashboard/leaderboard?window=${windowSel}&limit=10`,
        { credentials: "include" },
      );
      if (!res.ok) throw new Error("Failed to load leaderboard");
      return res.json();
    },
    refetchInterval: POLL_INTERVAL,
  });

  const failedLoginsQuery = useQuery<{ items: FailedLoginEntry[] }>({
    queryKey: ["/api/admin/activity-dashboard/failed-logins"],
    refetchInterval: 30000,
    queryFn: async () => {
      const res = await fetch("/api/admin/activity-dashboard/failed-logins?limit=25");
      if (!res.ok) throw new Error("Failed to fetch failed logins");
      return res.json();
    },
  });

  const creatorsQuery = useQuery<CreatorOption[]>({
    queryKey: ["/api/admin/activity-dashboard/creators"],
    queryFn: async () => {
      const res = await fetch(`/api/admin/activity-dashboard/creators`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Failed to load creators");
      return res.json();
    },
  });

  const stats = statsQuery.data;

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link href="/admin">
              <Button variant="ghost" size="sm" className="gap-2" data-testid="button-back-admin">
                <ArrowLeft className="h-4 w-4" />
                Admin
              </Button>
            </Link>
            <div>
              <h1 className="text-xl font-semibold flex items-center gap-2">
                <Activity className="h-5 w-5 text-rose-500" />
                Activity Monitor
              </h1>
              <p className="text-xs text-muted-foreground">
                Live creation activity and the decision log behind big admin actions
              </p>
            </div>
          </div>
          {tab === "activity" && (
            <div className="flex items-center gap-2">
              <Label htmlFor="window-select" className="text-xs font-medium">
                Window:
              </Label>
              <Select value={windowSel} onValueChange={(v) => setWindowSel(v as ActivityWindow)}>
                <SelectTrigger
                  id="window-select"
                  className="w-[140px] h-9 text-xs"
                  data-testid="select-window"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="today">Today</SelectItem>
                  <SelectItem value="7d">Last 7 Days</SelectItem>
                  <SelectItem value="30d">Last 30 Days</SelectItem>
                  <SelectItem value="all">All Time</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
      </header>

      <div className="container mx-auto px-4 py-6">
        <Tabs value={tab} onValueChange={setTab} className="space-y-6">
          <TabsList data-testid="tabs-activity-monitor">
            <TabsTrigger value="activity" data-testid="tab-activity">
              <Activity className="h-4 w-4 mr-2" /> Activity
            </TabsTrigger>
            <TabsTrigger value="decision-log" data-testid="tab-decision-log">
              <ScrollText className="h-4 w-4 mr-2" /> Decision Log
            </TabsTrigger>
          </TabsList>

          <TabsContent value="activity" className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <StatCard
                label="Plans Created"
                value={stats?.planCount ?? 0}
                icon={<FileText className="h-4 w-4 text-blue-500" />}
                trendPct={stats?.planTrendPct ?? 0}
                loading={statsQuery.isLoading}
                showTrend={windowSel !== "all"}
              />
              <StatCard
                label="Templates Created"
                value={stats?.templateCount ?? 0}
                icon={<Layers className="h-4 w-4 text-purple-500" />}
                trendPct={stats?.templateTrendPct ?? 0}
                loading={statsQuery.isLoading}
                showTrend={windowSel !== "all"}
              />
              <StatCard
                label="Total Creations"
                value={stats?.totalCount ?? 0}
                icon={<Activity className="h-4 w-4 text-rose-500" />}
                trendPct={stats?.totalTrendPct ?? 0}
                loading={statsQuery.isLoading}
                showTrend={windowSel !== "all"}
              />
              <StatCard
                label="Active Creators"
                value={stats?.uniqueCreators ?? 0}
                icon={<Users className="h-4 w-4 text-emerald-500" />}
                trendPct={0}
                loading={statsQuery.isLoading}
                showTrend={false}
              />
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <Card className="lg:col-span-2" data-testid="card-feed">
                <CardHeader className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Activity className="h-4 w-4 text-rose-500" />
                      Live Activity Feed
                    </CardTitle>
                    <CardDescription>
                      Updates automatically every {POLL_INTERVAL / 1000}s
                    </CardDescription>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select value={type} onValueChange={(v) => setType(v as ActivityType)}>
                      <SelectTrigger className="w-[140px] h-9 text-xs" data-testid="select-type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="both">All activity</SelectItem>
                        <SelectItem value="plan">Plans only</SelectItem>
                        <SelectItem value="template">Templates only</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={userId} onValueChange={setUserId}>
                      <SelectTrigger className="w-[180px] h-9 text-xs" data-testid="select-user">
                        <SelectValue placeholder="All users" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All users</SelectItem>
                        {(creatorsQuery.data || []).map((c) => (
                          <SelectItem key={c.userId} value={c.userId}>
                            {c.userName || c.userEmail || c.userId}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </CardHeader>
                <CardContent>
                  {feedQuery.isLoading ? (
                    <div className="space-y-3">
                      {Array.from({ length: 6 }).map((_, i) => (
                        <Skeleton key={i} className="h-14 w-full" />
                      ))}
                    </div>
                  ) : allItems.length > 0 ? (
                    <div className="space-y-2 max-h-[600px] overflow-y-auto pr-2">
                      {allItems.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-start gap-3 p-3 rounded-lg border bg-card/50 hover:bg-muted/40 transition-colors"
                          data-testid={`feed-item-${item.id}`}
                        >
                          <Avatar className="h-9 w-9">
                            <AvatarImage src={item.profileImage || undefined} />
                            <AvatarFallback className="text-xs">
                              {initials(item.userName, item.userEmail)}
                            </AvatarFallback>
                          </Avatar>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-sm font-medium truncate">
                                {item.userName || item.userEmail || "Unknown"}
                              </span>
                              <Badge
                                variant={item.type === "plan" ? "default" : "secondary"}
                                className="text-[10px] uppercase tracking-wide"
                              >
                                {item.type}
                              </Badge>
                            </div>
                            <p className="text-sm text-muted-foreground truncate">
                              {item.action === "download_fcc_label" ? (
                                <>
                                  Downloaded FCC label{" "}
                                  <span className="text-foreground font-medium">
                                    {item.title || "Untitled"}
                                  </span>
                                </>
                              ) : item.description ? (
                                item.description
                              ) : (
                                <>
                                  Created {item.type}{" "}
                                  <span className="text-foreground font-medium">
                                    {item.title || "Untitled"}
                                  </span>
                                </>
                              )}
                            </p>
                            {item.userEmail && (
                              <p className="text-[11px] text-muted-foreground truncate">
                                {item.userEmail}
                              </p>
                            )}
                          </div>
                          <span className="text-[11px] text-muted-foreground whitespace-nowrap">
                            {item.createdAt
                              ? formatDistanceToNow(new Date(item.createdAt), { addSuffix: true })
                              : "just now"}
                          </span>
                        </div>
                      ))}
                      <div className="flex justify-center pt-2">
                        {canLoadMore ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={loadMore}
                            disabled={loadingMore}
                            data-testid="button-load-more"
                          >
                            {loadingMore ? (
                              <>
                                <Loader2 className="h-3 w-3 mr-2 animate-spin" />
                                Loading...
                              </>
                            ) : (
                              "Load more"
                            )}
                          </Button>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">
                            End of feed
                          </span>
                        )}
                      </div>
                    </div>
                  ) : (
                    <EmptyState message="No recent creation activity yet." />
                  )}
                </CardContent>
              </Card>

              <Card data-testid="card-leaderboard">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <TrendingUp className="h-4 w-4 text-emerald-500" />
                    Top Creators
                  </CardTitle>
                  <CardDescription>
                    Ranked by total creations in selected window
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {leaderboardQuery.isLoading ? (
                    <div className="space-y-3">
                      {Array.from({ length: 5 }).map((_, i) => (
                        <Skeleton key={i} className="h-12 w-full" />
                      ))}
                    </div>
                  ) : leaderboardQuery.data && leaderboardQuery.data.length > 0 ? (
                    <ol className="space-y-2">
                      {leaderboardQuery.data.map((entry, idx) => (
                        <li
                          key={entry.userId}
                          className="flex items-center gap-3 p-2 rounded-md border bg-card/40"
                          data-testid={`leaderboard-row-${entry.userId}`}
                        >
                          <span className="text-xs font-bold w-6 text-center text-muted-foreground">
                            #{idx + 1}
                          </span>
                          <Avatar className="h-8 w-8">
                            <AvatarImage src={entry.profileImage || undefined} />
                            <AvatarFallback className="text-xs">
                              {initials(entry.userName, entry.userEmail)}
                            </AvatarFallback>
                          </Avatar>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium truncate">
                              {entry.userName || entry.userEmail || "Unknown"}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {entry.planCount} plans · {entry.templateCount} templates
                            </p>
                          </div>
                          <span className="text-sm font-bold tabular-nums">
                            {entry.totalCount}
                          </span>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <EmptyState message="No creators in this window yet." />
                  )}
                </CardContent>
              </Card>
            </div>

            <Card className="mt-6" data-testid="card-failed-logins">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ShieldAlert className="h-4 w-4 text-destructive" />
                  Failed Sign-In Attempts
                </CardTitle>
                <CardDescription>
                  Most recent login failures, including invite-required and unverified-email
                  rejections. Helps detect probing or misconfigured accounts.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {failedLoginsQuery.isLoading ? (
                  <div className="space-y-3">
                    {Array.from({ length: 4 }).map((_, i) => (
                      <Skeleton key={i} className="h-12 w-full" />
                    ))}
                  </div>
                ) : failedLoginsQuery.data && failedLoginsQuery.data.items.length > 0 ? (
                  <div className="space-y-2">
                    {failedLoginsQuery.data.items.map((entry) => (
                      <div
                        key={entry.id}
                        className="flex flex-col gap-1 p-3 rounded-md border bg-card/40 text-sm"
                        data-testid={`failed-login-${entry.id}`}
                      >
                        <div className="flex flex-wrap items-center gap-3">
                          <Badge variant="destructive" className="font-mono text-[11px]">
                            {entry.reason}
                          </Badge>
                          <span className="font-medium truncate max-w-[260px]">
                            {entry.attemptedEmail || "(no email)"}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {entry.location || "unknown location"}
                          </span>
                          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                            {formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}
                          </span>
                        </div>
                        <div
                          className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground/80 font-mono"
                          data-testid={`failed-login-meta-${entry.id}`}
                        >
                          <span>IP: {entry.ipAddress || "—"}</span>
                          <span className="truncate max-w-[420px]" title={entry.userAgent || ""}>
                            UA: {entry.userAgent || "—"}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyState message="No failed sign-in attempts recorded." />
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="decision-log">
            <DecisionLogTab />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}

function DecisionLogTab() {
  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState<string>("all");
  const [scoreFilter, setScoreFilter] = useState<string>("all");
  const [actorFilter, setActorFilter] = useState<string>("all");
  const [sinceDate, setSinceDate] = useState<string>("");
  const [untilDate, setUntilDate] = useState<string>("");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 50;
  const [selectedEntry, setSelectedEntry] = useState<DecisionLogEntry | null>(null);

  const queryParams = useMemo(() => {
    const p = new URLSearchParams();
    if (search.trim()) p.set("search", search.trim());
    if (actionFilter !== "all") p.set("actionKind", actionFilter);
    if (scoreFilter !== "all") p.set("completeness", scoreFilter);
    if (actorFilter !== "all") p.set("actorUserId", actorFilter);
    if (sinceDate) p.set("since", new Date(sinceDate).toISOString());
    if (untilDate) p.set("until", new Date(untilDate + "T23:59:59").toISOString());
    p.set("limit", String(PAGE_SIZE));
    p.set("offset", String(page * PAGE_SIZE));
    return p.toString();
  }, [search, actionFilter, scoreFilter, actorFilter, sinceDate, untilDate, page]);

  useEffect(() => {
    setPage(0);
  }, [search, actionFilter, scoreFilter, actorFilter, sinceDate, untilDate]);

  const logQuery = useQuery<{ items: DecisionLogEntry[]; total: number; limit: number; offset: number }>({
    queryKey: ["/api/admin/decision-log", queryParams],
    queryFn: async () => {
      const res = await fetch(`/api/admin/decision-log?${queryParams}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load decision log");
      return res.json();
    },
    refetchInterval: 15000,
  });

  const items = logQuery.data?.items || [];

  const distinctActions = useMemo(() => {
    const set = new Set<string>();
    items.forEach((i) => set.add(i.actionKind));
    return Array.from(set).sort();
  }, [items]);

  const distinctActors = useMemo(() => {
    const map = new Map<string, string>();
    items.forEach((i) => {
      if (i.actorUserId) map.set(i.actorUserId, i.actorName || i.actorEmail || i.actorUserId);
    });
    return Array.from(map.entries());
  }, [items]);

  const downloadCsv = () => {
    const url = `/api/admin/decision-log/export.csv?${queryParams}`;
    window.location.href = url;
  };

  return (
    <div className="space-y-4">
      <Card data-testid="card-decision-log">
        <CardHeader className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <ScrollText className="h-4 w-4 text-amber-500" />
              Decision Log
            </CardTitle>
            <CardDescription>
              Curated high-impact admin actions with the human "why" and a completeness self-score.
              {logQuery.data ? ` ${logQuery.data.total} total entries.` : ""}
            </CardDescription>
          </div>
          <Button onClick={downloadCsv} variant="outline" size="sm" data-testid="button-download-csv">
            <Download className="h-4 w-4 mr-2" /> Download CSV
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="relative">
              <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search rationale or target..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 h-9 text-sm"
                data-testid="input-search-decision-log"
              />
            </div>
            <Select value={actionFilter} onValueChange={setActionFilter}>
              <SelectTrigger className="h-9 text-sm" data-testid="select-action-filter">
                <SelectValue placeholder="All actions" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All actions</SelectItem>
                {distinctActions.map((a) => (
                  <SelectItem key={a} value={a}>
                    {actionLabel(a)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={scoreFilter} onValueChange={setScoreFilter}>
              <SelectTrigger className="h-9 text-sm" data-testid="select-score-filter">
                <SelectValue placeholder="All completeness" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All completeness</SelectItem>
                <SelectItem value="3">Puddle (3)</SelectItem>
                <SelectItem value="7">Lake (7)</SelectItem>
                <SelectItem value="10">Ocean (10)</SelectItem>
              </SelectContent>
            </Select>
            <Select value={actorFilter} onValueChange={setActorFilter}>
              <SelectTrigger className="h-9 text-sm" data-testid="select-actor-filter">
                <SelectValue placeholder="All actors" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All actors</SelectItem>
                {distinctActors.map(([id, name]) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">From</Label>
              <Input
                type="date"
                value={sinceDate}
                onChange={(e) => setSinceDate(e.target.value)}
                className="h-9 text-sm"
                data-testid="input-since-date"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">To</Label>
              <Input
                type="date"
                value={untilDate}
                onChange={(e) => setUntilDate(e.target.value)}
                className="h-9 text-sm"
                data-testid="input-until-date"
              />
            </div>
            {(sinceDate || untilDate) && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => { setSinceDate(""); setUntilDate(""); }}
                className="h-9"
                data-testid="button-clear-dates"
              >
                Clear dates
              </Button>
            )}
          </div>

          {logQuery.isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-16 w-full" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <EmptyState message="No decision log entries match these filters." />
          ) : (
            <div className="space-y-2 max-h-[600px] overflow-y-auto pr-2">
              {items.map((entry) => (
                <button
                  key={entry.id}
                  onClick={() => setSelectedEntry(entry)}
                  className="w-full text-left flex items-start gap-3 p-3 rounded-lg border bg-card/50 hover:bg-muted/40 transition-colors"
                  data-testid={`decision-row-${entry.id}`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="text-[11px] font-mono">
                        {actionLabel(entry.actionKind)}
                      </Badge>
                      <CompletenessBadge score={entry.completenessScore} />
                      <span className="text-xs text-muted-foreground">
                        on{" "}
                        <span className="text-foreground font-medium">
                          {entry.targetLabel || entry.targetId || entry.targetKind}
                        </span>
                      </span>
                      <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
                        {formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}
                      </span>
                    </div>
                    <p className="text-sm mt-1 line-clamp-2">
                      <span className="text-muted-foreground">"</span>
                      {entry.rationale}
                      <span className="text-muted-foreground">"</span>
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      by {entry.actorName || entry.actorEmail || "system"}
                    </p>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground self-center" />
                </button>
              ))}
            </div>
          )}

          {logQuery.data && logQuery.data.total > PAGE_SIZE && (
            <div className="flex items-center justify-between pt-3 border-t">
              <p className="text-xs text-muted-foreground" data-testid="text-page-info">
                Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, logQuery.data.total)} of {logQuery.data.total}
              </p>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  data-testid="button-prev-page"
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={(page + 1) * PAGE_SIZE >= logQuery.data.total}
                  onClick={() => setPage((p) => p + 1)}
                  data-testid="button-next-page"
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Sheet
        open={!!selectedEntry}
        onOpenChange={(open) => !open && setSelectedEntry(null)}
      >
        <SheetContent className="w-full sm:max-w-2xl overflow-y-auto" data-testid="sheet-decision-detail">
          {selectedEntry && (
            <>
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2">
                  <ScrollText className="h-4 w-4 text-amber-500" />
                  {actionLabel(selectedEntry.actionKind)}
                </SheetTitle>
                <SheetDescription>
                  {selectedEntry.targetLabel || selectedEntry.targetId || selectedEntry.targetKind}
                  {" · "}
                  {new Date(selectedEntry.createdAt).toLocaleString()}
                </SheetDescription>
              </SheetHeader>
              <div className="space-y-4 mt-6">
                <div>
                  <Label className="text-xs uppercase text-muted-foreground">Actor</Label>
                  <p className="text-sm font-medium">
                    {selectedEntry.actorName || selectedEntry.actorEmail || "system"}
                  </p>
                  {selectedEntry.actorEmail && selectedEntry.actorName && (
                    <p className="text-xs text-muted-foreground">{selectedEntry.actorEmail}</p>
                  )}
                </div>
                <div>
                  <Label className="text-xs uppercase text-muted-foreground">Completeness</Label>
                  <div className="mt-1">
                    <CompletenessBadge score={selectedEntry.completenessScore} />
                  </div>
                </div>
                <div>
                  <Label className="text-xs uppercase text-muted-foreground">Rationale</Label>
                  <p className="text-sm border rounded p-3 bg-muted/30 whitespace-pre-wrap">
                    {selectedEntry.rationale}
                  </p>
                </div>
                <div>
                  <Label className="text-xs uppercase text-muted-foreground">Diff</Label>
                  {selectedEntry.diff ? (
                    <pre className="text-xs border rounded p-3 bg-muted/30 overflow-x-auto max-h-96">
                      {JSON.stringify(selectedEntry.diff, null, 2)}
                    </pre>
                  ) : (
                    <p className="text-xs text-muted-foreground">No diff captured.</p>
                  )}
                </div>
                <div className="text-[11px] text-muted-foreground font-mono">
                  ID: {selectedEntry.id}
                </div>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function StatCard({
  label,
  value,
  icon,
  trendPct,
  loading,
  showTrend,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
  trendPct: number;
  loading: boolean;
  showTrend: boolean;
}) {
  return (
    <Card data-testid={`stat-${label.toLowerCase().replace(/\s+/g, "-")}`}>
      <CardHeader className="pb-2">
        <CardTitle className="text-xs font-medium text-muted-foreground flex items-center gap-2">
          {icon}
          {label}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-8 w-16" />
        ) : (
          <div className="text-2xl font-bold tabular-nums">{value.toLocaleString()}</div>
        )}
        {showTrend && !loading && <div className="mt-1"><TrendBadge pct={trendPct} /></div>}
      </CardContent>
    </Card>
  );
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 text-muted-foreground">
      <Activity className="h-8 w-8 mb-2 opacity-30" />
      <p className="text-sm">{message}</p>
    </div>
  );
}
