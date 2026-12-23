import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricInfo } from "@/components/metric-info";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { 
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { 
  BarChart, 
  Bar, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer,
  Cell
} from 'recharts';
import { Settings, Database, AlertTriangle, FileText, Activity, Globe, Trash2, Plus, Phone, Ban, BarChart3, Map as MapIcon, Loader2, CheckCircle2, TrendingUp, TrendingDown, DollarSign, Coins, CreditCard, Bot, ArrowLeft, Cpu, UserX, Package, Users, Radio, Wifi, Signal, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Smartphone, ArrowLeftRight, Navigation, Search, MapPin, Zap, Clock, Eye, HelpCircle, Menu, Home, UserPlus, Monitor, Gauge, RefreshCw, Shield, ShieldCheck, Truck, Tag, Megaphone, Wrench, GitBranch, Lightbulb, BookOpen, Network, Newspaper, Building2, Satellite, IdCard, MailQuestion, X, Handshake, LogOut, CalendarClock, ClipboardCheck, Scale } from "lucide-react";
import { SATELLITE_USAGE_MOCK, SATELLITE_THEME } from "@/lib/satellite-usage-mock";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import { SiShopify, SiStripe } from "react-icons/si";
import { useToast } from "@/hooks/use-toast";
import { Link, useLocation } from "wouter";
import { NetworkCoverageOverview } from "@/components/coverage/NetworkCoverageOverview";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SystemLogo } from "@/components/SystemLogo";
import { NotificationCenter } from "@/components/NotificationCenter";
import { CommonsUnreadBadge } from "@/components/CommonsUnreadBadge";
import { RoleSwitcher } from "@/components/RoleSwitcher";
import { DemoDataToggle } from "@/components/DemoDataToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useAppSignOut } from "@/hooks/use-app-sign-out";
import { useLogoutConfirm } from "@/components/LogoutConfirmDialog";
import { useLanguage } from "@/components/LanguageProvider";
import { useState, useMemo, useRef, useCallback, useEffect } from "react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useTicketWebSocket } from "@/lib/useTicketWebSocket";
import { US_STATE_ABBREVIATIONS } from "@shared/tax-data";
import { CheckinSummary } from "@/components/CheckinSummary";
import { BusinessKpisSection, type BusinessKpiPeriod } from "@/components/BusinessKpisSection";
import { SubscriberRevenueSection } from "@/components/SubscriberRevenueSection";
import NetworkOverview from "@/components/network-overview";
import { AgentActionKpisSection } from "@/components/AgentActionKpisSection";
import { CodeDeploymentsView, type GitActivityPeriodHours } from "@/components/code-deployments-view";
import { useWebsiteCapabilities } from "@/hooks/use-website";

// --- Quick Actions Navigation Data ---
const ADMIN_NAV_ITEMS = [
  { label: "Advanced Core Settings", href: "/communications-review", icon: ClipboardCheck, variant: "primary", color: "text-emerald-600" },
  { label: "Commons (Humans & Agents)", href: "/commons", icon: Users, variant: "primary", color: "text-violet-600" },
  { label: "Network Operations (WNOC)", href: "/wnoc", icon: Radio, variant: "info" },
  { label: "Real-Time Activity", href: "/admin/activity-monitor", icon: Activity, variant: "primary", color: "text-rose-500" },
  { label: "Custom GPT eSIM Requests", href: "/admin/custom-gpt-esim", icon: MailQuestion, variant: "primary", color: "text-cyan-600" },
  { label: "Risk Management", href: "/admin/risk-management", icon: Shield, variant: "primary", color: "text-red-600" },
  { label: "Business Planning", href: "/admin/business-planning", icon: TrendingUp, variant: "primary", color: "text-blue-600" },
  { label: "Sales KPIs (eSIM Funnel)", href: "/admin/sales-kpis", icon: TrendingUp, variant: "primary", color: "text-emerald-600" },
  { label: "Campaigns & Promos", href: "/admin/campaigns", icon: Megaphone, variant: "primary", color: "text-orange-600" },
  { label: "Data & Value Exchange", href: "/admin/value-exchange", icon: Handshake, variant: "primary", color: "text-emerald-600" },
  { label: "Product Catalog", href: "/product-catalog", icon: Package },
  { label: "Service Template Gallery", href: "/admin/service-templates", icon: Package },
  { label: "BSS Diagnostics", href: "/admin/boss-diagnostics", icon: Activity, variant: "primary", color: "text-blue-600" },
  { label: "BSS Documentation", href: "/admin/boss-knowledge", icon: BookOpen, variant: "primary", color: "text-amber-600", ownerOnly: true },
  { label: "Migration Workspace", href: "/admin/migration", icon: GitBranch, variant: "primary", color: "text-indigo-600", ownerOnly: true },
  { label: "Tax Configuration Matrix", href: "/admin/tax-management", icon: DollarSign },
  { label: "Knowledge Base", href: "/admin/cms", icon: FileText },
  { label: "Public Website", href: "/website/manage", icon: FileText },
  { label: "Media & Content Studio", href: "/admin/media-content", icon: FileText, variant: "primary", color: "text-fuchsia-600" },
  { label: "Reporting", href: "/admin/brand-iq", icon: BarChart3, variant: "primary", color: "text-fuchsia-600" },
  { label: "AI Harness (Org Agents)", href: "/admin/ai-harness", icon: Bot, variant: "primary", color: "text-violet-600" },
  { label: "Business Intelligence", href: "/admin/business-intelligence", icon: Database, variant: "primary", color: "text-sky-600" },
  { label: "Market Research", href: "/admin/market-research", icon: Newspaper, variant: "primary", color: "text-sky-600" },
  { label: "LitHelp (Litigation Help)", href: "/admin/lithelp", icon: Scale, variant: "primary", color: "text-amber-700" },
  { label: "Walkthrough Capture", href: "/admin/walkthroughs", icon: FileText, variant: "primary", color: "text-cyan-600" },
  { label: "Create New Article", href: "/admin/cms/new", icon: Plus, variant: "special" },
  { label: "Coverage Data Management", href: "/admin/coverage", icon: MapIcon },
  { label: "Carrier Platform Config (ACP)", href: "/admin/acp-config", icon: Settings },
  { label: "AI & Secrets Configuration", href: "/admin/ai-config", icon: Cpu, color: "text-purple-500" },
  { label: "Shopify ACP Sync", href: "/admin/shopify-acp", icon: SiShopify, color: "text-[#96bf48]" },
  { label: "Stripe ACP Sync", href: "/admin/stripe-acp", icon: SiStripe, color: "text-[#635bff]" },
  { label: "Carrier Token Minting", href: "/admin/token-minting", icon: Coins },
  { label: "eSIM Authentication", href: "/admin/esim-authentication", icon: Shield, variant: "primary", color: "text-teal-600" },
  { label: "eSIM Inventory Management", href: "/admin/esim-inventory", icon: Cpu },
  { label: "Line Management", href: "/admin/line-management", icon: Phone, variant: "primary", color: "text-emerald-600" },
  { label: "Automatic top-ups", href: "/admin/auto-reload-live-test", icon: RefreshCw, variant: "primary", color: "text-amber-600", ownerOnly: true },
  { label: "CURP Management (Mexico)", href: "/admin/curp-management", icon: IdCard, variant: "primary", color: "text-emerald-600" },
  { label: "SIM Profile Management", href: "/admin/sim-profiles", icon: CreditCard },
  { label: "Device Management", href: "/admin/device-management", icon: Phone },
  { label: "Device Intelligence", href: "/admin/device-intelligence", icon: Smartphone },
  { label: "Sensor Stream", href: "/admin/sensor-stream", icon: Activity, color: "text-cyan-600" },
  { label: "Multi-Device Lookup", href: "/admin/sensor-stream/multi", icon: Shield, color: "text-cyan-700" },
  { label: "Supplier Management", href: "/admin/supplier-management", icon: Truck },
  { label: "Carrier Management", href: "/admin/carrier-management", icon: Radio },
  { label: "Brand Management", href: "/admin/brand-management", icon: Tag },
  { label: "Wholesale Contracts", href: "/admin/wholesale-contracts", icon: FileText, variant: "primary", color: "text-indigo-600" },
  { label: "Brand Payment Methods", href: "/admin/payment-methods", icon: CreditCard, variant: "primary", color: "text-emerald-600" },
  { label: "Service Profiles", href: "/admin/service-profiles", icon: Settings, variant: "primary", color: "text-violet-600", ownerOnly: true },
  { label: "Network Slices & APN", href: "/admin/network-slices", icon: Network, variant: "primary", color: "text-cyan-600" },
  { label: "Maintenance Operations", href: "/admin/maintenance-operations", icon: Wrench, variant: "primary", color: "text-orange-600" },
  { label: "Operations Retrospectives", href: "/admin/retrospectives", icon: Lightbulb, variant: "primary", color: "text-amber-500" },
  { label: "StandUps & Meetings", href: "/admin/standups", icon: CalendarClock, variant: "primary", color: "text-blue-600" },
  { label: "Revenue Assurance", href: "/admin/cdr-explorer", icon: DollarSign, variant: "primary", color: "text-emerald-600" },
  { label: "Partner Billing", href: "/admin/billing", icon: Coins, variant: "primary", color: "text-indigo-600" },
  { label: "Incident Investigations", href: "/admin/investigations", icon: Search, variant: "primary", color: "text-blue-600" },
  { label: "RFI / RFQ Workspace", href: "/admin/rfi-rfq", icon: FileText, variant: "primary", color: "text-indigo-600" },
  { label: "Support Console (Queue)", href: "/agent", icon: Bot, variant: "primary", color: "text-blue-500" },
  { label: "Agent Routing Health", href: "/admin/agent-console", icon: Gauge, variant: "primary", color: "text-violet-600" },
  { label: "Support Operations", href: "/admin/support-ops", icon: Bot, variant: "primary", color: "text-violet-700", badgeQueryKey: "/api/support-ops/sla-breaches/active-count" },
  { label: "Data Usage Configurations", href: "/admin/data-configurations", icon: Activity },
  { label: "Phone Number Inventory", href: "/admin/phone-numbers", icon: Phone },
  { label: "Number Portability", href: "/admin/number-portability", icon: ArrowLeftRight, variant: "primary" },
  { label: "User Management & CRM", href: "/admin/users", icon: Home, variant: "secondary" },
  { label: "Group Management", href: "/admin/groups", icon: Users, variant: "secondary" },
  { label: "Invite Management", href: "/admin/invites", icon: UserPlus, variant: "secondary" },
  { label: "Demo Requests", href: "/admin/access-requests", icon: MailQuestion, variant: "secondary", ownerOnly: true },
  { label: "Developers", href: "/admin/developers", icon: Monitor, variant: "primary", color: "text-indigo-600" },
  { label: "API Documentation", href: "/api-docs", icon: FileText, variant: "outline" },
  { label: "Contract Management", href: "/admin/contracts", icon: FileText, variant: "outline" },
  { label: "Leave & Privacy Manager", href: "/admin/privacy-manager", icon: UserX, variant: "danger" },
  { label: "Lawful Intercept", href: "/admin/lawful-intercept", icon: Shield, variant: "outline", color: "text-amber-600" },
  { label: "OTA & Cell Broadcast", href: "/admin/ota-cell-broadcast", icon: Radio, variant: "primary", color: "text-orange-600" },
  { label: "Lifecycle Management", href: "/admin/lifecycle-management", icon: GitBranch, variant: "primary", color: "text-cyan-600" },
  { label: "Role Management", href: "/admin/role-management", icon: Shield, variant: "secondary", color: "text-indigo-500" },
  { label: "SSO Management", href: "/admin/sso-management", icon: ShieldCheck, variant: "secondary", color: "text-indigo-600", ownerOnly: true },
  { label: "Order Management", href: "/admin/orders", icon: Package, variant: "primary", color: "text-amber-600" },
  { label: "Product Roadmap", href: "/admin/product-roadmap", icon: Gauge, variant: "primary", color: "text-emerald-600" },
  { label: "Ethos & Instructions", href: "/admin/ethos", icon: Navigation, variant: "primary", color: "text-rose-500", ownerOnly: true },
  { label: "Release Gate", href: "/admin/release-gate", icon: ShieldCheck, variant: "primary", color: "text-emerald-600", ownerOnly: true },
  { label: "System Configurations", href: "/admin/system-configurations", icon: Settings, variant: "primary", color: "text-slate-600", ownerOnly: true },
  { label: "Developer Codex", href: "/admin/codex", icon: BookOpen, variant: "primary", color: "text-amber-500" },
];

