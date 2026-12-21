import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import { Shield, ArrowLeft, Activity, Database, CheckCircle2, XCircle, Clock, AlertTriangle, HardDrive, Loader2, PlayCircle, FileText, Users, Phone, CreditCard } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

interface CPNISystemStatus {
  pipelineStatus: "healthy" | "degraded" | "offline";
  lastHeartbeat: string;
  storageUsedGB: number;
  storageTotalGB: number;
  activeConnections: number;
  totalCategories: number;
  enabledCategories: number;
  lastSystemCheck: string;
  uptimeHours: number;
}

interface CPNICategory {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  retentionDays: number;
  lastCollected: string;
  recordCount: number;
}

interface TestCheck {
  name: string;
  status: "pass" | "fail" | "warn";
  latencyMs: number;
  details: string;
}

interface TestResult {
  overallStatus: "pass" | "fail";
  timestamp: string;
  checks: TestCheck[];
  summary: string;
}

const categoryIcons: Record<string, typeof Phone> = {
  cdr: Phone,
  billing: CreditCard,
  network: Activity,
  subscriber: Users,
};

function formatTimeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function formatNumber(num: number): string {
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
  return num.toString();
}

function formatRetention(days: number): string {
  if (days >= 365) {
    const years = Math.floor(days / 365);
    const remaining = days % 365;
    if (remaining === 0) return `${years} year${years > 1 ? "s" : ""}`;
    return `${years}y ${remaining}d`;
  }
  return `${days} days`;
}

function StatusBadge({ status }: { status: string }) {
  switch (status) {
    case "healthy":
      return <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Healthy</Badge>;
    case "degraded":
      return <Badge className="bg-yellow-100 text-yellow-800 hover:bg-yellow-100">Degraded</Badge>;
    case "offline":
      return <Badge className="bg-red-100 text-red-800 hover:bg-red-100">Offline</Badge>;
    default:
      return <Badge variant="secondary">{status}</Badge>;
  }
}

