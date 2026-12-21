import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ArrowLeft,
  Plus,
  Trash2,
  Edit,
  Database,
  Loader2,
  Tag,
  Gauge,
  Network,
  Save,
  X,
  Shuffle,
  Truck,
  Building,
  ExternalLink,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

interface BrandRef {
  id: string;
  name: string;
  organizationId: string | null;
  status: string | null;
}

interface SupplierRef {
  id: string;
  name: string;
  providerCode: string;
  coverageRegions: string[];
  isOxioOwned: boolean;
  isActive: boolean;
}

interface OrganizationRef {
  id: string;
  name: string;
}

interface TrafficLabel {
  id: number;
  name: string;
  description: string | null;
  protocol: string | null;
  sourceIp: string | null;
  destinationIp: string | null;
  sourcePort: string | null;
  destinationPort: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

interface SpeedTemplate {
  id: number;
  name: string;
  speedValue: string;
  speedLabel: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export default function AdminDataConfigurations() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("traffic-labels");

  const [editingLabel, setEditingLabel] = useState<TrafficLabel | null>(null);
  const [showAddLabel, setShowAddLabel] = useState(false);
  const [newLabel, setNewLabel] = useState({ name: "", description: "", protocol: "", sourceIp: "", destinationIp: "", sourcePort: "", destinationPort: "" });

  const [editingSpeed, setEditingSpeed] = useState<SpeedTemplate | null>(null);
  const [showAddSpeed, setShowAddSpeed] = useState(false);
  const [newSpeed, setNewSpeed] = useState({ name: "", speedValue: "", speedLabel: "" });

  const { data: trafficLabels = [], isLoading: labelsLoading } = useQuery<TrafficLabel[]>({
    queryKey: ["/api/data-config/traffic-labels"],
  });

  const { data: speedTemplates = [], isLoading: speedsLoading } = useQuery<SpeedTemplate[]>({
    queryKey: ["/api/data-config/speed-templates"],
  });

  const { data: brands = [], isLoading: brandsLoading } = useQuery<BrandRef[]>({
    queryKey: ["/api/admin/brands"],
  });

  const { data: suppliers = [], isLoading: suppliersLoading } = useQuery<SupplierRef[]>({
    queryKey: ["/api/admin/imsi-providers"],
  });

  const { data: organizations = [] } = useQuery<OrganizationRef[]>({
    queryKey: ["/api/wnoc/organizations"],
  });

