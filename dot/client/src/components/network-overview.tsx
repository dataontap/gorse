import { useState } from "react";
import { Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricInfo } from "@/components/metric-info";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Activity, AlertCircle, Globe, TrendingUp, TrendingDown, Users, Wifi, Shield, MapPin, Signal, BarChart3, Search, Lock } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NetworkCoverageOverview } from "@/components/coverage/NetworkCoverageOverview";
import WnocSliceSlaCard from "@/components/wnoc-slice-sla-card";
import WnocCoreObservability from "@/components/wnoc-core-observability";
import SubscriberNetworkPanel from "@/components/subscriber-network-panel";
import { SatelliteKpiSections } from "@/components/satellite-kpi";
import { GrowthKpisSection, wnocRangeToPeriod } from "@/components/GrowthKpisSection";

interface SubscriberSearchResult {
  id: string;
  userId: string;
  subscriptionId: number | null;
  name: string;
  email?: string;
  phoneNumber?: string;
  status: string;
  lastSeenAt?: string;
  ipAddress?: string;
  deviceInfo?: string;
}

interface SubscriberNetworkProfile {
  id: string;
  name: string;
  email?: string;
  status: string;
  lastSeenAt?: string;
  currentLocation?: string;
  roaming: boolean;
  connectedNetwork?: string;
  networkType?: string;
  imei?: string;
  iccid?: string;
  imsi?: string;
  msisdn?: string;
  deviceMake?: string;
  deviceModel?: string;
  os?: string;
  ipAddress?: string;
}

type SubscriberIdentifierType = "userId" | "email" | "phoneNumber" | "imei" | "iccid" | "imsi" | "groupId" | "ipAddress";

const USER_IDENTIFIER_OPTIONS: { value: SubscriberIdentifierType; label: string }[] = [
  { value: "userId", label: "UserID" },
  { value: "email", label: "Email" },
  { value: "phoneNumber", label: "MSISDN" },
  { value: "imei", label: "IMEI" },
  { value: "iccid", label: "ICCID" },
  { value: "imsi", label: "IMSI" },
  { value: "groupId", label: "GroupID" },
  { value: "ipAddress", label: "IP Address" },
];

function detectUserIdentifierType(value: string): SubscriberIdentifierType | null {
  const normalized = value.trim();
  if (!normalized) return null;
  if (/^\d{15}$/.test(normalized)) return "imei";
  if (/^\d{15,17}$/.test(normalized)) return "imsi";
  if (/^\+?\d{8,15}$/.test(normalized)) return "phoneNumber";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(normalized)) return "ipAddress";
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return "email";
  return null;
}

interface NetworkOverviewProps {
  timeRange: string;
  isLive?: boolean;
}

// Subtle marker shown on cards whose data is deterministic demo/placeholder
// content. It disappears automatically the moment a real feed is connected.
function DemoBadge({ show }: { show?: boolean }) {
  if (!show) return null;
  return (
    <Badge
      variant="outline"
      className="text-[10px] font-normal text-muted-foreground border-dashed"
      title="Sample data shown until live feeds are connected"
    >
      Demo data
    </Badge>
  );
}

