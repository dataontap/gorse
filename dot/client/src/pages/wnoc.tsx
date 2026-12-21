import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Activity, AlertCircle, Globe, TrendingUp, TrendingDown, Users, Building2, Wifi, Shield, Database, Plus, Edit, Trash2, Power, PowerOff, RefreshCw, MapPin, Signal, BarChart3, Brain, HelpCircle, Gauge, Minus, Zap, BookOpen, Play, Info, ChevronRight, ArrowLeft, Bell, ChevronLeft, Lightbulb, CheckCircle2, Satellite } from "lucide-react";
import { SATELLITE_USAGE_MOCK, SATELLITE_THEME } from "@/lib/satellite-usage-mock";
import { MetricComparisonBar } from "@/components/satellite-kpi";
import NetworkOverview from "@/components/network-overview";
import { MetricInfo } from "@/components/metric-info";
import { Link, useLocation } from "wouter";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import WnocIntelligenceTab from "@/components/wnoc-intelligence-tab";
import { Network360AgentChat } from "@/components/scoped-agents";
import { SubscriberRevenueSection } from "@/components/SubscriberRevenueSection";
import WnocUniversalObservability from "@/components/wnoc-universal-observability";
import { ScopedSupportKpis } from "@/components/scoped-support-kpis";
import { CodeDeploymentsView, type GitActivityPeriodHours } from "@/components/code-deployments-view";

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

const TAB_TOOLTIPS: Record<string, string> = {
  "api-health": "Monitor API call volumes, success rates, error trends, and response times across all endpoints",
  "user-health": "View detailed user activity logs including login events, actions, and session history",
  "network": "Real-time network coverage map with regional quality monitoring and signal analysis",
  "subscribers": "Subscriber growth and revenue analytics: gross/net adds, churn, cohorts, add-on usage, and ARPU per brand",
  "support-kpis": "Support ticket KPIs including resolution times, SLA compliance, and agent performance",
  "intelligence": "AI-powered insights and anomaly detection for proactive network management",
  "world-monitor": "Global cloud infrastructure status from major providers with live incident tracking",
  "benchmarks": "Compare current network performance against 90-day averages and industry standards",
  "data-sources": "Manage and monitor data feed connections, sensor streams, and API integrations",
  "observability": "Analyze authorized network evidence, manage observational segments, compare quality, and review source health",
  "alerts": "Browse all ingested network alerts with severity, status, and source details",
};

const GUIDE_SECTIONS = [
  {
    id: "overview",
    title: "Dashboard Overview",
    icon: Activity,
    description: "The WNOC provides a real-time view of your entire wireless network operation. Use the time range selector (1H, 6H, 12H, 24H, 48H, 7D, 30D) at the top to adjust the monitoring window for all metrics.",
    videoUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    tips: [
      "Start with the 24-hour view for a balanced overview of recent activity",
      "Switch to 1 Hour when investigating active incidents",
      "Use 30 Days for trend analysis and capacity planning",
    ],
  },
  {
    id: "apis",
    title: "APIs Tab",
    icon: Activity,
    description: "Monitor all API endpoints with real-time metrics. Track total calls, success rates, errors, and response times. The geographic distribution shows where traffic originates, helping identify regional issues.",
    videoUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    tips: [
      "Watch the success rate — anything below 99% may indicate an issue",
      "Check the Top 10 Errors table to spot recurring problems",
      "Use geographic data to identify region-specific outages",
    ],
  },
  {
    id: "user-logs",
    title: "User Logs Tab",
    icon: Users,
    description: "Detailed audit trail of all user actions. Every login, logout, and key action is logged with timestamps, IP addresses, and device information for security and compliance purposes.",
    videoUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    tips: [
      "Filter by action type to quickly find specific events",
      "Check IP addresses for suspicious login patterns",
      "Use pagination to browse through historical records",
    ],
  },
  {
    id: "network",
    title: "Network & Coverage Tab",
    icon: Signal,
    description: "Interactive coverage map showing network quality across regions. View signal strength, latency, packet loss, and uptime metrics for each coverage area.",
    videoUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    tips: [
      "Red zones indicate areas needing immediate attention",
      "Click on regions for detailed breakdowns",
      "Cross-reference with the Benchmarks tab for historical context",
    ],
  },
  {
    id: "benchmarks",
    title: "Benchmarks Tab",
    icon: Gauge,
    description: "Compare your current network performance against 90-day historical averages and industry standards. Metrics include speed, latency, packet loss, availability, peak speed, and disconnections for each network type.",
    videoUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    tips: [
      "Green indicators mean you're meeting or exceeding standards",
      "Yellow/red means performance is below expected thresholds",
      "Use this data for SLA reporting and infrastructure planning",
    ],
  },
  {
    id: "world-monitor",
    title: "World Monitor Tab",
    icon: Globe,
    description: "Live integration with global cloud infrastructure monitoring. Tracks major cloud providers (AWS, GCP, Azure, etc.) and correlates their status with your network performance.",
    videoUrl: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    tips: [
      "Check this first when you notice widespread performance degradation",
      "Live data feeds refresh every 30 seconds",
      "Impact analysis shows how provider issues affect your services",
    ],
  },
];

function WNOCGuideDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [activeSection, setActiveSection] = useState("overview");
  const currentSection = GUIDE_SECTIONS.find(s => s.id === activeSection) || GUIDE_SECTIONS[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[85vh] overflow-hidden flex flex-col p-0">
        <DialogHeader className="px-6 pt-6 pb-4 border-b">
          <DialogTitle className="flex items-center gap-2 text-xl">
            <BookOpen className="h-5 w-5 text-primary" />
            WNOC Guide
          </DialogTitle>
          <DialogDescription>
            Learn how to use the Wireless Network Operations Center effectively
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-1 overflow-hidden">
          <div className="w-56 border-r bg-muted/30 overflow-y-auto p-3 space-y-1 hidden md:block">
            {GUIDE_SECTIONS.map((section) => {
              const Icon = section.icon;
              return (
                <button
                  key={section.id}
                  onClick={() => setActiveSection(section.id)}
                  className={`w-full text-left px-3 py-2.5 rounded-lg text-sm flex items-center gap-2.5 transition-colors ${
                    activeSection === section.id
                      ? 'bg-primary text-primary-foreground font-medium'
                      : 'hover:bg-muted text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{section.title}</span>
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-6 space-y-6">
            <div className="md:hidden">
              <select
                value={activeSection}
                onChange={(e) => setActiveSection(e.target.value)}
                className="w-full p-2 rounded-lg border bg-background text-sm"
              >
                {GUIDE_SECTIONS.map((section) => (
                  <option key={section.id} value={section.id}>{section.title}</option>
                ))}
              </select>
            </div>

            <div>
              <h3 className="text-lg font-bold flex items-center gap-2 mb-3">
                {(() => { const Icon = currentSection.icon; return <Icon className="h-5 w-5 text-primary" />; })()}
                {currentSection.title}
              </h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                {currentSection.description}
              </p>
            </div>

            <div className="rounded-xl overflow-hidden border bg-black aspect-video flex items-center justify-center relative group cursor-pointer">
              <div className="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-black/60" />
              <div className="text-center z-10">
                <div className="w-16 h-16 rounded-full bg-primary/90 flex items-center justify-center mx-auto mb-3 group-hover:bg-primary transition-colors shadow-lg">
                  <Play className="h-7 w-7 text-primary-foreground ml-1" />
                </div>
                <p className="text-white/90 text-sm font-medium">Video Tutorial</p>
                <p className="text-white/50 text-xs mt-1">Coming soon</p>
              </div>
            </div>

            <div className="space-y-3">
              <h4 className="text-sm font-bold flex items-center gap-2">
                <Info className="h-4 w-4 text-blue-500" />
                Tips & Best Practices
              </h4>
              <div className="space-y-2">
                {currentSection.tips.map((tip, index) => (
                  <div key={index} className="flex items-start gap-3 p-3 rounded-lg bg-blue-50/50 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900/30">
                    <ChevronRight className="h-4 w-4 text-blue-500 mt-0.5 shrink-0" />
                    <span className="text-sm text-foreground">{tip}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type TimeRangeValue = '1' | '6' | '12' | '24' | '48' | '168' | '720';
const TIME_RANGE_VALUES: readonly TimeRangeValue[] = ['1', '6', '12', '24', '48', '168', '720'];
const DEFAULT_TIME_RANGE: TimeRangeValue = '1';

// URL query-param keys used to persist the WNOC time-range selection and the
// Live auto-refresh toggle across reloads and to support deep-linking. Prefixed
// to avoid clashing with the observability scope params
// (obsOrg/obsBrand/obsUser).
const TIME_RANGE_QS_KEY = 'wnocRange';
const LIVE_QS_KEY = 'wnocLive';

// Known WNOC tab identifiers, kept in sync with the <TabsTrigger value="…">
// values below. The first entry is the default tab shown at bare `/wnoc`.
const WNOC_TABS = [
  "intelligence",
  "alerts",
  "api-health",
  "user-health",
  "network",
  "observability",
  "subscribers",
  "support-kpis",
  "world-monitor",
  "benchmarks",
  "data-sources",
] as const;
type WnocTab = (typeof WNOC_TABS)[number];
const DEFAULT_TAB: WnocTab = "intelligence";

// Derive the active tab from a wouter location like `/wnoc/network`. Unknown or
// missing segments fall back to the default tab so a bad deep link never errors.
function readTabFromPath(pathname: string): WnocTab {
  const match = pathname.match(/^\/wnoc(?:\/([^/?#]+))?/);
  const segment = match?.[1];
  return segment && (WNOC_TABS as readonly string[]).includes(segment)
    ? (segment as WnocTab)
    : DEFAULT_TAB;
}

function readTimeRangeFromUrl(): TimeRangeValue {
  if (typeof window === "undefined") return DEFAULT_TIME_RANGE;
  const value = new URLSearchParams(window.location.search).get(TIME_RANGE_QS_KEY);
  return value && (TIME_RANGE_VALUES as readonly string[]).includes(value)
    ? (value as TimeRangeValue)
    : DEFAULT_TIME_RANGE;
}

function readLiveFromUrl(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get(LIVE_QS_KEY) === '1';
}

// Mirror a single query param into the URL (replaceState so we don't add
// history entries or trigger a client-side navigation), preserving all other
// params. Passing an empty value drops the key to keep the URL clean.
function writeParamToUrl(key: string, value: string): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (value) params.set(key, value);
  else params.delete(key);
  const qs = params.toString();
  const newUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
  window.history.replaceState(window.history.state, "", newUrl);
}

export default function WNOC() {
  const [location, setLocation] = useLocation();
  const [timeRange, setTimeRange] = useState<TimeRangeValue>(() => readTimeRangeFromUrl());
  const [isLive, setIsLive] = useState<boolean>(() => readLiveFromUrl());

  // The active tab is driven entirely by the URL path segment so it can be
  // deep-linked (e.g. /wnoc/network). Unknown/missing segments fall back to the
  // default tab.
  const activeTab = readTabFromPath(location);

  // Switching tabs updates the path to /wnoc/<tab> (default tab collapses to the
  // bare /wnoc to keep the URL clean), preserving existing query params and
  // using a replace-style navigation so we don't spam browser history.
  const handleTabChange = (tab: string) => {
    const path = tab === DEFAULT_TAB ? "/wnoc" : `/wnoc/${tab}`;
    const search = typeof window !== "undefined" ? window.location.search : "";
    setLocation(`${path}${search}`, { replace: true });
  };

  // Persist the chosen time range and Live toggle to the URL so they survive
  // reloads / tab switches and can be deep-linked. Defaults are dropped from
  // the URL to keep it clean when nothing has been chosen.
  useEffect(() => {
    writeParamToUrl(TIME_RANGE_QS_KEY, timeRange === DEFAULT_TIME_RANGE ? '' : timeRange);
  }, [timeRange]);
  useEffect(() => {
    writeParamToUrl(LIVE_QS_KEY, isLive ? '1' : '');
  }, [isLive]);
  const [userLogsPage, setUserLogsPage] = useState(1);
  const [guideOpen, setGuideOpen] = useState(false);
  const [subRevBrandId, setSubRevBrandId] = useState("all");
  const userLogsPerPage = 10;

  // Check user authentication and admin role
  const { data: user, isLoading: userLoading, error: userError } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    staleTime: 0,
    retry: false,
  });

  // If there's an auth error, redirect to login
  if (userError) {
    window.location.href = "/login";
    return null;
  }

  // Loading state
  if (userLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-muted-foreground">Loading...</p>
      </div>
    );
  }

  // Staff-only page: agents get read access (Task #606); admin/owner keep
  // the extra Data Sources management tab.
  const isStaff = !!user && (user.role === "agent" || user.role === "admin" || user.role === "owner");
  const isAdminView = !!user && (user.role === "admin" || user.role === "owner");
  if (!user || !isStaff) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-red-50 to-orange-50">
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-red-600">
              <Shield className="h-5 w-5" />
              Access Denied
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground mb-4">
              You don't have permission to access the Network Operations Center. This feature is restricted to administrators only.
            </p>
            <Link href="/home">
              <Button variant="outline" className="w-full">
                Back to Home
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Fetch API Health Metrics
  const { data: apiHealth1hr, isLoading: isLoadingHealth1hr } = useQuery({
    queryKey: ['/api/wnoc/api-health', 1],
    enabled: isStaff,
  });

  const { data: apiHealth24hr, isLoading: isLoadingHealth24hr } = useQuery({
    queryKey: ['/api/wnoc/api-health', 24],
    enabled: isStaff,
  });

  const { data: apiHealth30d, isLoading: isLoadingHealth30d } = useQuery({
    queryKey: ['/api/wnoc/api-health', 720], // 30 days = 720 hours
    enabled: isStaff,
  });

  // Fetch Top Errors
  const { data: topErrors, isLoading: isLoadingErrors } = useQuery({
    queryKey: ['/api/wnoc/top-errors', timeRange],
    enabled: isStaff,
    refetchInterval: isLive ? 30000 : false,
  });

  // Fetch API Calls by Location
  const { data: locationData, isLoading: isLoadingLocations } = useQuery({
    queryKey: ['/api/wnoc/api-calls-by-location', timeRange],
    enabled: isStaff,
    refetchInterval: isLive ? 30000 : false,
  });

  // Fetch API Call Insights
  const { data: insights, isLoading: isLoadingInsights } = useQuery({
    queryKey: ['/api/wnoc/api-call-insights', timeRange],
    enabled: isStaff,
    refetchInterval: isLive ? 30000 : false,
  });

  // Fetch User Activity
  const { data: userActivity, isLoading: isLoadingActivity } = useQuery({
    queryKey: ['/api/wnoc/user-activity', timeRange],
    enabled: isStaff,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: true,
    refetchInterval: isLive ? 30000 : false,
  });

  const { data: userGeoSummary } = useQuery<any>({
    queryKey: ['/api/wnoc/user-geo-summary', timeRange],
    enabled: isStaff,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: true,
    refetchInterval: isLive ? 30000 : false,
  });

  // Fetch World Monitor Data
  const { data: worldMonitorData, isLoading: isLoadingWorldMonitor, error: worldMonitorError } = useQuery({
    queryKey: ['/api/wnoc/intelligence/world-monitor'],
    enabled: isStaff,
    queryFn: async () => {
      console.log("[WNOC] Fetching World Monitor data...");
      const response = await fetch('/api/wnoc/intelligence/world-monitor');
      if (!response.ok) {
        const errorText = await response.text();
        console.error("[WNOC] World Monitor fetch failed:", response.status, errorText);
        throw new Error(`Failed to fetch world monitor data: ${response.status}`);
      }
      const data = await response.json();
      console.log("[WNOC] World Monitor data received:", data);
      return data;
    },
    refetchInterval: 30000,
  });

  // Fetch Ticket Stats
  const { data: ticketStats, isLoading: isLoadingTickets } = useQuery<{
    total: number;
    open: number;
    resolved: number;
    slaBreached: number;
  }>({
    queryKey: ["/api/crm/tickets/stats"],
    enabled: isStaff,
  });

  const getCurrentMetrics = () => {
    const h = Number(timeRange);
    if (h <= 1) return apiHealth1hr;
    if (h <= 24) return apiHealth24hr;
    return apiHealth30d;
  };

  const currentMetrics = getCurrentMetrics() as any;
  const successRate = currentMetrics?.totalCalls
    ? ((currentMetrics.successCalls / currentMetrics.totalCalls) * 100).toFixed(1)
    : '0.0';

  return (
    <TooltipProvider delayDuration={300}>
    <div className="container mx-auto p-4 sm:p-6 space-y-6" data-testid="page-wnoc">
      <WNOCGuideDialog open={guideOpen} onOpenChange={setGuideOpen} />
      <Link href={isAdminView ? "/admin" : "/agent"}>
        <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground hover:text-foreground -ml-2 mb-2">
          <ArrowLeft className="h-4 w-4" />
          {isAdminView ? "Back to Admin" : "Back to Support Queue"}
        </Button>
      </Link>
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="w-full">
          <h1 className="text-2xl sm:text-3xl font-bold break-words" data-testid="text-wnoc-title">
            Wireless Network Operations Center
          </h1>
          <p className="text-muted-foreground mt-1 text-sm sm:text-base">
            Real-time monitoring and analytics for network operations
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 w-full sm:w-auto min-w-0 sm:min-w-[520px] md:min-w-[640px] lg:min-w-[760px] xl:min-w-[860px] justify-end">
          {([
            { value: '1', label: '1H' },
            { value: '6', label: '6H' },
            { value: '12', label: '12H' },
            { value: '24', label: '24H' },
            { value: '48', label: '48H' },
            { value: '168', label: '7D' },
            { value: '720', label: '30D' },
          ] as const).map((opt) => (
            <button
              key={opt.value}
              onClick={() => setTimeRange(opt.value)}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                timeRange === opt.value ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'
              }`}
            >
              {opt.label}
            </button>
          ))}
          <button
            onClick={() => {
              const next = !isLive;
              setIsLive(next);
              if (next) {
                queryClient.invalidateQueries({
                  predicate: (query) => {
                    const key = query.queryKey[0];
                    return typeof key === 'string' && key.startsWith('/api/wnoc');
                  },
                });
              }
            }}
            aria-pressed={isLive}
            className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors flex items-center gap-1.5 ${
              isLive
                ? 'bg-green-600 hover:bg-green-700 text-white'
                : 'bg-muted hover:bg-muted/80'
            }`}
          >
            <span className="relative flex h-2 w-2">
              {isLive && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-300 opacity-75"></span>
              )}
              <span className={`relative inline-flex rounded-full h-2 w-2 ${isLive ? 'bg-green-300' : 'bg-muted-foreground'}`}></span>
            </span>
            LIVE
          </button>
        </div>
      </div>

      <Tabs
        value={activeTab === "data-sources" && !isAdminView ? DEFAULT_TAB : activeTab}
        onValueChange={handleTabChange}
        className="space-y-4"
      >
        <div className="w-full overflow-x-auto pb-2 scrollbar-hide">
          <TabsList className="w-full sm:w-auto flex min-w-max">
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="intelligence" data-testid="tab-intelligence" className="flex-1 sm:flex-none">
                  <Brain className="w-4 h-4 mr-2" />
                  Intelligence
                  <HelpCircle 
                    className="h-3 w-3 ml-1.5 text-blue-400 cursor-pointer hover:text-blue-600 transition-colors" 
                    onClick={(e: React.MouseEvent) => {
                      e.stopPropagation();
                      const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                      if (pill) pill.click();
                      setTimeout(() => {
                        const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                        if (textarea) {
                          textarea.value = "How does WNOC Intelligence work and what insights can I get from the network monitoring?";
                          const event = new Event('input', { bubbles: true });
                          textarea.dispatchEvent(event);
                        }
                      }, 500);
                    }}
                  />
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["intelligence"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="alerts" data-testid="tab-alerts" className="flex-1 sm:flex-none">
                  <Bell className="w-4 h-4 mr-2" />
                  Alerts
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["alerts"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="api-health" data-testid="tab-api-health" className="flex-1 sm:flex-none">
                  <Activity className="w-4 h-4 mr-2" />
                  APIs
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["api-health"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="user-health" data-testid="tab-user-health" className="flex-1 sm:flex-none">
                  <Users className="w-4 h-4 mr-2" />
                  User Logs
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["user-health"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="network" data-testid="tab-network" className="flex-1 sm:flex-none">
                  <Signal className="w-4 h-4 mr-2" />
                  Network
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["network"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="observability" data-testid="tab-observability" className="flex-1 sm:flex-none">
                  <BarChart3 className="w-4 h-4 mr-2" />
                  Observability
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["observability"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="subscribers" data-testid="tab-subscribers" className="flex-1 sm:flex-none">
                  <Users className="w-4 h-4 mr-2" />
                  Subscribers &amp; Revenues
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["subscribers"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="support-kpis" data-testid="tab-support-kpis" className="flex-1 sm:flex-none">
                  <Shield className="h-4 w-4 mr-1" />
                  Support KPIs
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["support-kpis"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="world-monitor" data-testid="tab-world-monitor" className="flex-1 sm:flex-none">
                  <Globe className="w-4 h-4 mr-2" />
                  World Monitor
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["world-monitor"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="benchmarks" data-testid="tab-benchmarks" className="flex-1 sm:flex-none">
                  <Gauge className="w-4 h-4 mr-2" />
                  Benchmarks
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["benchmarks"]}</TooltipContent>
            </Tooltip>
            {isAdminView && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <TabsTrigger value="data-sources" data-testid="tab-data-sources" className="flex-1 sm:flex-none">
                    <Database className="w-4 h-4 mr-2" />
                    Data Sources
                  </TabsTrigger>
                </TooltipTrigger>
                <TooltipContent side="bottom">{TAB_TOOLTIPS["data-sources"]}</TooltipContent>
              </Tooltip>
            )}

            <div className="h-6 w-[1px] bg-border mx-2" />

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setGuideOpen(true)}
                  className="h-9 px-3 gap-2 shrink-0 hover:bg-muted font-medium"
                >
                  <BookOpen className="h-4 w-4" />
                  Guide
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Open the WNOC guide with video tutorials and tips</TooltipContent>
            </Tooltip>
          </TabsList>
        </div>

        {/* API Health Tab */}
        <TabsContent value="api-health" className="space-y-4">
          <div className="grid grid-cols-1 xs:grid-cols-2 md:grid-cols-4 gap-4 mb-6">
              <Card className="bg-gradient-to-br from-blue-50 to-indigo-50 border-blue-200">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-2">
                    <Shield className="h-4 w-4 text-blue-600" />
                    Support Status
                    <MetricInfo metricId="wnoc-support-status" />
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingTickets ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="flex items-baseline gap-2">
                      <span className="text-xl sm:text-2xl font-bold text-blue-700">{ticketStats?.open || 0}</span>
                      <span className="text-[10px] sm:text-xs text-blue-600">Active Tickets</span>
                    </div>
                  )}
                </CardContent>
              </Card>
              <Card className="bg-gradient-to-br from-green-50 to-emerald-50 border-green-200">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 text-green-600" />
                    SLA Compliance
                    <MetricInfo metricId="wnoc-sla-compliance" />
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingTickets ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="flex items-baseline gap-2">
                      <span className="text-xl sm:text-2xl font-bold text-green-700">
                        {ticketStats?.total ? Math.round(((ticketStats.total - ticketStats.slaBreached) / ticketStats.total) * 100) : 100}%
                      </span>
                      <span className="text-[10px] sm:text-xs text-green-600">On-Time</span>
                    </div>
                  )}
                </CardContent>
              </Card>
          </div>
          {/* Metrics Overview */}
          <div className="grid grid-cols-1 xs:grid-cols-2 md:grid-cols-4 gap-4">
              <Card data-testid="card-total-calls">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-1">Total API Calls <MetricInfo metricId="wnoc-total-calls" /></CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingHealth1hr || isLoadingHealth24hr || isLoadingHealth30d ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="text-xl sm:text-2xl font-bold" data-testid="text-total-calls">
                      {currentMetrics?.totalCalls || 0}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card data-testid="card-success-rate">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-1">Success Rate <MetricInfo metricId="wnoc-success-rate" /></CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingHealth1hr || isLoadingHealth24hr || isLoadingHealth30d ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="text-xl sm:text-2xl font-bold text-green-600" data-testid="text-success-rate">
                      {successRate}%
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card data-testid="card-error-count">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-1">Total Errors <MetricInfo metricId="wnoc-total-errors" /></CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingHealth1hr || isLoadingHealth24hr || isLoadingHealth30d ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="text-xl sm:text-2xl font-bold text-red-600" data-testid="text-error-count">
                      {currentMetrics?.errorCalls || 0}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card data-testid="card-avg-duration">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-1">Avg Response Time <MetricInfo metricId="wnoc-avg-response" /></CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingHealth1hr || isLoadingHealth24hr || isLoadingHealth30d ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="text-xl sm:text-2xl font-bold" data-testid="text-avg-duration">
                      {currentMetrics?.avgDuration ? Math.round(Number(currentMetrics.avgDuration)) : 0}ms
                    </div>
                  )}
                </CardContent>
              </Card>
          </div>

          {/* Top Errors */}
          <Card data-testid="card-top-errors">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <AlertCircle className="w-5 h-5" />
                Top 10 Errors
                <MetricInfo metricId="wnoc-top-errors" />
              </CardTitle>
              <CardDescription>Most frequent errors in the selected time range</CardDescription>
            </CardHeader>
            <CardContent>
              {isLoadingErrors ? (
                <div className="space-y-2">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-12 w-full" />
                  ))}
                </div>
              ) : topErrors && Array.isArray(topErrors) && topErrors.length > 0 ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Error Type</TableHead>
                      <TableHead>Message</TableHead>
                      <TableHead>Status Code</TableHead>
                      <TableHead className="text-right">Count</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {topErrors.map((error: any, index: number) => (
                      <TableRow key={index} data-testid={`row-error-${index}`}>
                        <TableCell>
                          <Badge variant="destructive" data-testid={`badge-error-type-${index}`}>
                            {error.errorType}
                          </Badge>
                        </TableCell>
                        <TableCell className="max-w-md truncate" data-testid={`text-error-message-${index}`}>
                          {error.errorMessage || 'N/A'}
                        </TableCell>
                        <TableCell data-testid={`text-status-code-${index}`}>{error.statusCode}</TableCell>
                        <TableCell className="text-right font-semibold" data-testid={`text-error-count-${index}`}>
                          {error.count}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <div className="text-center py-8 text-muted-foreground" data-testid="text-no-errors">
                  No errors found in this time range
                </div>
              )}
            </CardContent>
          </Card>

          {/* Geo Map & Insights */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Geographic Distribution */}
            <Card data-testid="card-geo-distribution">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Globe className="w-5 h-5" />
                  Geographic Distribution
                  <MetricInfo metricId="wnoc-geo-distribution" />
                </CardTitle>
                <CardDescription>API calls by location</CardDescription>
              </CardHeader>
              <CardContent>
                {isLoadingLocations ? (
                  <div className="space-y-2">
                    {[1, 2, 3].map((i) => (
                      <Skeleton key={i} className="h-12 w-full" />
                    ))}
                  </div>
                ) : locationData && Array.isArray(locationData) && locationData.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Location</TableHead>
                        <TableHead className="text-right">Total</TableHead>
                        <TableHead className="text-right">Success</TableHead>
                        <TableHead className="text-right">Errors</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {locationData.slice(0, 10).map((location: any, index: number) => (
                        <TableRow key={index} data-testid={`row-location-${index}`}>
                          <TableCell data-testid={`text-location-${index}`}>
                            <div className="flex items-center gap-2">
                              {location.city}, {location.country} ({location.countryCode})
                              {location.hasUserActivity && (
                                <Tooltip>
                                  <TooltipTrigger>
                                    <Users className="h-3.5 w-3.5 text-blue-500 fill-blue-500/10" />
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    Actual customer activity detected in this location
                                  </TooltipContent>
                                </Tooltip>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-right" data-testid={`text-location-total-${index}`}>
                            {location.totalCalls}
                          </TableCell>
                          <TableCell className="text-right text-green-600" data-testid={`text-location-success-${index}`}>
                            {location.successCalls}
                          </TableCell>
                          <TableCell className="text-right text-red-600" data-testid={`text-location-errors-${index}`}>
                            {location.errorCalls}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <div className="text-center py-8 text-muted-foreground" data-testid="text-no-location-data">
                    No location data available
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Insights by User */}
            <Card data-testid="card-user-insights">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <TrendingUp className="w-5 h-5" />
                  Top Users by API Calls
                  <MetricInfo metricId="wnoc-top-users" />
                </CardTitle>
                <CardDescription>Most active users</CardDescription>
              </CardHeader>
              <CardContent>
                {isLoadingInsights ? (
                  <div className="space-y-2">
                    {[1, 2, 3].map((i) => (
                      <Skeleton key={i} className="h-12 w-full" />
                    ))}
                  </div>
                ) : (insights as any)?.byUser && Array.isArray((insights as any).byUser) && (insights as any).byUser.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>User</TableHead>
                        <TableHead className="text-right">Total</TableHead>
                        <TableHead className="text-right">Success</TableHead>
                        <TableHead className="text-right">Errors</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(insights as any).byUser.slice(0, 10).map((user: any, index: number) => (
                        <TableRow key={index} data-testid={`row-user-insight-${index}`}>
                          <TableCell data-testid={`text-user-name-${index}`}>
                            {user.userName || user.userEmail || 'Unknown User'}
                          </TableCell>
                          <TableCell className="text-right" data-testid={`text-user-total-${index}`}>
                            {user.totalCalls}
                          </TableCell>
                          <TableCell className="text-right text-green-600" data-testid={`text-user-success-${index}`}>
                            {user.successCalls}
                          </TableCell>
                          <TableCell className="text-right text-red-600" data-testid={`text-user-errors-${index}`}>
                            {user.errorCalls}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <div className="text-center py-8 text-muted-foreground" data-testid="text-no-user-insights">
                    No user activity data available
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* User Health Tab */}
        <TabsContent value="user-health" className="space-y-4">
          {userGeoSummary && (userGeoSummary.countryBreakdown?.length > 0 || userGeoSummary.ispBreakdown?.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Globe className="h-4 w-4 text-blue-500" />
                    Users by Country
                    <MetricInfo metricId="wnoc-users-by-country" />
                  </CardTitle>
                  <CardDescription>{userGeoSummary.totalUsersWithGeo} of {userGeoSummary.totalUsers} users with location data</CardDescription>
                </CardHeader>
                <CardContent>
                  {userGeoSummary.countryBreakdown?.length > 0 ? (
                    <div className="space-y-2">
                      {userGeoSummary.countryBreakdown.slice(0, 8).map((item: any) => (
                        <div key={item.country} className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <MapPin className="h-3 w-3 text-muted-foreground" />
                            <span className="text-sm">{item.country}</span>
                          </div>
                          <Badge variant="secondary">{item.count}</Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">No country data yet</p>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Wifi className="h-4 w-4 text-green-500" />
                    Users by ISP
                    <MetricInfo metricId="wnoc-users-by-isp" />
                  </CardTitle>
                  <CardDescription>Internet service provider distribution</CardDescription>
                </CardHeader>
                <CardContent>
                  {userGeoSummary.ispBreakdown?.length > 0 ? (
                    <div className="space-y-2">
                      {userGeoSummary.ispBreakdown.slice(0, 8).map((item: any) => (
                        <div key={item.isp} className="flex items-center justify-between">
                          <span className="text-sm truncate max-w-[200px]" title={item.isp}>{item.isp}</span>
                          <Badge variant="secondary">{item.count}</Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">No ISP data yet</p>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {userGeoSummary?.users?.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <Users className="h-4 w-4 text-purple-500" />
                  User Connection Details
                  <MetricInfo metricId="wnoc-user-connections" />
                </CardTitle>
                <CardDescription>Last known ISP and location for each user</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>User</TableHead>
                        <TableHead>Country</TableHead>
                        <TableHead>City</TableHead>
                        <TableHead>ISP</TableHead>
                        <TableHead>IP</TableHead>
                        <TableHead>Last Seen</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(userGeoSummary.users || []).map((u: any) => (
                        <TableRow key={u.id}>
                          <TableCell>
                            <div>
                              <p className="font-medium text-sm">{u.name || 'Unknown'}</p>
                              <p className="text-xs text-muted-foreground">{u.email}</p>
                            </div>
                          </TableCell>
                          <TableCell>
                            {u.lastCountry ? (
                              <div className="flex items-center gap-1">
                                <Globe className="h-3 w-3 text-blue-500" />
                                <span className="text-sm">{u.lastCountry}</span>
                              </div>
                            ) : <span className="text-muted-foreground text-sm">-</span>}
                          </TableCell>
                          <TableCell className="text-sm">{u.lastCity || '-'}</TableCell>
                          <TableCell>
                            {u.lastIsp ? (
                              <span className="text-sm truncate max-w-[180px] block" title={u.lastIsp}>{u.lastIsp}</span>
                            ) : <span className="text-muted-foreground text-sm">-</span>}
                          </TableCell>
                          <TableCell className="font-mono text-xs">{u.lastIp || '-'}</TableCell>
                          <TableCell className="text-sm">
                            {u.lastSeenAt ? new Date(u.lastSeenAt).toLocaleString() : '-'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          )}

          <Card data-testid="card-user-activity">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                User Activity Logs
                <MetricInfo metricId="wnoc-user-activity" />
              </CardTitle>
              <CardDescription>Recent user actions with ISP and location tracking</CardDescription>
            </CardHeader>
            <CardContent>
              {isLoadingActivity ? (
                <div className="space-y-2">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <Skeleton key={i} className="h-16 w-full" />
                  ))}
                </div>
              ) : userActivity && Array.isArray(userActivity) && userActivity.length > 0 ? (
                <>
                  <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>User</TableHead>
                        <TableHead>Action</TableHead>
                        <TableHead>Country</TableHead>
                        <TableHead>ISP</TableHead>
                        <TableHead>IP Address</TableHead>
                        <TableHead>Time</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {userActivity
                        .slice((userLogsPage - 1) * userLogsPerPage, userLogsPage * userLogsPerPage)
                        .map((activity: any, index: number) => (
                        <TableRow key={activity.id} data-testid={`row-activity-${index}`}>
                          <TableCell data-testid={`text-activity-user-${index}`}>
                            {activity.userName || activity.userEmail || 'Unknown'}
                          </TableCell>
                          <TableCell data-testid={`text-activity-action-${index}`}>
                            <Badge variant="outline">{activity.action}</Badge>
                          </TableCell>
                          <TableCell>
                            {activity.country ? (
                              <div className="flex items-center gap-1">
                                <Globe className="h-3 w-3 text-blue-500" />
                                <span className="text-sm">{activity.city ? `${activity.city}, ${activity.country}` : activity.country}</span>
                              </div>
                            ) : <span className="text-muted-foreground text-sm">-</span>}
                          </TableCell>
                          <TableCell>
                            <span className="text-sm truncate max-w-[150px] block" title={activity.isp || ''}>{activity.isp || '-'}</span>
                          </TableCell>
                          <TableCell data-testid={`text-activity-ip-${index}`}>
                            <span className="font-mono text-xs">{activity.ipAddress || 'N/A'}</span>
                          </TableCell>
                          <TableCell data-testid={`text-activity-time-${index}`}>
                            {new Date(activity.createdAt).toLocaleString()}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  </div>
                  {userActivity.length > userLogsPerPage && (
                    <div className="flex items-center justify-between pt-4 border-t mt-4">
                      <p className="text-sm text-muted-foreground">
                        Showing {((userLogsPage - 1) * userLogsPerPage) + 1}–{Math.min(userLogsPage * userLogsPerPage, userActivity.length)} of {userActivity.length} entries
                      </p>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setUserLogsPage(p => Math.max(1, p - 1))}
                          disabled={userLogsPage === 1}
                        >
                          Previous
                        </Button>
                        {Array.from({ length: Math.ceil(userActivity.length / userLogsPerPage) }, (_, i) => i + 1)
                          .filter(page => {
                            const totalPages = Math.ceil(userActivity.length / userLogsPerPage);
                            return page === 1 || page === totalPages || Math.abs(page - userLogsPage) <= 1;
                          })
                          .reduce<(number | string)[]>((acc, page, idx, arr) => {
                            if (idx > 0 && page - (arr[idx - 1] as number) > 1) acc.push('...');
                            acc.push(page);
                            return acc;
                          }, [])
                          .map((item, idx) =>
                            item === '...' ? (
                              <span key={`ellipsis-${idx}`} className="px-1 text-muted-foreground">...</span>
                            ) : (
                              <Button
                                key={item}
                                variant={userLogsPage === item ? "default" : "outline"}
                                size="sm"
                                className="min-w-[36px]"
                                onClick={() => setUserLogsPage(item as number)}
                              >
                                {item}
                              </Button>
                            )
                          )}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setUserLogsPage(p => Math.min(Math.ceil(userActivity.length / userLogsPerPage), p + 1))}
                          disabled={userLogsPage >= Math.ceil(userActivity.length / userLogsPerPage)}
                        >
                          Next
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-center py-8 text-muted-foreground" data-testid="text-no-activity">
                  No user activity in this time range
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>


        {/* Network Tab */}
        <TabsContent value="network" className="space-y-6">
          <Network360AgentChat />
          <NetworkOverview timeRange={timeRange} isLive={isLive} />
        </TabsContent>

        <TabsContent value="observability" className="space-y-4">
          <WnocUniversalObservability
            timeRange={timeRange}
            isLive={isLive}
            isAdmin={isAdminView}
            isOwner={user.role === "owner"}
          />
          {isAdminView && (
            <CodeDeploymentsView
              periodHours={Number(timeRange) as GitActivityPeriodHours}
              isLive={isLive}
              authorized={isAdminView}
            />
          )}
        </TabsContent>

        {/* Subscribers & Revenues Tab (Task #567) */}
        <TabsContent value="subscribers" className="space-y-4">
          <SubscriberRevenueSection
            period={
              timeRange === "1" ? "1h" :
              timeRange === "6" ? "6h" :
              timeRange === "12" ? "12h" :
              timeRange === "48" ? "48h" :
              timeRange === "168" ? "7d" :
              timeRange === "720" ? "30d" : "24h"
            }
            brandId={subRevBrandId}
            onBrandChange={setSubRevBrandId}
            isLive={isLive}
          />
        </TabsContent>

        <TabsContent value="support-kpis" className="space-y-4">
          <ScopedSupportKpis timeRange={timeRange} isLive={isLive} actorId={user.id} actorRole={user.role} />
        </TabsContent>

        {/* Intelligence Tab */}
        <TabsContent value="intelligence" className="space-y-4">
          <WnocIntelligenceTab timeRange={timeRange} isLive={isLive} />
        </TabsContent>

        {/* World Monitor Tab */}
        <TabsContent value="world-monitor" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card className="md:col-span-2">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Globe className="w-5 h-5 text-blue-600" />
                      Global Cloud Infrastructure Status
                      <MetricInfo metricId="wnoc-world-monitor" />
                    </CardTitle>
                    <CardDescription>
                      Live status from cloud provider APIs &amp; tech.worldmonitor.app correlation
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2">
                    {worldMonitorData && worldMonitorData.some((d: any) => d.source === 'live') && (
                      <Badge variant="outline" className="bg-green-50 text-green-700 border-green-300 text-[10px]">
                        <div className="w-1.5 h-1.5 rounded-full bg-green-500 mr-1 animate-pulse" />
                        Live Data
                      </Badge>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => queryClient.invalidateQueries({ queryKey: ['/api/wnoc/intelligence/world-monitor'] })}
                    >
                      <RefreshCw className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {isLoadingWorldMonitor ? (
                  <div className="space-y-2">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <Skeleton key={i} className="h-16 w-full" />
                    ))}
                  </div>
                ) : worldMonitorError ? (
                  <div className="text-center py-8 text-red-500">
                    <AlertCircle className="h-8 w-8 mx-auto mb-2" />
                    <p>Error loading data: {(worldMonitorError as Error).message}</p>
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-4"
                      onClick={() => queryClient.invalidateQueries({ queryKey: ['/api/wnoc/intelligence/world-monitor'] })}
                    >
                      Retry
                    </Button>
                  </div>
                ) : !worldMonitorData || worldMonitorData.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground italic">
                    No data available from World Monitor.
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="space-y-3">
                      {worldMonitorData.map((item: any, index: number) => (
                        <div
                          key={index}
                          className={`border rounded-lg p-4 ${
                            item.status === 'operational' ? 'border-green-200 bg-green-50/30 dark:bg-green-950/10' :
                            item.status === 'degraded' ? 'border-yellow-200 bg-yellow-50/30 dark:bg-yellow-950/10' :
                            'border-red-200 bg-red-50/30 dark:bg-red-950/10'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-3">
                              <span className="font-semibold text-sm">{item.provider}</span>
                              <Badge
                                variant={item.status === 'operational' ? 'outline' : 'destructive'}
                                className={
                                  item.status === 'operational' ? 'bg-green-100 text-green-800 border-green-300 text-xs' :
                                  item.status === 'degraded' ? 'bg-yellow-100 text-yellow-800 border-yellow-300 text-xs' :
                                  'text-xs'
                                }
                              >
                                <div className={`w-1.5 h-1.5 rounded-full mr-1 ${
                                  item.status === 'operational' ? 'bg-green-500' :
                                  item.status === 'degraded' ? 'bg-yellow-500 animate-pulse' :
                                  'bg-red-500 animate-pulse'
                                }`} />
                                {item.status}
                              </Badge>
                              <Badge variant="secondary" className="text-[10px]">
                                {item.source === 'live' ? 'Live' : 'Simulated'}
                              </Badge>
                            </div>
                            <div className="flex items-center gap-4 text-xs text-muted-foreground">
                              <span>Uptime: <strong className="text-foreground">{item.uptime}%</strong></span>
                              {item.latency !== null && (
                                <span>Latency: <strong className="text-foreground">{item.latency}ms</strong></span>
                              )}
                              <span>{item.lastUpdate ? new Date(item.lastUpdate).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }) : 'N/A'}</span>
                            </div>
                          </div>
                          {item.statusDescription && (
                            <p className="text-xs text-muted-foreground mb-2">{item.statusDescription}</p>
                          )}
                          {item.impact && (
                            <div className="text-xs text-orange-600 dark:text-orange-400 mb-2 flex items-center gap-1">
                              <AlertCircle className="h-3 w-3" />
                              {item.impact}
                            </div>
                          )}
                          {item.incidentDetails && item.incidentDetails.length > 0 && (
                            <div className="mt-2 space-y-1.5">
                              {item.incidentDetails.map((inc: any, ii: number) => (
                                <div key={ii} className="text-xs bg-muted/50 rounded p-2 border border-border/50">
                                  <div className="flex items-center justify-between mb-0.5">
                                    <span className="font-medium text-foreground">{inc.name}</span>
                                    <Badge variant="outline" className="text-[9px] capitalize">{inc.status}</Badge>
                                  </div>
                                  {inc.latest_update && (
                                    <p className="text-muted-foreground text-[11px] line-clamp-2">{inc.latest_update}</p>
                                  )}
                                  <span className="text-[10px] text-muted-foreground">
                                    Last update: {new Date(inc.latest_update_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                          {item.components && item.components.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 mt-2">
                              {item.components.map((comp: any, ci: number) => (
                                <Badge
                                  key={ci}
                                  variant="outline"
                                  className={`text-[10px] ${
                                    comp.status === 'operational' ? 'border-green-200 text-green-700' :
                                    comp.status === 'degraded' ? 'border-yellow-200 text-yellow-700' :
                                    'border-red-200 text-red-700'
                                  }`}
                                >
                                  <div className={`w-1 h-1 rounded-full mr-1 ${
                                    comp.status === 'operational' ? 'bg-green-500' :
                                    comp.status === 'degraded' ? 'bg-yellow-500' :
                                    'bg-red-500'
                                  }`} />
                                  {comp.name}
                                </Badge>
                              ))}
                            </div>
                          )}
                          {item.sourceUrl && (
                            <div className="mt-2 text-[10px] text-muted-foreground">
                              Source: <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">{item.sourceUrl}</a>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className="text-[10px] text-muted-foreground text-right">
                      {worldMonitorData.filter((d: any) => d.source === 'live').length} live sources, {worldMonitorData.filter((d: any) => d.source !== 'live').length} simulated
                      {' · '}Refreshes every 30s
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <Brain className="h-4 w-4 text-purple-600" />
                    Operational Intelligence
                    <MetricInfo metricId="wnoc-operational-intelligence" />
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {worldMonitorData && worldMonitorData.length > 0 ? (
                    <>
                      {(() => {
                        const degraded = worldMonitorData.filter((d: any) => d.status !== 'operational');
                        const liveCount = worldMonitorData.filter((d: any) => d.source === 'live').length;
                        const totalIncidents = worldMonitorData.reduce((sum: number, d: any) => sum + (d.incidents || 0), 0);
                        return (
                          <>
                            <div className={`p-3 rounded-lg border ${degraded.length > 0 ? 'bg-orange-50 border-orange-100 dark:bg-orange-950/20 dark:border-orange-900' : 'bg-green-50 border-green-100 dark:bg-green-950/20 dark:border-green-900'}`}>
                              <h4 className="text-xs font-semibold mb-1 uppercase tracking-wider text-muted-foreground">Overall Status</h4>
                              <p className={`text-sm font-medium ${degraded.length > 0 ? 'text-orange-700 dark:text-orange-400' : 'text-green-700 dark:text-green-400'}`}>
                                {degraded.length > 0
                                  ? `${degraded.length} provider(s) reporting issues: ${degraded.map((d: any) => d.provider).join(', ')}`
                                  : 'All monitored providers are operational'}
                              </p>
                            </div>
                            <div className="p-3 bg-blue-50 dark:bg-blue-950/20 rounded-lg border border-blue-100 dark:border-blue-900">
                              <h4 className="text-xs font-semibold text-blue-800 dark:text-blue-300 mb-1 uppercase tracking-wider">Data Sources</h4>
                              <p className="text-sm text-blue-700 dark:text-blue-400">
                                {liveCount} live API feeds active, {totalIncidents} total incident(s) detected across all providers.
                              </p>
                            </div>
                            {degraded.length > 0 && (
                              <div className="p-3 bg-purple-50 dark:bg-purple-950/20 rounded-lg border border-purple-100 dark:border-purple-900">
                                <h4 className="text-xs font-semibold text-purple-800 dark:text-purple-300 mb-1 uppercase tracking-wider">Impact Analysis</h4>
                                <p className="text-sm text-purple-700 dark:text-purple-400">
                                  Degraded cloud infrastructure may affect network peering, CDN performance, and API gateway latency for services hosted on {degraded.map((d: any) => d.provider).join(', ')}.
                                </p>
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </>
                  ) : (
                    <div className="text-sm text-muted-foreground italic text-center py-4">
                      Loading intelligence data...
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <Activity className="h-4 w-4 text-teal-500" />
                    Monitoring Configuration
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  <div className="flex justify-between py-1 border-b">
                    <span className="text-muted-foreground">Refresh Interval</span>
                    <span className="font-medium">30 seconds</span>
                  </div>
                  <div className="flex justify-between py-1 border-b">
                    <span className="text-muted-foreground">Cache TTL</span>
                    <span className="font-medium">60 seconds</span>
                  </div>
                  <div className="flex justify-between py-1 border-b">
                    <span className="text-muted-foreground">API Timeout</span>
                    <span className="font-medium">8 seconds</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-muted-foreground">Fallback</span>
                    <span className="font-medium">Simulated data</span>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        {/* Data Sources Tab */}
        <TabsContent value="benchmarks" className="space-y-4">
          <PerformanceBenchmarks timeRange={timeRange} isLive={isLive} />
        </TabsContent>

        <TabsContent value="alerts" className="space-y-4">
          <AlertsPanel timeRange={timeRange} isLive={isLive} />
        </TabsContent>

        {isAdminView && (
          <TabsContent value="data-sources" className="space-y-4">
            <SensorStreamStatus />
            <DataSourcesManager />
          </TabsContent>
        )}
      </Tabs>
    </div>
    </TooltipProvider>
  );
}
function WNOCPeriodDashboard() {
  const [location, setLocation] = useLocation();
  const [timeRange, setTimeRange] = useState<TimeRangeValue>(() => readTimeRangeFromUrl());
  const [isLive, setIsLive] = useState<boolean>(() => readLiveFromUrl());

  // The active tab is driven entirely by the URL path segment so it can be
  // deep-linked (e.g. /wnoc/network). Unknown/missing segments fall back to the
  // default tab.
  const activeTab = readTabFromPath(location);

  // Switching tabs updates the path to /wnoc/<tab> (default tab collapses to the
  // bare /wnoc to keep the URL clean), preserving existing query params and
  // using a replace-style navigation so we don't spam browser history.
  const handleTabChange = (tab: string) => {
    const path = tab === DEFAULT_TAB ? "/wnoc" : `/wnoc/${tab}`;
    const search = typeof window !== "undefined" ? window.location.search : "";
    setLocation(`${path}${search}`, { replace: true });
  };

  // Persist the chosen time range and Live toggle to the URL so they survive
  // reloads / tab switches and can be deep-linked. Defaults are dropped from
  // the URL to keep it clean when nothing has been chosen.
  useEffect(() => {
    writeParamToUrl(TIME_RANGE_QS_KEY, timeRange === DEFAULT_TIME_RANGE ? '' : timeRange);
  }, [timeRange]);
  useEffect(() => {
    writeParamToUrl(LIVE_QS_KEY, isLive ? '1' : '');
  }, [isLive]);
  const [userLogsPage, setUserLogsPage] = useState(1);
  const [guideOpen, setGuideOpen] = useState(false);
  const [subRevBrandId, setSubRevBrandId] = useState("all");
  const userLogsPerPage = 10;

  // Check user authentication and admin role
  const { data: user, isLoading: userLoading, error: userError } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    staleTime: 0,
    retry: false,
  });

  // If there's an auth error, redirect to login
  if (userError) {
    window.location.href = "/login";
    return null;
  }

  // Loading state
  if (userLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-muted-foreground">Loading...</p>
      </div>
    );
  }

  // Staff-only page: agents get read access (Task #606); admin/owner keep
  // the extra Data Sources management tab.
  const isStaff = !!user && (user.role === "agent" || user.role === "admin" || user.role === "owner");
  const isAdminView = !!user && (user.role === "admin" || user.role === "owner");
  if (!user || !isStaff) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-red-50 to-orange-50">
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-red-600">
              <Shield className="h-5 w-5" />
              Access Denied
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground mb-4">
              You don't have permission to access the Network Operations Center. This feature is restricted to administrators only.
            </p>
            <Link href="/home">
              <Button variant="outline" className="w-full">
                Back to Home
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Fetch API Health Metrics
  const { data: apiHealth1hr, isLoading: isLoadingHealth1hr } = useQuery({
    queryKey: ['/api/wnoc/api-health', 1],
    enabled: isStaff,
  });

  const { data: apiHealth24hr, isLoading: isLoadingHealth24hr } = useQuery({
    queryKey: ['/api/wnoc/api-health', 24],
    enabled: isStaff,
  });

  const { data: apiHealth30d, isLoading: isLoadingHealth30d } = useQuery({
    queryKey: ['/api/wnoc/api-health', 720], // 30 days = 720 hours
    enabled: isStaff,
  });

  // Fetch Top Errors
  const { data: topErrors, isLoading: isLoadingErrors } = useQuery({
    queryKey: ['/api/wnoc/top-errors', timeRange],
    enabled: isStaff,
    refetchInterval: isLive ? 30000 : false,
  });

  // Fetch API Calls by Location
  const { data: locationData, isLoading: isLoadingLocations } = useQuery({
    queryKey: ['/api/wnoc/api-calls-by-location', timeRange],
    enabled: isStaff,
    refetchInterval: isLive ? 30000 : false,
  });

  // Fetch API Call Insights
  const { data: insights, isLoading: isLoadingInsights } = useQuery({
    queryKey: ['/api/wnoc/api-call-insights', timeRange],
    enabled: isStaff,
    refetchInterval: isLive ? 30000 : false,
  });

  // Fetch User Activity
  const { data: userActivity, isLoading: isLoadingActivity } = useQuery({
    queryKey: ['/api/wnoc/user-activity', timeRange],
    enabled: isStaff,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: true,
    refetchInterval: isLive ? 30000 : false,
  });

  const { data: userGeoSummary } = useQuery<any>({
    queryKey: ['/api/wnoc/user-geo-summary', timeRange],
    enabled: isStaff,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: true,
    refetchInterval: isLive ? 30000 : false,
  });

  // Fetch World Monitor Data
  const { data: worldMonitorData, isLoading: isLoadingWorldMonitor, error: worldMonitorError } = useQuery({
    queryKey: ['/api/wnoc/intelligence/world-monitor'],
    enabled: isStaff,
    queryFn: async () => {
      console.log("[WNOC] Fetching World Monitor data...");
      const response = await fetch('/api/wnoc/intelligence/world-monitor');
      if (!response.ok) {
        const errorText = await response.text();
        console.error("[WNOC] World Monitor fetch failed:", response.status, errorText);
        throw new Error(`Failed to fetch world monitor data: ${response.status}`);
      }
      const data = await response.json();
      console.log("[WNOC] World Monitor data received:", data);
      return data;
    },
    refetchInterval: 30000,
  });

  // Fetch Ticket Stats
  const { data: ticketStats, isLoading: isLoadingTickets } = useQuery<{
    total: number;
    open: number;
    resolved: number;
    slaBreached: number;
  }>({
    queryKey: ["/api/crm/tickets/stats"],
    enabled: isStaff,
  });

  const getCurrentMetrics = () => {
    const h = Number(timeRange);
    if (h <= 1) return apiHealth1hr;
    if (h <= 24) return apiHealth24hr;
    return apiHealth30d;
  };

  const currentMetrics = getCurrentMetrics() as any;
  const successRate = currentMetrics?.totalCalls
    ? ((currentMetrics.successCalls / currentMetrics.totalCalls) * 100).toFixed(1)
    : '0.0';

  return (
    <TooltipProvider delayDuration={300}>
    <div className="container mx-auto p-4 sm:p-6 space-y-6" data-testid="page-wnoc">
      <WNOCGuideDialog open={guideOpen} onOpenChange={setGuideOpen} />
      <Link href={isAdminView ? "/admin" : "/agent"}>
        <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground hover:text-foreground -ml-2 mb-2">
          <ArrowLeft className="h-4 w-4" />
          {isAdminView ? "Back to Admin" : "Back to Support Queue"}
        </Button>
      </Link>
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="w-full">
          <h1 className="text-2xl sm:text-3xl font-bold break-words" data-testid="text-wnoc-title">
            Wireless Network Operations Center
          </h1>
          <p className="text-muted-foreground mt-1 text-sm sm:text-base">
            Real-time monitoring and analytics for network operations
          </p>
        </div>
        <div className="flex min-w-0 w-full flex-wrap items-center justify-end gap-1 sm:w-auto">
          {([
            { value: '1', label: '1H' },
            { value: '6', label: '6H' },
            { value: '12', label: '12H' },
            { value: '24', label: '24H' },
            { value: '48', label: '48H' },
            { value: '168', label: '7D' },
            { value: '720', label: '30D' },
          ] as const).map((opt) => (
            <button
              key={opt.value}
              onClick={() => setTimeRange(opt.value)}
              className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                timeRange === opt.value ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'
              }`}
            >
              {opt.label}
            </button>
          ))}
          <button
            onClick={() => {
              const next = !isLive;
              setIsLive(next);
              if (next) {
                queryClient.invalidateQueries({
                  predicate: (query) => {
                    const key = query.queryKey[0];
                    return typeof key === 'string' && key.startsWith('/api/wnoc');
                  },
                });
              }
            }}
            aria-pressed={isLive}
            className={`px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors flex items-center gap-1.5 ${
              isLive
                ? 'bg-green-600 hover:bg-green-700 text-white'
                : 'bg-muted hover:bg-muted/80'
            }`}
          >
            <span className="relative flex h-2 w-2">
              {isLive && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-300 opacity-75"></span>
              )}
              <span className={`relative inline-flex rounded-full h-2 w-2 ${isLive ? 'bg-green-300' : 'bg-muted-foreground'}`}></span>
            </span>
            LIVE
          </button>
        </div>
      </div>

      <Tabs
        value={activeTab === "data-sources" && !isAdminView ? DEFAULT_TAB : activeTab}
        onValueChange={handleTabChange}
        className="space-y-4"
      >
        <div className="w-full overflow-x-auto pb-2 scrollbar-hide">
          <TabsList className="w-full sm:w-auto flex min-w-max">
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="intelligence" data-testid="tab-intelligence" className="flex-1 sm:flex-none">
                  <Brain className="w-4 h-4 mr-2" />
                  Intelligence
                  <HelpCircle
                    className="h-3 w-3 ml-1.5 text-blue-400 cursor-pointer hover:text-blue-600 transition-colors"
                    onClick={(e: React.MouseEvent) => {
                      e.stopPropagation();
                      const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                      if (pill) pill.click();
                      setTimeout(() => {
                        const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                        if (textarea) {
                          textarea.value = "How does WNOC Intelligence work and what insights can I get from the network monitoring?";
                          const event = new Event('input', { bubbles: true });
                          textarea.dispatchEvent(event);
                        }
                      }, 500);
                    }}
                  />
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["intelligence"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="alerts" data-testid="tab-alerts" className="flex-1 sm:flex-none">
                  <Bell className="w-4 h-4 mr-2" />
                  Alerts
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["alerts"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="api-health" data-testid="tab-api-health" className="flex-1 sm:flex-none">
                  <Activity className="w-4 h-4 mr-2" />
                  APIs
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["api-health"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="user-health" data-testid="tab-user-health" className="flex-1 sm:flex-none">
                  <Users className="w-4 h-4 mr-2" />
                  User Logs
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["user-health"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="network" data-testid="tab-network" className="flex-1 sm:flex-none">
                  <Signal className="w-4 h-4 mr-2" />
                  Network
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["network"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="observability" data-testid="tab-observability" className="flex-1 sm:flex-none">
                  <BarChart3 className="w-4 h-4 mr-2" />
                  Observability
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["observability"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="subscribers" data-testid="tab-subscribers" className="flex-1 sm:flex-none">
                  <Users className="w-4 h-4 mr-2" />
                  Subscribers &amp; Revenues
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["subscribers"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="support-kpis" data-testid="tab-support-kpis" className="flex-1 sm:flex-none">
                  <Shield className="h-4 w-4 mr-1" />
                  Support KPIs
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["support-kpis"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="world-monitor" data-testid="tab-world-monitor" className="flex-1 sm:flex-none">
                  <Globe className="w-4 h-4 mr-2" />
                  World Monitor
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["world-monitor"]}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <TabsTrigger value="benchmarks" data-testid="tab-benchmarks" className="flex-1 sm:flex-none">
                  <Gauge className="w-4 h-4 mr-2" />
                  Benchmarks
                </TabsTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom">{TAB_TOOLTIPS["benchmarks"]}</TooltipContent>
            </Tooltip>
            {isAdminView && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <TabsTrigger value="data-sources" data-testid="tab-data-sources" className="flex-1 sm:flex-none">
                    <Database className="w-4 h-4 mr-2" />
                    Data Sources
                  </TabsTrigger>
                </TooltipTrigger>
                <TooltipContent side="bottom">{TAB_TOOLTIPS["data-sources"]}</TooltipContent>
              </Tooltip>
            )}

            <div className="h-6 w-[1px] bg-border mx-2" />

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setGuideOpen(true)}
                  className="h-9 px-3 gap-2 shrink-0 hover:bg-muted font-medium"
                >
                  <BookOpen className="h-4 w-4" />
                  Guide
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Open the WNOC guide with video tutorials and tips</TooltipContent>
            </Tooltip>
          </TabsList>
        </div>

        {/* API Health Tab */}
        <TabsContent value="api-health" className="space-y-4">
          <div className="grid grid-cols-1 xs:grid-cols-2 md:grid-cols-4 gap-4 mb-6">
              <Card className="bg-gradient-to-br from-blue-50 to-indigo-50 border-blue-200">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-2">
                    <Shield className="h-4 w-4 text-blue-600" />
                    Support Status
                    <MetricInfo metricId="wnoc-support-status" />
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingTickets ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="flex items-baseline gap-2">
                      <span className="text-xl sm:text-2xl font-bold text-blue-700">{ticketStats?.open || 0}</span>
                      <span className="text-[10px] sm:text-xs text-blue-600">Active Tickets</span>
                    </div>
                  )}
                </CardContent>
              </Card>
              <Card className="bg-gradient-to-br from-green-50 to-emerald-50 border-green-200">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 text-green-600" />
                    SLA Compliance
                    <MetricInfo metricId="wnoc-sla-compliance" />
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingTickets ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="flex items-baseline gap-2">
                      <span className="text-xl sm:text-2xl font-bold text-green-700">
                        {ticketStats?.total ? Math.round(((ticketStats.total - ticketStats.slaBreached) / ticketStats.total) * 100) : 100}%
                      </span>
                      <span className="text-[10px] sm:text-xs text-green-600">On-Time</span>
                    </div>
                  )}
                </CardContent>
              </Card>
          </div>
          {/* Metrics Overview */}
          <div className="grid grid-cols-1 xs:grid-cols-2 md:grid-cols-4 gap-4">
              <Card data-testid="card-total-calls">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-1">Total API Calls <MetricInfo metricId="wnoc-total-calls" /></CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingHealth1hr || isLoadingHealth24hr || isLoadingHealth30d ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="text-xl sm:text-2xl font-bold" data-testid="text-total-calls">
                      {currentMetrics?.totalCalls || 0}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card data-testid="card-success-rate">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-1">Success Rate <MetricInfo metricId="wnoc-success-rate" /></CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingHealth1hr || isLoadingHealth24hr || isLoadingHealth30d ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="text-xl sm:text-2xl font-bold text-green-600" data-testid="text-success-rate">
                      {successRate}%
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card data-testid="card-error-count">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-1">Total Errors <MetricInfo metricId="wnoc-total-errors" /></CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingHealth1hr || isLoadingHealth24hr || isLoadingHealth30d ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="text-xl sm:text-2xl font-bold text-red-600" data-testid="text-error-count">
                      {currentMetrics?.errorCalls || 0}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card data-testid="card-avg-duration">
                <CardHeader className="p-3 sm:p-6 pb-2 sm:pb-2">
                  <CardTitle className="text-xs sm:text-sm font-medium flex items-center gap-1">Avg Response Time <MetricInfo metricId="wnoc-avg-response" /></CardTitle>
                </CardHeader>
                <CardContent className="p-3 sm:p-6 pt-0 sm:pt-0">
                  {isLoadingHealth1hr || isLoadingHealth24hr || isLoadingHealth30d ? (
                    <Skeleton className="h-8 w-24" />
                  ) : (
                    <div className="text-xl sm:text-2xl font-bold" data-testid="text-avg-duration">
                      {currentMetrics?.avgDuration ? Math.round(Number(currentMetrics.avgDuration)) : 0}ms
                    </div>
                  )}
                </CardContent>
              </Card>
          </div>

          {/* Top Errors */}
          <Card data-testid="card-top-errors">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <AlertCircle className="w-5 h-5" />
                Top 10 Errors
                <MetricInfo metricId="wnoc-top-errors" />
              </CardTitle>
              <CardDescription>Most frequent errors in the selected time range</CardDescription>
            </CardHeader>
            <CardContent>
              {isLoadingErrors ? (
                <div className="space-y-2">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-12 w-full" />
                  ))}
                </div>
              ) : topErrors && Array.isArray(topErrors) && topErrors.length > 0 ? (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Error Type</TableHead>
                      <TableHead>Message</TableHead>
                      <TableHead>Status Code</TableHead>
                      <TableHead className="text-right">Count</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {topErrors.map((error: any, index: number) => (
                      <TableRow key={index} data-testid={`row-error-${index}`}>
                        <TableCell>
                          <Badge variant="destructive" data-testid={`badge-error-type-${index}`}>
                            {error.errorType}
                          </Badge>
                        </TableCell>
                        <TableCell className="max-w-md truncate" data-testid={`text-error-message-${index}`}>
                          {error.errorMessage || 'N/A'}
                        </TableCell>
                        <TableCell data-testid={`text-status-code-${index}`}>{error.statusCode}</TableCell>
                        <TableCell className="text-right font-semibold" data-testid={`text-error-count-${index}`}>
                          {error.count}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : (
                <div className="text-center py-8 text-muted-foreground" data-testid="text-no-errors">
                  No errors found in this time range
                </div>
              )}
            </CardContent>
          </Card>

          {/* Geo Map & Insights */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Geographic Distribution */}
            <Card data-testid="card-geo-distribution">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Globe className="w-5 h-5" />
                  Geographic Distribution
                  <MetricInfo metricId="wnoc-geo-distribution" />
                </CardTitle>
                <CardDescription>API calls by location</CardDescription>
              </CardHeader>
              <CardContent>
                {isLoadingLocations ? (
                  <div className="space-y-2">
                    {[1, 2, 3].map((i) => (
                      <Skeleton key={i} className="h-12 w-full" />
                    ))}
                  </div>
                ) : locationData && Array.isArray(locationData) && locationData.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Location</TableHead>
                        <TableHead className="text-right">Total</TableHead>
                        <TableHead className="text-right">Success</TableHead>
                        <TableHead className="text-right">Errors</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {locationData.slice(0, 10).map((location: any, index: number) => (
                        <TableRow key={index} data-testid={`row-location-${index}`}>
                          <TableCell data-testid={`text-location-${index}`}>
                            <div className="flex items-center gap-2">
                              {location.city}, {location.country} ({location.countryCode})
                              {location.hasUserActivity && (
                                <Tooltip>
                                  <TooltipTrigger>
                                    <Users className="h-3.5 w-3.5 text-blue-500 fill-blue-500/10" />
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    Actual customer activity detected in this location
                                  </TooltipContent>
                                </Tooltip>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-right" data-testid={`text-location-total-${index}`}>
                            {location.totalCalls}
                          </TableCell>
                          <TableCell className="text-right text-green-600" data-testid={`text-location-success-${index}`}>
                            {location.successCalls}
                          </TableCell>
                          <TableCell className="text-right text-red-600" data-testid={`text-location-errors-${index}`}>
                            {location.errorCalls}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <div className="text-center py-8 text-muted-foreground" data-testid="text-no-location-data">
                    No location data available
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Insights by User */}
            <Card data-testid="card-user-insights">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <TrendingUp className="w-5 h-5" />
                  Top Users by API Calls
                  <MetricInfo metricId="wnoc-top-users" />
                </CardTitle>
                <CardDescription>Most active users</CardDescription>
              </CardHeader>
              <CardContent>
                {isLoadingInsights ? (
                  <div className="space-y-2">
                    {[1, 2, 3].map((i) => (
                      <Skeleton key={i} className="h-12 w-full" />
                    ))}
                  </div>
                ) : (insights as any)?.byUser && Array.isArray((insights as any).byUser) && (insights as any).byUser.length > 0 ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>User</TableHead>
                        <TableHead className="text-right">Total</TableHead>
                        <TableHead className="text-right">Success</TableHead>
                        <TableHead className="text-right">Errors</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(insights as any).byUser.slice(0, 10).map((user: any, index: number) => (
                        <TableRow key={index} data-testid={`row-user-insight-${index}`}>
                          <TableCell data-testid={`text-user-name-${index}`}>
                            {user.userName || user.userEmail || 'Unknown User'}
                          </TableCell>
                          <TableCell className="text-right" data-testid={`text-user-total-${index}`}>
                            {user.totalCalls}
                          </TableCell>
                          <TableCell className="text-right text-green-600" data-testid={`text-user-success-${index}`}>
                            {user.successCalls}
                          </TableCell>
                          <TableCell className="text-right text-red-600" data-testid={`text-user-errors-${index}`}>
                            {user.errorCalls}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <div className="text-center py-8 text-muted-foreground" data-testid="text-no-user-insights">
                    No user activity data available
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* User Health Tab */}
        <TabsContent value="user-health" className="space-y-4">
          {userGeoSummary && (userGeoSummary.countryBreakdown?.length > 0 || userGeoSummary.ispBreakdown?.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Globe className="h-4 w-4 text-blue-500" />
                    Users by Country
                    <MetricInfo metricId="wnoc-users-by-country" />
                  </CardTitle>
                  <CardDescription>{userGeoSummary.totalUsersWithGeo} of {userGeoSummary.totalUsers} users with location data</CardDescription>
                </CardHeader>
                <CardContent>
                  {userGeoSummary.countryBreakdown?.length > 0 ? (
                    <div className="space-y-2">
                      {userGeoSummary.countryBreakdown.slice(0, 8).map((item: any) => (
                        <div key={item.country} className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <MapPin className="h-3 w-3 text-muted-foreground" />
                            <span className="text-sm">{item.country}</span>
                          </div>
                          <Badge variant="secondary">{item.count}</Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">No country data yet</p>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Wifi className="h-4 w-4 text-green-500" />
                    Users by ISP
                    <MetricInfo metricId="wnoc-users-by-isp" />
                  </CardTitle>
                  <CardDescription>Internet service provider distribution</CardDescription>
                </CardHeader>
                <CardContent>
                  {userGeoSummary.ispBreakdown?.length > 0 ? (
                    <div className="space-y-2">
                      {userGeoSummary.ispBreakdown.slice(0, 8).map((item: any) => (
                        <div key={item.isp} className="flex items-center justify-between">
                          <span className="text-sm truncate max-w-[200px]" title={item.isp}>{item.isp}</span>
                          <Badge variant="secondary">{item.count}</Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">No ISP data yet</p>
                  )}
                </CardContent>
              </Card>
            </div>
          )}

          {userGeoSummary?.users?.length > 0 && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <Users className="h-4 w-4 text-purple-500" />
                  User Connection Details
                  <MetricInfo metricId="wnoc-user-connections" />
                </CardTitle>
                <CardDescription>Last known ISP and location for each user</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>User</TableHead>
                        <TableHead>Country</TableHead>
                        <TableHead>City</TableHead>
                        <TableHead>ISP</TableHead>
                        <TableHead>IP</TableHead>
                        <TableHead>Last Seen</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(userGeoSummary.users || []).map((u: any) => (
                        <TableRow key={u.id}>
                          <TableCell>
                            <div>
                              <p className="font-medium text-sm">{u.name || 'Unknown'}</p>
                              <p className="text-xs text-muted-foreground">{u.email}</p>
                            </div>
                          </TableCell>
                          <TableCell>
                            {u.lastCountry ? (
                              <div className="flex items-center gap-1">
                                <Globe className="h-3 w-3 text-blue-500" />
                                <span className="text-sm">{u.lastCountry}</span>
                              </div>
                            ) : <span className="text-muted-foreground text-sm">-</span>}
                          </TableCell>
                          <TableCell className="text-sm">{u.lastCity || '-'}</TableCell>
                          <TableCell>
                            {u.lastIsp ? (
                              <span className="text-sm truncate max-w-[180px] block" title={u.lastIsp}>{u.lastIsp}</span>
                            ) : <span className="text-muted-foreground text-sm">-</span>}
                          </TableCell>
                          <TableCell className="font-mono text-xs">{u.lastIp || '-'}</TableCell>
                          <TableCell className="text-sm">
                            {u.lastSeenAt ? new Date(u.lastSeenAt).toLocaleString() : '-'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          )}

          <Card data-testid="card-user-activity">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                User Activity Logs
                <MetricInfo metricId="wnoc-user-activity" />
              </CardTitle>
              <CardDescription>Recent user actions with ISP and location tracking</CardDescription>
            </CardHeader>
            <CardContent>
              {isLoadingActivity ? (
                <div className="space-y-2">
                  {[1, 2, 3, 4, 5].map((i) => (
                    <Skeleton key={i} className="h-16 w-full" />
                  ))}
                </div>
              ) : userActivity && Array.isArray(userActivity) && userActivity.length > 0 ? (
                <>
                  <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>User</TableHead>
                        <TableHead>Action</TableHead>
                        <TableHead>Country</TableHead>
                        <TableHead>ISP</TableHead>
                        <TableHead>IP Address</TableHead>
                        <TableHead>Time</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {userActivity
                        .slice((userLogsPage - 1) * userLogsPerPage, userLogsPage * userLogsPerPage)
                        .map((activity: any, index: number) => (
                        <TableRow key={activity.id} data-testid={`row-activity-${index}`}>
                          <TableCell data-testid={`text-activity-user-${index}`}>
                            {activity.userName || activity.userEmail || 'Unknown'}
                          </TableCell>
                          <TableCell data-testid={`text-activity-action-${index}`}>
                            <Badge variant="outline">{activity.action}</Badge>
                          </TableCell>
                          <TableCell>
                            {activity.country ? (
                              <div className="flex items-center gap-1">
                                <Globe className="h-3 w-3 text-blue-500" />
                                <span className="text-sm">{activity.city ? `${activity.city}, ${activity.country}` : activity.country}</span>
                              </div>
                            ) : <span className="text-muted-foreground text-sm">-</span>}
                          </TableCell>
                          <TableCell>
                            <span className="text-sm truncate max-w-[150px] block" title={activity.isp || ''}>{activity.isp || '-'}</span>
                          </TableCell>
                          <TableCell data-testid={`text-activity-ip-${index}`}>
                            <span className="font-mono text-xs">{activity.ipAddress || 'N/A'}</span>
                          </TableCell>
                          <TableCell data-testid={`text-activity-time-${index}`}>
                            {new Date(activity.createdAt).toLocaleString()}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  </div>
                  {userActivity.length > userLogsPerPage && (
                    <div className="flex items-center justify-between pt-4 border-t mt-4">
                      <p className="text-sm text-muted-foreground">
                        Showing {((userLogsPage - 1) * userLogsPerPage) + 1}–{Math.min(userLogsPage * userLogsPerPage, userActivity.length)} of {userActivity.length} entries
                      </p>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setUserLogsPage(p => Math.max(1, p - 1))}
                          disabled={userLogsPage === 1}
                        >
                          Previous
                        </Button>
                        {Array.from({ length: Math.ceil(userActivity.length / userLogsPerPage) }, (_, i) => i + 1)
                          .filter(page => {
                            const totalPages = Math.ceil(userActivity.length / userLogsPerPage);
                            return page === 1 || page === totalPages || Math.abs(page - userLogsPage) <= 1;
                          })
                          .reduce<(number | string)[]>((acc, page, idx, arr) => {
                            if (idx > 0 && page - (arr[idx - 1] as number) > 1) acc.push('...');
                            acc.push(page);
                            return acc;
                          }, [])
                          .map((item, idx) =>
                            item === '...' ? (
                              <span key={`ellipsis-${idx}`} className="px-1 text-muted-foreground">...</span>
                            ) : (
                              <Button
                                key={item}
                                variant={userLogsPage === item ? "default" : "outline"}
                                size="sm"
                                className="min-w-[36px]"
                                onClick={() => setUserLogsPage(item as number)}
                              >
                                {item}
                              </Button>
                            )
                          )}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setUserLogsPage(p => Math.min(Math.ceil(userActivity.length / userLogsPerPage), p + 1))}
                          disabled={userLogsPage >= Math.ceil(userActivity.length / userLogsPerPage)}
                        >
                          Next
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="text-center py-8 text-muted-foreground" data-testid="text-no-activity">
                  No user activity in this time range
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>


        {/* Network Tab */}
        <TabsContent value="network" className="space-y-6">
          <Network360AgentChat />
          <NetworkOverview timeRange={timeRange} isLive={isLive} />
        </TabsContent>

        <TabsContent value="observability" className="space-y-4">
          <WnocUniversalObservability
            timeRange={timeRange}
            isLive={isLive}
            isAdmin={isAdminView}
            isOwner={user.role === "owner"}
          />
          {isAdminView && (
            <CodeDeploymentsView
              periodHours={Number(timeRange) as GitActivityPeriodHours}
              isLive={isLive}
              authorized={isAdminView}
            />
          )}
        </TabsContent>

        {/* Subscribers & Revenues Tab (Task #567) */}
        <TabsContent value="subscribers" className="space-y-4">
          <SubscriberRevenueSection
            period={
              timeRange === "1" ? "1h" :
              timeRange === "6" ? "6h" :
              timeRange === "12" ? "12h" :
              timeRange === "48" ? "48h" :
              timeRange === "168" ? "7d" :
              timeRange === "720" ? "30d" : "24h"
            }
            brandId={subRevBrandId}
            onBrandChange={setSubRevBrandId}
            isLive={isLive}
          />
        </TabsContent>

        <TabsContent value="support-kpis" className="space-y-4">
          <ScopedSupportKpis timeRange={timeRange} isLive={isLive} actorId={user.id} actorRole={user.role} />
        </TabsContent>

        {/* Intelligence Tab */}
        <TabsContent value="intelligence" className="space-y-4">
          <WnocIntelligenceTab timeRange={timeRange} isLive={isLive} />
        </TabsContent>

        {/* World Monitor Tab */}
        <TabsContent value="world-monitor" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card className="md:col-span-2">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Globe className="w-5 h-5 text-blue-600" />
                      Global Cloud Infrastructure Status
                      <MetricInfo metricId="wnoc-world-monitor" />
                    </CardTitle>
                    <CardDescription>
                      Live status from cloud provider APIs &amp; tech.worldmonitor.app correlation
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2">
                    {worldMonitorData && worldMonitorData.some((d: any) => d.source === 'live') && (
                      <Badge variant="outline" className="bg-green-50 text-green-700 border-green-300 text-[10px]">
                        <div className="w-1.5 h-1.5 rounded-full bg-green-500 mr-1 animate-pulse" />
                        Live Data
                      </Badge>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => queryClient.invalidateQueries({ queryKey: ['/api/wnoc/intelligence/world-monitor'] })}
                    >
                      <RefreshCw className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {isLoadingWorldMonitor ? (
                  <div className="space-y-2">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <Skeleton key={i} className="h-16 w-full" />
                    ))}
                  </div>
                ) : worldMonitorError ? (
                  <div className="text-center py-8 text-red-500">
                    <AlertCircle className="h-8 w-8 mx-auto mb-2" />
                    <p>Error loading data: {(worldMonitorError as Error).message}</p>
                    <Button 
                      variant="outline" 
                      size="sm" 
                      className="mt-4"
                      onClick={() => queryClient.invalidateQueries({ queryKey: ['/api/wnoc/intelligence/world-monitor'] })}
                    >
                      Retry
                    </Button>
                  </div>
                ) : !worldMonitorData || worldMonitorData.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground italic">
                    No data available from World Monitor.
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="space-y-3">
                      {worldMonitorData.map((item: any, index: number) => (
                        <div
                          key={index}
                          className={`border rounded-lg p-4 ${
                            item.status === 'operational' ? 'border-green-200 bg-green-50/30 dark:bg-green-950/10' :
                            item.status === 'degraded' ? 'border-yellow-200 bg-yellow-50/30 dark:bg-yellow-950/10' :
                            'border-red-200 bg-red-50/30 dark:bg-red-950/10'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-3">
                              <span className="font-semibold text-sm">{item.provider}</span>
                              <Badge
                                variant={item.status === 'operational' ? 'outline' : 'destructive'}
                                className={
                                  item.status === 'operational' ? 'bg-green-100 text-green-800 border-green-300 text-xs' :
                                  item.status === 'degraded' ? 'bg-yellow-100 text-yellow-800 border-yellow-300 text-xs' :
                                  'text-xs'
                                }
                              >
                                <div className={`w-1.5 h-1.5 rounded-full mr-1 ${
                                  item.status === 'operational' ? 'bg-green-500' :
                                  item.status === 'degraded' ? 'bg-yellow-500 animate-pulse' :
                                  'bg-red-500 animate-pulse'
                                }`} />
                                {item.status}
                              </Badge>
                              <Badge variant="secondary" className="text-[10px]">
                                {item.source === 'live' ? 'Live' : 'Simulated'}
                              </Badge>
                            </div>
                            <div className="flex items-center gap-4 text-xs text-muted-foreground">
                              <span>Uptime: <strong className="text-foreground">{item.uptime}%</strong></span>
                              {item.latency !== null && (
                                <span>Latency: <strong className="text-foreground">{item.latency}ms</strong></span>
                              )}
                              <span>{item.lastUpdate ? new Date(item.lastUpdate).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }) : 'N/A'}</span>
                            </div>
                          </div>
                          {item.statusDescription && (
                            <p className="text-xs text-muted-foreground mb-2">{item.statusDescription}</p>
                          )}
                          {item.impact && (
                            <div className="text-xs text-orange-600 dark:text-orange-400 mb-2 flex items-center gap-1">
                              <AlertCircle className="h-3 w-3" />
                              {item.impact}
                            </div>
                          )}
                          {item.incidentDetails && item.incidentDetails.length > 0 && (
                            <div className="mt-2 space-y-1.5">
                              {item.incidentDetails.map((inc: any, ii: number) => (
                                <div key={ii} className="text-xs bg-muted/50 rounded p-2 border border-border/50">
                                  <div className="flex items-center justify-between mb-0.5">
                                    <span className="font-medium text-foreground">{inc.name}</span>
                                    <Badge variant="outline" className="text-[9px] capitalize">{inc.status}</Badge>
                                  </div>
                                  {inc.latest_update && (
                                    <p className="text-muted-foreground text-[11px] line-clamp-2">{inc.latest_update}</p>
                                  )}
                                  <span className="text-[10px] text-muted-foreground">
                                    Last update: {new Date(inc.latest_update_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                          {item.components && item.components.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 mt-2">
                              {item.components.map((comp: any, ci: number) => (
                                <Badge
                                  key={ci}
                                  variant="outline"
                                  className={`text-[10px] ${
                                    comp.status === 'operational' ? 'border-green-200 text-green-700' :
                                    comp.status === 'degraded' ? 'border-yellow-200 text-yellow-700' :
                                    'border-red-200 text-red-700'
                                  }`}
                                >
                                  <div className={`w-1 h-1 rounded-full mr-1 ${
                                    comp.status === 'operational' ? 'bg-green-500' :
                                    comp.status === 'degraded' ? 'bg-yellow-500' :
                                    'bg-red-500'
                                  }`} />
                                  {comp.name}
                                </Badge>
                              ))}
                            </div>
                          )}
                          {item.sourceUrl && (
                            <div className="mt-2 text-[10px] text-muted-foreground">
                              Source: <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">{item.sourceUrl}</a>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                    <div className="text-[10px] text-muted-foreground text-right">
                      {worldMonitorData.filter((d: any) => d.source === 'live').length} live sources, {worldMonitorData.filter((d: any) => d.source !== 'live').length} simulated
                      {' · '}Refreshes every 30s
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <Brain className="h-4 w-4 text-purple-600" />
                    Operational Intelligence
                    <MetricInfo metricId="wnoc-operational-intelligence" />
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {worldMonitorData && worldMonitorData.length > 0 ? (
                    <>
                      {(() => {
                        const degraded = worldMonitorData.filter((d: any) => d.status !== 'operational');
                        const liveCount = worldMonitorData.filter((d: any) => d.source === 'live').length;
                        const totalIncidents = worldMonitorData.reduce((sum: number, d: any) => sum + (d.incidents || 0), 0);
                        return (
                          <>
                            <div className={`p-3 rounded-lg border ${degraded.length > 0 ? 'bg-orange-50 border-orange-100 dark:bg-orange-950/20 dark:border-orange-900' : 'bg-green-50 border-green-100 dark:bg-green-950/20 dark:border-green-900'}`}>
                              <h4 className="text-xs font-semibold mb-1 uppercase tracking-wider text-muted-foreground">Overall Status</h4>
                              <p className={`text-sm font-medium ${degraded.length > 0 ? 'text-orange-700 dark:text-orange-400' : 'text-green-700 dark:text-green-400'}`}>
                                {degraded.length > 0
                                  ? `${degraded.length} provider(s) reporting issues: ${degraded.map((d: any) => d.provider).join(', ')}`
                                  : 'All monitored providers are operational'}
                              </p>
                            </div>
                            <div className="p-3 bg-blue-50 dark:bg-blue-950/20 rounded-lg border border-blue-100 dark:border-blue-900">
                              <h4 className="text-xs font-semibold text-blue-800 dark:text-blue-300 mb-1 uppercase tracking-wider">Data Sources</h4>
                              <p className="text-sm text-blue-700 dark:text-blue-400">
                                {liveCount} live API feeds active, {totalIncidents} total incident(s) detected across all providers.
                              </p>
                            </div>
                            {degraded.length > 0 && (
                              <div className="p-3 bg-purple-50 dark:bg-purple-950/20 rounded-lg border border-purple-100 dark:border-purple-900">
                                <h4 className="text-xs font-semibold text-purple-800 dark:text-purple-300 mb-1 uppercase tracking-wider">Impact Analysis</h4>
                                <p className="text-sm text-purple-700 dark:text-purple-400">
                                  Degraded cloud infrastructure may affect network peering, CDN performance, and API gateway latency for services hosted on {degraded.map((d: any) => d.provider).join(', ')}.
                                </p>
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </>
                  ) : (
                    <div className="text-sm text-muted-foreground italic text-center py-4">
                      Loading intelligence data...
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-sm font-medium flex items-center gap-2">
                    <Activity className="h-4 w-4 text-teal-500" />
                    Monitoring Configuration
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  <div className="flex justify-between py-1 border-b">
                    <span className="text-muted-foreground">Refresh Interval</span>
                    <span className="font-medium">30 seconds</span>
                  </div>
                  <div className="flex justify-between py-1 border-b">
                    <span className="text-muted-foreground">Cache TTL</span>
                    <span className="font-medium">60 seconds</span>
                  </div>
                  <div className="flex justify-between py-1 border-b">
                    <span className="text-muted-foreground">API Timeout</span>
                    <span className="font-medium">8 seconds</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-muted-foreground">Fallback</span>
                    <span className="font-medium">Simulated data</span>
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        </TabsContent>

        {/* Data Sources Tab */}
        <TabsContent value="benchmarks" className="space-y-4">
          <PerformanceBenchmarks timeRange={timeRange} isLive={isLive} />
        </TabsContent>

        <TabsContent value="alerts" className="space-y-4">
          <AlertsPanel timeRange={timeRange} isLive={isLive} />
        </TabsContent>

        {isAdminView && (
          <TabsContent value="data-sources" className="space-y-4">
            <SensorStreamStatus />
            <DataSourcesManager />
          </TabsContent>
        )}
      </Tabs>
    </div>
    </TooltipProvider>
  );
}

interface SensorStreamStatusData {
  configured: boolean;
  apiKey: {
    present: boolean;
    format?: string;
    preview?: string;
  };
  apiSecret: {
    present: boolean;
    format?: string;
  };
  dataSourceId: {
    present: boolean;
    value?: string | null;
    enabled?: boolean;
    status?: string;
    source?: string;
  };
  ingestEndpoints?: {
    mcpStream: string;
    restIngest: string | null;
  };
}

interface BenchmarkData {
  networkType: string;
  current: {
    avgSpeed: number;
    avgLatency: number;
    avgPacketLoss: number;
    avgSignalStrength: number;
    peakSpeed: number;
    totalSessions: number;
    avgDataUsed: number;
    availabilityRate: number;
    avgDisconnections: number;
  };
  historical: {
    avgSpeed: number;
    avgLatency: number;
    avgPacketLoss: number;
    avgSignalStrength: number;
    peakSpeed: number;
    totalSessions: number;
    avgDataUsed: number;
    availabilityRate: number;
    avgDisconnections: number;
  } | null;
  industryBenchmark: {
    avgSpeed: number;
    avgLatency: number;
    avgPacketLoss: number;
    avgSignalStrength: number;
    peakSpeed: number;
    availabilityRate: number;
    avgDisconnections: number;
  };
}

function PerformanceBenchmarks({ timeRange, isLive = false }: { timeRange: string; isLive?: boolean }) {
  const { data: benchmarks, isLoading, error } = useQuery<BenchmarkData[]>({
    queryKey: ["/api/wnoc/performance-benchmarks", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/performance-benchmarks?hours=${timeRange}`, { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });

  if (error) {
    return (
      <Card>
        <CardContent className="text-center py-12">
          <AlertCircle className="h-12 w-12 mx-auto mb-4 text-red-400" />
          <h3 className="text-lg font-semibold mb-2">Failed to Load Benchmarks</h3>
          <p className="text-muted-foreground">
            There was an issue loading performance data. Please try refreshing.
          </p>
        </CardContent>
      </Card>
    );
  }

  if (isLoading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[1, 2, 3, 4].map(i => (
          <Card key={i}>
            <CardHeader><Skeleton className="h-5 w-32" /></CardHeader>
            <CardContent className="space-y-4">
              {[1, 2, 3].map(j => <Skeleton key={j} className="h-16 w-full" />)}
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  if (!benchmarks || benchmarks.length === 0) {
    return (
      <Card>
        <CardContent className="text-center py-12">
          <Gauge className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
          <h3 className="text-lg font-semibold mb-2">No Benchmark Data Available</h3>
          <p className="text-muted-foreground">
            Network session data is needed to generate performance comparisons. Once sessions are recorded, benchmarks will appear here.
          </p>
        </CardContent>
      </Card>
    );
  }

  const overallScore = benchmarks.reduce((acc, b) => {
    const speedScore = b.industryBenchmark.avgSpeed > 0 ? (b.current.avgSpeed / b.industryBenchmark.avgSpeed) * 100 : 100;
    const latencyScore = b.industryBenchmark.avgLatency > 0 ? (b.industryBenchmark.avgLatency / Math.max(b.current.avgLatency, 0.1)) * 100 : 100;
    const availScore = b.current.availabilityRate;
    return acc + (speedScore + latencyScore + availScore) / 3;
  }, 0) / benchmarks.length;

  const scoreColor = overallScore >= 90 ? "text-green-600" : overallScore >= 70 ? "text-yellow-600" : "text-red-600";
  const scoreBg = overallScore >= 90 ? "from-green-50 to-emerald-50 border-green-200" : overallScore >= 70 ? "from-yellow-50 to-amber-50 border-yellow-200" : "from-red-50 to-orange-50 border-red-200";

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card className={`bg-gradient-to-br ${scoreBg}`}>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Gauge className="h-4 w-4" />
              Overall Score
              <MetricInfo metricId="benchmark-overall-score" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-1">
              <span className={`text-3xl font-bold ${scoreColor}`}>{Math.round(overallScore)}</span>
              <span className="text-sm text-muted-foreground">/100</span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">vs. industry averages</p>
          </CardContent>
        </Card>

        <Card className="bg-gradient-to-br from-blue-50 to-indigo-50 border-blue-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Zap className="h-4 w-4 text-blue-600" />
              Network Types
              <MetricInfo metricId="benchmark-network-types" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-bold text-blue-700">{benchmarks.length}</span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">being compared</p>
          </CardContent>
        </Card>

        <Card className="bg-gradient-to-br from-purple-50 to-violet-50 border-purple-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Activity className="h-4 w-4 text-purple-600" />
              Total Sessions
              <MetricInfo metricId="benchmark-total-sessions" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-bold text-purple-700">
                {benchmarks.reduce((sum, b) => sum + b.current.totalSessions, 0).toLocaleString()}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">in selected period</p>
          </CardContent>
        </Card>

        <Card className="bg-gradient-to-br from-teal-50 to-cyan-50 border-teal-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium flex items-center gap-2">
              <Shield className="h-4 w-4 text-teal-600" />
              Avg Availability
              <MetricInfo metricId="benchmark-availability" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-1">
              <span className="text-3xl font-bold text-teal-700">
                {(benchmarks.reduce((sum, b) => sum + b.current.availabilityRate, 0) / benchmarks.length).toFixed(1)}%
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">across all types</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5" />
            Performance vs. Industry Benchmarks
            <MetricInfo metricId="benchmark-comparison" />
          </CardTitle>
          <CardDescription>
            Compare your current network performance against historical averages (past 90 days) and industry standards.
          </CardDescription>
          <div className="flex flex-wrap gap-3 mt-2">
            <div className="flex items-center gap-1.5">
              <div className="w-3 h-3 rounded-full bg-green-500" />
              <span className="text-xs text-muted-foreground">Current (meeting/exceeding)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-3 h-3 rounded-full bg-red-400" />
              <span className="text-xs text-muted-foreground">Current (below target)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-3 h-3 rounded-full bg-blue-400" />
              <span className="text-xs text-muted-foreground">Historical (90-day avg)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-3 h-3 rounded-full bg-purple-400" />
              <span className="text-xs text-muted-foreground">Industry benchmark</span>
            </div>
          </div>
        </CardHeader>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {benchmarks.map((b) => (
          <Card key={b.networkType}>
            <CardHeader>
              <CardTitle className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Signal className="h-4 w-4" />
                  {b.networkType}
                </div>
                <Badge variant="outline" className="text-xs">
                  {b.current.totalSessions.toLocaleString()} sessions
                </Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <MetricComparisonBar
                label="Download Speed"
                current={b.current.avgSpeed}
                historical={b.historical?.avgSpeed ?? null}
                benchmark={b.industryBenchmark.avgSpeed}
                unit=" Mbps"
                higherIsBetter={true}
              />
              <MetricComparisonBar
                label="Latency"
                current={b.current.avgLatency}
                historical={b.historical?.avgLatency ?? null}
                benchmark={b.industryBenchmark.avgLatency}
                unit=" ms"
                higherIsBetter={false}
              />
              <MetricComparisonBar
                label="Packet Loss"
                current={b.current.avgPacketLoss}
                historical={b.historical?.avgPacketLoss ?? null}
                benchmark={b.industryBenchmark.avgPacketLoss}
                unit="%"
                higherIsBetter={false}
              />
              <MetricComparisonBar
                label="Availability"
                current={b.current.availabilityRate}
                historical={b.historical?.availabilityRate ?? null}
                benchmark={b.industryBenchmark.availabilityRate}
                unit="%"
                higherIsBetter={true}
              />
              <MetricComparisonBar
                label="Peak Speed"
                current={b.current.peakSpeed}
                historical={b.historical?.peakSpeed ?? null}
                benchmark={b.industryBenchmark.peakSpeed}
                unit=" Mbps"
                higherIsBetter={true}
              />
              <MetricComparisonBar
                label="Disconnections"
                current={b.current.avgDisconnections}
                historical={b.historical?.avgDisconnections ?? null}
                benchmark={b.industryBenchmark.avgDisconnections}
                unit="/session"
                higherIsBetter={false}
              />
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm flex items-center gap-2">
            Industry Benchmark Reference
            <MetricInfo metricId="benchmark-reference" />
          </CardTitle>
          <CardDescription>
            Standard performance targets by network technology
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Network</TableHead>
                  <TableHead>Speed (Mbps)</TableHead>
                  <TableHead>Latency (ms)</TableHead>
                  <TableHead>Packet Loss (%)</TableHead>
                  <TableHead>Peak Speed (Mbps)</TableHead>
                  <TableHead>Availability (%)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[
                  { type: "5G", speed: 150, latency: 15, loss: 0.5, peak: 1000, avail: 99.5 },
                  { type: "4G/LTE", speed: 35, latency: 40, loss: 1.0, peak: 150, avail: 99.0 },
                  { type: "WiFi", speed: 75, latency: 20, loss: 0.8, peak: 500, avail: 99.2, sat: false },
                  { type: "3G", speed: 5, latency: 100, loss: 2.0, peak: 42, avail: 97.0, sat: false },
                  {
                    type: "SAT (D2C)",
                    speed: SATELLITE_USAGE_MOCK.industryBenchmark.avgSpeed,
                    latency: SATELLITE_USAGE_MOCK.industryBenchmark.avgLatency,
                    loss: SATELLITE_USAGE_MOCK.industryBenchmark.avgPacketLoss,
                    peak: SATELLITE_USAGE_MOCK.industryBenchmark.peakSpeed,
                    avail: SATELLITE_USAGE_MOCK.industryBenchmark.availabilityRate,
                    sat: true,
                  },
                ].map(row => (
                  <TableRow key={row.type}>
                    <TableCell className="font-medium">
                      <span className="flex items-center gap-1.5">
                        {row.sat && <Satellite className={`h-3.5 w-3.5 ${SATELLITE_THEME.text}`} />}
                        {row.type}
                      </span>
                    </TableCell>
                    <TableCell>{row.speed}</TableCell>
                    <TableCell>{row.latency}</TableCell>
                    <TableCell>{row.loss}</TableCell>
                    <TableCell>{row.peak}</TableCell>
                    <TableCell>{row.avail}%</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function SensorStreamStatus() {
  const { data: status, isLoading } = useQuery<SensorStreamStatusData>({
    queryKey: ['/api/wnoc/sensorstream-status'],
    refetchInterval: 30000,
  });

  if (isLoading) {
    return null;
  }

  const isConfigured = status?.configured;
  const needsApiKey = !status?.apiKey?.present;
  const needsApiSecret = !status?.apiSecret?.present;
  const dataSourcePresent = status?.dataSourceId?.present;

  return (
    <Card className={isConfigured ? 'border-green-500' : 'border-yellow-500'}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {isConfigured ? (
            <Shield className="h-5 w-5 text-green-600" />
          ) : (
            <AlertCircle className="h-5 w-5 text-yellow-600" />
          )}
          SensorStream Configuration Status
        </CardTitle>
        <CardDescription>
          {isConfigured
            ? 'SensorStream is properly configured and ready to ingest data'
            : 'Set WNOC_API_KEY and WNOC_API_SECRET in Replit Secrets to activate ingestion'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="space-y-3">
          {/* API Key */}
          <div className="flex items-center gap-3">
            <div className={`w-2 h-2 rounded-full flex-shrink-0 ${status?.apiKey?.present ? 'bg-green-500' : 'bg-red-500'}`} />
            <div className="flex-1 min-w-0">
              <div className="font-medium text-sm">WNOC_API_KEY</div>
              <div className="text-xs text-muted-foreground">
                {status?.apiKey?.present ? (
                  <span className="text-green-600 dark:text-green-400">
                    {status?.apiKey?.format === 'valid' ? '✅' : '⚠️'} Set
                    {status?.apiKey?.preview && ` — ${status.apiKey.preview}`}
                    {status?.apiKey?.format === 'needs_review' && ' (recommend "ak_" prefix)'}
                  </span>
                ) : (
                  <span className="text-red-500">❌ Not set — add to Replit Secrets</span>
                )}
              </div>
            </div>
          </div>

          {/* API Secret */}
          <div className="flex items-center gap-3">
            <div className={`w-2 h-2 rounded-full flex-shrink-0 ${status?.apiSecret?.present ? 'bg-green-500' : 'bg-red-500'}`} />
            <div className="flex-1 min-w-0">
              <div className="font-medium text-sm">WNOC_API_SECRET</div>
              <div className="text-xs text-muted-foreground">
                {status?.apiSecret?.present ? (
                  <span className="text-green-600 dark:text-green-400">
                    {status?.apiSecret?.format === 'valid' ? '✅' : '⚠️'} Set
                    {status?.apiSecret?.format === 'needs_review' && ' (min 16 characters recommended)'}
                  </span>
                ) : (
                  <span className="text-red-500">❌ Not set — add to Replit Secrets</span>
                )}
              </div>
            </div>
          </div>

          {/* Data Source — from DB, not env var */}
          <div className="flex items-center gap-3">
            <div className={`w-2 h-2 rounded-full flex-shrink-0 ${dataSourcePresent ? 'bg-green-500' : 'bg-yellow-500'}`} />
            <div className="flex-1 min-w-0">
              <div className="font-medium text-sm flex items-center gap-1.5">
                Data Source
                <Badge variant="outline" className="text-[10px] px-1 py-0 h-4">auto · DB</Badge>
              </div>
              <div className="text-xs text-muted-foreground">
                {dataSourcePresent ? (
                  <span className="text-green-600 dark:text-green-400">
                    ✅ Registered — ID: <code className="bg-muted px-1 rounded text-[10px]">{status?.dataSourceId?.value}</code>
                    {status?.dataSourceId?.enabled === false && (
                      <span className="text-yellow-600 ml-1">(disabled)</span>
                    )}
                  </span>
                ) : (
                  <span className="text-yellow-600">⏳ Auto-registering on startup — check logs if this persists</span>
                )}
              </div>
            </div>
          </div>

          {/* Ingest endpoints (when data source exists) */}
          {dataSourcePresent && status?.ingestEndpoints && (
            <div className="mt-2 p-2.5 bg-muted/50 rounded-lg space-y-1.5">
              <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">Ingest Endpoints</div>
              <div className="text-xs font-mono space-y-0.5">
                <div className="flex gap-2 items-center">
                  <Badge variant="secondary" className="text-[9px] px-1 py-0 h-3.5">MCP</Badge>
                  <span className="text-muted-foreground">{status.ingestEndpoints.mcpStream}</span>
                </div>
                {status.ingestEndpoints.restIngest && (
                  <div className="flex gap-2 items-center">
                    <Badge variant="secondary" className="text-[9px] px-1 py-0 h-3.5">REST</Badge>
                    <span className="text-muted-foreground truncate">{status.ingestEndpoints.restIngest}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Setup instructions — only show if API keys are missing */}
          {(needsApiKey || needsApiSecret) && (
            <div className="mt-3 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
              <div className="text-sm space-y-2">
                <div className="font-semibold text-yellow-800 dark:text-yellow-300">Setup Instructions:</div>
                <ol className="list-decimal list-inside space-y-1 text-xs text-yellow-700 dark:text-yellow-400">
                  {needsApiKey && <li>Add <code className="bg-yellow-100 dark:bg-yellow-900 px-1 rounded">WNOC_API_KEY</code> to Replit Secrets (e.g. <code>ak_your_key</code>)</li>}
                  {needsApiSecret && <li>Add <code className="bg-yellow-100 dark:bg-yellow-900 px-1 rounded">WNOC_API_SECRET</code> to Replit Secrets (min 16 characters)</li>}
                  <li>Restart the application — the Data Source ID is resolved automatically from the database</li>
                </ol>
                <p className="text-xs text-yellow-600 dark:text-yellow-500 mt-1">
                  No <code>WNOC_DATA_SOURCE_ID</code> env var needed — the data source is auto-registered in the local SQL database.
                </p>
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

interface DataSource {
  id: string;
  name: string;
  description?: string;
  sourceType: string;
  organizationId?: string;
  endpoint?: string;
  authType?: string;
  authConfig?: any;
  dataFormat?: string;
  dataMapping?: any;
  pollingInterval?: number;
  status?: string;
  isEnabled: boolean;
  lastSyncAt?: string;
  lastError?: string;
  errorCount?: number;
  successCount?: number;
  tags?: string[];
  metadata?: any;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

function DataSourcesManager() {
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<DataSource | null>(null);
  const [registeredSource, setRegisteredSource] = useState<DataSource | null>(null);
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    sourceType: 'http_post',
    endpoint: '',
    authType: 'none',
    authConfig: {},
    dataFormat: 'json',
    pollingInterval: 300,
    isEnabled: true,
  });

  const { data: dataSources, isLoading: isLoadingSources } = useQuery<DataSource[]>({
    queryKey: ['/api/data-sources'],
  });

  const handleCreateOrUpdate = async () => {
    try {
      if (editingSource) {
        await apiRequest('PATCH', '/api/data-sources/' + editingSource.id, formData);
        toast({
          title: "Data source updated",
          description: "The data source has been updated successfully.",
        });
        queryClient.invalidateQueries({ queryKey: ['/api/data-sources'] });
        setDialogOpen(false);
        resetForm();
      } else {
        const response = await apiRequest('POST', '/api/data-sources', formData);
        const newSource = await response.json();

        setRegisteredSource(newSource);
        toast({
          title: "Data source registered",
          description: "The source is registered. Complete approved secure collector onboarding to connect it.",
        });

        queryClient.invalidateQueries({ queryKey: ['/api/data-sources'] });
      }
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to save data source",
        variant: "destructive",
      });
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Are you sure you want to delete this data source?')) return;
    try {
      await apiRequest('DELETE', `/api/data-sources/${id}`);
      queryClient.invalidateQueries({ queryKey: ['/api/data-sources'] });
      toast({
        title: "Data source deleted",
        description: "The data source has been removed successfully.",
      });
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to delete data source",
        variant: "destructive",
      });
    }
  };

  const handleToggle = async (id: string, isEnabled: boolean) => {
    try {
      await apiRequest('PATCH', `/api/data-sources/${id}/toggle`, { isEnabled });
      queryClient.invalidateQueries({ queryKey: ['/api/data-sources'] });
      toast({
        title: isEnabled ? "Data source enabled" : "Data source disabled",
        description: `The data source has been ${isEnabled ? 'enabled' : 'disabled'}.`,
      });
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to toggle data source",
        variant: "destructive",
      });
    }
  };

  const resetForm = () => {
    setFormData({
      name: '',
      description: '',
      sourceType: 'http_post',
      endpoint: '',
      authType: 'none',
      authConfig: {},
      dataFormat: 'json',
      pollingInterval: 300,
      isEnabled: true,
    });
    setEditingSource(null);
    setRegisteredSource(null);
  };

  const handleEdit = (source: DataSource) => {
    setEditingSource(source);
    setFormData({
      name: source.name,
      description: source.description || '',
      sourceType: source.sourceType,
      endpoint: source.endpoint || '',
      authType: source.authType || 'none',
      authConfig: source.authConfig || {},
      dataFormat: source.dataFormat || 'json',
      pollingInterval: source.pollingInterval || 300,
      isEnabled: source.isEnabled,
    });
    setDialogOpen(true);
  };

  return (
    <>
      <div className="flex justify-between items-center">
        <div>
          <h2 className="text-2xl font-bold">Data Sources Configuration</h2>
          <p className="text-muted-foreground">Configure external sensor stream applications to ingest network KPI data</p>
        </div>
        <Dialog open={dialogOpen} onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) resetForm();
        }}>
          <DialogTrigger asChild>
            <Button data-testid="button-add-data-source">
              <Plus className="w-4 h-4 mr-2" />
              Add Data Source
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editingSource ? 'Edit Data Source' : 'Create New Data Source'}</DialogTitle>
              <DialogDescription>
                Configure a data source to ingest network KPI data from external sensor stream applications.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-4">
              <div className="grid gap-2">
                <Label htmlFor="name">Name *</Label>
                <Input
                  id="name"
                  data-testid="input-source-name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="Sensor Stream App"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="description">Description</Label>
                <Textarea
                  id="description"
                  data-testid="input-source-description"
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder="Description of this data source"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="sourceType">Source Type *</Label>
                <Select
                  value={formData.sourceType}
                  onValueChange={(value) => setFormData({ ...formData, sourceType: value })}
                >
                  <SelectTrigger data-testid="select-source-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="http_post">HTTP POST (Batch)</SelectItem>
                    <SelectItem value="http_stream">HTTP Stream Transport</SelectItem>
                    <SelectItem value="mcp_framework">MCP Framework</SelectItem>
                    <SelectItem value="webhook">Webhook</SelectItem>
                    <SelectItem value="api_poll">API Poll</SelectItem>
                    <SelectItem value="mqtt">MQTT</SelectItem>
                    <SelectItem value="kafka">Kafka</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="endpoint">Endpoint URL</Label>
                <Input
                  id="endpoint"
                  data-testid="input-source-endpoint"
                  value={formData.endpoint}
                  onChange={(e) => setFormData({ ...formData, endpoint: e.target.value })}
                  placeholder="https://api.example.com/sensor-data"
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="authType">Authentication Type</Label>
                <Select
                  value={formData.authType}
                  onValueChange={(value) => setFormData({ ...formData, authType: value })}
                >
                  <SelectTrigger data-testid="select-auth-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    <SelectItem value="api_key">API Key</SelectItem>
                    <SelectItem value="bearer">Bearer Token</SelectItem>
                    <SelectItem value="basic">Basic Auth</SelectItem>
                    <SelectItem value="oauth">OAuth</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="dataFormat">Data Format</Label>
                <Select
                  value={formData.dataFormat}
                  onValueChange={(value) => setFormData({ ...formData, dataFormat: value })}
                >
                  <SelectTrigger data-testid="select-data-format">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="json">JSON</SelectItem>
                    <SelectItem value="xml">XML</SelectItem>
                    <SelectItem value="csv">CSV</SelectItem>
                    <SelectItem value="protobuf">Protocol Buffers</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="pollingInterval">Polling Interval (seconds)</Label>
                <Input
                  id="pollingInterval"
                  type="number"
                  data-testid="input-polling-interval"
                  value={formData.pollingInterval}
                  onChange={(e) => setFormData({ ...formData, pollingInterval: parseInt(e.target.value) || 300 })}
                  placeholder="300"
                />
              </div>
              <div className="flex items-center space-x-2">
                <Switch
                  id="isEnabled"
                  data-testid="switch-is-enabled"
                  checked={formData.isEnabled}
                  onCheckedChange={(checked) => setFormData({ ...formData, isEnabled: checked })}
                />
                <Label htmlFor="isEnabled">Enable this data source</Label>
              </div>
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  setDialogOpen(false);
                  resetForm();
                }}
                data-testid="button-cancel-source"
              >
                Cancel
              </Button>
              <Button onClick={handleCreateOrUpdate} data-testid="button-save-source">
                {editingSource ? 'Update' : 'Create'} Data Source
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {/* Secure onboarding confirmation shown after registering a new source. */}
      {registeredSource && (
        <Dialog
          open={!!registeredSource}
          onOpenChange={(open) => {
            if (!open) {
              setRegisteredSource(null);
              setDialogOpen(false);
              resetForm();
            }
          }}
        >
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle className="text-green-600">✓ Data Source Registered</DialogTitle>
              <DialogDescription>
                {registeredSource.name} is ready for approved secure collector onboarding.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="rounded-md border bg-muted p-4 text-sm space-y-2">
                <h4 className="font-semibold">Complete secure connection setup</h4>
                <p className="text-muted-foreground">
                  Connection credentials are stored and managed securely on the server and are never displayed or copied from this screen.
                </p>
                <p className="text-muted-foreground">
                  Use the approved secure collector onboarding process to connect this source. If shared HMAC credentials are globally configured, the collector must use that approved server-managed configuration; do not distribute or enter credentials here.
                </p>
              </div>
            </div>
            <DialogFooter>
              <Button
                onClick={() => {
                  setRegisteredSource(null);
                  setDialogOpen(false);
                  resetForm();
                }}
                data-testid="button-close-source-registration"
              >
                Done
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Configured Data Sources</CardTitle>
          <CardDescription>
            Manage external data sources for ingesting network KPI data
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoadingSources ? (
            <div className="space-y-2">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-16 w-full" />
              ))}
            </div>
          ) : dataSources && dataSources.length > 0 ? (
            <div className="space-y-4">
              {dataSources.map((source) => (
                <div
                  key={source.id}
                  className="border rounded-lg p-4 space-y-3"
                  data-testid={`card-data-source-${source.id}`}
                >
                  <div className="flex items-start justify-between">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="font-semibold text-lg" data-testid={`text-source-name-${source.id}`}>
                          {source.name}
                        </h3>
                        <Badge variant={source.isEnabled ? "default" : "secondary"} data-testid={`badge-status-${source.id}`}>
                          {source.status}
                        </Badge>
                        {!source.isEnabled && (
                          <Badge variant="outline">Disabled</Badge>
                        )}
                      </div>
                      {source.description && (
                        <p className="text-sm text-muted-foreground mt-1" data-testid={`text-source-description-${source.id}`}>
                          {source.description}
                        </p>
                      )}
                        <div className="flex gap-4 mt-2 text-sm text-muted-foreground overflow-x-auto pb-1">
                          <div className="whitespace-nowrap">
                            <span className="font-medium">Type:</span> {source.sourceType}
                          </div>
                          <div className="whitespace-nowrap">
                            <span className="font-medium">Format:</span> {source.dataFormat}
                          </div>
                          {source.endpoint && (
                            <div className="whitespace-nowrap">
                              <span className="font-medium">Endpoint:</span> {source.endpoint}
                            </div>
                          )}
                        </div>
                      <div className="flex gap-4 mt-1 text-sm">
                        <div className="text-green-600">
                          <span className="font-medium">Success:</span> {source.successCount || 0}
                        </div>
                        <div className="text-red-600">
                          <span className="font-medium">Errors:</span> {source.errorCount || 0}
                        </div>
                        {source.lastSyncAt && (
                          <div className="text-muted-foreground">
                            <span className="font-medium">Last Sync:</span>{' '}
                            {new Date(source.lastSyncAt).toLocaleString()}
                          </div>
                        )}
                      </div>
                      {source.lastError && (
                        <div className="mt-2 text-sm text-red-600">
                          <span className="font-medium">Last Error:</span> {source.lastError}
                        </div>
                      )}
                      <div className="mt-2 text-xs bg-muted p-2 rounded">
                        <div className="flex items-center gap-2">
                          <Shield className="w-3 h-3 text-green-600" />
                          <span className="text-muted-foreground">
                            Secure connection credentials are server-managed. Use approved secure collector onboarding for this source.
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleToggle(source.id, !source.isEnabled)}
                        data-testid={`button-toggle-${source.id}`}
                      >
                        {source.isEnabled ? (
                          <PowerOff className="w-4 h-4" />
                        ) : (
                          <Power className="w-4 h-4" />
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleEdit(source)}
                        data-testid={`button-edit-${source.id}`}
                      >
                        <Edit className="w-4 h-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleDelete(source.id)}
                        data-testid={`button-delete-${source.id}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                  <div className="pt-2 border-t">
                    <div className="text-sm font-mono bg-muted p-3 rounded overflow-x-auto">
                      <div className="font-semibold mb-2">Ingestion Endpoint:</div>
                      <code className="text-xs whitespace-nowrap">POST /api/data-sources/{source.id}/ingest</code>
                      <div className="mt-2 text-xs text-muted-foreground whitespace-nowrap">
                        Send network KPI data to this endpoint to populate the WNOC dashboard
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-8" data-testid="text-no-sources">
              <Database className="w-12 h-12 mx-auto text-muted-foreground mb-2" />
              <p className="text-muted-foreground">No data sources configured</p>
              <p className="text-sm text-muted-foreground mt-1">
                Create a data source to start ingesting network KPI data
              </p>
            </div>
          )}
        </CardContent>
      </Card>
    </>
  );
}

interface PaginatedAlert {
  id: string;
  type: string;
  severity: string;
  title: string;
  description: string | null;
  region: string | null;
  status: string;
  sourceChannel: string;
  fingerprint: string;
  recurrenceCount: number;
  confidence: number;
  isDemo?: boolean;
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  createdAt: string | null;
}

interface PaginatedAlertsResponse {
  alerts: PaginatedAlert[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  demoFallback?: boolean;
}

// Reads the cached auth user (same queryKey as the page-level query) so
// nested panels can hide admin-only controls for agents (Task #606).
function useIsAdminView(): boolean {
  const { data: user } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });
  return !!user && (user.role === "admin" || user.role === "owner");
}

function AlertRetrospectiveCTA({ alert }: { alert: PaginatedAlert }) {
  const isAdminView = useIsAdminView();
  const { data } = useQuery<{ retrospectives: any[]; total: number }>({
    queryKey: ["/api/retrospectives", { sourceType: "network_alert", sourceId: alert.id }],
    queryFn: async () => {
      const res = await fetch(
        `/api/retrospectives?sourceType=network_alert&sourceId=${encodeURIComponent(alert.id)}`,
        { credentials: "include" },
      );
      if (!res.ok) return { retrospectives: [], total: 0 };
      return res.json();
    },
  });

  const hasRetro = (data?.retrospectives?.length ?? 0) > 0;

  if (hasRetro) {
    const r = data!.retrospectives[0];
    return (
      <div className="mt-2 flex items-center gap-2 rounded-md border border-emerald-300 dark:border-emerald-900/50 bg-emerald-50/60 dark:bg-emerald-950/20 px-2.5 py-1.5 text-xs">
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
        <span className="flex-1 truncate text-emerald-800 dark:text-emerald-300">
          Lessons captured: {r.title}
        </span>
        {isAdminView && (
          <Link href="/admin/retrospectives">
            <Button variant="ghost" size="sm" className="h-6 px-2 text-[11px]">
              View
            </Button>
          </Link>
        )}
      </div>
    );
  }

  // Creating a retrospective is an admin action (the target page and the
  // POST route are admin-only) — hide the prompt for agents.
  if (!isAdminView) return null;

  const buildPrefillUrl = () => {
    const params = new URLSearchParams();
    params.set("sourceType", "network_alert");
    params.set("sourceId", alert.id);
    params.set("sourceLabel", `Alert ${alert.id.slice(0, 8)}`);
    params.set("title", alert.title);
    const tags = [alert.type, alert.severity, alert.region].filter(Boolean) as string[];
    if (tags.length > 0) params.set("tags", tags.join(","));
    return `/admin/retrospectives?${params.toString()}`;
  };

  return (
    <div className="mt-2 flex items-center gap-2 rounded-md border border-amber-300 dark:border-amber-900/50 bg-amber-50/60 dark:bg-amber-950/20 px-2.5 py-1.5 text-xs">
      <Lightbulb className="h-3.5 w-3.5 text-amber-500 shrink-0" />
      <span className="flex-1 text-amber-900 dark:text-amber-200">
        This {alert.severity} alert has no retrospective yet — capture the lesson while it's fresh.
      </span>
      <Link href={buildPrefillUrl()}>
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2 text-[11px] border-amber-400"
          data-testid={`button-capture-alert-retro-${alert.id}`}
        >
          Capture lessons
        </Button>
      </Link>
    </div>
  );
}

function AlertsPanel({ timeRange, isLive = false }: { timeRange: string; isLive?: boolean }) {
  const [page, setPage] = useState(1);
  const limit = 10;
  const { toast } = useToast();
  const isAdminView = useIsAdminView();

  const { data, isLoading, isError, refetch } = useQuery<PaginatedAlertsResponse>({
    queryKey: ["/api/wnoc/intelligence/alerts-paginated", page, limit, timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/intelligence/alerts-paginated?page=${page}&limit=${limit}&hours=${timeRange}`);
      if (!res.ok) throw new Error("Failed to fetch alerts");
      return res.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });

  const triggerIngestMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/wnoc/intelligence/trigger-ingest"),
    onSuccess: async (res) => {
      const result = await res.json();
      toast({
        title: "Ingest Complete",
        description: `${result.ingested} new, ${result.updated} updated${result.errors?.length ? `, ${result.errors.length} errors` : ""}`,
      });
      refetch();
    },
    onError: () => {
      toast({ title: "Ingest Failed", description: "Could not trigger data ingest", variant: "destructive" });
    },
  });

  const seedDemoMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/wnoc/intelligence/seed-demo"),
    onSuccess: async (res) => {
      const result = await res.json();
      toast({
        title: "Demo Data Seeded",
        description: `${result.seeded || 0} demo alerts created`,
      });
      refetch();
    },
    onError: () => {
      toast({ title: "Seed Failed", description: "Could not seed demo data", variant: "destructive" });
    },
  });

  const severityColor = (severity: string) => {
    switch (severity) {
      case "critical": return "bg-red-600 text-white";
      case "high": return "bg-orange-500 text-white";
      case "medium": return "bg-yellow-500 text-black";
      case "low": return "bg-blue-500 text-white";
      default: return "bg-gray-400 text-white";
    }
  };

  const statusVariant = (status: string): "default" | "secondary" | "outline" | "destructive" => {
    switch (status) {
      case "active": return "destructive";
      case "resolved": return "secondary";
      case "acknowledged": return "outline";
      default: return "default";
    }
  };

  const formatTime = (iso: string | null) => {
    if (!iso) return "—";
    const d = new Date(iso);
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  };

  if (isLoading) {
    return (
      <div className="space-y-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i}>
            <CardContent className="p-4">
              <Skeleton className="h-5 w-3/4 mb-2" />
              <Skeleton className="h-4 w-1/2 mb-2" />
              <Skeleton className="h-3 w-1/4" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center py-16 text-center">
          <AlertCircle className="h-12 w-12 text-destructive mb-4" />
          <h3 className="text-lg font-semibold mb-1">Failed to load alerts</h3>
          <p className="text-sm text-muted-foreground max-w-md">
            There was an error fetching network alerts. Please try again later.
          </p>
        </CardContent>
      </Card>
    );
  }

  if (!data || data.total === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center py-16 text-center">
          <Bell className="h-12 w-12 text-muted-foreground mb-4" />
          <h3 className="text-lg font-semibold mb-1">No alerts ingested yet</h3>
          <p className="text-sm text-muted-foreground max-w-md mb-4">
            Network alerts will appear here once ingested from the Intelligence orchestrator or pushed via the MCP endpoint.
          </p>
          {isAdminView && (
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => triggerIngestMutation.mutate()}
                disabled={triggerIngestMutation.isPending}
              >
                <RefreshCw className={`h-4 w-4 mr-1 ${triggerIngestMutation.isPending ? "animate-spin" : ""}`} />
                Trigger Ingest
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => seedDemoMutation.mutate()}
                disabled={seedDemoMutation.isPending}
              >
                <Database className="h-4 w-4 mr-1" />
                Seed Demo Data
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {data.demoFallback && (
        <div className="flex items-center gap-2 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 rounded-lg px-4 py-2">
          <Info className="h-4 w-4 text-amber-600 shrink-0" />
          <span className="text-sm text-amber-700 dark:text-amber-400">
            Showing demo data — no real alerts ingested yet. Use the Intelligence tab to configure the orchestrator or seed demo data.
          </span>
        </div>
      )}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-muted-foreground" />
          <h3 className="text-lg font-semibold">Network Alerts</h3>
          <Badge variant="secondary" className="ml-1">{data.total} total</Badge>
          {data.demoFallback && <Badge variant="outline" className="text-amber-600 border-amber-300 text-[10px]">DEMO</Badge>}
        </div>
        <div className="flex items-center gap-2">
          {isAdminView && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => triggerIngestMutation.mutate()}
              disabled={triggerIngestMutation.isPending}
              title="Trigger manual ingest from orchestrator"
            >
              <RefreshCw className={`h-4 w-4 ${triggerIngestMutation.isPending ? "animate-spin" : ""}`} />
            </Button>
          )}
          <p className="text-sm text-muted-foreground">
            Page {data.page} of {data.totalPages}
          </p>
        </div>
      </div>

      <div className="space-y-3">
        {data.alerts.map((alert) => (
          <Card key={alert.id} className="hover:shadow-md transition-shadow">
            <CardContent className="p-4">
              <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                <Badge className={`${severityColor(alert.severity)} shrink-0 uppercase text-xs font-bold`}>
                  {alert.severity}
                </Badge>
                <div className="flex-1 min-w-0">
                  <h4 className="font-semibold text-sm leading-tight mb-1 truncate">{alert.title}</h4>
                  {alert.description && (
                    <p className="text-sm text-muted-foreground line-clamp-2 mb-2">{alert.description}</p>
                  )}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Badge variant={statusVariant(alert.status)} className="text-xs px-1.5 py-0">
                        {alert.status}
                      </Badge>
                    </span>
                    {alert.sourceChannel && (
                      <span>Source: {alert.sourceChannel}</span>
                    )}
                    {alert.region && (
                      <span className="flex items-center gap-1">
                        <MapPin className="h-3 w-3" />
                        {alert.region}
                      </span>
                    )}
                    <span>Last seen: {formatTime(alert.lastSeenAt)}</span>
                  </div>
                  {(alert.severity === "critical" || alert.severity === "high") &&
                    (alert.status === "acknowledged" || alert.status === "resolved") && (
                      <AlertRetrospectiveCTA alert={alert} />
                    )}
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="flex items-center justify-between pt-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setPage(p => Math.max(1, p - 1))}
          disabled={data.page <= 1}
        >
          <ChevronLeft className="h-4 w-4 mr-1" />
          Previous
        </Button>
        <span className="text-sm text-muted-foreground">
          {(data.page - 1) * data.limit + 1}–{Math.min(data.page * data.limit, data.total)} of {data.total}
        </span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setPage(p => p + 1)}
          disabled={data.page >= data.totalPages}
        >
          Next
          <ChevronRight className="h-4 w-4 ml-1" />
        </Button>
      </div>
    </div>
  );
}
