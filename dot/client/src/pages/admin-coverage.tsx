import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { Link } from "wouter";
import { apiRequest } from "@/lib/queryClient";
import { 
  ArrowLeft, 
  Upload, 
  MapPin, 
  Database, 
  Clock, 
  AlertTriangle,
  CheckCircle2,
  Loader2,
  FileJson,
  Plus,
  Trash2,
  RefreshCw,
  Signal,
  Wifi,
  Ban
} from "lucide-react";
import { format } from "date-fns";
import NetworkCoverageOverview from "@/components/coverage/NetworkCoverageOverview";
import RestrictedDestinationsManager from "@/components/coverage/RestrictedDestinationsManager";
import {
  CATEGORY_META,
  SingleAddPointForm,
  CsvUploadCard,
  RanExclusionsTab,
  ReportingTab,
  ExclusionDetailDrawer,
} from "@/components/coverage/ExclusionsManagement";

interface CoverageDataSource {
  id: string;
  name: string;
  sourceType: string;
  endpoint?: string;
  isActive: boolean;
  lastSyncAt?: string;
  syncFrequencyMinutes: number;
  errorCount: number;
  lastError?: string;
  createdAt: string;
}

interface CoverageUpdateLog {
  id: string;
  action: string;
  hexagonsAffected: number;
  fileName?: string;
  summary?: any;
  createdAt: string;
}