interface TaxEstimation {
  id: string;
  state: string;
  effectiveTaxRate: string;
  totalCommunicationTax: string;
  arpu: string;
  savedAt?: string;
  searchContext?: string;
}

interface SeedResult {
  success: boolean;
  templatesProcessed: number;
  totalStatesProcessed: number;
  totalEstimationsCreated: number;
  details: Array<{
    templateId: number;
    templateName: string;
    statesProcessed: number;
    estimationsCreated: number;
  }>;
}

const HEATMAP_COLORS = {
  low: '#22c55e',
  mid: '#eab308', 
  high: '#ef4444',
};

function getHeatmapColor(rate: number, minRate: number, maxRate: number): string {
  if (maxRate === minRate) return HEATMAP_COLORS.mid;
  const normalized = (rate - minRate) / (maxRate - minRate);
  if (normalized < 0.33) return HEATMAP_COLORS.low;
  if (normalized < 0.66) return HEATMAP_COLORS.mid;
  return HEATMAP_COLORS.high;
}

function TaxAnalytics({ estimations, onRefetch }: { estimations: TaxEstimation[]; onRefetch: () => void }) {
  const { toast } = useToast();
  const [timeFilter, setTimeFilter] = useState<string>("all");
  const [templateFilter, setTemplateFilter] = useState<string>("all");
  const [displayMode, setDisplayMode] = useState<'percentage' | 'dollar'>('percentage');
  const [isSeeding, setIsSeeding] = useState(false);
  const [seedResult, setSeedResult] = useState<SeedResult | null>(null);

  const availableTemplates = useMemo(() => {
    const templates = new Set<string>();
    estimations.forEach(est => {
      if (est.searchContext) {
        const match = est.searchContext.match(/template: (.+)/);
        if (match) templates.add(match[1]);
      }
    });
    return Array.from(templates).sort();
  }, [estimations]);

  const handleSeedTaxData = async () => {
    setIsSeeding(true);
    setSeedResult(null);
    try {
      const response = await fetch('/api/admin/seed-tax-estimations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });
      
      if (!response.ok) {
        let errorMsg = 'Failed to seed tax data';
        try {
          const error = await response.json();
          errorMsg = error.error || errorMsg;
        } catch {
          errorMsg = `Server error (${response.status})`;
        }
        throw new Error(errorMsg);
      }
      
      const result: SeedResult = await response.json();
      setSeedResult(result);
      toast({
        title: "Tax Data Seeded Successfully",
        description: `Processed ${result.templatesProcessed} templates across ${result.totalStatesProcessed} states`,
      });
      onRefetch();
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to seed tax data",
        variant: "destructive",
      });
    } finally {
      setIsSeeding(false);
    }
  };

  const filteredEstimations = useMemo(() => {
    if (timeFilter === "all") return estimations;
    
    const now = new Date();
    const filterMs = {
      "1h": 60 * 60 * 1000,
      "24h": 24 * 60 * 60 * 1000,
      "30d": 30 * 24 * 60 * 60 * 1000,
    }[timeFilter] || 0;

    return estimations.filter(est => {
      const savedDate = est.savedAt ? new Date(est.savedAt) : null;
      const matchesTime = timeFilter === "all" || (savedDate && (now.getTime() - savedDate.getTime() <= filterMs));
      
      let matchesTemplate = true;
      if (templateFilter !== "all") {
        const match = est.searchContext?.match(/template: (.+)/);
        matchesTemplate = match ? match[1] === templateFilter : false;
      }
      
      return matchesTime && matchesTemplate;
    });
  }, [estimations, timeFilter, templateFilter]);

  const stateAverages = useMemo(() => {
    const totals: Record<string, { sumRate: number; sumDollar: number; count: number; templates: Set<string> }> = {};
    filteredEstimations.forEach(est => {
      if (!totals[est.state]) totals[est.state] = { sumRate: 0, sumDollar: 0, count: 0, templates: new Set() };
      totals[est.state].sumRate += parseFloat(est.effectiveTaxRate);
      totals[est.state].sumDollar += parseFloat(est.totalCommunicationTax);
      totals[est.state].count += 1;
      if (est.searchContext) {
        const match = est.searchContext.match(/template: (.+)/);
        if (match) totals[est.state].templates.add(match[1]);
      }
    });

    return Object.entries(totals)
      .map(([state, data]) => ({
        state,
        avgRate: parseFloat((data.sumRate / data.count).toFixed(2)),
        avgDollar: parseFloat((data.sumDollar / data.count).toFixed(2)),
        count: data.count,
        templates: Array.from(data.templates),
      }))
      .sort((a, b) => displayMode === 'percentage' ? b.avgRate - a.avgRate : b.avgDollar - a.avgDollar);
  }, [filteredEstimations, displayMode]);

  const { minState, maxState, minVal, maxVal } = useMemo(() => {
    if (stateAverages.length === 0) return { minState: null, maxState: null, minVal: 0, maxVal: 0 };
    const sorted = [...stateAverages].sort((a, b) => 
      displayMode === 'percentage' ? a.avgRate - b.avgRate : a.avgDollar - b.avgDollar
    );
    return {
      minState: sorted[0],
      maxState: sorted[sorted.length - 1],
      minVal: displayMode === 'percentage' ? sorted[0].avgRate : sorted[0].avgDollar,
      maxVal: displayMode === 'percentage' ? sorted[sorted.length - 1].avgRate : sorted[sorted.length - 1].avgDollar,
    };
  }, [stateAverages, displayMode]);

  const uniqueStates = new Set(filteredEstimations.map(e => e.state)).size;
  const uniqueTemplates = new Set(
    filteredEstimations
      .filter(e => e.searchContext?.includes('template:'))
      .map(e => e.searchContext)
  ).size;

  const formatValue = (val: number) => {
    return displayMode === 'percentage' ? `${val}%` : `$${val.toFixed(2)}`;
  };

  return (
    <Card className="mb-8" id="tax-analytics">
      <CardHeader>
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-blue-500" />
              Tax Estimation Analytics
              <MetricInfo metricId="tax-analytics" />
            </CardTitle>
            <CardDescription>Average effective communication tax rates by state based on stored estimations</CardDescription>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex bg-muted p-1 rounded-lg">
              <Button
                size="sm"
                variant={displayMode === 'percentage' ? 'default' : 'ghost'}
                onClick={() => setDisplayMode('percentage')}
                className="h-8 text-xs"
              >
                % Shares
              </Button>
              <Button
                size="sm"
                variant={displayMode === 'dollar' ? 'default' : 'ghost'}
                onClick={() => setDisplayMode('dollar')}
                className="h-8 text-xs"
              >
                $ Values
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="template-filter" className="text-xs font-medium">Template:</Label>
              <Select value={templateFilter} onValueChange={setTemplateFilter}>
                <SelectTrigger id="template-filter" className="w-[180px] h-8 text-xs">
                  <SelectValue placeholder="All Templates" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Templates</SelectItem>
                  {availableTemplates.map(tmpl => (
                    <SelectItem key={tmpl} value={tmpl}>{tmpl}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="time-filter" className="text-xs font-medium">Time Range:</Label>
              <Select value={timeFilter} onValueChange={setTimeFilter}>
                <SelectTrigger id="time-filter" className="w-[120px] h-8 text-xs">
                  <SelectValue placeholder="Select range" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Time</SelectItem>
                  <SelectItem value="1h">Last 1 Hour</SelectItem>
                  <SelectItem value="24h">Last 24 Hours</SelectItem>
                  <SelectItem value="30d">Last 30 Days</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button 
              size="sm" 
              onClick={handleSeedTaxData}
              disabled={isSeeding}
              className="bg-gradient-to-r from-blue-500 to-purple-500 hover:from-blue-600 hover:to-purple-600"
            >
              {isSeeding ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Seeding...
                </>
              ) : (
                <>
                  <Database className="h-4 w-4 mr-2" />
                  Seed Tax Data
                </>
              )}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {seedResult && (
          <div className="bg-green-50 border border-green-200 rounded-lg p-4">
            <div className="flex items-center gap-2 mb-3">
              <CheckCircle2 className="h-5 w-5 text-green-600" />
              <span className="font-medium text-green-800">Seeding Complete</span>
            </div>
            <div className="grid grid-cols-3 gap-4 text-sm">
              <div className="text-center p-2 bg-background rounded border">
                <div className="text-2xl font-bold text-green-600">{seedResult.templatesProcessed}</div>
                <div className="text-muted-foreground">Templates Processed</div>
              </div>
              <div className="text-center p-2 bg-background rounded border">
                <div className="text-2xl font-bold text-blue-600">{seedResult.totalStatesProcessed}</div>
                <div className="text-muted-foreground">States Calculated</div>
              </div>
              <div className="text-center p-2 bg-background rounded border">
                <div className="text-2xl font-bold text-purple-600">{seedResult.totalEstimationsCreated}</div>
                <div className="text-muted-foreground">Estimations Created</div>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-blue-50 p-3 rounded-lg text-center">
            <div className="text-xl font-bold text-blue-700">{uniqueStates}</div>
            <div className="text-xs text-blue-600 flex items-center justify-center gap-1">States with Data <MetricInfo metricId="tax-states-covered" /></div>
          </div>
          <div className="bg-purple-50 p-3 rounded-lg text-center">
            <div className="text-xl font-bold text-purple-700">{uniqueTemplates}</div>
            <div className="text-xs text-purple-600 flex items-center justify-center gap-1">Templates Evaluated <MetricInfo metricId="tax-templates-evaluated" /></div>
          </div>
          {minState && (
            <div className="bg-green-50 p-3 rounded-lg text-center">
              <div className="flex items-center justify-center gap-1">
                <TrendingDown className="h-4 w-4 text-green-600" />
                <span className="text-xl font-bold text-green-700">
                  {formatValue(displayMode === 'percentage' ? minState.avgRate : minState.avgDollar)}
                </span>
              </div>
              <div className="text-xs text-green-600 truncate" title={minState.state}>{minState.state}</div>
              <div className="text-[10px] text-green-500 flex items-center justify-center gap-1">Lowest {displayMode === 'percentage' ? 'Rate' : 'Value'} <MetricInfo metricId="tax-lowest-state" /></div>
            </div>
          )}
          {maxState && (
            <div className="bg-red-50 p-3 rounded-lg text-center">
              <div className="flex items-center justify-center gap-1">
                <TrendingUp className="h-4 w-4 text-red-600" />
                <span className="text-xl font-bold text-red-700">
                  {formatValue(displayMode === 'percentage' ? maxState.avgRate : maxState.avgDollar)}
                </span>
              </div>
              <div className="text-xs text-red-600 truncate" title={maxState.state}>{maxState.state}</div>
              <div className="text-[10px] text-red-500 flex items-center justify-center gap-1">Highest {displayMode === 'percentage' ? 'Rate' : 'Value'} <MetricInfo metricId="tax-highest-state" /></div>
            </div>
          )}
        </div>

        {stateAverages.length > 0 && (
          <div className="space-y-4">
            <h4 className="font-medium text-sm flex items-center gap-2">
              <MapIcon className="h-4 w-4" />
              State Tax {displayMode === 'percentage' ? 'Rate' : 'Value'} Heat Map
              <MetricInfo metricId="tax-heatmap" />
            </h4>
            <div className="flex items-center gap-2 text-xs mb-2">
              <span className="flex items-center gap-1">
                <span className="w-3 h-3 rounded" style={{ backgroundColor: HEATMAP_COLORS.low }}></span>
                Low
              </span>
              <span className="flex items-center gap-1">
                <span className="w-3 h-3 rounded" style={{ backgroundColor: HEATMAP_COLORS.mid }}></span>
                Medium
              </span>
              <span className="flex items-center gap-1">
                <span className="w-3 h-3 rounded" style={{ backgroundColor: HEATMAP_COLORS.high }}></span>
                High
              </span>
            </div>
            <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 lg:grid-cols-13 gap-1">
              {stateAverages.map((item) => {
                const currentVal = displayMode === 'percentage' ? item.avgRate : item.avgDollar;
                return (
                  <div
                    key={item.state}
                    className="p-2 rounded text-center text-[10px] font-medium text-white cursor-pointer hover:scale-105 transition-transform"
                    style={{ backgroundColor: getHeatmapColor(currentVal, minVal, maxVal) }}
                    title={`${item.state}: ${formatValue(currentVal)} avg (${item.count} estimations)`}
                  >
                    <div className="truncate">{US_STATE_ABBREVIATIONS[item.state] || item.state.substring(0, 2).toUpperCase()}</div>
                    <div>{formatValue(currentVal)}</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {stateAverages.length > 0 ? (
          <div className="space-y-2">
            <h4 className="font-medium text-sm flex items-center gap-2">
              State Tax {displayMode === 'percentage' ? 'Rate' : 'Value'} Comparison
              <MetricInfo metricId="tax-state-chart" />
            </h4>
            <div className="h-[400px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={stateAverages}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="state" tick={{ fontSize: 10 }} interval={0} angle={-45} textAnchor="end" height={80} />
                <YAxis label={{ value: displayMode === 'percentage' ? 'Effective Rate (%)' : 'Tax Value ($)', angle: -90, position: 'insideLeft' }} />
                <Tooltip
                  formatter={(value: number) => [formatValue(value), `Avg. ${displayMode === 'percentage' ? 'Effective Rate' : 'Tax Value'}`]}
                />
                <Bar dataKey={displayMode === 'percentage' ? 'avgRate' : 'avgDollar'} radius={[4, 4, 0, 0]}>
                  {stateAverages.map((entry) => {
                    const currentVal = displayMode === 'percentage' ? entry.avgRate : entry.avgDollar;
                    return (
                      <Cell key={`cell-${entry.state}`} fill={getHeatmapColor(currentVal, minVal, maxVal)} />
                    );
                  })}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
            </div>
          </div>
        ) : (
          <div className="h-[300px] w-full flex flex-col items-center justify-center text-muted-foreground bg-muted/50 rounded-lg border border-dashed">
            <Activity className="h-8 w-8 mb-2 opacity-20" />
            <p className="mb-4">No data available for the selected time range</p>
            <Button 
              size="sm" 
              variant="outline"
              onClick={handleSeedTaxData}
              disabled={isSeeding}
            >
              {isSeeding ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Database className="h-4 w-4 mr-2" />}
              Seed Tax Data from Templates
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

interface AdminStats {
  totalUsers: number;
  totalPlans: number;
  totalTemplates: number;
  recentActivity: any[];
}

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

function AdminNavBadge({ queryKey }: { queryKey?: string }) {
  const { data } = useQuery<{ count: number }>({
    queryKey: queryKey ? [queryKey] : ["__nav_badge_disabled__"],
    enabled: !!queryKey,
    refetchInterval: 30000,
  });
  // Subscribe to live SLA breach events so the badge refreshes immediately
  // on push instead of waiting for the next poll. The hook is a no-op for
  // users that aren't allowed on the support-ops topic.
  useTicketWebSocket(
    queryKey === "/api/support-ops/sla-breaches/active-count" ? ["support-ops"] : [],
    (msg) => {
      if (!queryKey) return;
      if (msg.type === "sla_breach" || msg.type === "sla_breach_ack") {
        queryClient.invalidateQueries({ queryKey: [queryKey] });
      }
    },
  );
  if (!queryKey || !data || !data.count) return null;
  return (
    <span
      className="ml-auto inline-flex items-center justify-center rounded-full bg-destructive text-destructive-foreground text-[10px] font-bold min-w-[18px] h-[18px] px-1"
      data-testid={`badge-nav-${queryKey.replace(/[^a-z0-9]+/gi, "-")}`}
      title={`${data.count} active`}
    >
      {data.count > 99 ? "99+" : data.count}
    </span>
  );
}

// Valid time-range values (in hours) for the dashboard's Network section
// selector. The default (1 / 1H) is dropped from the URL to keep it clean.
const WNOC_TIME_RANGE_VALUES = [1, 6, 12, 24, 48, 168, 720] as const;
const WNOC_DEFAULT_TIME_RANGE = 1;

// URL query-param key that persists the admin dashboard's network time-range
// selection across reloads and supports deep-linking. Mirrors the pattern used
// in wnoc.tsx (prefixed key + replaceState) but uses its own key so the two
// pages don't clobber each other's ranges.
const WNOC_TIME_RANGE_QS_KEY = 'adminNetworkRange';

function readWnocTimeRangeFromUrl(): number {
  if (typeof window === "undefined") return WNOC_DEFAULT_TIME_RANGE;
  const raw = new URLSearchParams(window.location.search).get(WNOC_TIME_RANGE_QS_KEY);
  const parsed = raw !== null ? Number(raw) : NaN;
  return (WNOC_TIME_RANGE_VALUES as readonly number[]).includes(parsed)
    ? parsed
    : WNOC_DEFAULT_TIME_RANGE;
}

// Mirror the time range into the URL (replaceState so we don't add history
// entries), preserving all other params. The default value drops the key.
function writeWnocTimeRangeToUrl(value: number): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (value !== WNOC_DEFAULT_TIME_RANGE) params.set(WNOC_TIME_RANGE_QS_KEY, String(value));
  else params.delete(WNOC_TIME_RANGE_QS_KEY);
  const qs = params.toString();
  const newUrl = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
  window.history.replaceState(window.history.state, "", newUrl);
}

export default function AdminDashboard() {
  const { data: websiteCapabilities } = useWebsiteCapabilities();
  const websiteNavItems = ADMIN_NAV_ITEMS.filter(item => item.href !== "/website/manage" || websiteCapabilities?.canManage);
  const { toast } = useToast();
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [showOwnerAccessDenied, setShowOwnerAccessDenied] = useState<string | null>(null);
  const [wnocTimeRange, setWnocTimeRange] = useState<number>(() => readWnocTimeRangeFromUrl());
  useEffect(() => {
    writeWnocTimeRangeToUrl(wnocTimeRange);
  }, [wnocTimeRange]);
  const kpiPeriod: BusinessKpiPeriod =
    wnocTimeRange === 1 ? "1h" :
    wnocTimeRange === 6 ? "6h" :
    wnocTimeRange === 12 ? "12h" :
    wnocTimeRange === 48 ? "48h" :
    wnocTimeRange === 168 ? "7d" :
    wnocTimeRange === 720 ? "30d" :
    "24h";
  const setKpiPeriod = (p: BusinessKpiPeriod) => {
    const map: Record<BusinessKpiPeriod, number> = {
      "1h": 1, "6h": 6, "12h": 12, "24h": 24, "48h": 48, "7d": 168, "30d": 720,
    };
    setWnocTimeRange(map[p]);
  };
  const [kpiBrandId, setKpiBrandId] = useState<string>("all");
  const [subRevBrandId, setSubRevBrandId] = useState<string>("all");
  const [lastRefreshed, setLastRefreshed] = useState<Date>(new Date());
  const [isRefreshing, setIsRefreshing] = useState(false);
  // Live filters for the admin navigation: the header dropdown menu and the
  // bottom "Quick Access Console" grid each get their own search box.
  const [menuSearch, setMenuSearch] = useState("");
  const appSignOut = useAppSignOut();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const handleLogout = async () => {
    setIsSigningOut(true);
    try {
      await appSignOut();
    } catch {
      setIsSigningOut(false);
      toast({ title: t("common.error"), description: "Failed to logout. Please try again.", variant: "destructive" });
    }
  };
  const logoutConfirm = useLogoutConfirm(handleLogout);
  const [consoleSearch, setConsoleSearch] = useState("");

  const { data: user, isLoading: userLoading, error: userError } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    staleTime: 0,
    retry: false,
  });

  if (userLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (user?.role === "agent") {
    return (
      <div className="min-h-screen bg-muted flex flex-col items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardHeader className="text-center">
            <HelpCircle className="h-12 w-12 text-blue-500 mx-auto mb-2" />
            <CardTitle>Help & Support</CardTitle>
            <CardDescription>
              As an agent, you have access to the help resources.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-center text-muted-foreground">
              You can view help articles and support documentation.
              For administrative tasks, please contact a system administrator.
            </p>
            <div className="flex flex-col gap-2">
              <Link href="/help-center">
                <Button className="w-full">
                  <FileText className="mr-2 h-4 w-4" />
                  Help Center
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (user?.role === "user" || user?.role === "tester") {
    return (
      <div className="min-h-screen bg-muted flex flex-col items-center justify-center p-4">
        <Card className="max-w-md w-full">
          <CardHeader className="text-center">
            <HelpCircle className="h-12 w-12 text-blue-500 mx-auto mb-2" />
            <CardTitle>Support</CardTitle>
            <CardDescription>
              Need assistance? Our support team is here to help.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-center text-muted-foreground">
              You can access our support page to find answers or contact our team.
            </p>
            <div className="flex flex-col gap-2">
              <Link href="/support">
                <Button className="w-full">
                  <HelpCircle className="mr-2 h-4 w-4" />
                  Go to Support
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { data: serviceTemplates = [], isLoading: templatesLoading, error: templatesError } = useQuery<any[]>({
    queryKey: ["/api/admin/service-templates"],
    enabled: !!user && (user.role === "admin" || user.role === "owner" || user.role === "agent"),
  });

  const isAdminRole = !!user && (user.role === "admin" || user.role === "owner" || user.role === "agent");

  const { data: locationData, isLoading: isLoadingLocations, isError: isErrorLocations } = useQuery({
    queryKey: ['/api/wnoc/api-calls-by-location', wnocTimeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/api-calls-by-location/${wnocTimeRange}`);
      if (!res.ok) throw new Error('Failed to fetch location data');
      return res.json();
    },
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: apiInsights, isLoading: isLoadingInsights, isError: isErrorInsights } = useQuery({
    queryKey: ['/api/wnoc/api-call-insights', wnocTimeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/api-call-insights/${wnocTimeRange}`);
      if (!res.ok) throw new Error('Failed to fetch API insights');
      return res.json();
    },
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: networkTypeData, isLoading: isLoadingNetworkType, isError: isErrorNetworkType } = useQuery({
    queryKey: ['/api/wnoc/network-type-insights', wnocTimeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/network-type-insights?hours=${wnocTimeRange}`);
      if (!res.ok) throw new Error('Failed to fetch network type data');
      return res.json();
    },
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: operatorData, isLoading: isLoadingOperators, isError: isErrorOperators } = useQuery({
    queryKey: ['/api/wnoc/network-operator-insights', wnocTimeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/network-operator-insights?hours=${wnocTimeRange}`);
      if (!res.ok) throw new Error('Failed to fetch operator data');
      return res.json();
    },
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: deviceData, isLoading: isLoadingDevices, isError: isErrorDevices } = useQuery({
    queryKey: ['/api/wnoc/device-insights', wnocTimeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/device-insights?hours=${wnocTimeRange}`);
      if (!res.ok) throw new Error('Failed to fetch device data');
      return res.json();
    },
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: organizations, isLoading: isLoadingOrgs } = useQuery<any[]>({
    queryKey: ['/api/wnoc/organizations'],
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: brands, isLoading: isLoadingBrands } = useQuery<any[]>({
    queryKey: ['/api/wnoc/brands'],
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: orgStats, isLoading: isLoadingOrgStats } = useQuery<any[]>({
    queryKey: ['/api/wnoc/organization-stats'],
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: networkStats, isLoading: isLoadingNetworkStats } = useQuery<any[]>({
    queryKey: ['/api/wnoc/network-session-stats', wnocTimeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/network-session-stats?hours=${wnocTimeRange}`);
      if (!res.ok) throw new Error('Failed to fetch network session stats');
      return res.json();
    },
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: locationInsights, isLoading: isLoadingLocationInsights } = useQuery<any[]>({
    queryKey: ['/api/wnoc/location-insights', wnocTimeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/location-insights?hours=${wnocTimeRange}`);
      if (!res.ok) throw new Error('Failed to fetch location insights');
      return res.json();
    },
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: connectionTypeInsights, isLoading: isLoadingConnectionType } = useQuery<any[]>({
    queryKey: ['/api/wnoc/connection-type-insights', wnocTimeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/connection-type-insights?hours=${wnocTimeRange}`);
      if (!res.ok) throw new Error('Failed to fetch connection type insights');
      return res.json();
    },
    enabled: isAdminRole,
    retry: 1,
  });

  const { data: meteredUsage, isLoading: isLoadingMeteredUsage } = useQuery<any>({
    queryKey: ['/api/wnoc/metered-usage'],
    queryFn: async () => {
      const res = await fetch('/api/wnoc/metered-usage');
      if (!res.ok) throw new Error('Failed to fetch metered usage');
      return res.json();
    },
    enabled: isAdminRole,
    refetchInterval: 30000,
    retry: 1,
  });

  const formatDuration = (seconds: number) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
  };

  const networkStatsList = Array.isArray(networkStats) ? networkStats : [];
  const stats4G = networkStatsList.find((s: any) => s.networkType === '4G') || {};
  const stats5G = networkStatsList.find((s: any) => s.networkType === '5G') || {};
  const latestOrgStats = Array.isArray(orgStats) && orgStats.length > 0 ? orgStats[0] : null;

  const wnocKpis = useMemo(() => {
    // Headline API numbers come from the same API call log as the Users table,
    // so the cards and the table always agree. Expected outcomes (not
    // permitted, nothing recorded yet, not configured) are not errors.
    const totals = apiInsights?.totals;
    const totalCalls = Number(totals?.totalCalls ?? 0);
    const errorCalls = Number(totals?.errorCalls ?? 0);
    const handledCalls = Number(totals?.handledCalls ?? 0);
    const successRate: number | null = typeof totals?.successRate === 'number' ? totals.successRate : null;
    const avgLatency = Number(totals?.avgDuration ?? 0);
    const activeUsers = Number(totals?.activeUsers ?? (apiInsights?.byUser || []).length);

    return { totalCalls, successRate, errorCalls, handledCalls, avgLatency, activeUsers };
  }, [apiInsights]);

  const countryAggregation = useMemo(() => {
    const locations = Array.isArray(locationData) ? locationData : [];
    const byCountry: Record<string, { country: string; countryCode: string; totalCalls: number; successCalls: number; errorCalls: number }> = {};
    for (const loc of locations) {
      const key = loc.countryCode || loc.country || 'Unknown';
      if (!byCountry[key]) {
        byCountry[key] = { country: loc.country || 'Unknown', countryCode: loc.countryCode || '', totalCalls: 0, successCalls: 0, errorCalls: 0 };
      }
      byCountry[key].totalCalls += Number(loc.totalCalls || 0);
      byCountry[key].successCalls += Number(loc.successCalls || 0);
      byCountry[key].errorCalls += Number(loc.errorCalls || 0);
    }
    return Object.values(byCountry).sort((a, b) => b.totalCalls - a.totalCalls);
  }, [locationData]);

  const topCities = useMemo(() => {
    const locations = Array.isArray(locationData) ? locationData : [];
    return locations
      .filter((l: any) => l.city)
      .sort((a: any, b: any) => Number(b.totalCalls) - Number(a.totalCalls))
      .slice(0, 10);
  }, [locationData]);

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

  // Check if user is admin or owner
  if (!user || (user.role !== "admin" && user.role !== "owner" && user.role !== "agent")) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-red-50 to-orange-50">
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-red-600">
              <AlertTriangle className="h-5 w-5" />
              Access Denied
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground mb-4">
              You don't have permission to access the admin dashboard.
            </p>
            <Link href="/home">
              <Button variant="outline" className="w-full">
                {t("nav.backToHome")}
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-muted/30 dark:bg-background/30 pb-12">
      {/* Admin Header with Hamburger Menu */}
      <header className="sticky top-0 z-40 w-full border-b bg-background/80 dark:bg-background/80 backdrop-blur-md">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <SystemLogo variant="icon" className="h-6 w-6" data-testid="admin-header-logo" />
            <div>
              <p className="text-xs text-muted-foreground hidden sm:block">{t("admin.subtitle")}</p>
            </div>
          </div>
          
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10"
              onClick={logoutConfirm.request}
              disabled={isSigningOut}
              title={t("common.logout")}
              aria-label={t("common.logout")}
              data-testid="button-admin-logout"
            >
              {isSigningOut ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogOut className="h-4 w-4" />}
            </Button>
            <LanguageSelector />
            <ThemeToggle />
            <RoleSwitcher />
            <CommonsUnreadBadge />
            <NotificationCenter />
            <Link href="/home">
              <Button variant="ghost" size="icon" className="h-10 w-10 hidden md:flex">
                <Home className="h-4 w-4" />
              </Button>
            </Link>
            
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="h-10 w-10 rounded-full border-2 border-primary/20 hover:border-primary/50 transition-all">
                  <Menu className="h-5 w-5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64 lg:w-max lg:min-w-80 lg:max-w-[calc(100vw-2rem)] max-h-[80vh] overflow-y-auto z-[9999]">
                <DropdownMenuLabel className="p-0">
                  <Link href="/" className="flex items-center gap-2 px-2 py-1.5 text-sm font-semibold hover:text-primary transition-colors">
                    <Home className="h-4 w-4" />
                    Connectivity Management
                  </Link>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <div
                  className="px-2 py-1.5 sticky top-0 bg-popover z-10"
                  onKeyDown={(e) => { if (e.key !== "Escape") e.stopPropagation(); }}
                >
                  <div className="relative">
                    <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                    <Input
                      value={menuSearch}
                      onChange={(e) => setMenuSearch(e.target.value)}
                      placeholder="Search menu…"
                      aria-label="Search admin menu"
                      className="h-8 pl-7 pr-7 text-sm"
                      data-testid="input-admin-menu-search"
                    />
                    {menuSearch && (
                      <button
                        type="button"
                        onClick={() => setMenuSearch("")}
                        aria-label="Clear search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        data-testid="button-admin-menu-search-clear"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                {(() => {
                  const q = menuSearch.trim().toLowerCase();
                  const items = q
                    ? websiteNavItems.filter((i) => i.label.toLowerCase().includes(q))
                    : websiteNavItems;
                  if (items.length === 0) {
                    return (
                      <div className="px-2 py-4 text-center text-xs text-muted-foreground">
                        No matching menu items
                      </div>
                    );
                  }
                  return items.map((item) => {
                    const Icon = item.icon;
                    const isBackendRoute = item.href.startsWith('/api-');
                    const isOwnerLocked = ((item as any).ownerOnly || item.label === "Product Roadmap") && user?.role !== "owner";
                    if (isOwnerLocked) {
                      return (
                        <DropdownMenuItem key={item.label} disabled className="flex items-center gap-3 py-2 opacity-50">
                          <Icon className={`h-4 w-4 ${item.color || ''}`} />
                          <span className="text-sm font-medium lg:whitespace-nowrap">{item.label}</span>
                          <span className="ml-auto text-[10px] text-muted-foreground">Owner only</span>
                        </DropdownMenuItem>
                      );
                    }
                    return (
                      <DropdownMenuItem key={item.label} asChild>
                        {isBackendRoute ? (
                          <a href={item.href} className="flex items-center gap-3 cursor-pointer py-2">
                            <Icon className={`h-4 w-4 ${item.color || ''}`} />
                            <span className="text-sm font-medium lg:whitespace-nowrap">{item.label}</span>
                            <AdminNavBadge queryKey={(item as any).badgeQueryKey} />
                          </a>
                        ) : (
                          <Link href={item.href} className="flex items-center gap-3 cursor-pointer py-2">
                            <Icon className={`h-4 w-4 ${item.color || ''}`} />
                            <span className="text-sm font-medium lg:whitespace-nowrap">{item.label}</span>
                            <AdminNavBadge queryKey={(item as any).badgeQueryKey} />
                          </Link>
                        )}
                      </DropdownMenuItem>
                    );
                  });
                })()}
              </DropdownMenuContent>
            </DropdownMenu>
            {logoutConfirm.dialog}
          </div>
        </div>
      </header>

      <div className="container mx-auto px-4 py-8">
        <div className="flex flex-col gap-4 mb-8">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h2 className="text-3xl font-bold tracking-tight text-foreground">{t("admin.welcome")}, {user?.name?.split(' ')[0] || 'Admin'}</h2>
              <p className="text-muted-foreground">{t("admin.whatsHappening")}</p>
            </div>
            <div className="flex items-center gap-3">
              <Button 
                variant="outline" 
                className="gap-2 shadow-sm"
                disabled={isRefreshing}
                onClick={() => {
                  setIsRefreshing(true);
                  queryClient.invalidateQueries().then(() => {
                    setLastRefreshed(new Date());
                    setIsRefreshing(false);
                  });
                }}
              >
                {isRefreshing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                <span className="hidden sm:inline">
                  {lastRefreshed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </Button>
              <Link href="/home">
                <Button className="gap-2 shadow-md">
                  <ArrowLeft className="h-4 w-4" />
                  {t("nav.backToHome")}
                </Button>
              </Link>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-row items-center gap-1 w-full sm:w-auto overflow-x-auto pb-2 sm:pb-0 scrollbar-hide flex-nowrap">
            {([
              { value: 1, label: '1H' },
              { value: 6, label: '6H' },
              { value: 12, label: '12H' },
              { value: 24, label: '24H' },
              { value: 48, label: '48H' },
              { value: 168, label: '7D' },
              { value: 720, label: '30D' },
            ] as const).map((opt) => (
              <button
                key={opt.value}
                onClick={() => setWnocTimeRange(opt.value)}
                className={`flex-shrink-0 px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  wnocTimeRange === opt.value ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <DemoDataToggle />
          </div>
        </div>

        {/* WNOC API Usage Overview */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          <Card className="border-none shadow-sm bg-background dark:bg-muted">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">API Calls <MetricInfo metricId="wnoc-total-calls" /></CardTitle>
                <Activity className="h-4 w-4 text-blue-500" />
              </div>
            </CardHeader>
            <CardContent>
              {isLoadingInsights ? <Skeleton className="h-7 w-20" /> : (
                <div className="text-2xl font-bold text-blue-600" data-testid="kpi-api-calls">{wnocKpis.totalCalls.toLocaleString()}</div>
              )}
              <p className="text-[10px] text-muted-foreground mt-1">Last {wnocTimeRange >= 24 ? `${Math.round(wnocTimeRange / 24)} day${Math.round(wnocTimeRange / 24) !== 1 ? 's' : ''}` : `${wnocTimeRange}h`}</p>
            </CardContent>
          </Card>

          <Card className="border-none shadow-sm bg-background dark:bg-muted">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">Success Rate <MetricInfo metricId="wnoc-success-rate" /></CardTitle>
                <CheckCircle2 className="h-4 w-4 text-green-500" />
              </div>
            </CardHeader>
            <CardContent>
              {isLoadingInsights ? <Skeleton className="h-7 w-16" /> : (
                <div className="text-2xl font-bold text-green-600" data-testid="kpi-success-rate">{wnocKpis.successRate === null ? '—' : `${wnocKpis.successRate}%`}</div>
              )}
              <p className="text-[10px] text-muted-foreground mt-1">
                {wnocKpis.successRate === null
                  ? 'No API calls yet'
                  : `${wnocKpis.errorCalls.toLocaleString()} real error${wnocKpis.errorCalls === 1 ? '' : 's'}${wnocKpis.handledCalls > 0 ? ` · ${wnocKpis.handledCalls.toLocaleString()} expected (no data / no access)` : ''}`}
              </p>
            </CardContent>
          </Card>

          <Card className="border-none shadow-sm bg-background dark:bg-muted">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">Avg Latency <MetricInfo metricId="admin-avg-latency" /></CardTitle>
                <Gauge className="h-4 w-4 text-orange-500" />
              </div>
            </CardHeader>
            <CardContent>
              {isLoadingInsights ? <Skeleton className="h-7 w-16" /> : (
                <div className="text-2xl font-bold text-orange-600" data-testid="kpi-avg-latency">{wnocKpis.avgLatency}<span className="text-sm font-normal ml-0.5">ms</span></div>
              )}
              <p className="text-[10px] text-muted-foreground mt-1">Average API response time</p>
            </CardContent>
          </Card>

          <Card className="border-none shadow-sm bg-background dark:bg-muted">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">Active Users <MetricInfo metricId="admin-active-users" /></CardTitle>
                <Users className="h-4 w-4 text-purple-500" />
              </div>
            </CardHeader>
            <CardContent>
              {isLoadingInsights ? <Skeleton className="h-7 w-12" /> : (
                <div className="text-2xl font-bold text-purple-600">{wnocKpis.activeUsers}</div>
              )}
              <p className="text-[10px] text-muted-foreground mt-1">With API activity</p>
            </CardContent>
          </Card>
        </div>

        {/* WNOC Insights Tabs */}
        <Card className="mb-8 border-none shadow-sm">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-base">
              <Globe className="h-5 w-5 text-blue-500" />
              {t("wnoc.apiUsage")}
              <MetricInfo metricId="admin-api-usage" />
            </CardTitle>
            <CardDescription>Last {wnocTimeRange >= 24 ? `${Math.round(wnocTimeRange / 24)} day${Math.round(wnocTimeRange / 24) !== 1 ? 's' : ''}` : `${wnocTimeRange}h`} of WNOC activity</CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="countries" className="w-full">
              <div className="overflow-x-auto -mx-1 px-1 mb-4">
                <TabsList className="inline-flex w-auto min-w-full md:grid md:w-full md:grid-cols-5">
                  <TabsTrigger value="countries" className="text-xs whitespace-nowrap">Countries</TabsTrigger>
                  <TabsTrigger value="cities" className="text-xs whitespace-nowrap">Cities</TabsTrigger>
                  <TabsTrigger value="users" className="text-xs whitespace-nowrap">Users</TabsTrigger>
                  <TabsTrigger value="latency" className="text-xs whitespace-nowrap">Latency</TabsTrigger>
                  <TabsTrigger value="devices" className="text-xs whitespace-nowrap">Devices & ISPs</TabsTrigger>
                </TabsList>
              </div>

              <TabsContent value="countries">
                {isLoadingLocations ? (
                  <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-10 w-full" />)}</div>
                ) : isErrorLocations ? (
                  <div className="text-center py-8 text-red-500 text-sm">Failed to load location data. Please try refreshing.</div>
                ) : countryAggregation.length > 0 ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Country</TableHead>
                          <TableHead className="text-right">Total</TableHead>
                          <TableHead className="text-right">Success</TableHead>
                          <TableHead className="text-right">Errors</TableHead>
                          <TableHead className="text-right">Rate</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {countryAggregation.slice(0, 15).map((c, i) => (
                          <TableRow key={i}>
                            <TableCell className="font-medium">{c.country} {c.countryCode ? `(${c.countryCode})` : ''}</TableCell>
                            <TableCell className="text-right">{c.totalCalls.toLocaleString()}</TableCell>
                            <TableCell className="text-right text-green-600">{c.successCalls.toLocaleString()}</TableCell>
                            <TableCell className="text-right text-red-600">{c.errorCalls.toLocaleString()}</TableCell>
                            <TableCell className="text-right">{c.totalCalls > 0 ? Math.round((c.successCalls / c.totalCalls) * 100) : 0}%</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <div className="text-center py-8 text-muted-foreground">No API location data available</div>
                )}
              </TabsContent>

              <TabsContent value="cities">
                {isLoadingLocations ? (
                  <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-10 w-full" />)}</div>
                ) : isErrorLocations ? (
                  <div className="text-center py-8 text-red-500 text-sm">Failed to load city data. Please try refreshing.</div>
                ) : topCities.length > 0 ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>City</TableHead>
                          <TableHead>Country</TableHead>
                          <TableHead className="text-right">Total</TableHead>
                          <TableHead className="text-right">Success</TableHead>
                          <TableHead className="text-right">Errors</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {topCities.map((c: any, i: number) => (
                          <TableRow key={i}>
                            <TableCell className="font-medium">{c.city}</TableCell>
                            <TableCell className="text-muted-foreground">{c.country} {c.countryCode ? `(${c.countryCode})` : ''}</TableCell>
                            <TableCell className="text-right">{Number(c.totalCalls).toLocaleString()}</TableCell>
                            <TableCell className="text-right text-green-600">{Number(c.successCalls).toLocaleString()}</TableCell>
                            <TableCell className="text-right text-red-600">{Number(c.errorCalls).toLocaleString()}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <div className="text-center py-8 text-muted-foreground">No city data available</div>
                )}
              </TabsContent>

              <TabsContent value="users">
                {isLoadingInsights ? (
                  <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-10 w-full" />)}</div>
                ) : isErrorInsights ? (
                  <div className="text-center py-8 text-red-500 text-sm">Failed to load user data. Please try refreshing.</div>
                ) : apiInsights?.byUser && apiInsights.byUser.length > 0 ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>User</TableHead>
                          <TableHead className="text-right">Total</TableHead>
                          <TableHead className="text-right">Success</TableHead>
                          <TableHead className="text-right">Errors</TableHead>
                          <TableHead className="text-right">Avg Duration</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {apiInsights.byUser.slice(0, 10).map((u: any, i: number) => (
                          <TableRow key={i}>
                            <TableCell className="font-medium">{u.userName || u.userEmail || 'Unknown'}</TableCell>
                            <TableCell className="text-right">{Number(u.totalCalls).toLocaleString()}</TableCell>
                            <TableCell className="text-right text-green-600">{Number(u.successCalls).toLocaleString()}</TableCell>
                            <TableCell className="text-right text-red-600">{Number(u.errorCalls).toLocaleString()}</TableCell>
                            <TableCell className="text-right">{u.avgDuration ? `${Math.round(Number(u.avgDuration))}ms` : '-'}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <div className="text-center py-8 text-muted-foreground">No user API data available</div>
                )}
              </TabsContent>

              <TabsContent value="latency">
                {isLoadingNetworkType ? (
                  <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-10 w-full" />)}</div>
                ) : isErrorNetworkType ? (
                  <div className="text-center py-8 text-red-500 text-sm">Failed to load network data. Please try refreshing.</div>
                ) : Array.isArray(networkTypeData) && networkTypeData.length > 0 ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Network Type</TableHead>
                          <TableHead className="text-right">Sessions</TableHead>
                          <TableHead className="text-right">Avg Speed</TableHead>
                          <TableHead className="text-right">Peak Speed</TableHead>
                          <TableHead className="text-right">Avg Latency</TableHead>
                          <TableHead className="text-right">Signal</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {networkTypeData.map((n: any, i: number) => (
                          <TableRow key={i}>
                            <TableCell className="font-medium">
                              <div className="flex items-center gap-2">
                                {n.networkType?.toLowerCase().includes('wifi') ? <Wifi className="h-3.5 w-3.5 text-blue-500" /> : <Signal className="h-3.5 w-3.5 text-green-500" />}
                                {n.networkType}
                              </div>
                            </TableCell>
                            <TableCell className="text-right">{Number(n.totalSessions).toLocaleString()}</TableCell>
                            <TableCell className="text-right">{Number(n.avgSpeed).toFixed(1)} Mbps</TableCell>
                            <TableCell className="text-right">{Number(n.peakSpeed).toFixed(1)} Mbps</TableCell>
                            <TableCell className="text-right">
                              <span className={Number(n.avgLatency) > 50 ? 'text-red-600' : Number(n.avgLatency) > 30 ? 'text-orange-600' : 'text-green-600'}>
                                {Number(n.avgLatency).toFixed(1)} ms
                              </span>
                            </TableCell>
                            <TableCell className="text-right">{n.avgSignalStrength ? `${Math.round(Number(n.avgSignalStrength))} dBm` : '-'}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <div className="text-center py-8 text-muted-foreground">No network data available</div>
                )}
              </TabsContent>

              <TabsContent value="devices">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div>
                    <h4 className="text-sm font-semibold mb-3 flex items-center gap-2">
                      <Monitor className="h-4 w-4 text-blue-500" />
                      Device Distribution
                    </h4>
                    {isLoadingDevices ? (
                      <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-8 w-full" />)}</div>
                    ) : isErrorDevices ? (
                      <div className="text-center py-6 text-red-500 text-sm">Failed to load device data</div>
                    ) : Array.isArray(deviceData) && deviceData.length > 0 ? (
                      <div className="space-y-3">
                        {deviceData.map((d: any, i: number) => {
                          const colors: Record<string, string> = { iOS: 'bg-blue-500', Android: 'bg-green-500', Windows: 'bg-cyan-500', macOS: 'bg-purple-500', Linux: 'bg-orange-500', Other: 'bg-gray-400' };
                          return (
                            <div key={i}>
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-xs font-medium">{d.device}</span>
                                <span className="text-xs text-muted-foreground">{d.count.toLocaleString()} ({d.percentage}%)</span>
                              </div>
                              <div className="w-full bg-muted h-2 rounded-full overflow-hidden">
                                <div className={`${colors[d.device] || 'bg-gray-400'} h-full rounded-full`} style={{ width: `${d.percentage}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="text-center py-6 text-muted-foreground text-sm">No device data</div>
                    )}
                  </div>

                  <div>
                    <h4 className="text-sm font-semibold mb-3 flex items-center gap-2">
                      <Radio className="h-4 w-4 text-green-500" />
                      ISP / Carrier Breakdown
                    </h4>
                    {isLoadingOperators ? (
                      <div className="space-y-2">{[1,2,3].map(i => <Skeleton key={i} className="h-8 w-full" />)}</div>
                    ) : isErrorOperators ? (
                      <div className="text-center py-6 text-red-500 text-sm">Failed to load ISP data</div>
                    ) : Array.isArray(operatorData) && operatorData.length > 0 ? (
                      <div className="overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Operator</TableHead>
                              <TableHead className="text-right">Sessions</TableHead>
                              <TableHead className="text-right">Latency</TableHead>
                              <TableHead className="text-right">Speed</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {operatorData.slice(0, 8).map((op: any, i: number) => (
                              <TableRow key={i}>
                                <TableCell className="font-medium text-sm">{op.networkOperator}</TableCell>
                                <TableCell className="text-right text-sm">{Number(op.totalSessions).toLocaleString()}</TableCell>
                                <TableCell className="text-right text-sm">{Number(op.avgLatency).toFixed(1)} ms</TableCell>
                                <TableCell className="text-right text-sm">{Number(op.avgSpeed).toFixed(1)} Mbps</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    ) : (
                      <div className="text-center py-6 text-muted-foreground text-sm">No ISP data</div>
                    )}
                  </div>
                </div>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>

        <div className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <Card className="w-full border-l-4 border-l-green-500 lg:w-auto lg:min-w-[260px]">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground uppercase tracking-wider">System Status</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center gap-2 text-green-600">
                <CheckCircle2 className="h-5 w-5" />
                <span className="font-bold">Operational</span>
              </div>
              <p className="text-xs text-muted-foreground mt-1">All services online</p>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-8 px-4 sm:px-0 max-w-full overflow-hidden">
          <section className="space-y-3" data-testid="section-network-overview">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <h2 className="text-xl font-semibold tracking-tight">Network</h2>
                <p className="text-sm text-muted-foreground">Live network operations overview — mirrors the WNOC Network tab.</p>
              </div>
            </div>
            <NetworkOverview timeRange={String(wnocTimeRange)} />
          </section>

          <BusinessKpisSection
            period={kpiPeriod}
            onPeriodChange={setKpiPeriod}
            brandId={kpiBrandId}
            onBrandChange={setKpiBrandId}
          />
          <CheckinSummary />
          <SubscriberRevenueSection
            period={kpiPeriod}
            brandId={subRevBrandId}
            onBrandChange={setSubRevBrandId}
          />
          <AgentActionKpisSection />
          <SupportTicketInsights />
          {(user?.role === "admin" || user?.role === "owner") && (
            <CodeDeploymentsView
              periodHours={wnocTimeRange as GitActivityPeriodHours}
              authorized
            />
          )}
        </div>

        {/* Quick Actions Navigation Bottom Grid */}
        <div className="mt-12 pt-12 border-t">
          <div className="flex items-center justify-between gap-3 flex-wrap mb-6">
            <h2 className="text-xl font-bold flex items-center gap-2">
              <Settings className="h-5 w-5 text-primary" />
              Quick Access Console
            </h2>
            <div className="relative w-full sm:w-72">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
              <Input
                value={consoleSearch}
                onChange={(e) => setConsoleSearch(e.target.value)}
                placeholder="Search admin menu…"
                aria-label="Search admin menu"
                className="pl-8 pr-8"
                data-testid="input-admin-console-search"
              />
              {consoleSearch && (
                <button
                  type="button"
                  onClick={() => setConsoleSearch("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  data-testid="button-admin-console-search-clear"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
          {(() => {
            const q = consoleSearch.trim().toLowerCase();
            const filtered = q
              ? websiteNavItems.filter((i) => i.label.toLowerCase().includes(q))
              : websiteNavItems;
            if (filtered.length === 0) {
              return (
                <div className="py-10 text-center text-sm text-muted-foreground" data-testid="text-admin-console-empty">
                  No modules match "{consoleSearch}".
                </div>
              );
            }
            return (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filtered.map((item) => {
              const Icon = item.icon;
              const isBackendRoute = item.href.startsWith('/api-');
              const CardComponent = (
                <Card className="hover:shadow-md transition-all cursor-pointer border-none bg-background dark:bg-muted group">
                  <CardContent className="p-4 flex items-center gap-4">
                    <div className={`p-3 rounded-lg bg-muted group-hover:bg-primary/10 transition-colors`}>
                      <Icon className={`h-5 w-5 ${item.color || 'text-primary'}`} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold truncate group-hover:text-primary transition-colors flex items-center gap-2">
                        <span className="truncate">{item.label}</span>
                        <AdminNavBadge queryKey={(item as any).badgeQueryKey} />
                      </div>
                      <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Navigate to module</div>
                    </div>
                  </CardContent>
                </Card>
              );
              const isOwnerOnly = (item as any).ownerOnly || item.label === "Product Roadmap";
              const isLockedForUser = isOwnerOnly && user?.role !== "owner";
              return isBackendRoute ? (
                <a key={item.label} href={item.href}>
                  {CardComponent}
                </a>
              ) : isLockedForUser ? (
                <button
                  key={item.label}
                  onClick={() => setShowOwnerAccessDenied(item.label)}
                  className="outline-none"
                >
                  <Card className="hover:shadow-md transition-all cursor-pointer border-none bg-background dark:bg-muted group opacity-60">
                    <CardContent className="p-4 flex items-center gap-4">
                      <div className={`p-3 rounded-lg bg-muted group-hover:bg-primary/10 transition-colors relative`}>
                        <Icon className={`h-5 w-5 ${item.color || 'text-primary'}`} />
                        <div className="absolute -top-1 -right-1 bg-red-500 rounded-full w-4 h-4 flex items-center justify-center">
                          <span className="text-[10px] font-bold text-white">!</span>
                        </div>
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-bold truncate group-hover:text-primary transition-colors">{item.label}</div>
                        <div className="text-[10px] text-muted-foreground uppercase tracking-wider">Owner only</div>
                      </div>
                    </CardContent>
                  </Card>
                </button>
              ) : (
                <Link key={item.label} href={item.href}>
                  {CardComponent}
                </Link>
              );
            })}
          </div>
            );
          })()}
        </div>

      </div>

      <Dialog open={!!showOwnerAccessDenied} onOpenChange={() => setShowOwnerAccessDenied(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader className="text-center">
            <div className="flex justify-center mb-4">
              <div className="text-5xl">🔒</div>
            </div>
            <DialogTitle>Access Restricted</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 text-center">
            <p className="text-sm text-muted-foreground">
              The {showOwnerAccessDenied} admin section is only available to workspace Owners.
            </p>
            <p className="text-xs text-muted-foreground">
              To gain access to this feature, please contact your workspace administrator to upgrade your role to Owner.
            </p>
          </div>
          <DialogFooter className="flex justify-center pt-4">
            <Button onClick={() => setShowOwnerAccessDenied(null)} className="w-full">
              Got it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  );
}

function QuickImeiSearch() {
  const { toast } = useToast();
  const [imeiValue, setImeiValue] = useState("");
  const [result, setResult] = useState<any>(null);

  const checkMutation = useMutation({
    mutationFn: async (imei: string) => {
      const res = await apiRequest("POST", "/api/admin/imei-check", { imei });
      return res.json();
    },
    onSuccess: (data: any) => {
      setResult(data);
    },
    onError: (error: any) => {
      setResult(null);
      toast({ title: "Check Failed", description: error.message || "Failed to check IMEI", variant: "destructive" });
    },
  });

  const handleSearch = () => {
    if (imeiValue.length !== 15) {
      toast({ title: "Invalid IMEI", description: "IMEI must be exactly 15 digits", variant: "destructive" });
      return;
    }
    checkMutation.mutate(imeiValue);
  };

  return (
    <Card className="w-full overflow-hidden">
      <CardHeader>
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2">
              <Smartphone className="h-5 w-5 text-blue-600 shrink-0" />
              IMEI Device Search
            </CardTitle>
            <CardDescription className="truncate">
              Check device blacklist status and network compatibility
            </CardDescription>
          </div>
          <Link to="/admin/device-management">
            <Button variant="outline" size="sm" className="shrink-0">
              <Ban className="h-4 w-4 mr-2" />
              Device Management
            </Button>
          </Link>
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col sm:flex-row gap-2 mb-3">
          <div className="flex gap-2 flex-1">
            <Input
              placeholder="Enter 15-digit IMEI..."
              value={imeiValue}
              onChange={(e) => {
                const val = e.target.value.replace(/\D/g, "").slice(0, 15);
                setImeiValue(val);
                if (result && val !== result.imei) setResult(null);
              }}
              onKeyDown={(e) => e.key === "Enter" && handleSearch()}
              maxLength={15}
              className="font-mono"
            />
            <Button onClick={handleSearch} disabled={checkMutation.isPending || imeiValue.length !== 15} size="sm">
              {checkMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            </Button>
          </div>
        </div>
        {imeiValue.length > 0 && imeiValue.length < 15 && (
          <p className="text-xs text-orange-500 mb-2">{imeiValue.length}/15 digits</p>
        )}

        {result && (
          <div className="space-y-3 animate-in fade-in slide-in-from-bottom-2 duration-300">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="flex-1 bg-muted rounded-lg p-3">
                <div className="grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <p className="text-xs text-muted-foreground">Make</p>
                    <p className="font-semibold">{result.make}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Model</p>
                    <p className="font-semibold">{result.model}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">IMEI</p>
                    <p className="font-mono text-xs">{result.imei}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Checked</p>
                    <p className="text-xs">{new Date(result.timestamp).toLocaleTimeString()}</p>
                  </div>
                </div>
              </div>
              <div className={`shrink-0 rounded-lg p-3 flex items-center gap-2 ${
                result.status === 'blacklisted' ? 'bg-red-100 text-red-800' :
                result.status === 'clean' ? 'bg-green-100 text-green-800' :
                'bg-orange-100 text-orange-800'
              }`}>
                {result.status === 'blacklisted' ? (
                  <Ban className="h-5 w-5" />
                ) : result.status === 'clean' ? (
                  <CheckCircle2 className="h-5 w-5" />
                ) : (
                  <AlertTriangle className="h-5 w-5" />
                )}
                <div>
                  <p className="font-bold text-sm">{result.status.toUpperCase()}</p>
                  {result.blacklistReason && (
                    <p className="text-xs">{result.blacklistReason}</p>
                  )}
                </div>
              </div>
            </div>

            {result.compatibility?.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {result.compatibility.map((net: any, idx: number) => (
                  <Badge key={idx} variant="outline" className={`text-xs ${net.isCompatible ? 'border-green-300 text-green-700' : 'border-red-300 text-red-700'}`}>
                    {net.isCompatible ? <CheckCircle2 className="h-3 w-3 mr-1" /> : <AlertTriangle className="h-3 w-3 mr-1" />}
                    {net.network}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function QuickCoverageCheck() {
  const { toast } = useToast();
  const [zipCode, setZipCode] = useState("");
  const [isLocating, setIsLocating] = useState(false);
  const [result, setResult] = useState<any>(null);
  const queryClient = useQueryClient();

  const checkMutation = useMutation({
    mutationFn: async (data: { zipCode: string; sourceType: string }) => {
      const res = await apiRequest("POST", "/api/admin/coverage-check", {
        zipCode: data.zipCode,
        sourceType: data.sourceType,
        deviceInfo: {
          connectionType: (navigator as any).connection?.effectiveType || "Broadband",
          isp: "Unknown",
        },
      });
      return res.json();
    },
    onSuccess: (data: any) => {
      setResult(data);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/coverage-checks"] });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to check coverage", variant: "destructive" });
    },
  });

  const handleManualCheck = () => {
    if (!/^\d{5}$/.test(zipCode)) {
      toast({ title: "Invalid Zip Code", description: "Please enter a valid 5-digit US zip code", variant: "destructive" });
      return;
    }
    checkMutation.mutate({ zipCode, sourceType: "manual_entry" });
  };

  const handleShareLocation = () => {
    if (!navigator.geolocation) {
      toast({ title: "Not Supported", description: "Geolocation is not supported by your browser", variant: "destructive" });
      return;
    }
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const { latitude, longitude } = position.coords;
          const response = await fetch(
            `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1`,
            { headers: { "Accept-Language": "en" } }
          );
          const data = await response.json();
          const postalCode = data.address?.postcode?.substring(0, 5);
          if (postalCode && /^\d{5}$/.test(postalCode)) {
            setZipCode(postalCode);
            checkMutation.mutate({ zipCode: postalCode, sourceType: "device_shared" });
          } else {
            toast({ title: "Location Error", description: "Could not determine zip code from your location", variant: "destructive" });
          }
        } catch {
          toast({ title: "Location Error", description: "Failed to resolve your location", variant: "destructive" });
        } finally {
          setIsLocating(false);
        }
      },
      () => {
        setIsLocating(false);
        toast({ title: "Location Denied", description: "Please allow location access or enter a zip code manually", variant: "destructive" });
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const getCoverageBadge = (status: string) => {
    const configs: Record<string, { className: string; label: string }> = {
      excellent: { className: "bg-green-100 text-green-800", label: "Excellent" },
      good: { className: "bg-blue-100 text-blue-800", label: "Good" },
      fair: { className: "bg-yellow-100 text-yellow-800", label: "Fair" },
      limited: { className: "bg-orange-100 text-orange-800", label: "Limited" },
      no_coverage: { className: "bg-red-100 text-red-800", label: "No Coverage" },
    };
    const config = configs[status] || { className: "bg-muted text-foreground", label: status };
    return <Badge className={config.className}>{config.label}</Badge>;
  };

  return (
    <Card className="w-full overflow-hidden">
      <CardHeader>
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2">
              <Signal className="h-5 w-5 text-blue-600 shrink-0" />
              Check Coverage
            </CardTitle>
            <CardDescription className="truncate">
              Verify network coverage and phone number inventory
            </CardDescription>
          </div>
          <Link to="/admin/check-coverage">
            <Button variant="outline" size="sm" className="shrink-0">
              <BarChart3 className="h-4 w-4 mr-2" />
              Full Dashboard
            </Button>
          </Link>
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col sm:flex-row gap-2 mb-3">
          <div className="flex gap-2 flex-1">
            <Input
              placeholder="Enter zip code (e.g. 10001)"
              value={zipCode}
              onChange={(e) => setZipCode(e.target.value.replace(/\D/g, "").slice(0, 5))}
              onKeyDown={(e) => e.key === "Enter" && handleManualCheck()}
              maxLength={5}
              className="font-mono"
            />
            <Button onClick={handleManualCheck} disabled={checkMutation.isPending} size="sm">
              {checkMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            </Button>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleShareLocation}
            disabled={isLocating || checkMutation.isPending}
          >
            {isLocating ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Navigation className="h-4 w-4 mr-1" />}
            <span className="hidden sm:inline">Share Location</span>
            <span className="sm:hidden">Locate</span>
          </Button>
        </div>

        {result && (
          <div className="space-y-3 mt-4 pt-4 border-t">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium">{result.city}, {result.state} — {result.zipCode}</p>
                <p className="text-xs text-muted-foreground">
                  via {result.sourceType === "device_shared" ? "device location" : "manual entry"}
                </p>
              </div>
              {getCoverageBadge(result.coverageStatus)}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <p className="text-xs text-muted-foreground mb-1">Coverage Score</p>
                <div className="flex items-center gap-2">
                  <Progress value={result.coverageScore} className="flex-1" />
                  <span className="text-sm font-bold">{result.coverageScore}%</span>
                </div>
              </div>
              <div>
                <p className="text-xs text-muted-foreground mb-1">Available Numbers</p>
                <p className="text-lg font-bold">
                  {result.availableNumbers}
                  <span className="text-xs font-normal text-muted-foreground ml-1">in zip</span>
                </p>
              </div>
            </div>

            {result.availableNumbers > 0 && result.numbers?.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {result.numbers.slice(0, 3).map((num: string, i: number) => (
                  <Badge key={i} variant="outline" className="font-mono text-xs">{num}</Badge>
                ))}
                {result.numbers.length > 3 && (
                  <Badge variant="secondary" className="text-xs">+{result.numbers.length - 3} more</Badge>
                )}
              </div>
            )}

            {result.availableNumbers === 0 && result.nearbyResults?.length > 0 && (
              <div className="p-3 bg-amber-50 dark:bg-amber-950/30 rounded-lg border border-amber-200 dark:border-amber-800">
                <p className="text-xs font-medium text-amber-800 dark:text-amber-200 mb-2 flex items-center gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  No numbers here — try nearby:
                </p>
                <div className="flex flex-wrap gap-2">
                  {result.nearbyResults.slice(0, 3).map((nearby: any, i: number) => (
                    <Badge
                      key={i}
                      variant="secondary"
                      className="cursor-pointer hover:bg-blue-100 transition-colors"
                      onClick={() => {
                        setZipCode(nearby.zipCode);
                        checkMutation.mutate({ zipCode: nearby.zipCode, sourceType: "manual_entry" });
                      }}
                    >
                      <MapPin className="h-3 w-3 mr-1" />
                      {nearby.zipCode} ({nearby.availableNumbers})
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function WNOCSummarySection() {
  const [expanded, setExpanded] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const { data: apiHealth24hr, isLoading: isLoadingHealth } = useQuery({
    queryKey: ['/api/wnoc/api-health', 24],
  });

  const { data: networkTypeInsightsData, isLoading: isLoadingNetwork } = useQuery({
    queryKey: ['/api/wnoc/network-type-insights', 24],
    queryFn: async () => {
      const res = await fetch('/api/wnoc/network-type-insights?hours=24', { credentials: 'include' });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const { data: orgStats, isLoading: isLoadingOrgs } = useQuery({
    queryKey: ['/api/wnoc/organization-stats'],
  });

  const { data: meteredUsage, isLoading: isLoadingUsage } = useQuery({
    queryKey: ['/api/wnoc/metered-usage'],
  });

  const { data: ticketStats, isLoading: isLoadingTickets } = useQuery<{
    total: number;
    open: number;
    resolved: number;
    slaBreached: number;
  }>({
    queryKey: ["/api/crm/tickets/stats"],
  });

  const { data: connectionTypeInsights, isLoading: isLoadingConnType } = useQuery({
    queryKey: ['/api/wnoc/connection-type-insights', 24],
    queryFn: async () => {
      const res = await fetch('/api/wnoc/connection-type-insights?hours=24', { credentials: 'include' });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const currentMetrics = apiHealth24hr as any;
  const successRate = currentMetrics?.totalCalls
    ? ((currentMetrics.successCalls / currentMetrics.totalCalls) * 100).toFixed(1)
    : '0.0';

  const networkTypeData = networkTypeInsightsData && Array.isArray(networkTypeInsightsData) ? networkTypeInsightsData : [];
  const stats4G = networkTypeData.find((s: any) => s.networkType === '4G') || {};
  const stats5G = networkTypeData.find((s: any) => s.networkType === '5G') || {};
  const latestOrgStats = orgStats && Array.isArray(orgStats) && orgStats.length > 0 ? orgStats[0] : null;

  const scrollLeft = useCallback(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollBy({ left: -280, behavior: 'smooth' });
    }
  }, []);

  const scrollRight = useCallback(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollBy({ left: 280, behavior: 'smooth' });
    }
  }, []);

  const isLoading = isLoadingHealth || isLoadingNetwork || isLoadingOrgs || isLoadingUsage || isLoadingTickets || isLoadingConnType;

  const cards = [
    {
      title: "API Health",
      icon: <Activity className="h-5 w-5 text-green-500" />,
      gradient: "from-green-50 to-emerald-50 border-green-200",
      value: `${successRate}%`,
      label: "Success Rate (24h)",
      sub: `${currentMetrics?.totalCalls || 0} total calls`,
      extra: `${currentMetrics?.errorCalls || 0} errors`,
    },
    {
      title: "Network Sessions",
      icon: <Wifi className="h-5 w-5 text-blue-500" />,
      gradient: "from-blue-50 to-indigo-50 border-blue-200",
      value: `${(stats4G as any)?.totalSessions || 0}`,
      label: "4G Sessions",
      sub: `${(stats5G as any)?.totalSessions || 0} 5G sessions`,
      extra: networkTypeData.length > 0 ? `${networkTypeData.length} network types detected` : 'No network data',
    },
    {
      title: "Organizations",
      icon: <Users className="h-5 w-5 text-purple-500" />,
      gradient: "from-purple-50 to-fuchsia-50 border-purple-200",
      value: `${(latestOrgStats as any)?.activeOrgs || 0}`,
      label: "Active Organizations",
      sub: `${(latestOrgStats as any)?.totalSubscribers || 0} subscribers`,
      extra: `${(latestOrgStats as any)?.totalBrands || 0} brands`,
    },
    {
      title: "Metered Usage",
      icon: <Signal className="h-5 w-5 text-cyan-500" />,
      gradient: "from-cyan-50 to-sky-50 border-cyan-200",
      value: `${(meteredUsage as any)?.last24h?.totalCalls || 0}`,
      label: "API Calls (24h)",
      sub: `${(meteredUsage as any)?.last30d?.totalCalls || 0} calls (30d)`,
      extra: `${(meteredUsage as any)?.last1h?.totalCalls || 0} calls (1h)`,
    },
    {
      title: "Support Status",
      icon: <HelpCircle className="h-5 w-5 text-orange-500" />,
      gradient: "from-orange-50 to-amber-50 border-orange-200",
      value: `${ticketStats?.open || 0}`,
      label: "Open Tickets",
      sub: `${ticketStats?.resolved || 0} resolved`,
      extra: `${ticketStats?.slaBreached || 0} SLA breached`,
    },
    {
      title: "Connection Types",
      icon: <Globe className="h-5 w-5 text-teal-500" />,
      gradient: "from-teal-50 to-emerald-50 border-teal-200",
      value: connectionTypeInsights && Array.isArray(connectionTypeInsights) && connectionTypeInsights.length > 0
        ? `${connectionTypeInsights[0]?.connectionType || 'N/A'}`
        : 'N/A',
      label: "Top Connection Type",
      sub: connectionTypeInsights && Array.isArray(connectionTypeInsights) && connectionTypeInsights.length > 0
        ? `${connectionTypeInsights[0]?.totalSessions || 0} sessions`
        : 'No data',
      extra: connectionTypeInsights && Array.isArray(connectionTypeInsights) && connectionTypeInsights.length > 1
        ? `${connectionTypeInsights[1]?.connectionType}: ${connectionTypeInsights[1]?.totalSessions}`
        : '',
    },
    {
      title: "Satellite (D2C)",
      icon: <Satellite className="h-5 w-5 text-indigo-500" />,
      gradient: SATELLITE_THEME.gradient,
      value: `${SATELLITE_USAGE_MOCK.totalSessions.toLocaleString()}`,
      label: "SAT Sessions (mock)",
      sub: `${SATELLITE_USAGE_MOCK.overallTimeSharePct}% of time · ${SATELLITE_USAGE_MOCK.overallDataSharePct}% of data`,
      extra: `Mock data — pending reporting API`,
    },
  ];

  return (
    <Card className="mb-8" id="wnoc-summary">
      <CardHeader className="pb-3">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-gradient-to-br from-teal-500 to-cyan-600 rounded-lg">
              <Radio className="h-5 w-5 text-white" />
            </div>
            <div>
              <CardTitle className="text-lg">Network Operations Center</CardTitle>
              <CardDescription>Live WNOC metrics and network health overview</CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setExpanded(!expanded)}
              className="flex-1 sm:flex-none"
            >
              {expanded ? (
                <>
                  <ChevronUp className="h-4 w-4 mr-1" />
                  <span className="text-sm">Collapse</span>
                </>
              ) : (
                <>
                  <ChevronDown className="h-4 w-4 mr-1" />
                  <span className="text-sm">Expand</span>
                </>
              )}
            </Button>
            <Link href="/wnoc" className="flex-1 sm:flex-none">
              <Button size="sm" className="w-full bg-gradient-to-r from-teal-600 to-cyan-600 hover:from-teal-700 hover:to-cyan-700">
                <Radio className="h-4 w-4 mr-1" />
                <span className="text-sm">Open WNOC</span>
              </Button>
            </Link>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <>
            <div className="relative">
              <Button
                variant="ghost"
                size="icon"
                className="absolute left-0 top-1/2 -translate-y-1/2 z-10 bg-background/80 dark:bg-muted/80 shadow-md rounded-full h-8 w-8 hidden sm:flex"
                onClick={scrollLeft}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <div
                ref={scrollContainerRef}
                className="flex gap-4 overflow-x-auto pb-3 px-1 snap-x snap-mandatory"
                style={{ scrollbarWidth: 'none', msOverflowStyle: 'none', WebkitOverflowScrolling: 'touch' }}
              >
                {cards.map((card, index) => (
                  <div
                    key={index}
                    className={`flex-shrink-0 w-[240px] sm:w-[260px] snap-start rounded-xl border p-4 bg-gradient-to-br ${card.gradient} transition-all hover:shadow-md`}
                  >
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-sm font-semibold text-foreground">{card.title}</span>
                      {card.icon}
                    </div>
                    <div className="text-2xl font-bold text-foreground mb-1">{card.value}</div>
                    <div className="text-xs font-medium text-muted-foreground mb-2">{card.label}</div>
                    <div className="space-y-0.5">
                      <div className="text-[11px] text-muted-foreground">{card.sub}</div>
                      {card.extra && <div className="text-[11px] text-muted-foreground">{card.extra}</div>}
                    </div>
                  </div>
                ))}
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="absolute right-0 top-1/2 -translate-y-1/2 z-10 bg-background/80 dark:bg-muted/80 shadow-md rounded-full h-8 w-8 hidden sm:flex"
                onClick={scrollRight}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>

            {expanded && (
              <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 animate-in slide-in-from-top-2 duration-300">
                <div className="rounded-lg border p-4 bg-background dark:bg-muted">
                  <h4 className="text-sm font-semibold mb-3 flex items-center gap-2">
                    <Activity className="h-4 w-4 text-green-500" />
                    API Performance
                  </h4>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Total Calls</span>
                      <span className="font-medium">{currentMetrics?.totalCalls || 0}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Success</span>
                      <span className="font-medium text-green-600">{currentMetrics?.successCalls || 0}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Errors</span>
                      <span className="font-medium text-red-600">{currentMetrics?.errorCalls || 0}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Avg Response</span>
                      <span className="font-medium">{currentMetrics?.avgDuration ? Math.round(Number(currentMetrics.avgDuration)) : 0}ms</span>
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border p-4 bg-background dark:bg-muted">
                  <h4 className="text-sm font-semibold mb-3 flex items-center gap-2">
                    <Wifi className="h-4 w-4 text-blue-500" />
                    Network Breakdown
                  </h4>
                  <div className="space-y-2 text-sm">
                    {networkTypeData.length > 0 ? networkTypeData.slice(0, 5).map((item: any, i: number) => (
                      <div key={i} className="flex justify-between">
                        <span className="text-muted-foreground">{item.networkType || 'Unknown'}</span>
                        <span className="font-medium">{item.totalSessions || 0} sessions</span>
                      </div>
                    )) : (
                      <>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">4G Sessions</span>
                          <span className="font-medium">{(stats4G as any)?.totalSessions || 0}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-muted-foreground">5G Sessions</span>
                          <span className="font-medium">{(stats5G as any)?.totalSessions || 0}</span>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between pt-2 mt-1 border-t">
                      <span className="text-muted-foreground flex items-center gap-1.5">
                        <Satellite className="h-3.5 w-3.5 text-indigo-500" />
                        SAT (D2C)
                      </span>
                      <span className="font-medium text-indigo-600">{SATELLITE_USAGE_MOCK.totalSessions.toLocaleString()} sessions</span>
                    </div>
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>% of time</span>
                      <span>{SATELLITE_USAGE_MOCK.overallTimeSharePct}%</span>
                    </div>
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>% of data usage</span>
                      <span>{SATELLITE_USAGE_MOCK.overallDataSharePct}%</span>
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border p-4 bg-background dark:bg-muted">
                  <h4 className="text-sm font-semibold mb-1 flex items-center gap-2">
                    <Satellite className="h-4 w-4 text-indigo-500" />
                    Top Satellites
                  </h4>
                  <p className="text-[11px] text-amber-600 mb-3">Mock data — pending reporting API</p>
                  <div className="space-y-2 text-sm">
                    {SATELLITE_USAGE_MOCK.topSatellites.slice(0, 3).map((s) => (
                      <div key={s.id} className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium flex items-center gap-1.5">
                            <Satellite className="h-3 w-3 text-indigo-500 shrink-0" />
                            {s.id}
                          </div>
                          <div className="text-[11px] text-muted-foreground truncate">{s.position}</div>
                        </div>
                        <span className="font-medium text-indigo-600 shrink-0">{s.dataSharePct}%</span>
                      </div>
                    ))}
                  </div>
                  <Link href="/wnoc">
                    <Button variant="ghost" size="sm" className="mt-2 h-7 text-xs text-indigo-600 px-0 hover:bg-transparent">
                      View all satellites
                      <ChevronRight className="h-3 w-3 ml-1" />
                    </Button>
                  </Link>
                </div>

                <div className="rounded-lg border p-4 bg-background dark:bg-muted">
                  <h4 className="text-sm font-semibold mb-3 flex items-center gap-2">
                    <HelpCircle className="h-4 w-4 text-orange-500" />
                    Support Summary
                  </h4>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Total Tickets</span>
                      <span className="font-medium">{ticketStats?.total || 0}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Open</span>
                      <span className="font-medium text-yellow-600">{ticketStats?.open || 0}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Resolved</span>
                      <span className="font-medium text-green-600">{ticketStats?.resolved || 0}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">SLA Breached</span>
                      <span className={`font-medium ${(ticketStats?.slaBreached || 0) > 0 ? 'text-red-600' : 'text-green-600'}`}>{ticketStats?.slaBreached || 0}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function InvestigateTicketButton({ ticketId, ticketNumber, subject }: { ticketId: number; ticketNumber: string; subject: string }) {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const mutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/investigations", {
        title: `Ticket ${ticketNumber}: ${subject}`,
        severity: "medium",
        ticketId,
        summary: `Investigation opened from support ticket ${ticketNumber}.`,
        tags: ["from-ticket"],
      });
      return res.json();
    },
    onSuccess: (created: { id: string }) => {
      toast({ title: "Investigation opened" });
      navigate(`/admin/investigations/${created.id}`);
    },
    onError: (err: any) => toast({ title: "Failed to open investigation", description: err?.message, variant: "destructive" }),
  });
  return (
    <Button
      variant="outline"
      size="sm"
      className="h-7 px-2 gap-1"
      onClick={() => mutation.mutate()}
      disabled={mutation.isPending}
      data-testid={`button-investigate-ticket-${ticketId}`}
    >
      <Search className="h-3.5 w-3.5" />
      <span className="text-xs">{mutation.isPending ? "..." : "Investigate"}</span>
    </Button>
  );
}

function SupportTicketInsights() {
  const { data: stats, isLoading } = useQuery<{
    total: number;
    open: number;
    inProgress: number;
    waitingOnCustomer: number;
    resolved: number;
    closed: number;
    byPriority: { low: number; medium: number; high: number; urgent: number };
    byCategory: Record<string, number>;
    avgResolutionTimeHours: number;
    slaBreached: number;
    last7Days: number;
    last30Days: number;
    recentTickets: Array<{
      id: number;
      ticketNumber: string;
      subject: string;
      status: string;
      priority: string;
      category: string;
      createdAt: string;
    }>;
  }>({
    queryKey: ["/api/crm/tickets/stats"],
  });

  if (isLoading) {
    return (
      <Card className="mb-8" id="support-insights">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertTriangle className="h-5 w-5" />
            Support Ticket Insights
          </CardTitle>
        </CardHeader>
        <CardContent className="flex items-center justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  if (!stats) return null;

  const statusData = [
    { name: "Open", value: stats.open, color: "#eab308" },
    { name: "In Progress", value: stats.inProgress, color: "#3b82f6" },
    { name: "Waiting", value: stats.waitingOnCustomer, color: "#f97316" },
    { name: "Resolved", value: stats.resolved, color: "#22c55e" },
    { name: "Closed", value: stats.closed, color: "#6b7280" },
  ];

  const priorityData = [
    { name: "Low", value: stats.byPriority.low, color: "#6b7280" },
    { name: "Medium", value: stats.byPriority.medium, color: "#3b82f6" },
    { name: "High", value: stats.byPriority.high, color: "#f97316" },
    { name: "Urgent", value: stats.byPriority.urgent, color: "#ef4444" },
  ];

  const categoryData = Object.entries(stats.byCategory).map(([name, value]) => ({
    name: name.charAt(0).toUpperCase() + name.slice(1),
    value,
  }));

  const statusBadge = (status: string) => {
    const variants: Record<string, string> = {
      open: "bg-yellow-100 text-yellow-800",
      in_progress: "bg-blue-100 text-blue-800",
      waiting_on_customer: "bg-orange-100 text-orange-800",
      resolved: "bg-green-100 text-green-800",
      closed: "bg-muted text-foreground",
    };
    return <Badge className={variants[status] || ""}>{status.replace(/_/g, " ")}</Badge>;
  };

  const priorityBadge = (priority: string) => {
    const variants: Record<string, string> = {
      low: "bg-muted text-foreground",
      medium: "bg-blue-100 text-blue-800",
      high: "bg-orange-100 text-orange-800",
      urgent: "bg-red-100 text-red-800",
    };
    return <Badge className={variants[priority] || ""}>{priority}</Badge>;
  };

  return (
    <Card className="mb-8" id="support-insights">
      <CardHeader>
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" />
              Support Ticket Insights
            </CardTitle>
            <CardDescription>Overview of customer support activity and performance</CardDescription>
          </div>
          <Link href="/admin/users" className="w-full sm:w-auto">
            <Button variant="outline" size="sm" className="w-full sm:w-auto">
              <Users className="h-4 w-4 sm:mr-2" />
              <span className="hidden sm:inline">User Management</span>
              <span className="sm:hidden">Users</span>
            </Button>
          </Link>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border p-4">
            <div className="text-sm font-medium text-muted-foreground">Total Tickets</div>
            <div className="text-3xl font-bold">{stats.total}</div>
            <div className="text-xs text-muted-foreground mt-1">
              {stats.last7Days} last 7 days · {stats.last30Days} last 30 days
            </div>
          </div>
          <div className="rounded-lg border p-4">
            <div className="text-sm font-medium text-muted-foreground">Active Tickets</div>
            <div className="text-3xl font-bold text-yellow-600">{stats.open + stats.inProgress}</div>
            <div className="text-xs text-muted-foreground mt-1">
              {stats.open} open · {stats.inProgress} in progress
            </div>
          </div>
          <div className="rounded-lg border p-4">
            <div className="text-sm font-medium text-muted-foreground">Avg Resolution Time</div>
            <div className="text-3xl font-bold">{stats.avgResolutionTimeHours}h</div>
            <div className="text-xs text-muted-foreground mt-1">
              {stats.resolved + stats.closed} resolved/closed
            </div>
          </div>
          <div className="rounded-lg border p-4">
            <div className="text-sm font-medium text-muted-foreground">SLA Breached</div>
            <div className={`text-3xl font-bold ${stats.slaBreached > 0 ? "text-red-600" : "text-green-600"}`}>
              {stats.slaBreached}
            </div>
            <div className="text-xs text-muted-foreground mt-1">
              {stats.slaBreached === 0 ? "All within SLA" : "Needs attention"}
            </div>
          </div>
        </div>

        <div className="grid gap-6 md:grid-cols-2">
          <div>
            <h4 className="text-sm font-medium mb-3">By Status</h4>
            <div className="space-y-2">
              {statusData.map(item => (
                <div key={item.name} className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full" style={{ backgroundColor: item.color }} />
                    <span className="text-sm">{item.name}</span>
                  </div>
                  <span className="text-sm font-medium">{item.value}</span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <h4 className="text-sm font-medium mb-3">By Priority</h4>
            <div className="space-y-2">
              {priorityData.map(item => (
                <div key={item.name} className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-full" style={{ backgroundColor: item.color }} />
                    <span className="text-sm">{item.name}</span>
                  </div>
                  <span className="text-sm font-medium">{item.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {categoryData.length > 0 && (
          <div>
            <h4 className="text-sm font-medium mb-3">By Category</h4>
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={categoryData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="value" fill="#8b5cf6" radius={[4, 4, 0, 0]}>
                  {categoryData.map((_entry, index) => (
                    <Cell key={`cell-${index}`} fill={["#8b5cf6", "#3b82f6", "#22c55e", "#eab308", "#f97316", "#ef4444", "#6b7280"][index % 7]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}

        {stats.recentTickets.length > 0 && (
          <div>
            <h4 className="text-sm font-medium mb-3">Recent Tickets</h4>
            <div className="space-y-2">
              {stats.recentTickets.slice(0, 5).map(ticket => (
                <div key={ticket.id} className="flex items-center justify-between p-2 rounded-lg border">
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-mono text-muted-foreground">{ticket.ticketNumber}</span>
                    <span className="text-sm font-medium truncate max-w-[200px]">{ticket.subject}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {statusBadge(ticket.status)}
                    {priorityBadge(ticket.priority)}
                    <span className="text-xs text-muted-foreground">
                      {new Date(ticket.createdAt).toLocaleDateString()}
                    </span>
                    <InvestigateTicketButton ticketId={ticket.id} ticketNumber={ticket.ticketNumber} subject={ticket.subject} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
