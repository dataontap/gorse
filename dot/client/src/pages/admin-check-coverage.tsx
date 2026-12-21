import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Link } from "wouter";
import {
  MapPin, Navigation, Search, Phone, Signal, Wifi, Monitor, Smartphone,
  Tablet, ChevronLeft, Loader2, CheckCircle2, AlertTriangle, XCircle,
  BarChart3, Globe, ArrowRight, History, Shield, Eye, HelpCircle
} from "lucide-react";
import { useState } from "react";

interface CoverageResult {
  coverageStatus: string;
  coverageScore: number;
  availableNumbers: number;
  numbers: string[];
  nearbyResults: Array<{ zipCode: string; city: string; availableNumbers: number; distance: number }>;
  city: string;
  state: string;
  zipCode: string;
  deviceInfo: { deviceType: string; os: string; browser: string; connectionType: string; isp: string };
  sourceType: string;
}

interface CoverageCheck {
  id: number;
  zipCode: string;
  city: string;
  state: string;
  coverageStatus: string;
  coverageScore: number;
  availableNumbers: number;
  nearbyResults: Array<{ zipCode: string; city: string; availableNumbers: number; distance: number }>;
  sourceType: string;
  deviceType: string;
  os: string;
  browser: string;
  connectionType: string;
  isp: string;
  timestamp: string;
}

interface Analytics {
  totalChecks: number;
  bySourceType: Record<string, number>;
  byDeviceType: Record<string, number>;
  byOs: Record<string, number>;
  byConnectionType: Record<string, number>;
  byIsp: Record<string, number>;
  coverageQualityDistribution: Record<string, number>;
  averageCoverageScore: number;
  topSearchedZipCodes: Array<{ zipCode: string; city: string; state: string; count: number }>;
}

function getCoverageColor(status: string) {
  switch (status) {
    case "excellent": return "text-green-600 bg-green-50 border-green-200";
    case "good": return "text-blue-600 bg-blue-50 border-blue-200";
    case "fair": return "text-yellow-600 bg-yellow-50 border-yellow-200";
    case "limited": return "text-orange-600 bg-orange-50 border-orange-200";
    case "no_coverage": return "text-red-600 bg-red-50 border-red-200";
    default: return "text-muted-foreground bg-muted border-border";
  }
}

function getCoverageBadge(status: string) {
  const configs: Record<string, { className: string; label: string }> = {
    excellent: { className: "bg-green-100 text-green-800", label: "Excellent" },
    good: { className: "bg-blue-100 text-blue-800", label: "Good" },
    fair: { className: "bg-yellow-100 text-yellow-800", label: "Fair" },
    limited: { className: "bg-orange-100 text-orange-800", label: "Limited" },
    no_coverage: { className: "bg-red-100 text-red-800", label: "No Coverage" },
  };
  const config = configs[status] || { className: "bg-muted text-foreground", label: status };
  return <Badge className={config.className}>{config.label}</Badge>;
}

function getDeviceIcon(deviceType: string) {
  switch (deviceType) {
    case "Mobile": return <Smartphone className="h-4 w-4" />;
    case "Tablet": return <Tablet className="h-4 w-4" />;
    default: return <Monitor className="h-4 w-4" />;
  }
}

