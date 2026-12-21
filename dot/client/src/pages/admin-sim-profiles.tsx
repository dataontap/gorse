import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Link } from "wouter";
import { ArrowLeft, CreditCard, Globe, Signal, Wifi, Shield, Plus, Link2, Unlink, RefreshCw, Key, Database, Cpu, Phone, MessageSquare, Download, Upload, Lock } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

interface SimProfile {
  id: string;
  name: string;
  displayName: string | null;
  description: string | null;
  profileCode: string;
  mcc: string | null;
  mnc: string | null;
  key1: string | null;
  key2: string | null;
  providerName: string | null;
  providerId: string | null;
  profileType: string | null;
  voiceEnabled: boolean;
  smsEnabled: boolean;
  supportedNetworkTypes: string[];
  coverageCountries: string[];
  roamingEnabled: boolean;
  roamingPartners: string[] | null;
  isActive: boolean;
  createdAt: string;
  provider?: { name: string; providerCode: string; isOxioOwned: boolean } | null;
}

interface ImsiProvider {
  id: string;
  name: string;
  providerCode: string;
  coverageRegions: string[];
  isOxioOwned: boolean;
  isActive: boolean;
}

interface Plan {
  id: string;
  name: string;
  description: string | null;
}

interface PlanSimProfile {
  id: string;
  planId: string;
  simProfileId: string;
  isPrimary: boolean;
  simProfile?: SimProfile;
}

interface ImsiStats {
  profileId: string;
  profileName: string;
  mcc: string | null;
  mnc: string | null;
  total: number;
  available: number;
  assigned: number;
  activated: number;
}

const NETWORK_TYPE_ICONS = {
  "5G": { icon: Signal, color: "text-purple-600" },
  "LTE": { icon: Signal, color: "text-blue-600" },
  "3G": { icon: Wifi, color: "text-green-600" },
};

