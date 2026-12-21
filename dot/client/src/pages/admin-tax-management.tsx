import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { 
  ArrowLeft, 
  Search, 
  Edit, 
  Clock, 
  User, 
  DollarSign, 
  AlertCircle,
  CheckCircle,
  Loader2,
  Database,
  RefreshCw,
  Plus,
  Trash2
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

interface StateTax {
  name: string;
  rate: number;
  outrightFee: number;
  appliesToData: number;
  appliesToAccess: number;
  appliesToVoice: number;
  appliesToIldVoice: number;
  appliesToSms: number;
}

interface StateTaxConfiguration {
  id: number | null;
  stateCode: string;
  stateName: string;
  taxes: StateTax[];
  totalTransactionTax: string;
  notes: string | null;
  isActive: boolean;
  lastUpdatedAt: string | null;
  lastUpdatedByUserId: string | null;
  lastUpdatedByUserName: string | null;
  createdAt: string | null;
  fromStaticData?: boolean;
}

interface ConfigurationsResponse {
  configurations: StateTaxConfiguration[];
  lastOverallUpdate: {
    timestamp: string;
    state: string;
    user: string;
  } | null;
  totalStates: number;
}

const US_STATES = [
  "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut",
  "Delaware", "District of Columbia", "Florida", "Georgia", "Hawaii", "Idaho", "Illinois",
  "Indiana", "Iowa", "Kansas", "Kentucky", "Louisiana", "Maine", "Maryland", "Massachusetts",
  "Michigan", "Minnesota", "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada",
  "New Hampshire", "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota",
  "Ohio", "Oklahoma", "Oregon", "Pennsylvania", "Rhode Island", "South Carolina",
  "South Dakota", "Tennessee", "Texas", "Utah", "Vermont", "Virginia", "Washington",
  "West Virginia", "Wisconsin", "Wyoming"
];

function formatDate(dateStr: string | null): string {
  if (!dateStr) return "Never";
  const date = new Date(dateStr);
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function formatRelativeTime(dateStr: string | null): string {
  if (!dateStr) return "";
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays} days ago`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)} weeks ago`;
  if (diffDays < 365) return `${Math.floor(diffDays / 30)} months ago`;
  return `${Math.floor(diffDays / 365)} years ago`;
}

export default function AdminTaxManagement() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedState, setSelectedState] = useState<string | null>(null);
  const [editingState, setEditingState] = useState<StateTaxConfiguration | null>(null);
  const [editedTaxes, setEditedTaxes] = useState<StateTax[]>([]);
  const [editedNotes, setEditedNotes] = useState("");

  const { data: configurationsData, isLoading: isLoadingConfigs, refetch: refetchConfigs } = useQuery<ConfigurationsResponse>({
    queryKey: ["/api/tax/configurations"],
  });

  const { data: selectedStateData, isLoading: isLoadingState } = useQuery<StateTaxConfiguration>({
    queryKey: ["/api/tax/configurations", selectedState],
    enabled: !!selectedState,
  });

  const seedMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/tax/configurations/seed");
      return res.json();
    },
    onSuccess: (data) => {
      toast({
        title: "Tax Data Seeded",
        description: `Seeded ${data.seeded} states, ${data.skipped} already existed.`,
      });
      queryClient.invalidateQueries({ queryKey: ["/api/tax/configurations"] });
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({ stateName, data }: { stateName: string; data: any }) => {
      const res = await apiRequest("PUT", `/api/tax/configurations/${encodeURIComponent(stateName)}`, data);
      return res.json();
    },
    onSuccess: () => {
      toast({
        title: "Tax Configuration Updated",
        description: `Successfully updated tax rates for ${editingState?.stateName}.`,
      });
      setEditingState(null);
      queryClient.invalidateQueries({ queryKey: ["/api/tax/configurations"] });
      if (selectedState) {
        queryClient.invalidateQueries({ queryKey: ["/api/tax/configurations", selectedState] });
      }
    },
    onError: (error: Error) => {
      toast({
        title: "Error",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const filteredStates = useMemo(() => {
    const lowerSearch = searchTerm.toLowerCase();
    return US_STATES.filter(state => state.toLowerCase().includes(lowerSearch));
  }, [searchTerm]);

  const stateConfigMap = useMemo(() => {
    const map: Record<string, StateTaxConfiguration> = {};
    configurationsData?.configurations?.forEach(config => {
      map[config.stateName] = config;
    });
    return map;
  }, [configurationsData]);

  const handleEditState = (config: StateTaxConfiguration) => {
    setEditingState(config);
    setEditedTaxes(JSON.parse(JSON.stringify(config.taxes)));
    setEditedNotes(config.notes || "");
  };

  const handleSaveEdit = () => {
    if (!editingState) return;
    
    updateMutation.mutate({
      stateName: editingState.stateName,
      data: {
        taxes: editedTaxes,
        totalTransactionTax: 0,
        notes: editedNotes || null,
        isActive: true,
      }
    });
  };

  const handleTaxChange = (index: number, field: keyof StateTax, value: string | number) => {
    const newTaxes = [...editedTaxes];
    if (field === "name") {
      newTaxes[index][field] = value as string;
    } else {
      newTaxes[index][field] = parseFloat(value as string) || 0;
    }
    setEditedTaxes(newTaxes);
  };

  const handleAddTax = () => {
    setEditedTaxes([...editedTaxes, {
      name: "New Tax",
      rate: 0,
      outrightFee: 0,
      appliesToData: 0,
      appliesToAccess: 0,
      appliesToVoice: 0,
      appliesToIldVoice: 0,
      appliesToSms: 0
    }]);
  };

  const handleRemoveTax = (index: number) => {
    setEditedTaxes(editedTaxes.filter((_, i) => i !== index));
  };

  return (
    <div className="min-h-screenbg-muted">
      <div className="max-w-7xl mx-auto px-4 py-6">
        <div className="mb-6">
          <Link href="/admin">
            <Button variant="ghost" className="mb-4">
              <ArrowLeft className="h-4 w-4 mr-2" />
              Back to Admin Dashboard
            </Button>
          </Link>
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-3xl font-bold text-foreground">Tax Configuration Management</h1>
              <p className="text-muted-foreground mt-1">Configure US communications tax rates by state</p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => refetchConfigs()}>
                <RefreshCw className="h-4 w-4 mr-2" />
                Refresh
              </Button>
              <Button 
                onClick={() => seedMutation.mutate()} 
                disabled={seedMutation.isPending}
              >
                {seedMutation.isPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Database className="h-4 w-4 mr-2" />
                )}
                Seed All States
              </Button>
            </div>
          </div>
        </div>

        {configurationsData?.lastOverallUpdate && (
          <Card className="mb-6 border-l-4 border-l-blue-500">
            <CardContent className="py-4">
              <div className="flex items-center gap-4">
                <Clock className="h-5 w-5 text-blue-500" />
                <div>
                  <p className="text-sm font-medium">
                    Last Updated: {formatDate(configurationsData.lastOverallUpdate.timestamp)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {configurationsData.lastOverallUpdate.state} by {configurationsData.lastOverallUpdate.user}
                  </p>
                </div>
                <Badge variant="outline" className="ml-auto">
                  {configurationsData.totalStates} States Configured
                </Badge>
              </div>
            </CardContent>
          </Card>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-1">
            <CardHeader>
              <CardTitle className="text-lg">States</CardTitle>
              <CardDescription>Select a state to view or edit its tax configuration</CardDescription>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search states..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10"
                />
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <ScrollArea className="h-[500px]">
                {isLoadingConfigs ? (
                  <div className="flex items-center justify-center h-32">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  <div className="divide-y">
                    {filteredStates.map((state) => {
                      const config = stateConfigMap[state];
                      const hasConfig = !!config;
                      
                      return (
                        <div
                          key={state}
                          className={`p-3 cursor-pointer hover:bg-muted transition-colors ${
                            selectedState === state ? "bg-blue-50 border-l-2 border-l-blue-500" : ""
                          }`}
                          onClick={() => setSelectedState(state)}
                        >
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-sm">{state}</span>
                              {hasConfig ? (
                                <Badge variant="default" className="text-xs bg-green-100 text-green-700">
                                  Configured
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="text-xs">
                                  Static Data
                                </Badge>
                              )}
                            </div>
                            {config && (
                              <span className="text-xs text-muted-foreground">
                                ${parseFloat(config.totalTransactionTax).toFixed(2)}
                              </span>
                            )}
                          </div>
                          {config?.lastUpdatedAt && (
                            <p className="text-xs text-muted-foreground mt-1">
                              Updated {formatRelativeTime(config.lastUpdatedAt)}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </ScrollArea>
            </CardContent>
          </Card>

          <Card className="lg:col-span-2">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-lg">
                    {selectedState || "Select a State"}
                  </CardTitle>
                  {selectedStateData && (
                    <CardDescription>
                      {selectedStateData.fromStaticData ? "Loaded from static data" : "Stored in database"}
                    </CardDescription>
                  )}
                </div>
                {selectedStateData && (
                  <Button onClick={() => handleEditState(selectedStateData)}>
                    <Edit className="h-4 w-4 mr-2" />
                    Edit Tax Rates
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent>
              {!selectedState ? (
                <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
                  <DollarSign className="h-12 w-12 mb-4 opacity-50" />
                  <p>Select a state from the list to view its tax configuration</p>
                </div>
              ) : isLoadingState ? (
                <div className="flex items-center justify-center h-64">
                  <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                </div>
              ) : selectedStateData ? (
                <div className="space-y-6">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="p-4 border rounded-lg">
                      <p className="text-sm text-muted-foreground">Total Transaction Tax</p>
                      <p className="text-2xl font-bold text-green-600">
                        ${parseFloat(selectedStateData.totalTransactionTax).toFixed(2)}
                      </p>
                    </div>
                    <div className="p-4 border rounded-lg">
                      <p className="text-sm text-muted-foreground">Number of Tax Types</p>
                      <p className="text-2xl font-bold">{selectedStateData.taxes?.length || 0}</p>
                    </div>
                  </div>

                  {selectedStateData.lastUpdatedAt && (
                    <div className="flex items-center gap-4 p-3 bg-muted rounded-lg">
                      <Clock className="h-4 w-4 text-muted-foreground" />
                      <div className="text-sm">
                        <span className="text-muted-foreground">Last updated: </span>
                        <span className="font-medium">{formatDate(selectedStateData.lastUpdatedAt)}</span>
                      </div>
                      {selectedStateData.lastUpdatedByUserName && (
                        <>
                          <User className="h-4 w-4 text-muted-foreground ml-4" />
                          <div className="text-sm">
                            <span className="text-muted-foreground">By: </span>
                            <span className="font-medium">{selectedStateData.lastUpdatedByUserName}</span>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {selectedStateData.notes && (
                    <div className="p-3 bg-yellow-50 border border-yellow-100 rounded-lg">
                      <p className="text-sm">
                        <span className="font-medium">Notes: </span>
                        {selectedStateData.notes}
                      </p>
                    </div>
                  )}

                  <Separator />

                  <div>
                    <h3 className="font-semibold mb-3">Tax Breakdown</h3>
                    <div className="space-y-3">
                      {selectedStateData.taxes?.map((tax, index) => (
                        <div key={index} className="p-3 border rounded-lg">
                          <div className="flex items-center justify-between mb-2">
                            <span className="font-medium">{tax.name}</span>
                            <div className="flex items-center gap-2">
                              {tax.outrightFee > 0 && (
                                <Badge variant="outline">${tax.outrightFee.toFixed(2)} flat</Badge>
                              )}
                              {tax.rate > 0 && tax.outrightFee === 0 && (
                                <Badge variant="secondary">{(tax.rate * 100).toFixed(2)}%</Badge>
                              )}
                            </div>
                          </div>
                          <div className="grid grid-cols-5 gap-2 text-xs">
                            <div className={`text-center p-1 rounded ${tax.appliesToData > 0 ? 'bg-blue-100 text-blue-700' : 'muted text-muted-foreground'}`}>
                              Data
                            </div>
                            <div className={`text-center p-1 rounded ${tax.appliesToAccess > 0 ? 'bg-green-100 text-green-700' : 'muted text-muted-foreground'}`}>
                              Access
                            </div>
                            <div className={`text-center p-1 rounded ${tax.appliesToVoice > 0 ? 'bg-purple-100 text-purple-700' : 'muted text-muted-foreground'}`}>
                              Voice
                            </div>
                            <div className={`text-center p-1 rounded ${tax.appliesToIldVoice > 0 ? 'bg-orange-100 text-orange-700' : 'muted text-muted-foreground'}`}>
                              ILD Voice
                            </div>
                            <div className={`text-center p-1 rounded ${tax.appliesToSms > 0 ? 'bg-pink-100 text-pink-700' : 'muted text-muted-foreground'}`}>
                              SMS
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
                  <AlertCircle className="h-12 w-12 mb-4 opacity-50" />
                  <p>No tax data available for this state</p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <Dialog open={!!editingState} onOpenChange={(open) => !open && setEditingState(null)}>
          <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Edit Tax Configuration - {editingState?.stateName}</DialogTitle>
              <DialogDescription>
                Modify tax rates and fees for this state. Changes will be tracked with your user information.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-6 py-4">
              <div>
                <Label htmlFor="notes">Notes</Label>
                <Input
                  id="notes"
                  value={editedNotes}
                  onChange={(e) => setEditedNotes(e.target.value)}
                  placeholder="Add notes about this update..."
                />
              </div>

              <div className="flex items-center justify-between">
                <h3 className="font-semibold">Tax Types</h3>
                <Button variant="outline" size="sm" onClick={handleAddTax}>
                  <Plus className="h-4 w-4 mr-1" />
                  Add Tax
                </Button>
              </div>

              <div className="space-y-4">
                {editedTaxes.map((tax, index) => (
                  <Card key={index}>
                    <CardContent className="pt-4">
                      <div className="grid grid-cols-12 gap-3">
                        <div className="col-span-4">
                          <Label className="text-xs">Tax Name</Label>
                          <Input
                            value={tax.name}
                            onChange={(e) => handleTaxChange(index, "name", e.target.value)}
                          />
                        </div>
                        <div className="col-span-2">
                          <Label className="text-xs">Rate (%)</Label>
                          <Input
                            type="number"
                            step="0.01"
                            value={tax.rate * 100}
                            onChange={(e) => handleTaxChange(index, "rate", parseFloat(e.target.value) / 100)}
                          />
                        </div>
                        <div className="col-span-2">
                          <Label className="text-xs">Flat Fee ($)</Label>
                          <Input
                            type="number"
                            step="0.01"
                            value={tax.outrightFee}
                            onChange={(e) => handleTaxChange(index, "outrightFee", e.target.value)}
                          />
                        </div>
                        <div className="col-span-3">
                          <Label className="text-xs block mb-2">Applies To</Label>
                          <div className="flex gap-1 flex-wrap">
                            {["Data", "Access", "Voice", "ILD", "SMS"].map((type) => {
                              const field = `appliesTo${type === "ILD" ? "IldVoice" : type}` as keyof StateTax;
                              const isActive = (tax[field] as number) > 0;
                              return (
                                <Badge
                                  key={type}
                                  variant={isActive ? "default" : "outline"}
                                  className="cursor-pointer text-xs"
                                  onClick={() => handleTaxChange(index, field, isActive ? 0 : 1)}
                                >
                                  {type}
                                </Badge>
                              );
                            })}
                          </div>
                        </div>
                        <div className="col-span-1 flex items-end justify-end">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="text-red-500 hover:text-red-700"
                            onClick={() => handleRemoveTax(index)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>

              <div className="p-4 bg-green-50 border border-green-100 rounded-lg">
                <p className="text-sm font-medium">
                  Total Flat Fees: ${editedTaxes.reduce((sum, t) => sum + t.outrightFee, 0).toFixed(2)}
                </p>
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setEditingState(null)}>
                Cancel
              </Button>
              <Button onClick={handleSaveEdit} disabled={updateMutation.isPending}>
                {updateMutation.isPending ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <CheckCircle className="h-4 w-4 mr-2" />
                )}
                Save Changes
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
