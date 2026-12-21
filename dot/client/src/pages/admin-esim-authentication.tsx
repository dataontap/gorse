import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Link } from "wouter";
import {
  ArrowLeft, Shield, Key, Activity, Settings, TestTube, RefreshCw,
  CheckCircle2, XCircle, AlertTriangle, Clock, Users, ChevronDown,
  ChevronRight, Copy, MapPin, Eye, EyeOff,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

interface Brand {
  id: string;
  name: string;
  status: string;
}

interface EsimAuthKey {
  id: string;
  brandId: string;
  userId: string;
  keyType: string;
  publicKey: string;
  algorithm: string;
  isActive: boolean;
  rotationDueDate: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface EsimAuthTransaction {
  id: string;
  brandId: string;
  userId: string;
  status: string;
  deviceInfo: any;
  appJws: string | null;
  appletJws: string | null;
  combinedJws: string | null;
  nonce: string | null;
  otaCommands: any;
  locationData: any;
  createdAt: string;
  completedAt: string | null;
}

interface Stats {
  totalTransactions: number;
  successRate: number;
  activeUsers: number;
  activeKeys: number;
  keysNeedingRotation: number;
  recentActivity: EsimAuthTransaction[];
}

interface Config {
  brandId: string;
  enabled: boolean;
  supportedAlgorithms: string[];
  keyRotationDays: number;
  nonceTtlSeconds: number;
}

function DashboardTab({ brandId }: { brandId: string }) {
  const { data: stats, isLoading } = useQuery<Stats>({
    queryKey: ["/api/admin/esim-auth/stats", brandId],
    enabled: !!brandId,
  });

  if (isLoading) return <div className="flex justify-center py-12"><RefreshCw className="h-8 w-8 animate-spin text-primary" /></div>;

  if (!stats) return <div className="text-center py-12 text-muted-foreground">Select a brand to view statistics</div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Card className="p-4">
          <div className="flex items-center gap-2 mb-1">
            <Activity className="h-4 w-4 text-blue-500" />
            <span className="text-sm text-muted-foreground">Total Transactions</span>
          </div>
          <div className="text-2xl font-bold">{stats.totalTransactions}</div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center gap-2 mb-1">
            <CheckCircle2 className="h-4 w-4 text-green-500" />
            <span className="text-sm text-muted-foreground">Success Rate</span>
          </div>
          <div className="text-2xl font-bold">{stats.successRate}%</div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center gap-2 mb-1">
            <Users className="h-4 w-4 text-purple-500" />
            <span className="text-sm text-muted-foreground">Active Users</span>
          </div>
          <div className="text-2xl font-bold">{stats.activeUsers}</div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center gap-2 mb-1">
            <Key className="h-4 w-4 text-amber-500" />
            <span className="text-sm text-muted-foreground">Active Keys</span>
          </div>
          <div className="text-2xl font-bold">{stats.activeKeys}</div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center gap-2 mb-1">
            <AlertTriangle className="h-4 w-4 text-red-500" />
            <span className="text-sm text-muted-foreground">Keys Need Rotation</span>
          </div>
          <div className="text-2xl font-bold">{stats.keysNeedingRotation}</div>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Recent Activity</CardTitle>
        </CardHeader>
        <CardContent>
          {stats.recentActivity.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">No recent activity</div>
          ) : (
            <div className="space-y-3">
              {stats.recentActivity.map((tx) => (
                <div key={tx.id} className="flex items-center justify-between p-3 rounded-lg bg-muted/50">
                  <div className="flex items-center gap-3">
                    <StatusBadge status={tx.status} />
                    <div>
                      <span className="font-medium">{tx.userId}</span>
                      <span className="text-sm text-muted-foreground ml-2">
                        {new Date(tx.createdAt).toLocaleString()}
                      </span>
                    </div>
                  </div>
                  <span className="font-mono text-xs text-muted-foreground">{tx.id.slice(0, 8)}...</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const config: Record<string, { color: string; icon: any }> = {
    completed: { color: "bg-green-500/10 text-green-700 dark:text-green-400", icon: CheckCircle2 },
    failed: { color: "bg-red-500/10 text-red-700 dark:text-red-400", icon: XCircle },
    pending: { color: "bg-yellow-500/10 text-yellow-700 dark:text-yellow-400", icon: Clock },
  };
  const c = config[status] || config.pending;
  const Icon = c.icon;
  return (
    <Badge variant="outline" className={c.color}>
      <Icon className="h-3 w-3 mr-1" />
      {status}
    </Badge>
  );
}

function KeyManagementTab({ brandId }: { brandId: string }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: keys = [], isLoading } = useQuery<EsimAuthKey[]>({
    queryKey: ["/api/admin/esim-auth/keys", brandId],
    enabled: !!brandId,
  });

  const revokeMutation = useMutation({
    mutationFn: async (keyId: string) => {
      await apiRequest("POST", `/api/admin/esim-auth/keys/${keyId}/revoke`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-auth/keys", brandId] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-auth/stats", brandId] });
      toast({ title: "Key Revoked", description: "The key has been revoked successfully" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to revoke key", variant: "destructive" });
    },
  });

  if (isLoading) return <div className="flex justify-center py-12"><RefreshCw className="h-8 w-8 animate-spin text-primary" /></div>;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Registered Public Keys</CardTitle>
        <CardDescription>{keys.length} keys registered</CardDescription>
      </CardHeader>
      <CardContent>
        {keys.length === 0 ? (
          <div className="text-center py-8 text-muted-foreground">No keys registered yet. Use the Demo tab to register test keys.</div>
        ) : (
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full">
              <thead className="bg-muted/50">
                <tr>
                  <th className="p-3 text-left">User</th>
                  <th className="p-3 text-left">Type</th>
                  <th className="p-3 text-left">Algorithm</th>
                  <th className="p-3 text-left">Status</th>
                  <th className="p-3 text-left">Rotation Due</th>
                  <th className="p-3 text-left">Created</th>
                  <th className="p-3 text-left">Actions</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => (
                  <tr key={key.id} className="border-t hover:bg-muted/30">
                    <td className="p-3 font-medium">{key.userId}</td>
                    <td className="p-3">
                      <Badge variant="outline" className={key.keyType === "app" ? "text-blue-600" : "text-purple-600"}>
                        {key.keyType}
                      </Badge>
                    </td>
                    <td className="p-3 font-mono text-sm">{key.algorithm}</td>
                    <td className="p-3">
                      {key.isActive ? (
                        <Badge className="bg-green-500/10 text-green-700 dark:text-green-400" variant="outline">Active</Badge>
                      ) : (
                        <Badge className="bg-red-500/10 text-red-700 dark:text-red-400" variant="outline">Revoked</Badge>
                      )}
                    </td>
                    <td className="p-3 text-sm">
                      {key.rotationDueDate ? (
                        <span className={new Date(key.rotationDueDate) < new Date() ? "text-red-500 font-medium" : ""}>
                          {new Date(key.rotationDueDate).toLocaleDateString()}
                        </span>
                      ) : "—"}
                    </td>
                    <td className="p-3 text-sm text-muted-foreground">
                      {new Date(key.createdAt).toLocaleDateString()}
                    </td>
                    <td className="p-3">
                      {key.isActive && (
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => revokeMutation.mutate(key.id)}
                          disabled={revokeMutation.isPending}
                        >
                          Revoke
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function LeafletMap({ lat, lon, txId }: { lat: number; lon: number; txId: string }) {
  const mapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!mapRef.current) return;

    let map: any;
    const loadLeaflet = async () => {
      const L = await import("leaflet");
      await import("leaflet/dist/leaflet.css");

      if (!mapRef.current) return;
      map = L.map(mapRef.current).setView([lat, lon], 14);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '&copy; OpenStreetMap contributors',
      }).addTo(map);

      const icon = L.icon({
        iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
        iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
        shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
        iconSize: [25, 41],
        iconAnchor: [12, 41],
        popupAnchor: [1, -34],
      });

      L.marker([lat, lon], { icon })
        .addTo(map)
        .bindPopup(`<b>Transaction</b><br/>${txId.slice(0, 12)}...<br/>Lat: ${lat.toFixed(4)}, Lon: ${lon.toFixed(4)}`)
        .openPopup();
    };

    loadLeaflet();

    return () => {
      if (map) map.remove();
    };
  }, [lat, lon, txId]);

  return <div ref={mapRef} className="rounded-lg overflow-hidden border" style={{ height: 300 }} />;
}

function TransactionsTab({ brandId }: { brandId: string }) {
  const [filters, setFilters] = useState({ userId: "", status: "all", startDate: "", endDate: "" });
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [mapDialog, setMapDialog] = useState<{ lat: number; lon: number; txId: string } | null>(null);

  const buildUrl = () => {
    const params = new URLSearchParams();
    if (filters.userId) params.set("userId", filters.userId);
    if (filters.status !== "all") params.set("status", filters.status);
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    const qs = params.toString();
    return `/api/admin/esim-auth/transactions/${brandId}${qs ? `?${qs}` : ""}`;
  };

  const { data, isLoading } = useQuery<{ total: number; transactions: EsimAuthTransaction[] }>({
    queryKey: ["/api/admin/esim-auth/transactions", brandId, filters],
    queryFn: async () => {
      const res = await fetch(buildUrl(), { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch transactions");
      return res.json();
    },
    enabled: !!brandId,
  });

  const transactions = data?.transactions || [];

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <div className="space-y-1">
            <Label className="text-xs">User ID</Label>
            <Input
              placeholder="Filter by user..."
              value={filters.userId}
              onChange={(e) => setFilters(f => ({ ...f, userId: e.target.value }))}
              className="w-48"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Status</Label>
            <Select value={filters.status} onValueChange={(v) => setFilters(f => ({ ...f, status: v }))}>
              <SelectTrigger className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Start Date</Label>
            <Input
              type="date"
              value={filters.startDate}
              onChange={(e) => setFilters(f => ({ ...f, startDate: e.target.value }))}
              className="w-40"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">End Date</Label>
            <Input
              type="date"
              value={filters.endDate}
              onChange={(e) => setFilters(f => ({ ...f, endDate: e.target.value }))}
              className="w-40"
            />
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Transactions / Audit Log</CardTitle>
          <CardDescription>{data?.total || 0} total transactions</CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="flex justify-center py-12"><RefreshCw className="h-8 w-8 animate-spin text-primary" /></div>
          ) : transactions.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">No transactions found</div>
          ) : (
            <div className="space-y-2">
              {transactions.map((tx) => (
                <div key={tx.id} className="border rounded-lg">
                  <div
                    className="flex items-center justify-between p-3 cursor-pointer hover:bg-muted/30"
                    onClick={() => setExpandedRow(expandedRow === tx.id ? null : tx.id)}
                  >
                    <div className="flex items-center gap-3">
                      {expandedRow === tx.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      <StatusBadge status={tx.status} />
                      <span className="font-medium">{tx.userId}</span>
                      <span className="font-mono text-xs text-muted-foreground flex items-center gap-1">
                        {tx.id.slice(0, 12)}...
                        <Copy
                          className="h-3 w-3 cursor-pointer hover:text-primary"
                          onClick={(e) => { e.stopPropagation(); copyToClipboard(tx.id); }}
                        />
                      </span>
                    </div>
                    <div className="flex items-center gap-4 text-sm text-muted-foreground">
                      {tx.deviceInfo?.imei && <span>IMEI: {tx.deviceInfo.imei}</span>}
                      <span>{new Date(tx.createdAt).toLocaleString()}</span>
                    </div>
                  </div>

                  {expandedRow === tx.id && (
                    <div className="border-t p-4 bg-muted/20 space-y-4">
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div>
                          <Label className="text-xs text-muted-foreground">Device Info</Label>
                          <div className="mt-1 text-sm space-y-1">
                            <div>IMEI: <span className="font-mono">{tx.deviceInfo?.imei || "—"}</span></div>
                            <div>MSISDN: <span className="font-mono">{tx.deviceInfo?.msisdn || "—"}</span></div>
                            <div>ICCID: <span className="font-mono">{tx.deviceInfo?.iccid || "—"}</span></div>
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground">Timing</Label>
                          <div className="mt-1 text-sm space-y-1">
                            <div>Created: {new Date(tx.createdAt).toLocaleString()}</div>
                            <div>Completed: {tx.completedAt ? new Date(tx.completedAt).toLocaleString() : "—"}</div>
                            <div>Nonce: <span className="font-mono text-xs">{tx.nonce?.slice(0, 16) || "—"}...</span></div>
                          </div>
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground">Location</Label>
                          <div className="mt-1 text-sm space-y-1">
                            {tx.locationData ? (
                              <>
                                <div>Lat: {tx.locationData.lat}, Lon: {tx.locationData.lon}</div>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="mt-1"
                                  onClick={() => setMapDialog({ lat: tx.locationData.lat, lon: tx.locationData.lon, txId: tx.id })}
                                >
                                  <MapPin className="h-3 w-3 mr-1" />
                                  View on Map
                                </Button>
                              </>
                            ) : tx.deviceInfo?.location ? (
                              <>
                                <div>Lat: {tx.deviceInfo.location.lat}, Lon: {tx.deviceInfo.location.lon}</div>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="mt-1"
                                  onClick={() => setMapDialog({ lat: tx.deviceInfo.location.lat, lon: tx.deviceInfo.location.lon, txId: tx.id })}
                                >
                                  <MapPin className="h-3 w-3 mr-1" />
                                  View on Map
                                </Button>
                              </>
                            ) : (
                              <div className="text-muted-foreground">No location data</div>
                            )}
                          </div>
                        </div>
                      </div>

                      {(tx.appJws || tx.appletJws) && (
                        <div>
                          <Label className="text-xs text-muted-foreground">JWS Tokens</Label>
                          <div className="mt-1 space-y-2">
                            {tx.appJws && (
                              <div>
                                <span className="text-xs font-medium">App JWS:</span>
                                <div className="font-mono text-xs bg-muted p-2 rounded mt-1 break-all max-h-20 overflow-auto">
                                  {tx.appJws}
                                </div>
                              </div>
                            )}
                            {tx.appletJws && (
                              <div>
                                <span className="text-xs font-medium">Applet JWS:</span>
                                <div className="font-mono text-xs bg-muted p-2 rounded mt-1 break-all max-h-20 overflow-auto">
                                  {tx.appletJws}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      {tx.otaCommands && Array.isArray(tx.otaCommands) && tx.otaCommands.length > 0 && (
                        <div>
                          <Label className="text-xs text-muted-foreground">OTA Commands</Label>
                          <div className="mt-1 space-y-1">
                            {tx.otaCommands.map((cmd: any, i: number) => (
                              <div key={i} className="flex items-center gap-2 text-xs font-mono bg-muted p-2 rounded">
                                <Badge variant="outline" className="text-xs">{cmd.command_type}</Badge>
                                <span className="truncate">{cmd.apdu}</span>
                                <Badge className={cmd.status === "success" ? "bg-green-500/10 text-green-700" : "bg-red-500/10 text-red-700"} variant="outline">
                                  {cmd.status}
                                </Badge>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!mapDialog} onOpenChange={() => setMapDialog(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MapPin className="h-5 w-5" />
              Transaction Location
            </DialogTitle>
          </DialogHeader>
          {mapDialog && (
            <div className="space-y-3">
              <div className="text-sm">
                <span className="font-medium">Transaction:</span> <span className="font-mono">{mapDialog.txId.slice(0, 12)}...</span>
              </div>
              <div className="text-sm">
                <span className="font-medium">Coordinates:</span> {mapDialog.lat.toFixed(4)}, {mapDialog.lon.toFixed(4)}
              </div>
              <LeafletMap lat={mapDialog.lat} lon={mapDialog.lon} txId={mapDialog.txId} />
              <a
                href={`https://www.openstreetmap.org/?mlat=${mapDialog.lat}&mlon=${mapDialog.lon}#map=15/${mapDialog.lat}/${mapDialog.lon}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-primary hover:underline"
              >
                Open in OpenStreetMap →
              </a>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ConfigurationTab({ brandId }: { brandId: string }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: config, isLoading } = useQuery<Config>({
    queryKey: ["/api/admin/esim-auth/config", brandId],
    enabled: !!brandId,
  });

  const [localConfig, setLocalConfig] = useState<Config | null>(null);
  const [prevBrandId, setPrevBrandId] = useState(brandId);
  if (prevBrandId !== brandId) {
    setPrevBrandId(brandId);
    setLocalConfig(null);
  }
  const activeConfig = localConfig || config;

  const updateMutation = useMutation({
    mutationFn: async (data: Partial<Config>) => {
      const res = await apiRequest("PUT", `/api/admin/esim-auth/config/${brandId}`, data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-auth/config", brandId] });
      setLocalConfig(null);
      toast({ title: "Configuration Saved", description: "eSIM Authentication configuration updated" });
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to save configuration", variant: "destructive" });
    },
  });

  if (isLoading) return <div className="flex justify-center py-12"><RefreshCw className="h-8 w-8 animate-spin text-primary" /></div>;

  if (!activeConfig) return null;

  const handleSave = () => {
    if (!activeConfig) return;
    updateMutation.mutate({
      enabled: activeConfig.enabled,
      supportedAlgorithms: activeConfig.supportedAlgorithms,
      keyRotationDays: activeConfig.keyRotationDays,
      nonceTtlSeconds: activeConfig.nonceTtlSeconds,
    });
  };

  const update = (changes: Partial<Config>) => {
    setLocalConfig({ ...activeConfig, ...changes });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Brand Configuration</CardTitle>
        <CardDescription>Configure eSIM Authentication settings for this brand</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between p-4 rounded-lg border">
          <div>
            <Label className="text-base font-medium">Enable eSIM Authentication</Label>
            <p className="text-sm text-muted-foreground">Allow this brand to use eSIM authentication</p>
          </div>
          <Switch
            checked={activeConfig.enabled}
            onCheckedChange={(checked) => update({ enabled: checked })}
          />
        </div>

        <div className="space-y-3">
          <Label className="text-base font-medium">Supported Algorithms</Label>
          <div className="flex gap-4">
            {["EdDSA", "ES256"].map((alg) => (
              <label key={alg} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeConfig.supportedAlgorithms.includes(alg)}
                  onChange={(e) => {
                    const newAlgs = e.target.checked
                      ? [...activeConfig.supportedAlgorithms, alg]
                      : activeConfig.supportedAlgorithms.filter((a: string) => a !== alg);
                    update({ supportedAlgorithms: newAlgs });
                  }}
                  className="rounded"
                />
                <span className="font-mono text-sm">{alg}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <Label>Key Rotation Period (days)</Label>
            <Input
              type="number"
              min={1}
              max={365}
              value={activeConfig.keyRotationDays}
              onChange={(e) => update({ keyRotationDays: parseInt(e.target.value) || 90 })}
            />
            <p className="text-xs text-muted-foreground">Public keys will need rotation after this period</p>
          </div>
          <div className="space-y-2">
            <Label>Nonce Expiry Window (seconds)</Label>
            <Input
              type="number"
              min={30}
              max={3600}
              value={activeConfig.nonceTtlSeconds}
              onChange={(e) => update({ nonceTtlSeconds: parseInt(e.target.value) || 300 })}
            />
            <p className="text-xs text-muted-foreground">Nonces expire after this duration to prevent replay attacks</p>
          </div>
        </div>

        <Button onClick={handleSave} disabled={updateMutation.isPending}>
          {updateMutation.isPending && <RefreshCw className="h-4 w-4 mr-2 animate-spin" />}
          Save Configuration
        </Button>
      </CardContent>
    </Card>
  );
}

function DemoTab({ brandId }: { brandId: string }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [algorithm, setAlgorithm] = useState<"EdDSA" | "ES256">("EdDSA");
  const [keyPair, setKeyPair] = useState<any>(null);
  const [jwsToken, setJwsToken] = useState<string | null>(null);
  const [authResult, setAuthResult] = useState<any>(null);
  const [demoUserId, setDemoUserId] = useState("demo-user-001");
  const [showPrivateKey, setShowPrivateKey] = useState(false);
  const [demoNonce, setDemoNonce] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSigning, setIsSigning] = useState(false);
  const [isAuthenticating, setIsAuthenticating] = useState(false);

  const handleGenerateKeyPair = async () => {
    setIsGenerating(true);
    try {
      const res = await apiRequest("POST", "/api/admin/esim-auth/demo/generate-keypair", { algorithm });
      const data = await res.json();
      setKeyPair(data);
      setJwsToken(null);
      setAuthResult(null);
      toast({ title: "Key Pair Generated", description: `${algorithm} key pair generated successfully` });
    } catch {
      toast({ title: "Error", description: "Failed to generate key pair", variant: "destructive" });
    }
    setIsGenerating(false);
  };

  const handleRegisterKey = async () => {
    if (!keyPair) return;
    try {
      await apiRequest("POST", "/api/admin/esim-auth/keys/register", {
        brandId,
        userId: demoUserId,
        keyType: "app",
        publicKey: keyPair.publicKey,
        algorithm,
        iccid: "8952140061901765724F",
        msisdn: "+14165551234",
        imei: "123456789012345",
      });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-auth/keys", brandId] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-auth/stats", brandId] });
      toast({ title: "Key Registered", description: "Demo app public key registered successfully" });
    } catch (err: any) {
      const msg = err?.message || "Failed to register key";
      toast({ title: "Error", description: msg.includes("not enabled") ? "Enable eSIM Authentication for this brand in the Configuration tab first" : msg, variant: "destructive" });
    }
  };

  const handleSignJws = async () => {
    if (!keyPair) return;
    setIsSigning(true);
    try {
      const nonceRes = await apiRequest("POST", "/api/admin/esim-auth/nonce/generate", {
        brandId,
        userId: demoUserId,
      });
      const nonceData = await nonceRes.json();

      const res = await apiRequest("POST", "/api/admin/esim-auth/demo/sign-jws", {
        privateKey: keyPair.privateKey,
        algorithm,
        userId: demoUserId,
        nonce: nonceData.nonce,
        imei: "123456789012345",
        phoneNumber: "+14165551234",
        iccid: "8952140061901765724F",
        location: { lat: 45.5017, lon: -73.5673 },
      });
      const data = await res.json();
      setJwsToken(data.jwsToken);
      setDemoNonce(nonceData.nonce);
      toast({ title: "JWS Token Created", description: `Token signed with server-issued nonce (expires in ${nonceData.expiresIn}s)` });
    } catch {
      toast({ title: "Error", description: "Failed to sign JWS", variant: "destructive" });
    }
    setIsSigning(false);
  };

  const handleAuthenticate = async () => {
    if (!jwsToken || !demoNonce) return;
    setIsAuthenticating(true);
    try {
      const res = await apiRequest("POST", "/api/admin/esim-auth/auth/initiate", {
        brandId,
        userId: demoUserId,
        appJws: jwsToken,
        nonce: demoNonce,
        location: { lat: 45.5017, lon: -73.5673 },
      });
      const data = await res.json();
      setAuthResult(data);
      queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-auth/transactions", brandId] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/esim-auth/stats", brandId] });
      toast({
        title: data.status === "completed" ? "Authentication Successful" : "Authentication Result",
        description: `Status: ${data.status}`,
      });
    } catch {
      toast({ title: "Error", description: "Authentication failed", variant: "destructive" });
    }
    setIsAuthenticating(false);
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TestTube className="h-5 w-5" />
            Demo & Testing Panel
          </CardTitle>
          <CardDescription>
            Test the full eSIM authentication flow: generate keys, register, sign JWS, and authenticate
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Demo User ID</Label>
              <Input value={demoUserId} onChange={(e) => setDemoUserId(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Algorithm</Label>
              <Select value={algorithm} onValueChange={(v: "EdDSA" | "ES256") => setAlgorithm(v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="EdDSA">EdDSA (Ed25519)</SelectItem>
                  <SelectItem value="ES256">ES256 (ECDSA P-256)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex items-center justify-center w-8 h-8 rounded-full bg-blue-500/10 text-blue-600 font-bold text-sm">1</div>
              <h3 className="font-medium">Generate Key Pair</h3>
            </div>
            <Button onClick={handleGenerateKeyPair} disabled={isGenerating}>
              {isGenerating && <RefreshCw className="h-4 w-4 mr-2 animate-spin" />}
              <Key className="h-4 w-4 mr-2" />
              Generate {algorithm} Key Pair
            </Button>
            {keyPair && (
              <div className="space-y-2">
                <div>
                  <Label className="text-xs">Public Key</Label>
                  <Textarea value={keyPair.publicKey} readOnly className="font-mono text-xs h-24" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <Label className="text-xs">Private Key</Label>
                    <Button size="sm" variant="ghost" className="h-5 px-1" onClick={() => setShowPrivateKey(!showPrivateKey)}>
                      {showPrivateKey ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                    </Button>
                  </div>
                  {showPrivateKey ? (
                    <Textarea value={keyPair.privateKey} readOnly className="font-mono text-xs h-24" />
                  ) : (
                    <div className="text-xs text-muted-foreground bg-muted p-2 rounded">••••••• (click eye icon to reveal)</div>
                  )}
                </div>
              </div>
            )}
          </div>

          {keyPair && (
            <div className="space-y-4 pt-4 border-t">
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center w-8 h-8 rounded-full bg-green-500/10 text-green-600 font-bold text-sm">2</div>
                <h3 className="font-medium">Register Public Key</h3>
              </div>
              <Button onClick={handleRegisterKey} variant="outline">
                <Shield className="h-4 w-4 mr-2" />
                Register Key for {demoUserId}
              </Button>
            </div>
          )}

          {keyPair && (
            <div className="space-y-4 pt-4 border-t">
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center w-8 h-8 rounded-full bg-amber-500/10 text-amber-600 font-bold text-sm">3</div>
                <h3 className="font-medium">Sign JWS Token</h3>
              </div>
              <Button onClick={handleSignJws} disabled={isSigning} variant="outline">
                {isSigning && <RefreshCw className="h-4 w-4 mr-2 animate-spin" />}
                <Key className="h-4 w-4 mr-2" />
                Create Signed JWS Token
              </Button>
              {jwsToken && (
                <div>
                  <Label className="text-xs">JWS Token</Label>
                  <div className="font-mono text-xs bg-muted p-3 rounded break-all max-h-24 overflow-auto">{jwsToken}</div>
                </div>
              )}
            </div>
          )}

          {jwsToken && (
            <div className="space-y-4 pt-4 border-t">
              <div className="flex items-center gap-3">
                <div className="flex items-center justify-center w-8 h-8 rounded-full bg-purple-500/10 text-purple-600 font-bold text-sm">4</div>
                <h3 className="font-medium">Initiate Authentication</h3>
              </div>
              <Button onClick={handleAuthenticate} disabled={isAuthenticating || !jwsToken || !demoNonce}>
                {isAuthenticating && <RefreshCw className="h-4 w-4 mr-2 animate-spin" />}
                <Shield className="h-4 w-4 mr-2" />
                Authenticate
              </Button>
              {authResult && (
                <Card className={authResult.status === "completed" ? "border-green-500/50" : "border-red-500/50"}>
                  <CardContent className="p-4 space-y-2">
                    <div className="flex items-center gap-2">
                      {authResult.status === "completed" ? (
                        <CheckCircle2 className="h-5 w-5 text-green-500" />
                      ) : (
                        <XCircle className="h-5 w-5 text-red-500" />
                      )}
                      <span className="font-medium">Status: {authResult.status}</span>
                    </div>
                    <div className="text-sm space-y-1">
                      <div>Transaction ID: <span className="font-mono">{authResult.transactionId}</span></div>
                      <div>App Signature: <Badge variant="outline">{authResult.verification?.appSignature}</Badge></div>
                      <div>Applet Signature: <Badge variant="outline">{authResult.verification?.appletSignature}</Badge></div>
                      <div>Combined: <Badge variant="outline">{authResult.verification?.combinedVerification}</Badge></div>
                      <div>Multi-Sig Required: <Badge variant="outline">{authResult.verification?.multiSignatureRequired ? "Yes" : "No (no applet key registered)"}</Badge></div>
                      {authResult.error && <div className="text-red-500 text-xs mt-1">{authResult.error}</div>}
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function AdminEsimAuthentication() {
  const [selectedBrandId, setSelectedBrandId] = useState<string>("");

  const { data: brands = [] } = useQuery<Brand[]>({
    queryKey: ["/api/admin/esim-auth/brands"],
  });

  return (
    <div className="min-h-screen bg-muted dark:bg-background">
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="flex items-center gap-4 mb-6">
          <Link href="/admin">
            <Button variant="outline" size="icon">
              <ArrowLeft className="h-4 w-4" />
            </Button>
          </Link>
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <Shield className="h-6 w-6 text-primary" />
              eSIM Authentication
            </h1>
            <p className="text-muted-foreground">
              Multi-signature JWS authentication system — cryptographic triangle of chain custody
            </p>
          </div>
        </div>

        <div className="mb-6">
          <Label className="text-sm font-medium mb-2 block">Brand</Label>
          <Select value={selectedBrandId} onValueChange={setSelectedBrandId}>
            <SelectTrigger className="w-72">
              <SelectValue placeholder="Select a brand..." />
            </SelectTrigger>
            <SelectContent>
              {brands.map((brand) => (
                <SelectItem key={brand.id} value={brand.id}>
                  {brand.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {!selectedBrandId ? (
          <Card className="p-12">
            <div className="text-center text-muted-foreground">
              <Shield className="h-12 w-12 mx-auto mb-4 opacity-30" />
              <p className="text-lg">Select a brand to manage eSIM authentication</p>
              <p className="text-sm mt-1">All data is scoped to the selected brand</p>
            </div>
          </Card>
        ) : (
          <Tabs defaultValue="dashboard" className="space-y-4">
            <TabsList>
              <TabsTrigger value="dashboard" className="gap-2">
                <Activity className="h-4 w-4" />
                Dashboard
              </TabsTrigger>
              <TabsTrigger value="keys" className="gap-2">
                <Key className="h-4 w-4" />
                Key Management
              </TabsTrigger>
              <TabsTrigger value="transactions" className="gap-2">
                <Shield className="h-4 w-4" />
                Transactions
              </TabsTrigger>
              <TabsTrigger value="config" className="gap-2">
                <Settings className="h-4 w-4" />
                Configuration
              </TabsTrigger>
              <TabsTrigger value="demo" className="gap-2">
                <TestTube className="h-4 w-4" />
                Demo & Testing
              </TabsTrigger>
            </TabsList>

            <TabsContent value="dashboard">
              <DashboardTab brandId={selectedBrandId} />
            </TabsContent>
            <TabsContent value="keys">
              <KeyManagementTab brandId={selectedBrandId} />
            </TabsContent>
            <TabsContent value="transactions">
              <TransactionsTab brandId={selectedBrandId} />
            </TabsContent>
            <TabsContent value="config">
              <ConfigurationTab brandId={selectedBrandId} />
            </TabsContent>
            <TabsContent value="demo">
              <DemoTab brandId={selectedBrandId} />
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}