export default function AdminSimProfiles() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [pairingModal, setPairingModal] = useState(false);
  const [importModal, setImportModal] = useState(false);
  const [importContent, setImportContent] = useState("");
  const [importFileName, setImportFileName] = useState("");
  const [importTargetProfileId, setImportTargetProfileId] = useState("");
  const [importValidationResult, setImportValidationResult] = useState<{ status: string; validationErrors: string[] } | null>(null);
  const [selectedProfile, setSelectedProfile] = useState<SimProfile | null>(null);
  const [selectedPlanId, setSelectedPlanId] = useState<string>("");

  const { data: profiles = [], isLoading } = useQuery<SimProfile[]>({
    queryKey: ["/api/admin/sim-profiles"],
  });

  const { data: providers = [] } = useQuery<ImsiProvider[]>({
    queryKey: ["/api/admin/imsi-providers"],
  });

  const { data: globalTemplates = [] } = useQuery<any[]>({
    queryKey: ["/api/templates/global"],
    queryFn: async () => {
      const res = await fetch("/api/templates/global");
      if (!res.ok) throw new Error("Failed to fetch global templates");
      return res.json();
    },
  });

  const { data: plans = [] } = useQuery<Plan[]>({
    queryKey: ["/api/plans"],
    queryFn: async () => {
      const res = await fetch("/api/plans");
      if (!res.ok) throw new Error("Failed to fetch plans");
      const data = await res.json();
      console.log("Fetched plans:", data);
      // Backend returns plans as an array of objects
      return Array.isArray(data) ? data : [];
    },
  });

  const allSelectablePlans = useMemo(() => {
    const combined = [...plans];
    globalTemplates.forEach(template => {
      const exists = combined.some(p => p.id === template.id || p.name === template.name);
      if (!exists) {
        combined.push({
          id: template.id.toString(),
          name: template.name,
          description: template.description
        });
      }
    });
    return combined;
  }, [plans, globalTemplates]);

  const { data: imsiStats = [] } = useQuery<ImsiStats[]>({
    queryKey: ["/api/admin/imsi-inventory/stats"],
  });

  const getImsiStatsForProfile = (profileId: string) => {
    return imsiStats.find((s) => s.profileId === profileId);
  };

  const generateImsiMutation = useMutation({
    mutationFn: async ({ profileId, count }: { profileId: string; count: number }) => {
      const res = await fetch("/api/admin/imsi-inventory/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId, count }),
      });
      if (!res.ok) throw new Error("Failed to generate IMSIs");
      return res.json();
    },
    onSuccess: (data: any) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imsi-inventory/stats"] });
      toast({
        title: "IMSIs Generated",
        description: data.message,
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to generate IMSIs",
        variant: "destructive",
      });
    },
  });

  const importConfigMutation = useMutation({
    mutationFn: async (data: { profileId: string; fileName: string; content: string }) => {
      const res = await fetch("/api/admin/sim-config-files/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new Error("Failed to import config");
      return res.json();
    },
    onSuccess: (data: any) => {
      setImportValidationResult({ status: data.status, validationErrors: data.validationErrors || [] });
      if (data.status === "completed") {
        queryClient.invalidateQueries({ queryKey: ["/api/admin/sim-profiles"] });
        toast({
          title: "Import Successful",
          description: "Configuration imported and profile updated",
        });
      }
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to import configuration",
        variant: "destructive",
      });
    },
  });

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    
    setImportFileName(file.name);
    const reader = new FileReader();
    reader.onload = (e) => {
      const content = e.target?.result as string;
      setImportContent(content);
      setImportValidationResult(null);
    };
    reader.readAsText(file);
  };

  const handleImport = () => {
    if (!importContent) {
      toast({ title: "Error", description: "Please upload a config file first", variant: "destructive" });
      return;
    }
    importConfigMutation.mutate({
      profileId: importTargetProfileId,
      fileName: importFileName,
      content: importContent,
    });
  };

  const resetImportModal = () => {
    setImportModal(false);
    setImportContent("");
    setImportFileName("");
    setImportTargetProfileId("");
    setImportValidationResult(null);
  };

  const pairPlanMutation = useMutation({
    mutationFn: async ({ planId, simProfileId }: { planId: string; simProfileId: string }) => {
      const res = await fetch("/api/admin/plan-sim-profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId, simProfileId, isPrimary: true }),
      });
      if (!res.ok) throw new Error("Failed to pair plan");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/sim-profiles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/plans"] });
      toast({
        title: "Plan Paired",
        description: "Successfully set primary SIM profile for plan",
      });
      setPairingModal(false);
      setSelectedProfile(null);
      setSelectedPlanId("");
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message || "Failed to pair plan with profile",
        variant: "destructive",
      });
    },
  });

  const toggleProfileMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      const res = await fetch(`/api/admin/sim-profiles/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive }),
      });
      if (!res.ok) throw new Error("Failed to update profile");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/sim-profiles"] });
      toast({
        title: "Profile Updated",
        description: "Profile status has been updated",
      });
    },
  });

  const handlePairPlan = () => {
    if (!selectedProfile || !selectedPlanId) return;
    pairPlanMutation.mutate({ planId: selectedPlanId, simProfileId: selectedProfile.id });
  };

  const openPairingModal = (profile: SimProfile) => {
    setSelectedProfile(profile);
    setPairingModal(true);
  };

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
              <CreditCard className="h-6 w-6 text-primary" />
              SIM Profile Management
            </h1>
            <p className="text-muted-foreground">
              Manage SIM profiles and pair them with telecom plans
            </p>
          </div>
        </div>

        <Card className="mb-6">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-blue-600" />
              IMSI Providers
            </CardTitle>
            <CardDescription>
              Dot owns USA/Mexico IMSI numbers, partners handle roaming regions
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid md:grid-cols-3 gap-4">
              {providers.map((provider) => (
                <Card
                  key={provider.id}
                  className={`p-4 ${provider.isOxioOwned ? "border-primary/50 bg-primary/5" : ""}`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <h4 className="font-semibold">{provider.name}</h4>
                    {provider.isOxioOwned && (
                      <Badge variant="default" className="bg-primary">
                        Primary
                      </Badge>
                    )}
                  </div>
                  <div className="text-sm text-muted-foreground mb-2">
                    Code: <span className="font-mono">{provider.providerCode}</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {(provider.coverageRegions as string[]).map((region) => (
                      <Badge key={region} variant="outline" className="text-xs">
                        <Globe className="h-3 w-3 mr-1" />
                        {region}
                      </Badge>
                    ))}
                  </div>
                </Card>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>SIM Profiles</CardTitle>
                <CardDescription>
                  Manage SIM profiles with MCC/MNC configuration
                </CardDescription>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setImportModal(true)}
                >
                  <Upload className="h-4 w-4 mr-2" />
                  Import Config
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  onClick={() => queryClient.invalidateQueries({ queryKey: ["/api/admin/sim-profiles"] })}
                >
                  <RefreshCw className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="flex items-center justify-center py-12">
                <RefreshCw className="h-8 w-8 animate-spin text-primary" />
              </div>
            ) : (
              <div className="grid md:grid-cols-2 gap-4">
                {profiles.map((profile) => (
                  <Card key={profile.id} className="p-4">
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <h4 className="font-semibold text-lg">{profile.name}</h4>
                        <span className="text-sm font-mono text-muted-foreground">
                          {profile.profileCode}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={profile.isActive}
                          onCheckedChange={(checked) =>
                            toggleProfileMutation.mutate({ id: profile.id, isActive: checked })
                          }
                        />
                        <Badge variant={profile.isActive ? "default" : "secondary"}>
                          {profile.isActive ? "Active" : "Inactive"}
                        </Badge>
                      </div>
                    </div>

                    {profile.description && (
                      <p className="text-sm text-muted-foreground mb-3">
                        {profile.description}
                      </p>
                    )}

                    <div className="space-y-3">
                      {profile.mcc && profile.mnc && (
                        <div className="flex items-center gap-4 p-2 bg-blue-50 dark:bg-blue-900/20 rounded-md">
                          <div className="flex items-center gap-1">
                            <Cpu className="h-4 w-4 text-blue-600" />
                            <span className="text-sm font-medium">MCC/MNC:</span>
                            <span className="font-mono text-sm">{profile.mcc}/{profile.mnc}</span>
                          </div>
                          {profile.providerName && (
                            <span className="text-xs text-muted-foreground">({profile.providerName})</span>
                          )}
                        </div>
                      )}

                      {profile.key1 && (
                        <div className="p-2 bg-muted dark:bg-muted rounded-md space-y-1">
                          <div className="flex items-center gap-2">
                            <Key className="h-3 w-3 text-amber-600" />
                            <span className="text-xs font-medium">Key1:</span>
                            <span className="font-mono text-xs truncate max-w-[200px]">{profile.key1}</span>
                          </div>
                          {profile.key2 && (
                            <div className="flex items-center gap-2">
                              <Key className="h-3 w-3 text-purple-600" />
                              <span className="text-xs font-medium">Key2:</span>
                              <span className="font-mono text-xs truncate max-w-[200px]">{profile.key2}</span>
                            </div>
                          )}
                        </div>
                      )}

                      {(() => {
                        const stats = getImsiStatsForProfile(profile.id);
                        return stats ? (
                          <div className="flex items-center gap-4 text-sm">
                            <Database className="h-4 w-4 text-green-600" />
                            <span className="font-medium">{stats.total.toLocaleString()} IMSIs</span>
                            <span className="text-xs text-green-600">({stats.available.toLocaleString()} available)</span>
                          </div>
                        ) : null;
                      })()}

                      <div className="flex flex-wrap gap-2">
                        {profile.voiceEnabled && (
                          <Badge variant="outline" className="text-xs">
                            <Phone className="h-3 w-3 mr-1" />
                            Voice
                          </Badge>
                        )}
                        {profile.smsEnabled && (
                          <Badge variant="outline" className="text-xs">
                            <MessageSquare className="h-3 w-3 mr-1" />
                            SMS
                          </Badge>
                        )}
                        {profile.roamingEnabled && (
                          <Badge variant="outline" className="bg-orange-50 text-orange-700 border-orange-200 text-xs">
                            <Globe className="h-3 w-3 mr-1" />
                            Roaming
                          </Badge>
                        )}
                        {profile.profileType && (
                          <Badge variant="secondary" className="text-xs capitalize">
                            {profile.profileType}
                          </Badge>
                        )}
                      </div>

                      {profile.coverageCountries && (profile.coverageCountries as string[]).length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {(profile.coverageCountries as string[]).map((country) => (
                            <Badge key={country} variant="secondary" className="text-xs">
                              {country}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="mt-4 pt-3 border-t space-y-2">
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openPairingModal(profile)}
                          className="flex-1"
                        >
                          <Link2 className="h-4 w-4 mr-2" />
                          Pair with Plan
                        </Button>
                        {profile.mcc && profile.mnc && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={generateImsiMutation.isPending}
                            onClick={() => generateImsiMutation.mutate({ profileId: profile.id, count: 10000 })}
                          >
                            {generateImsiMutation.isPending ? (
                              <RefreshCw className="h-4 w-4 animate-spin" />
                            ) : (
                              <Plus className="h-4 w-4" />
                            )}
                            +10K IMSIs
                          </Button>
                        )}
                      </div>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          className="flex-1"
                          onClick={() => {
                            window.open(`/api/admin/sim-config-files/export/${profile.id}`, '_blank');
                            toast({ title: "Export Started", description: "Configuration file downloading..." });
                          }}
                        >
                          <Download className="h-4 w-4 mr-2" />
                          Export Config
                        </Button>
                        {profile.key1 && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              window.open(`/api/admin/sim-config-files/export/${profile.id}/secure`, '_blank');
                              toast({ title: "Secure Export", description: "Secure config with keys downloading..." });
                            }}
                          >
                            <Lock className="h-4 w-4 mr-2" />
                            Secure Export
                          </Button>
                        )}
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Dialog open={pairingModal} onOpenChange={setPairingModal}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Pair SIM Profile with Plan</DialogTitle>
              <DialogDescription>
                Connect {selectedProfile?.name} profile to a telecom plan
              </DialogDescription>
            </DialogHeader>
            <div className="py-4">
              <label className="text-sm font-medium mb-2 block">Select Plan</label>
              <Select value={selectedPlanId} onValueChange={setSelectedPlanId}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose a plan..." />
                </SelectTrigger>
                <SelectContent>
                  {allSelectablePlans.length > 0 ? (
                    allSelectablePlans.map((plan) => (
                      <SelectItem key={plan.id} value={plan.id}>
                        {plan.name} ({plan.id.length > 8 ? plan.id.substring(0, 8) : plan.id})
                      </SelectItem>
                    ))
                  ) : (
                    <div className="p-2 text-sm text-muted-foreground">No plans found</div>
                  )}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setPairingModal(false)}>
                Cancel
              </Button>
              <Button
                onClick={handlePairPlan}
                disabled={!selectedPlanId || pairPlanMutation.isPending}
              >
                {pairPlanMutation.isPending ? (
                  <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Link2 className="h-4 w-4 mr-2" />
                )}
                Pair Profile
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={importModal} onOpenChange={(open) => !open && resetImportModal()}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>Import SIM Profile Configuration</DialogTitle>
              <DialogDescription>
                Upload a JSON configuration file to update a SIM profile
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div>
                <label className="text-sm font-medium mb-2 block">Target Profile (Optional)</label>
                <Select value={importTargetProfileId} onValueChange={setImportTargetProfileId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select a profile to update..." />
                  </SelectTrigger>
                  <SelectContent>
                    {profiles.map((profile) => (
                      <SelectItem key={profile.id} value={profile.id}>
                        {profile.name} ({profile.profileCode})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div>
                <label className="text-sm font-medium mb-2 block">Configuration File (JSON)</label>
                <input
                  type="file"
                  accept=".json"
                  onChange={handleFileUpload}
                  className="w-full text-sm border rounded-md p-2"
                />
                {importFileName && (
                  <p className="text-sm text-muted-foreground mt-1">
                    Selected: {importFileName}
                  </p>
                )}
              </div>

              {importValidationResult && (
                <div className={`p-3 rounded-md ${importValidationResult.status === "completed" ? "bg-green-50 dark:bg-green-900/20" : "bg-red-50 dark:bg-red-900/20"}`}>
                  {importValidationResult.status === "completed" ? (
                    <p className="text-green-700 dark:text-green-300 text-sm">Configuration imported successfully!</p>
                  ) : (
                    <div>
                      <p className="text-red-700 dark:text-red-300 text-sm font-medium mb-1">Validation Errors:</p>
                      <ul className="text-red-600 dark:text-red-400 text-sm list-disc pl-5 space-y-1">
                        {importValidationResult.validationErrors.map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={resetImportModal}>
                Cancel
              </Button>
              <Button
                onClick={handleImport}
                disabled={!importContent || importConfigMutation.isPending}
              >
                {importConfigMutation.isPending ? (
                  <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Upload className="h-4 w-4 mr-2" />
                )}
                Import Config
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
