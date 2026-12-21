import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricInfo } from "@/components/metric-info";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import {
  AlertTriangle, Shield, TrendingUp, TrendingDown, Brain, Zap,
  Target, Clock, CheckCircle2, XCircle, AlertCircle, ArrowRight,
  Activity, Gauge, Lock, Eye, Lightbulb, ChevronLeft, ChevronRight, Minus,
  Radio, BarChart3, Repeat, Fingerprint,
  Hash, Layers, FlaskConical, FileText, Server, Wifi, Trash2
} from "lucide-react";

interface Anomaly {
  id: string;
  type: string;
  severity: "critical" | "warning" | "info";
  title: string;
  description: string;
  region: string;
  detectedAt: string;
  metric: string;
  baseline: number;
  current: number;
  unit: string;
  rootCause: string;
  recommendation: string;
  status: string;
  confidence: number;
  sourceChannel?: string;
  fingerprint?: string;
  recurrenceCount?: number;
  recurrenceIn7d?: number;
  noveltyScore?: string;
  firstSeenAt?: string;
  lastSeenAt?: string;
}

interface HealthFactor {
  name: string;
  score: number;
  weight: number;
  trend: string;
  detail: string;
}

interface CapacityRegion {
  name: string;
  currentUtilization: number | null;
  projectedPeak: number | null;
  peakTime: string;
  daysUntilThreshold: number | null;
  recommendation: string;
  trend: string;
}

interface Threat {
  id: string;
  type: string;
  severity: string;
  title: string;
  source: string;
  target: string;
  startedAt: string;
  requestsBlocked: number;
  status: string;
  action: string;
}

interface Recommendation {
  id: string;
  priority: string;
  category: string;
  title: string;
  description: string;
  impact: string;
  effort: string;
  estimatedTime: string;
  status: string;
}

interface IntelligenceSummary {
  generatedAt: string;
  summary: string;
  demoFallback?: boolean;
  noData?: boolean;
  keyMetrics: {
    activeAnomalies: number;
    criticalAnomalies: number;
    healthScore: number;
    healthTrend: string;
    regionsAtRisk: number;
    avgTimeToDetect: string;
    avgTimeToResolve: string;
    predictedIncidents24h: number;
  };
  topPriority: {
    title: string;
    description: string;
    actionRequired: string;
  } | null;
}

interface HealthScoreData {
  overall: number;
  trend: string;
  factors: HealthFactor[];
  historicalScores: { date: string; score: number }[];
}

interface CapacityForecastData {
  regions: CapacityRegion[];
  overallUtilization: number | null;
  projectedGrowthRate: number;
  demoFallback?: boolean;
}

interface ThreatIntelligenceData {
  threatLevel: string;
  activeThreats: number;
  mitigatedLast24h: number;
  threats: Threat[];
  recentMitigations: { type: string; mitigatedAt: string; blocked: number }[];
}

interface PatternAnalysis {
  totalActive: number;
  clusters: { clusterId: string; alerts: { id: string; title: string; severity: string }[]; commonType: string; commonRegion: string | null }[];
  noveltyBreakdown: { new: number; changed: number; recurring: number; chronic: number };
  topRecurring: { id: string; title: string; fingerprint: string; recurrenceCount: number; recurrenceIn7d?: number; noveltyScore: string; firstSeenAt?: string; lastSeenAt?: string }[];
}

interface TrendAnalysis {
  days: number;
  trends: { date: string; severity: string; channel: string; type: string; count: number }[];
}

interface FatigueScore {
  channel: string;
  total: number;
  critical: number;
  recurring: number;
  fatigueScore: number;
}

interface SituationReport {
  id: string;
  title: string;
  summary: string;
  rootCauseAnalysis: string;
  recommendations: string;
  severity: string;
  status: string;
  sourceChannel: string;
  confidence: number;
  createdAt: string;
  firstSeenAt: string;
  lastSeenAt: string;
  recurrenceCount: number;
  noveltyScore: string;
  fingerprint: string;
}

interface ApiHealthPeriod {
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number;
  avgDuration: number | null;
  maxDuration: number | null;
  minDuration: number | null;
}

interface ApiHealthData {
  lastHour: ApiHealthPeriod | null;
  last24Hours: ApiHealthPeriod | null;
}

interface OrchestratorConfig {
  configured?: boolean;
  mcpEnabled?: boolean;
  mcpEndpoint?: string;
  restPushEndpoint?: string;
  id?: string;
  baseUrl?: string;
  hasApiKey?: boolean;
  pollingIntervalSeconds?: number;
  isEnabled?: boolean;
  lastSyncAt?: string;
  lastSyncStatus?: string;
  lastSyncAlertCount?: number;
}

const SEVERITY_CONFIG = {
  critical: { bg: "bg-red-50 dark:bg-red-950/20", border: "border-red-200 dark:border-red-900/40", text: "text-red-700 dark:text-red-400", badge: "bg-red-100 text-red-800", icon: XCircle },
  warning: { bg: "bg-amber-50 dark:bg-amber-950/20", border: "border-amber-200 dark:border-amber-900/40", text: "text-amber-700 dark:text-amber-400", badge: "bg-amber-100 text-amber-800", icon: AlertTriangle },
  info: { bg: "bg-blue-50 dark:bg-blue-950/20", border: "border-blue-200 dark:border-blue-900/40", text: "text-blue-700 dark:text-blue-400", badge: "bg-blue-100 text-blue-800", icon: AlertCircle },
  high: { bg: "bg-red-50 dark:bg-red-950/20", border: "border-red-200 dark:border-red-900/40", text: "text-red-700 dark:text-red-400", badge: "bg-red-100 text-red-800", icon: XCircle },
  medium: { bg: "bg-amber-50 dark:bg-amber-950/20", border: "border-amber-200 dark:border-amber-900/40", text: "text-amber-700 dark:text-amber-400", badge: "bg-amber-100 text-amber-800", icon: AlertTriangle },
  low: { bg: "bg-blue-50 dark:bg-blue-950/20", border: "border-blue-200 dark:border-blue-900/40", text: "text-blue-700 dark:text-blue-400", badge: "bg-blue-100 text-blue-800", icon: AlertCircle },
};

const PRIORITY_CONFIG: Record<string, { bg: string; text: string }> = {
  critical: { bg: "bg-red-100 text-red-800", text: "text-red-700" },
  high: { bg: "bg-orange-100 text-orange-800", text: "text-orange-700" },
  medium: { bg: "bg-amber-100 text-amber-800", text: "text-amber-700" },
  low: { bg: "bg-blue-100 text-blue-800", text: "text-blue-700" },
};

const NOVELTY_CONFIG: Record<string, { label: string; bg: string; text: string }> = {
  new: { label: "NEW", bg: "bg-emerald-100 dark:bg-emerald-900/30", text: "text-emerald-800 dark:text-emerald-300" },
  changed: { label: "CHANGED", bg: "bg-blue-100 dark:bg-blue-900/30", text: "text-blue-800 dark:text-blue-300" },
  recurring: { label: "RECURRING", bg: "bg-amber-100 dark:bg-amber-900/30", text: "text-amber-800 dark:text-amber-300" },
  chronic: { label: "CHRONIC", bg: "bg-gray-200 dark:bg-gray-700/40", text: "text-gray-600 dark:text-gray-400" },
};

