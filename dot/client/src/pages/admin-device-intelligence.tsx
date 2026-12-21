import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  ArrowLeft,
  Smartphone,
  Loader2,
  Search,
  BarChart3,
  FileText,
  Activity,
  Monitor,
} from "lucide-react";

interface DeviceAnalytics {
  totalDevices: number;
  activeDevices: number;
  popularMakes: { make: string; count: number }[];
  popularModels: { model: string; count: number }[];
}

interface TermStats {
  active: number;
  completed: number;
  earlyTerminated: number;
}

interface DeviceHistoryRecord {
  id?: number;
  imei: string;
  make: string;
  model: string;
  deviceType?: string;
  osType?: string;
  osVersion?: string;
  iccid?: string;
  msisdn?: string;
  status: string;
  userId?: string;
  subscriptionId?: number;
  firstSeenAt?: string;
  lastSeenAt?: string;
  deactivatedAt?: string;
  swapReason?: string;
  notes?: string;
}

interface TermContract {
  id?: number;
  imei: string;
  userId?: string;
  planId?: string;
  deviceHistoryId?: number;
  subscriptionId?: number;
  termDuration?: string;
  termCycles?: number;
  contractStartDate?: string;
  contractEndDate?: string;
  status: string;
  earlyTerminationDate?: string;
  earlyTerminationFee?: string;
  earlyTerminationReason?: string;
}