  const seedLabelsMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/data-config/traffic-labels/seed"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/data-config/traffic-labels"] });
      toast({ title: "Seeded", description: "Default traffic labels have been created." });
    },
  });

  const seedSpeedsMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/data-config/speed-templates/seed"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/data-config/speed-templates"] });
      toast({ title: "Seeded", description: "Default speed templates have been created." });
    },
  });

  const createLabelMutation = useMutation({
    mutationFn: (data: Partial<TrafficLabel>) => apiRequest("POST", "/api/data-config/traffic-labels", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/data-config/traffic-labels"] });
      setShowAddLabel(false);
      setNewLabel({ name: "", description: "", protocol: "", sourceIp: "", destinationIp: "", sourcePort: "", destinationPort: "" });
      toast({ title: "Created", description: "Traffic label created successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to create label", variant: "destructive" });
    },
  });

  const updateLabelMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: Partial<TrafficLabel> }) => apiRequest("PATCH", `/api/data-config/traffic-labels/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/data-config/traffic-labels"] });
      setEditingLabel(null);
      toast({ title: "Updated", description: "Traffic label updated successfully." });
    },
  });

  const deleteLabelMutation = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/data-config/traffic-labels/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/data-config/traffic-labels"] });
      toast({ title: "Deleted", description: "Traffic label removed." });
    },
  });

  const createSpeedMutation = useMutation({
    mutationFn: (data: Partial<SpeedTemplate>) => apiRequest("POST", "/api/data-config/speed-templates", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/data-config/speed-templates"] });
      setShowAddSpeed(false);
      setNewSpeed({ name: "", speedValue: "", speedLabel: "" });
      toast({ title: "Created", description: "Speed template created successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to create template", variant: "destructive" });
    },
  });

  const updateSpeedMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: Partial<SpeedTemplate> }) => apiRequest("PATCH", `/api/data-config/speed-templates/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/data-config/speed-templates"] });
      setEditingSpeed(null);
      toast({ title: "Updated", description: "Speed template updated successfully." });
    },
  });

  const deleteSpeedMutation = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/data-config/speed-templates/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/data-config/speed-templates"] });
      toast({ title: "Deleted", description: "Speed template removed." });
    },
  });

  const toggleLabelActive = (label: TrafficLabel) => {
    updateLabelMutation.mutate({ id: label.id, data: { isActive: !label.isActive } });
  };

  const toggleSpeedActive = (speed: SpeedTemplate) => {
    updateSpeedMutation.mutate({ id: speed.id, data: { isActive: !speed.isActive } });
  };

  const handleUpdateLabel = () => {
    if (!editingLabel) return;
    updateLabelMutation.mutate({
      id: editingLabel.id,
      data: {
        name: editingLabel.name.trim(),
        description: editingLabel.description?.trim() || null,
        protocol: editingLabel.protocol?.trim() || null,
        sourceIp: editingLabel.sourceIp?.trim() || null,
        destinationIp: editingLabel.destinationIp?.trim() || null,
        sourcePort: editingLabel.sourcePort?.trim() || null,
        destinationPort: editingLabel.destinationPort?.trim() || null,
      }
    });
  };

  const handleUpdateSpeed = () => {
    if (!editingSpeed) return;
    updateSpeedMutation.mutate({
      id: editingSpeed.id,
      data: {
        name: editingSpeed.name.trim(),
        speedValue: editingSpeed.speedValue.trim(),
        speedLabel: editingSpeed.speedLabel.trim(),
      }
    });
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <Link href="/admin">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4 mr-1" />
              Back to Admin
            </Button>
          </Link>
        </div>

        <div className="flex items-center gap-3 mb-2">
          <Database className="h-7 w-7 text-blue-600" />
          <h1 className="text-3xl font-bold text-foreground">Data Configurations</h1>
        </div>
        <p className="text-muted-foreground mb-6 ml-10">
          Manage data traffic labeling and speed templates used in Data Entitlements configuration.
        </p>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className="grid w-full grid-cols-4 max-w-2xl">
            <TabsTrigger value="traffic-labels" className="flex items-center gap-2">
              <Tag className="h-4 w-4" />
              Traffic Labeling
            </TabsTrigger>
            <TabsTrigger value="speed-templates" className="flex items-center gap-2">
              <Gauge className="h-4 w-4" />
              Speed Templates
            </TabsTrigger>
            <TabsTrigger value="brand-ids" className="flex items-center gap-2">
              <Building className="h-4 w-4" />
              Brand IDs
            </TabsTrigger>
            <TabsTrigger value="supplier-ids" className="flex items-center gap-2">
              <Truck className="h-4 w-4" />
              Supplier IDs
            </TabsTrigger>
          </TabsList>

          {/* Traffic Labels Tab */}
          <TabsContent value="traffic-labels">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Network className="h-5 w-5 text-blue-500" />
                      Data Traffic Labeling
                    </CardTitle>
                    <CardDescription className="mt-1">
                      Configure traffic classification labels with 5-tuple matching rules. These labels appear in Data Entitlements when creating plans.
                    </CardDescription>
                  </div>
                  <div className="flex gap-2">
                    {trafficLabels.length === 0 && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => seedLabelsMutation.mutate()}
                        disabled={seedLabelsMutation.isPending}
                      >
                        {seedLabelsMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Shuffle className="h-4 w-4 mr-1" />}
                        Seed Defaults
                      </Button>
                    )}
                    <Button size="sm" onClick={() => setShowAddLabel(true)}>
                      <Plus className="h-4 w-4 mr-1" />
                      Add Label
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {labelsLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
                  </div>
                ) : trafficLabels.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <Tag className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
                    <p className="font-medium">No traffic labels configured</p>
                    <p className="text-sm mt-1">Click "Seed Defaults" to load standard labels or "Add Label" to create custom ones.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {trafficLabels.map((label, index) => (
                      <div
                        key={label.id}
                        className={`flex items-center justify-between p-4 rounded-lg border ${
                          label.isActive ? "bg-background border-border" : "bg-muted border-border opacity-60"
                        }`}
                      >
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">{label.name}</span>
                            <Badge variant={label.isActive ? "default" : "secondary"} className="text-xs">
                              {label.isActive ? "Active" : "Inactive"}
                            </Badge>
                            <span className="text-xs text-muted-foreground">#{label.sortOrder}</span>
                          </div>
                          {label.description && (
                            <p className="text-sm text-muted-foreground mt-1">{label.description}</p>
                          )}
                          {(label.protocol || label.sourceIp || label.destinationIp || label.sourcePort || label.destinationPort) && (
                            <div className="flex flex-wrap gap-2 mt-2">
                              {label.protocol && (
                                <Badge variant="outline" className="text-xs font-mono">
                                  Protocol: {label.protocol}
                                </Badge>
                              )}
                              {label.sourceIp && (
                                <Badge variant="outline" className="text-xs font-mono">
                                  Src IP: {label.sourceIp}
                                </Badge>
                              )}
                              {label.destinationIp && (
                                <Badge variant="outline" className="text-xs font-mono">
                                  Dst IP: {label.destinationIp}
                                </Badge>
                              )}
                              {label.sourcePort && (
                                <Badge variant="outline" className="text-xs font-mono">
                                  Src Port: {label.sourcePort}
                                </Badge>
                              )}
                              {label.destinationPort && (
                                <Badge variant="outline" className="text-xs font-mono">
                                  Dst Port: {label.destinationPort}
                                </Badge>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2 ml-4">
                          <Switch
                            checked={label.isActive}
                            onCheckedChange={() => toggleLabelActive(label)}
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => setEditingLabel(label)}
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="text-red-500 hover:text-red-700"
                            onClick={() => {
                              if (confirm(`Delete "${label.name}"?`)) {
                                deleteLabelMutation.mutate(label.id);
                              }
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Brand IDs Tab */}
          <TabsContent value="brand-ids">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Building className="h-5 w-5 text-purple-500" />
                      Brand IDs Reference
                    </CardTitle>
                    <CardDescription className="mt-1">
                      Reference list of configured brands and their IDs. Manage brands on the full Brand Management page.
                    </CardDescription>
                  </div>
                  <Link href="/admin/brand-management">
                    <Button variant="outline" size="sm">
                      <ExternalLink className="h-4 w-4 mr-1" />
                      Manage Brands
                    </Button>
                  </Link>
                </div>
              </CardHeader>
              <CardContent>
                {brandsLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-6 w-6 animate-spin text-purple-500" />
                  </div>
                ) : brands.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <Building className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
                    <p className="font-medium">No brands configured</p>
                    <p className="text-sm mt-1">Go to Brand Management to create brands.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {brands.map((brand) => (
                      <div key={brand.id} className="flex items-center justify-between p-3 rounded-lg border bg-background">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">{brand.name}</span>
                            <Badge variant={brand.status === "active" ? "default" : "secondary"} className="text-xs">
                              {brand.status || "active"}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted-foreground mt-1">
                            Organization: {brand.organizationId ? (organizations.find((o) => o.id === brand.organizationId)?.name || brand.organizationId) : "—"}
                          </p>
                        </div>
                        <Badge variant="outline" className="text-xs font-mono">
                          ID: {brand.id}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Supplier IDs Tab */}
          <TabsContent value="supplier-ids">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Truck className="h-5 w-5 text-blue-500" />
                      Supplier IDs Reference
                    </CardTitle>
                    <CardDescription className="mt-1">
                      Reference list of configured IMSI providers/suppliers and their IDs. Manage suppliers on the full Supplier Management page.
                    </CardDescription>
                  </div>
                  <Link href="/admin/supplier-management">
                    <Button variant="outline" size="sm">
                      <ExternalLink className="h-4 w-4 mr-1" />
                      Manage Suppliers
                    </Button>
                  </Link>
                </div>
              </CardHeader>
              <CardContent>
                {suppliersLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
                  </div>
                ) : suppliers.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <Truck className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
                    <p className="font-medium">No suppliers configured</p>
                    <p className="text-sm mt-1">Go to Supplier Management to create suppliers.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {suppliers.map((supplier) => (
                      <div key={supplier.id} className="flex items-center justify-between p-3 rounded-lg border bg-background">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">{supplier.name}</span>
                            <Badge variant="outline" className="text-xs font-mono">{supplier.providerCode}</Badge>
                            <Badge variant={supplier.isActive ? "default" : "secondary"} className="text-xs">
                              {supplier.isActive ? "Active" : "Inactive"}
                            </Badge>
                            {supplier.isOxioOwned && (
                              <Badge variant="default" className="text-xs bg-blue-600">Dot</Badge>
                            )}
                          </div>
                          {Array.isArray(supplier.coverageRegions) && supplier.coverageRegions.length > 0 && (
                            <p className="text-xs text-muted-foreground mt-1">
                              Coverage: {supplier.coverageRegions.join(", ")}
                            </p>
                          )}
                        </div>
                        <Badge variant="outline" className="text-xs font-mono">
                          ID: {supplier.id}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Speed Templates Tab */}
          <TabsContent value="speed-templates">
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Gauge className="h-5 w-5 text-green-500" />
                      Data Speed Templates
                    </CardTitle>
                    <CardDescription className="mt-1">
                      Configure speed tiers available in Data Entitlements when creating plans.
                    </CardDescription>
                  </div>
                  <div className="flex gap-2">
                    {speedTemplates.length === 0 && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => seedSpeedsMutation.mutate()}
                        disabled={seedSpeedsMutation.isPending}
                      >
                        {seedSpeedsMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Shuffle className="h-4 w-4 mr-1" />}
                        Seed Defaults
                      </Button>
                    )}
                    <Button size="sm" onClick={() => setShowAddSpeed(true)}>
                      <Plus className="h-4 w-4 mr-1" />
                      Add Speed Template
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {speedsLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-6 w-6 animate-spin text-green-500" />
                  </div>
                ) : speedTemplates.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">
                    <Gauge className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
                    <p className="font-medium">No speed templates configured</p>
                    <p className="text-sm mt-1">Click "Seed Defaults" to load standard templates or "Add Speed Template" to create custom ones.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {speedTemplates.map((speed) => (
                      <div
                        key={speed.id}
                        className={`flex items-center justify-between p-4 rounded-lg border ${
                          speed.isActive ? "bg-background border-border" : "bg-muted border-border opacity-60"
                        }`}
                      >
                        <div className="flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">{speed.speedLabel}</span>
                            <Badge variant={speed.isActive ? "default" : "secondary"} className="text-xs">
                              {speed.isActive ? "Active" : "Inactive"}
                            </Badge>
                            <span className="text-xs text-muted-foreground">#{speed.sortOrder}</span>
                          </div>
                          <div className="flex gap-2 mt-1">
                            <Badge variant="outline" className="text-xs font-mono">
                              Value: {speed.speedValue}
                            </Badge>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 ml-4">
                          <Switch
                            checked={speed.isActive}
                            onCheckedChange={() => toggleSpeedActive(speed)}
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => setEditingSpeed(speed)}
                          >
                            <Edit className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="text-red-500 hover:text-red-700"
                            onClick={() => {
                              if (confirm(`Delete "${speed.speedLabel}"?`)) {
                                deleteSpeedMutation.mutate(speed.id);
                              }
                            }}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>

        {/* Add Traffic Label Dialog */}
        <Dialog open={showAddLabel} onOpenChange={setShowAddLabel}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Add Traffic Label</DialogTitle>
              <DialogDescription>
                Create a new data traffic label with optional 5-tuple classification rules.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Label Name *</Label>
                <Input
                  value={newLabel.name}
                  onChange={(e) => setNewLabel({ ...newLabel, name: e.target.value })}
                  placeholder="e.g., Video Streaming"
                />
              </div>
              <div>
                <Label>Description</Label>
                <Input
                  value={newLabel.description}
                  onChange={(e) => setNewLabel({ ...newLabel, description: e.target.value })}
                  placeholder="Brief description of this traffic type"
                />
              </div>
              <Separator />
              <p className="text-sm font-medium text-foreground">5-Tuple Configuration (Optional)</p>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Protocol</Label>
                  <Input
                    value={newLabel.protocol}
                    onChange={(e) => setNewLabel({ ...newLabel, protocol: e.target.value })}
                    placeholder="TCP, UDP, ANY"
                    className="text-sm"
                  />
                </div>
                <div>
                  <Label className="text-xs">Source IP</Label>
                  <Input
                    value={newLabel.sourceIp}
                    onChange={(e) => setNewLabel({ ...newLabel, sourceIp: e.target.value })}
                    placeholder="0.0.0.0/0"
                    className="text-sm"
                  />
                </div>
                <div>
                  <Label className="text-xs">Destination IP</Label>
                  <Input
                    value={newLabel.destinationIp}
                    onChange={(e) => setNewLabel({ ...newLabel, destinationIp: e.target.value })}
                    placeholder="0.0.0.0/0"
                    className="text-sm"
                  />
                </div>
                <div>
                  <Label className="text-xs">Source Port</Label>
                  <Input
                    value={newLabel.sourcePort}
                    onChange={(e) => setNewLabel({ ...newLabel, sourcePort: e.target.value })}
                    placeholder="ANY"
                    className="text-sm"
                  />
                </div>
                <div>
                  <Label className="text-xs">Destination Port</Label>
                  <Input
                    value={newLabel.destinationPort}
                    onChange={(e) => setNewLabel({ ...newLabel, destinationPort: e.target.value })}
                    placeholder="443, 80"
                    className="text-sm"
                  />
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowAddLabel(false)}>
                <X className="h-4 w-4 mr-1" />
                Cancel
              </Button>
              <Button
                onClick={() => {
                  if (!newLabel.name.trim()) {
                    toast({ title: "Error", description: "Label name is required", variant: "destructive" });
                    return;
                  }
                  createLabelMutation.mutate({
                    name: newLabel.name.trim(),
                    description: newLabel.description.trim() || null,
                    protocol: newLabel.protocol.trim() || null,
                    sourceIp: newLabel.sourceIp.trim() || null,
                    destinationIp: newLabel.destinationIp.trim() || null,
                    sourcePort: newLabel.sourcePort.trim() || null,
                    destinationPort: newLabel.destinationPort.trim() || null,
                  });
                }}
                disabled={createLabelMutation.isPending}
              >
                {createLabelMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
                Create Label
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Edit Traffic Label Dialog */}
        <Dialog open={!!editingLabel} onOpenChange={() => setEditingLabel(null)}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Edit Traffic Label</DialogTitle>
              <DialogDescription>
                Update the traffic label configuration and 5-tuple matching rules.
              </DialogDescription>
            </DialogHeader>
            {editingLabel && (
              <EditLabelForm
                label={editingLabel}
                onSave={(data) => updateLabelMutation.mutate({ id: editingLabel.id, data })}
                onCancel={() => setEditingLabel(null)}
                isPending={updateLabelMutation.isPending}
              />
            )}
          </DialogContent>
        </Dialog>

        {/* Add Speed Template Dialog */}
        <Dialog open={showAddSpeed} onOpenChange={setShowAddSpeed}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Add Speed Template</DialogTitle>
              <DialogDescription>
                Create a new speed tier for Data Entitlements configuration.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label>Template Name *</Label>
                <Input
                  value={newSpeed.name}
                  onChange={(e) => setNewSpeed({ ...newSpeed, name: e.target.value })}
                  placeholder="e.g., Premium Speed"
                />
              </div>
              <div>
                <Label>Speed Value *</Label>
                <Input
                  value={newSpeed.speedValue}
                  onChange={(e) => setNewSpeed({ ...newSpeed, speedValue: e.target.value })}
                  placeholder="e.g., 10Mbps"
                />
              </div>
              <div>
                <Label>Display Label *</Label>
                <Input
                  value={newSpeed.speedLabel}
                  onChange={(e) => setNewSpeed({ ...newSpeed, speedLabel: e.target.value })}
                  placeholder="e.g., Premium Speed - 10Mbps"
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowAddSpeed(false)}>
                <X className="h-4 w-4 mr-1" />
                Cancel
              </Button>
              <Button
                onClick={() => {
                  if (!newSpeed.name.trim() || !newSpeed.speedValue.trim() || !newSpeed.speedLabel.trim()) {
                    toast({ title: "Error", description: "All fields are required", variant: "destructive" });
                    return;
                  }
                  createSpeedMutation.mutate({
                    name: newSpeed.name.trim(),
                    speedValue: newSpeed.speedValue.trim(),
                    speedLabel: newSpeed.speedLabel.trim(),
                  });
                }}
                disabled={createSpeedMutation.isPending}
              >
                {createSpeedMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
                Create Template
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Edit Speed Template Dialog */}
        <Dialog open={!!editingSpeed} onOpenChange={() => setEditingSpeed(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Edit Speed Template</DialogTitle>
              <DialogDescription>
                Update the speed template configuration.
              </DialogDescription>
            </DialogHeader>
            {editingSpeed && (
              <EditSpeedForm
                speed={editingSpeed}
                onSave={(data) => updateSpeedMutation.mutate({ id: editingSpeed.id, data })}
                onCancel={() => setEditingSpeed(null)}
                isPending={updateSpeedMutation.isPending}
              />
            )}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}

function EditLabelForm({
  label,
  onSave,
  onCancel,
  isPending,
}: {
  label: TrafficLabel;
  onSave: (data: Partial<TrafficLabel>) => void;
  onCancel: () => void;
  isPending: boolean;
}) {
  const [form, setForm] = useState({
    name: label.name,
    description: label.description || "",
    protocol: label.protocol || "",
    sourceIp: label.sourceIp || "",
    destinationIp: label.destinationIp || "",
    sourcePort: label.sourcePort || "",
    destinationPort: label.destinationPort || "",
  });

  return (
    <>
      <div className="space-y-4">
        <div>
          <Label>Label Name *</Label>
          <Input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </div>
        <div>
          <Label>Description</Label>
          <Input
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </div>
        <Separator />
        <p className="text-sm font-medium text-foreground">5-Tuple Configuration</p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label className="text-xs">Protocol</Label>
            <Input
              value={form.protocol}
              onChange={(e) => setForm({ ...form, protocol: e.target.value })}
              placeholder="TCP, UDP, ANY"
              className="text-sm"
            />
          </div>
          <div>
            <Label className="text-xs">Source IP</Label>
            <Input
              value={form.sourceIp}
              onChange={(e) => setForm({ ...form, sourceIp: e.target.value })}
              placeholder="0.0.0.0/0"
              className="text-sm"
            />
          </div>
          <div>
            <Label className="text-xs">Destination IP</Label>
            <Input
              value={form.destinationIp}
              onChange={(e) => setForm({ ...form, destinationIp: e.target.value })}
              placeholder="0.0.0.0/0"
              className="text-sm"
            />
          </div>
          <div>
            <Label className="text-xs">Source Port</Label>
            <Input
              value={form.sourcePort}
              onChange={(e) => setForm({ ...form, sourcePort: e.target.value })}
              placeholder="ANY"
              className="text-sm"
            />
          </div>
          <div>
            <Label className="text-xs">Destination Port</Label>
            <Input
              value={form.destinationPort}
              onChange={(e) => setForm({ ...form, destinationPort: e.target.value })}
              placeholder="443, 80"
              className="text-sm"
            />
          </div>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          <X className="h-4 w-4 mr-1" />
          Cancel
        </Button>
        <Button
          onClick={() => {
            onSave({
              name: form.name.trim(),
              description: form.description.trim() || null,
              protocol: form.protocol.trim() || null,
              sourceIp: form.sourceIp.trim() || null,
              destinationIp: form.destinationIp.trim() || null,
              sourcePort: form.sourcePort.trim() || null,
              destinationPort: form.destinationPort.trim() || null,
            });
          }}
          disabled={isPending}
        >
          {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
          Save Changes
        </Button>
      </DialogFooter>
    </>
  );
}

function EditSpeedForm({
  speed,
  onSave,
  onCancel,
  isPending,
}: {
  speed: SpeedTemplate;
  onSave: (data: Partial<SpeedTemplate>) => void;
  onCancel: () => void;
  isPending: boolean;
}) {
  const [form, setForm] = useState({
    name: speed.name,
    speedValue: speed.speedValue,
    speedLabel: speed.speedLabel,
  });

  return (
    <>
      <div className="space-y-4">
        <div>
          <Label>Template Name *</Label>
          <Input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </div>
        <div>
          <Label>Speed Value *</Label>
          <Input
            value={form.speedValue}
            onChange={(e) => setForm({ ...form, speedValue: e.target.value })}
          />
        </div>
        <div>
          <Label>Display Label *</Label>
          <Input
            value={form.speedLabel}
            onChange={(e) => setForm({ ...form, speedLabel: e.target.value })}
          />
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          <X className="h-4 w-4 mr-1" />
          Cancel
        </Button>
        <Button
          onClick={() => {
            onSave({
              name: form.name.trim(),
              speedValue: form.speedValue.trim(),
              speedLabel: form.speedLabel.trim(),
            });
          }}
          disabled={isPending}
        >
          {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
          Save Changes
        </Button>
      </DialogFooter>
    </>
  );
}