function timeAgo(dateStr: string) {
  const now = new Date();
  const date = new Date(dateStr);
  const diffMs = now.getTime() - date.getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function getScoreColor(score: number) {
  if (score >= 90) return "text-green-600";
  if (score >= 75) return "text-amber-600";
  if (score >= 60) return "text-orange-600";
  return "text-red-600";
}

function getScoreBarColor(score: number) {
  if (score >= 90) return "bg-green-500";
  if (score >= 75) return "bg-amber-500";
  if (score >= 60) return "bg-orange-500";
  return "bg-red-500";
}

function getUtilizationColor(util: number) {
  if (util >= 85) return "bg-red-500";
  if (util >= 70) return "bg-amber-500";
  return "bg-green-500";
}

function TrendIcon({ trend }: { trend: string }) {
  if (trend === "up" || trend === "stable") return <TrendingUp className="h-3 w-3 text-green-500" />;
  if (trend === "down" || trend === "declining") return <TrendingDown className="h-3 w-3 text-red-500" />;
  return <Minus className="h-3 w-3 text-muted-foreground" />;
}

function RecurrenceBadge({ noveltyScore, recurrenceCount, recurrenceIn7d }: { noveltyScore?: string; recurrenceCount?: number; recurrenceIn7d?: number }) {
  const score = noveltyScore || "new";
  const config = NOVELTY_CONFIG[score] || NOVELTY_CONFIG.new;
  const count7d = recurrenceIn7d || 0;
  const countTotal = recurrenceCount || 1;

  let label = config.label;
  if (score === "recurring" && count7d > 1) {
    label = `x${count7d} in 7d`;
  } else if (score === "recurring" && countTotal > 1) {
    label = `x${countTotal} total`;
  } else if (score === "chronic" && count7d > 1) {
    label = `CHRONIC x${count7d} in 7d`;
  } else if (score === "chronic" && countTotal > 1) {
    label = `CHRONIC x${countTotal}`;
  }

  return (
    <Badge className={`${config.bg} ${config.text} text-[9px] border-0 gap-0.5`}>
      {score === "recurring" || score === "chronic" ? <Repeat className="h-2.5 w-2.5" /> : null}
      {label}
    </Badge>
  );
}

function getFatigueColor(score: number) {
  if (score >= 80) return "text-red-600 dark:text-red-400";
  if (score >= 50) return "text-amber-600 dark:text-amber-400";
  return "text-green-600 dark:text-green-400";
}

function getFatigueBarColor(score: number) {
  if (score >= 80) return "bg-red-500";
  if (score >= 50) return "bg-amber-500";
  return "bg-green-500";
}

const SECTION_PAGE_SIZE = 5;

function SectionPagination({
  page,
  setPage,
  total,
  pageSize,
}: {
  page: number;
  setPage: (updater: (p: number) => number) => void;
  total: number;
  pageSize: number;
}) {
  if (total <= pageSize) return null;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between pt-3">
      <Button
        variant="outline"
        size="sm"
        onClick={() => setPage(p => Math.max(1, p - 1))}
        disabled={page <= 1}
      >
        <ChevronLeft className="h-4 w-4 mr-1" />
        Previous
      </Button>
      <span className="text-sm text-muted-foreground">
        {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}
      </span>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setPage(p => p + 1)}
        disabled={page >= totalPages}
      >
        Next
        <ChevronRight className="h-4 w-4 ml-1" />
      </Button>
    </div>
  );
}