export default function AdminCoverage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showAddSource, setShowAddSource] = useState(false);
  const [showBulkUpload, setShowBulkUpload] = useState(false);
  const [bulkUploadData, setBulkUploadData] = useState("");
  const [uploadCountry, setUploadCountry] = useState("US");
  const [uploadStatus, setUploadStatus] = useState<"dead_zone" | "partial" | "unverified">("dead_zone");
  const [uploadCategory, setUploadCategory] = useState<keyof typeof CATEGORY_META | "">("");
  const [uploadBrandId, setUploadBrandId] = useState<string>("");
  const [uploadIsPermanent, setUploadIsPermanent] = useState(true);
  const [uploadStartsAt, setUploadStartsAt] = useState("");
  const [uploadExpiresAt, setUploadExpiresAt] = useState("");

  const [drawer, setDrawer] = useState<{ kind: "ran" | "hex" | null; id: string | null }>({
    kind: null,
    id: null,
  });
  const [activeTab, setActiveTab] = useState<string>("upload");
  // Task #250 — when the map deep-link carries &brand=<id>, scope the
  // RAN / Reporting tabs to that brand so the operator sees the right
  // context behind the drawer instead of the default "first brand".
  const [initialBrandId, setInitialBrandId] = useState<string | null>(null);

  // Task #250 — deep-link from coverage maps. URL shapes supported:
  //   ?openExclusion=hex:<uuid> | ran:<uuid>   → opens the detail drawer
  //   &tab=ran|reporting|upload|...            → optional tab to land on
  //   &brand=<uuid>                             → optional brand pre-select
  const search = useSearch();
  useEffect(() => {
    const params = new URLSearchParams(search);
    const open = params.get("openExclusion");
    const tab = params.get("tab");
    const brand = params.get("brand");
    if (tab) setActiveTab(tab);
    if (brand) setInitialBrandId(brand);
    if (open) {
      const [kind, id] = open.split(":");
      if ((kind === "hex" || kind === "ran") && id) {
        setDrawer({ kind, id });
      }
    }
    // We intentionally read once per search-string change so manual tab clicks
    // don't get reset.
  }, [search]);

  const { data: brands = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ["/api/admin/brands"],
  });

  const { data: dataSources = [], isLoading: sourcesLoading } = useQuery<CoverageDataSource[]>({
    queryKey: ["/api/coverage/data-sources"],
  });

  const { data: updateLogs = [], isLoading: logsLoading } = useQuery<CoverageUpdateLog[]>({
    queryKey: ["/api/coverage/update-log"],
  });

  const [newSource, setNewSource] = useState({
    name: "",
    sourceType: "api",
    endpoint: "",
    syncFrequencyMinutes: 60,
  });

  const createSourceMutation = useMutation({
    mutationFn: async (data: typeof newSource) => {
      return await apiRequest("POST", "/api/coverage/data-sources", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/data-sources"] });
      setShowAddSource(false);
      setNewSource({ name: "", sourceType: "api", endpoint: "", syncFrequencyMinutes: 60 });
      toast({ title: "Success", description: "Data source added successfully" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to add data source", variant: "destructive" });
    }
  });

  const deleteSourceMutation = useMutation({
    mutationFn: async (id: string) => {
      return await apiRequest("DELETE", `/api/coverage/data-sources/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/data-sources"] });
      toast({ title: "Success", description: "Data source deleted" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to delete data source", variant: "destructive" });
    }
  });

  const toggleSourceMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      return await apiRequest("PATCH", `/api/coverage/data-sources/${id}`, { isActive });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/data-sources"] });
      toast({ title: "Success", description: "Data source updated" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to update data source", variant: "destructive" });
    }
  });

  const syncSourceMutation = useMutation({
    mutationFn: async (id: string) => {
      return await apiRequest("POST", `/api/coverage/data-sources/${id}/sync`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/data-sources"] });
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/update-log"] });
      toast({ title: "Sync Triggered", description: "Data source sync started" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to trigger sync", variant: "destructive" });
    }
  });

  const bulkUploadMutation = useMutation({
    mutationFn: async (data: { zones: any[]; countryCode: string; dataSource: string; brandId?: string | null; category?: string }) => {
      return await apiRequest("POST", "/api/coverage/bulk-exclusions", data);
    },
    onSuccess: (result: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/coverage/update-log"] });
      setShowBulkUpload(false);
      setBulkUploadData("");
      toast({ 
        title: "Upload Complete", 
        description: `Successfully processed ${result.hexagonsCreated} exclusion zones` 
      });
    },
    onError: (error: any) => {
      toast({ 
        title: "Upload Failed", 
        description: error.message || "Failed to process exclusion zones", 
        variant: "destructive" 
      });
    }
  });

  const handleBulkUpload = () => {
    try {
      const parsed = JSON.parse(bulkUploadData);
      const zones = Array.isArray(parsed) ? parsed : parsed.zones || [];
      
      if (zones.length === 0) {
        toast({ title: "Error", description: "No valid zones found in the data", variant: "destructive" });
        return;
      }

      const validZones: any[] = [];
      const invalidZones: number[] = [];

      zones.forEach((zone: any, index: number) => {
        const lat = zone.latitude ?? zone.lat;
        const lng = zone.longitude ?? zone.lng ?? zone.lon;
        
        if (typeof lat !== 'number' || typeof lng !== 'number' || 
            isNaN(lat) || isNaN(lng) ||
            lat < -90 || lat > 90 || lng < -180 || lng > 180) {
          invalidZones.push(index + 1);
        } else {
          validZones.push({
            latitude: lat,
            longitude: lng,
            radius: typeof zone.radius === 'number' ? zone.radius : undefined,
            status: uploadStatus,
            reason: zone.reason || zone.description,
          });
        }
      });

      if (invalidZones.length > 0 && validZones.length === 0) {
        toast({ 
          title: "Validation Error", 
          description: `All ${invalidZones.length} zones have invalid coordinates. Each zone needs valid latitude (-90 to 90) and longitude (-180 to 180).`, 
          variant: "destructive" 
        });
        return;
      }

      if (invalidZones.length > 0) {
        toast({ 
          title: "Warning", 
          description: `Skipping ${invalidZones.length} zones with invalid coordinates. Uploading ${validZones.length} valid zones.`,
        });
      }

      const zonesWithPermanence = validZones.map(zone => ({
        ...zone,
        isPermanent: uploadIsPermanent,
        startsAt: !uploadIsPermanent && uploadStartsAt ? new Date(uploadStartsAt).toISOString() : undefined,
        endsAt: !uploadIsPermanent && uploadExpiresAt ? new Date(uploadExpiresAt).toISOString() : undefined,
        category: uploadCategory || undefined,
      }));

      bulkUploadMutation.mutate({
        zones: zonesWithPermanence,
        countryCode: uploadCountry,
        dataSource: "manual",
        brandId: uploadBrandId || null,
        category: uploadCategory || undefined,
      });
    } catch (e) {
      toast({ title: "Parse Error", description: "Invalid JSON format", variant: "destructive" });
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-muted to-blue-50 dark:to-blue-950">
      <div className="container mx-auto px-4 py-8">
        <div className="flex items-center gap-4 mb-8">
          <Link href="/admin">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4 mr-2" />
              Back to Admin
            </Button>
          </Link>
          <div>
            <h1 className="text-3xl font-bold text-foreground flex items-center gap-2">
              <MapPin className="h-8 w-8 text-blue-500" />
              Coverage Management
            </h1>
            <p className="text-sm text-muted-foreground">
              Manage network coverage data, exclusion zones, and data sources
            </p>
          </div>
        </div>

        <div className="mb-8">
          <NetworkCoverageOverview />
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="upload" className="flex items-center gap-2">
              <Upload className="h-4 w-4" />
              Bulk Upload
            </TabsTrigger>
            <TabsTrigger value="ran" className="flex items-center gap-2">
              <Signal className="h-4 w-4" />
              RAN Exclusions
            </TabsTrigger>
            <TabsTrigger value="reporting" className="flex items-center gap-2">
              <FileJson className="h-4 w-4" />
              Reporting
            </TabsTrigger>
            <TabsTrigger value="sources" className="flex items-center gap-2">
              <Database className="h-4 w-4" />
              Data Sources
            </TabsTrigger>
            <TabsTrigger value="logs" className="flex items-center gap-2">
              <Clock className="h-4 w-4" />
              Update History
            </TabsTrigger>
            <TabsTrigger value="home-internet" className="flex items-center gap-2">
              <Wifi className="h-4 w-4" />
              Home Internet
            </TabsTrigger>
            <TabsTrigger value="restricted" className="flex items-center gap-2" data-testid="tab-restricted-destinations">
              <Ban className="h-4 w-4" />
              Restricted Destinations
            </TabsTrigger>
          </TabsList>

          <TabsContent value="upload">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Upload className="h-5 w-5" />
                  Bulk Exclusion Zone Upload
                </CardTitle>
                <CardDescription>
                  Upload dead zones and exclusion areas in bulk via JSON. Each zone will be converted to H3 hexagons for precise mapping.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <Alert>
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>
                    <strong>JSON Format:</strong> Provide an array of zones with latitude, longitude, and optional radius (in meters).
                    <pre className="mt-2 p-2 bg-muted rounded text-xs overflow-x-auto">
{`[
  { "latitude": 37.7749, "longitude": -122.4194, "radius": 100, "reason": "No coverage reported" },
  { "latitude": 34.0522, "longitude": -118.2437, "reason": "Dead zone confirmed" }
]`}
                    </pre>
                  </AlertDescription>
                </Alert>

                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <Label>Country Code</Label>
                    <Select value={uploadCountry} onValueChange={setUploadCountry}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="US">United States (US)</SelectItem>
                        <SelectItem value="MX">Mexico (MX)</SelectItem>
                        <SelectItem value="CA">Canada (CA)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>Coverage Status</Label>
                    <Select value={uploadStatus} onValueChange={(v: any) => setUploadStatus(v)}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="dead_zone">Dead Zone (No Coverage)</SelectItem>
                        <SelectItem value="partial">Partial Coverage</SelectItem>
                        <SelectItem value="unverified">Unverified</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <Label>Exclusion Category</Label>
                    <Select value={uploadCategory || "auto"} onValueChange={(v) => {
                      if (v === "auto") {
                        setUploadCategory("");
                      } else {
                        setUploadCategory(v as keyof typeof CATEGORY_META);
                        // Sync the legacy zone-type toggle so the form stays consistent.
                        if (v === "temporary_outage") setUploadIsPermanent(false);
                        if (v === "no_coverage" || v === "brand_excluded") setUploadIsPermanent(true);
                      }
                    }}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">Auto (derive from status)</SelectItem>
                        {Object.entries(CATEGORY_META).map(([k, m]) => (
                          <SelectItem key={k} value={k}>{m.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {uploadCategory && (
                      <p className="text-[11px] text-muted-foreground mt-1">{CATEGORY_META[uploadCategory].help}</p>
                    )}
                  </div>
                  <div>
                    <Label>Brand scope (optional)</Label>
                    <Select value={uploadBrandId || "global"} onValueChange={(v) => setUploadBrandId(v === "global" ? "" : v)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="global">All brands (global)</SelectItem>
                        {brands.map((b) => <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-3">
                  <div>
                    <Label>Zone Type</Label>
                    <Select value={uploadIsPermanent ? "permanent" : "temporary"} onValueChange={(v) => setUploadIsPermanent(v === "permanent")}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="permanent">Permanent</SelectItem>
                        <SelectItem value="temporary">Temporary Outage</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {!uploadIsPermanent && (
                    <>
                      <div>
                        <Label>Outage starts</Label>
                        <Input
                          type="datetime-local"
                          value={uploadStartsAt}
                          onChange={(e) => setUploadStartsAt(e.target.value)}
                        />
                      </div>
                      <div>
                        <Label>Outage ends</Label>
                        <Input
                          type="datetime-local"
                          value={uploadExpiresAt}
                          onChange={(e) => setUploadExpiresAt(e.target.value)}
                          min={new Date().toISOString().slice(0, 16)}
                        />
                      </div>
                    </>
                  )}
                </div>

                <div>
                  <Label>JSON Data</Label>
                  <Textarea
                    value={bulkUploadData}
                    onChange={(e) => setBulkUploadData(e.target.value)}
                    placeholder="Paste your JSON data here..."
                    className="font-mono text-sm min-h-[200px]"
                  />
                </div>

                <Button 
                  onClick={handleBulkUpload}
                  disabled={bulkUploadMutation.isPending || !bulkUploadData.trim()}
                  className="w-full"
                >
                  {bulkUploadMutation.isPending ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Processing...
                    </>
                  ) : (
                    <>
                      <Upload className="h-4 w-4 mr-2" />
                      Upload Exclusion Zones
                    </>
                  )}
                </Button>
              </CardContent>
            </Card>

            <div className="mt-6 grid gap-6">
              <CsvUploadCard brands={brands} />
              <SingleAddPointForm brands={brands} />
            </div>
          </TabsContent>

          <TabsContent value="ran">
            <RanExclusionsTab
              brands={brands}
              initialBrandId={initialBrandId}
              onOpenDetail={(kind, id) => setDrawer({ kind, id })}
            />
          </TabsContent>

          <TabsContent value="reporting">
            <ReportingTab
              brands={brands}
              initialBrandId={initialBrandId}
              onOpenDetail={(kind, id) => setDrawer({ kind, id })}
            />
          </TabsContent>

          <TabsContent value="sources">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Database className="h-5 w-5" />
                    Coverage Data Sources
                  </CardTitle>
                  <CardDescription>
                    Configure external data sources for automated coverage updates
                  </CardDescription>
                </div>
                <Button onClick={() => setShowAddSource(true)}>
                  <Plus className="h-4 w-4 mr-2" />
                  Add Source
                </Button>
              </CardHeader>
              <CardContent>
                {sourcesLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                  </div>
                ) : dataSources.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <Database className="h-12 w-12 mx-auto mb-4 opacity-20" />
                    <p>No data sources configured yet</p>
                    <p className="text-sm">Add a data source to enable automated coverage updates</p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Name</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Last Sync</TableHead>
                        <TableHead>Frequency</TableHead>
                        <TableHead>Actions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {dataSources.map((source) => (
                        <TableRow key={source.id}>
                          <TableCell className="font-medium">{source.name}</TableCell>
                          <TableCell>
                            <Badge variant="outline">{source.sourceType}</Badge>
                          </TableCell>
                          <TableCell>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => toggleSourceMutation.mutate({ id: source.id, isActive: !source.isActive })}
                              disabled={toggleSourceMutation.isPending}
                            >
                              {source.isActive ? (
                                <Badge className="bg-green-100 text-green-700 cursor-pointer">Active</Badge>
                              ) : (
                                <Badge variant="secondary" className="cursor-pointer">Inactive</Badge>
                              )}
                            </Button>
                          </TableCell>
                          <TableCell>
                            {source.lastSyncAt ? format(new Date(source.lastSyncAt), "PPp") : "Never"}
                          </TableCell>
                          <TableCell>{source.syncFrequencyMinutes} min</TableCell>
                          <TableCell className="flex gap-1">
                            <Button 
                              variant="ghost" 
                              size="sm"
                              onClick={() => syncSourceMutation.mutate(source.id)}
                              disabled={syncSourceMutation.isPending}
                              title="Sync Now"
                            >
                              <RefreshCw className={`h-4 w-4 ${syncSourceMutation.isPending ? 'animate-spin' : ''}`} />
                            </Button>
                            <Button 
                              variant="ghost" 
                              size="sm"
                              onClick={() => deleteSourceMutation.mutate(source.id)}
                              disabled={deleteSourceMutation.isPending}
                              className="text-red-500 hover:text-red-700"
                              title="Delete"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="logs">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Clock className="h-5 w-5" />
                  Coverage Update History
                </CardTitle>
                <CardDescription>
                  Recent coverage data updates and modifications
                </CardDescription>
              </CardHeader>
              <CardContent>
                {logsLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                  </div>
                ) : updateLogs.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <Clock className="h-12 w-12 mx-auto mb-4 opacity-20" />
                    <p>No update history yet</p>
                    <p className="text-sm">Coverage updates will appear here</p>
                  </div>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Action</TableHead>
                        <TableHead>Hexagons Affected</TableHead>
                        <TableHead>Source</TableHead>
                        <TableHead>Date</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {updateLogs.map((log) => (
                        <TableRow key={log.id}>
                          <TableCell>
                            <Badge variant="outline">{log.action}</Badge>
                          </TableCell>
                          <TableCell>{log.hexagonsAffected}</TableCell>
                          <TableCell>
                            {log.summary?.source || log.summary?.triggeredBy || "-"}
                          </TableCell>
                          <TableCell>{format(new Date(log.createdAt), "PPp")}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </TabsContent>
          <TabsContent value="home-internet">
            <BroadbandCoverageTab />
          </TabsContent>
          <TabsContent value="restricted">
            <RestrictedDestinationsManager />
          </TabsContent>
        </Tabs>

        <ExclusionDetailDrawer
          kind={drawer.kind}
          id={drawer.id}
          onClose={() => setDrawer({ kind: null, id: null })}
        />

        <Dialog open={showAddSource} onOpenChange={setShowAddSource}>
          <DialogContent className="sm:max-w-[425px] w-[95vw] max-h-[90vh] overflow-y-auto p-4 sm:p-6 z-[1001]">
            <DialogHeader>
              <DialogTitle>Add Coverage Data Source</DialogTitle>
              <DialogDescription>
                Configure a new external source for coverage data
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label>Source Name</Label>
                <Input
                  value={newSource.name}
                  onChange={(e) => setNewSource({ ...newSource, name: e.target.value })}
                  placeholder="e.g., OpenSignal API"
                />
              </div>
              <div className="space-y-2">
                <Label>Source Type</Label>
                <Select 
                  value={newSource.sourceType} 
                  onValueChange={(v) => setNewSource({ ...newSource, sourceType: v })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="api">API Endpoint</SelectItem>
                    <SelectItem value="file_upload">File Upload</SelectItem>
                    <SelectItem value="crowdsourced">Crowdsourced</SelectItem>
                    <SelectItem value="agent">Coverage Agent</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Endpoint URL (optional)</Label>
                <Input
                  value={newSource.endpoint}
                  onChange={(e) => setNewSource({ ...newSource, endpoint: e.target.value })}
                  placeholder="https://api.example.com/coverage"
                />
              </div>
              <div className="space-y-2">
                <Label>Sync Frequency (minutes)</Label>
                <Input
                  type="number"
                  value={newSource.syncFrequencyMinutes}
                  onChange={(e) => setNewSource({ ...newSource, syncFrequencyMinutes: parseInt(e.target.value) || 60 })}
                />
              </div>
            </div>
            <DialogFooter className="flex flex-col-reverse sm:flex-row gap-2">
              <Button variant="outline" onClick={() => setShowAddSource(false)} className="w-full sm:w-auto">
                Cancel
              </Button>
              <Button 
                onClick={() => createSourceMutation.mutate(newSource)}
                disabled={createSourceMutation.isPending || !newSource.name}
                className="w-full sm:w-auto"
              >
                {createSourceMutation.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Adding...
                  </>
                ) : (
                  "Add Source"
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}

// ======================================================================
// Task #231 — Broadband Coverage tab
// Admins manage the served-postal-code list that feeds the Home
// Internet availability check. CRUD + simple bulk JSON paste.
// ======================================================================
interface BroadbandArea {
  id: string;
  country: string;
  postalCode: string;
  city: string | null;
  region: string | null;
  maxDownMbps: number;
  maxUpMbps: number;
  isActive: boolean;
  notes: string | null;
}

function BroadbandCoverageTab() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const COVERAGE_KEY = ["/api/v1/admin/broadband/coverage-areas"] as const;

  const { data: areas = [], isLoading } = useQuery<BroadbandArea[]>({
    queryKey: COVERAGE_KEY,
  });

  const [newArea, setNewArea] = useState({
    country: "US",
    postalCode: "",
    city: "",
    region: "",
    maxDownMbps: 1000,
    maxUpMbps: 1000,
    isActive: true,
    notes: "",
  });
  const [bulkJson, setBulkJson] = useState("");

  const createMutation = useMutation({
    mutationFn: async (data: typeof newArea) =>
      apiRequest("POST", "/api/v1/admin/broadband/coverage-areas", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: COVERAGE_KEY });
      setNewArea({ ...newArea, postalCode: "", city: "", region: "", notes: "" });
      toast({ title: "Coverage added" });
    },
    onError: (e: any) =>
      toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) =>
      apiRequest("DELETE", `/api/v1/admin/broadband/coverage-areas/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: COVERAGE_KEY });
      toast({ title: "Coverage removed" });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest("PATCH", `/api/v1/admin/broadband/coverage-areas/${id}`, { isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: COVERAGE_KEY }),
  });

  const bulkMutation = useMutation({
    mutationFn: async (areas: any[]) =>
      apiRequest("POST", "/api/v1/admin/broadband/coverage-areas/bulk", { areas }),
    onSuccess: (res: any) => {
      res.json().then((r: any) => {
        toast({ title: "Bulk upload complete", description: `Inserted ${r.inserted} rows` });
      });
      queryClient.invalidateQueries({ queryKey: COVERAGE_KEY });
      setBulkJson("");
    },
    onError: (e: any) =>
      toast({ title: "Bulk upload failed", description: e.message, variant: "destructive" }),
  });

  const handleBulk = () => {
    try {
      const parsed = JSON.parse(bulkJson);
      const arr = Array.isArray(parsed) ? parsed : parsed.areas || [];
      const cleaned = arr
        .filter((r: any) => r && typeof r.postalCode === "string" && r.postalCode.trim())
        .map((r: any) => ({
          country: r.country || "US",
          postalCode: String(r.postalCode).trim(),
          city: r.city ?? null,
          region: r.region ?? null,
          maxDownMbps: Number.isFinite(r.maxDownMbps) ? r.maxDownMbps : 1000,
          maxUpMbps: Number.isFinite(r.maxUpMbps) ? r.maxUpMbps : 1000,
          isActive: r.isActive !== false,
          notes: r.notes ?? null,
        }));
      if (cleaned.length === 0) {
        toast({ title: "Nothing to upload", description: "No rows with a postalCode found.", variant: "destructive" });
        return;
      }
      bulkMutation.mutate(cleaned);
    } catch {
      toast({ title: "Parse error", description: "Invalid JSON", variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Wifi className="h-5 w-5" /> Add a served postal code
          </CardTitle>
          <CardDescription>
            Each row marks a postal code as served by Home Internet. The
            availability check returns "Available" with the speed caps you
            specify here.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3">
          <div>
            <Label>Country</Label>
            <Select value={newArea.country} onValueChange={(v) => setNewArea({ ...newArea, country: v })}>
              <SelectTrigger data-testid="select-bb-country"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="US">US</SelectItem>
                <SelectItem value="CA">CA</SelectItem>
                <SelectItem value="MX">MX</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Postal code</Label>
            <Input
              value={newArea.postalCode}
              onChange={(e) => setNewArea({ ...newArea, postalCode: e.target.value })}
              placeholder="94105"
              data-testid="input-bb-postal"
            />
          </div>
          <div>
            <Label>City</Label>
            <Input
              value={newArea.city}
              onChange={(e) => setNewArea({ ...newArea, city: e.target.value })}
              placeholder="San Francisco"
              data-testid="input-bb-city"
            />
          </div>
          <div>
            <Label>Region / state</Label>
            <Input
              value={newArea.region}
              onChange={(e) => setNewArea({ ...newArea, region: e.target.value })}
              placeholder="CA"
            />
          </div>
          <div>
            <Label>Max down (Mbps)</Label>
            <Input
              type="number"
              value={newArea.maxDownMbps}
              onChange={(e) => setNewArea({ ...newArea, maxDownMbps: parseInt(e.target.value) || 0 })}
              data-testid="input-bb-down"
            />
          </div>
          <div>
            <Label>Max up (Mbps)</Label>
            <Input
              type="number"
              value={newArea.maxUpMbps}
              onChange={(e) => setNewArea({ ...newArea, maxUpMbps: parseInt(e.target.value) || 0 })}
              data-testid="input-bb-up"
            />
          </div>
          <div className="md:col-span-3">
            <Label>Notes (optional)</Label>
            <Input
              value={newArea.notes}
              onChange={(e) => setNewArea({ ...newArea, notes: e.target.value })}
            />
          </div>
          <div className="md:col-span-3">
            <Button
              onClick={() => createMutation.mutate(newArea)}
              disabled={!newArea.postalCode.trim() || createMutation.isPending}
              data-testid="button-add-bb-coverage"
            >
              {createMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Plus className="h-4 w-4 mr-2" />}
              Add coverage
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Upload className="h-5 w-5" /> Bulk upload (JSON)
          </CardTitle>
          <CardDescription>
            Paste an array of {"{ country, postalCode, city, region, maxDownMbps, maxUpMbps }"} objects.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Textarea
            value={bulkJson}
            onChange={(e) => setBulkJson(e.target.value)}
            placeholder='[{"country":"US","postalCode":"94105","city":"San Francisco","maxDownMbps":1000,"maxUpMbps":500}]'
            className="font-mono text-sm min-h-[160px]"
            data-testid="textarea-bb-bulk"
          />
          <Button
            onClick={handleBulk}
            disabled={!bulkJson.trim() || bulkMutation.isPending}
            data-testid="button-bb-bulk-upload"
          >
            {bulkMutation.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />}
            Upload coverage rows
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Served areas ({areas.length})</CardTitle>
          <CardDescription>
            When this list is empty the system falls back to the deterministic
            stub so demos keep working. Once you add any row, only matching
            postal codes are reported as available.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          ) : areas.length === 0 ? (
            <div className="text-sm text-muted-foreground py-6 text-center">No coverage areas yet.</div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Postal</TableHead>
                  <TableHead>Country</TableHead>
                  <TableHead>City</TableHead>
                  <TableHead>Speeds</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {areas.map((a) => (
                  <TableRow key={a.id} data-testid={`row-bb-coverage-${a.id}`}>
                    <TableCell className="font-mono">{a.postalCode}</TableCell>
                    <TableCell>{a.country}</TableCell>
                    <TableCell>{[a.city, a.region].filter(Boolean).join(", ") || "—"}</TableCell>
                    <TableCell>{a.maxDownMbps} / {a.maxUpMbps} Mbps</TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => toggleMutation.mutate({ id: a.id, isActive: !a.isActive })}
                      >
                        {a.isActive ? (
                          <Badge className="bg-green-100 text-green-700">Active</Badge>
                        ) : (
                          <Badge variant="secondary">Inactive</Badge>
                        )}
                      </Button>
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-red-500"
                        onClick={() => deleteMutation.mutate(a.id)}
                        data-testid={`button-delete-bb-coverage-${a.id}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