export default function NetworkOverview({ timeRange, isLive = false }: NetworkOverviewProps) {
  const [incidentFilter, setIncidentFilter] = useState<"all" | "active" | "investigating" | "resolved">("all");
  const [subscriberQuery, setSubscriberQuery] = useState("");
  const [selectedUser, setSelectedUser] = useState<SubscriberSearchResult | null>(null);
  const [cpniConfirmed, setCpniConfirmed] = useState(false);
  const [showCpniDialog, setShowCpniDialog] = useState(false);
  const { toast } = useToast();
  const detectedSubscriberType = detectUserIdentifierType(subscriberQuery);
  const detectedSubscriberLabel = detectedSubscriberType
    ? USER_IDENTIFIER_OPTIONS.find((option) => option.value === detectedSubscriberType)?.label
    : null;

  const { data: networkQuality } = useQuery<{
    avgLatency: number;
    avgPacketLoss: number;
    avgUptime: number;
    avgSignalStrength: number;
    successRate: number;
    totalCalls: number;
    timeRange: string;
  } | null>({
    queryKey: ["/api/wnoc/network-quality-status", timeRange],
    queryFn: async () => {
      const rangeMap: Record<string, string> = { "1": "1h", "6": "6h", "12": "12h", "24": "24h", "48": "48h", "168": "7d", "720": "30d" };
      const range = rangeMap[timeRange] || "24h";
      const res = await fetch(`/api/wnoc/network-quality-status?range=${range}`, { credentials: "include" });
      if (!res.ok) return null;
      return res.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });

  const { data: activeUsersData } = useQuery<{
    demo?: boolean;
    totalActive: number;
    byRegion: { region: string; count: number; lat: number; lng: number }[];
    byDevice: { device: string; count: number }[];
    byOS: { os: string; count: number }[];
    byConnectionType: { type: string; count: number }[];
    trend: { time: string; count: number }[];
  } | null>({
    queryKey: ["/api/wnoc/active-users", timeRange],
    queryFn: async () => {
      try {
        const res = await fetch(`/api/wnoc/active-users?range=${timeRange}`, { credentials: "include" });
        if (!res.ok) return null;
        return res.json();
      } catch {
        return null;
      }
    },
    refetchInterval: isLive ? 30000 : false,
  });

  interface IncidentRow {
    id: string;
    title: string;
    region: string;
    severity: "critical" | "high" | "medium" | "low";
    status: "active" | "investigating" | "resolved";
    affectedUsers: number;
    reportedAt: string;
    resolvedAt?: string;
    carrier: string;
    type: string;
    description: string;
  }

  const { data: incidentsData } = useQuery<{ demo?: boolean; incidents: IncidentRow[] }>({
    queryKey: ["/api/wnoc/network-incidents", timeRange],
    queryFn: async () => {
      try {
        const res = await fetch(`/api/wnoc/network-incidents?range=${timeRange}`, { credentials: "include" });
        if (!res.ok) return { incidents: [] };
        return res.json();
      } catch {
        return { incidents: [] };
      }
    },
    refetchInterval: isLive ? 30000 : false,
  });

  const incidents = incidentsData?.incidents ?? [];
  const incidentsDemo = incidentsData?.demo ?? false;

  interface RegionPerfRow {
    region: string;
    latency: number;
    packetLoss: number;
    uptime: number;
    signalStrength: number;
    trend: string;
  }

  const { data: regionPerfRaw } = useQuery<any>({
    queryKey: ["/api/wnoc/location-insights", timeRange],
    queryFn: async () => {
      try {
        const res = await fetch(`/api/wnoc/location-insights?hours=${timeRange}`, { credentials: "include" });
        if (!res.ok) return null;
        return res.json();
      } catch {
        return null;
      }
    },
    refetchInterval: isLive ? 30000 : false,
  });

  const regionPerfDemo = !Array.isArray(regionPerfRaw) && !!regionPerfRaw?.demo;
  const regionPerf: RegionPerfRow[] = Array.isArray(regionPerfRaw)
    ? regionPerfRaw.map((r: any) => ({
        region: r.location,
        latency: Math.round(Number(r.avgLatency) || 0),
        packetLoss: Math.round((Number(r.avgPacketLoss) || 0) * 100) / 100,
        uptime: Math.round((Number(r.uptime) || 0) * 100) / 100,
        signalStrength: Math.round(Number(r.avgSignalStrength) || 0),
        trend: "stable",
      }))
    : (regionPerfRaw?.regions ?? []);

  const filteredIncidents = incidents.filter(i => incidentFilter === "all" || i.status === incidentFilter);

  const getSeverityBadge = (severity: string) => {
    const colors: Record<string, string> = {
      critical: "bg-red-100 text-red-800 border-red-300",
      high: "bg-orange-100 text-orange-800 border-orange-300",
      medium: "bg-yellow-100 text-yellow-800 border-yellow-300",
      low: "bg-blue-100 text-blue-800 border-blue-300",
    };
    return <Badge className={`${colors[severity] || ""} text-xs`}>{severity}</Badge>;
  };

  const getStatusBadge = (status: string) => {
    const colors: Record<string, string> = {
      active: "bg-red-500",
      investigating: "bg-yellow-500",
      resolved: "bg-green-500",
    };
    return (
      <div className="flex items-center gap-1.5">
        <div className={`w-2 h-2 rounded-full ${colors[status] || "bg-gray-400"} ${status !== "resolved" ? "animate-pulse" : ""}`} />
        <span className="text-xs capitalize">{status}</span>
      </div>
    );
  };

  const timeAgo = (dateStr: string) => {
    const diff = Date.now() - new Date(dateStr).getTime();
    const hours = Math.floor(diff / 3600000);
    const minutes = Math.floor(diff / 60000);
    if (minutes < 60) return `${minutes}m ago`;
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  };

  const activeCount = incidents.filter(i => i.status === "active").length;
  const investigatingCount = incidents.filter(i => i.status === "investigating").length;
  const resolvedCount = incidents.filter(i => i.status === "resolved").length;
  const totalAffected = incidents.filter(i => i.status !== "resolved").reduce((sum, i) => sum + i.affectedUsers, 0);
  const maxBarValue = activeUsersData ? Math.max(...activeUsersData.byRegion.map(r => r.count)) : 1;

  const { data: subscriberResults = [], isFetching: isSearchingSubscribers } = useQuery<SubscriberSearchResult[]>({
    queryKey: ["/api/wnoc/subscriber-search", detectedSubscriberType || "manual", subscriberQuery],
    enabled: subscriberQuery.trim().length > 1,
    queryFn: async () => {
      const query = subscriberQuery.trim();
      if (!query) return [];
      const response = await fetch(`/api/wnoc/subscriber-search?q=${encodeURIComponent(query)}`, { credentials: "include" });
      if (!response.ok) return [];
      const results = await response.json();
      return (Array.isArray(results) ? results : []).map((result: any) => ({
        ...result,
        name: result.name || result.userName || "Subscriber",
        phoneNumber: result.phoneNumber || result.msisdn || result.identifier || "",
      }));
    },
  });

  const { data: subscriberProfile } = useQuery<SubscriberNetworkProfile>({
    queryKey: ["/api/wnoc/subscriber", selectedUser?.id, "network-profile"],
    enabled: !!selectedUser && cpniConfirmed,
  });

  const cpniAckMutation = useMutation({
    mutationFn: async (subscriberId: string) => {
      const res = await apiRequest("POST", `/api/wnoc/subscriber/${subscriberId}/cpni-ack`);
      return res.json();
    },
    onSuccess: () => {
      setCpniConfirmed(true);
      setShowCpniDialog(false);
    },
    onError: (error: Error) => {
      setShowCpniDialog(false);
      toast({
        title: "Unable to reveal details",
        description: error.message || "You may not have access to this subscriber.",
        variant: "destructive",
      });
    },
  });

  const clearSubscriber = () => {
    setSelectedUser(null);
    setCpniConfirmed(false);
    setShowCpniDialog(false);
  };

  return (
    <div className="space-y-6">
      <WnocCoreObservability timeRange={timeRange} isLive={isLive} />
      <WnocSliceSlaCard />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2">
            <Search className="h-5 w-5 text-primary" />
            Search for anything...
          </CardTitle>
          <CardDescription>Start here if you want to look for anything on this platform.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!selectedUser ? (
            <>
              {detectedSubscriberLabel && (
                <div className="text-xs font-medium text-muted-foreground">
                  Detected: {detectedSubscriberLabel}
                </div>
              )}
              <div className="flex gap-3">
                <Input value={subscriberQuery} onChange={(e) => setSubscriberQuery(e.target.value)} placeholder="Enter MSISDN, IMEI, IMSI, IP address, email, or identifier" />
                <Button variant="outline" onClick={() => setSubscriberQuery(subscriberQuery.trim())}>
                  <Search className="h-4 w-4 mr-2" />
                  Search
                </Button>
              </div>
              {isSearchingSubscribers ? (
                <div className="space-y-2">
                  {[1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
                </div>
              ) : subscriberResults.length > 0 ? (
                <div className="space-y-2">
                  {subscriberResults.map((subscriber) => (
                    <button key={subscriber.id} onClick={() => setSelectedUser(subscriber)} className="w-full text-left border rounded-lg p-3 hover:bg-muted/50 transition-colors">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold">{subscriber.name}</div>
                          <div className="text-xs text-muted-foreground">{subscriber.phoneNumber || "MSISDN hidden"}</div>
                        </div>
                        <Badge variant="outline">{subscriber.status}</Badge>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted-foreground">
                        <span>Email hidden until CPNI</span>
                        <span>IP hidden until CPNI</span>
                        <span>{subscriber.lastSeenAt ? new Date(subscriber.lastSeenAt).toLocaleString() : "No last-seen"}</span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : subscriberQuery.trim().length > 1 ? (
                <div className="text-sm text-muted-foreground py-6 text-center">No users found.</div>
              ) : null}
            </>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold">{selectedUser.name}</div>
                  <div className="text-xs text-muted-foreground">Sensitive details remain hidden until CPNI is acknowledged</div>
                </div>
                <div className="flex gap-2">
                  {!cpniConfirmed && (
                    <Button onClick={() => setShowCpniDialog(true)}>
                      <Lock className="h-4 w-4 mr-2" />
                      CPNI
                    </Button>
                  )}
                  <Link to={`/staff/user360/${selectedUser.id}`}>
                    <Button variant="outline" data-testid="link-wnoc-user360">User 360</Button>
                  </Link>
                  <Button variant="outline" onClick={clearSubscriber}>Back</Button>
                </div>
              </div>
              <Card className="border-dashed">
                <CardContent className="p-4">
                  {cpniConfirmed ? (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-sm">
                      <div><span className="text-muted-foreground">Phone</span><div>{subscriberProfile?.msisdn || "—"}</div></div>
                      <div><span className="text-muted-foreground">Email</span><div>{subscriberProfile?.email || "—"}</div></div>
                      <div><span className="text-muted-foreground">IP Address</span><div>{subscriberProfile?.ipAddress || "—"}</div></div>
                      <div><span className="text-muted-foreground">Device</span><div>{subscriberProfile?.deviceMake || "—"} {subscriberProfile?.deviceModel || ""}</div></div>
                    </div>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-sm">
                      <div><span className="text-muted-foreground">Phone</span><div>Locked</div></div>
                      <div><span className="text-muted-foreground">Email</span><div>Locked</div></div>
                      <div><span className="text-muted-foreground">IP Address</span><div>Locked</div></div>
                      <div><span className="text-muted-foreground">Device</span><div>Locked</div></div>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={showCpniDialog} onOpenChange={setShowCpniDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Access private or sensitive information</DialogTitle>
            <DialogDescription>
              You are about to view private subscriber information. Confirm that you are authorized to access this CPNI section.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCpniDialog(false)} disabled={cpniAckMutation.isPending}>Cancel</Button>
            <Button
              onClick={() => { if (selectedUser) cpniAckMutation.mutate(selectedUser.id); }}
              disabled={!selectedUser || cpniAckMutation.isPending}
            >
              {cpniAckMutation.isPending ? "Confirming…" : "I acknowledge"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {selectedUser && cpniConfirmed && (
        <SubscriberNetworkPanel subscriberId={selectedUser.id} subscriberName={selectedUser.name} />
      )}

      <NetworkCoverageOverview />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="bg-gradient-to-br from-blue-50 to-cyan-50 dark:from-blue-950/30 dark:to-cyan-950/30 border-blue-200">
          <CardContent className="p-4">
            <div className="flex items-center justify-between mb-2">
              <Users className="h-5 w-5 text-blue-600" />
              <Badge variant="outline" className="text-[10px] bg-blue-50 text-blue-700 border-blue-200">Live</Badge>
            </div>
            <div className="text-2xl font-bold text-blue-700">{activeUsersData?.totalActive?.toLocaleString() || "—"}</div>
            <p className="text-xs text-blue-600 mt-1">Active Users Now</p>
          </CardContent>
        </Card>
        <Card className="bg-gradient-to-br from-red-50 to-orange-50 dark:from-red-950/30 dark:to-orange-950/30 border-red-200">
          <CardContent className="p-4">
            <div className="flex items-center justify-between mb-2">
              <AlertCircle className="h-5 w-5 text-red-600" />
              <span className="text-xs text-red-600 font-medium">{activeCount} active</span>
            </div>
            <div className="text-2xl font-bold text-red-700">{activeCount + investigatingCount}</div>
            <p className="text-xs text-red-600 mt-1">Open Incidents</p>
          </CardContent>
        </Card>
        <Card className="bg-gradient-to-br from-yellow-50 to-amber-50 dark:from-yellow-950/30 dark:to-amber-950/30 border-yellow-200">
          <CardContent className="p-4">
            <div className="flex items-center justify-between mb-2">
              <Users className="h-5 w-5 text-yellow-600" />
              <TrendingDown className="h-4 w-4 text-yellow-600" />
            </div>
            <div className="text-2xl font-bold text-yellow-700">{totalAffected.toLocaleString()}</div>
            <p className="text-xs text-yellow-600 mt-1">Affected Users</p>
          </CardContent>
        </Card>
        <Card className="bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-950/30 dark:to-emerald-950/30 border-green-200">
          <CardContent className="p-4">
            <div className="flex items-center justify-between mb-2">
              <Activity className="h-5 w-5 text-green-600" />
              <TrendingUp className="h-4 w-4 text-green-600" />
            </div>
            <div className="text-2xl font-bold text-green-700">{networkQuality?.avgUptime?.toFixed(2) || "—"}%</div>
            <p className="text-xs text-green-600 mt-1">Network Uptime</p>
          </CardContent>
        </Card>
      </div>

      <Card data-testid="card-wnoc-growth-kpis">
        <CardContent className="pt-6">
          <GrowthKpisSection period={wnocRangeToPeriod(timeRange)} isLive={isLive} />
        </CardContent>
      </Card>

      <SatelliteKpiSections />

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <AlertCircle className="h-5 w-5 text-red-500" />
                Incident Reports
                <DemoBadge show={incidentsDemo} />
                <MetricInfo metricId="network-incidents" isDemo={incidentsDemo} />
              </CardTitle>
              <CardDescription>Active and recent network incidents across all regions</CardDescription>
            </div>
            <div className="flex gap-1.5 flex-wrap">
              {(["all", "active", "investigating", "resolved"] as const).map((f) => (
                <Button
                  key={f}
                  variant={incidentFilter === f ? "default" : "outline"}
                  size="sm"
                  className="text-xs h-7"
                  onClick={() => setIncidentFilter(f)}
                >
                  {f === "all" ? `All (${incidents.length})` :
                   f === "active" ? `Active (${activeCount})` :
                   f === "investigating" ? `Investigating (${investigatingCount})` :
                   `Resolved (${resolvedCount})`}
                </Button>
              ))}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {filteredIncidents.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
              <AlertCircle className="h-8 w-8 text-muted-foreground/50" />
              <p className="text-sm">{incidents.length === 0 ? "No incident data available" : "No incidents match the selected filter"}</p>
              {incidents.length === 0 && <p className="text-xs">Incident reports will appear when network monitoring feeds are connected via MCP</p>}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredIncidents.map((incident) => (
                <div key={incident.id} className={`border rounded-lg p-4 ${incident.status === "active" ? "border-red-200 bg-red-50/30 dark:bg-red-950/10" : incident.status === "investigating" ? "border-yellow-200 bg-yellow-50/30 dark:bg-yellow-950/10" : "border-green-200 bg-green-50/30 dark:bg-green-950/10"}`}>
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-xs text-muted-foreground">{incident.id}</span>
                      <span className="font-semibold text-sm">{incident.title}</span>
                      {getSeverityBadge(incident.severity)}
                    </div>
                    <div className="flex items-center gap-3">
                      {getStatusBadge(incident.status)}
                      <span className="text-xs text-muted-foreground">{timeAgo(incident.reportedAt)}</span>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground mb-2">{incident.description}</p>
                  <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                    <div className="flex items-center gap-1">
                      <MapPin className="h-3 w-3" />
                      {incident.region}
                    </div>
                    <div className="flex items-center gap-1">
                      <Signal className="h-3 w-3" />
                      {incident.carrier}
                    </div>
                    <div className="flex items-center gap-1">
                      <Users className="h-3 w-3" />
                      {incident.affectedUsers.toLocaleString()} affected
                    </div>
                    <div className="flex items-center gap-1">
                      <Activity className="h-3 w-3" />
                      {incident.type}
                    </div>
                    {incident.resolvedAt && (
                      <div className="flex items-center gap-1 text-green-600">
                        <Shield className="h-3 w-3" />
                        Resolved {timeAgo(incident.resolvedAt)}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Users className="h-5 w-5 text-blue-500" />
              Active Users by Region
              <DemoBadge show={activeUsersData?.demo} />
              <MetricInfo metricId="network-users-by-region" isDemo={activeUsersData?.demo} />
            </CardTitle>
            <CardDescription>Geographic distribution of currently connected users</CardDescription>
          </CardHeader>
          <CardContent>
            {activeUsersData?.byRegion && activeUsersData.byRegion.length > 0 ? (
              <div className="space-y-2.5">
                {activeUsersData.byRegion.sort((a, b) => b.count - a.count).map((region) => (
                  <div key={region.region} className="space-y-1">
                    <div className="flex justify-between text-sm">
                      <span className="flex items-center gap-1.5">
                        <MapPin className="h-3 w-3 text-muted-foreground" />
                        {region.region}
                      </span>
                      <span className="font-medium tabular-nums">{region.count.toLocaleString()}</span>
                    </div>
                    <div className="h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-blue-500 to-cyan-500 rounded-full transition-all duration-500"
                        style={{ width: `${(region.count / maxBarValue) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 py-8 text-muted-foreground">
                <Users className="h-8 w-8 text-muted-foreground/50" />
                <p className="text-sm">No active user data available</p>
                <p className="text-xs">Connect user telemetry feeds via MCP to populate</p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Activity className="h-5 w-5 text-green-500" />
              Active Users Over Time
              <DemoBadge show={activeUsersData?.demo} />
              <MetricInfo metricId="network-users-over-time" isDemo={activeUsersData?.demo} />
            </CardTitle>
            <CardDescription>User activity trend for the selected time range</CardDescription>
          </CardHeader>
          <CardContent>
            {activeUsersData?.trend && activeUsersData.trend.length > 0 ? (
              <div className="space-y-3">
                <div className="flex items-end gap-[2px] h-[200px]">
                  {activeUsersData.trend.map((point, i) => {
                    const maxVal = Math.max(...activeUsersData.trend.map(p => p.count));
                    const height = (point.count / maxVal) * 100;
                    return (
                      <div
                        key={i}
                        className="flex-1 bg-gradient-to-t from-green-500 to-emerald-400 rounded-t hover:from-green-600 hover:to-emerald-500 transition-colors group relative"
                        style={{ height: `${height}%` }}
                        title={`${new Date(point.time).toLocaleTimeString()}: ${point.count.toLocaleString()} users`}
                      >
                        <div className="absolute bottom-full mb-1 left-1/2 -translate-x-1/2 background text-white text-[10px] px-2 py-1 rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap pointer-events-none z-10">
                          {point.count.toLocaleString()}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-between text-[10px] text-muted-foreground">
                  <span>{new Date(activeUsersData.trend[0]?.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                  <span>{new Date(activeUsersData.trend[Math.floor(activeUsersData.trend.length / 2)]?.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                  <span>{new Date(activeUsersData.trend[activeUsersData.trend.length - 1]?.time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 h-[200px] text-muted-foreground">
                <Activity className="h-8 w-8 text-muted-foreground/50" />
                <p className="text-sm">No activity trend data available</p>
                <p className="text-xs">Connect user telemetry feeds via MCP to populate</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Signal className="h-5 w-5 text-purple-500" />
              Connection Type
              <DemoBadge show={activeUsersData?.demo} />
              <MetricInfo metricId="network-connection-type" isDemo={activeUsersData?.demo} />
            </CardTitle>
          </CardHeader>
          <CardContent>
            {activeUsersData?.byConnectionType && activeUsersData.byConnectionType.length > 0 ? (
              <div className="space-y-3">
                {activeUsersData.byConnectionType.map((conn) => {
                  const total = activeUsersData.totalActive;
                  const pct = ((conn.count / total) * 100).toFixed(1);
                  const colors: Record<string, string> = {
                    "5G": "from-purple-500 to-violet-500",
                    "4G LTE": "from-blue-500 to-indigo-500",
                    "WiFi": "from-green-500 to-emerald-500",
                    "3G": "from-gray-400 to-gray-500",
                  };
                  return (
                    <div key={conn.type} className="space-y-1">
                      <div className="flex justify-between text-sm">
                        <span>{conn.type}</span>
                        <span className="font-medium">{pct}%</span>
                      </div>
                      <div className="h-2 bg-muted rounded-full overflow-hidden">
                        <div className={`h-full bg-gradient-to-r ${colors[conn.type] || "from-gray-400 to-gray-500"} rounded-full`}
                          style={{ width: `${pct}%` }} />
                      </div>
                      <div className="text-[10px] text-muted-foreground">{conn.count.toLocaleString()} users</div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 py-6 text-muted-foreground">
                <Signal className="h-6 w-6 text-muted-foreground/50" />
                <p className="text-xs">No connection data</p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Wifi className="h-5 w-5 text-indigo-500" />
              Device Breakdown
              <DemoBadge show={activeUsersData?.demo} />
              <MetricInfo metricId="network-device-breakdown" isDemo={activeUsersData?.demo} />
            </CardTitle>
          </CardHeader>
          <CardContent>
            {activeUsersData?.byDevice && activeUsersData.byDevice.length > 0 ? (
              <div className="space-y-2">
                {activeUsersData.byDevice.map((device) => {
                  const pct = ((device.count / activeUsersData.totalActive) * 100).toFixed(1);
                  return (
                    <div key={device.device} className="flex items-center justify-between py-1.5 border-b last:border-0">
                      <span className="text-sm">{device.device}</span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground">{device.count.toLocaleString()}</span>
                        <Badge variant="secondary" className="text-[10px] min-w-[40px] justify-center">{pct}%</Badge>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 py-6 text-muted-foreground">
                <Wifi className="h-6 w-6 text-muted-foreground/50" />
                <p className="text-xs">No device data</p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Globe className="h-5 w-5 text-teal-500" />
              OS Distribution
              <DemoBadge show={activeUsersData?.demo} />
              <MetricInfo metricId="network-os-distribution" isDemo={activeUsersData?.demo} />
            </CardTitle>
          </CardHeader>
          <CardContent>
            {activeUsersData?.byOS && activeUsersData.byOS.length > 0 ? (
              <div className="space-y-2">
                {activeUsersData.byOS.map((os) => {
                  const pct = ((os.count / activeUsersData.totalActive) * 100).toFixed(1);
                  const isIOS = os.os.toLowerCase().startsWith("ios");
                  return (
                    <div key={os.os} className="flex items-center justify-between py-1.5 border-b last:border-0">
                      <span className="text-sm flex items-center gap-1.5">
                        <div className={`w-2 h-2 rounded-full ${isIOS ? "muted" : "bg-green-600"}`} />
                        {os.os}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground">{os.count.toLocaleString()}</span>
                        <Badge variant="secondary" className="text-[10px] min-w-[40px] justify-center">{pct}%</Badge>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 py-6 text-muted-foreground">
                <Globe className="h-6 w-6 text-muted-foreground/50" />
                <p className="text-xs">No OS data</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <BarChart3 className="h-5 w-5 text-orange-500" />
            Network Performance by Region
            <DemoBadge show={regionPerfDemo} />
            <MetricInfo metricId="network-region-performance" isDemo={regionPerfDemo} />
          </CardTitle>
          <CardDescription>Latency, packet loss, uptime, and signal quality across North America</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Region</TableHead>
                  <TableHead className="text-right">Latency</TableHead>
                  <TableHead className="text-right">Packet Loss</TableHead>
                  <TableHead className="text-right">Uptime</TableHead>
                  <TableHead className="text-right">Signal</TableHead>
                  <TableHead className="text-center">Trend</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {regionPerf.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="text-center py-8 text-muted-foreground">
                      <div className="flex flex-col items-center gap-2">
                        <BarChart3 className="h-8 w-8 text-muted-foreground/50" />
                        <p className="text-sm">No regional performance data available</p>
                        <p className="text-xs">Data will populate when network monitoring feeds are connected via MCP</p>
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  regionPerf.map((r) => (
                    <TableRow key={r.region}>
                      <TableCell className="font-medium">{r.region}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.latency} ms</TableCell>
                      <TableCell className="text-right tabular-nums">{r.packetLoss.toFixed(2)}%</TableCell>
                      <TableCell className="text-right tabular-nums">{r.uptime.toFixed(2)}%</TableCell>
                      <TableCell className="text-right tabular-nums">{r.signalStrength} dBm</TableCell>
                      <TableCell className="text-center">
                        {r.trend === "improving" ? (
                          <TrendingUp className="h-4 w-4 text-green-600 inline" />
                        ) : r.trend === "degrading" ? (
                          <TrendingDown className="h-4 w-4 text-red-600 inline" />
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