export default function WnocIntelligenceTab({ timeRange = "24", isLive = false }: { timeRange?: string; isLive?: boolean }) {
  const { toast } = useToast();
  const liveRefetch = isLive ? 30000 : false;

  const { data: summary, isLoading: loadingSummary } = useQuery<IntelligenceSummary>({
    queryKey: ["/api/wnoc/intelligence/summary", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/summary?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: anomalies, isLoading: loadingAnomalies } = useQuery<Anomaly[]>({
    queryKey: ["/api/wnoc/intelligence/anomalies", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/anomalies?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: healthScore, isLoading: loadingHealth } = useQuery<HealthScoreData>({
    queryKey: ["/api/wnoc/intelligence/health-score", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/health-score?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: capacity, isLoading: loadingCapacity } = useQuery<CapacityForecastData>({
    queryKey: ["/api/wnoc/intelligence/capacity-forecast", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/capacity-forecast?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: threats, isLoading: loadingThreats } = useQuery<ThreatIntelligenceData>({
    queryKey: ["/api/wnoc/intelligence/threats", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/threats?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: recommendations, isLoading: loadingRecs } = useQuery<Recommendation[]>({
    queryKey: ["/api/wnoc/intelligence/recommendations", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/recommendations?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: patternAnalysis } = useQuery<PatternAnalysis>({
    queryKey: ["/api/wnoc/intelligence/pattern-analysis", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/pattern-analysis?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: trendAnalysis } = useQuery<TrendAnalysis>({
    queryKey: ["/api/wnoc/intelligence/trend-analysis", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/trend-analysis?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: fatigueScores } = useQuery<FatigueScore[]>({
    queryKey: ["/api/wnoc/intelligence/fatigue-scores", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/fatigue-scores?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: situationReports } = useQuery<SituationReport[]>({
    queryKey: ["/api/wnoc/intelligence/situation-reports", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/situation-reports?hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch");
      return res.json();
    },
    refetchInterval: liveRefetch,
  });

  const { data: apiHealthData } = useQuery<ApiHealthData>({
    queryKey: ["/api/wnoc/intelligence/api-health"],
    refetchInterval: 60000,
  });

  const { data: orchConfig } = useQuery<OrchestratorConfig>({
    queryKey: ["/api/wnoc/intelligence/config"],
    refetchInterval: (query) => {
      const data = query.state.data as OrchestratorConfig | undefined;
      if (!data || data.configured === false) return 10000;
      return 60000;
    },
  });


  const { data: demoCount } = useQuery<{ count: number }>({
    queryKey: ["/api/wnoc/intelligence/demo-count"],
    refetchInterval: 30000,
  });

  const invalidateAllIntelligence = () => {
    const keys = [
      "summary", "anomalies", "health-score", "capacity-forecast",
      "threats", "recommendations", "pattern-analysis", "trend-analysis",
      "fatigue-scores", "situation-reports", "api-health", "config", "demo-count",
      "alerts-paginated",
    ];
    keys.forEach(k => queryClient.invalidateQueries({ queryKey: [`/api/wnoc/intelligence/${k}`] }));
  };

  const seedDemoMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/wnoc/intelligence/seed-demo"),
    onSuccess: async (res) => {
      const data = await res.json();
      toast({
        title: "Demo Data Seeded",
        description: `${data.seeded || 0} simulated alerts inserted for demonstration purposes`,
      });
      invalidateAllIntelligence();
    },
    onError: () => {
      toast({ title: "Seed Failed", description: "Could not seed demo data", variant: "destructive" });
    },
  });

  const clearDemoMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/wnoc/intelligence/clear-demo"),
    onSuccess: async (res) => {
      const data = await res.json();
      toast({
        title: "Demo Data Cleared",
        description: `${data.deleted || 0} demo alerts removed`,
      });
      invalidateAllIntelligence();
    },
    onError: () => {
      toast({ title: "Clear Failed", description: "Could not clear demo data", variant: "destructive" });
    },
  });

  const clearAllMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/wnoc/intelligence/clear-demo?clearAll=true"),
    onSuccess: async (res) => {
      const data = await res.json();
      toast({
        title: "All Alerts Cleared",
        description: `${data.deleted || 0} alerts removed (all stale + demo data)`,
      });
      invalidateAllIntelligence();
    },
    onError: () => {
      toast({ title: "Clear Failed", description: "Could not clear alerts", variant: "destructive" });
    },
  });

  const [reportsPage, setReportsPage] = useState(1);
  const [anomaliesPage, setAnomaliesPage] = useState(1);

  const [mcpTestResult, setMcpTestResult] = useState<{ reachable: boolean; latencyMs?: number; error?: string; detail?: string } | null>(null);
  const [mcpTestLoading, setMcpTestLoading] = useState(false);
  const testMcpEndpoint = async () => {
    setMcpTestLoading(true);
    setMcpTestResult(null);
    try {
      const res = await fetch("/api/wnoc/intelligence/mcp-test");
      const data = await res.json();
      setMcpTestResult(data);
      toast({
        title: data.reachable ? "MCP Endpoint Reachable" : "MCP Endpoint Unreachable",
        description: data.reachable ? (data.detail || `Responded in ${data.latencyMs}ms`) : (data.error || "Could not reach MCP endpoint"),
        variant: data.reachable ? "default" : "destructive",
      });
    } catch {
      setMcpTestResult({ reachable: false, error: "Request failed" });
      toast({ title: "MCP Test Failed", description: "Could not test MCP endpoint", variant: "destructive" });
    } finally {
      setMcpTestLoading(false);
    }
  };

  const isLoading = loadingSummary || loadingAnomalies || loadingHealth || loadingCapacity || loadingThreats || loadingRecs;

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map(i => (
            <Card key={i}><CardContent className="pt-6"><Skeleton className="h-20 w-full" /></CardContent></Card>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card><CardContent className="pt-6"><Skeleton className="h-64 w-full" /></CardContent></Card>
          <Card><CardContent className="pt-6"><Skeleton className="h-64 w-full" /></CardContent></Card>
        </div>
      </div>
    );
  }

  const activeAnomalies = anomalies?.filter(a => a.status === "active") || [];
  const criticalCount = activeAnomalies.filter(a => a.severity === "critical").length;

  const reportsTotal = situationReports?.length || 0;
  const reportsTotalPages = Math.max(1, Math.ceil(reportsTotal / SECTION_PAGE_SIZE));
  const reportsPageClamped = Math.min(reportsPage, reportsTotalPages);
  const pagedReports = (situationReports || []).slice(
    (reportsPageClamped - 1) * SECTION_PAGE_SIZE,
    reportsPageClamped * SECTION_PAGE_SIZE,
  );

  const anomaliesTotal = anomalies?.length || 0;
  const anomaliesTotalPages = Math.max(1, Math.ceil(anomaliesTotal / SECTION_PAGE_SIZE));
  const anomaliesPageClamped = Math.min(anomaliesPage, anomaliesTotalPages);
  const pagedAnomalies = (anomalies || []).slice(
    (anomaliesPageClamped - 1) * SECTION_PAGE_SIZE,
    anomaliesPageClamped * SECTION_PAGE_SIZE,
  );

  const isConfigured = orchConfig && orchConfig.configured !== false;
  const isMcpEnabled = orchConfig?.mcpEnabled === true;
  const apiH = apiHealthData?.last24Hours;
  const apiH1h = apiHealthData?.lastHour;

  return (
    <div className="space-y-6">
      {/* Orchestrator Config Panel */}
      <Card className="shadow-sm border-dashed">
        <CardContent className="py-3 px-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5">
                <Radio className={`h-4 w-4 ${isConfigured || isMcpEnabled ? "text-green-500" : "text-muted-foreground"}`} />
                <span className="text-sm font-medium">
                  {isMcpEnabled ? "MCP Intelligence Active" : isConfigured ? "Orchestrator Connected" : "Orchestrator Not Configured"}
                </span>
                {isMcpEnabled && (
                  <Badge variant="outline" className="text-[9px] text-green-600 border-green-300 ml-1">MCP</Badge>
                )}
              </div>
              {apiH && (
                <div className="flex items-center gap-1.5 ml-3 pl-3 border-l">
                  <Server className={`h-3.5 w-3.5 ${apiH.successRate >= 99 ? "text-green-500" : apiH.successRate >= 95 ? "text-amber-500" : "text-red-500"}`} />
                  <span className="text-[11px] text-muted-foreground">
                    API: <span className={`font-medium ${apiH.successRate >= 99 ? "text-green-600" : apiH.successRate >= 95 ? "text-amber-600" : "text-red-600"}`}>
                      {apiH.successRate}%
                    </span>
                    <span className="ml-1">({apiH.totalCalls} calls/24h)</span>
                    {apiH.avgDuration && <span className="ml-1">· {apiH.avgDuration}ms avg</span>}
                  </span>
                </div>
              )}
              {orchConfig?.lastSyncAt && (
                <span className="text-[11px] text-muted-foreground">
                  Last sync: {timeAgo(orchConfig.lastSyncAt)}
                  {orchConfig.lastSyncAlertCount !== undefined && orchConfig.lastSyncAlertCount !== null && (
                    <span className="ml-1">({orchConfig.lastSyncAlertCount} alerts)</span>
                  )}
                  {orchConfig.lastSyncStatus && (
                    <Badge variant="outline" className={`ml-1.5 text-[9px] ${
                      orchConfig.lastSyncStatus === "success" ? "text-green-600 border-green-300" :
                      orchConfig.lastSyncStatus === "partial" ? "text-amber-600 border-amber-300" :
                      "text-red-600 border-red-300"
                    }`}>{orchConfig.lastSyncStatus}</Badge>
                  )}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1 border-amber-300 text-amber-700 hover:bg-amber-50 dark:border-amber-600 dark:text-amber-400 dark:hover:bg-amber-950"
                onClick={() => seedDemoMutation.mutate()}
                disabled={seedDemoMutation.isPending}
              >
                <FlaskConical className={`h-3 w-3 ${seedDemoMutation.isPending ? "animate-pulse" : ""}`} />
                {seedDemoMutation.isPending ? "Seeding..." : "Seed Demo Data"}
              </Button>
              {(demoCount?.count ?? 0) > 0 && (
                <>
                  <Badge variant="outline" className="text-[9px] text-amber-600 border-amber-300 dark:text-amber-400 dark:border-amber-600">
                    {demoCount?.count} demo alerts
                  </Badge>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 text-xs gap-1 border-red-300 text-red-700 hover:bg-red-50 dark:border-red-600 dark:text-red-400 dark:hover:bg-red-950"
                    onClick={() => clearDemoMutation.mutate()}
                    disabled={clearDemoMutation.isPending}
                  >
                    <Trash2 className={`h-3 w-3 ${clearDemoMutation.isPending ? "animate-pulse" : ""}`} />
                    {clearDemoMutation.isPending ? "Clearing..." : "Clear Demo Data"}
                  </Button>
                </>
              )}
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs gap-1 border-red-400 text-red-800 hover:bg-red-100 dark:border-red-600 dark:text-red-400 dark:hover:bg-red-950"
                onClick={() => {
                  if (confirm("Delete ALL alerts (demo + stale)? This cannot be undone.")) {
                    clearAllMutation.mutate();
                  }
                }}
                disabled={clearAllMutation.isPending}
              >
                <Trash2 className={`h-3 w-3 ${clearAllMutation.isPending ? "animate-pulse" : ""}`} />
                {clearAllMutation.isPending ? "Clearing..." : "Clear All Stale Data"}
              </Button>
            </div>
          </div>
          {isMcpEnabled && (
            <div className="mt-3 p-3 bg-green-50 dark:bg-green-950/20 rounded-lg border border-green-200 dark:border-green-900/40">
              <div className="flex items-center gap-2 mb-1">
                <div className="h-2 w-2 rounded-full bg-green-500 animate-pulse" />
                <p className="text-[10px] text-green-700 dark:text-green-400 font-medium">MCP Intelligence Server Active</p>
              </div>
              <p className="text-[10px] text-green-600 dark:text-green-500">
                REST Push: <code className="bg-green-100 dark:bg-green-900/40 px-1 py-0.5 rounded">{orchConfig?.restPushEndpoint || "/mcp/intelligence/push"}</code>
                {" · "}MCP: <code className="bg-green-100 dark:bg-green-900/40 px-1 py-0.5 rounded">{orchConfig?.mcpEndpoint || "/mcp/intelligence"}</code>
              </p>
              <div className="flex flex-wrap gap-1.5 mt-2">
                {["ingest_incidents", "ingest_reports", "ingest_alerts", "ingest_carrier_status", "get_wnoc_status"].map(t => (
                  <code key={t} className="text-[9px] bg-green-100 dark:bg-green-900/40 text-green-700 dark:text-green-400 px-1.5 py-0.5 rounded border border-green-200 dark:border-green-800">{t}</code>
                ))}
              </div>
              <div className="flex items-center gap-2 mt-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 text-[10px] gap-1 border-green-300 text-green-700 hover:bg-green-100 dark:border-green-700 dark:text-green-400 dark:hover:bg-green-900/40"
                  onClick={testMcpEndpoint}
                  disabled={mcpTestLoading}
                >
                  <Wifi className={`h-3 w-3 ${mcpTestLoading ? "animate-pulse" : ""}`} />
                  {mcpTestLoading ? "Testing..." : "Test MCP Endpoint"}
                </Button>
                {mcpTestResult && (
                  <span className={`text-[10px] ${mcpTestResult.reachable ? "text-green-600" : "text-red-600"}`}>
                    {mcpTestResult.reachable ? `${mcpTestResult.detail || "Reachable"} (${mcpTestResult.latencyMs}ms)` : `Unreachable: ${mcpTestResult.error || "failed"}`}
                  </span>
                )}
              </div>
            </div>
          )}
          {!isMcpEnabled && (
            <div className="mt-3 flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-6 text-[10px] gap-1 border-blue-300 text-blue-700 hover:bg-blue-50 dark:border-blue-700 dark:text-blue-400 dark:hover:bg-blue-900/40"
                onClick={testMcpEndpoint}
                disabled={mcpTestLoading}
              >
                <Wifi className={`h-3 w-3 ${mcpTestLoading ? "animate-pulse" : ""}`} />
                {mcpTestLoading ? "Testing..." : "Test MCP Endpoint"}
              </Button>
              {mcpTestResult && (
                <span className={`text-[10px] ${mcpTestResult.reachable ? "text-green-600" : "text-red-600"}`}>
                  {mcpTestResult.reachable ? `${mcpTestResult.detail || "Reachable"} (${mcpTestResult.latencyMs}ms)` : `Unreachable: ${mcpTestResult.error || "failed"}`}
                </span>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {summary?.demoFallback && (
        <div className="flex items-center gap-2 px-3 py-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg">
          <FlaskConical className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 flex-shrink-0" />
          <span className="text-xs text-amber-700 dark:text-amber-400">
            Showing demo data — seeded for testing. Clear demo data to see real orchestrator alerts only.
          </span>
        </div>
      )}

      {summary?.noData && !summary?.demoFallback && (
        <div className="flex items-center gap-2 px-4 py-3 bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800 rounded-lg">
          <Radio className="h-4 w-4 text-blue-600 dark:text-blue-400 flex-shrink-0" />
          <div className="text-xs text-blue-700 dark:text-blue-400">
            <span className="font-medium">No orchestrator data yet.</span>{" "}
            Configure the orchestrator to push data via REST to{" "}
            <code className="bg-blue-100 dark:bg-blue-900/40 px-1 py-0.5 rounded text-[10px]">
              {`${window.location.origin}/mcp/intelligence/push`}
            </code>{" "}
            with X-API-Key header
          </div>
        </div>
      )}

      <RevenueAssuranceFindingsCard />

      {/* AI Summary Banner */}
      {summary && (
        <Card className="border-none bg-gradient-to-r from-indigo-50 via-purple-50 to-blue-50 dark:from-indigo-950/20 dark:via-purple-950/20 dark:to-blue-950/20 shadow-sm">
          <CardContent className="pt-5 pb-4">
            <div className="flex items-start gap-3">
              <div className="p-2 bg-indigo-100 dark:bg-indigo-900/40 rounded-lg shrink-0">
                <Brain className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-sm font-semibold text-indigo-900 dark:text-indigo-300">AI Intelligence Summary</span>
                  <Badge variant="outline" className="text-[10px] bg-indigo-100/50 text-indigo-700 border-indigo-200">
                    <Zap className="h-2.5 w-2.5 mr-1" />
                    Live
                  </Badge>
                </div>
                <p className="text-sm text-foreground leading-relaxed">{summary.summary}</p>
                {summary.topPriority && (
                  <div className="mt-3 p-2.5 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 rounded-lg">
                    <div className="flex items-center gap-2">
                      <Target className="h-4 w-4 text-red-600" />
                      <span className="text-xs font-bold text-red-800 dark:text-red-400">TOP PRIORITY: {summary.topPriority.title}</span>
                    </div>
                    <p className="text-xs text-red-700 dark:text-red-400 mt-1">{summary.topPriority.actionRequired}</p>
                  </div>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card className="border-none shadow-sm">
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1">Health Score <MetricInfo metricId="intel-kpi-health-score" isDemo={summary?.demoFallback} /></span>
              <Gauge className="h-4 w-4 text-muted-foreground" />
            </div>
            <div className="flex items-baseline gap-2">
              <span className={`text-3xl font-bold ${getScoreColor(healthScore?.overall || 0)}`}>{healthScore?.overall || 0}</span>
              <span className="text-sm text-muted-foreground">/100</span>
            </div>
            <div className="flex items-center gap-1 mt-1">
              <TrendIcon trend={healthScore?.trend || "stable"} />
              <span className="text-xs text-muted-foreground capitalize">{healthScore?.trend}</span>
            </div>
          </CardContent>
        </Card>

        <Card className="border-none shadow-sm">
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1">Active Anomalies <MetricInfo metricId="intel-kpi-anomalies" isDemo={summary?.demoFallback} /></span>
              <AlertTriangle className="h-4 w-4 text-amber-500" />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-bold text-amber-600">{activeAnomalies.length}</span>
              {criticalCount > 0 && (
                <Badge className="bg-red-100 text-red-800 text-[10px]">{criticalCount} critical</Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground mt-1">Avg detect: {summary?.keyMetrics?.avgTimeToDetect || "—"}</p>
          </CardContent>
        </Card>

        <Card className="border-none shadow-sm">
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1">Threat Level <MetricInfo metricId="intel-kpi-threat-level" isDemo={summary?.demoFallback} /></span>
              <Lock className="h-4 w-4 text-red-500" />
            </div>
            <div className="flex items-baseline gap-2">
              <Badge className={`text-sm px-2.5 py-0.5 ${
                threats?.threatLevel === "elevated" ? "bg-orange-100 text-orange-800" :
                threats?.threatLevel === "critical" ? "bg-red-100 text-red-800" :
                "bg-green-100 text-green-800"
              }`}>{threats?.threatLevel?.toUpperCase() || "NORMAL"}</Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-1">{threats?.activeThreats || 0} active, {threats?.mitigatedLast24h || 0} mitigated (24h)</p>
          </CardContent>
        </Card>

        <Card className="border-none shadow-sm">
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1">Capacity Risk <MetricInfo metricId="intel-kpi-capacity-risk" isDemo={summary?.demoFallback} /></span>
              <Activity className="h-4 w-4 text-purple-500" />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-bold text-purple-600">{summary?.keyMetrics?.regionsAtRisk || 0}</span>
              <span className="text-sm text-muted-foreground">regions</span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">{capacity?.projectedGrowthRate || 0}% monthly growth</p>
          </CardContent>
        </Card>
      </div>

      {/* API Health Status */}
      {(apiH || apiH1h) && (
        <Card className="shadow-sm border-none bg-gradient-to-r from-slate-50 via-blue-50/30 to-slate-50 dark:from-slate-950/30 dark:via-blue-950/10 dark:to-slate-950/30">
          <CardContent className="py-4 px-5">
            <div className="flex items-center gap-2 mb-3">
              <Server className="h-4 w-4 text-blue-500" />
              <span className="text-sm font-semibold flex items-center gap-2">API Health Monitor <MetricInfo metricId="intel-api-health" /></span>
              <Badge variant="outline" className="text-[10px]">Real-time</Badge>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              {apiH1h && (
                <>
                  <div className="p-3 rounded-lg bg-background border">
                    <div className="text-[10px] text-muted-foreground uppercase tracking-wider mb-1">Success Rate (1h)</div>
                    <div className={`text-2xl font-bold ${apiH1h.successRate >= 99 ? "text-green-600" : apiH1h.successRate >= 95 ? "text-amber-600" : "text-red-600"}`}>
                      {apiH1h.successRate}%
                    </div>
                    <div className="text-[10px] text-muted-foreground">{apiH1h.totalCalls} calls · {apiH1h.errorCalls} errors</div>
                  </div>
                  <div className="p-3 rounded-lg bg-background border">
                    <div className="text-[10px] text-muted-foreground uppercase tracking-wider mb-1">Avg Response (1h)</div>
                    <div className={`text-2xl font-bold ${(apiH1h.avgDuration || 0) <= 500 ? "text-green-600" : (apiH1h.avgDuration || 0) <= 2000 ? "text-amber-600" : "text-red-600"}`}>
                      {apiH1h.avgDuration ? `${apiH1h.avgDuration}ms` : "—"}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {apiH1h.minDuration != null && apiH1h.maxDuration != null ? `${apiH1h.minDuration}ms – ${apiH1h.maxDuration}ms` : "No data"}
                    </div>
                  </div>
                </>
              )}
              {apiH && (
                <>
                  <div className="p-3 rounded-lg bg-background border">
                    <div className="text-[10px] text-muted-foreground uppercase tracking-wider mb-1">Success Rate (24h)</div>
                    <div className={`text-2xl font-bold ${apiH.successRate >= 99 ? "text-green-600" : apiH.successRate >= 95 ? "text-amber-600" : "text-red-600"}`}>
                      {apiH.successRate}%
                    </div>
                    <div className="text-[10px] text-muted-foreground">{apiH.totalCalls} calls · {apiH.errorCalls} errors</div>
                  </div>
                  <div className="p-3 rounded-lg bg-background border">
                    <div className="text-[10px] text-muted-foreground uppercase tracking-wider mb-1">Avg Response (24h)</div>
                    <div className={`text-2xl font-bold ${(apiH.avgDuration || 0) <= 500 ? "text-green-600" : (apiH.avgDuration || 0) <= 2000 ? "text-amber-600" : "text-red-600"}`}>
                      {apiH.avgDuration ? `${apiH.avgDuration}ms` : "—"}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {apiH.minDuration != null && apiH.maxDuration != null ? `${apiH.minDuration}ms – ${apiH.maxDuration}ms` : "No data"}
                    </div>
                  </div>
                </>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Recommendations */}
      <Card className="shadow-sm">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Lightbulb className="h-5 w-5 text-amber-500" />
              <CardTitle className="text-base flex items-center gap-2">AI Recommendations <MetricInfo metricId="intel-recommendations" isDemo={summary?.demoFallback} /></CardTitle>
              <Badge variant="outline" className="text-[10px]">{recommendations?.length || 0} actions</Badge>
            </div>
          </div>
          <CardDescription>Prioritized actions to improve network health and performance</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {recommendations?.map((rec) => {
              const pConfig = PRIORITY_CONFIG[rec.priority] || PRIORITY_CONFIG.medium;
              return (
                <div key={rec.id} className="p-4 rounded-xl border bg-background dark:bg-background/50 hover:shadow-sm transition-shadow">
                  <div className="flex items-start gap-3">
                    <div className="flex flex-col items-center gap-1 shrink-0">
                      <Badge className={`${pConfig.bg} text-[10px] w-16 justify-center`}>{rec.priority}</Badge>
                      <Badge variant="outline" className="text-[9px] w-16 justify-center capitalize">{rec.category.replace('_', ' ')}</Badge>
                    </div>
                    <div className="flex-1 min-w-0">
                      <h4 className="text-sm font-semibold text-foreground">{rec.title}</h4>
                      <p className="text-xs text-muted-foreground mt-1">{rec.description}</p>
                      <div className="flex items-center gap-4 mt-2 flex-wrap">
                        <div className="flex items-center gap-1 text-[11px]">
                          <Target className="h-3 w-3 text-green-500" />
                          <span className="text-muted-foreground">Impact:</span>
                          <span className="font-medium text-green-700 dark:text-green-400">{rec.impact}</span>
                        </div>
                        <div className="flex items-center gap-1 text-[11px]">
                          <Clock className="h-3 w-3 text-blue-500" />
                          <span className="text-muted-foreground">{rec.estimatedTime}</span>
                        </div>
                        <Badge variant="outline" className="text-[9px] capitalize">{rec.status.replace('_', ' ')}</Badge>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Pattern Analysis + Novelty Breakdown */}
      {patternAnalysis && (patternAnalysis.totalActive > 0 || patternAnalysis.topRecurring.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card className="shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center gap-2">
                <Fingerprint className="h-5 w-5 text-violet-500" />
                <CardTitle className="text-base flex items-center gap-2">Pattern Analysis <MetricInfo metricId="intel-patterns" isDemo={summary?.demoFallback} /></CardTitle>
                <Badge variant="outline" className="text-[10px]">{patternAnalysis.totalActive} active</Badge>
              </div>
              <CardDescription>Alert clustering and recurrence detection via fingerprinting</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-4 gap-3 mb-4">
                {Object.entries(patternAnalysis.noveltyBreakdown).map(([key, count]) => {
                  const cfg = NOVELTY_CONFIG[key] || NOVELTY_CONFIG.new;
                  return (
                    <div key={key} className={`p-2.5 rounded-lg text-center ${cfg.bg}`}>
                      <div className={`text-xl font-bold ${cfg.text}`}>{count}</div>
                      <div className={`text-[10px] font-medium uppercase ${cfg.text}`}>{key}</div>
                    </div>
                  );
                })}
              </div>
              {patternAnalysis.clusters.length > 0 && (
                <div className="space-y-2">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Regional Clusters</span>
                  {patternAnalysis.clusters.slice(0, 3).map(cluster => (
                    <div key={cluster.clusterId} className="p-2.5 rounded-lg border bg-muted/30">
                      <div className="flex items-center gap-2 mb-1">
                        <Layers className="h-3.5 w-3.5 text-violet-500" />
                        <span className="text-xs font-medium">{cluster.commonRegion || "Multi-region"}</span>
                        <Badge variant="outline" className="text-[9px]">{cluster.alerts.length} alerts</Badge>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {cluster.alerts.slice(0, 4).map(a => (
                          <Badge key={a.id} className={`text-[9px] ${SEVERITY_CONFIG[a.severity as keyof typeof SEVERITY_CONFIG]?.badge || SEVERITY_CONFIG.info.badge}`}>
                            {a.title.slice(0, 30)}
                          </Badge>
                        ))}
                        {cluster.alerts.length > 4 && <Badge variant="outline" className="text-[9px]">+{cluster.alerts.length - 4}</Badge>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Top Recurring Alerts */}
          <Card className="shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center gap-2">
                <Repeat className="h-5 w-5 text-amber-500" />
                <CardTitle className="text-base flex items-center gap-2">Top Recurring Alerts <MetricInfo metricId="intel-patterns" isDemo={summary?.demoFallback} /></CardTitle>
              </div>
              <CardDescription>Alerts with highest recurrence — candidates for root cause analysis</CardDescription>
            </CardHeader>
            <CardContent>
              {patternAnalysis.topRecurring.length > 0 ? (
                <div className="space-y-3">
                  {patternAnalysis.topRecurring.map(alert => (
                    <div key={alert.id} className={`p-3 rounded-lg border ${alert.noveltyScore === "chronic" ? "bg-gray-50 dark:bg-gray-900/20 opacity-70" : "bg-background"}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap mb-1">
                            <span className={`text-xs font-semibold ${alert.noveltyScore === "chronic" ? "text-muted-foreground" : "text-foreground"}`}>
                              {alert.title}
                            </span>
                            <RecurrenceBadge noveltyScore={alert.noveltyScore} recurrenceCount={alert.recurrenceCount} recurrenceIn7d={alert.recurrenceIn7d} />
                          </div>
                          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                            <span className="flex items-center gap-1">
                              <Hash className="h-3 w-3" />
                              {alert.fingerprint.slice(0, 8)}
                            </span>
                            {alert.firstSeenAt && (
                              <span>First: {timeAgo(alert.firstSeenAt)}</span>
                            )}
                            {alert.lastSeenAt && (
                              <span>Last: {timeAgo(alert.lastSeenAt)}</span>
                            )}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-lg font-bold text-amber-600">x{alert.recurrenceIn7d || alert.recurrenceCount}</div>
                          {alert.recurrenceIn7d && alert.recurrenceIn7d !== alert.recurrenceCount && (
                            <div className="text-[10px] text-muted-foreground">{alert.recurrenceCount} total</div>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground text-center py-6">No recurring patterns detected yet</p>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Main Panels */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Health Score + Anomalies */}
        <div className="lg:col-span-2 space-y-6">
          {/* Health Score Breakdown */}
          <Card className="shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Gauge className="h-5 w-5 text-indigo-500" />
                  <CardTitle className="text-base flex items-center gap-2">Network Health Score <MetricInfo metricId="intel-health-score" isDemo={summary?.demoFallback} /></CardTitle>
                </div>
                <div className="flex items-center gap-2">
                  {healthScore?.historicalScores?.map((s: any, i: number) => (
                    <div key={i} className="flex flex-col items-center">
                      <div
                        className={`w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold text-white ${getScoreBarColor(s.score)}`}
                      >
                        {s.score}
                      </div>
                      <span className="text-[9px] text-muted-foreground mt-0.5">{s.date}</span>
                    </div>
                  ))}
                </div>
              </div>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {healthScore?.factors?.map((factor: HealthFactor, i: number) => (
                  <div key={i} className="flex items-center gap-3">
                    <div className="w-36 text-xs font-medium text-foreground truncate">{factor.name}</div>
                    <div className="flex-1">
                      <div className="w-full bg-muted dark:bg-muted h-2 rounded-full overflow-hidden">
                        <div className={`${getScoreBarColor(factor.score)} h-full transition-all`} style={{ width: `${factor.score}%` }} />
                      </div>
                    </div>
                    <div className={`w-8 text-right text-xs font-bold ${getScoreColor(factor.score)}`}>{factor.score}</div>
                    <TrendIcon trend={factor.trend} />
                    <div className="w-44 text-[11px] text-muted-foreground truncate hidden md:block">{factor.detail}</div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Threats + Capacity */}
        <div className="space-y-6">
          {/* Threat Intelligence */}
          <Card className="shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Shield className="h-5 w-5 text-red-500" />
                  <CardTitle className="text-base flex items-center gap-2">Threat Intelligence <MetricInfo metricId="intel-threats" isDemo={summary?.demoFallback} /></CardTitle>
                </div>
                <Badge className={`text-[10px] ${
                  threats?.threatLevel === "elevated" ? "bg-orange-100 text-orange-800" : "bg-green-100 text-green-800"
                }`}>{threats?.threatLevel}</Badge>
              </div>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {threats?.threats?.map((threat: Threat) => {
                  const tConfig = SEVERITY_CONFIG[threat.severity as keyof typeof SEVERITY_CONFIG] || SEVERITY_CONFIG.info;
                  return (
                    <div key={threat.id} className={`p-3 rounded-lg border ${tConfig.bg} ${tConfig.border}`}>
                      <div className="flex items-center gap-2 mb-1">
                        <Lock className={`h-3.5 w-3.5 ${tConfig.text}`} />
                        <span className={`text-xs font-semibold ${tConfig.text}`}>{threat.title}</span>
                      </div>
                      <div className="text-[11px] text-muted-foreground space-y-0.5">
                        <div><span className="text-muted-foreground">Source:</span> {threat.source}</div>
                        <div><span className="text-muted-foreground">Target:</span> {threat.target}</div>
                        <div className="flex items-center gap-2">
                          <span className="text-muted-foreground">Blocked:</span>
                          <span className="font-bold">{threat.requestsBlocked.toLocaleString()}</span>
                          <Badge variant="outline" className="text-[9px] ml-auto">{threat.status}</Badge>
                        </div>
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-1.5 italic">{threat.action}</p>
                    </div>
                  );
                })}
              </div>
              {(threats?.recentMitigations?.length ?? 0) > 0 && (
                <div className="mt-4 pt-3 border-t">
                  <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Recent Mitigations</span>
                  <div className="mt-2 space-y-1.5">
                    {threats?.recentMitigations?.map((m, i: number) => (
                      <div key={i} className="flex items-center justify-between text-[11px]">
                        <div className="flex items-center gap-1.5">
                          <CheckCircle2 className="h-3 w-3 text-green-500" />
                          <span>{m.type}</span>
                        </div>
                        <span className="text-muted-foreground">{m.blocked} blocked</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Capacity Forecast */}
          <Card className="shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Activity className="h-5 w-5 text-purple-500" />
                  <CardTitle className="text-base flex items-center gap-2">Capacity Forecast <MetricInfo metricId="intel-capacity" isDemo={summary?.demoFallback} /></CardTitle>
                </div>
                <Badge variant="outline" className="text-[10px]">{capacity?.overallUtilization || 0}% overall</Badge>
              </div>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {capacity?.regions?.map((region: CapacityRegion, i: number) => (
                  <div key={i} className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium">{region.name}</span>
                      <div className="flex items-center gap-1.5">
                        <span className={`text-xs font-bold ${
                          region.trend === "critical" ? "text-red-600" :
                          region.trend === "warning" ? "text-amber-600" : "text-green-600"
                        }`}>{region.currentUtilization != null ? `${region.currentUtilization}%` : "N/A"}</span>
                        <ChevronRight className="h-3 w-3 text-muted-foreground" />
                        <span className="text-[10px] text-muted-foreground">{region.projectedPeak != null ? `${region.projectedPeak}% peak` : "No data"}</span>
                      </div>
                    </div>
                    <div className="w-full bg-muted dark:bg-muted h-1.5 rounded-full overflow-hidden">
                      <div className={`${getUtilizationColor(region.currentUtilization ?? 0)} h-full transition-all`} style={{ width: `${region.currentUtilization ?? 0}%` }} />
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-muted-foreground">{region.daysUntilThreshold != null ? `${region.daysUntilThreshold}d to threshold` : "No threshold data"}</span>
                      <span className="text-[10px] text-muted-foreground">Peak: {region.peakTime}</span>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Alert Fatigue Scoreboard */}
          {fatigueScores && fatigueScores.length > 0 && (
            <Card className="shadow-sm">
              <CardHeader className="pb-3">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-5 w-5 text-orange-500" />
                  <CardTitle className="text-base flex items-center gap-2">Alert Fatigue <MetricInfo metricId="intel-fatigue" isDemo={summary?.demoFallback} /></CardTitle>
                </div>
                <CardDescription>Per-channel noise score — higher means more recurring low-signal alerts</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-3">
                  {fatigueScores.map((ch) => (
                    <div key={ch.channel} className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <Radio className="h-3 w-3 text-muted-foreground" />
                          <span className="text-xs font-medium">{ch.channel}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] text-muted-foreground">{ch.total} total, {ch.critical} crit, {ch.recurring} recurring</span>
                          <span className={`text-xs font-bold ${getFatigueColor(ch.fatigueScore)}`}>{ch.fatigueScore}</span>
                        </div>
                      </div>
                      <div className="w-full bg-muted h-1.5 rounded-full overflow-hidden">
                        <div className={`${getFatigueBarColor(ch.fatigueScore)} h-full transition-all`} style={{ width: `${Math.min(100, ch.fatigueScore)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {/* Trend Analysis */}
      {trendAnalysis && trendAnalysis.trends.length > 0 && (
        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-blue-500" />
              <CardTitle className="text-base flex items-center gap-2">Alert Trend ({trendAnalysis.days}-Day) <MetricInfo metricId="intel-trends" isDemo={summary?.demoFallback} /></CardTitle>
            </div>
            <CardDescription>Daily alert volume by severity</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-7 gap-2">
              {(() => {
                const byDate = new Map<string, { critical: number; warning: number; info: number }>();
                for (const t of trendAnalysis.trends) {
                  const d = byDate.get(t.date) || { critical: 0, warning: 0, info: 0 };
                  if (t.severity === "critical") d.critical += t.count;
                  else if (t.severity === "warning") d.warning += t.count;
                  else d.info += t.count;
                  byDate.set(t.date, d);
                }
                const dates = Array.from(byDate.entries()).sort(([a], [b]) => a.localeCompare(b));
                const maxTotal = Math.max(1, ...dates.map(([, v]) => v.critical + v.warning + v.info));

                return dates.map(([date, counts]) => {
                  const total = counts.critical + counts.warning + counts.info;
                  const heightPct = (total / maxTotal) * 100;
                  return (
                    <div key={date} className="flex flex-col items-center gap-1">
                      <div className="w-full h-24 flex flex-col justify-end rounded-md overflow-hidden bg-muted/30">
                        <div style={{ height: `${heightPct}%` }} className="flex flex-col justify-end w-full">
                          {counts.critical > 0 && (
                            <div className="bg-red-500" style={{ height: `${(counts.critical / total) * 100}%`, minHeight: 2 }} />
                          )}
                          {counts.warning > 0 && (
                            <div className="bg-amber-500" style={{ height: `${(counts.warning / total) * 100}%`, minHeight: 2 }} />
                          )}
                          {counts.info > 0 && (
                            <div className="bg-blue-400" style={{ height: `${(counts.info / total) * 100}%`, minHeight: 2 }} />
                          )}
                        </div>
                      </div>
                      <span className="text-[9px] text-muted-foreground">{date.slice(5)}</span>
                      <span className="text-[10px] font-medium">{total}</span>
                    </div>
                  );
                });
              })()}
            </div>
            <div className="flex items-center gap-4 mt-3 justify-center">
              <div className="flex items-center gap-1.5 text-[10px]"><div className="w-2.5 h-2.5 rounded bg-red-500" />Critical</div>
              <div className="flex items-center gap-1.5 text-[10px]"><div className="w-2.5 h-2.5 rounded bg-amber-500" />Warning</div>
              <div className="flex items-center gap-1.5 text-[10px]"><div className="w-2.5 h-2.5 rounded bg-blue-400" />Info</div>
            </div>
            {(() => {
              const byType = new Map<string, number>();
              const byChannel = new Map<string, number>();
              for (const t of trendAnalysis.trends) {
                byType.set(t.type, (byType.get(t.type) || 0) + t.count);
                byChannel.set(t.channel, (byChannel.get(t.channel) || 0) + t.count);
              }
              const topTypes = Array.from(byType.entries()).sort(([, a], [, b]) => b - a).slice(0, 5);
              const topChannels = Array.from(byChannel.entries()).sort(([, a], [, b]) => b - a).slice(0, 4);
              return (
                <div className="grid grid-cols-2 gap-4 mt-4 pt-3 border-t">
                  <div>
                    <div className="text-[10px] font-medium text-muted-foreground mb-1.5">By Alert Type</div>
                    {topTypes.map(([type, count]) => (
                      <div key={type} className="flex items-center justify-between text-[11px] py-0.5">
                        <span className="truncate mr-2">{type}</span>
                        <span className="font-medium tabular-nums">{count}</span>
                      </div>
                    ))}
                  </div>
                  <div>
                    <div className="text-[10px] font-medium text-muted-foreground mb-1.5">By Channel</div>
                    {topChannels.map(([channel, count]) => (
                      <div key={channel} className="flex items-center justify-between text-[11px] py-0.5">
                        <span className="truncate mr-2">{channel}</span>
                        <span className="font-medium tabular-nums">{count}</span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}
          </CardContent>
        </Card>
      )}

      {/* Situation Reports from Orchestrator */}
      {situationReports && situationReports.length > 0 && (
        <Card className="shadow-sm">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FileText className="h-5 w-5 text-indigo-500" />
                <CardTitle className="text-base flex items-center gap-2">Situation Reports <MetricInfo metricId="intel-situation-reports" isDemo={summary?.demoFallback} /></CardTitle>
                <Badge variant="outline" className="text-[10px]">{situationReports.length} from orchestrator</Badge>
              </div>
              <Badge className={`text-[10px] ${
                situationReports.some(r => r.severity === "critical") ? "bg-red-100 text-red-800" :
                situationReports.some(r => r.severity === "warning") ? "bg-amber-100 text-amber-800" :
                "bg-blue-100 text-blue-800"
              }`}>
                {situationReports.filter(r => r.status === "active").length} active
              </Badge>
            </div>
            <CardDescription>AI-generated incident reports from the Network Intelligence Orchestrator with root cause analysis</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {pagedReports.map((report) => {
                const sevConfig = SEVERITY_CONFIG[report.severity as keyof typeof SEVERITY_CONFIG] || SEVERITY_CONFIG.info;
                return (
                  <div key={report.id} className={`p-4 rounded-xl border ${sevConfig.bg} ${sevConfig.border}`}>
                    <div className="flex items-start gap-3">
                      <FileText className={`h-5 w-5 mt-0.5 shrink-0 ${sevConfig.text}`} />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap mb-1">
                          <span className={`text-sm font-semibold ${sevConfig.text}`}>{report.title}</span>
                          <Badge className={`${sevConfig.badge} text-[10px]`}>{report.severity}</Badge>
                          <Badge variant="outline" className={`text-[9px] ${report.status === "active" ? "border-green-300 text-green-600" : "border-gray-300 text-gray-500"}`}>
                            {report.status}
                          </Badge>
                          <RecurrenceBadge noveltyScore={report.noveltyScore} recurrenceCount={report.recurrenceCount} />
                          {report.sourceChannel && (
                            <Badge variant="outline" className="text-[9px] gap-0.5">
                              <Radio className="h-2.5 w-2.5" />
                              {report.sourceChannel}
                            </Badge>
                          )}
                        </div>
                        {report.summary && (
                          <p className="text-xs text-foreground mb-2">{report.summary}</p>
                        )}
                        {report.rootCauseAnalysis && (
                          <div className="mt-2 p-2 rounded-md bg-background/50 border border-dashed">
                            <div className="flex items-center gap-1 mb-1">
                              <Eye className="h-3 w-3 text-indigo-500" />
                              <span className="text-[10px] font-semibold text-indigo-700 dark:text-indigo-400 uppercase">Root Cause Analysis</span>
                            </div>
                            <p className="text-xs text-muted-foreground">{report.rootCauseAnalysis}</p>
                          </div>
                        )}
                        {report.recommendations && (
                          <div className="mt-2 flex items-start gap-1.5">
                            <Lightbulb className="h-3 w-3 text-amber-500 mt-0.5 shrink-0" />
                            <p className="text-xs text-foreground italic">{report.recommendations}</p>
                          </div>
                        )}
                        <div className="flex items-center gap-3 mt-2 text-[11px] text-muted-foreground">
                          <span className="flex items-center gap-1">
                            <Clock className="h-3 w-3" />
                            {report.lastSeenAt ? timeAgo(report.lastSeenAt) : report.createdAt ? timeAgo(report.createdAt) : "—"}
                          </span>
                          {report.confidence > 0 && (
                            <span>{report.confidence}% confidence</span>
                          )}
                          <span className="flex items-center gap-1">
                            <Hash className="h-3 w-3" />
                            {report.fingerprint.slice(0, 8)}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <SectionPagination page={reportsPageClamped} setPage={setReportsPage} total={reportsTotal} pageSize={SECTION_PAGE_SIZE} />
          </CardContent>
        </Card>
      )}

      {/* Anomaly Detection */}
      <Card className="shadow-sm">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              <CardTitle className="text-base flex items-center gap-2">Anomaly Detection <MetricInfo metricId="intel-anomalies" isDemo={summary?.demoFallback} /></CardTitle>
              <Badge variant="outline" className="text-[10px]">AI-Powered</Badge>
            </div>
            <Badge className="bg-amber-100 text-amber-800">{activeAnomalies.length} active</Badge>
          </div>
          <CardDescription>Real-time anomaly detection with root cause analysis and recurrence tracking</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {pagedAnomalies.map((anomaly) => {
              const config = SEVERITY_CONFIG[anomaly.severity] || SEVERITY_CONFIG.info;
              const SevIcon = config.icon;
              const isChronic = anomaly.noveltyScore === "chronic";
              return (
                <div key={anomaly.id} className={`p-4 rounded-xl border ${config.bg} ${config.border} ${isChronic ? "opacity-60" : ""}`}>
                  <div className="flex items-start gap-3">
                    <SevIcon className={`h-5 w-5 mt-0.5 shrink-0 ${config.text}`} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap mb-1">
                        <span className={`text-sm font-semibold ${config.text}`}>{anomaly.title}</span>
                        <Badge className={`${config.badge} text-[10px]`}>{anomaly.severity}</Badge>
                        <Badge variant="outline" className="text-[10px]">{anomaly.confidence}% confidence</Badge>
                        <RecurrenceBadge noveltyScore={anomaly.noveltyScore} recurrenceCount={anomaly.recurrenceCount} recurrenceIn7d={anomaly.recurrenceIn7d} />
                        {anomaly.type === "incident" && (
                          <Badge className="bg-red-100 text-red-700 text-[9px]">Incident</Badge>
                        )}
                        {anomaly.type === "situation_report" && (
                          <Badge className="bg-blue-100 text-blue-700 text-[9px]">Report</Badge>
                        )}
                        {anomaly.type === "carrier_outage" && (
                          <Badge className="bg-orange-100 text-orange-700 text-[9px]">Carrier</Badge>
                        )}
                        {anomaly.sourceChannel && (
                          <Badge variant="outline" className="text-[9px] gap-0.5">
                            <Radio className="h-2.5 w-2.5" />
                            {anomaly.sourceChannel}
                          </Badge>
                        )}
                        {(anomaly.sourceChannel?.startsWith("demo-") || anomaly.title?.startsWith("[DEMO]")) && (
                          <Badge className="bg-amber-100 text-amber-700 border-amber-300 text-[9px] gap-0.5">
                            <FlaskConical className="h-2.5 w-2.5" />
                            Simulated
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground mb-2">{anomaly.description}</p>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                        <div className="flex items-center gap-1">
                          <span className="text-muted-foreground">Baseline:</span>
                          <span className="font-medium">{anomaly.baseline}{anomaly.unit}</span>
                          <ArrowRight className="h-3 w-3 text-muted-foreground" />
                          <span className={`font-bold ${config.text}`}>{anomaly.current}{anomaly.unit}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <Eye className="h-3 w-3 text-muted-foreground" />
                          <span className="text-muted-foreground">Root cause:</span>
                          <span className="font-medium truncate">{anomaly.rootCause}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <Clock className="h-3 w-3 text-muted-foreground" />
                          <span className="text-muted-foreground">{timeAgo(anomaly.detectedAt)}</span>
                        </div>
                      </div>
                      <div className="mt-2 flex items-center gap-1.5 text-xs">
                        <Lightbulb className="h-3 w-3 text-amber-500" />
                        <span className="text-foreground italic">{anomaly.recommendation}</span>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <SectionPagination page={anomaliesPageClamped} setPage={setAnomaliesPage} total={anomaliesTotal} pageSize={SECTION_PAGE_SIZE} />
        </CardContent>
      </Card>
    </div>
  );
}

function RevenueAssuranceFindingsCard() {
  const { data: findings } = useQuery<Array<{ id: string; title: string; severity: string; status: string; cdrCount: number; amountAtRisk: string; detectedAt: string; findingType: string }>>({
    queryKey: ["/api/cdr-explorer/findings", "open"],
    queryFn: async () => {
      const res = await fetch(`/api/cdr-explorer/findings?status=open`);
      if (!res.ok) return [];
      return res.json();
    },
  });
  const open = findings || [];
  const totalRisk = open.reduce((s, f) => s + Number(f.amountAtRisk || 0), 0);
  const top = open.slice(0, 5);
  return (
    <Card className="border-l-4 border-l-emerald-500 shadow-sm">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4 text-emerald-600" />
            Revenue Assurance Findings
          </CardTitle>
          <a href="/admin/cdr-explorer" className="text-xs text-emerald-700 dark:text-emerald-400 hover:underline">
            Open CDR Explorer →
          </a>
        </div>
        <CardDescription className="text-xs">
          {open.length} open findings · ${totalRisk.toFixed(2)} amount at risk in the last 24 hours
        </CardDescription>
      </CardHeader>
      <CardContent>
        {top.length === 0 ? (
          <p className="text-xs text-muted-foreground">No open revenue-assurance findings.</p>
        ) : (
          <div className="space-y-1.5">
            {top.map((f) => (
              <div key={f.id} className="flex items-center justify-between text-xs border-b last:border-b-0 pb-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <Badge variant="outline" className="text-[9px]">{f.severity}</Badge>
                  <Badge variant="outline" className="text-[9px]">{f.findingType}</Badge>
                  <span className="truncate">{f.title}</span>
                </div>
                <span className="text-muted-foreground whitespace-nowrap">${Number(f.amountAtRisk).toFixed(2)}</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