function CoverageChecker() {
  const { toast } = useToast();
  const [zipCode, setZipCode] = useState("");
  const [result, setResult] = useState<CoverageResult | null>(null);
  const [isLocating, setIsLocating] = useState(false);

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
    onSuccess: (data) => {
      setResult(data);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/coverage-checks"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/coverage-checks/analytics"] });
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
            toast({ title: "Location Error", description: "Could not determine zip code from your location. Please enter it manually.", variant: "destructive" });
          }
        } catch {
          toast({ title: "Location Error", description: "Failed to resolve your location to a zip code", variant: "destructive" });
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

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Search className="h-5 w-5 text-blue-600" />
            Check Coverage & Number Availability
          </CardTitle>
          <CardDescription>
            Enter a zip code or share your device location to check network coverage and available phone numbers
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="flex-1">
              <div className="flex items-center gap-2 mb-1.5">
                <Label htmlFor="zipCode" className="text-sm font-medium">Zip Code</Label>
                <HelpCircle 
                  className="h-3.5 w-3.5 text-blue-500 cursor-pointer hover:text-blue-700 transition-colors" 
                  onClick={() => {
                    const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                    if (pill) pill.click();
                    setTimeout(() => {
                      const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                      if (textarea) {
                        textarea.value = "What is a Zip Code in the context of network coverage?";
                        const event = new Event('input', { bubbles: true });
                        textarea.dispatchEvent(event);
                      }
                    }, 500);
                  }}
                />
              </div>
              <div className="flex gap-2">
                <Input
                  id="zipCode"
                  placeholder="Enter 5-digit zip code (e.g. 10001)"
                  value={zipCode}
                  onChange={(e) => setZipCode(e.target.value.replace(/\D/g, "").slice(0, 5))}
                  onKeyDown={(e) => e.key === "Enter" && handleManualCheck()}
                  maxLength={5}
                  className="font-mono"
                />
                <Button onClick={handleManualCheck} disabled={checkMutation.isPending}>
                  {checkMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                  <span className="hidden sm:inline ml-2">Check</span>
                </Button>
              </div>
            </div>
            <div className="flex items-end">
              <Button
                variant="outline"
                onClick={handleShareLocation}
                disabled={isLocating || checkMutation.isPending}
                className="w-full sm:w-auto"
              >
                {isLocating ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Navigation className="h-4 w-4 mr-2" />}
                Share Location
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-2 flex items-center gap-1">
            <Shield className="h-3 w-3" />
            Privacy: Only zip code is stored. Exact location and IP address are never retained.
          </p>
        </CardContent>
      </Card>

      {result && (
        <div className="space-y-4">
          <Card className={`border-2 ${getCoverageColor(result.coverageStatus)}`}>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-lg">
                    {result.city}, {result.state} - {result.zipCode}
                  </CardTitle>
                  <CardDescription>
                    Checked via {result.sourceType === "device_shared" ? "device location sharing" : "manual entry"}
                  </CardDescription>
                </div>
                {getCoverageBadge(result.coverageStatus)}
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Signal className="h-4 w-4" />
                    Coverage Score
                    <HelpCircle 
                      className="h-3.5 w-3.5 text-blue-400 cursor-pointer hover:text-blue-600 transition-colors" 
                      onClick={() => {
                        const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                        if (pill) pill.click();
                        setTimeout(() => {
                          const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                          if (textarea) {
                            textarea.value = "How is the network coverage score calculated?";
                            const event = new Event('input', { bubbles: true });
                            textarea.dispatchEvent(event);
                          }
                        }, 500);
                      }}
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <Progress value={result.coverageScore} className="flex-1" />
                    <span className="font-bold text-lg">{result.coverageScore}%</span>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <Phone className="h-4 w-4" />
                    Available Numbers
                  </div>
                  <p className="text-2xl font-bold">
                    {result.availableNumbers}
                    <span className="text-sm font-normal text-muted-foreground ml-1">in this zip code</span>
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    {getDeviceIcon(result.deviceInfo.deviceType)}
                    Device Info
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {result.deviceInfo.deviceType} / {result.deviceInfo.os} / {result.deviceInfo.browser}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {result.deviceInfo.connectionType} via {result.deviceInfo.isp}
                  </p>
                </div>
              </div>

              {result.availableNumbers > 0 && result.numbers.length > 0 && (
                <div className="mt-4 p-3 bg-background dark:bg-background rounded-lg border">
                  <h4 className="text-sm font-medium mb-2 flex items-center gap-2">
                    <Phone className="h-4 w-4 text-green-600" />
                    Sample Available Numbers
                  </h4>
                  <div className="flex flex-wrap gap-2">
                    {result.numbers.map((num, i) => (
                      <Badge key={i} variant="outline" className="font-mono text-sm py-1">
                        {num}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              {result.availableNumbers === 0 && result.nearbyResults.length > 0 && (
                <div className="mt-4 p-4 bg-amber-50 dark:bg-amber-950/30 rounded-lg border border-amber-200 dark:border-amber-800">
                  <h4 className="text-sm font-medium mb-3 flex items-center gap-2 text-amber-800 dark:text-amber-200">
                    <AlertTriangle className="h-4 w-4" />
                    No numbers available in {result.zipCode} — Try nearby zip codes:
                  </h4>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {result.nearbyResults.map((nearby, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between p-2.5 bg-background dark:bg-muted rounded-md border cursor-pointer hover:border-blue-400 transition-colors"
                        onClick={() => {
                          setZipCode(nearby.zipCode);
                          checkMutation.mutate({ zipCode: nearby.zipCode, sourceType: "manual_entry" });
                        }}
                      >
                        <div>
                          <p className="font-mono text-sm font-medium">{nearby.zipCode}</p>
                          <p className="text-xs text-muted-foreground">{nearby.city}</p>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge variant="secondary" className="bg-green-100 text-green-800">
                            {nearby.availableNumbers} numbers
                          </Badge>
                          <ArrowRight className="h-3 w-3 text-muted-foreground" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {result.availableNumbers === 0 && result.nearbyResults.length === 0 && (
                <div className="mt-4 p-4 bg-red-50 dark:bg-red-950/30 rounded-lg border border-red-200 dark:border-red-800">
                  <div className="flex items-center gap-2 text-red-800 dark:text-red-200">
                    <XCircle className="h-4 w-4" />
                    <p className="text-sm font-medium">No numbers available in this area or nearby zip codes.</p>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    Consider expanding the search radius or checking back later as inventory is updated regularly.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

function CheckHistory() {
  const { data: checks = [], isLoading } = useQuery<CoverageCheck[]>({
    queryKey: ["/api/admin/coverage-checks"],
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (checks.length === 0) {
    return (
      <Card>
        <CardContent className="text-center py-12">
          <History className="h-12 w-12 mx-auto text-muted-foreground mb-3 opacity-30" />
          <p className="text-muted-foreground">No coverage checks yet. Run your first check above.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <History className="h-5 w-5" />
          Check History
        </CardTitle>
        <CardDescription>{checks.length} coverage checks performed</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Zip Code</TableHead>
              <TableHead>Location</TableHead>
              <TableHead>Coverage</TableHead>
              <TableHead>Score</TableHead>
              <TableHead>Numbers</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Device</TableHead>
              <TableHead>OS</TableHead>
              <TableHead>Connection</TableHead>
              <TableHead>ISP</TableHead>
              <TableHead>Time</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {checks.map((check) => (
              <TableRow key={check.id}>
                <TableCell className="font-mono font-medium">{check.zipCode}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {check.city}, {check.state}
                </TableCell>
                <TableCell>{getCoverageBadge(check.coverageStatus)}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <Progress value={check.coverageScore} className="w-16" />
                    <span className="text-sm">{check.coverageScore}%</span>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant={check.availableNumbers > 0 ? "default" : "destructive"} className={check.availableNumbers > 0 ? "bg-green-100 text-green-800" : ""}>
                    {check.availableNumbers}
                  </Badge>
                </TableCell>
                <TableCell>
                  <Badge variant="outline" className="whitespace-nowrap">
                    {check.sourceType === "device_shared" ? (
                      <><Navigation className="h-3 w-3 mr-1" />Shared</>
                    ) : (
                      <><MapPin className="h-3 w-3 mr-1" />Manual</>
                    )}
                  </Badge>
                </TableCell>
                <TableCell>
                  <div className="flex items-center gap-1">
                    {getDeviceIcon(check.deviceType)}
                    <span className="text-sm">{check.deviceType}</span>
                  </div>
                </TableCell>
                <TableCell className="text-sm">{check.os}</TableCell>
                <TableCell>
                  <Badge variant="outline" className="text-xs">{check.connectionType}</Badge>
                </TableCell>
                <TableCell className="text-sm text-muted-foreground whitespace-nowrap">{check.isp}</TableCell>
                <TableCell className="text-sm text-muted-foreground whitespace-nowrap">
                  {new Date(check.timestamp).toLocaleString()}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function AnalyticsDashboard() {
  const { data: analytics, isLoading } = useQuery<Analytics>({
    queryKey: ["/api/admin/coverage-checks/analytics"],
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!analytics || analytics.totalChecks === 0) {
    return (
      <Card>
        <CardContent className="text-center py-12">
          <BarChart3 className="h-12 w-12 mx-auto text-muted-foreground mb-3 opacity-30" />
          <p className="text-muted-foreground">No analytics data yet. Run some coverage checks first.</p>
        </CardContent>
      </Card>
    );
  }

  const renderBreakdown = (title: string, icon: any, data: Record<string, number>) => {
    const total = Object.values(data).reduce((a, b) => a + b, 0);
    const entries = Object.entries(data).sort(([, a], [, b]) => b - a);
    const Icon = icon;
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm flex items-center gap-2">
            <Icon className="h-4 w-4" />
            {title}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            {entries.map(([key, count]) => (
              <div key={key} className="flex items-center justify-between">
                <span className="text-sm truncate mr-2">{key}</span>
                <div className="flex items-center gap-2">
                  <Progress value={(count / total) * 100} className="w-20" />
                  <span className="text-sm font-medium w-8 text-right">{count}</span>
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="space-y-6">
      <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <Card className="bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950 dark:to-indigo-950">
          <CardContent className="pt-6">
            <div className="flex items-center gap-2 text-blue-600 mb-1">
              <Search className="h-4 w-4" />
              <span className="text-sm font-medium">Total Checks</span>
            </div>
            <p className="text-2xl font-bold">{analytics.totalChecks}</p>
          </CardContent>
        </Card>
        <Card className="bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-950 dark:to-emerald-950">
          <CardContent className="pt-6">
            <div className="flex items-center gap-2 text-green-600 mb-1">
              <Signal className="h-4 w-4" />
              <span className="text-sm font-medium">Avg Score</span>
            </div>
            <p className="text-2xl font-bold">{analytics.averageCoverageScore}%</p>
          </CardContent>
        </Card>
        <Card className="bg-gradient-to-br from-purple-50 to-fuchsia-50 dark:from-purple-950 dark:to-fuchsia-950">
          <CardContent className="pt-6">
            <div className="flex items-center gap-2 text-purple-600 mb-1">
              <Navigation className="h-4 w-4" />
              <span className="text-sm font-medium">Shared Location</span>
            </div>
            <p className="text-2xl font-bold">{analytics.bySourceType.device_shared || 0}</p>
          </CardContent>
        </Card>
        <Card className="bg-gradient-to-br from-orange-50 to-amber-50 dark:from-orange-950 dark:to-amber-950">
          <CardContent className="pt-6">
            <div className="flex items-center gap-2 text-orange-600 mb-1">
              <MapPin className="h-4 w-4" />
              <span className="text-sm font-medium">Manual Entry</span>
            </div>
            <p className="text-2xl font-bold">{analytics.bySourceType.manual_entry || 0}</p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {renderBreakdown("Device Types", Monitor, analytics.byDeviceType)}
        {renderBreakdown("Operating Systems", Smartphone, analytics.byOs)}
        {renderBreakdown("Connection Types", Wifi, analytics.byConnectionType)}
        {renderBreakdown("Internet Providers", Globe, analytics.byIsp)}
        {renderBreakdown("Coverage Quality", Signal, analytics.coverageQualityDistribution)}
        {renderBreakdown("Check Source", Eye, analytics.bySourceType)}
      </div>

      {analytics.topSearchedZipCodes.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm flex items-center gap-2">
              <MapPin className="h-4 w-4" />
              Top Searched Zip Codes
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
              {analytics.topSearchedZipCodes.map((z) => (
                <div key={z.zipCode} className="flex items-center justify-between p-2.5 bg-muted dark:bg-muted rounded-lg">
                  <div>
                    <p className="font-mono text-sm font-medium">{z.zipCode}</p>
                    <p className="text-xs text-muted-foreground">{z.city}, {z.state}</p>
                  </div>
                  <Badge variant="secondary">{z.count}x</Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

export default function AdminCheckCoverage() {
  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-blue-950 dark:to-indigo-950">
      <div className="container mx-auto px-4 py-8 max-w-7xl">
        <div className="flex items-center gap-4 mb-6">
          <Link to="/admin">
            <Button variant="ghost" size="sm">
              <ChevronLeft className="h-4 w-4 mr-1" />
              Admin
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Signal className="h-6 w-6 text-blue-600" />
              Check Coverage
            </h1>
            <p className="text-sm text-muted-foreground">
              Verify network coverage and phone number inventory by location
            </p>
          </div>
        </div>

        <Tabs defaultValue="check" className="space-y-6">
          <TabsList>
            <TabsTrigger value="check">
              <Search className="h-4 w-4 mr-2" />
              Coverage Check
            </TabsTrigger>
            <TabsTrigger value="history">
              <History className="h-4 w-4 mr-2" />
              History
            </TabsTrigger>
            <TabsTrigger value="analytics">
              <BarChart3 className="h-4 w-4 mr-2" />
              Analytics
            </TabsTrigger>
          </TabsList>

          <TabsContent value="check">
            <CoverageChecker />
          </TabsContent>

          <TabsContent value="history">
            <CheckHistory />
          </TabsContent>

          <TabsContent value="analytics">
            <AnalyticsDashboard />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