export default function AdminLawfulIntercept() {
  const { toast } = useToast();
  const [testResult, setTestResult] = useState<TestResult | null>(null);

  const { data: user, isLoading: userLoading, error: userError } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    staleTime: 0,
    retry: false,
  });

  const isAdmin = !!user && (user.role === "admin" || user.role === "owner");

  const { data: status, isLoading: statusLoading } = useQuery<CPNISystemStatus>({
    queryKey: ["/api/admin/lawful-intercept/status"],
    enabled: isAdmin,
  });

  const { data: categories, isLoading: categoriesLoading } = useQuery<CPNICategory[]>({
    queryKey: ["/api/admin/lawful-intercept/categories"],
    enabled: isAdmin,
  });

  const testMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/lawful-intercept/test");
      return await res.json();
    },
    onSuccess: (data: TestResult) => {
      setTestResult(data);
      toast({
        title: data.overallStatus === "pass" ? "System Test Passed" : "System Test Failed",
        description: data.summary,
        variant: data.overallStatus === "pass" ? "default" : "destructive",
      });
    },
    onError: (error: Error) => {
      toast({ title: "Test Failed", description: error.message, variant: "destructive" });
    },
  });

  const storagePercent = status ? (status.storageUsedGB / status.storageTotalGB) * 100 : 0;

  if (userError) {
    window.location.href = "/login";
    return null;
  }

  if (userLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-muted-foreground">Loading...</p>
      </div>
    );
  }

  if (!user || (user.role !== "admin" && user.role !== "owner")) {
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
              You don't have permission to access the Lawful Intercept dashboard.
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

  return (
    <div className="min-h-screen bg-muted">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-6">
          <Link href="/admin">
            <Button variant="ghost" size="sm" className="gap-1 text-muted-foreground hover:text-foreground mb-2">
              <ArrowLeft className="h-4 w-4" />
              Back to Admin
            </Button>
          </Link>
          <h1 className="text-3xl font-bold flex items-center gap-2">
            <Shield className="h-8 w-8 text-amber-600" />
            Lawful Intercept
          </h1>
          <p className="text-muted-foreground mt-1">CPNI retention monitoring and system health overview</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-8">
          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Pipeline Status</p>
                  {statusLoading ? (
                    <Skeleton className="h-6 w-20 mt-1" />
                  ) : (
                    <div className="mt-1">
                      <StatusBadge status={status?.pipelineStatus || "offline"} />
                    </div>
                  )}
                </div>
                <Activity className="h-8 w-8 text-muted-foreground/50" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Last Heartbeat</p>
                  {statusLoading ? (
                    <Skeleton className="h-8 w-16 mt-1" />
                  ) : (
                    <p className="text-2xl font-bold">{status ? formatTimeAgo(status.lastHeartbeat) : "—"}</p>
                  )}
                </div>
                <Clock className="h-8 w-8 text-muted-foreground/50" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">Retention Storage</p>
                  {statusLoading ? (
                    <Skeleton className="h-8 w-24 mt-1" />
                  ) : (
                    <p className="text-2xl font-bold">{status?.storageUsedGB ?? "—"} GB</p>
                  )}
                </div>
                <HardDrive className="h-8 w-8 text-muted-foreground/50" />
              </div>
              {!statusLoading && status && (
                <div className="mt-3">
                  <Progress value={storagePercent} className="h-2" />
                  <p className="text-xs text-muted-foreground mt-1">{storagePercent.toFixed(1)}% of {status.storageTotalGB} GB</p>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm text-muted-foreground">System Uptime</p>
                  {statusLoading ? (
                    <Skeleton className="h-8 w-20 mt-1" />
                  ) : (
                    <p className="text-2xl font-bold">{status ? `${Math.floor(status.uptimeHours / 24)}d ${status.uptimeHours % 24}h` : "—"}</p>
                  )}
                </div>
                <CheckCircle2 className="h-8 w-8 text-muted-foreground/50" />
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">
          <div className="lg:col-span-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Database className="h-5 w-5 text-blue-600" />
                  CPNI Retention Categories
                </CardTitle>
                <CardDescription>Data categories being retained under CPNI compliance requirements</CardDescription>
              </CardHeader>
              <CardContent>
                {categoriesLoading ? (
                  <div className="space-y-3">
                    {[1, 2, 3, 4].map(i => (
                      <Skeleton key={i} className="h-20 w-full" />
                    ))}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {categories?.map(category => {
                      const Icon = categoryIcons[category.id] || FileText;
                      return (
                        <div key={category.id} className="flex items-start gap-4 p-4 rounded-lg border bg-card">
                          <div className="p-2 rounded-md bg-muted">
                            <Icon className="h-5 w-5 text-muted-foreground" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 mb-1">
                              <h4 className="font-medium">{category.name}</h4>
                              {category.enabled ? (
                                <Badge className="bg-green-100 text-green-800 hover:bg-green-100 text-xs">Active</Badge>
                              ) : (
                                <Badge variant="secondary" className="text-xs">Disabled</Badge>
                              )}
                            </div>
                            <p className="text-sm text-muted-foreground mb-2">{category.description}</p>
                            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
                              <span className="flex items-center gap-1">
                                <Clock className="h-3 w-3" />
                                Last collected: {formatTimeAgo(category.lastCollected)}
                              </span>
                              <span className="flex items-center gap-1">
                                <Database className="h-3 w-3" />
                                {formatNumber(category.recordCount)} records
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <FileText className="h-5 w-5 text-purple-600" />
                  Retention Policy Summary
                </CardTitle>
                <CardDescription>Configured retention periods per data category</CardDescription>
              </CardHeader>
              <CardContent>
                {categoriesLoading ? (
                  <div className="space-y-3">
                    {[1, 2, 3, 4].map(i => (
                      <Skeleton key={i} className="h-12 w-full" />
                    ))}
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Category</TableHead>
                        <TableHead className="text-right">Retention</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {categories?.map(category => (
                        <TableRow key={category.id}>
                          <TableCell className="font-medium text-sm">{category.name}</TableCell>
                          <TableCell className="text-right">
                            <Badge variant="outline">{formatRetention(category.retentionDays)}</Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </div>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <PlayCircle className="h-5 w-5 text-green-600" />
                  System Health Check
                </CardTitle>
                <CardDescription>Run a connectivity and health check against the CPNI retention system</CardDescription>
              </div>
              <Button
                onClick={() => testMutation.mutate()}
                disabled={testMutation.isPending}
                className="gap-2"
              >
                {testMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Running Tests...
                  </>
                ) : (
                  <>
                    <PlayCircle className="h-4 w-4" />
                    Test System
                  </>
                )}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {!testResult && !testMutation.isPending && (
              <div className="text-center py-12 text-muted-foreground">
                <Shield className="h-12 w-12 mx-auto mb-3 opacity-30" />
                <p className="text-lg font-medium">No test results yet</p>
                <p className="text-sm">Click "Test System" to run a health check against the retention infrastructure</p>
              </div>
            )}

            {testMutation.isPending && (
              <div className="text-center py-12">
                <Loader2 className="h-12 w-12 mx-auto mb-3 animate-spin text-muted-foreground" />
                <p className="text-lg font-medium">Running system checks...</p>
                <p className="text-sm text-muted-foreground">Verifying connectivity, storage, and encryption</p>
              </div>
            )}

            {testResult && !testMutation.isPending && (
              <div className="space-y-4">
                <div className="flex items-center gap-3 p-3 rounded-lg border bg-card">
                  {testResult.overallStatus === "pass" ? (
                    <CheckCircle2 className="h-6 w-6 text-green-600" />
                  ) : (
                    <XCircle className="h-6 w-6 text-red-600" />
                  )}
                  <div>
                    <p className="font-medium">
                      {testResult.overallStatus === "pass" ? "All Checks Passed" : "Some Checks Failed"}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {testResult.summary} — {new Date(testResult.timestamp).toLocaleString()}
                    </p>
                  </div>
                </div>

                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Check</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Latency</TableHead>
                      <TableHead>Details</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {testResult.checks.map((check, idx) => (
                      <TableRow key={idx}>
                        <TableCell className="font-medium">{check.name}</TableCell>
                        <TableCell>
                          {check.status === "pass" ? (
                            <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Pass</Badge>
                          ) : check.status === "warn" ? (
                            <Badge className="bg-yellow-100 text-yellow-800 hover:bg-yellow-100">Warning</Badge>
                          ) : (
                            <Badge className="bg-red-100 text-red-800 hover:bg-red-100">Fail</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-muted-foreground">{check.latencyMs}ms</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{check.details}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="mt-6 border-amber-200 bg-amber-50/50 dark:bg-amber-950/20 dark:border-amber-800">
          <CardHeader>
            <CardTitle className="text-sm flex items-center gap-2 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-4 w-4" />
              CPNI Compliance Notice
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-amber-800 dark:text-amber-300">
              Customer Proprietary Network Information (CPNI) is protected under 47 U.S.C. § 222.
              This dashboard provides read-only visibility into retention system status.
              Contact the compliance team before making any changes to retention policies
              or data handling procedures.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