export default function AdminDeviceIntelligence() {
  const [activeTab, setActiveTab] = useState("analytics");
  const [deviceSearch, setDeviceSearch] = useState("");

  const { data: analytics, isLoading: loadingAnalytics } = useQuery<DeviceAnalytics>({
    queryKey: ["/api/admin/device-analytics"],
  });

  const { data: termStats, isLoading: loadingTermStats } = useQuery<TermStats>({
    queryKey: ["/api/admin/device-analytics/term-stats"],
  });

  const { data: deviceHistory = [], isLoading: loadingDevices } = useQuery<DeviceHistoryRecord[]>({
    queryKey: ["/api/admin/device-history"],
  });

  const { data: termContracts = [], isLoading: loadingContracts } = useQuery<TermContract[]>({
    queryKey: ["/api/admin/device-term-contracts"],
  });

  const isLoading = loadingAnalytics || loadingTermStats;

  const filteredDevices = deviceHistory.filter((device) => {
    if (!deviceSearch) return true;
    const q = deviceSearch.toLowerCase();
    return (
      device.imei?.toLowerCase().includes(q) ||
      device.make?.toLowerCase().includes(q) ||
      device.model?.toLowerCase().includes(q)
    );
  });

  const getDeviceStatusBadge = (status: string) => {
    switch (status) {
      case "active":
        return <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Active</Badge>;
      case "inactive":
        return <Badge className="bg-muted text-foreground hover:bg-muted">Inactive</Badge>;
      case "swapped":
        return <Badge className="bg-yellow-100 text-yellow-800 hover:bg-yellow-100">Swapped</Badge>;
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  const getContractStatusBadge = (status: string) => {
    switch (status) {
      case "active":
        return <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Active</Badge>;
      case "completed":
        return <Badge className="bg-blue-100 text-blue-800 hover:bg-blue-100">Completed</Badge>;
      case "early_terminated":
        return <Badge className="bg-red-100 text-red-800 hover:bg-red-100">Early Terminated</Badge>;
      case "transferred":
        return <Badge className="bg-yellow-100 text-yellow-800 hover:bg-yellow-100">Transferred</Badge>;
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-muted flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-muted-foreground">Loading device intelligence...</p>
        </div>
      </div>
    );
  }

  const maxMakeCount = Math.max(...(analytics?.popularMakes?.map((m) => m.count) || [1]));
  const maxModelCount = Math.max(...(analytics?.popularModels?.map((m) => m.count) || [1]));

  return (
    <div className="min-h-screenbg-muted">
      <div className="container mx-auto p-6 max-w-7xl">
        <div className="flex items-center gap-4 mb-6">
          <Link href="/admin">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="w-4 h-4 mr-2" />
              Back to Admin
            </Button>
          </Link>
        </div>

        <div className="mb-6">
          <h1 className="text-3xl font-bold text-foreground flex items-center gap-3">
            <Smartphone className="w-8 h-8 text-blue-600" />
            Device Intelligence
          </h1>
          <p className="text-muted-foreground mt-1">
            Analytics and insights across all devices, term contracts, and plan associations
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-100 rounded-lg">
                  <Monitor className="w-5 h-5 text-blue-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">{analytics?.totalDevices || 0}</p>
                  <p className="text-sm text-muted-foreground">Total Devices</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-green-100 rounded-lg">
                  <Activity className="w-5 h-5 text-green-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">{analytics?.activeDevices || 0}</p>
                  <p className="text-sm text-muted-foreground">Active Devices</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-purple-100 rounded-lg">
                  <FileText className="w-5 h-5 text-purple-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">{termStats?.active || 0}</p>
                  <p className="text-sm text-muted-foreground">Active Term Contracts</p>
                </div>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-red-100 rounded-lg">
                  <Smartphone className="w-5 h-5 text-red-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold">{termStats?.earlyTerminated || 0}</p>
                  <p className="text-sm text-muted-foreground">Early Terminations</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="mb-4">
            <TabsTrigger value="analytics" className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4" />
              Device Analytics
            </TabsTrigger>
            <TabsTrigger value="devices" className="flex items-center gap-2">
              <Monitor className="w-4 h-4" />
              All Devices
            </TabsTrigger>
            <TabsTrigger value="contracts" className="flex items-center gap-2">
              <FileText className="w-4 h-4" />
              Term Contracts
            </TabsTrigger>
          </TabsList>

          <TabsContent value="analytics">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Card>
                <CardHeader>
                  <CardTitle>Most Popular Manufacturers</CardTitle>
                </CardHeader>
                <CardContent>
                  {analytics?.popularMakes && analytics.popularMakes.length > 0 ? (
                    <div className="space-y-3">
                      {analytics.popularMakes.map((item, index) => (
                        <div key={item.make} className="flex items-center gap-3">
                          <span className="text-sm font-medium text-muted-foreground w-6 text-right">
                            {index + 1}
                          </span>
                          <div className="flex-1">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-sm font-medium">{item.make}</span>
                              <span className="text-sm text-muted-foreground">{item.count}</span>
                            </div>
                            <div className="w-full bg-muted rounded-full h-2">
                              <div
                                className="bg-blue-500 h-2 rounded-full"
                                style={{ width: `${(item.count / maxMakeCount) * 100}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground text-center py-4">No manufacturer data available</p>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Most Popular Models</CardTitle>
                </CardHeader>
                <CardContent>
                  {analytics?.popularModels && analytics.popularModels.length > 0 ? (
                    <div className="space-y-3">
                      {analytics.popularModels.map((item, index) => (
                        <div key={item.model} className="flex items-center gap-3">
                          <span className="text-sm font-medium text-muted-foreground w-6 text-right">
                            {index + 1}
                          </span>
                          <div className="flex-1">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-sm font-medium">{item.model}</span>
                              <span className="text-sm text-muted-foreground">{item.count}</span>
                            </div>
                            <div className="w-full bg-muted rounded-full h-2">
                              <div
                                className="bg-green-500 h-2 rounded-full"
                                style={{ width: `${(item.count / maxModelCount) * 100}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground text-center py-4">No model data available</p>
                  )}
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="devices">
            <Card>
              <CardHeader>
                <CardTitle>All Devices</CardTitle>
                <div className="mt-2 relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                  <Input
                    placeholder="Search by IMEI, make, or model..."
                    value={deviceSearch}
                    onChange={(e) => setDeviceSearch(e.target.value)}
                    className="pl-9"
                  />
                </div>
              </CardHeader>
              <CardContent>
                {loadingDevices ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="w-6 h-6 animate-spin text-primary" />
                  </div>
                ) : filteredDevices.length > 0 ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>IMEI</TableHead>
                          <TableHead>Make</TableHead>
                          <TableHead>Model</TableHead>
                          <TableHead>Type</TableHead>
                          <TableHead>OS</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead>User ID</TableHead>
                          <TableHead>First Seen</TableHead>
                          <TableHead>Last Seen</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredDevices.map((device, idx) => (
                          <TableRow key={device.id || idx}>
                            <TableCell className="font-mono text-sm">{device.imei}</TableCell>
                            <TableCell>{device.make}</TableCell>
                            <TableCell>{device.model}</TableCell>
                            <TableCell>{device.deviceType || "-"}</TableCell>
                            <TableCell>{device.osType ? `${device.osType}${device.osVersion ? ` ${device.osVersion}` : ''}` : "-"}</TableCell>
                            <TableCell>{getDeviceStatusBadge(device.status)}</TableCell>
                            <TableCell>
                              {device.userId ? (
                                <Link href={`/admin/users/${device.userId}`}>
                                  <span className="text-blue-600 hover:underline cursor-pointer">
                                    {device.userId}
                                  </span>
                                </Link>
                              ) : (
                                "-"
                              )}
                            </TableCell>
                            <TableCell>
                              {device.firstSeenAt
                                ? new Date(device.firstSeenAt).toLocaleDateString()
                                : "-"}
                            </TableCell>
                            <TableCell>
                              {device.lastSeenAt
                                ? new Date(device.lastSeenAt).toLocaleDateString()
                                : "-"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">
                    {deviceSearch ? "No devices match your search" : "No device records found"}
                  </p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="contracts">
            <Card>
              <CardHeader>
                <CardTitle>Term Contracts</CardTitle>
              </CardHeader>
              <CardContent>
                {loadingContracts ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="w-6 h-6 animate-spin text-primary" />
                  </div>
                ) : termContracts.length > 0 ? (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>IMEI</TableHead>
                          <TableHead>User</TableHead>
                          <TableHead>Plan ID</TableHead>
                          <TableHead>Term Duration</TableHead>
                          <TableHead>Start Date</TableHead>
                          <TableHead>End Date</TableHead>
                          <TableHead>Status</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {termContracts.map((contract, idx) => (
                          <TableRow key={contract.id || idx}>
                            <TableCell className="font-mono text-sm">{contract.imei}</TableCell>
                            <TableCell>
                              {contract.userId ? (
                                <Link href={`/admin/users/${contract.userId}`}>
                                  <span className="text-blue-600 hover:underline cursor-pointer">
                                    {contract.userId}
                                  </span>
                                </Link>
                              ) : (
                                "-"
                              )}
                            </TableCell>
                            <TableCell>{contract.planId || "-"}</TableCell>
                            <TableCell>{contract.termDuration || "-"}</TableCell>
                            <TableCell>
                              {contract.contractStartDate
                                ? new Date(contract.contractStartDate).toLocaleDateString()
                                : "-"}
                            </TableCell>
                            <TableCell>
                              {contract.contractEndDate
                                ? new Date(contract.contractEndDate).toLocaleDateString()
                                : "-"}
                            </TableCell>
                            <TableCell>{getContractStatusBadge(contract.status)}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground text-center py-8">No term contracts found</p>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}